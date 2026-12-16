# TENANT DB – ZAP remediation package

Baseline: user-provided `TENANT DB (2).zip`
Reference scan: ZAP by Checkmarx 2.17.1, 16 Dec 2026.

## Changes included
1. `staff.py` and `superadmin.py`: narrowed `img-src` from unrestricted `https:` to explicit Firebase Storage and Google user-content origins, retaining `'self'`, `data:`, and `blob:`. This removes a broad wildcard-like source allowance while retaining common Firebase-hosted image delivery.

## Findings not represented as fully fixed
These require additional implementation and browser regression testing; they are deliberately not "fixed" by disabling functionality or weakening controls.

- `style-src 'unsafe-inline'`: remains because templates may rely on inline style attributes and style blocks. Removing it without migrating and testing those styles can break the UI. Move inline styles to static CSS or use carefully designed hashes/nonces, then remove the directive.
- Missing SRI / external JavaScript: external dependencies remain in templates (including Tailwind CDN, Lucide, QRCodeJS, and SheetJS). Pinning versions and adding verified SRI hashes or self-hosting each dependency is still required. No fabricated SRI hashes have been added.
- Cross-domain misconfiguration alert on `unpkg.com`: scan evidence points to an external dependency host; this does not prove Flask API CORS is misconfigured. Review actual CORS response headers and remove unnecessary external dependency origins where possible.
- HSTS: the Flask code already sets HSTS in production; the reported HSTS alert was for `content-autofill.googleapis.com`, not proof that the application response lacks HSTS. Verify the live application response separately.
- `X-Content-Type-Options`: both Flask applications already set `nosniff`; the ZAP alert was for `cdn.tailwindcss.com`, not proof that the application response lacks the header.
- Cache control: sensitive responses already contain no-store directives in the source. Re-test authenticated client-data endpoints and browser cache behavior.
- Suspicious comments: review `static/js/csp/legacy_handlers.js` for internal notes or debugging details; comments alone do not establish disclosure of secrets.

## Security testing status
- Python syntax validation: pending execution in the deployment environment.
- Automated tests: pending execution.
- Browser regression tests: not performed.
- Authenticated ZAP scan: not performed.
- IDOR/BOLA, CSRF, privilege escalation, facility isolation, and Firestore rules: not assessed by this remediation package.

## Deployment notes
1. Back up the current deployment and retain a rollback copy.
2. Review the changed CSP image directive against actual image sources used by the application.
3. Deploy to a staging environment first.
4. Test login, MFA, staff dashboards, client directory, QR workflows, uploads, exports, and Firebase-hosted images.
5. Re-run ZAP against HTTPS and compare results.
6. Do not treat this package as a security certification or as proof of OWASP ASVS Level 2 compliance.

## Secret handling
This package intentionally excludes `.env`, `.git`, service-account credentials, private keys, and local runtime artifacts. Restore secrets through Render environment settings; do not commit them to source control.
