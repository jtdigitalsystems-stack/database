# TENANT DB – ZAP remediation notes

Baseline: `ZAP by Checkmarx Scanning Report(2).pdf`, generated 2026-12-16 15:46:41.

## Changes applied in this source package

1. **Sensitive information in URL – `/api/resolve-user`**
   - Changed the route from GET/query-string input to same-origin JSON POST.
   - Added JSON content-type and request-origin checks.
   - Kept the existing rate limit and pending-login server-side state.
   - Removed `facility_id` from the pre-authentication response. The facility context is now obtained from the server-bound pending-login Firebase configuration endpoint.
   - Updated the current CSP login module and legacy login template to send the email in the POST body.

2. **Browser localStorage information disclosure**
   - Replaced application UI-metadata use of `localStorage` with tab-scoped `sessionStorage`.
   - Removed persistence of `facility_id` and `facility_name` from the ART dashboard initialization.
   - Browser-stored role values remain display/UI hints only. Backend authorization must never trust them.
   - Note: Firebase SDK/browser internals may use browser storage independently; re-run ZAP and inspect the exact reported key/value if the alert remains.

3. **Potential XSS via `filter-retention` / URL handling**
   - Retained the allow-listed retention-filter comparison against existing select options.
   - Removed the UIC deep-link parameter handling so client identifiers are not accepted in the URL for modal navigation.
   - This is source review, not proof that all XSS paths are absent. Perform browser-based XSS tests in staging.

4. **Cache-control review**
   - Applied `Cache-Control: no-store, no-cache, must-revalidate, max-age=0`, `Pragma: no-cache`, and `Expires: 0` to all HTML responses and API responses in both Flask applications.

5. **CSP image-source narrowing**
   - Replaced the broad `img-src ... https:` allowance with the explicit Firebase Storage and Google user-content origins in both Flask applications.

## Findings not claimed fixed

- `style-src 'unsafe-inline'`: retained because the current UI still relies on inline styles/style attributes. Removing it without migrating CSS and browser regression testing may break the application. A separate CSS migration is required.
- `Sub Resource Integrity Attribute Missing`: external scripts are still present. Add verified SRI hashes or self-host pinned dependencies; hashes must be computed from the exact deployed asset bytes, never guessed.
- `Cross-Domain Misconfiguration` on `unpkg.com/lucide@latest`: the dependency is still externally hosted. Pin and self-host a reviewed version, or otherwise validate the exact CDN behavior. Do not treat a public library CDN's CORS response as proof of data exposure.
- `Content Security Policy Header Not Set` on `identitytoolkit.googleapis.com`, `Strict-Transport-Security` on Google hosts, `X-Content-Type-Options` on Tailwind CDN, and `Server` disclosure on Google Client Services: these are third-party response findings and cannot be fixed by changing this Flask application's response headers.
- `Timestamp Disclosure` on Firebase Identity Toolkit: third-party response; assess whether the timestamp is actually sensitive before treating it as an application vulnerability.
- HTTP-origin findings: enforce HTTP-to-HTTPS redirects at Cloudflare/Render and verify the HTTP URL returns only a redirect. This package does not assume a proxy configuration or hard-code an unsafe Host-based redirect.

## Validation performed

- Python syntax compilation passed for `staff.py`, `superadmin.py`, and `data_crypto.py`.
- Existing encryption tests passed: 11 tests.
- JavaScript syntax checks passed for the modified login, auth guard, navbar, and ART initialization modules.
- Static search found no remaining `localStorage` references in `templates/` or `static/js/` and no GET query-string call to `/api/resolve-user`.

## Required staging verification

1. Test staff login, Firebase tenant selection, MFA delivery/verification, logout, and expired-session behavior.
2. Verify `/api/resolve-user` accepts same-origin JSON POST only; GET should return 405. Confirm email is absent from URL, browser history, and request-line logs.
3. Verify the pending-login flow still selects the correct tenant and that no facility identifier is returned by `/api/resolve-user`.
4. Inspect browser `sessionStorage` and `localStorage`; confirm no tokens, clinical data, client identifiers, or secrets are present.
5. Test ART/PrEP dashboards, filters, CRUD, QR workflows, imports, exports, reports, and superadmin functions.
6. Confirm HTML/API responses use no-store and the HTTPS app responses include HSTS, CSP, and `X-Content-Type-Options: nosniff`.
7. Confirm HTTP requests redirect to HTTPS at the edge. Do not enable HSTS `preload` or `includeSubDomains` unless every covered subdomain is HTTPS-ready.
8. Re-run ZAP against the HTTPS host. Then run an authenticated scan in staging using synthetic accounts and records only.

This package is a targeted remediation, not a penetration-test certificate, ASVS verification, or claim of legal compliance. Review the remaining findings and complete the staging tests before production deployment.
