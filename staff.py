import os
import json
import secrets
import time
import hmac
import hashlib
import ipaddress
import re
import io
import csv
import requests

from datetime import datetime, timezone
from functools import wraps

from dotenv import load_dotenv

load_dotenv()

from data_crypto import (
    CRYPTO_VERSION, DataEncryptionError, blind_index, build_encrypted_backup_document, document_id,
    encrypt_record, decrypt_record, encrypt_record_patch, encrypt_value, decrypt_value,
    encrypt_archive_payload, decrypt_archive_payload,
)

from flask import (
    Flask,
    jsonify,
    redirect,
    render_template,
    request,
    g,
    session,
    url_for,
    Response,
)

import firebase_admin
from firebase_admin import credentials, firestore

# =========================================================
# EMAIL MFA CONFIGURATION
# =========================================================
MFA_HMAC_SECRET = os.getenv("MFA_HMAC_SECRET", "").strip()
MFA_CHALLENGE_TTL = 300
MFA_MAX_ATTEMPTS = 5
MFA_RESEND_COOLDOWN = 60
MFA_MAX_RESENDS = 3

def _mfa_secret_bytes():
    if len(MFA_HMAC_SECRET.encode("utf-8")) < 32:
        raise RuntimeError("MFA_HMAC_SECRET must contain at least 32 bytes.")
    return MFA_HMAC_SECRET.encode("utf-8")

def _mfa_digest(challenge_id, otp):
    message = f"staff-email-mfa:v1:{challenge_id}:{otp}".encode("utf-8")
    return hmac.new(_mfa_secret_bytes(), message, hashlib.sha256).hexdigest()

def _mfa_send_email(recipient, otp):
    """
    Deliver an MFA code through Resend's HTTPS API.
    The API key is read only from the server environment and is never logged.
    """
    api_key = os.getenv("RESEND_API_KEY", "").strip()
    sender = os.getenv("RESEND_FROM", "").strip()
    reply_to = os.getenv("RESEND_REPLY_TO", "").strip()

    if not api_key or not sender:
        raise RuntimeError("Resend email configuration is incomplete.")
    if not re.fullmatch(r"\d{6}", str(otp)):
        raise RuntimeError("Refusing to send an invalid MFA code.")
    if not recipient or len(str(recipient)) > 254:
        raise RuntimeError("Invalid MFA recipient address.")

    text_body = (
        f"Your staff sign-in verification code is {otp}.\n\n"
        "It expires in 5 minutes. Do not share this code with anyone.\n"
        "If you did not attempt to sign in, you may ignore this email.\n"
    )
    html_body = (
        "<p>Your staff sign-in verification code is "
        f"<strong>{otp}</strong>.</p>"
        "<p>It expires in 5 minutes. Do not share this code with anyone.</p>"
        "<p>If you did not attempt to sign in, you may ignore this email.</p>"
    )

    payload = {
        "from": sender,
        "to": [str(recipient)],
        "subject": "Your staff sign-in verification code",
        "text": text_body,
        "html": html_body,
    }
    if reply_to:
        payload["reply_to"] = [reply_to]

    try:
        response = requests.post(
            "https://api.resend.com/emails",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            json=payload,
            timeout=(5, 15),
            allow_redirects=False,
        )
    except requests.RequestException as exc:
        # Do not log request headers, API key, OTP, or recipient.
        raise RuntimeError("Unable to reach the Resend email API.") from exc

    if response.status_code < 200 or response.status_code >= 300:
        # Avoid exposing provider response details or secrets to application logs.
        raise RuntimeError(f"Resend rejected the email request (HTTP {response.status_code}).")

    try:
        result = response.json()
    except ValueError as exc:
        raise RuntimeError("Resend returned an invalid response.") from exc

    if not isinstance(result, dict) or not result.get("id"):
        raise RuntimeError("Resend did not confirm email acceptance.")


def _mfa_request_origin_valid():
    # Compare the browser-supplied origin to the configured host without
    # relying on Flask's request.scheme behind Render's HTTPS reverse proxy.
    from urllib.parse import urlsplit

    origin_value = request.headers.get("Origin", "").strip()
    if origin_value:
        parsed = urlsplit(origin_value)
    else:
        referer_value = request.headers.get("Referer", "").strip()
        if not referer_value:
            return False
        parsed = urlsplit(referer_value)

    if not parsed.scheme or not parsed.netloc:
        return False
    if not hmac.compare_digest(parsed.netloc.lower(), request.host.lower()):
        return False
    if os.getenv("RENDER") and parsed.scheme.lower() != "https":
        return False
    return parsed.scheme.lower() in ("http", "https")


app = Flask(__name__)

@app.before_request
def _set_csp_nonce():
    g.csp_nonce = secrets.token_urlsafe(18)

@app.context_processor
def _inject_csp_nonce():
    return {"csp_nonce": getattr(g, "csp_nonce", "")}


# =========================================================
# FLASK / SESSION SECURITY
# =========================================================

FLASK_SECRET_KEY = os.getenv("FLASK_SECRET_KEY", "").strip()
if not FLASK_SECRET_KEY:
    raise RuntimeError("FLASK_SECRET_KEY environment variable is required.")

app.secret_key = FLASK_SECRET_KEY

@app.errorhandler(413)
def request_entity_too_large(error):
    if request.path.startswith("/api/"):
        return jsonify({
            "success": False,
            "error": "Request body is too large. Reduce the import batch size and try again."
        }), 413
    return "Request body is too large.", 413

app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SECURE=os.getenv("SESSION_COOKIE_SECURE", "true" if os.getenv("RENDER") else "false").lower() == "true",
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_REFRESH_EACH_REQUEST=True,
    # Bulk ART/PrEP imports contain nested JSON and clinical history logs.
    # Keep a bounded request limit, configurable per deployment (default 16 MiB).
    MAX_CONTENT_LENGTH=int(os.getenv("MAX_CONTENT_LENGTH", str(16 * 1024 * 1024))),
)

PENDING_LOGIN_TTL = 300

# =========================================================
# DISTRIBUTED AUTHENTICATION RATE LIMITING
# =========================================================
# Firestore is used as the shared counter store so limits remain effective
# across Gunicorn workers and Render instances. No raw IP addresses are stored.
RATE_LIMIT_HMAC_SECRET = os.getenv("RATE_LIMIT_HMAC_SECRET", "").strip()
RATE_LIMIT_COLLECTION = "staff_auth_rate_limits"

def _rate_limit_secret_bytes():
    secret = RATE_LIMIT_HMAC_SECRET.encode("utf-8")
    if len(secret) < 32:
        raise RuntimeError("RATE_LIMIT_HMAC_SECRET must contain at least 32 bytes.")
    return secret

def _rate_limit_client_ip():
    # Render traffic is fronted by Cloudflare. Use its single-address header,
    # not X-Forwarded-For (which can contain caller-supplied values).
    raw_ip = request.headers.get("CF-Connecting-IP", "").strip() if os.getenv("RENDER") else (request.remote_addr or "").strip()
    try:
        return str(ipaddress.ip_address(raw_ip))
    except ValueError as exc:
        raise RuntimeError("Unable to establish a trusted client IP address.") from exc

def _rate_limit_bucket_id(route_key, client_ip, window_start):
    message = f"staff-auth-rate-limit:v1:{route_key}:{client_ip}:{window_start}".encode("utf-8")
    return hmac.new(_rate_limit_secret_bytes(), message, hashlib.sha256).hexdigest()

def _consume_rate_limit(route_key, limit, window_seconds):
    if mother_db is None:
        raise RuntimeError("Rate-limit datastore is unavailable.")
    client_ip = _rate_limit_client_ip()
    now = int(time.time())
    window_start = (now // window_seconds) * window_seconds
    bucket_id = _rate_limit_bucket_id(route_key, client_ip, window_start)
    ref = mother_db.collection(RATE_LIMIT_COLLECTION).document(bucket_id)
    transaction = mother_db.transaction()

    @firestore.transactional
    def increment_bucket(txn):
        snapshot = ref.get(transaction=txn)
        data = snapshot.to_dict() or {} if snapshot.exists else {}
        count = int(data.get("count", 0))
        if count >= limit:
            return False
        txn.set(ref, {
            "count": count + 1,
            "window_start": window_start,
            "expires_at": datetime.fromtimestamp(window_start + (window_seconds * 2), tz=timezone.utc),
        })
        return True

    return increment_bucket(transaction)

def rate_limit_auth(route_key, limit, window_seconds=60):
    def decorator(view_func):
        @wraps(view_func)
        def wrapped(*args, **kwargs):
            try:
                allowed = _consume_rate_limit(route_key, limit, window_seconds)
            except Exception:
                # Fail closed: do not allow authentication traffic when the
                # shared limiter cannot reliably enforce its threshold.
                app.logger.exception("Authentication rate limiter unavailable: route=%s", route_key)
                return jsonify({"success": False, "error": "Authentication service temporarily unavailable."}), 503
            if not allowed:
                response = jsonify({"success": False, "error": "Too many requests. Please wait and try again."})
                response.status_code = 429
                response.headers["Retry-After"] = str(window_seconds - (int(time.time()) % window_seconds))
                return response
            return view_func(*args, **kwargs)
        return wrapped
    return decorator


@app.after_request
def apply_sensitive_api_cache_headers(response):
    # Prevent sensitive API responses from being cached
    sensitive_api_prefixes = (
        "/api/staff/",
        "/api/art/",
        "/api/prep/",
        "/api/profile/",
        "/api/users",
        "/api/provision-user",
        "/api/update-user",
        "/api/delete-user",
        "/api/qr/"
    )

    if request.path.startswith(sensitive_api_prefixes):
        response.headers["Cache-Control"] = (
            "no-store, no-cache, must-revalidate, max-age=0"
        )
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
        response.headers["X-Content-Type-Options"] = "nosniff"

    return response


# =========================================================
# MOTHER FIREBASE
# =========================================================

mother_db = None
mother_app = None

try:
    service_account_json = os.getenv("FIREBASE_SERVICE_ACCOUNT_JSON", "").strip()
    service_account_path = os.getenv("FIREBASE_SERVICE_ACCOUNT_PATH", "serviceAccountKey.json").strip()
    if service_account_json:
        mother_app = firebase_admin.initialize_app(
            credentials.Certificate(json.loads(service_account_json)),
            name="mother"
        )
        mother_db = firestore.client(app=mother_app)
    elif os.path.exists(service_account_path):
        mother_app = firebase_admin.initialize_app(
            credentials.Certificate(service_account_path),
            name="mother"
        )
        mother_db = firestore.client(app=mother_app)
except Exception as error:
    print("Mother Firebase initialization failed:", repr(error))
    mother_db = None

# =========================================================
# TENANT ADMIN APPS
# =========================================================

tenant_apps = {}

def get_facility_admin_sdk(facility_id):
    facility_id = str(facility_id or "").strip()

    if not facility_id or facility_id.lower() == "master":
        raise RuntimeError("Invalid tenant facility.")

    if mother_db is None:
        raise RuntimeError("Mother Firebase is unavailable.")

    if facility_id in tenant_apps:
        return tenant_apps[facility_id]

    facility_snapshot = (
        mother_db
        .collection("facilities")
        .document(facility_id)
        .get()
    )

    if not facility_snapshot.exists:
        raise RuntimeError(
            f"Facility [{facility_id}] does not exist."
        )

    facility_data = (
        facility_snapshot.to_dict()
        or {}
    )

    if facility_data.get("active") is False:
        raise RuntimeError(
            f"Facility [{facility_id}] is inactive."
        )

    firebase_config = facility_data.get(
        "firebase_config",
        {}
    )

    if not isinstance(firebase_config, dict):
        raise RuntimeError(
            f"Invalid Firebase configuration for [{facility_id}]."
        )

    expected_project_id = str(
        firebase_config.get("projectId", "")
    ).strip()

    if not expected_project_id:
        raise RuntimeError(
            f"Missing Firebase project ID for [{facility_id}]."
        )

    env_name = (
        "TENANT_SERVICE_ACCOUNT_"
        + facility_id.upper()
        .replace("-", "_")
        .replace(" ", "_")
    )

    service_account_value = os.getenv(
        env_name,
        ""
    ).strip()

    if not service_account_value:
        raise RuntimeError(
            f"Missing tenant service account configuration "
            f"for {facility_id}."
        )

    if service_account_value.startswith("{"):
        credential_data = json.loads(
            service_account_value
        )
        credential = credentials.Certificate(
            credential_data
        )
    else:
        if not os.path.exists(
            service_account_value
        ):
            raise RuntimeError(
                f"Tenant service account file not found "
                f"for {facility_id}."
            )

        credential = credentials.Certificate(
            service_account_value
        )

    credential_project_id = str(
        getattr(
            credential,
            "project_id",
            ""
        ) or ""
    ).strip()

    if not credential_project_id:
        raise RuntimeError(
            f"Tenant service account for [{facility_id}] "
            f"does not contain a Firebase project ID."
        )

    if credential_project_id != expected_project_id:
        print(
            "🚫 TENANT PROJECT BINDING FAILED:",
            {
                "facility_id": facility_id,
                "expected_project_id": expected_project_id,
                "credential_project_id": credential_project_id
            }
        )

        raise RuntimeError(
            f"Tenant Firebase project mismatch for [{facility_id}]."
        )

    tenant_app = firebase_admin.initialize_app(
        credential,
        name=f"tenant_{facility_id}"
    )

    tenant_apps[facility_id] = tenant_app

    print(
        "✅ TENANT FIREBASE PROJECT VERIFIED:",
        {
            "facility_id": facility_id,
            "project_id": credential_project_id
        }
    )

    return tenant_app

def verify_staff_tenant_token(facility_id, id_token):
    from firebase_admin import auth
    tenant_app = get_facility_admin_sdk(facility_id)
    return auth.verify_id_token(id_token, app=tenant_app, check_revoked=True)

# =========================================================
# LOGIN SECURITY HELPERS
# =========================================================

def clear_pending_login():
    session.pop("pending_login_email", None)
    session.pop("pending_facility_id", None)
    session.pop("pending_login_nonce", None)
    session.pop("pending_login_expires", None)
    session.modified = True

def set_pending_login(email, facility_id):
    session["pending_login_email"] = email
    session["pending_facility_id"] = facility_id
    session["pending_login_nonce"] = secrets.token_urlsafe(32)
    session["pending_login_expires"] = int(time.time()) + PENDING_LOGIN_TTL
    session.modified = True

def get_pending_login():
    email = str(session.get("pending_login_email", "")).strip().lower()
    facility_id = str(session.get("pending_facility_id", "")).strip()
    expires = int(session.get("pending_login_expires", 0) or 0)
    if not email or not facility_id or not expires or time.time() > expires:
        clear_pending_login()
        return None, None
    return email, facility_id

def valid_email(email):
    return bool(email and len(email) <= 254 and "@" in email and " " not in email)

def generic_login_failure(status=200):
    return jsonify({
        "success": False,
        "found": False,
        "error": "Unable to resolve account."
    }), status

# =========================================================
# STAFF LOGIN PAGE
# =========================================================
# =========================================================
# STAFF SESSION PROTECTION
# =========================================================

STAFF_SESSION_MAX_AGE = 8 * 60 * 60
STAFF_SESSION_IDLE_TIMEOUT = 30 * 60  # 30 minutes of inactivity

def require_staff_session():
    staff_uid = str(session.get("staff_uid", "")).strip()
    staff_email = str(session.get("staff_email", "")).strip().lower()
    facility_id = str(session.get("facility_id", "")).strip()
    authenticated_at = int(session.get("authenticated_at", 0) or 0)
    last_activity_at = int(session.get("last_activity_at", 0) or 0)
    now = int(time.time())

    if (
        not staff_uid
        or not staff_email
        or not facility_id
        or not authenticated_at
        or session.get("mfa_verified") is not True
    ):
        session.clear()
        return False

    # Absolute lifetime and inactivity lifetime are separate controls.
    if now - authenticated_at > STAFF_SESSION_MAX_AGE:
        session.clear()
        return False

    # Missing activity timestamps intentionally invalidate older sessions so
    # every authenticated session starts with the new inactivity control.
    if (
        not last_activity_at
        or last_activity_at > now + 60
        or now - last_activity_at > STAFF_SESSION_IDLE_TIMEOUT
    ):
        session.clear()
        return False

    if facility_id.lower() == "master":
        session.clear()
        return False

    if mother_db is None:
        session.clear()
        return False

    try:
        staff_snapshot = (
            mother_db
            .collection("authorized_clinical_staff")
            .document(staff_email)
            .get()
        )

        if not staff_snapshot.exists:
            session.clear()
            return False

        staff_data = staff_snapshot.to_dict() or {}

        stored_uid = str(
            staff_data.get("uid", "")
        ).strip()

        stored_facility = str(
            staff_data.get("facility_id", "")
        ).strip()

        if (
            stored_uid != staff_uid
            or stored_facility != facility_id
            or staff_data.get("accountInitialized") is not True
            or staff_data.get("active", True) is False
        ):
            session.clear()
            return False

        facility_snapshot = (
            mother_db
            .collection("facilities")
            .document(facility_id)
            .get()
        )

        if not facility_snapshot.exists:
            session.clear()
            return False

        facility_data = facility_snapshot.to_dict() or {}

        if facility_data.get("active") is False:
            session.clear()
            return False

        # Refresh inactivity timestamp only after the staff and facility are
        # successfully revalidated against the Mother DB.
        session["last_activity_at"] = now
        session.modified = True
        return True

    except Exception:
        session.clear()
        return False


def staff_required(view_function):
    @wraps(view_function)
    def wrapped_view(*args, **kwargs):
        if not require_staff_session():
            return redirect(url_for("login_page"))
        return view_function(*args, **kwargs)

    return wrapped_view


# =========================================================
# STAFF LOGIN PAGE
# =========================================================
from flask import send_from_directory
import os

@app.route("/favicon.ico")
def favicon():
    return send_from_directory(
        os.path.join(app.root_path, "static"),
        "favicon.ico",
        mimetype="image/vnd.microsoft.icon"
    )

@app.route("/", methods=["GET"])
@app.route("/login", methods=["GET"])
def login_page():
    return render_template("login.html")

@app.route("/landing.html", methods=["GET"])
@staff_required
def landing_page():
    return render_template("landing.html")

@app.route("/selectdb", methods=["GET"])
@staff_required
def selectdb_page():
    return render_template("selectdb.html")


@app.route("/facility", methods=["GET"])
@staff_required
def facility_page():
    # Supply the tenant's Firebase configuration to facility.html, which
    # includes firebase_config.html and expects the firebase_config variable.
    facility_id = str(session.get("facility_id", "")).strip()

    if not facility_id or facility_id.lower() == "master":
        session.clear()
        return redirect(url_for("login_page"))

    if mother_db is None:
        return "Facility database is temporarily unavailable.", 503

    try:
        facility_snapshot = (
            mother_db.collection("facilities")
            .document(facility_id)
            .get()
        )

        if not facility_snapshot.exists:
            session.clear()
            return redirect(url_for("login_page"))

        facility_data = facility_snapshot.to_dict() or {}
        if facility_data.get("active") is False:
            session.clear()
            return redirect(url_for("login_page"))

        firebase_config = facility_data.get("firebase_config", {})
        if not isinstance(firebase_config, dict):
            firebase_config = {}

        return render_template(
            "facility.html",
            firebase_config=firebase_config,
        )
    except Exception:
        app.logger.exception("Unable to load facility page configuration")
        return "Unable to load facility configuration. Please try again.", 503


@app.route("/reports", methods=["GET"])
@staff_required
def reports_page():
    return render_template("reports.html")



@app.route("/profile", methods=["GET"])
@staff_required
def profile_page():
    facility_id = str(session.get("facility_id", "")).strip()

    if not facility_id or facility_id.lower() == "master":
        session.clear()
        return redirect(url_for("login_page"))

    if mother_db is None:
        return "Facility database is temporarily unavailable.", 503

    try:
        facility_snapshot = (
            mother_db.collection("facilities")
            .document(facility_id)
            .get()
        )

        if not facility_snapshot.exists:
            session.clear()
            return redirect(url_for("login_page"))

        facility_data = facility_snapshot.to_dict() or {}

        if facility_data.get("active") is False:
            session.clear()
            return redirect(url_for("login_page"))

        firebase_config = facility_data.get("firebase_config", {})

        if not isinstance(firebase_config, dict):
            return "Invalid Firebase configuration.", 503

        return render_template(
            "profile.html",
            firebase_config=firebase_config
        )

    except Exception:
        app.logger.exception("Unable to load profile page configuration")
        return "Unable to load profile page. Please try again.", 503



@app.route("/resources", methods=["GET"])
@staff_required
def resources_page():
    return render_template("resources.html")

# =========================================================
# RESOLVE STAFF FACILITY
# =========================================================

@app.route("/api/resolve-user", methods=["POST"])
@rate_limit_auth("resolve_user", 10)

def resolve_user():
    try:
        # This pre-authentication endpoint accepts only same-origin JSON POSTs.
        # Email addresses must never be placed in URLs/query strings.
        if not _mfa_request_origin_valid():
            return generic_login_failure(403)
        if not request.is_json:
            return generic_login_failure(400)
        if mother_db is None:
            return generic_login_failure(503)

        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            return generic_login_failure(400)
        email = str(payload.get("email", "")).strip().lower()
        if not valid_email(email):
            clear_pending_login()
            return generic_login_failure()

        staff_snapshot = mother_db.collection("authorized_clinical_staff").document(email).get()
        if not staff_snapshot.exists:
            clear_pending_login()
            return generic_login_failure()

        staff_data = staff_snapshot.to_dict() or {}
        facility_id = str(staff_data.get("facility_id", "")).strip()

        if (
            not facility_id
            or facility_id.lower() == "master"
            or facility_id.upper() == "NONE SELECTED"
            or staff_data.get("accountInitialized") is not True
            or staff_data.get("active", True) is False
        ):
            clear_pending_login()
            return generic_login_failure()

        facility_snapshot = mother_db.collection("facilities").document(facility_id).get()
        if not facility_snapshot.exists:
            clear_pending_login()
            return generic_login_failure()

        facility_data = facility_snapshot.to_dict() or {}
        if facility_data.get("active") is False:
            clear_pending_login()
            return generic_login_failure()

        set_pending_login(email, facility_id)
        # Keep tenant identifiers out of the pre-authentication response.
        # The following same-origin pending-login config endpoint supplies the
        # Firebase configuration after the server has bound the pending login.
        return jsonify({"success": True, "ready": True}), 200

    except Exception as error:
        print("Staff facility resolution failed:", repr(error))
        clear_pending_login()
        return generic_login_failure(503)

# =========================================================
# TENANT FIREBASE CONFIG
# =========================================================

@app.route("/api/login/firebase-config", methods=["GET"])
def staff_login_firebase_config():
    try:
        if mother_db is None:
            return jsonify({"success": False, "error": "Authentication service unavailable."}), 503

        email, facility_id = get_pending_login()
        if not email or not facility_id:
            return jsonify({"success": False, "error": "Login session has expired. Please try again."}), 401

        staff_snapshot = mother_db.collection("authorized_clinical_staff").document(email).get()
        if not staff_snapshot.exists:
            clear_pending_login()
            return jsonify({"success": False, "error": "Unable to resolve account."}), 403

        staff_data = staff_snapshot.to_dict() or {}
        if (
            str(staff_data.get("facility_id", "")).strip() != facility_id
            or staff_data.get("accountInitialized") is not True
        ):
            clear_pending_login()
            return jsonify({"success": False, "error": "Invalid tenant authentication context."}), 403

        facility_snapshot = mother_db.collection("facilities").document(facility_id).get()
        if not facility_snapshot.exists:
            return jsonify({"success": False, "error": "Facility node is not available."}), 404

        facility_data = facility_snapshot.to_dict() or {}
        if facility_data.get("active") is False:
            return jsonify({"success": False, "error": "Facility authentication is unavailable."}), 403

        firebase_config = facility_data.get("firebase_config", {})
        if not isinstance(firebase_config, dict):
            return jsonify({"success": False, "error": "Invalid facility Firebase configuration."}), 500

        required = ("apiKey", "authDomain", "projectId", "appId")
        if not all(str(firebase_config.get(key, "")).strip() for key in required):
            return jsonify({"success": False, "error": "Incomplete facility Firebase configuration."}), 500

        return jsonify({
            "success": True,
            "facility_id": facility_id,
            "facility_name": facility_data.get("facility_name", facility_id),
            "firebase": firebase_config
        }), 200

    except Exception as error:
        print("Staff tenant config failed:", repr(error))
        return jsonify({"success": False, "error": "Unable to initialize facility authentication."}), 503

# =========================================================
# ESTABLISH STAFF SESSION
# =========================================================

@app.route("/api/staff/session", methods=["POST"])
@rate_limit_auth("staff_session", 5)

def establish_staff_session():
    try:
        if not _mfa_request_origin_valid():
            return jsonify({"success": False, "error": "Invalid request origin."}), 403
        if mother_db is None:
            return jsonify({"success": False, "error": "Authentication service unavailable."}), 503
        _mfa_secret_bytes()

        email, facility_id = get_pending_login()
        pending_nonce = str(session.get("pending_login_nonce", "")).strip()
        if not email or not facility_id or not pending_nonce:
            session.clear()
            return jsonify({"success": False, "error": "Login session expired. Please sign in again."}), 401

        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            return jsonify({"success": False, "error": "Invalid authentication request."}), 400
        id_token = str(payload.get("id_token", "")).strip()
        if not id_token or len(id_token) > 8192:
            return jsonify({"success": False, "error": "Firebase authentication token is required."}), 401

        decoded_token = verify_staff_tenant_token(facility_id, id_token)
        uid = str(decoded_token.get("uid", "")).strip()
        token_email = str(decoded_token.get("email", "")).strip().lower()
        if not uid or not token_email or token_email != email:
            clear_pending_login()
            return jsonify({"success": False, "error": "Authenticated account does not match login request."}), 403

        staff_ref = mother_db.collection("authorized_clinical_staff").document(email)
        staff_snapshot = staff_ref.get()
        if not staff_snapshot.exists:
            clear_pending_login()
            return jsonify({"success": False, "error": "Security verification failed."}), 403
        staff_data = staff_snapshot.to_dict() or {}
        if (
            str(staff_data.get("uid", "")).strip() != uid
            or str(staff_data.get("facility_id", "")).strip() != facility_id
            or staff_data.get("accountInitialized") is not True
            or staff_data.get("active", True) is False
        ):
            clear_pending_login()
            return jsonify({"success": False, "error": "Security verification failed."}), 403

        facility_snapshot = mother_db.collection("facilities").document(facility_id).get()
        if not facility_snapshot.exists or (facility_snapshot.to_dict() or {}).get("active") is False:
            clear_pending_login()
            return jsonify({"success": False, "error": "Facility authentication is unavailable."}), 403

        otp = f"{secrets.randbelow(1_000_000):06d}"
        challenge_id = secrets.token_urlsafe(32)
        now = int(time.time())
        challenge = {
            "uid": uid,
            "email": token_email,
            "facility_id": facility_id,
            "pending_nonce_hash": hashlib.sha256(pending_nonce.encode("utf-8")).hexdigest(),
            "otp_digest": _mfa_digest(challenge_id, otp),
            "created_at": now,
            "expires_at": now + MFA_CHALLENGE_TTL,
            "attempts": 0,
            "resends": 0,
            "last_sent_at": now,
            "status": "pending",
        }
        challenge_ref = mother_db.collection("staff_mfa_challenges").document(challenge_id)
        challenge_ref.set(challenge)

        try:
            _mfa_send_email(token_email, otp)
        except Exception:
            challenge_ref.update({"status": "delivery_failed"})
            app.logger.exception("Staff MFA email delivery failed")
            return jsonify({"success": False, "error": "Unable to send verification email. Please try again later."}), 503

        session["pending_mfa_challenge_id"] = challenge_id
        session["pending_mfa_uid"] = uid
        session["pending_mfa_email"] = token_email
        session["pending_mfa_facility_id"] = facility_id
        session["pending_mfa_nonce_hash"] = challenge["pending_nonce_hash"]
        session.modified = True

        return jsonify({
            "success": True,
            "mfa_required": True,
            "masked_email": token_email[:2] + "***" + token_email[token_email.find("@"):] if "@" in token_email else "***",
            "expires_in": MFA_CHALLENGE_TTL,
            "facility_id": facility_id,
        }), 200
    except Exception:
        app.logger.exception("Staff MFA challenge creation failed")
        return jsonify({"success": False, "error": "Unable to start staff verification. Please sign in again."}), 403


@app.route("/api/staff/mfa/verify", methods=["POST"])
@rate_limit_auth("staff_mfa_verify", 10)

def verify_staff_mfa():
    try:
        if not _mfa_request_origin_valid():
            return jsonify({"success": False, "error": "Invalid request origin."}), 403
        if mother_db is None:
            return jsonify({"success": False, "error": "Authentication service unavailable."}), 503
        _mfa_secret_bytes()

        payload = request.get_json(silent=True)
        otp = str((payload or {}).get("otp", "")).strip() if isinstance(payload, dict) else ""
        if not re.fullmatch(r"\d{6}", otp):
            return jsonify({"success": False, "error": "Enter the 6-digit verification code."}), 400

        challenge_id = str(session.get("pending_mfa_challenge_id", "")).strip()
        uid = str(session.get("pending_mfa_uid", "")).strip()
        email = str(session.get("pending_mfa_email", "")).strip().lower()
        facility_id = str(session.get("pending_mfa_facility_id", "")).strip()
        nonce_hash = str(session.get("pending_mfa_nonce_hash", "")).strip()
        pending_nonce = str(session.get("pending_login_nonce", "")).strip()
        if not all((challenge_id, uid, email, facility_id, nonce_hash, pending_nonce)):
            return jsonify({"success": False, "error": "Verification session expired. Sign in again."}), 401
        if not hmac.compare_digest(nonce_hash, hashlib.sha256(pending_nonce.encode("utf-8")).hexdigest()):
            session.clear()
            return jsonify({"success": False, "error": "Verification session is invalid. Sign in again."}), 401

        challenge_ref = mother_db.collection("staff_mfa_challenges").document(challenge_id)
        transaction = mother_db.transaction()

        @firestore.transactional
        def consume_challenge(txn):
            snap = challenge_ref.get(transaction=txn)
            if not snap.exists:
                return "invalid", None
            data = snap.to_dict() or {}
            now = int(time.time())
            if data.get("status") != "pending" or int(data.get("expires_at", 0)) < now:
                return "expired", None
            if (
                data.get("uid") != uid or data.get("email") != email
                or data.get("facility_id") != facility_id
                or data.get("pending_nonce_hash") != nonce_hash
            ):
                return "invalid", None
            attempts = int(data.get("attempts", 0))
            if attempts >= MFA_MAX_ATTEMPTS:
                txn.update(challenge_ref, {"status": "locked"})
                return "locked", None
            expected = str(data.get("otp_digest", ""))
            supplied = _mfa_digest(challenge_id, otp)
            if not hmac.compare_digest(expected, supplied):
                attempts += 1
                txn.update(challenge_ref, {
                    "attempts": attempts,
                    "status": "locked" if attempts >= MFA_MAX_ATTEMPTS else "pending",
                })
                return ("locked" if attempts >= MFA_MAX_ATTEMPTS else "wrong"), None
            txn.update(challenge_ref, {"status": "consumed", "consumed_at": now})
            return "ok", data

        result, challenge_data = consume_challenge(transaction)
        if result != "ok":
            app.logger.warning("Staff MFA verification rejected: outcome=%s email_hash=%s", result,
                               hashlib.sha256(email.encode("utf-8")).hexdigest()[:16])
            messages = {
                "wrong": "Incorrect verification code. Try again.",
                "locked": "Too many incorrect attempts. Sign in again.",
                "expired": "Verification code expired. Sign in again.",
            }
            return jsonify({"success": False, "error": messages.get(result, "Verification failed. Sign in again.")}), 401

        staff_snapshot = mother_db.collection("authorized_clinical_staff").document(email).get()
        facility_snapshot = mother_db.collection("facilities").document(facility_id).get()
        if not staff_snapshot.exists or not facility_snapshot.exists:
            session.clear()
            return jsonify({"success": False, "error": "Staff authorization could not be revalidated."}), 403
        staff_data = staff_snapshot.to_dict() or {}
        facility_data = facility_snapshot.to_dict() or {}
        if (
            str(staff_data.get("uid", "")).strip() != uid
            or str(staff_data.get("facility_id", "")).strip() != facility_id
            or staff_data.get("accountInitialized") is not True
            or staff_data.get("active", True) is False
            or facility_data.get("active") is False
        ):
            session.clear()
            return jsonify({"success": False, "error": "Staff authorization could not be revalidated."}), 403

        clearance = str(staff_data.get("clearancePermission", "Viewer")).strip()
        position = str(staff_data.get("positionRole", "Staff")).strip()
        name = str(staff_data.get("lastNameFirstName", staff_data.get("name", email))).strip() or email
        session.clear()
        session["staff_uid"] = uid
        session["staff_email"] = email
        session["facility_id"] = facility_id
        session["staff_clearance"] = clearance
        session["staff_position"] = position
        session["staff_name"] = name
        session["authenticated_at"] = int(time.time())
        session["last_activity_at"] = int(time.time())
        session["mfa_verified"] = True
        session.modified = True

        return jsonify({
            "success": True,
            "facility_id": facility_id,
            "clearancePermission": clearance,
            "positionRole": position,
        }), 200
    except Exception:
        app.logger.exception("Staff MFA verification failed")
        return jsonify({"success": False, "error": "Unable to verify sign-in. Please try again."}), 503


@app.route("/api/staff/mfa/resend", methods=["POST"])
@rate_limit_auth("staff_mfa_resend", 3)

def resend_staff_mfa():
    try:
        if not _mfa_request_origin_valid():
            return jsonify({"success": False, "error": "Invalid request origin."}), 403
        if mother_db is None:
            return jsonify({"success": False, "error": "Authentication service unavailable."}), 503
        _mfa_secret_bytes()
        challenge_id = str(session.get("pending_mfa_challenge_id", "")).strip()
        email = str(session.get("pending_mfa_email", "")).strip().lower()
        uid = str(session.get("pending_mfa_uid", "")).strip()
        facility_id = str(session.get("pending_mfa_facility_id", "")).strip()
        nonce_hash = str(session.get("pending_mfa_nonce_hash", "")).strip()
        if not all((challenge_id, email, uid, facility_id, nonce_hash)):
            return jsonify({"success": False, "error": "Verification session expired. Sign in again."}), 401

        ref = mother_db.collection("staff_mfa_challenges").document(challenge_id)
        snap = ref.get()
        if not snap.exists:
            return jsonify({"success": False, "error": "Verification session expired. Sign in again."}), 401
        data = snap.to_dict() or {}
        now = int(time.time())
        if (
            data.get("status") != "pending" or int(data.get("expires_at", 0)) < now
            or data.get("uid") != uid or data.get("email") != email
            or data.get("facility_id") != facility_id or data.get("pending_nonce_hash") != nonce_hash
        ):
            return jsonify({"success": False, "error": "Verification session expired. Sign in again."}), 401
        if int(data.get("resends", 0)) >= MFA_MAX_RESENDS:
            return jsonify({"success": False, "error": "Resend limit reached. Sign in again."}), 429
        if now - int(data.get("last_sent_at", 0)) < MFA_RESEND_COOLDOWN:
            return jsonify({"success": False, "error": "Please wait before requesting another code."}), 429

        otp = f"{secrets.randbelow(1_000_000):06d}"
        ref.update({
            "otp_digest": _mfa_digest(challenge_id, otp),
            "expires_at": now + MFA_CHALLENGE_TTL,
            "last_sent_at": now,
            "resends": firestore.Increment(1),
            "attempts": 0,
        })
        try:
            _mfa_send_email(email, otp)
        except Exception:
            app.logger.exception("Staff MFA resend email delivery failed")
            return jsonify({"success": False, "error": "Unable to resend verification email. Please try again later."}), 503
        return jsonify({"success": True, "message": "A new verification code has been sent."}), 200
    except Exception:
        app.logger.exception("Staff MFA resend failed")
        return jsonify({"success": False, "error": "Unable to resend verification code."}), 503


@app.route("/api/staff/me", methods=["GET"])
def staff_me():
    if not require_staff_session():
        return jsonify({
            "success": False,
            "error": "Authentication required."
        }), 401

    facility_id = str(session.get("facility_id", "")).strip()
    facility_name = facility_id or "Facility"
    if mother_db is not None and facility_id:
        try:
            facility_snapshot = mother_db.collection("facilities").document(facility_id).get()
            if facility_snapshot.exists:
                facility_data = facility_snapshot.to_dict() or {}
                facility_name = str(
                    facility_data.get("facility_name")
                    or facility_data.get("name")
                    or facility_data.get("displayName")
                    or facility_data.get("display_name")
                    or facility_id
                ).strip() or facility_id
        except Exception as error:
            app.logger.warning("Unable to resolve staff facility display name: %r", error)

    return jsonify({
        "success": True,
        "staff": {
            "uid": session.get("staff_uid"),
            "email": session.get("staff_email"),
            "facility_id": facility_id,
            "facility_name": facility_name,
            "clearance": session.get("staff_clearance"),
            "position": session.get("staff_position"),
            "name": session.get("staff_name"),
        }
    }), 200
# =========================================================
# AUTHENTICATED TENANT FIREBASE CONFIG
# =========================================================


@app.route("/api/firebase-config", methods=["GET"])
def firebase_config():
    if not require_staff_session():
        return jsonify({
            "success": False,
            "error": "Authentication required."
        }), 401

    facility_id = str(session.get("facility_id", "")).strip()

    if not facility_id or facility_id.lower() == "master":
        session.clear()
        return jsonify({
            "success": False,
            "error": "Invalid facility context."
        }), 403

    if mother_db is None:
        return jsonify({
            "success": False,
            "error": "Mother database unavailable."
        }), 503

    try:
        snapshot = (
            mother_db.collection("facilities")
            .document(facility_id)
            .get()
        )

        if not snapshot.exists:
            return jsonify({
                "success": False,
                "error": "Facility not found."
            }), 404

        facility = snapshot.to_dict() or {}

        if facility.get("active") is False:
            return jsonify({
                "success": False,
                "error": "Facility is inactive."
            }), 403

        firebase_config = facility.get("firebase_config", {})

        if not isinstance(firebase_config, dict):
            return jsonify({
                "success": False,
                "error": "Invalid Firebase configuration."
            }), 500

        required_keys = [
            "apiKey", "authDomain", "projectId",
            "storageBucket", "messagingSenderId", "appId"
        ]

        if not all(str(firebase_config.get(k, "")).strip()
                   for k in required_keys):
            return jsonify({
                "success": False,
                "error": "Incomplete Firebase configuration."
            }), 500

        facility_name = str(
            facility.get("facility_name")
            or facility.get("name")
            or facility_id
        ).strip()

        clearance = str(
            session.get("staff_clearance", "Viewer")
        ).strip()

        response = jsonify({
            "success": True,
            "facility_id": facility_id,
            "facility_name": facility_name,
            "name": facility_name,
            "email": str(facility.get("email", "")).strip(),
            "contact_number": str(
                facility.get("contact_number", "")
            ).strip(),
            "address": str(facility.get("address", "")).strip(),
            "clearance": clearance,
            "can_manage_facility": clearance in {
                "Admin", "SuperAdmin"
            },
            "firebase": firebase_config
        })

        response.headers["Cache-Control"] = "no-store, private"
        return response, 200

    except Exception:
        app.logger.exception(
            "Authenticated facility configuration lookup failed."
        )
        return jsonify({
            "success": False,
            "error": "Unable to load facility information."
        }), 503


@app.route("/api/profile", methods=["GET"])
def get_staff_profile():
    """Return the authenticated staff member's own profile."""
    context, error = get_art_staff_context()
    if error:
        return error

    try:
        email = str(context["email"]).strip().lower()
        uid = str(context["uid"]).strip()
        facility_id = str(context["facility_id"]).strip()

        mother_ref = (
            mother_db.collection("authorized_clinical_staff")
            .document(email)
        )
        mother_snap = mother_ref.get()

        if not mother_snap.exists:
            return jsonify({
                "success": False,
                "error": "Staff profile not found."
            }), 404

        mother_data = mother_snap.to_dict() or {}

        if (
            str(mother_data.get("uid", "")).strip() != uid
            or str(mother_data.get("facility_id", "")).strip() != facility_id
            or mother_data.get("accountInitialized") is not True
            or mother_data.get("active", True) is False
        ):
            return jsonify({
                "success": False,
                "error": "Staff authorization could not be verified."
            }), 403

        tenant_app = get_facility_admin_sdk(facility_id)
        tenant_db = firestore.client(app=tenant_app)

        tenant_snap = (
            tenant_db.collection("authorized_clinical_staff")
            .document(email)
            .get()
        )

        tenant_data = tenant_snap.to_dict() or {}

        if (
            not tenant_snap.exists
            or str(tenant_data.get("uid", "")).strip() != uid
            or str(tenant_data.get("facility_id", "")).strip() != facility_id
        ):
            return jsonify({
                "success": False,
                "error": "Tenant staff profile could not be verified."
            }), 403

        response = jsonify({
            "success": True,
            "profile": {
                "name": str(mother_data.get("lastNameFirstName", "")),
                "bday": str(tenant_data.get("bday", "")),
                "email": email,
                "position": str(mother_data.get("positionRole", "")),
                "clearance": str(mother_data.get("clearancePermission", "")),
                "facility_id": facility_id
            }
        })

        response.headers["Cache-Control"] = "no-store"
        return response, 200

    except Exception:
        app.logger.exception("Staff profile retrieval failed.")
        return jsonify({
            "success": False,
            "error": "Unable to load staff profile."
        }), 503
# =========================================================
# FACILITY STAFF USER MANAGEMENT
# =========================================================

FACILITY_USER_CLEARANCES = {"Viewer", "Editor", "Admin"}




@app.route("/api/profile/update", methods=["POST"])
def update_staff_profile():
    """Allow staff to update only their own name and birthdate."""

    context, error = get_art_staff_context()
    if error:
        return error

    if not verify_art_csrf_token():
        return jsonify({
            "success": False,
            "error": "CSRF validation failed."
        }), 403

    payload = request.get_json(silent=True)

    if (
        not isinstance(payload, dict)
        or set(payload.keys()) != {"name", "bday"}
    ):
        return jsonify({
            "success": False,
            "error": "Only name and birthdate may be updated."
        }), 400

    name = payload.get("name")
    bday = payload.get("bday")

    if not isinstance(name, str) or not isinstance(bday, str):
        return jsonify({
            "success": False,
            "error": "Invalid profile values."
        }), 400

    name = name.strip()
    bday = bday.strip()

    if (
        len(name) < 2
        or len(name) > 120
        or any(ord(ch) < 32 or ord(ch) == 127 for ch in name)
    ):
        return jsonify({
            "success": False,
            "error": "Enter a valid staff name (2–120 characters)."
        }), 400

    if bday:
        try:
            parsed = datetime.strptime(bday, "%Y-%m-%d").date()

            if (
                parsed.isoformat() != bday
                or parsed.year < 1900
                or parsed > datetime.now(timezone.utc).date()
            ):
                raise ValueError("Invalid birthdate")

        except ValueError:
            return jsonify({
                "success": False,
                "error": "Enter a valid birthdate."
            }), 400

    try:
        staff_ref = (
            mother_db.collection("authorized_clinical_staff")
            .document(context["email"])
        )

        staff_snapshot = staff_ref.get()

        if not staff_snapshot.exists:
            return jsonify({
                "success": False,
                "error": "Staff profile not found."
            }), 404

        staff_data = staff_snapshot.to_dict() or {}

        if (
            str(staff_data.get("uid", "")).strip() != context["uid"]
            or str(staff_data.get("facility_id", "")).strip()
            != context["facility_id"]
            or staff_data.get("accountInitialized") is not True
            or staff_data.get("active", True) is False
        ):
            session.clear()
            return jsonify({
                "success": False,
                "error": "Staff authorization could not be verified."
            }), 403

        update_data = {
            "lastNameFirstName": name,
            "bday": bday
        }

        # Resolve tenant from authenticated session only.
        tenant_app = get_facility_admin_sdk(context["facility_id"])
        tenant_db = firestore.client(app=tenant_app)

        tenant_ref = (
            tenant_db.collection("authorized_clinical_staff")
            .document(context["email"])
        )

        tenant_snapshot = tenant_ref.get()
        tenant_data = tenant_snapshot.to_dict() or {}

        # Verify tenant identity before allowing any update.
        if (
            not tenant_snapshot.exists
            or str(tenant_data.get("uid", "")).strip() != context["uid"]
            or str(tenant_data.get("facility_id", "")).strip()
            != context["facility_id"]
        ):
            session.clear()
            return jsonify({
                "success": False,
                "error": "Tenant staff authorization could not be verified."
            }), 403

        old_tenant_values = {
            "lastNameFirstName": tenant_data.get(
                "lastNameFirstName",
                staff_data.get("lastNameFirstName", "")
            ),
            "bday": tenant_data.get(
                "bday",
                staff_data.get("bday", "")
            )
        }

        tenant_ref.set(update_data, merge=True)

        try:
            batch = mother_db.batch()
            batch.set(staff_ref, update_data, merge=True)

            audit_ref = mother_db.collection(
                "facility_audit_logs"
            ).document()

            batch.set(audit_ref, {
                "facility_id": context["facility_id"],
                "action": "STAFF_SELF_PROFILE_UPDATE",
                "actor_uid": context["uid"],
                "actor_email": context["email"],
                "changed_fields": ["name", "bday"],
                "timestamp": firestore.SERVER_TIMESTAMP
            })

            batch.commit()

        except Exception:
            try:
                tenant_ref.set(old_tenant_values, merge=True)
            except Exception:
                app.logger.exception(
                    "Profile rollback failed; database reconciliation required."
                )
            raise

        session["staff_name"] = name
        session.modified = True

        return jsonify({
            "success": True,
            "name": name,
            "bday": bday
        }), 200

    except Exception:
        app.logger.exception("Staff self-service profile update failed")
        return jsonify({
            "success": False,
            "error": "Unable to update profile."
        }), 503


def get_facility_user_admin_context():
    """Authorize facility-admin user management and bind it to the session tenant."""
    if not require_staff_session():
        return None, (jsonify({"success": False, "error": "Authentication required."}), 401)

    facility_id = str(session.get("facility_id", "")).strip()
    staff_uid = str(session.get("staff_uid", "")).strip()
    staff_email = str(session.get("staff_email", "")).strip().lower()
    if not facility_id or facility_id.lower() == "master" or not staff_uid or not staff_email:
        session.clear()
        return None, (jsonify({"success": False, "error": "Invalid facility context."}), 403)
    if mother_db is None:
        return None, (jsonify({"success": False, "error": "Mother database unavailable."}), 503)

    try:
        staff_snap = mother_db.collection("authorized_clinical_staff").document(staff_email).get()
        if not staff_snap.exists:
            session.clear()
            return None, (jsonify({"success": False, "error": "Staff authorization could not be verified."}), 403)
        staff = staff_snap.to_dict() or {}
        if (str(staff.get("uid", "")).strip() != staff_uid
                or str(staff.get("facility_id", "")).strip() != facility_id
                or staff.get("accountInitialized") is not True or staff.get("active", True) is False):
            session.clear()
            return None, (jsonify({"success": False, "error": "Staff authorization could not be verified."}), 403)
        clearance = str(staff.get("clearancePermission", "Viewer")).strip()
        if clearance not in {"Admin", "SuperAdmin"}:
            return None, (jsonify({"success": False, "error": "Facility Admin clearance is required to manage staff accounts."}), 403)
        tenant_app = get_facility_admin_sdk(facility_id)
        return {
            "facility_id": facility_id,
            "uid": staff_uid,
            "email": staff_email,
            "name": str(staff.get("lastNameFirstName", staff.get("name", staff_email))).strip() or staff_email,
            "clearance": clearance,
            "tenant_app": tenant_app,
            "tenant_db": firestore.client(app=tenant_app),
        }, None
    except Exception as exc:
        app.logger.exception("Facility user admin context failed: %r", exc)
        return None, (jsonify({"success": False, "error": "Unable to initialize facility user management."}), 503)


def facility_user_profile(uid, email, name, bday, position, permission, facility_id, assigned_signature=None):
    """Tenant staff profile matching the SuperAdmin provisioning contract."""
    return {
        "uid": uid,
        "email": email,
        "lastNameFirstName": name,
        "bday": bday or "",
        "positionRole": position or "Staff",
        "clearancePermission": permission,
        "facility_id": facility_id,
        "accountInitialized": True,
        "active": True,
        "assignedSignature": assigned_signature or f"USER-{uid[:6].upper()}",
    }


@app.route("/api/users", methods=["GET"])
def facility_list_users():
    context, error = get_facility_user_admin_context()
    if error:
        return error
    requested_facility = str(request.args.get("facility_id", "")).strip()
    if requested_facility and requested_facility != context["facility_id"]:
        return jsonify({"success": False, "error": "You cannot access users from another facility."}), 403
    try:
        docs = context["tenant_db"].collection("authorized_clinical_staff").stream()
        users = []
        for snap in docs:
            data = snap.to_dict() or {}
            if data.get("accountInitialized") is not True:
                continue
            if str(data.get("facility_id", "")).strip() != context["facility_id"]:
                continue
            users.append({
                "uid": str(data.get("uid", "")),
                "email": str(data.get("email", snap.id)),
                "lastNameFirstName": str(data.get("lastNameFirstName", data.get("name", ""))),
                "positionRole": str(data.get("positionRole", "Staff")),
                "clearancePermission": str(data.get("clearancePermission", "Viewer")),
                "bday": str(data.get("bday", "")),
            })
        users.sort(key=lambda item: item["lastNameFirstName"].casefold())
        return jsonify({"success": True, "facility_id": context["facility_id"], "users": users}), 200
    except Exception as exc:
        app.logger.exception("Facility user list failed: %r", exc)
        return jsonify({"success": False, "error": "Unable to load facility staff accounts."}), 503


@app.route("/api/staff-admin/csrf-token", methods=["GET"])
def staff_admin_csrf_token():
    context, error = get_facility_user_admin_context()
    if error:
        return error
    return jsonify({"success": True, "csrf_token": get_or_create_art_csrf_token()}), 200


@app.route("/api/provision-user", methods=["POST"])
def facility_provision_user():
    context, error = get_facility_user_admin_context()
    if error:
        return error
    if not verify_art_csrf_token():
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"success": False, "error": "Invalid user request."}), 400

    email = str(payload.get("new_email") or payload.get("email") or "").strip().lower()
    name = str(payload.get("name") or "").strip()
    password = str(payload.get("password") or "")
    bday = str(payload.get("bday") or "").strip()
    position = str(payload.get("position") or "Staff").strip() or "Staff"
    permission = str(payload.get("permission") or "Editor").strip()
    if not valid_email(email):
        return jsonify({"success": False, "error": "Enter a valid email address."}), 400
    if len(name) < 2:
        return jsonify({"success": False, "error": "Full name is required."}), 400
    if len(password) < 6:
        return jsonify({"success": False, "error": "Password must contain at least 6 characters."}), 400
    if permission not in FACILITY_USER_CLEARANCES:
        return jsonify({"success": False, "error": "Invalid permission clearance."}), 400

    from firebase_admin import auth
    tenant_app = context["tenant_app"]
    tenant_db = context["tenant_db"]
    created_uid = None
    try:
        # Prevent duplicate authorization records before creating an Auth account.
        tenant_profile_ref = tenant_db.collection("authorized_clinical_staff").document(email)
        if tenant_profile_ref.get().exists or mother_db.collection("authorized_clinical_staff").document(email).get().exists:
            return jsonify({"success": False, "error": "This email is already registered in the staff directory."}), 409

        user_record = auth.create_user(email=email, password=password, display_name=name, app=tenant_app)
        created_uid = str(user_record.uid).strip()
        if not created_uid:
            raise RuntimeError("Firebase Authentication returned no UID.")
        profile = facility_user_profile(created_uid, email, name, bday, position, permission, context["facility_id"])
        tenant_profile_ref.set(profile)
        try:
            mother_db.collection("authorized_clinical_staff").document(email).set({
                "uid": created_uid,
                "email": email,
                "lastNameFirstName": name,
                "positionRole": position,
                "clearancePermission": permission,
                "facility_id": context["facility_id"],
                "accountInitialized": True,
                "active": True,
            })
        except Exception:
            tenant_profile_ref.delete()
            raise
        return jsonify({"success": True, "uid": created_uid, "message": "Staff account created successfully."}), 201
    except Exception as exc:
        app.logger.exception("Facility staff provisioning failed: %r", exc)
        if created_uid:
            try:
                tenant_db.collection("authorized_clinical_staff").document(email).delete()
            except Exception:
                pass
            try:
                auth.delete_user(created_uid, app=tenant_app)
            except Exception:
                pass
        message = str(exc)
        if "EMAIL_EXISTS" in message.upper() or "already exists" in message.lower():
            return jsonify({"success": False, "error": "This email is already registered in the facility's Firebase Authentication."}), 409
        return jsonify({"success": False, "error": "Unable to create staff account. Check the facility Firebase configuration and server logs."}), 503


@app.route("/api/update-user", methods=["POST"])
def facility_update_user():
    context, error = get_facility_user_admin_context()
    if error:
        return error
    if not verify_art_csrf_token():
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"success": False, "error": "Invalid user request."}), 400

    uid = str(payload.get("uid") or "").strip()
    old_email = str(payload.get("old_email") or "").strip().lower()
    email = str(payload.get("new_email") or payload.get("email") or "").strip().lower()
    name = str(payload.get("name") or "").strip()
    password = str(payload.get("password") or "")
    bday = str(payload.get("bday") or "").strip()
    position = str(payload.get("position") or "Staff").strip() or "Staff"
    permission = str(payload.get("permission") or "Editor").strip()
    if not uid or not valid_email(email) or len(name) < 2:
        return jsonify({"success": False, "error": "UID, valid email, and full name are required."}), 400
    if password and len(password) < 6:
        return jsonify({"success": False, "error": "A new password must contain at least 6 characters."}), 400
    if permission not in FACILITY_USER_CLEARANCES:
        return jsonify({"success": False, "error": "Invalid permission clearance."}), 400
    if uid == context["uid"] and permission != "Admin":
        return jsonify({"success": False, "error": "You cannot remove your own Admin clearance."}), 400

    from firebase_admin import auth
    tenant_app = context["tenant_app"]
    tenant_db = context["tenant_db"]
    try:
        user_record = auth.get_user(uid, app=tenant_app)
        actual_old_email = str(user_record.email or old_email).strip().lower()
        old_email = old_email or actual_old_email
        if actual_old_email != old_email:
            return jsonify({"success": False, "error": "The selected account email no longer matches. Refresh the staff list and try again."}), 409
        if email != old_email:
            if tenant_db.collection("authorized_clinical_staff").document(email).get().exists or mother_db.collection("authorized_clinical_staff").document(email).get().exists:
                return jsonify({"success": False, "error": "A staff account with the new email already exists."}), 409

        old_profile_ref = tenant_db.collection("authorized_clinical_staff").document(old_email)
        old_profile_snap = old_profile_ref.get()
        old_profile = old_profile_snap.to_dict() or {}
        if not old_profile_snap.exists or str(old_profile.get("uid", "")).strip() != uid or str(old_profile.get("email", old_email)).strip().lower() != old_email or str(old_profile.get("facility_id", "")).strip() != context["facility_id"]:
            return jsonify({"success": False, "error": "The selected account does not belong to this facility."}), 403
        if str(old_profile.get("clearancePermission", "Viewer")).strip() == "SuperAdmin":
            return jsonify({"success": False, "error": "SuperAdmin accounts cannot be modified through facility user management."}), 403

        auth.update_user(uid, email=email, display_name=name, **({"password": password} if password else {}), app=tenant_app)
        # Preserve the existing activation state. Editing a deactivated account
        # must never reactivate it as a side effect.
        preserved_active = old_profile.get("active", True) is not False
        profile = facility_user_profile(
            uid, email, name, bday or str(old_profile.get("bday", "")), position, permission,
            context["facility_id"], str(old_profile.get("assignedSignature") or f"USER-{uid[:6].upper()}")
        )
        profile["active"] = preserved_active
        tenant_db.collection("authorized_clinical_staff").document(email).set(profile)
        mother_db.collection("authorized_clinical_staff").document(email).set({
            "uid": uid,
            "email": email,
            "lastNameFirstName": name,
            "positionRole": position,
            "clearancePermission": permission,
            "facility_id": context["facility_id"],
            "accountInitialized": True,
            "active": preserved_active,
        })

        # Invalidate Firebase refresh tokens after credential changes. This
        # revokes refresh-token use; it does not replace server-side session
        # revocation, which remains a separate control to implement.
        auth.revoke_refresh_tokens(uid, app=tenant_app)
        if old_email and old_email != email:
            old_profile_ref.delete()
            mother_db.collection("authorized_clinical_staff").document(old_email).delete()
        return jsonify({"success": True, "uid": uid, "message": "Staff account updated successfully."}), 200
    except Exception as exc:
        app.logger.exception("Facility staff update failed: %r", exc)
        return jsonify({"success": False, "error": "Unable to update staff account. Check the facility Firebase configuration and server logs."}), 503


@app.route("/api/delete-user", methods=["POST"])
def facility_delete_user():
    context, error = get_facility_user_admin_context()
    if error:
        return error
    if not verify_art_csrf_token():
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"success": False, "error": "Invalid delete request."}), 400
    uid = str(payload.get("uid") or "").strip()
    email = str(payload.get("email") or "").strip().lower()
    if not uid or not valid_email(email):
        return jsonify({"success": False, "error": "A valid staff UID and email are required."}), 400
    if uid == context["uid"]:
        return jsonify({"success": False, "error": "You cannot delete your own active staff account."}), 400

    from firebase_admin import auth
    try:
        tenant_app = context["tenant_app"]
        tenant_db = context["tenant_db"]
        user_record = auth.get_user(uid, app=tenant_app)
        if str(user_record.email or "").strip().lower() != email:
            return jsonify({"success": False, "error": "The selected account email no longer matches. Refresh the staff list and try again."}), 409
        tenant_profile_ref = tenant_db.collection("authorized_clinical_staff").document(email)
        tenant_profile = tenant_profile_ref.get()
        tenant_data = tenant_profile.to_dict() or {}
        if (not tenant_profile.exists
                or str(tenant_data.get("uid", "")).strip() != uid
                or str(tenant_data.get("facility_id", "")).strip() != context["facility_id"]):
            return jsonify({"success": False, "error": "The selected account does not belong to this facility."}), 403
        if str(tenant_data.get("clearancePermission", "Viewer")).strip() == "SuperAdmin":
            return jsonify({"success": False, "error": "SuperAdmin accounts cannot be deleted through facility user management."}), 403
        staff_ref = mother_db.collection("authorized_clinical_staff").document(email)
        staff_snap = staff_ref.get()
        if staff_snap.exists:
            staff_data = staff_snap.to_dict() or {}
            if str(staff_data.get("uid", "")).strip() != uid or str(staff_data.get("facility_id", "")).strip() != context["facility_id"]:
                return jsonify({"success": False, "error": "The central staff identity does not match this facility account."}), 403
        auth.delete_user(uid, app=tenant_app)
        tenant_profile_ref.delete()
        staff_snap = staff_ref.get()
        if staff_snap.exists:
            staff_data = staff_snap.to_dict() or {}
            if str(staff_data.get("uid", "")).strip() == uid and str(staff_data.get("facility_id", "")).strip() == context["facility_id"]:
                staff_ref.delete()
        return jsonify({"success": True, "message": "Staff account successfully removed."}), 200
    except Exception as exc:
        app.logger.exception("Facility staff deletion failed: %r", exc)
        return jsonify({"success": False, "error": "Unable to remove staff account. Check the facility Firebase configuration and server logs."}), 503


# =========================================================
# ART DATABASE — SERVER-SIDE SECURITY BOUNDARY
# =========================================================

ART_CSRF_SESSION_KEY = "art_csrf_token"
ART_MAX_UIC_LENGTH = 128
ART_MAX_STRING_LENGTH = 4000
ART_MAX_LOG_ITEMS = 250
ART_ALLOWED_ROLES = {"Viewer", "Editor", "Admin", "SuperAdmin"}
ART_WRITE_ROLES = {"Editor", "Admin", "SuperAdmin"}
ART_ARCHIVE_ROLES = {"Admin", "SuperAdmin"}

ART_DEMOGRAPHIC_FIELDS = {
    "lastName", "firstName", "middleName", "suffix", "sex", "kp",
    "bday", "contactNumber", "emailAddress", "address", "philhealthNumber",
    "ohasisUrl", "inception", "incDate", "incFrom", "outcome", "outDate",
    "outTo", "t0Date", "t0Result", "modeOfTransmission", "hasOi", "artDate", "artRegimen", "artBy",
    "iptChecked", "iptStartDate", "iptEndDate", "cptChecked", "cptStartDate",
    "cptEndDate", "tbStatus", "tbTreatmentStart", "tbTreatmentCompleted",
    "confirmatoryStatus", "confirmatoryResult", "confirmatoryDate",
    "confirmatoryCode", "dispenseDate", "pillsDispensed", "dispensedBy",
    "cd4Logs", "vlLogs", "oiLogs", "stiLogs", "refillLogs",
    "generated_serial_code", "meta_counters_state"
}

ART_REGISTRY_FIELDS = {
    "artEnrollmentDate", "vlStatus", "vlValue", "latestCd4Count",
    "pillsRemaining", "retentionStatus", "nextRefillDate",
    "generated_serial_code", "meta_counters_state"
}


def art_json_safe(value, depth=0):
    """Allow only JSON-like primitives/containers with bounded size."""
    if depth > 6:
        raise ValueError("ART payload nesting is too deep.")
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        if len(value) > ART_MAX_STRING_LENGTH:
            raise ValueError("ART text field is too long.")
        return value
    if isinstance(value, list):
        if len(value) > ART_MAX_LOG_ITEMS:
            raise ValueError("ART history contains too many entries.")
        return [art_json_safe(item, depth + 1) for item in value]
    if isinstance(value, dict):
        if len(value) > 100:
            raise ValueError("ART object contains too many fields.")
        clean = {}
        for key, item in value.items():
            key = str(key)
            if len(key) > 128:
                raise ValueError("ART field name is too long.")
            clean[key] = art_json_safe(item, depth + 1)
        return clean
    raise ValueError("Unsupported ART data type.")


def get_art_staff_context(required_roles=None):
    """Revalidate staff session and current Mother DB authorization."""
    if not require_staff_session():
        return None, (jsonify({"success": False, "error": "Authentication required."}), 401)

    facility_id = str(session.get("facility_id", "")).strip()
    staff_uid = str(session.get("staff_uid", "")).strip()
    staff_email = str(session.get("staff_email", "")).strip().lower()

    if not facility_id or facility_id.lower() == "master" or not staff_uid or not staff_email:
        session.clear()
        return None, (jsonify({"success": False, "error": "Invalid staff context."}), 403)

    if mother_db is None:
        return None, (jsonify({"success": False, "error": "Mother database unavailable."}), 503)

    try:
        snapshot = mother_db.collection("authorized_clinical_staff").document(staff_email).get()
        if not snapshot.exists:
            session.clear()
            return None, (jsonify({"success": False, "error": "Staff authorization could not be verified."}), 403)

        staff = snapshot.to_dict() or {}
        role = str(staff.get("clearancePermission", "Viewer")).strip()
        stored_uid = str(staff.get("uid", "")).strip()
        stored_facility = str(staff.get("facility_id", "")).strip()

        if (stored_uid != staff_uid or stored_facility != facility_id
                or staff.get("accountInitialized") is not True or staff.get("active", True) is False):
            session.clear()
            return None, (jsonify({"success": False, "error": "Staff authorization could not be verified."}), 403)

        if role not in ART_ALLOWED_ROLES:
            return None, (jsonify({"success": False, "error": "Invalid staff clearance."}), 403)

        if required_roles and role not in set(required_roles):
            return None, (jsonify({"success": False, "error": "Insufficient permissions."}), 403)

        name = str(staff.get("lastNameFirstName", staff.get("name", staff_email))).strip() or staff_email
        return {
            "uid": staff_uid,
            "email": staff_email,
            "facility_id": facility_id,
            "role": role,
            "position": str(staff.get("positionRole", "Staff")).strip(),
            "name": name,
        }, None
    except Exception:
        return None, (jsonify({"success": False, "error": "Unable to verify staff authorization."}), 503)


def get_or_create_art_csrf_token():
    token = session.get(ART_CSRF_SESSION_KEY)
    if not token:
        token = secrets.token_urlsafe(32)
        session[ART_CSRF_SESSION_KEY] = token
        session.modified = True
    return token


def verify_art_csrf_token():
    expected = str(session.get(ART_CSRF_SESSION_KEY, ""))
    supplied = str(request.headers.get("X-CSRF-Token", "")).strip()
    return bool(expected and supplied and hmac.compare_digest(expected, supplied))


def art_normalize_uic(value):
    uic = str(value or "").strip().upper()
    if not uic or len(uic) > ART_MAX_UIC_LENGTH or not re.fullmatch(r"[A-Z0-9._:-]+", uic):
        return None
    return uic


def art_get_tenant_db(facility_id):
    tenant_app = get_facility_admin_sdk(facility_id)
    return firestore.client(app=tenant_app)


def clinical_document_ref(db, facility_id, program, collection_name, uic):
    """Return a tenant-scoped document reference with a keyed, non-reversible ID."""
    return db.collection(collection_name).document(
        document_id(facility_id, program, collection_name, uic)
    )


def clinical_encode(facility_id, program, collection_name, uic, record):
    return encrypt_record(facility_id, program, collection_name, uic, record)


def clinical_encrypt_patch(facility_id, program, collection_name, patch):
    return encrypt_record_patch(facility_id, program, collection_name, patch)


def clinical_decode(facility_id, snapshot, program, collection_name):
    if not snapshot or not snapshot.exists:
        return {}
    return decrypt_record(facility_id, snapshot.to_dict() or {}, program, collection_name)


def art_audit(db, context, action, uic=None):
    """Write compact audit metadata for successful ART CREATE, UPDATE, or ARCHIVE actions only."""
    action = str(action or "").upper()
    if action not in {"CREATE", "UPDATE", "ARCHIVE"}:
        return
    try:
        ref = db.collection("art_audit_logs").document()
        ref.set({
            "event_id": ref.id,
            "action": action,
            "record_type": "ART",
            "uic_bidx": blind_index(context["facility_id"], "uic", uic),
            "facility_id": context["facility_id"],
            "staff_uid": context["uid"],
            "timestamp": datetime.now(timezone.utc).isoformat(),
        })
    except Exception as audit_error:
        # Audit failure must not reverse an already-committed client operation.
        print("ART audit write failed:", repr(audit_error))



@app.route("/dashboard", methods=["GET"])
@app.route("/dbv3.html", methods=["GET"])
@staff_required
def art_dashboard_page():
    return render_template("dbv3.html")

@app.route("/qr-directory", methods=["GET"])
@staff_required
def qr_directory_page():
    response = app.make_response(
        render_template("qr_directory.html")
    )
    response.headers["Cache-Control"] = (
        "no-store, no-cache, must-revalidate, max-age=0"
    )
    response.headers["Pragma"] = "no-cache"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
    return response


@app.route("/api/art/csrf-token", methods=["GET"])
def art_csrf_token():
    context, error = get_art_staff_context()
    if error:
        return error
    return jsonify({"success": True, "csrf_token": get_or_create_art_csrf_token()}), 200


@app.route("/api/art/registry", methods=["GET"])
def art_registry():
    context, error = get_art_staff_context()
    if error:
        return error
    try:
        facility_id = context["facility_id"]
        db = art_get_tenant_db(facility_id)
        registry_docs = list(db.collection("clients_registry").stream())
        demo_docs = {
            snap.id: clinical_decode(facility_id, snap, "ART", "clients_demographics")
            for snap in db.collection("clients_demographics").stream()
        }

        records = []
        for snap in registry_docs:
            registry = clinical_decode(facility_id, snap, "ART", "clients_registry")
            uic = str(registry.get("uic") or "").strip()
            if not uic:
                raise DataEncryptionError("Encrypted ART record is missing its UIC.")
            if registry.get("isArchived", False) is True:
                continue
            demo = demo_docs.get(snap.id, {})
            if demo.get("isArchived", False) is True:
                continue
            records.append({"id": uic, "registry": registry, "demographics": demo})
        return jsonify({"success": True, "facility_id": facility_id, "records": records}), 200
    except Exception as registry_error:
        app.logger.exception(
            "ART REGISTRY LOAD FAILED | facility=%s | error_type=%s",
            context.get("facility_id"), type(registry_error).__name__
        )
        return jsonify({"success": False, "error": "Unable to load ART registry. Verify encryption configuration and server logs."}), 503


@app.route("/api/art/client/lookup", methods=["POST"])
def art_client_lookup():
    context, error = get_art_staff_context()
    if error:
        return error
    if not verify_art_csrf_token():
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403
    payload = request.get_json(silent=True) or {}
    normalized = art_normalize_uic(payload.get("uic"))
    if not normalized:
        return jsonify({"success": False, "error": "Invalid UIC."}), 400
    try:
        facility_id = context["facility_id"]
        db = art_get_tenant_db(facility_id)
        demo_ref = clinical_document_ref(db, facility_id, "ART", "clients_demographics", normalized)
        reg_ref = clinical_document_ref(db, facility_id, "ART", "clients_registry", normalized)
        demo_snap, reg_snap = demo_ref.get(), reg_ref.get()
        if not demo_snap.exists and not reg_snap.exists:
            return jsonify({"success": False, "error": "Client record not found."}), 404
        return jsonify({
            "success": True,
            "uic": normalized,
            "demographics": clinical_decode(facility_id, demo_snap, "ART", "clients_demographics"),
            "registry": clinical_decode(facility_id, reg_snap, "ART", "clients_registry"),
        }), 200
    except Exception as exc:
        app.logger.exception("ART CLIENT LOOKUP FAILED | error_type=%s", type(exc).__name__)
        return jsonify({"success": False, "error": "Unable to load ART client record."}), 503


@app.route("/api/art/client", methods=["POST"])
def art_save_client():
    context, error = get_art_staff_context(ART_WRITE_ROLES)
    if error:
        return error
    if not verify_art_csrf_token():
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403

    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"success": False, "error": "Invalid ART request."}), 400

    uic = art_normalize_uic(payload.get("uic"))
    if not uic:
        return jsonify({"success": False, "error": "Invalid UIC."}), 400

    demographics = payload.get("demographics", {})
    registry = payload.get("registry", {})
    if not isinstance(demographics, dict) or not isinstance(registry, dict):
        return jsonify({"success": False, "error": "Invalid ART record payload."}), 400

    try:
        demographics = art_json_safe(demographics)
        registry = art_json_safe(registry)
        counter_state = art_json_safe(payload.get("meta_counters_state", {}))
        if not isinstance(counter_state, dict):
            counter_state = {}

        demo = {k: v for k, v in demographics.items() if k in ART_DEMOGRAPHIC_FIELDS}
        reg = {k: v for k, v in registry.items() if k in ART_REGISTRY_FIELDS}

        serial = str(demo.get("generated_serial_code") or reg.get("generated_serial_code") or "---").strip()
        if len(serial) > ART_MAX_STRING_LENGTH:
            return jsonify({"success": False, "error": "Invalid client code."}), 400
        demo["generated_serial_code"] = serial
        reg["generated_serial_code"] = serial
        reg.setdefault("artEnrollmentDate", demo.get("artDate", "---"))
        reg.setdefault("retentionStatus", demo.get("outcome", "Active"))

        now = datetime.now(timezone.utc).isoformat()
        demo["lastUpdatedAt"] = now
        demo["lastUpdatedBy"] = context["name"]

        reg["lastUpdatedAt"] = now
        reg["lastUpdatedBy"] = context["name"]

        # A normal save represents an active record.
        # Explicitly clear soft-delete markers so a restored record
        # can become visible in the active registry again.
        demo["isArchived"] = False
        reg["isArchived"] = False

        db = art_get_tenant_db(context["facility_id"])
        is_new_record = payload.get("is_new_record") is True

        # Facility-local duplicate lock: reject a duplicate UIC on creation.
        existing_demo_ref = clinical_document_ref(db, context["facility_id"], "ART", "clients_demographics", uic)
        existing_reg_ref = clinical_document_ref(db, context["facility_id"], "ART", "clients_registry", uic)
        existing_demo = existing_demo_ref.get()
        existing_reg = existing_reg_ref.get()
        existing_demo_data = clinical_decode(context["facility_id"], existing_demo, "ART", "clients_demographics")

        # Server-owned clinical history: append only when a value changes.
        # The authenticated staff identity is always taken from the verified session.
        event_time = datetime.now(timezone.utc).isoformat()
        actor = {
            "by": context["name"],
            "staffUid": context["uid"],
            "staffEmail": context["email"],
            "timestamp": event_time,
        }

        def append_history_if_changed(field, history_field, value_keys, date_key=None):
            old_values = {key: str(existing_demo_data.get(key) or "").strip() for key in value_keys}
            new_values = {key: str(demographics.get(key) or "").strip() for key in value_keys}
            old_date = str(existing_demo_data.get(date_key) or "").strip() if date_key else ""
            new_date = str(demographics.get(date_key) or "").strip() if date_key else ""
            if not any(new_values.values()):
                return
            if old_values == new_values and old_date == new_date:
                return
            history = existing_demo_data.get(history_field, [])
            if not isinstance(history, list):
                history = []
            history = list(history)
            # Bootstrap a legacy snapshot once, even when the current value is unchanged.
            # Never invent a clinical test date when the source date is unavailable.
            if not history and any(old_values.values()):
                legacy = {"date": old_date or str(existing_demo_data.get("lastUpdatedAt") or "")[:10], "legacy": True}
                legacy.update(old_values)
                history.append(legacy)
            # If the current value is unchanged, persist only the one-time legacy snapshot.
            if old_values == new_values and old_date == new_date:
                if history:
                    demographics[history_field] = history[-PREP_MAX_LOG_ITEMS:]
                return
            entry_date = new_date or datetime.now(timezone.utc).date().isoformat()
            entry = {"date": entry_date}
            entry.update(new_values)
            entry.update(actor)
            history.append(entry)
            demographics[history_field] = history[-PREP_MAX_LOG_ITEMS:]

        append_history_if_changed("t0Date", "t0Logs", ("t0Result",), "t0Date")
        append_history_if_changed("serumCreatinine", "creatinineLogs", ("serumCreatinine", "creatinineClearance"), None)

        # Refill attribution is server-authoritative. Existing entries remain unchanged;
        # newly added entries are stamped with the authenticated staff identity.
        incoming_refills = demographics.get("refillLogs", [])
        old_refills = existing_demo_data.get("refillLogs", [])
        if not isinstance(old_refills, list):
            old_refills = []
        if isinstance(incoming_refills, list):
            old_keys = {(str(x.get("date", "")), str(x.get("pills", ""))) for x in old_refills if isinstance(x, dict)}
            secured_refills = []
            new_refill_added = False
            for item in incoming_refills[-PREP_MAX_LOG_ITEMS:]:
                if not isinstance(item, dict):
                    continue
                clean_item = dict(item)
                key = (str(clean_item.get("date", "")), str(clean_item.get("pills", "")))
                if key not in old_keys:
                    clean_item.update(actor)
                    clean_item["by"] = context["name"]
                    new_refill_added = True
                secured_refills.append(clean_item)
            demographics["refillLogs"] = secured_refills
            if new_refill_added:
                demographics["dispensedBy"] = context["name"]

        if is_new_record and (existing_demo.exists or existing_reg.exists):
            return jsonify({
                "success": False,
                "error": f"UIC already exists check [{uic}]",
                "duplicate": {"field": "UIC", "value": uic, "existing_uic": uic}
            }), 409

        # Client Code must be unique within this facility, including on edits;
        # a record is allowed to retain its own current code.
        if serial and serial != "---":
            code_index = blind_index(context["facility_id"], "client_code", serial)
            current_document_id = document_id(context["facility_id"], "ART", "clients_registry", uic)
            for collection_name in ("clients_demographics", "clients_registry"):
                matches = db.collection(collection_name).where("client_code_bidx", "==", code_index).stream()
                for match in matches:
                    if match.id != current_document_id:
                        existing_record = clinical_decode(context["facility_id"], match, "ART", collection_name)
                        return jsonify({
                            "success": False,
                            "error": f"Client Code already exists check [{serial}]",
                            "duplicate": {"field": "Client Code", "value": serial, "existing_uic": existing_record.get("uic", "")}
                        }), 409
        audit_action = "UPDATE" if (existing_demo.exists or existing_reg.exists) else "CREATE"
        batch = db.batch()
        batch.set(existing_demo_ref, clinical_encode(context["facility_id"], "ART", "clients_demographics", uic, demo), merge=True)
        batch.set(existing_reg_ref, clinical_encode(context["facility_id"], "ART", "clients_registry", uic, reg), merge=True)
        batch.set(db.collection("facility_profile").document("serial_counters"), {
            "meta_counters_state_enc": encrypt_value(
                context["facility_id"], counter_state,
                "facility-profile:serial-counters:meta_counters_state"
            ),
            # Remove older plaintext counter/client-code fields if present.
            "meta_counters_state": firestore.DELETE_FIELD,
            "last_generated_code": firestore.DELETE_FIELD,
            "last_recorded_year": datetime.now().year,
            "lastUpdatedAt": now,
            "lastUpdatedBy": context["name"],
        }, merge=True)
        batch.commit()
        art_audit(db, context, audit_action, uic)
        return jsonify({"success": True, "uic": uic, "facility_id": context["facility_id"]}), 200
    except ValueError as exc:
        return jsonify({"success": False, "error": str(exc)}), 400
    except Exception:
        return jsonify({"success": False, "error": "Unable to save ART client record."}), 503


@app.route("/api/art/client/archive", methods=["POST"])
def art_delete_client():
    """
    Soft-delete an ART client.

    The source documents are NEVER physically deleted.

    Flow:
        1. Read the current demographics + registry records.
        2. Save a complete historical snapshot to deleted_logs.
        3. Mark both source documents as isArchived=True.
        4. Keep the original documents intact for restore/audit.
    """
    context, error = get_art_staff_context(ART_ARCHIVE_ROLES)
    if error:
        return error

    if not verify_art_csrf_token():
        return jsonify({
            "success": False,
            "error": "CSRF validation failed."
        }), 403

    delete_payload = request.get_json(silent=True) or {}
    normalized = art_normalize_uic(delete_payload.get("uic"))
    if not normalized:
        return jsonify({
            "success": False,
            "error": "Invalid UIC."
        }), 400

    try:
        db = art_get_tenant_db(context["facility_id"])

        demo_ref = clinical_document_ref(db, context["facility_id"], "ART", "clients_demographics", normalized)
        reg_ref = clinical_document_ref(db, context["facility_id"], "ART", "clients_registry", normalized)

        demo_snap = demo_ref.get()
        reg_snap = reg_ref.get()

        if not demo_snap.exists and not reg_snap.exists:
            return jsonify({
                "success": True,
                "deleted": False,
                "archived": False,
                "uic": normalized
            }), 200

        demo_data = clinical_decode(context["facility_id"], demo_snap, "ART", "clients_demographics")
        reg_data = clinical_decode(context["facility_id"], reg_snap, "ART", "clients_registry")

        # Prevent repeatedly archiving an already archived record.
        if (
            demo_data.get("isArchived", False) is True
            or reg_data.get("isArchived", False) is True
        ):
            return jsonify({
                "success": True,
                "deleted": False,
                "archived": True,
                "already_archived": True,
                "uic": normalized
            }), 200

        now = datetime.now(timezone.utc).isoformat()

        archive_ref = db.collection("deleted_logs").document(
            "ART_ARCHIVE_" + secrets.token_urlsafe(24)
        )

        archive_payload = {
            "record_type": "ART",
            "archiveVersion": 1,
            "uic_reference_key": normalized,
            "archivedAtTimestamp": now,
            "deletedBy": context["name"],
            "deletedByUid": context["uid"],
            "deletedByEmail": context["email"],
            "facility_id": context["facility_id"],

            # Full historical snapshots for recovery/export.
            "historicalDemographics": demo_data,
            "historicalRegistryMetrics": reg_data,

            "auditMeta": {
                "lastUpdatedBy": (
                    demo_data.get(
                        "dispensedBy",
                        demo_data.get(
                            "lastUpdatedBy",
                            "Unspecified staff"
                        )
                    )
                    if demo_snap.exists else "Unspecified staff"
                ),
                "recordInceptionDate": (
                    demo_data.get("artDate", "---")
                    if demo_snap.exists else "---"
                ),
                "finalRetentionOutcome": (
                    reg_data.get(
                        "retentionStatus",
                        demo_data.get("outcome", "Unknown")
                    )
                    if (demo_snap.exists or reg_snap.exists)
                    else "Unknown"
                ),
            },
        }

        archive_payload = encrypt_archive_payload(context["facility_id"], archive_payload)

        archive_meta = {
            "isArchived": True,
            "archivedAt": now,
            "archivedBy": context["name"],
            "archivedByUid": context["uid"],
            "archivedByEmail": context["email"],
            "archiveReason": "Soft deleted",
            "archiveRef": archive_ref.path,
        }

        # One atomic batch:
        # archive snapshot + mark original documents as archived.
        batch = db.batch()

        batch.set(archive_ref, archive_payload)

        if demo_snap.exists:
            batch.set(
                demo_ref,
                clinical_encrypt_patch(context["facility_id"], "ART", "clients_demographics", archive_meta),
                merge=True
            )

        if reg_snap.exists:
            batch.set(
                reg_ref,
                clinical_encrypt_patch(context["facility_id"], "ART", "clients_registry", archive_meta),
                merge=True
            )

        batch.commit()

        # Mirror the complete immutable archive snapshot to this facility's backup spreadsheet.
        # This is best-effort: the authoritative Firestore archive is already committed.
        try:
            _, archive_sync_error = _sheets_backup_post(context, {
                "record_type": "ART_ARCHIVE",
                "archive_id": archive_ref.id,
                "uic": normalized,
                "archived_at": now,
                "archived_by": context["name"],
                "archived_by_uid": context["uid"],
                "archived_by_email": context["email"],
                "archive_reason": "Soft deleted",
                "historical_demographics": demo_data,
                "historical_registry": reg_data,
                "archive_payload": archive_payload,
            })
            if archive_sync_error:
                app.logger.warning("ART archive Sheets mirror did not complete | facility=%s", context.get("facility_id"))
        except Exception as archive_sync_exc:
            app.logger.warning("ART archive Sheets mirror failed | error_type=%s", type(archive_sync_exc).__name__)

        art_audit(
            db,
            context,
            "ARCHIVE",
            normalized
        )

        return jsonify({
            "success": True,
            "deleted": False,
            "archived": True,
            "soft_deleted": True,
            "uic": normalized,
            "archive_ref": archive_ref.path,
        }), 200

    except Exception as error:
        app.logger.exception(
            "ART ARCHIVE FAILED | facility=%s | error_type=%s",
            context.get("facility_id"), type(error).__name__
        )
        return jsonify({
            "success": False,
            "error": "Unable to archive ART client record."
        }), 503


# PREP DATABASE — SERVER-SIDE SECURITY BOUNDARY
# =========================================================

PREP_CSRF_SESSION_KEY = "prep_csrf_token"
PREP_MAX_UIC_LENGTH = 128
PREP_MAX_STRING_LENGTH = 4000
PREP_MAX_LOG_ITEMS = 250
PREP_ALLOWED_ROLES = {"Viewer", "Editor", "Admin", "SuperAdmin"}
PREP_WRITE_ROLES = {"Editor", "Admin", "SuperAdmin"}
PREP_ARCHIVE_ROLES = {"Admin", "SuperAdmin"}

PREP_DEMOGRAPHIC_FIELDS = {
    "lastName", "firstName", "middleName", "suffix", "sex", "kp",
    "bday", "contactNumber", "emailAddress", "address",
    "prepDate", "prepStatus", "prepDosage", "prepRegimen",
    "prepRegimenOther", "t0Date", "t0Result", "serumCreatinine",
    "creatinineClearance", "weight", "stiLogs", "gahtToggle",
    "gahtSpecify", "dispenseDate", "pillsDispensed", "dispensedBy",
    "refillLogs", "t0Logs", "creatinineLogs", "generated_serial_code", "ohasisUrl"
}

PREP_REGISTRY_FIELDS = {
    "prepEnrollmentDate", "prepStatus", "prepDosage", "prepRegimen",
    "pillsRemaining", "nextRefillDate", "generated_serial_code"
}


def prep_json_safe(value, depth=0):
    """Allow bounded JSON-like values only."""
    if depth > 6:
        raise ValueError("PrEP payload nesting is too deep.")
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        if len(value) > PREP_MAX_STRING_LENGTH:
            raise ValueError("PrEP text field is too long.")
        return value
    if isinstance(value, list):
        if len(value) > PREP_MAX_LOG_ITEMS:
            raise ValueError("PrEP history contains too many entries.")
        return [prep_json_safe(item, depth + 1) for item in value]
    if isinstance(value, dict):
        if len(value) > 100:
            raise ValueError("PrEP object contains too many fields.")
        clean = {}
        for key, item in value.items():
            key = str(key)
            if len(key) > 128:
                raise ValueError("PrEP field name is too long.")
            clean[key] = prep_json_safe(item, depth + 1)
        return clean
    raise ValueError("Unsupported PrEP data type.")


def get_prep_staff_context(required_roles=None):
    """Revalidate the staff session and current Mother DB authorization."""
    if not require_staff_session():
        return None, (jsonify({"success": False, "error": "Authentication required."}), 401)

    facility_id = str(session.get("facility_id", "")).strip()
    staff_uid = str(session.get("staff_uid", "")).strip()
    staff_email = str(session.get("staff_email", "")).strip().lower()

    if not facility_id or facility_id.lower() == "master" or not staff_uid or not staff_email:
        session.clear()
        return None, (jsonify({"success": False, "error": "Invalid staff context."}), 403)

    if mother_db is None:
        return None, (jsonify({"success": False, "error": "Mother database unavailable."}), 503)

    try:
        snapshot = (
            mother_db.collection("authorized_clinical_staff")
            .document(staff_email)
            .get()
        )
        if not snapshot.exists:
            session.clear()
            return None, (jsonify({"success": False, "error": "Staff authorization could not be verified."}), 403)

        staff = snapshot.to_dict() or {}
        role = str(staff.get("clearancePermission", "Viewer")).strip()
        stored_uid = str(staff.get("uid", "")).strip()
        stored_facility = str(staff.get("facility_id", "")).strip()

        if (
            stored_uid != staff_uid
            or stored_facility != facility_id
            or staff.get("accountInitialized") is not True
            or staff.get("active", True) is False
        ):
            session.clear()
            return None, (jsonify({"success": False, "error": "Staff authorization could not be verified."}), 403)

        if role not in PREP_ALLOWED_ROLES:
            return None, (jsonify({"success": False, "error": "Invalid staff clearance."}), 403)

        if required_roles and role not in set(required_roles):
            return None, (jsonify({"success": False, "error": "Insufficient permissions."}), 403)

        name = str(
            staff.get("lastNameFirstName", staff.get("name", staff_email))
        ).strip() or staff_email

        return {
            "uid": staff_uid,
            "email": staff_email,
            "facility_id": facility_id,
            "role": role,
            "position": str(staff.get("positionRole", "Staff")).strip(),
            "name": name,
        }, None
    except Exception:
        return None, (jsonify({"success": False, "error": "Unable to verify staff authorization."}), 503)


def get_or_create_prep_csrf_token():
    token = session.get(PREP_CSRF_SESSION_KEY)
    if not token:
        token = secrets.token_urlsafe(32)
        session[PREP_CSRF_SESSION_KEY] = token
        session.modified = True
    return token


def verify_prep_csrf_token():
    expected = str(session.get(PREP_CSRF_SESSION_KEY, ""))
    supplied = str(request.headers.get("X-CSRF-Token", "")).strip()
    return bool(
        expected
        and supplied
        and hmac.compare_digest(expected, supplied)
    )


def prep_normalize_uic(value):
    uic = str(value or "").strip().upper()
    if (
        not uic
        or len(uic) > PREP_MAX_UIC_LENGTH
        or not re.fullmatch(r"[A-Z0-9._:-]+", uic)
    ):
        return None
    return uic


def prep_get_tenant_db(facility_id):
    tenant_app = get_facility_admin_sdk(facility_id)
    return firestore.client(app=tenant_app)


def prep_audit(db, context, action, uic=None):
    """Write compact audit metadata for successful PrEP CREATE, UPDATE, or ARCHIVE actions only."""
    action = str(action or "").upper()
    if action not in {"CREATE", "UPDATE", "ARCHIVE"}:
        return
    try:
        ref = db.collection("prep_audit_logs").document()
        ref.set({
            "event_id": ref.id,
            "action": action,
            "record_type": "PrEP",
            "uic_bidx": blind_index(context["facility_id"], "uic", uic),
            "facility_id": context["facility_id"],
            "staff_uid": context["uid"],
            "timestamp": datetime.now(timezone.utc).isoformat(),
        })
    except Exception as audit_error:
        # Audit failure must not reverse an already-committed client operation.
        print("PrEP audit write failed:", repr(audit_error))



@app.route("/prepdb.html", methods=["GET"])
@app.route("/prep", methods=["GET"])
@staff_required
def prep_dashboard_page():
    return render_template("prepdb.html")


@app.route("/api/prep/csrf-token", methods=["GET"])
def prep_csrf_token():
    context, error = get_prep_staff_context()
    if error:
        return error
    return jsonify({
        "success": True,
        "csrf_token": get_or_create_prep_csrf_token(),
        "facility_id": context["facility_id"],
    }), 200


@app.route("/api/prep/registry", methods=["GET"])
def prep_registry():
    context, error = get_prep_staff_context()
    if error:
        return error
    try:
        facility_id = context["facility_id"]
        db = prep_get_tenant_db(facility_id)
        registry_docs = list(db.collection("prep_registry").stream())
        demographic_docs = {
            doc.id: clinical_decode(facility_id, doc, "PREP", "prep_demographics")
            for doc in db.collection("prep_demographics").stream()
        }
        records = []
        for doc in registry_docs:
            registry = clinical_decode(facility_id, doc, "PREP", "prep_registry")
            uic = str(registry.get("uic") or "").strip()
            if not uic:
                raise DataEncryptionError("Encrypted PrEP record is missing its UIC.")
            if registry.get("isArchived", False) is True:
                continue
            demographics = demographic_docs.get(doc.id, {})
            if demographics.get("isArchived", False) is True:
                continue
            records.append({"uic": uic, "registry": registry, "demographics": demographics})
        return jsonify({"success": True, "facility_id": facility_id, "records": records}), 200
    except Exception as exc:
        app.logger.exception("PREP REGISTRY LOAD FAILED | facility=%s | error_type=%s", context.get("facility_id"), type(exc).__name__)
        return jsonify({"success": False, "error": "Unable to load PrEP registry. Verify encryption configuration and server logs."}), 503


@app.route("/api/prep/client/lookup", methods=["POST"])
def prep_client_lookup():
    context, error = get_prep_staff_context()
    if error:
        return error
    if not verify_prep_csrf_token():
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403
    payload = request.get_json(silent=True) or {}
    normalized = prep_normalize_uic(payload.get("uic"))
    if not normalized:
        return jsonify({"success": False, "error": "Invalid UIC."}), 400
    try:
        facility_id = context["facility_id"]
        db = prep_get_tenant_db(facility_id)
        demo_ref = clinical_document_ref(db, facility_id, "PREP", "prep_demographics", normalized)
        reg_ref = clinical_document_ref(db, facility_id, "PREP", "prep_registry", normalized)
        demo_snap, reg_snap = demo_ref.get(), reg_ref.get()
        if not demo_snap.exists and not reg_snap.exists:
            return jsonify({"success": False, "error": "PrEP client record not found."}), 404
        return jsonify({
            "success": True,
            "uic": normalized,
            "demographics": clinical_decode(facility_id, demo_snap, "PREP", "prep_demographics"),
            "registry": clinical_decode(facility_id, reg_snap, "PREP", "prep_registry"),
        }), 200
    except Exception as exc:
        app.logger.exception("PREP CLIENT LOOKUP FAILED | error_type=%s", type(exc).__name__)
        return jsonify({"success": False, "error": "Unable to load PrEP client record."}), 503


@app.route("/api/prep/client", methods=["POST"])
def prep_save_client():
    context, error = get_prep_staff_context(PREP_WRITE_ROLES)
    if error:
        return error

    if not verify_prep_csrf_token():
        return jsonify({
            "success": False,
            "error": "Invalid or missing CSRF token."
        }), 403

    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({
            "success": False,
            "error": "Invalid request payload."
        }), 400

    normalized = prep_normalize_uic(payload.get("uic"))
    if not normalized:
        return jsonify({
            "success": False,
            "error": "Invalid UIC."
        }), 400

    try:
        demographics_raw = payload.get("demographics") or {}
        registry_raw = payload.get("registry") or {}

        if not isinstance(demographics_raw, dict) or not isinstance(registry_raw, dict):
            raise ValueError("Invalid PrEP record structure.")

        demographics = {
            key: prep_json_safe(value)
            for key, value in demographics_raw.items()
            if key in PREP_DEMOGRAPHIC_FIELDS
        }
        registry = {
            key: prep_json_safe(value)
            for key, value in registry_raw.items()
            if key in PREP_REGISTRY_FIELDS
        }

        if not demographics:
            raise ValueError("PrEP demographic data is required.")
        if not registry:
            raise ValueError("PrEP registry data is required.")

        now = datetime.now(timezone.utc).isoformat()
        demographics["lastUpdatedAt"] = now
        demographics["lastUpdatedBy"] = context["name"]
        registry["lastUpdatedAt"] = now
        registry["lastUpdatedBy"] = context["name"]

        db = prep_get_tenant_db(context["facility_id"])
        is_new_record = payload.get("is_new_record") is True
        existing_demo_ref = clinical_document_ref(db, context["facility_id"], "PREP", "prep_demographics", normalized)
        existing_reg_ref = clinical_document_ref(db, context["facility_id"], "PREP", "prep_registry", normalized)
        existing_demo = existing_demo_ref.get()
        existing_reg = existing_reg_ref.get()
        existing_demo_data = clinical_decode(context["facility_id"], existing_demo, "PREP", "prep_demographics")

        # Server-owned clinical history: append only when a value changes.
        # The authenticated staff identity is always taken from the verified session.
        event_time = datetime.now(timezone.utc).isoformat()
        actor = {
            "by": context["name"],
            "staffUid": context["uid"],
            "staffEmail": context["email"],
            "timestamp": event_time,
        }

        def append_history_if_changed(field, history_field, value_keys, date_key=None):
            old_values = {key: str(existing_demo_data.get(key) or "").strip() for key in value_keys}
            new_values = {key: str(demographics.get(key) or "").strip() for key in value_keys}
            old_date = str(existing_demo_data.get(date_key) or "").strip() if date_key else ""
            new_date = str(demographics.get(date_key) or "").strip() if date_key else ""
            if not any(new_values.values()):
                return
            if old_values == new_values and old_date == new_date:
                return
            history = existing_demo_data.get(history_field, [])
            if not isinstance(history, list):
                history = []
            history = list(history)
            # Bootstrap a legacy snapshot once, even when the current value is unchanged.
            # Never invent a clinical test date when the source date is unavailable.
            if not history and any(old_values.values()):
                legacy = {"date": old_date or str(existing_demo_data.get("lastUpdatedAt") or "")[:10], "legacy": True}
                legacy.update(old_values)
                history.append(legacy)
            # If the current value is unchanged, persist only the one-time legacy snapshot.
            if old_values == new_values and old_date == new_date:
                if history:
                    demographics[history_field] = history[-PREP_MAX_LOG_ITEMS:]
                return
            entry_date = new_date or datetime.now(timezone.utc).date().isoformat()
            entry = {"date": entry_date}
            entry.update(new_values)
            entry.update(actor)
            history.append(entry)
            demographics[history_field] = history[-PREP_MAX_LOG_ITEMS:]

        append_history_if_changed("t0Date", "t0Logs", ("t0Result",), "t0Date")
        append_history_if_changed("serumCreatinine", "creatinineLogs", ("serumCreatinine", "creatinineClearance"), None)

        # Refill attribution is server-authoritative. Existing entries remain unchanged;
        # newly added entries are stamped with the authenticated staff identity.
        incoming_refills = demographics.get("refillLogs", [])
        old_refills = existing_demo_data.get("refillLogs", [])
        if not isinstance(old_refills, list):
            old_refills = []
        if isinstance(incoming_refills, list):
            old_keys = {(str(x.get("date", "")), str(x.get("pills", ""))) for x in old_refills if isinstance(x, dict)}
            secured_refills = []
            new_refill_added = False
            for item in incoming_refills[-PREP_MAX_LOG_ITEMS:]:
                if not isinstance(item, dict):
                    continue
                clean_item = dict(item)
                key = (str(clean_item.get("date", "")), str(clean_item.get("pills", "")))
                if key not in old_keys:
                    clean_item.update(actor)
                    clean_item["by"] = context["name"]
                    new_refill_added = True
                secured_refills.append(clean_item)
            demographics["refillLogs"] = secured_refills
            if new_refill_added:
                demographics["dispensedBy"] = context["name"]

        if is_new_record and (existing_demo.exists or existing_reg.exists):
            return jsonify({
                "success": False,
                "error": f"UIC already exists check [{normalized}]",
                "duplicate": {"field": "UIC", "value": normalized, "existing_uic": normalized}
            }), 409

        serial = str(demographics.get("generated_serial_code") or registry.get("generated_serial_code") or "---").strip()
        if serial and serial != "---":
            code_index = blind_index(context["facility_id"], "client_code", serial)
            current_document_id = document_id(context["facility_id"], "PREP", "prep_registry", normalized)
            for collection_name in ("prep_demographics", "prep_registry"):
                matches = db.collection(collection_name).where("client_code_bidx", "==", code_index).stream()
                for match in matches:
                    if match.id != current_document_id:
                        existing_record = clinical_decode(context["facility_id"], match, "PREP", collection_name)
                        return jsonify({
                            "success": False,
                            "error": f"Client Code already exists check [{serial}]",
                            "duplicate": {"field": "Client Code", "value": serial, "existing_uic": existing_record.get("uic", "")}
                        }), 409

        
        demo_ref = existing_demo_ref
        reg_ref = existing_reg_ref

        audit_action = "UPDATE" if (existing_demo.exists or existing_reg.exists) else "CREATE"

        # Initialize Firestore batch
        batch = db.batch()

        # Save both records atomically
        batch.set(demo_ref, clinical_encode(context["facility_id"], "PREP", "prep_demographics", normalized, demographics), merge=True)
        batch.set(reg_ref, clinical_encode(context["facility_id"], "PREP", "prep_registry", normalized, registry), merge=True)
        batch.commit()


        prep_audit(db, context, audit_action, normalized)
        return jsonify({
            "success": True,
            "uic": normalized,
        }), 200
    except ValueError as exc:
        return jsonify({
            "success": False,
            "error": str(exc)
        }), 400

    except Exception as exc:
        app.logger.exception(
            "PREP SAVE FAILURE | facility=%s | error_type=%s",
            context.get("facility_id"),
            type(exc).__name__
        )

    return jsonify({
        "success": False,
        "error": "Unable to save PrEP client record."
    }), 503


@app.route("/api/prep/client/archive", methods=["POST"])
def prep_delete_client():
    """
    Archive and remove an active PrEP client record.

    The active record is removed from:
        - prep_demographics
        - prep_registry

    A complete historical copy is retained in:
        - prep_archive

    Security:
        1. Staff session validation
        2. Facility/tenant binding
        3. Write-role authorization
        4. CSRF validation
        5. UIC normalization
        6. Full archive before removal
        7. Atomic Firestore batch
        8. Audit logging
    """

    # =========================================================
    # 1. AUTHENTICATION + ROLE AUTHORIZATION
    # =========================================================

    context, error = get_prep_staff_context(PREP_ARCHIVE_ROLES)

    if error:
        return error

    # =========================================================
    # 2. CSRF PROTECTION
    # =========================================================

    if not verify_prep_csrf_token():
        return jsonify({
            "success": False,
            "error": "Invalid or missing CSRF token."
        }), 403

    # =========================================================
    # 3. NORMALIZE + VALIDATE UIC
    # =========================================================

    delete_payload = request.get_json(silent=True) or {}
    normalized = prep_normalize_uic(delete_payload.get("uic"))

    if not normalized:
        return jsonify({
            "success": False,
            "error": "Invalid UIC."
        }), 400

    # =========================================================
    # 4. ACCESS ONLY AUTHENTICATED STAFF'S TENANT DB
    # =========================================================

    try:
        db = prep_get_tenant_db(
            context["facility_id"]
        )

        # =====================================================
        # 5. LOCATE ACTIVE PREP DOCUMENTS
        # =====================================================

        demo_ref = clinical_document_ref(db, context["facility_id"], "PREP", "prep_demographics", normalized)
        reg_ref = clinical_document_ref(db, context["facility_id"], "PREP", "prep_registry", normalized)

        demo_snap = demo_ref.get()
        reg_snap = reg_ref.get()

        # =====================================================
        # 6. NOTHING FOUND
        # =====================================================

        if not demo_snap.exists and not reg_snap.exists:
            return jsonify({
                "success": True,
                "deleted": False,
                "archived": False,
                "uic": normalized,
                "message": "No active PrEP record found."
            }), 200

        # =====================================================
        # 7. CAPTURE COMPLETE HISTORICAL SNAPSHOT
        # =====================================================

        demo_data = clinical_decode(context["facility_id"], demo_snap, "PREP", "prep_demographics")
        registry_data = clinical_decode(context["facility_id"], reg_snap, "PREP", "prep_registry")

        # =====================================================
        # 8. CREATE UNIQUE ARCHIVE DOCUMENT
        # =====================================================

        archive_id = "PREP_ARCHIVE_" + secrets.token_urlsafe(24)

        archive_ref = (
            db.collection("prep_archive")
            .document(archive_id)
        )

        # =====================================================
        # 9. COMPLETE ARCHIVE PAYLOAD
        # =====================================================

        archive_payload = {

            # -----------------------------------------------
            # Record identity
            # -----------------------------------------------

            "record_type": "PREP",

            "uic_reference_key": normalized,

            "archive_id": archive_id,

            # -----------------------------------------------
            # Facility ownership
            # -----------------------------------------------

            "facility_id": context["facility_id"],

            # -----------------------------------------------
            # Archive metadata
            # -----------------------------------------------

            "archiveStatus": "ARCHIVED",

            "archivedAtTimestamp": (
                datetime.now(timezone.utc).isoformat()
            ),

            "archiveReason": "Deleted by authorized staff",

            # -----------------------------------------------
            # Staff who performed the deletion
            # -----------------------------------------------

            "deletedBy": context["name"],

            "deletedByUid": context["uid"],

            "deletedByEmail": context["email"],

            "deletedByRole": context["role"],

            # -----------------------------------------------
            # COMPLETE HISTORICAL RECORD
            # -----------------------------------------------

            "historicalDemographics": demo_data,

            "historicalRegistryMetrics": registry_data,

            # -----------------------------------------------
            # Audit metadata
            # -----------------------------------------------

            "auditMeta": {

                "lastUpdatedBy": (
                    demo_data.get(
                        "dispensedBy",
                        demo_data.get(
                            "lastUpdatedBy",
                            "Unspecified staff"
                        )
                    )
                ),

                "recordInceptionDate": (
                    demo_data.get(
                        "prepDate",
                        demo_data.get(
                            "prepEnrollmentDate",
                            "---"
                        )
                    )
                ),

                "finalRetentionOutcome": (
                    demo_data.get(
                        "prepStatus",
                        "Unknown"
                    )
                ),

                "archiveReason": (
                    "Deleted by authorized staff"
                ),

                "sourceCollections": {
                    "demographics": (
                        "prep_demographics"
                        if demo_snap.exists
                        else None
                    ),

                    "registry": (
                        "prep_registry"
                        if reg_snap.exists
                        else None
                    )
                }
            }
        }

        archive_payload = encrypt_archive_payload(context["facility_id"], archive_payload)

        # =====================================================
        # 10. ATOMIC FIRESTORE BATCH
        #
        # Archive FIRST and remove active records
        # in the SAME batch.
        # =====================================================

        batch = db.batch()

        # -----------------------------------------------
        # Create permanent PrEP archive
        # -----------------------------------------------

        batch.set(
            archive_ref,
            archive_payload
        )

        # -----------------------------------------------
        # Remove active demographics document
        # -----------------------------------------------

        if demo_snap.exists:
            batch.delete(demo_ref)

        # -----------------------------------------------
        # Remove active registry document
        # -----------------------------------------------

        if reg_snap.exists:
            batch.delete(reg_ref)

        # -----------------------------------------------
        # Commit atomically
        # -----------------------------------------------

        batch.commit()

        # Mirror the full archive snapshot to the facility backup spreadsheet.
        # Firestore remains authoritative if the external backup is temporarily unavailable.
        try:
            _, archive_sync_error = _sheets_backup_post(context, {
                "record_type": "PREP_ARCHIVE",
                "archive_id": archive_ref.id,
                "uic": normalized,
                "archived_at": archive_payload.get("archivedAtTimestamp", ""),
                "archived_by": context["name"],
                "archived_by_uid": context["uid"],
                "archived_by_email": context["email"],
                "archive_reason": archive_payload.get("archiveReason", "Deleted by authorized staff"),
                "historical_demographics": demo_data,
                "historical_registry": registry_data,
                "archive_payload": archive_payload,
            })
            if archive_sync_error:
                app.logger.warning("PrEP archive Sheets mirror did not complete | facility=%s", context.get("facility_id"))
        except Exception as archive_sync_exc:
            app.logger.warning("PrEP archive Sheets mirror failed | error_type=%s", type(archive_sync_exc).__name__)

        # =====================================================
        # 11. AUDIT LOG
        # =====================================================

        prep_audit(
            db,
            context,
            "ARCHIVE",
            normalized
        )

        # =====================================================
        # 12. SUCCESS RESPONSE
        # =====================================================

        return jsonify({
            "success": True,
            "deleted": True,
            "archived": True,
            "archiveCollection": "prep_archive",
            "archiveId": archive_id,
            "uic": normalized,
            "message": (
                "PrEP client archived successfully "
                "and removed from the active registry."
            )
        }), 200

    # =========================================================
    # VALIDATION ERROR
    # =========================================================

    except ValueError as exc:

        return jsonify({
            "success": False,
            "error": str(exc)
        }), 400

    # =========================================================
    # SERVER / FIRESTORE ERROR
    # =========================================================

    except Exception as exc:

        app.logger.exception(
            "PREP ARCHIVE/DELETE FAILED | Facility=%s | ErrorType=%s",
            context.get("facility_id"),
            type(exc).__name__
        )

        return jsonify({
            "success": False,
            "error": (
                "Unable to archive and delete "
                "PrEP client record."
            )
        }), 503
# ============================================================
# SECURE ART EXPORT
# ============================================================

ART_EXPORT_ROLES = {"Editor", "Admin", "SuperAdmin"}

ART_EXPORT_ALLOWED_SCOPES = {"active", "deleted"}

ART_EXPORT_ALLOWED_VL = {
    "",
    "Pending",
    "Undetectable",
    "Detectable",
    "Unknown",
}

ART_EXPORT_ALLOWED_RETENTION = {
    "",
    "Active",
    "LTFU",
    "Transferred Out",
    "Transferred In",
    "Died",
    "Stopped",
    "Unknown",
}


def art_export_clean_csv_value(value):
    """
    Prevent CSV/formula injection when exported values are opened
    in Excel, LibreOffice, Google Sheets, etc.
    """
    if value is None:
        return ""

    if isinstance(value, bool):
        text = "TRUE" if value else "FALSE"
    elif isinstance(value, (dict, list)):
        text = str(value)
    else:
        text = str(value)

    text = text.replace("\x00", "").strip()

    if text.startswith(("=", "+", "-", "@")):
        return "'" + text

    return text


def art_export_mask_pii(value):
    """
    Mask common PII fields for exports where hide_pii=True.
    """
    if value is None:
        return ""

    text = str(value).strip()

    if not text:
        return ""

    if len(text) <= 2:
        return "*" * len(text)

    if len(text) <= 4:
        return text[0] + ("*" * (len(text) - 1))

    return text[0] + ("*" * (len(text) - 2)) + text[-1]


def art_export_prepare_row(
    uic,
    demographics,
    registry,
    hide_pii=False,
    deleted=False,
):
    """
    Convert an ART record into a controlled export row.

    Do not blindly export the entire Firestore document.
    Only explicitly approved fields are included.
    """

    demographics = demographics if isinstance(demographics, dict) else {}
    registry = registry if isinstance(registry, dict) else {}

    def get_value(source, *keys):
        for key in keys:
            value = source.get(key)
            if value not in (None, ""):
                return value
        return ""

    row = {
        "UIC": uic,

        "Last Name": get_value(
            demographics,
            "lastName",
        ),
        "First Name": get_value(
            demographics,
            "firstName",
        ),
        "Middle Name": get_value(
            demographics,
            "middleName",
        ),
        "Suffix": get_value(
            demographics,
            "suffix",
        ),
        "Sex": get_value(
            demographics,
            "sex",
        ),
        "Key Population": get_value(
            demographics,
            "kp",
        ),
        "Birth Date": get_value(
            demographics,
            "bday",
        ),
        "Contact Number": get_value(
            demographics,
            "contactNumber",
        ),
        "Email Address": get_value(
            demographics,
            "emailAddress",
        ),
        "Address": get_value(
            demographics,
            "address",
        ),
        "PhilHealth Number": get_value(
            demographics,
            "philhealthNumber",
        ),
        "Mode of Transmission": get_value(
            demographics,
            "modeOfTransmission",
        ),

        "ART Enrollment Date": get_value(
            registry,
            "artEnrollmentDate",
        ) or get_value(
            demographics,
            "artDate",
        ),

        "ART Regimen": get_value(
            demographics,
            "artRegimen",
        ),

        "ART Status": get_value(
            demographics,
            "outcome",
        ),

        "VL Status": get_value(
            registry,
            "vlStatus",
        ),

        "VL Value": get_value(
            registry,
            "vlValue",
        ),

        "Latest CD4": get_value(
            registry,
            "latestCd4Count",
        ),

        "Pills Remaining": get_value(
            registry,
            "pillsRemaining",
        ),

        "Retention Status": get_value(
            registry,
            "retentionStatus",
        ),

        "Next Refill Date": get_value(
            registry,
            "nextRefillDate",
        ),

        "Dispense Date": get_value(
            demographics,
            "dispenseDate",
        ),

        "Pills Dispensed": get_value(
            demographics,
            "pillsDispensed",
        ),

        "Dispensed By": get_value(
            demographics,
            "dispensedBy",
        ),

        "Generated Serial Code": get_value(
            registry,
            "generated_serial_code",
        ) or get_value(
            demographics,
            "generated_serial_code",
        ),

        "OHA-SIS URL": get_value(
            demographics,
            "ohasisUrl",
        ),
    }

    if deleted:
        row["Deleted Record"] = "YES"

    if hide_pii:
        row["Last Name"] = art_export_mask_pii(row["Last Name"])
        row["First Name"] = art_export_mask_pii(row["First Name"])
        row["Middle Name"] = art_export_mask_pii(row["Middle Name"])
        row["Contact Number"] = art_export_mask_pii(row["Contact Number"])
        row["Email Address"] = art_export_mask_pii(row["Email Address"])
        row["Address"] = art_export_mask_pii(row["Address"])
        row["PhilHealth Number"] = art_export_mask_pii(
            row["PhilHealth Number"]
        )

    return {
        key: art_export_clean_csv_value(value)
        for key, value in row.items()
    }


def art_export_date_matches(value, start_date, end_date):
    """
    Compare YYYY-MM-DD style dates safely.

    Empty/malformed dates are not treated as matching a supplied
    date filter.
    """
    if not start_date and not end_date:
        return True

    if not value:
        return False

    text = str(value).strip()[:10]

    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        return False

    if start_date and text < start_date:
        return False

    if end_date and text > end_date:
        return False

    return True


def art_export_registry_records(db, facility_id):
    """
    Load active ART records from the tenant database.

    The tenant DB is already selected exclusively from the
    authenticated staff session.
    """
    registry_docs = list(
        db.collection("clients_registry").stream()
    )

    demographics_docs = {
        snap.id: clinical_decode(facility_id, snap, "ART", "clients_demographics")
        for snap in db.collection("clients_demographics").stream()
    }

    records = []

    for snap in registry_docs:
        registry = clinical_decode(facility_id, snap, "ART", "clients_registry")
        uic = str(registry.get("uic") or "").strip()
        demographics = demographics_docs.get(snap.id, {})

        # Active export must never include soft-deleted records.
        if registry.get("isArchived", False) is True:
            continue

        if demographics.get("isArchived", False) is True:
            continue

        records.append(
            {
                "uic": uic,
                "registry": registry,
                "demographics": demographics,
            }
        )

    return records


def art_export_deleted_records(db, facility_id):
    """
    Load only archived ART records from deleted_logs.

    Deleted records are recognized using record_type == ART where
    available, with a conservative fallback for older archive docs.
    """
    records = []

    for snap in db.collection("deleted_logs").stream():
        stored_data = snap.to_dict() or {}
        if stored_data.get("cryptoVersion") == 1:
            data = decrypt_archive_payload(facility_id, stored_data)
        else:
            # No plaintext/legacy fallback: only archives created by the encrypted writer are exportable.
            continue

        record_type = str(
            data.get("record_type", "")
        ).strip().upper()

        if record_type and record_type != "ART":
            continue

        historical_demo = data.get(
            "historicalDemographics",
            {},
        )

        historical_registry = data.get(
            "historicalRegistryMetrics",
            {},
        )

        if not isinstance(historical_demo, dict):
            historical_demo = {}

        if not isinstance(historical_registry, dict):
            historical_registry = {}

        uic = str(
            data.get("uic_reference_key")
            or data.get("uic")
            or snap.id.split("_REV_")[0]
            or ""
        ).strip()

        if not uic:
            continue

        records.append(
            {
                "uic": uic,
                "registry": historical_registry,
                "demographics": historical_demo,
                "archived_at": data.get(
                    "archivedAtTimestamp",
                    "",
                ),
                "deleted_by": data.get(
                    "deletedBy",
                    "",
                ),
            }
        )

    return records


@app.route("/export.html", methods=["GET"])
@app.route("/export", methods=["GET"])
@staff_required
def art_export_page():
    """
    Securely render the ART export page.

    The page itself never receives tenant credentials or service
    account information.
    """
    return render_template("export.html")


# GOOGLE SHEETS BACKUP — SERVER-SIDE, TENANT-SCOPED, CIPHERTEXT ONLY
# =========================================================

SHEETS_BACKUP_TIMEOUT_SECONDS = 20
def _sheets_encrypted_document(snapshot, collection_name):
    """Return a Firestore document envelope only when all clinical fields are ciphertext."""
    if not snapshot or not snapshot.exists:
        raise DataEncryptionError("Encrypted backup is incomplete: a record document is missing.")
    return build_encrypted_backup_document(
        collection_name, snapshot.id, snapshot.to_dict() or {}
    )


def _sheets_backup_post(context, payload):
    """Send a signed, facility-bound backup request to the facility GAS endpoint.

    Configure GAS_BACKUP_SECRET_<FACILITY_ID> in the server environment and
    BACKUP_SHARED_SECRET in that facility's Apps Script Properties.
    """
    from urllib.parse import urlparse, urljoin

    facility_id = str(context["facility_id"]).strip()
    snap = mother_db.collection("facilities").document(facility_id).get()
    if not snap.exists:
        return None, (jsonify({"success": False, "error": "Facility configuration not found."}), 503)
    facility = snap.to_dict() or {}
    webhook = str(facility.get("gas_webhook_url", "")).strip()
    parsed = urlparse(webhook)
    if parsed.scheme != "https" or parsed.hostname not in {"script.google.com", "script.googleusercontent.com"}:
        return None, (jsonify({"success": False, "error": "A valid facility Google Apps Script web-app URL is not configured."}), 400)

    secret_key = "GAS_BACKUP_SECRET_" + re.sub(r"[^A-Z0-9]", "_", facility_id.upper())
    secret = os.getenv(secret_key, "").strip()
    if len(secret) < 32:
        app.logger.error("Missing or weak Google Sheets backup secret for facility %s", facility_id)
        return None, (jsonify({"success": False, "error": "Secure Google Sheets backup is not configured for this facility."}), 503)

    payload = dict(payload)
    payload["facility_id"] = facility_id
    payload["synchronized_at"] = datetime.now(timezone.utc).isoformat()
    timestamp = str(int(time.time()))
    nonce = secrets.token_urlsafe(24)
    raw_body = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    signed_message = timestamp + "\n" + nonce + "\n" + raw_body
    signature = hmac.new(secret.encode("utf-8"), signed_message.encode("utf-8"), hashlib.sha256).hexdigest()
    from urllib.parse import urlencode
    separator = "&" if "?" in webhook else "?"
    signed_url = webhook + separator + urlencode({"ts": timestamp, "nonce": nonce, "sig": signature})

    try:
        response = requests.post(signed_url, data=raw_body.encode("utf-8"), headers={"Content-Type": "application/json"}, timeout=SHEETS_BACKUP_TIMEOUT_SECONDS, allow_redirects=False)
        # Apps Script commonly redirects its response to script.googleusercontent.com.
        # Follow only an HTTPS Google-owned redirect and never forward the POST body.
        if response.is_redirect or response.is_permanent_redirect:
            target = urljoin(webhook, response.headers.get("Location", ""))
            target_host = urlparse(target).hostname or ""
            if urlparse(target).scheme != "https" or target_host not in {"script.google.com", "script.googleusercontent.com"}:
                return None, (jsonify({"success": False, "error": "Backup endpoint returned an untrusted redirect."}), 502)
            response = requests.get(target, timeout=SHEETS_BACKUP_TIMEOUT_SECONDS, allow_redirects=False)


        try:
            body = response.json() if response.content else {}
        except ValueError:
            app.logger.error(
                "Google Sheets returned non-JSON response for facility %s (HTTP %s)",
                facility_id,
                response.status_code
            )
            return None, (
                jsonify({
                    "success": False,
                    "error": "Google Sheets returned an invalid response. Check the facility webhook deployment."
                }),
                502
            )

        if (
            response.status_code != 200
            or not isinstance(body, dict)
            or body.get("success") is not True
        ):
            receiver_error = (
                body.get("error", "Unknown receiver rejection")
                if isinstance(body, dict)
                else "Invalid response"
            )

            receiver_error = re.sub(
                r"[^A-Za-z0-9 _.-]",
                "",
                str(receiver_error)
            )[:120]

            app.logger.error(
                "Google Sheets backup rejected | facility=%s | HTTP=%s | reason=%s",
                facility_id,
                response.status_code,
                receiver_error
            )

            return None, (
                jsonify({
                    "success": False,
                    "error": "Google Sheets rejected the backup. Check the Apps Script deployment and logs."
                }),
                502
            )

        return body, None

    except requests.RequestException:
        app.logger.exception(
            "Google Sheets backup transport error for facility %s",
            facility_id
        )
        return None, (
            jsonify({
                "success": False,
                "error": "Could not reach the facility Google Sheets backup endpoint."
            }),
            502
        )



@app.route("/api/art/sheets-backup", methods=["POST"])
def art_sheets_backup():
    context, error = get_art_staff_context(ART_WRITE_ROLES)
    if error:
        return error
    if not verify_art_csrf_token():
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403
    request_data = request.get_json(silent=True) or {}
    uic = art_normalize_uic(request_data.get("uic"))
    if not uic:
        return jsonify({"success": False, "error": "A valid UIC is required."}), 400
    try:
        facility_id = context["facility_id"]
        db = art_get_tenant_db(facility_id)
        demo_snap = clinical_document_ref(db, facility_id, "ART", "clients_demographics", uic).get()
        reg_snap = clinical_document_ref(db, facility_id, "ART", "clients_registry", uic).get()
        if not demo_snap.exists or not reg_snap.exists:
            return jsonify({"success": False, "error": "Complete ART record not found in this facility."}), 404

        encrypted_documents = [
            _sheets_encrypted_document(demo_snap, "clients_demographics"),
            _sheets_encrypted_document(reg_snap, "clients_registry"),
        ]
        backup_payload = {
            "backup_format": "tenant-db-encrypted-record-v1",
            "backup_id": secrets.token_urlsafe(18),
            "record_type": "ART",
            "crypto_version": CRYPTO_VERSION,
            # Apps Script stores this ciphertext-only JSON string in chunked cells.
            "encrypted_record": json.dumps(encrypted_documents, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str),
        }
        _, post_error = _sheets_backup_post(context, backup_payload)
        if post_error:
            return post_error
        return jsonify({"success": True, "message": "Encrypted ART record backed up to Google Sheets."}), 200
    except DataEncryptionError as error:
        app.logger.warning("ART encrypted Sheets backup blocked | facility=%s | reason=%s", context["facility_id"], str(error))
        return jsonify({"success": False, "error": "Backup blocked: the stored ART record is not fully application-encrypted."}), 409
    except Exception as error:
        app.logger.exception("ART encrypted Google Sheets backup failed | facility=%s | error_type=%s", context["facility_id"], type(error).__name__)
        return jsonify({"success": False, "error": "Unable to back up encrypted ART record."}), 503


@app.route("/api/prep/sheets-backup", methods=["POST"])
def prep_sheets_backup():
    context, error = get_prep_staff_context(PREP_WRITE_ROLES)
    if error:
        return error
    if not verify_prep_csrf_token():
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403
    request_data = request.get_json(silent=True) or {}
    uic = prep_normalize_uic(request_data.get("uic"))
    if not uic:
        return jsonify({"success": False, "error": "A valid UIC is required."}), 400
    try:
        facility_id = context["facility_id"]
        db = prep_get_tenant_db(facility_id)
        demo_snap = clinical_document_ref(db, facility_id, "PREP", "prep_demographics", uic).get()
        reg_snap = clinical_document_ref(db, facility_id, "PREP", "prep_registry", uic).get()
        if not demo_snap.exists or not reg_snap.exists:
            return jsonify({"success": False, "error": "Complete PrEP record not found in this facility."}), 404

        encrypted_documents = [
            _sheets_encrypted_document(demo_snap, "prep_demographics"),
            _sheets_encrypted_document(reg_snap, "prep_registry"),
        ]
        backup_payload = {
            "backup_format": "tenant-db-encrypted-record-v1",
            "backup_id": secrets.token_urlsafe(18),
            "record_type": "PREP",
            "crypto_version": CRYPTO_VERSION,
            # Apps Script stores this ciphertext-only JSON string in chunked cells.
            "encrypted_record": json.dumps(encrypted_documents, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str),
        }
        _, post_error = _sheets_backup_post(context, backup_payload)
        if post_error:
            return post_error
        return jsonify({"success": True, "message": "Encrypted PrEP record backed up to Google Sheets."}), 200
    except DataEncryptionError as error:
        app.logger.warning("PrEP encrypted Sheets backup blocked | facility=%s | reason=%s", context["facility_id"], str(error))
        return jsonify({"success": False, "error": "Backup blocked: the stored PrEP record is not fully application-encrypted."}), 409
    except Exception as error:
        app.logger.exception("PrEP encrypted Google Sheets backup failed | facility=%s | error_type=%s", context["facility_id"], type(error).__name__)
        return jsonify({"success": False, "error": "Unable to back up encrypted PrEP record."}), 503



@app.route("/api/art/export", methods=["POST"])
def art_export():
    """
    Secure server-side ART CSV export.

    Security boundary:
        Browser
          -> authenticated Flask session
          -> Mother DB staff revalidation
          -> role check
          -> CSRF check
          -> server-selected tenant
          -> tenant Admin SDK
          -> controlled CSV
    """

    context, error = get_art_staff_context(
        ART_EXPORT_ROLES
    )

    if error:
        return error

    if not verify_art_csrf_token():
        return jsonify(
            {
                "success": False,
                "error": "CSRF validation failed.",
            }
        ), 403

    payload = request.get_json(
        silent=True
    )

    if not isinstance(payload, dict):
        return jsonify(
            {
                "success": False,
                "error": "Invalid export request.",
            }
        ), 400

    scope = str(
        payload.get("scope", "active")
    ).strip().lower()

    if scope not in ART_EXPORT_ALLOWED_SCOPES:
        return jsonify(
            {
                "success": False,
                "error": "Invalid export scope.",
            }
        ), 400
    if scope == "deleted" and context.get("role") not in {"Admin", "SuperAdmin"}:
        return jsonify({"success": False, "error": "Admin clearance is required to export archived records."}), 403

    start_date = str(
        payload.get("date_start", "")
    ).strip()

    end_date = str(
        payload.get("date_end", "")
    ).strip()

    vl_status = str(
        payload.get("vl_status", "")
    ).strip()

    retention_status = str(
        payload.get("retention_status", "")
    ).strip()

    hide_pii = payload.get(
        "hide_pii",
        False,
    )

    if not isinstance(hide_pii, bool):
        return jsonify(
            {
                "success": False,
                "error": "Invalid PII export option.",
            }
        ), 400

    date_pattern = r"^\d{4}-\d{2}-\d{2}$"

    if start_date and not re.fullmatch(
        date_pattern,
        start_date,
    ):
        return jsonify(
            {
                "success": False,
                "error": "Invalid start date.",
            }
        ), 400

    if end_date and not re.fullmatch(
        date_pattern,
        end_date,
    ):
        return jsonify(
            {
                "success": False,
                "error": "Invalid end date.",
            }
        ), 400

    if start_date and end_date and start_date > end_date:
        return jsonify(
            {
                "success": False,
                "error": "Invalid date range.",
            }
        ), 400

    if vl_status not in ART_EXPORT_ALLOWED_VL:
        return jsonify(
            {
                "success": False,
                "error": "Invalid viral load filter.",
            }
        ), 400

    if retention_status not in ART_EXPORT_ALLOWED_RETENTION:
        return jsonify(
            {
                "success": False,
                "error": "Invalid retention filter.",
            }
        ), 400

    try:
        # IMPORTANT:
        # facility_id comes exclusively from the validated session.
        # It is NEVER accepted from the browser.
        db = art_get_tenant_db(
            context["facility_id"]
        )

        if scope == "deleted":
            source_records = art_export_deleted_records(db, context["facility_id"])
        else:
            source_records = art_export_registry_records(db, context["facility_id"])

        rows = []

        for record in source_records:
            uic = str(
                record.get("uic", "")
            ).strip()

            demographics = record.get(
                "demographics",
                {},
            )

            registry = record.get(
                "registry",
                {},
            )

            if not isinstance(demographics, dict):
                demographics = {}

            if not isinstance(registry, dict):
                registry = {}

            enrollment_date = (
                registry.get("artEnrollmentDate")
                or demographics.get("artDate")
                or demographics.get("incDate")
                or ""
            )

            if not art_export_date_matches(
                enrollment_date,
                start_date,
                end_date,
            ):
                continue

            current_vl_status = str(
                registry.get(
                    "vlStatus",
                    ""
                )
            ).strip()

            if vl_status and current_vl_status != vl_status:
                continue

            current_retention = str(
                registry.get(
                    "retentionStatus",
                    ""
                )
            ).strip()

            if (
                retention_status
                and current_retention != retention_status
            ):
                continue

            row = art_export_prepare_row(
                uic=uic,
                demographics=demographics,
                registry=registry,
                hide_pii=hide_pii,
                deleted=(scope == "deleted"),
            )

            if scope == "deleted":
                row["Archived At"] = art_export_clean_csv_value(
                    record.get("archived_at", "")
                )
                row["Deleted By"] = art_export_clean_csv_value(
                    record.get("deleted_by", "")
                )

                if hide_pii:
                    row["Deleted By"] = art_export_mask_pii(
                        row["Deleted By"]
                    )

            rows.append(row)

        if scope == "deleted":
            fieldnames = [
                "UIC",
                "Last Name",
                "First Name",
                "Middle Name",
                "Suffix",
                "Sex",
                "Key Population",
                "Birth Date",
                "Contact Number",
                "Email Address",
                "Address",
                "PhilHealth Number",
                "Mode of Transmission",
                "ART Enrollment Date",
                "ART Regimen",
                "ART Status",
                "VL Status",
                "VL Value",
                "Latest CD4",
                "Pills Remaining",
                "Retention Status",
                "Next Refill Date",
                "Dispense Date",
                "Pills Dispensed",
                "Dispensed By",
                "Generated Serial Code",
                "OHA-SIS URL",
                "Deleted Record",
                "Archived At",
                "Deleted By",
            ]
        else:
            fieldnames = [
                "UIC",
                "Last Name",
                "First Name",
                "Middle Name",
                "Suffix",
                "Sex",
                "Key Population",
                "Birth Date",
                "Contact Number",
                "Email Address",
                "Address",
                "PhilHealth Number",
                "Mode of Transmission",
                "ART Enrollment Date",
                "ART Regimen",
                "ART Status",
                "VL Status",
                "VL Value",
                "Latest CD4",
                "Pills Remaining",
                "Retention Status",
                "Next Refill Date",
                "Dispense Date",
                "Pills Dispensed",
                "Dispensed By",
                "Generated Serial Code",
                "OHA-SIS URL",
            ]

        output = io.StringIO(
            newline=""
        )

        writer = csv.DictWriter(
            output,
            fieldnames=fieldnames,
            extrasaction="ignore",
            quoting=csv.QUOTE_MINIMAL,
        )

        writer.writeheader()

        for row in rows:
            writer.writerow(row)

        csv_data = output.getvalue()


        response = Response(
            csv_data,
            mimetype="text/csv; charset=utf-8",
        )

        filename_scope = (
            "DELETED"
            if scope == "deleted"
            else "ACTIVE"
        )

        response.headers["Content-Disposition"] = (
            "attachment; "
            f'filename="ART_{filename_scope}_EXPORT.csv"'
        )

        response.headers["Cache-Control"] = (
            "no-store, no-cache, must-revalidate, max-age=0"
        )

        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"

        response.headers["X-Content-Type-Options"] = "nosniff"

        return response

    except Exception:
        return jsonify(
            {
                "success": False,
                "error": "Unable to generate ART export.",
            }
        ), 503


# =========================================================
# DATA MIGRATION & BULK IMPORT — STAFF SECURITY BOUNDARY
# =========================================================

@app.route("/batch-import", methods=["GET"])
@staff_required
def batch_import_page():
    return render_template("upload.html")

@app.route("/api/batch-import-clients", methods=["POST"])
def batch_import_clients():
    """
    Import mapped records into the authenticated staff member's
    facility database.

    Security:
        1. Revalidate staff session and Mother DB authorization
        2. Enforce write-role authorization
        3. Verify CSRF token
        4. Derive tenant from authenticated session
        5. Validate and bound request payload
        6. Normalize UICs
        7. Allowlist fields using the existing ART/PrEP schemas
        8. Commit Firestore writes in a bounded batch
        9. Record audit metadata without logging clinical payloads
    """

    # -----------------------------------------------------
    # 1. AUTHENTICATION + WRITE AUTHORIZATION
    # -----------------------------------------------------

    context, error = get_art_staff_context(ART_WRITE_ROLES)

    if error:
        return error

    # -----------------------------------------------------
    # 2. CSRF PROTECTION
    # -----------------------------------------------------

    if not verify_art_csrf_token():
        return jsonify({
            "success": False,
            "error": "Invalid or missing CSRF token."
        }), 403

    # -----------------------------------------------------
    # 3. REQUEST VALIDATION
    # -----------------------------------------------------

    payload = request.get_json(silent=True)

    if not isinstance(payload, dict):
        return jsonify({
            "success": False,
            "error": "Invalid migration request."
        }), 400

    records = payload.get("records")

    if not isinstance(records, list) or not records:
        return jsonify({
            "success": False,
            "error": "No data records supplied for migration."
        }), 400

    # The current mapper submits chunks of 100 records.
    if len(records) > 100:
        return jsonify({
            "success": False,
            "error": "Maximum 100 records per migration request."
        }), 413

    # -----------------------------------------------------
    # 4. PREPARE THE TENANT DATABASE
    # -----------------------------------------------------

    try:
        facility_id = context["facility_id"]
        db = art_get_tenant_db(facility_id)

        batch = db.batch()
        write_count = 0
        imported_uics = []
        skipped_count = 0

        now = datetime.now(timezone.utc).isoformat()

        def keep_nonblank_fields(data):
            """Omit blank incoming values while preserving False and numeric 0."""
            cleaned = {}
            for key, value in data.items():
                if value is None:
                    continue
                if isinstance(value, str) and not value.strip():
                    continue
                cleaned[key] = value
            return cleaned

        def merge_nonblank(existing, incoming):
            """Overlay only populated uploaded fields on the fetched database record."""
            merged = dict(existing or {})
            merged.update(keep_nonblank_fields(incoming))
            return merged

        # -------------------------------------------------
        # 5. VALIDATE + MAP EACH RECORD
        # -------------------------------------------------

        for item in records:
            if not isinstance(item, dict):
                raise ValueError("A migration record is invalid.")

            uic = art_normalize_uic(item.get("uic"))

            if not uic:
                skipped_count += 1
                continue

            raw_demo = item.get("demographics") or {}
            raw_registry = item.get("registry") or {}

            if not isinstance(raw_demo, dict):
                raise ValueError(
                    f"Invalid demographics structure for UIC {uic}."
                )

            if not isinstance(raw_registry, dict):
                raise ValueError(
                    f"Invalid registry structure for UIC {uic}."
                )

            # Bound and validate incoming JSON-like values.
            raw_demo = art_json_safe(raw_demo)
            raw_registry = art_json_safe(raw_registry)

            if not isinstance(raw_demo, dict) or not isinstance(
                raw_registry, dict
            ):
                raise ValueError("Invalid record structure.")

            # The HTML mapper uses shorter aliases for these fields.
            demo_aliases = {
                "iptStart": "iptStartDate",
                "iptEnd": "iptEndDate",
                "cptStart": "cptStartDate",
                "cptEnd": "cptEndDate",
                "tbStart": "tbTreatmentStart",
                "tbEnd": "tbTreatmentCompleted",
            }

            for old_key, new_key in demo_aliases.items():
                if old_key in raw_demo and new_key not in raw_demo:
                    raw_demo[new_key] = raw_demo[old_key]

            # The HTML mapper currently places these two fields
            # in registry, while staff.py stores them in demographics.
            for key in ("artRegimen", "artBy"):
                if key in raw_registry and key not in raw_demo:
                    raw_demo[key] = raw_registry[key]

            # Allowlisted ART fields only.
            art_demo = {
                key: value
                for key, value in raw_demo.items()
                if key in ART_DEMOGRAPHIC_FIELDS
            }

            art_registry = {
                key: value
                for key, value in raw_registry.items()
                if key in ART_REGISTRY_FIELDS
            }

            # PrEP uses its own collections and field allowlists.
            prep_demo = {
                key: value
                for key, value in raw_demo.items()
                if key in PREP_DEMOGRAPHIC_FIELDS
            }

            prep_registry = {
                key: value
                for key, value in raw_registry.items()
                if key in PREP_REGISTRY_FIELDS
            }

            # The mapper calls this field prepDate. The staff PrEP
            # schema also supports prepEnrollmentDate in its registry.
            if raw_demo.get("prepDate") and not prep_registry.get(
                "prepEnrollmentDate"
            ):
                prep_registry["prepEnrollmentDate"] = raw_demo["prepDate"]

            # If mapped PrEP details exist, derive its registry fields
            # from the demographic values where applicable.
            for key in (
                "prepStatus",
                "prepDosage",
                "prepRegimen",
                "generated_serial_code",
            ):
                if key in raw_demo and key not in prep_registry:
                    prep_registry[key] = raw_demo[key]

            # Filter again after derived fields are added.
            prep_registry = {
                key: value
                for key, value in prep_registry.items()
                if key in PREP_REGISTRY_FIELDS
            }

            # Blank uploaded cells must not erase values already stored in Firestore.
            # Keep explicit False and 0 values because they may be meaningful.
            art_demo = keep_nonblank_fields(art_demo)
            art_registry = keep_nonblank_fields(art_registry)
            prep_demo = keep_nonblank_fields(prep_demo)
            prep_registry = keep_nonblank_fields(prep_registry)

            # Determine whether the row contains ART and/or PrEP data.
            has_art_data = bool(art_demo or art_registry)
            has_prep_data = bool(prep_demo or prep_registry)

            if not has_art_data and not has_prep_data:
                skipped_count += 1
                continue

            # -------------------------------------------------
            # 6. WRITE ART DOCUMENTS
            # -------------------------------------------------

            if has_art_data:
                art_demo_ref = clinical_document_ref(db, facility_id, "ART", "clients_demographics", uic)
                art_reg_ref = clinical_document_ref(db, facility_id, "ART", "clients_registry", uic)
                existing_art_demo_snap = art_demo_ref.get()
                existing_art_reg_snap = art_reg_ref.get()

                if art_demo:
                    art_demo = merge_nonblank(
                        clinical_decode(facility_id, existing_art_demo_snap, "ART", "clients_demographics"),
                        art_demo,
                    )
                    art_demo["lastUpdatedAt"] = now
                    art_demo["lastUpdatedBy"] = context["name"]
                    batch.set(art_demo_ref, clinical_encode(facility_id, "ART", "clients_demographics", uic, art_demo), merge=True)
                    write_count += 1

                if art_registry:
                    art_registry = merge_nonblank(
                        clinical_decode(facility_id, existing_art_reg_snap, "ART", "clients_registry"),
                        art_registry,
                    )
                    art_registry["lastUpdatedAt"] = now
                    art_registry["lastUpdatedBy"] = context["name"]
                    batch.set(art_reg_ref, clinical_encode(facility_id, "ART", "clients_registry", uic, art_registry), merge=True)
                    write_count += 1

            # -------------------------------------------------
            # 7. WRITE PREP DOCUMENTS
            # -------------------------------------------------

            if has_prep_data:
                prep_demo_ref = clinical_document_ref(db, facility_id, "PREP", "prep_demographics", uic)
                prep_reg_ref = clinical_document_ref(db, facility_id, "PREP", "prep_registry", uic)
                existing_prep_demo_snap = prep_demo_ref.get()
                existing_prep_reg_snap = prep_reg_ref.get()

                if prep_demo:
                    prep_demo = merge_nonblank(
                        clinical_decode(facility_id, existing_prep_demo_snap, "PREP", "prep_demographics"),
                        prep_demo,
                    )
                    prep_demo["lastUpdatedAt"] = now
                    prep_demo["lastUpdatedBy"] = context["name"]
                    batch.set(prep_demo_ref, clinical_encode(facility_id, "PREP", "prep_demographics", uic, prep_demo), merge=True)
                    write_count += 1

                if prep_registry:
                    prep_registry = merge_nonblank(
                        clinical_decode(facility_id, existing_prep_reg_snap, "PREP", "prep_registry"),
                        prep_registry,
                    )
                    prep_registry["lastUpdatedAt"] = now
                    prep_registry["lastUpdatedBy"] = context["name"]
                    batch.set(prep_reg_ref, clinical_encode(facility_id, "PREP", "prep_registry", uic, prep_registry), merge=True)
                    write_count += 1

            imported_uics.append(uic)

        # -----------------------------------------------------
        # 8. REJECT EMPTY IMPORTS
        # -----------------------------------------------------

        if write_count == 0:
            return jsonify({
                "success": False,
                "error": "No valid mapped records were available to import.",
                "skipped": skipped_count,
            }), 400

        # -----------------------------------------------------
        # 9. COMMIT TENANT DATABASE WRITES
        # -----------------------------------------------------

        # Four document writes per record maximum; with 100 records,
        # the current mapper remains below Firestore's 500-write limit.
        batch.commit()

        # Audit is intentionally limited to individual CREATE/UPDATE/ARCHIVE operations.

        return jsonify({
            "success": True,
            "facility_id": facility_id,
            "count": len(imported_uics),
            "skipped": skipped_count,
            "message": "Migration batch imported successfully.",
        }), 200

    except ValueError as exc:
        return jsonify({
            "success": False,
            "error": str(exc),
        }), 400

    except Exception as exc:
        # Log technical details server-side only.
        print(
            "Bulk import failed:",
            {
                "facility_id": context.get("facility_id"),
                "error": repr(exc),
            }
        )

        return jsonify({
            "success": False,
            "error": "Unable to import migration batch.",
        }), 503


@app.route("/art-import", methods=["GET"])
@staff_required
def art_import_page():
    return render_template("art_import.html")


@app.route("/prep-upload", methods=["GET"])
@staff_required
def prep_upload_page():
    return render_template("prep_upload.html")


# =========================================================
# STAFF LOGOUT
# =========================================================

@app.route("/logout", methods=["GET"])
def logout():
    session.clear()
    return redirect(url_for("login_page"))

# =========================================================
# SHARED CLIENT IDENTITY / QR CIPHER ENGINE
# Added as an isolated module. Existing ART/PrEP routes are unchanged.
# =========================================================

QR_IDENTITY_COLLECTION = "client_identities"
QR_IDENTITY_INDEX_COLLECTION = "client_identity_index"


def qr_identity_index_id(facility_id, client_code):
    """Create a tenant-keyed blind index; this is NOT the QR cipher."""
    return blind_index(facility_id, "client_code", client_code)


def qr_collect_program_records(db, program, facility_id):
    """Read a program's existing documents and index them by Client Code."""
    collection_map = {
        "ART": ("clients_demographics", "clients_registry"),
        "PREP": ("prep_demographics", "prep_registry"),
    }
    if program not in collection_map:
        raise ValueError("Unsupported program.")

    records = {}
    for collection_name in collection_map[program]:
        for snapshot in db.collection(collection_name).stream():
            data = clinical_decode(facility_id, snapshot, program, collection_name)
            client_code = str(data.get("generated_serial_code") or "").strip()
            if not client_code or client_code == "---":
                continue

            key = client_code.casefold()
            entry = records.setdefault(key, {
                "client_code": client_code,
                "document_id": snapshot.id,
                "collections": [],
                "ambiguous": False,
                "conflicting_document_ids": [],
            })

            # Demographics and registry should point to the same UIC.
            # Different IDs for the same program + Client Code are flagged.
            if entry["document_id"] != snapshot.id:
                entry["ambiguous"] = True
                if snapshot.id not in entry["conflicting_document_ids"]:
                    entry["conflicting_document_ids"].append(snapshot.id)

            if collection_name not in entry["collections"]:
                entry["collections"].append(collection_name)

    return records


def qr_resolve_and_store_identity(
    db,
    facility_id,
    client_code,
    art_records=None,
    prep_records=None,
):
    """Link existing ART/PrEP document IDs under one Firestore identity ID."""
    client_code = str(client_code or "").strip()
    if not client_code or client_code == "---":
        return None, "Invalid Client Code."

    if art_records is None:
        art_records = qr_collect_program_records(db, "ART", facility_id)
    if prep_records is None:
        prep_records = qr_collect_program_records(db, "PREP", facility_id)

    key = client_code.casefold()
    art_record = art_records.get(key)
    prep_record = prep_records.get(key)

    if not art_record and not prep_record:
        return None, "No existing ART or PrEP record found."
    if art_record and art_record.get("ambiguous"):
        return None, "Multiple ART document IDs found for this Client Code."
    if prep_record and prep_record.get("ambiguous"):
        return None, "Multiple PrEP document IDs found for this Client Code."

    # ART and PrEP document IDs are allowed to differ. Client Code links them.
    index_id = qr_identity_index_id(facility_id, client_code)
    index_ref = db.collection(QR_IDENTITY_INDEX_COLLECTION).document(index_id)
    identity_collection = db.collection(QR_IDENTITY_COLLECTION)
    transaction = db.transaction()

    @firestore.transactional
    def get_or_create_identity_ref(txn):
        index_snapshot = index_ref.get(transaction=txn)
        if index_snapshot.exists:
            index_data = index_snapshot.to_dict() or {}
            identity_id = str(index_data.get("identity_document_id") or "").strip()
            if not identity_id:
                raise ValueError("Identity index is incomplete.")
            return identity_collection.document(identity_id)

        # Firestore generates the actual cipher document ID.
        new_identity_ref = identity_collection.document()
        txn.set(new_identity_ref, {
            "facility_id": facility_id,
            "client_code_enc": encrypt_value(facility_id, client_code),
            "created_at": firestore.SERVER_TIMESTAMP,
        })
        txn.set(index_ref, {
            "identity_document_id": new_identity_ref.id,
            "facility_id": facility_id,
            "created_at": firestore.SERVER_TIMESTAMP,
        })
        return new_identity_ref

    try:
        identity_ref = get_or_create_identity_ref(transaction)
    except Exception as exc:
        return None, str(exc) or "Unable to create shared identity."

    identity_snapshot = identity_ref.get()
    if not identity_snapshot.exists:
        return None, "Shared identity document is missing."

    identity_data = {
        "facility_id": facility_id,
        "client_code_enc": encrypt_value(facility_id, client_code),
        "art_document_id": art_record["document_id"] if art_record else None,
        "prep_document_id": prep_record["document_id"] if prep_record else None,
        "programs": [
            name for name, record in (("ART", art_record), ("PREP", prep_record))
            if record
        ],
        "updated_at": firestore.SERVER_TIMESTAMP,
    }
    identity_ref.set(identity_data, merge=True)

    return {
        "cipher": identity_ref.id,
        "client_code": client_code,
        "art_document_id": identity_data["art_document_id"],
        "prep_document_id": identity_data["prep_document_id"],
        "programs": identity_data["programs"],
    }, None


@app.route("/qr-scanner", methods=["GET"])
def qr_scanner_page():
    """Authenticated laptop page for short-lived phone QR pairing."""
    art_context, art_error = get_art_staff_context()
    if art_error:
        return redirect(url_for("login_page")) if getattr(art_error, "status_code", None) == 401 else art_error
    prep_context, prep_error = get_prep_staff_context()
    if prep_error:
        return prep_error
    if art_context["facility_id"] != prep_context["facility_id"]:
        return jsonify({"success": False, "error": "Staff facility authorization mismatch."}), 403
    response = app.make_response(render_template("qr_scanner.html"))
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    response.headers["Pragma"] = "no-cache"
    return response


@app.route("/api/qr/identity/backfill", methods=["POST"])
def qr_identity_backfill():
    """Backfill shared identities for existing clients in this facility."""
    context, error = get_art_staff_context({"Admin", "SuperAdmin"})
    if error:
        return error

    if not (verify_art_csrf_token() or verify_prep_csrf_token()):
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403

    try:
        facility_id = context["facility_id"]
        db = art_get_tenant_db(facility_id)

        # Read the four source collections once, not once per client.
        art_records = qr_collect_program_records(db, "ART", facility_id)
        prep_records = qr_collect_program_records(db, "PREP", facility_id)
        all_keys = set(art_records) | set(prep_records)

        processed = 0
        created_or_updated = 0
        skipped = []

        for key in all_keys:
            art_record = art_records.get(key)
            prep_record = prep_records.get(key)
            source_record = art_record or prep_record
            client_code = source_record["client_code"]
            processed += 1

            if art_record and art_record.get("ambiguous"):
                skipped.append({"client_code": client_code, "reason": "Ambiguous ART document IDs."})
                continue
            if prep_record and prep_record.get("ambiguous"):
                skipped.append({"client_code": client_code, "reason": "Ambiguous PrEP document IDs."})
                continue

            result, problem = qr_resolve_and_store_identity(
                db,
                facility_id,
                client_code,
                art_records=art_records,
                prep_records=prep_records,
            )
            if problem:
                skipped.append({"client_code": client_code, "reason": problem})
            else:
                created_or_updated += 1

        return jsonify({
            "success": True,
            "processed": processed,
            "created_or_updated": created_or_updated,
            "skipped_count": len(skipped),
            "skipped": skipped[:100],
            "skipped_truncated": len(skipped) > 100,
        }), 200

    except Exception:
        app.logger.exception("QR identity backfill failed")
        return jsonify({
            "success": False,
            "error": "Unable to complete identity backfill.",
        }), 503


@app.route("/api/qr/identity/<cipher>", methods=["GET"])
def qr_identity_lookup(cipher):
    """Resolve a QR cipher for the authenticated staff laptop only."""
    context, error = get_art_staff_context()
    if error:
        return error

    cipher = str(cipher or "").strip()
    if not cipher or len(cipher) > 150 or "/" in cipher:
        return jsonify({"success": False, "error": "Invalid QR cipher."}), 400

    try:
        db = art_get_tenant_db(context["facility_id"])
        identity_snapshot = (
            db.collection(QR_IDENTITY_COLLECTION).document(cipher).get()
        )
        if not identity_snapshot.exists:
            return jsonify({"success": False, "error": "Client identity not found."}), 404

        identity = identity_snapshot.to_dict() or {}
        if identity.get("facility_id") != context["facility_id"]:
            return jsonify({"success": False, "error": "Identity does not belong to this facility."}), 403

        return jsonify({
            "success": True,
            "cipher": identity_snapshot.id,
            "client_code": decrypt_value(context["facility_id"], identity.get("client_code_enc")),
            "art_document_id": identity.get("art_document_id"),
            "prep_document_id": identity.get("prep_document_id"),
            "programs": identity.get("programs", []),
        }), 200

    except Exception:
        app.logger.exception("QR identity lookup failed")
        return jsonify({"success": False, "error": "Unable to resolve QR identity."}), 503


# =========================================================
# END SHARED CLIENT IDENTITY / QR CIPHER ENGINE
# =========================================================


# =========================================================
# UNIFIED CLIENT DIRECTORY — ADDITIVE ROUTE ONLY
# Existing ART/PrEP authorization helpers remain unchanged.
# =========================================================

# =========================================================
# SECURE CLIENT QR LABEL GENERATION
# Uses the existing client_identities cipher consumed by the phone scanner.
# =========================================================

QR_GENERATION_BATCH_LIMIT = 25


def qr_collect_generation_indexes(db, facility_id):
    """Build active UIC-to-client-code maps from tenant records only."""
    uic_map = {}
    uic_issues = {}
    code_uics = {}
    program_indexes = {}
    program_specs = (
        ("ART", "clients_registry", "clients_demographics", art_normalize_uic),
        ("PREP", "prep_registry", "prep_demographics", prep_normalize_uic),
    )

    for program, registry_name, demo_name, normalizer in program_specs:
        demo_snapshots = list(db.collection(demo_name).stream())
        registry_snapshots = list(db.collection(registry_name).stream())
        demo_by_id = {snap.id: snap for snap in demo_snapshots}
        decoded_demo = {
            snap.id: clinical_decode(facility_id, snap, program, demo_name)
            for snap in demo_snapshots
        }
        decoded_registry = {
            snap.id: clinical_decode(facility_id, snap, program, registry_name)
            for snap in registry_snapshots
        }

        # Match the existing shared-identity helper's document-link semantics.
        records_by_code = {}
        for collection_name, snapshots, decoded in (
            (demo_name, demo_snapshots, decoded_demo),
            (registry_name, registry_snapshots, decoded_registry),
        ):
            for snapshot in snapshots:
                data = decoded.get(snapshot.id, {})
                client_code = str(data.get("generated_serial_code") or "").strip()
                if not client_code or client_code == "---":
                    continue
                key = client_code.casefold()
                entry = records_by_code.setdefault(key, {
                    "client_code": client_code,
                    "document_id": snapshot.id,
                    "collections": [],
                    "ambiguous": False,
                    "conflicting_document_ids": [],
                })
                if entry["document_id"] != snapshot.id:
                    entry["ambiguous"] = True
                    if snapshot.id not in entry["conflicting_document_ids"]:
                        entry["conflicting_document_ids"].append(snapshot.id)
                if collection_name not in entry["collections"]:
                    entry["collections"].append(collection_name)

        program_indexes[program] = records_by_code

        # Only paired, active registry + demographics records are eligible.
        for registry_snapshot in registry_snapshots:
            registry = decoded_registry.get(registry_snapshot.id, {})
            demo_snapshot = demo_by_id.get(registry_snapshot.id)
            demographics = decoded_demo.get(registry_snapshot.id, {})

            if registry.get("isArchived", False) is True or demographics.get("isArchived", False) is True:
                continue

            registry_uic = normalizer(registry.get("uic"))
            demo_uic = normalizer(demographics.get("uic"))
            uic = registry_uic or demo_uic
            if not uic:
                continue

            if not demo_snapshot or not demo_snapshot.exists:
                uic_issues.setdefault(uic, "The matching demographics record is missing.")
                continue
            if registry_uic and demo_uic and registry_uic != demo_uic:
                uic_issues[uic] = "Registry and demographics identifiers do not match."
                continue

            registry_code = str(registry.get("generated_serial_code") or "").strip()
            demo_code = str(demographics.get("generated_serial_code") or "").strip()
            if registry_code and demo_code and registry_code.casefold() != demo_code.casefold():
                uic_issues[uic] = "Registry and demographics client codes do not match."
                continue

            client_code = registry_code or demo_code
            if not client_code or client_code == "---":
                uic_issues.setdefault(uic, "No generated client code is available for this record.")
                continue

            uic_map.setdefault(uic, []).append({
                "program": program,
                "client_code": client_code,
                "document_id": registry_snapshot.id,
            })
            code_uics.setdefault(client_code.casefold(), set()).add(uic)

    return (
        uic_map,
        uic_issues,
        program_indexes.get("ART", {}),
        program_indexes.get("PREP", {}),
        code_uics,
    )


def qr_validate_generation_mapping(
    client_code, expected_uic, source_records, art_records, prep_records, code_uics
):
    """Reject ambiguous or cross-client identity mappings before QR creation."""
    code_key = str(client_code or "").casefold()
    if code_uics.get(code_key, set()) != {expected_uic}:
        return False, "This client code is missing, duplicated, or linked to another client."

    source_by_program = {item["program"]: item for item in source_records}
    for program, records in (("ART", art_records), ("PREP", prep_records)):
        record = records.get(code_key)
        if not record:
            continue
        if record.get("ambiguous"):
            return False, f"The {program} client code is linked to ambiguous document IDs."
        source = source_by_program.get(program)
        if not source or str(record.get("document_id") or "") != str(source.get("document_id") or ""):
            return False, f"The {program} identity link does not match the selected client record."

    return True, None


@app.route("/api/qr/generate", methods=["POST"])
@rate_limit_auth("qr_generate", 5, 60)
def qr_generate_client_labels():
    """Generate printable QR labels for existing clients in the current facility."""
    allowed_roles = {"Editor", "Admin", "SuperAdmin"}
    art_context, art_error = get_art_staff_context(allowed_roles)
    if art_error:
        return art_error
    prep_context, prep_error = get_prep_staff_context(allowed_roles)
    if prep_error:
        return prep_error

    if (
        art_context["facility_id"] != prep_context["facility_id"]
        or art_context["uid"] != prep_context["uid"]
    ):
        return jsonify({"success": False, "error": "Staff facility authorization mismatch."}), 403
    if not verify_qr_dual_csrf():
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403

    if not request.is_json:
        return jsonify({"success": False, "error": "JSON request required."}), 415
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict) or set(payload.keys()) != {"uics"}:
        return jsonify({"success": False, "error": "Invalid QR generation request."}), 400

    raw_uics = payload.get("uics")
    if not isinstance(raw_uics, list) or not raw_uics or len(raw_uics) > QR_GENERATION_BATCH_LIMIT:
        return jsonify({
            "success": False,
            "error": f"Select between 1 and {QR_GENERATION_BATCH_LIMIT} clients per batch.",
        }), 400

    normalized_uics = []
    for raw_uic in raw_uics:
        uic = art_normalize_uic(raw_uic)
        if not uic or prep_normalize_uic(raw_uic) != uic:
            return jsonify({"success": False, "error": "One or more client identifiers are invalid."}), 400
        if uic not in normalized_uics:
            normalized_uics.append(uic)

    try:
        import base64
        import qrcode
        import qrcode.image.svg

        facility_id = art_context["facility_id"]
        db = art_get_tenant_db(facility_id)
        uic_map, uic_issues, art_records, prep_records, code_uics = qr_collect_generation_indexes(
            db, facility_id
        )

        labels = []
        skipped = []
        for uic in normalized_uics:
            if uic in uic_issues:
                skipped.append({"uic": uic, "reason": uic_issues[uic]})
                continue

            source_records = uic_map.get(uic, [])
            if not source_records:
                skipped.append({"uic": uic, "reason": "No eligible active ART or PrEP record was found."})
                continue

            programs = [item["program"] for item in source_records]
            if len(programs) != len(set(programs)):
                skipped.append({"uic": uic, "reason": "Multiple records exist for this client and program."})
                continue

            client_codes = {item["client_code"].casefold() for item in source_records}
            if len(client_codes) != 1:
                skipped.append({"uic": uic, "reason": "ART and PrEP records have different client codes; manual reconciliation is required."})
                continue

            client_code = source_records[0]["client_code"]
            valid_mapping, mapping_problem = qr_validate_generation_mapping(
                client_code, uic, source_records, art_records, prep_records, code_uics
            )
            if not valid_mapping:
                skipped.append({"uic": uic, "reason": mapping_problem or "Client identity validation failed."})
                continue

            identity, identity_problem = qr_resolve_and_store_identity(
                db, facility_id, client_code,
                art_records=art_records, prep_records=prep_records,
            )
            if identity_problem or not identity:
                skipped.append({"uic": uic, "reason": identity_problem or "Unable to create the client identity."})
                continue

            # Confirm the exact existing scanner resolver maps this cipher back
            # to the selected active UIC before emitting a printable QR.
            resolved, resolve_problem = qr_resolve_cipher_to_directory_match(
                db, facility_id, identity["cipher"]
            )
            if resolve_problem or not resolved or resolved.get("uic") != uic:
                skipped.append({"uic": uic, "reason": resolve_problem or "The generated identity did not resolve to the selected client."})
                continue

            qr_buffer = io.BytesIO()
            qr_image = qrcode.make(
                identity["cipher"],
                image_factory=qrcode.image.svg.SvgPathImage,
                box_size=8,
                border=4,
            )
            qr_image.save(qr_buffer)
            qr_data_uri = "data:image/svg+xml;base64," + base64.b64encode(
                qr_buffer.getvalue()
            ).decode("ascii")

            # Server-only audit: keyed UIC index, never raw UIC/client code/name/cipher.
            audit_ref = db.collection("qr_audit_logs").document()
            audit_ref.set({
                "event_id": audit_ref.id,
                "action": "QR_LABEL_GENERATED",
                "facility_id": facility_id,
                "staff_uid": art_context["uid"],
                "uic_bidx": blind_index(facility_id, "uic", uic),
                "timestamp": firestore.SERVER_TIMESTAMP,
            })

            # The authorized browser already has the directory's display name;
            # only UIC (for label selection) and the QR image are returned.
            labels.append({"uic": uic, "qr_data_uri": qr_data_uri})

        response = jsonify({
            "success": True,
            "generated_count": len(labels),
            "skipped_count": len(skipped),
            "labels": labels,
            "skipped": skipped,
        })
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
        return response, 200

    except Exception:
        app.logger.exception("QR client label generation failed")
        return jsonify({"success": False, "error": "Unable to generate client QR labels."}), 503


# =========================================================
# SECURE PHONE-TO-LAPTOP QR SCANNER PAIRING
# Pairing tokens are 256-bit, short-lived bearer capabilities.
# The raw token is carried only in a URL fragment (never sent in HTTP logs).
# =========================================================

QR_PAIRING_COLLECTION = "qr_scan_pairings"
QR_PAIRING_INDEX_COLLECTION = "qr_scan_pairing_index"
QR_PAIRING_TTL_SECONDS = 300


def verify_qr_dual_csrf():
    """Verify both existing program CSRF tokens without changing either helper."""
    expected_art = str(session.get(ART_CSRF_SESSION_KEY, ""))
    expected_prep = str(session.get(PREP_CSRF_SESSION_KEY, ""))
    supplied_art = str(request.headers.get("X-CSRF-Token", "")).strip()
    supplied_prep = str(request.headers.get("X-CSRF-Token-Prep", "")).strip()
    return bool(
        expected_art and expected_prep and supplied_art and supplied_prep
        and hmac.compare_digest(expected_art, supplied_art)
        and hmac.compare_digest(expected_prep, supplied_prep)
    )


def qr_pairing_digest(token):
    return hashlib.sha256(str(token or "").encode("utf-8")).hexdigest()


def qr_resolve_cipher_to_directory_match(db, facility_id, cipher):
    """Resolve QR cipher -> generated_serial_code -> one active UIC, server-side."""
    cipher = str(cipher or "").strip()
    if not cipher or len(cipher) > 150 or not re.fullmatch(r"[A-Za-z0-9_-]+", cipher):
        return None, "Invalid QR code."

    identity_snapshot = db.collection(QR_IDENTITY_COLLECTION).document(cipher).get()
    if not identity_snapshot.exists:
        return None, "QR code was not found."

    identity = identity_snapshot.to_dict() or {}
    if identity.get("facility_id") != facility_id:
        return None, "QR code was not found."

    client_code = str(decrypt_value(facility_id, identity.get("client_code_enc")) or "").strip()
    if not client_code or client_code == "---":
        return None, "QR identity is incomplete."

    matches = []
    program_specs = (
        ("ART", "clients_registry", "clients_demographics", "art_document_id", art_normalize_uic),
        ("PREP", "prep_registry", "prep_demographics", "prep_document_id", prep_normalize_uic),
    )

    for program, registry_name, demo_name, id_field, normalizer in program_specs:
        document_key = str(identity.get(id_field) or "").strip()
        if not document_key:
            continue

        registry_snapshot = db.collection(registry_name).document(document_key).get()
        demo_snapshot = db.collection(demo_name).document(document_key).get()
        if not registry_snapshot.exists or not demo_snapshot.exists:
            return None, "The linked client record is incomplete."

        registry = clinical_decode(facility_id, registry_snapshot, program, registry_name)
        demographics = clinical_decode(facility_id, demo_snapshot, program, demo_name)
        registry_code = str(registry.get("generated_serial_code") or "").strip()
        demo_code = str(demographics.get("generated_serial_code") or "").strip()
        if not any(code and code.casefold() == client_code.casefold() for code in (registry_code, demo_code)):
            return None, "The QR identity does not match its linked record."
        if registry.get("isArchived", False) is True or demographics.get("isArchived", False) is True:
            continue

        uic = normalizer(registry.get("uic") or demographics.get("uic"))
        if not uic:
            return None, "The linked client record has no valid identifier."
        matches.append({"uic": uic, "program": program})

    if not matches:
        return None, "No active client record was found for this QR code."

    unique_uics = {item["uic"] for item in matches}
    if len(unique_uics) != 1:
        return None, "The QR code matches conflicting client records. Please contact your administrator."

    return {
        "uic": next(iter(unique_uics)),
        "programs": sorted({item["program"] for item in matches}),
    }, None


@app.route("/api/qr/pairing/create", methods=["POST"])
@rate_limit_auth("qr_pair_create", 10, 60)
def qr_pairing_create():
    art_context, art_error = get_art_staff_context()
    if art_error:
        return art_error
    prep_context, prep_error = get_prep_staff_context()
    if prep_error:
        return prep_error
    if art_context["facility_id"] != prep_context["facility_id"]:
        return jsonify({"success": False, "error": "Staff facility authorization mismatch."}), 403
    if not verify_qr_dual_csrf():
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403

    try:
        facility_id = art_context["facility_id"]
        db = art_get_tenant_db(facility_id)
        token = secrets.token_urlsafe(32)
        token_hash = qr_pairing_digest(token)
        now = int(time.time())
        pairing_data = {
            "facility_id": facility_id,
            "staff_uid": art_context["uid"],
            "created_at": now,
            "expires_at": now + QR_PAIRING_TTL_SECONDS,
            "expires_at_at": datetime.fromtimestamp(now + QR_PAIRING_TTL_SECONDS, tz=timezone.utc),
            "status": "pending",
        }
        db.collection(QR_PAIRING_COLLECTION).document(token_hash).set(pairing_data)
        if mother_db is None:
            db.collection(QR_PAIRING_COLLECTION).document(token_hash).delete()
            raise RuntimeError("Pairing index service is unavailable.")
        mother_db.collection(QR_PAIRING_INDEX_COLLECTION).document(token_hash).set({
            "facility_id": facility_id,
            "staff_uid": art_context["uid"],
            "expires_at": now + QR_PAIRING_TTL_SECONDS,
            "expires_at_at": datetime.fromtimestamp(now + QR_PAIRING_TTL_SECONDS, tz=timezone.utc),
        })
        phone_url = request.url_root.rstrip("/") + url_for("qr_phone_scanner_page") + "#" + token
        # Generate the pairing QR on the server; no third-party QR script runs
        # in the authenticated laptop page.
        import base64
        import qrcode
        import qrcode.image.svg
        qr_buffer = io.BytesIO()
        qr_image = qrcode.make(
            phone_url,
            image_factory=qrcode.image.svg.SvgPathImage,
            box_size=8,
            border=4,
        )
        qr_image.save(qr_buffer)
        qr_data_uri = "data:image/svg+xml;base64," + base64.b64encode(qr_buffer.getvalue()).decode("ascii")
        response = jsonify({"success": True, "phone_url": phone_url, "qr_data_uri": qr_data_uri, "expires_in": QR_PAIRING_TTL_SECONDS})
        response.headers["Cache-Control"] = "no-store"
        return response, 200
    except Exception:
        app.logger.exception("QR pairing creation failed")
        return jsonify({"success": False, "error": "Unable to create a secure scanner session."}), 503


@app.route("/qr-scan/phone", methods=["GET"])
def qr_phone_scanner_page():
    """Phone scanner page; pairing capability is supplied only in URL fragment."""
    response = app.make_response(render_template("qr_phone_scanner.html"))
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
    return response


@app.route("/api/qr/scan/submit", methods=["POST"])
@rate_limit_auth("qr_scan_submit", 20, 60)
def qr_scan_submit():
    # This endpoint is intentionally accessible to the paired phone without a
    # staff cookie. The high-entropy, five-minute, single-use token is its
    # narrowly scoped capability; no client identifier is accepted in a URL.
    if not request.is_json:
        return jsonify({"success": False, "error": "Invalid request."}), 415
    payload = request.get_json(silent=True) or {}
    token = str(payload.get("pair_token") or "").strip()
    cipher = str(payload.get("cipher") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{40,64}", token) or not re.fullmatch(r"[A-Za-z0-9_-]{1,150}", cipher):
        return jsonify({"success": False, "error": "Invalid or expired scanner session."}), 400

    token_hash = qr_pairing_digest(token)
    try:
        # The mother database contains only a short-lived pairing index; all
        # client identity and clinical data remain in the facility tenant DB.
        if mother_db is None:
            return jsonify({"success": False, "error": "Scanner service unavailable."}), 503
        index_ref = mother_db.collection(QR_PAIRING_INDEX_COLLECTION).document(token_hash)
        index_snapshot = index_ref.get()
        if not index_snapshot.exists:
            return jsonify({"success": False, "error": "Invalid or expired scanner session."}), 404
        index_data = index_snapshot.to_dict() or {}
        facility_id = str(index_data.get("facility_id") or "").strip()
        if (not facility_id or facility_id.lower() == "master"
                or int(index_data.get("expires_at") or 0) < int(time.time())):
            index_ref.delete()
            return jsonify({"success": False, "error": "Invalid or expired scanner session."}), 410
        db = art_get_tenant_db(facility_id)
        pairing_snapshot = db.collection(QR_PAIRING_COLLECTION).document(token_hash).get()
        if not pairing_snapshot.exists:
            index_ref.delete()
            return jsonify({"success": False, "error": "Invalid or expired scanner session."}), 404
        pairing = pairing_snapshot.to_dict() or {}
        now = int(time.time())
        if (pairing.get("facility_id") != facility_id
                or pairing.get("staff_uid") != str(index_data.get("staff_uid") or "")
                or pairing.get("status") != "pending"
                or int(pairing.get("expires_at") or 0) < now):
            return jsonify({"success": False, "error": "Invalid or expired scanner session."}), 410

        match, problem = qr_resolve_cipher_to_directory_match(db, facility_id, cipher)
        if problem:
            return jsonify({"success": False, "error": problem}), 404

        pairing_ref = db.collection(QR_PAIRING_COLLECTION).document(token_hash)
        transaction = db.transaction()

        @firestore.transactional
        def complete_pairing(txn):
            current = pairing_ref.get(transaction=txn)
            current_data = current.to_dict() or {}
            if (not current.exists or current_data.get("status") != "pending"
                    or int(current_data.get("expires_at") or 0) < int(time.time())):
                raise ValueError("Scanner session is no longer available.")
            txn.update(pairing_ref, {
                "status": "completed",
                "uic_enc": encrypt_value(facility_id, match["uic"]),
                "programs": match["programs"],
                "completed_at": int(time.time()),
            })

        complete_pairing(transaction)
        index_ref.set({"status": "completed"}, merge=True)
        return jsonify({"success": True, "message": "Client matched. Check the laptop screen."}), 200
    except ValueError:
        return jsonify({"success": False, "error": "Scanner session has already been used or expired."}), 410
    except Exception:
        app.logger.exception("QR scan submission failed")
        return jsonify({"success": False, "error": "Unable to process this QR code."}), 503


@app.route("/api/qr/pairing/poll", methods=["POST"])
@rate_limit_auth("qr_pair_poll", 60, 60)
def qr_pairing_poll():
    art_context, art_error = get_art_staff_context()
    if art_error:
        return art_error
    prep_context, prep_error = get_prep_staff_context()
    if prep_error:
        return prep_error
    if art_context["facility_id"] != prep_context["facility_id"]:
        return jsonify({"success": False, "error": "Staff facility authorization mismatch."}), 403
    if not verify_qr_dual_csrf():
        return jsonify({"success": False, "error": "CSRF validation failed."}), 403

    payload = request.get_json(silent=True) or {}
    token = str(payload.get("pair_token") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{40,64}", token):
        return jsonify({"success": False, "error": "Invalid scanner session."}), 400
    try:
        facility_id = art_context["facility_id"]
        db = art_get_tenant_db(facility_id)
        pairing_ref = db.collection(QR_PAIRING_COLLECTION).document(qr_pairing_digest(token))
        pairing_snapshot = pairing_ref.get()
        if not pairing_snapshot.exists:
            return jsonify({"success": False, "error": "Scanner session expired."}), 410
        pairing = pairing_snapshot.to_dict() or {}
        if (pairing.get("facility_id") != facility_id or pairing.get("staff_uid") != art_context["uid"]):
            return jsonify({"success": False, "error": "Scanner session is not available."}), 403
        if int(pairing.get("expires_at") or 0) < int(time.time()):
            pairing_ref.delete()
            if mother_db is not None:
                mother_db.collection(QR_PAIRING_INDEX_COLLECTION).document(qr_pairing_digest(token)).delete()
            return jsonify({"success": False, "error": "Scanner session expired."}), 410
        if pairing.get("status") != "completed":
            return jsonify({"success": True, "status": "pending"}), 200

        uic = str(decrypt_value(facility_id, pairing.get("uic_enc")) or "").strip()
        programs = pairing.get("programs") if isinstance(pairing.get("programs"), list) else []
        pairing_ref.delete()
        if mother_db is not None:
            mother_db.collection(QR_PAIRING_INDEX_COLLECTION).document(qr_pairing_digest(token)).delete()
        response = jsonify({"success": True, "status": "completed", "uic": uic, "programs": programs})
        response.headers["Cache-Control"] = "no-store"
        return response, 200
    except Exception:
        app.logger.exception("QR pairing poll failed")
        return jsonify({"success": False, "error": "Unable to check scanner session."}), 503


@app.route("/api/client-directory", methods=["GET"])
def unified_client_directory():
    # Both existing program authorization checks must pass.
    # This preserves the current ART and PrEP role/facility policies.
    art_context, art_error = get_art_staff_context()
    if art_error:
        return art_error

    prep_context, prep_error = get_prep_staff_context()
    if prep_error:
        return prep_error

    facility_id = art_context["facility_id"]
    if facility_id != prep_context["facility_id"]:
        return jsonify({
            "success": False,
            "error": "Staff facility authorization mismatch."
        }), 403

    try:
        from datetime import date, datetime, timezone

        def _directory_date(value):
            if isinstance(value, datetime):
                return value.date()
            if isinstance(value, date):
                return value
            if not isinstance(value, str):
                return None

            raw = value.strip()
            if not raw:
                return None

            # Accept common values already used in client demographic forms.
            for fmt in (
                "%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y",
                "%m-%d-%Y", "%d-%m-%Y", "%Y/%m/%d"
            ):
                try:
                    return datetime.strptime(raw, fmt).date()
                except ValueError:
                    continue

            try:
                return datetime.fromisoformat(raw.replace("Z", "+00:00")).date()
            except ValueError:
                return None

        def _directory_age(birthday):
            birth_date = _directory_date(birthday)
            if not birth_date:
                return None
            today = datetime.now(timezone.utc).date()
            if birth_date > today:
                return None
            return today.year - birth_date.year - (
                (today.month, today.day) < (birth_date.month, birth_date.day)
            )

        def _directory_name(demographics):
            parts = [
                demographics.get("firstName"),
                demographics.get("middleName"),
                demographics.get("lastName"),
                demographics.get("suffix"),
            ]
            return " ".join(
                str(part).strip()
                for part in parts
                if part is not None and str(part).strip()
            )

        # Read and decrypt only on the server. Never return registry/history
        # payloads or other clinical fields to the directory browser.
        art_db = art_get_tenant_db(facility_id)
        prep_db = prep_get_tenant_db(facility_id)

        merged = {}

        def _add_program_records(db, program, registry_collection, demo_collection):
            registry_docs = list(db.collection(registry_collection).stream())
            demographic_docs = {
                snap.id: clinical_decode(
                    facility_id, snap, program, demo_collection
                )
                for snap in db.collection(demo_collection).stream()
            }

            normalizer = art_normalize_uic if program == "ART" else prep_normalize_uic

            for snap in registry_docs:
                registry = clinical_decode(
                    facility_id, snap, program, registry_collection
                )
                if registry.get("isArchived", False) is True:
                    continue

                demographics = demographic_docs.get(snap.id, {})
                if demographics.get("isArchived", False) is True:
                    continue

                uic = normalizer(registry.get("uic"))
                if not uic:
                    raise DataEncryptionError(
                        f"Encrypted {program} record has a missing or invalid UIC."
                    )

                item = merged.setdefault(uic, {
                    "uic": uic,
                    "name": "",
                    "birthday": None,
                    "age": None,
                    "sex": "",
                    "has_art": False,
                    "has_prep": False,
                    "programs": [],
                })

                # Prefer ART demographics when both program records exist;
                # otherwise use the first available demographic record.
                if not item["name"] or program == "ART":
                    item["name"] = _directory_name(demographics)
                    item["birthday"] = demographics.get("bday")
                    item["age"] = _directory_age(demographics.get("bday"))
                    item["sex"] = str(demographics.get("sex") or "").strip()

                if program == "ART":
                    item["has_art"] = True
                else:
                    item["has_prep"] = True

        _add_program_records(
            art_db, "ART", "clients_registry", "clients_demographics"
        )
        _add_program_records(
            prep_db, "PREP", "prep_registry", "prep_demographics"
        )

        records = []
        for item in merged.values():
            item["programs"] = [
                program for program, present in (
                    ("ART", item["has_art"]),
                    ("PrEP", item["has_prep"]),
                ) if present
            ]
            records.append(item)

        records.sort(key=lambda item: (
            (item.get("name") or "").casefold(),
            item.get("uic") or ""
        ))

        response = jsonify({
            "success": True,
            "facility_id": facility_id,
            "count": len(records),
            "records": records,
        })
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
        return response, 200

    except Exception as directory_error:
        app.logger.exception(
            "UNIFIED CLIENT DIRECTORY LOAD FAILED | facility=%s | error_type=%s",
            facility_id, type(directory_error).__name__
        )
        return jsonify({
            "success": False,
            "error": "Unable to load the client directory. Please try again."
        }), 503



# =========================================================
# RUN
# =========================================================


# =========================================================
# HTTP -> HTTPS ENFORCEMENT (production only)
# =========================================================
def _allowed_public_hosts():
    raw = os.getenv("ALLOWED_HOSTS", "").strip()
    return [h.strip().lower() for h in raw.split(",") if h.strip()]


@app.before_request
def enforce_https_in_production():
    """Redirect plain-HTTP requests (as seen by the reverse proxy) to HTTPS.

    The redirect target host must be listed in ALLOWED_HOSTS so a forged Host
    header can never turn this into an open redirect. If ALLOWED_HOSTS is not
    set the redirect is skipped (configure it at Cloudflare/Render instead).
    """
    if not (os.getenv("RENDER") or os.getenv("APP_ENV", "").lower() == "production"):
        return None
    proto = (request.headers.get("X-Forwarded-Proto", "") or "").split(",")[0].strip().lower()
    if not proto:
        try:
            import json as _json
            proto = str(_json.loads(request.headers.get("CF-Visitor", "{}")).get("scheme", "")).lower()
        except Exception:
            proto = ""
    if proto != "http":
        return None
    host = (request.host or "").split(":")[0].lower()
    if host not in _allowed_public_hosts():
        return None
    return redirect("https://" + host + request.full_path.rstrip("?"), code=301)


# =========================================================
# ADDITIONAL RESPONSE HARDENING (security update)
# =========================================================
@app.after_request
def apply_data_central_response_hardening(response):
    """Apply conservative headers without changing application workflows."""
    # Never allow HTML application pages or API responses to be stored by
    # browsers/shared caches. These pages may expose sensitive operational data.
    if request.path.startswith("/api/") or response.mimetype == "text/html":
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    response.headers.pop("Server", None)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    response.headers["Referrer-Policy"] = "no-referrer" if request.path.startswith("/qr-scan/") else "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(self), microphone=(), geolocation=()"
    if os.getenv("RENDER") or os.getenv("APP_ENV", "").lower() == "production":
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    # Enforced Content Security Policy. This compatibility policy still permits
    # inline scripts because legacy templates contain inline handlers/scripts;
    # migrate those to external JS + nonces/hashes before removing unsafe-inline.
    nonce = getattr(g, "csp_nonce", "")
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; "
        "form-action 'self'; script-src 'self' 'nonce-" + nonce + "'; "
        "script-src-attr 'none'; style-src 'self'; "
        "font-src 'self' data:; img-src 'self' data: blob: https://firebasestorage.googleapis.com https://*.googleusercontent.com; "
        "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com "
        "https://*.cloudfunctions.net https://identitytoolkit.googleapis.com https://securetoken.googleapis.com "
        "https://firestore.googleapis.com https://firebaseinstallations.googleapis.com https://www.googleapis.com "
        "https://script.google.com https://script.googleusercontent.com; "
        "frame-src 'self' https://docs.google.com https://accounts.google.com; "
        "worker-src 'self' blob:; manifest-src 'self'; upgrade-insecure-requests"
    )
    response.headers.pop("Content-Security-Policy-Report-Only", None)
    return response


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5002"))
    app.run(host="127.0.0.1", port=port, debug=os.getenv("FLASK_DEBUG", "false").lower() == "true")
