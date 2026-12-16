# Data Central — Security hardening package

## What was changed in this package

1. Removed the committed `.env`, Firebase service-account JSON files, `.git` history, Python bytecode/cache, and the `dump/` folder from this distribution. The source archive contained live-looking credentials and a full Git history. Removing them from this ZIP does **not** revoke them or remove them from any remote Git host, backups, old clones, or deployment logs.
2. Added `.env.example` containing variable names and placeholders only. No credential values are included.
3. Added conservative response hardening to `staff.py` and `superadmin.py`: `Cache-Control: no-store` for API responses, anti-sniffing and frame-denial headers, restricted browser permissions, reduced referrer leakage, removal of the `Server` response header, and HSTS in production/Render.
4. Changed the SuperAdmin cookie default so `Secure` is enabled automatically when `RENDER` is set or `APP_ENV=production`. Local development remains HTTP-compatible.
5. Preserved the existing routes, templates, tenant encryption module, Firebase authorization checks, MFA flow, and application workflows rather than making a broad unverified rewrite.

## Important: this is not a penetration-test certification

I compiled the Python source files successfully. This is a static code/package review, not a live deployment test, penetration test, OWASP ASVS Level 2 verification, or proof of compliance with RA 10173 / NPC requirements. Existing controls must still be validated in the deployed environment.

## High-priority findings requiring owner action

### Critical — credentials and source history were included in the supplied archive
The archive included `.env`, Firebase service-account JSON files, and `.git` object/history data. Assume every credential/key in those files and every historical Git version is compromised.
- Rotate/revoke Firebase service-account private keys and issue new least-privilege service accounts.
- Rotate `FLASK_SECRET_KEY`, `DATA_ENCRYPTION_MASTER_KEY`, `MFA_HMAC_SECRET`, `RATE_LIMIT_HMAC_SECRET`, email provider keys, and any other exposed API credentials.
- **Do not casually replace `DATA_ENCRYPTION_MASTER_KEY`:** existing AES-GCM ciphertext may become permanently unreadable. Plan a versioned decrypt/re-encrypt migration with verified offline backups and a tested restore before changing the encryption root key.
- Remove the exposed history from remote Git hosting using an approved history rewrite, then force-push under change control; all collaborators must discard old clones. Revoke first; history rewriting does not invalidate secrets.
- Review cloud audit logs for use of the exposed credentials.

### High — controls that need further implementation/verification
- **DDoS / reconnaissance / DNS spoofing / MITM:** Cloudflare CDN alone is not a complete defense. Configure DNSSEC where supported, strict TLS to origin, origin access restrictions, WAF managed rules, bot controls, and rate limits for login, MFA, exports, imports, QR, and expensive database endpoints. Verify Render origin cannot be bypassed.
- **SQLi / injection:** the inspected application uses Firestore rather than SQL for its primary data paths, but input validation and any future SQL/reporting integrations still need review. Firestore query construction and output handling must be tested.
- **XSS:** templates and client-side JavaScript require a route-by-route sink review. CSP currently uses Report-Only in the existing code; this does not block scripts. Do not switch to enforcing CSP until all inline scripts/styles and third-party resources are inventoried and tested.
- **CSRF:** ART/PrEP mutation routes contain explicit token checks, but every state-changing route in both Flask apps and all admin/import/export/QR routes must be inventoried and tested. GET must never perform a state change. Validate Origin/Referer as defense in depth, not as a replacement for CSRF tokens.
- **IDOR/BOLA / tenant isolation:** staff context helpers re-check the user's UID, facility, active status, and role against the Mother DB. Still test every read/write/export/QR route with two facilities and two roles, including direct object IDs and forged facility parameters. Confirm superadmin facility switching is server-side and cannot be overridden by request headers/body.
- **SSRF:** review any URL-fetching feature. Enforce allowlisted schemes/hosts, block private/link-local/metadata IP ranges after DNS resolution, revalidate redirects, and set strict timeouts. Do not accept arbitrary user-supplied fetch URLs.
- **Brute force / credential stuffing / password spraying:** shared Firestore rate limiting exists for selected decorated routes, but not all endpoints. Confirm limits are applied to all authentication and MFA endpoints, lockout/backoff is safe, and Cloudflare rules complement (not replace) application controls.
- **Session hijacking / privilege escalation:** verify session ID rotation after authentication and privilege changes, idle and absolute expiry, revocation on logout/disable, MFA enforcement for privileged roles, and secure cookie flags on both apps. Add a documented session invalidation mechanism.
- **Malware / endpoint compromise / phishing / insider misuse:** these are primarily operational controls, not Flask code fixes. Require managed endpoints, EDR, MFA/passkeys where feasible, staff training, least privilege, approval for bulk exports, periodic access review, and immutable audit trails.
- **Data exfiltration / backups / key compromise:** verify encrypted backups, restricted backup identities, restore drills, export approvals, audit events, retention/deletion, and key custody/rotation. Keep encryption keys outside source control and separate from data/backup storage.
- **API abuse:** add per-user and per-facility quotas, pagination and hard result caps, payload schema validation, export throttling, and alerting for unusual volume.

## Deployment requirements before production

1. Set `APP_ENV=production`, `FLASK_SESSION_COOKIE_SECURE=true`, and ensure HTTPS is enforced end-to-end. HSTS is enabled by this update only when `RENDER` or `APP_ENV=production` is present.
2. Supply all secrets through the hosting provider's secret/environment manager. Do not upload `.env` or service-account JSON into the repository.
3. Supply Firebase service-account JSON through the documented environment variable or a protected mounted secret path; the removed credential files are intentionally not included.
4. Use separate least-privilege Firebase service accounts per environment and facility. Restrict IAM roles and Firestore access; deny direct client access to clinical collections unless explicitly required and tested.
5. Configure Cloudflare WAF/rate-limiting/DDoS protections and lock down origin access. Test direct-origin access.
6. Set a strong CSP in Report-Only, inspect reports, eliminate unsafe inline behavior, then move to enforcing CSP with a tested nonce/hash strategy.
7. Run dependency vulnerability scanning and update dependencies in a controlled test environment.
8. Perform an authorized security test using OWASP ASVS Level 2 as the verification baseline, including tenant-crossing IDOR/BOLA, CSRF, XSS, session fixation/hijack, brute force, SSRF, export abuse, backup exposure, and privilege escalation.

## Validation performed here

- Python syntax compilation: passed for all `.py` files in the package.
- Secret-bearing files and Git history: excluded from the delivered ZIP.
- Live Flask startup, Firebase connectivity, email MFA, Cloudflare/Render configuration, Firestore rules, browser behavior, and penetration testing: not performed in this environment.

## Data protection note

This application may process HIV-related and other sensitive personal information. Treat it as sensitive personal information under Philippine privacy law. Apply strict need-to-know access, facility-level isolation, purpose limitation, data minimization, secure retention/disposal, documented incident response, and a privacy impact assessment. This package alone is not a legal compliance determination.


## Enforced Content Security Policy (CSP)

Both the staff application and SuperAdmin application now send the enforcing `Content-Security-Policy` response header. The previous `Content-Security-Policy-Report-Only` header is removed. The policy restricts default resources to same-origin, blocks plugins/objects, prevents framing, restricts form submissions, and allowlists the external origins currently referenced by the application (Firebase/Google APIs, Tailwind CDN, Lucide, QRCodeJS, and SheetJS).

**Compatibility/security limitation:** the current templates still contain inline JavaScript and inline event-handler attributes. To avoid breaking login, database screens, imports, QR flows, and dashboards, this first enforcing policy retains `script-src 'unsafe-inline'`. This is an enforced CSP, but it is not a strict nonce/hash-based CSP and does not fully neutralize inline-script XSS. The next hardening step is to remove inline handlers/scripts, move remaining code to same-origin static files, then remove `unsafe-inline` and adopt per-response nonces or hashes. Do not describe this interim policy as strict CSP or as proof of OWASP ASVS compliance.

After deployment, verify response headers on both application origins and exercise login, Firebase auth/data access, ART/PrEP pages, imports, QR scanning, reports, and SuperAdmin. If a legitimate resource is blocked, add only its exact required origin/directive after reviewing it; do not add `*` or broadly enable `https:` for scripts.
