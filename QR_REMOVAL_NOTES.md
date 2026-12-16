# QR feature removal

Removed from the project:
- `staff.py`: pages `/qr-directory`, `/qr-scanner`, `/qr-scan/phone`; APIs `/api/qr/identity/backfill`, `/api/qr/identity/<cipher>`, `/api/qr/generate`, `/api/qr/pairing/create`, `/api/qr/pairing/poll`, `/api/qr/scan/submit`; all `qr_*` helpers, CSRF check and constants; the `/api/qr/` cache-header prefix and the `/qr-scan/` referrer special case.
- Templates: `qr_directory.html`, `qr_scanner.html`, `qr_phone_scanner.html`; "Generate Client QR" button and "OHASIS Record QR" preview in `dbv3.html` and `prepdb.html`.
- Front end: all `qr_*` JS/CSS, `static/vendor/qrcodejs/`, the `qr_directory_bundle/` folder, and the QR label/bulk-select/print code in `unified_client_directory.js` (the client directory itself, its search and the ART/PrEP open buttons remain).
- `qrcode` removed from `requirements.txt`.

Left in place on purpose: the `generated_serial_code` field on client records and the OHASIS URL field/link (they are client data, not QR code).

Not touched (outside this ZIP): old data in Firestore and your Firestore security rules. If you no longer need them, review and delete the collections `client_identities`, `client_identity_index`, `qr_scan_pairings`, `qr_scan_pairing_index` and `qr_audit_logs`, and drop any rules that mention them. Older documents (`security notes/*.pdf`, `SECURITY_REVIEW_AND_DEPLOYMENT.md`, `ENCRYPTION_SETUP.md`, earlier ZAP notes) still describe the QR feature and need a manual update.

# Unified Client Directory removal
Removed the Unified Client Directory launcher/panel from `dbv3.html` and `prepdb.html`, deleted `static/js/unified_client_directory.js`, and removed the `/api/client-directory` endpoint from `staff.py`.
