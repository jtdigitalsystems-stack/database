TENANT DB — APPLICATION-LAYER ENCRYPTION UPDATE

Core files
- staff.py: facility-scoped staff application, server-side authorization, ART/PrEP persistence, and signed Google Sheets backup endpoints.
- superadmin.py: superadmin application.
- data_crypto.py: AES-256-GCM field encryption, HKDF-SHA256 key derivation, HMAC-SHA256 blind indexes, and opaque document IDs.
- templates/dbv3.html: ART interface.
- templates/prepdb.html: PrEP interface, including HIV T0 and creatinine-clearance history cards.
- tests/test_data_crypto.py: cryptographic and encrypted-backup envelope unit tests.

Functional updates in this build
- ART edit/view bindings now use the canonical IPT/CPT/TB date field names, preventing saved dates from being reloaded as blank and then overwritten on a later edit.
- ART profile view displays IPT start/completion, CPT start/completion, and TB treatment start/completion dates.
- PrEP profile view displays side-by-side HIV T0 test history and creatinine-clearance history cards.
- ART and PrEP Google Sheets backup payloads contain encrypted Firestore document envelopes only; they no longer decrypt clinical values for Sheets.

Security and deployment
1. Read ENCRYPTION_SETUP.md before running or deploying this project.
2. Keep .env, Firebase service-account JSON files, tenant credentials, and the application master key out of source control and shared ZIP files.
3. Set the same DATA_ENCRYPTION_MASTER_KEY on the staff and superadmin services when they need to access the same encrypted tenant records.
4. Do not generate a new key for each run or deployment. Losing the key prevents decryption of the protected records.
5. No migration of existing plaintext Firestore records is included. Existing plaintext records are rejected by encrypted readers; confirm the target data state before deployment.
6. Keep the existing authentication, authorization, CSRF, and facility-isolation controls enabled.

Google Sheets
- ART and PrEP backup endpoints now send ciphertext-only record envelopes; they do not send decrypted clinical values or raw UICs to the sheet.
- The Apps Script receiver must be updated to the contract in GOOGLE_SHEETS_ENCRYPTED_BACKUP_CONTRACT.md before enabling the new backup format. The Apps Script source was not included in this package.
- Existing plaintext rows in Google Sheets are not changed by this update.

Local validation
Run from the project directory:

    python -m py_compile staff.py superadmin.py data_crypto.py
    python -m unittest discover -s tests -v

These checks do not prove live Firebase configuration, Firestore rules, Apps Script deployment, or end-to-end backup behavior. Test with a dedicated facility and test records before production use.
