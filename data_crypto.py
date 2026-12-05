"""
Tenant-scoped application-layer encryption for clinical records.

The root key is supplied only through DATA_ENCRYPTION_MASTER_KEY (32 random
bytes encoded as URL-safe base64). Per-facility encryption, document-ID,
and blind-index keys are derived independently with HKDF-SHA256.

AES-256-GCM provides authenticated encryption. Each value uses a fresh
96-bit nonce and associated data bound to its tenant and field context.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
from functools import lru_cache
from typing import Any, Dict, Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF


CRYPTO_VERSION = 1
_ENC_PREFIX = "enc:v1:"
_META_FIELDS = {
    "cryptoVersion",
    "uic_bidx",
    "client_code_bidx",
    "isArchived",
    "lastUpdatedAt",
}


class DataEncryptionError(RuntimeError):
    """Raised when encryption is unavailable or encrypted data is invalid."""


def _facility(value: str) -> str:
    facility = str(value or "").strip()
    if not facility or facility.lower() == "master" or len(facility) > 128:
        raise DataEncryptionError("Invalid tenant facility for encryption.")
    return facility


def _root_key() -> bytes:
    encoded = os.getenv("DATA_ENCRYPTION_MASTER_KEY", "").strip()
    if not encoded:
        raise DataEncryptionError("Application data encryption is not configured.")
    try:
        raw = base64.urlsafe_b64decode(encoded.encode("ascii"))
    except Exception as exc:
        raise DataEncryptionError("Application data encryption key is invalid.") from exc
    if len(raw) != 32:
        raise DataEncryptionError("Application data encryption key must contain 32 random bytes.")
    return raw


@lru_cache(maxsize=1024)
def _derive(facility_id: str, purpose: str) -> bytes:
    facility = _facility(facility_id)
    return HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=hashlib.sha256(("tenant-db:" + facility).encode("utf-8")).digest(),
        info=("tenant-db/" + purpose + "/v1").encode("utf-8"),
    ).derive(_root_key())


@lru_cache(maxsize=512)
def _aesgcm(facility_id: str) -> AESGCM:
    return AESGCM(_derive(facility_id, "aes-256-gcm"))


def _aad(facility_id: str, context: str) -> bytes:
    facility = _facility(facility_id)
    label = str(context or "generic:v1")
    if len(label) > 512:
        raise DataEncryptionError("Invalid encryption context.")
    return ("tenant-db:v1:" + facility + ":" + label).encode("utf-8")


def _normalise_index_value(field: str, value: Any) -> str:
    text = str(value or "").strip()
    if field == "uic":
        return text.upper()
    if field == "client_code":
        return text.casefold()
    return text.casefold()


def blind_index(facility_id: str, field: str, value: Any) -> str:
    normalized = _normalise_index_value(field, value)
    if not normalized:
        return ""
    key = _derive(facility_id, "blind-index:" + field)
    return hmac.new(key, normalized.encode("utf-8"), hashlib.sha256).hexdigest()


def document_id(facility_id: str, program: str, collection: str, uic: str) -> str:
    program = str(program or "").strip().upper()
    collection = str(collection or "").strip()
    normalized = _normalise_index_value("uic", uic)
    if program not in {"ART", "PREP"} or not collection or not normalized:
        raise DataEncryptionError("Invalid encrypted record identity.")
    key = _derive(facility_id, "document-id:" + program)
    return hmac.new(key, normalized.encode("utf-8"), hashlib.sha256).hexdigest()


def encrypt_value(facility_id: str, value: Any, context: str = "generic:v1") -> str:
    try:
        raw = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
        nonce = os.urandom(12)
        ciphertext = _aesgcm(facility_id).encrypt(nonce, raw, _aad(facility_id, context))
        token = base64.urlsafe_b64encode(nonce + ciphertext).decode("ascii")
        return _ENC_PREFIX + token
    except DataEncryptionError:
        raise
    except Exception as exc:
        raise DataEncryptionError("Unable to encrypt application data.") from exc


def decrypt_value(facility_id: str, value: Any, context: str = "generic:v1") -> Any:
    if not isinstance(value, str) or not value.startswith(_ENC_PREFIX):
        raise DataEncryptionError("Unencrypted or unsupported sensitive data encountered.")
    try:
        packed = base64.urlsafe_b64decode(value[len(_ENC_PREFIX):].encode("ascii"))
        if len(packed) < 12 + 16:
            raise DataEncryptionError("Encrypted value is truncated.")
        nonce, ciphertext = packed[:12], packed[12:]
        raw = _aesgcm(facility_id).decrypt(nonce, ciphertext, _aad(facility_id, context))
        return json.loads(raw.decode("utf-8"))
    except (InvalidTag, ValueError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise DataEncryptionError("Encrypted data failed authentication or validation.") from exc


def encrypt_record(
    facility_id: str,
    program: str,
    collection: str,
    uic: str,
    record: Dict[str, Any],
) -> Dict[str, Any]:
    if not isinstance(record, dict):
        raise DataEncryptionError("Record must be an object.")
    normalized_uic = _normalise_index_value("uic", uic)
    if not normalized_uic:
        raise DataEncryptionError("A valid UIC is required.")
    source = dict(record)
    source["uic"] = normalized_uic
    code = source.get("generated_serial_code", "")
    encrypted: Dict[str, Any] = {}
    for key, value in source.items():
        if key in _META_FIELDS:
            encrypted[key] = value
        else:
            encrypted[key] = encrypt_value(
                facility_id, value, f"record:{program}:{collection}:{key}"
            )
    encrypted["cryptoVersion"] = CRYPTO_VERSION
    encrypted["uic_bidx"] = blind_index(facility_id, "uic", normalized_uic)
    encrypted["client_code_bidx"] = blind_index(facility_id, "client_code", code)
    return encrypted


def encrypt_record_patch(
    facility_id: str,
    program: str,
    collection: str,
    patch: Dict[str, Any],
) -> Dict[str, Any]:
    """Encrypt a partial record update using the same field-bound AAD.

    Only the archive flag and last-updated timestamp remain plaintext for
    operational filtering. Other patch fields must remain decryptable by
    ``decrypt_record`` after Firestore merge writes.
    """
    if not isinstance(patch, dict):
        raise DataEncryptionError("Record patch must be an object.")
    encrypted: Dict[str, Any] = {}
    for key, value in patch.items():
        if key == "isArchived":
            encrypted[key] = bool(value)
        elif key == "lastUpdatedAt":
            encrypted[key] = value
        else:
            encrypted[key] = encrypt_value(
                facility_id, value, f"record:{program}:{collection}:{key}"
            )
    return encrypted


def decrypt_record(
    facility_id: str,
    record: Optional[Dict[str, Any]],
    program: str,
    collection: str,
) -> Dict[str, Any]:
    if not isinstance(record, dict):
        return {}
    if record.get("cryptoVersion") != CRYPTO_VERSION:
        raise DataEncryptionError("Record is not encrypted with the active application encryption version.")
    result: Dict[str, Any] = {}
    for key, value in record.items():
        if key in _META_FIELDS:
            result[key] = value
        else:
            result[key] = decrypt_value(
                facility_id, value, f"record:{program}:{collection}:{key}"
            )
    result.pop("cryptoVersion", None)
    result.pop("uic_bidx", None)
    result.pop("client_code_bidx", None)
    return result


def build_encrypted_backup_document(
    collection: str, document_id_value: str, record: Dict[str, Any]
) -> Dict[str, Any]:
    """Build a ciphertext-only backup envelope from an encrypted Firestore document.

    Only the deliberately unencrypted operational metadata in ``_META_FIELDS``
    may remain readable. Every other field must be an ``enc:v1:`` ciphertext.
    """
    collection_name = str(collection or "").strip()
    opaque_id = str(document_id_value or "").strip()
    if not collection_name or not re.fullmatch(r"[a-f0-9]{64}", opaque_id):
        raise DataEncryptionError("Invalid encrypted backup document identity.")
    if not isinstance(record, dict) or record.get("cryptoVersion") != CRYPTO_VERSION:
        raise DataEncryptionError("Backup requires an application-encrypted record.")

    for field_name, value in record.items():
        if field_name in _META_FIELDS:
            continue
        if not isinstance(value, str) or not value.startswith(_ENC_PREFIX):
            raise DataEncryptionError("Backup blocked because a record field is not encrypted.")

    return {
        "collection": collection_name,
        "document_id": opaque_id,
        "fields": dict(record),
    }


def encrypt_archive_payload(facility_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """Encrypt every archive field except operational metadata needed for retention."""
    encrypted = {}
    for key, value in payload.items():
        if key in {"record_type", "archive_id", "facility_id", "archivedAtTimestamp", "deletedByUid"}:
            encrypted[key] = value
        else:
            encrypted[key] = encrypt_value(facility_id, value, f"archive:{key}")
    encrypted["cryptoVersion"] = CRYPTO_VERSION
    return encrypted


def decrypt_archive_payload(facility_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    if not isinstance(payload, dict) or payload.get("cryptoVersion") != CRYPTO_VERSION:
        raise DataEncryptionError("Archive is not encrypted with the active application encryption version.")
    result = {}
    for key, value in payload.items():
        if key == "cryptoVersion":
            continue
        if key in {"record_type", "archive_id", "facility_id", "archivedAtTimestamp", "deletedByUid"}:
            result[key] = value
        else:
            result[key] = decrypt_value(facility_id, value, f"archive:{key}")
    return result
