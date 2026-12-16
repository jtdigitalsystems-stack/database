# CSP Migration – Data Central

## What changed
- Replaced quoted inline HTML event attributes (`onclick`, `oninput`, `onchange`, `onsubmit`, `onblur`) with `data-csp-*` action identifiers.
- Added `static/js/csp/legacy_handlers.js`, which delegates events and dispatches only a fixed set of reviewed handlers. It does not use `eval()` or `new Function()`.
- Added per-request cryptographically random CSP nonces to inline script blocks through Flask `g.csp_nonce`.
- Added `script-src-attr 'none'` and removed `'unsafe-inline'` from `script-src`.
- Kept the existing external script origins and current inline style compatibility policy to avoid an unrelated CSS migration.

## CSP enforcement
Both `staff.py` and `superadmin.py` now emit an enforced `Content-Security-Policy` with:
- `script-src 'self' 'nonce-<per-response nonce>'` plus the existing required external origins.
- `script-src-attr 'none'`.
- `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, and `form-action 'self'`.

## Validation performed
- Python AST/syntax parsing passed for `staff.py` and `superadmin.py`.
- Static scan found no remaining inline HTML event attributes for click/input/change/submit/blur.
- Static scan confirmed no `unsafe-inline` in `script-src` and confirmed `script-src-attr 'none'`.
- Existing encryption unit tests: 11 passed.

## Not yet verified
This is a source-level CSP migration, not browser functional validation or a penetration test. Test in staging:
1. Staff and SuperAdmin login/MFA.
2. ART and PrEP forms, conditional fields, CRUD, and modal actions.
3. QR scanning and QR label generation.
4. CSV/export/import workflows.
5. Firebase authentication, Firestore operations, and Google Sheets integration.
6. Browser console CSP violations and blocked network requests.

`style-src 'unsafe-inline'` remains for legacy inline CSS and style attributes. This does not weaken `script-src`, but a separate CSS migration is required for a fully strict style policy.
