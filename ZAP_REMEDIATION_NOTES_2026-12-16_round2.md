# TENANT DB – ZAP remediation (round 2)

Baseline: `ZAP_by_Checkmarx_Scanning_Report.pdf`, ZAP 2.17.1, 16 Dec 2026 16:07 (15 alerts: 0 High, 4 Medium, 5 Low, 6 Informational).

## Result per alert

| # | ZAP alert | Origin in scan | Status |
|---|---|---|---|
| 1 | CSP: style-src unsafe-inline (Medium) | app | **Fixed in source.** Tailwind is compiled to `static/css/tailwind.css` (the CDN script injected inline `<style>`), the last 3 inline `style=` uses were removed, and both Flask apps now send `style-src 'self'`. |
| 2 | Sub Resource Integrity Attribute Missing (Medium) | app pages | **Fixed.** No cross-origin `<script>`/`<link>` remains; Tailwind, Lucide, QRCode.js, SheetJS and the Firebase SDK are self-hosted at pinned versions. |
| 3 | Cross-Domain Misconfiguration (Medium) – `unpkg.com/lucide@latest` | third party | **Removed** by self-hosting Lucide 0.462.0. |
| 4 | CSP Header Not Set (Medium) – `identitytoolkit.googleapis.com` | Google | **Cannot be fixed by us.** Google's API response. |
| 5 | Cross-Domain JavaScript Source File Inclusion (Low) | app page | **Fixed** (same as #2). |
| 6 | Strict-Transport-Security Not Set (Low) – `www.gstatic.com` | Google CDN | **Removed** by self-hosting the Firebase SDK. App already sends HSTS in production. |
| 7 | X-Content-Type-Options Missing (Low) – `cdn.tailwindcss.com` | CDN | **Removed** by compiling Tailwind locally. |
| 8 | Server version leak (Low) – `clientservices.googleapis.com` | Chrome/Google | Not ours. For our own responses, `gunicorn.conf.py` now masks the gunicorn version. |
| 9 | Timestamp Disclosure – Unix (Low) – Identity Toolkit | Google | Not ours; Firebase API response. |
| 10 | Information in sessionStorage (Info) | app | **Reduced, not eliminated.** The staff display name is no longer stored; the navbar reads name/clearance/facility from `/api/staff/me`. Only role hints (`user_clearance`, `user_position`) stay in `sessionStorage`; they are UI hints only and never used for authorization. |
| 11 | Suspicious Comments (Info) | `legacy_handlers.js` | **Fixed** for first-party code (comment reworded). Minified vendor libraries may still trigger this informational rule. |
| 12 | Modern Web Application (Info) | app | Informational only. |
| 13 | Re-examine Cache-control (Info) – `content-autofill.googleapis.com` | Chrome | Not ours. App HTML/API responses already send `no-store`. |
| 14 | Retrieved from Cache (Info) – Tailwind CDN | CDN | **Removed** (no CDN). |
| 15 | User Controllable HTML Element Attribute (Info) – `dbv3.html?filterretention=` | app | **Changed.** The dashboard deep link now uses the URL fragment (`/dbv3.html#filter-retention=LTFU`), which is never sent to the server. The value is still checked against the existing `<select>` options before use. The ZAP hit was a heuristic match (the value matched an existing `<option>`), not a confirmed XSS. |

Also seen in the report: the HTTP origin (`http://clidatabase.jtsystems.xyz`) was scanned. Both Flask apps now 301-redirect HTTP to HTTPS in production (based on `X-Forwarded-Proto` / `CF-Visitor`), only to hosts listed in `ALLOWED_HOSTS`, so a forged `Host` header cannot cause an open redirect. Set `ALLOWED_HOSTS=clidatabase.jtsystems.xyz` (added to `.env.example`). Also enable "Always Use HTTPS" in Cloudflare.

## Other changes
- CSP `script-src` is now `'self'` + per-request nonce only; third-party script, style and font origins were removed. `connect-src`, `frame-src` (Google Slides, Google sign-in) and `img-src` are unchanged.
- Added `Cross-Origin-Resource-Policy: same-origin`.
- Removed unused/dead files: `templates/dbv3_orig.html`, `templates/orig_login.html`, `templates/sadashboard_OLD_BACKUP.html` and a stale root `sadashboard.html` (none were served by the routes).
- Added `frontend-build/` (pinned Tailwind/esbuild/Firebase) so assets can be rebuilt; see its README.

## Credentials and secrets (not included in this ZIP)
Excluded: `.env`, `secrets/` (3 service-account files), `serviceAccountKey.json`, `.git/` and `dump/`. Create new service-account keys and a fresh `.env` and set them in Render. `DATA_ENCRYPTION_MASTER_KEY` can't simply be swapped: existing data needs a planned decrypt/re-encrypt migration first. Also revoke the old service-account keys in Google Cloud, and check whether any of them ever sat in the git history. The Firebase web API key seen in the scan URLs is public by design, but restrict it by HTTP referrer and API in Google Cloud.

## Verification done here
- Python compile of `staff.py`, `superadmin.py`, `data_crypto.py`; existing 11 tests pass.
- `node --check` on all first-party JS; all Jinja templates compile.
- Flask test-client smoke test of both apps: pages return no `unsafe-inline`, no external script/link URLs, no `Server` header; HTTP redirects to HTTPS; a forged host is not redirected; the new static assets are served.

## Not verified – please test in staging
1. Visual regression on every page. Tailwind is now compiled from the classes found in templates/JS/Python; any class built by string concatenation at runtime would be missing (add it to a template comment or `safelist` in `frontend-build/tailwind.config.js`).
2. Browser console: look for CSP violations (especially style-related) on login, MFA, dashboards, QR pages, import/export, reports and superadmin.
3. Staff and superadmin login, MFA, logout; dashboard filter deep link; navbar name/clearance/facility.
4. Re-run ZAP on the HTTPS host, then an authenticated scan with synthetic data.
This is a targeted fix of the scan findings, not a penetration test or compliance certification.
