# Application-layer encryption setup

This build adds application-layer encryption for ART and PrEP client records before they are written to Firestore.

## Cryptography used

- **AES-256-GCM** encrypts each clinical/personal field independently with a fresh 96-bit nonce.
- **HKDF-SHA256** derives separate facility-scoped keys for encryption, document IDs, and blind indexes from one 32-byte master secret.
- **HMAC-SHA256 blind indexes** support exact Client Code duplicate checks and provide keyed UIC correlation without storing the raw UIC in Firestore document IDs.
- Authenticated additional data binds each encrypted value to its facility, program, collection, and field. Moving ciphertext to another facility, collection, or field causes decryption to fail.

Fernet is not used in this build. AES-256-GCM is the selected authenticated-encryption construction.

## Required Render configuration

Set `DATA_ENCRYPTION_MASTER_KEY` on **both** the staff Flask service and the superadmin Flask service. Use the exact same value in both services when they must access the same facility records.

Generate a key once in a trusted local Python environment:

```bash
python -c "import os,base64; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
```

Add the generated value as a Render secret environment variable. Do not put the real key in source control, the frontend, Firestore, Google Sheets, or a ZIP file. Keep a secure offline backup. Losing the key means the application cannot decrypt protected records.

Do not generate a different key on each deployment. Do not rotate it without a planned key-version/re-encryption rollout, verified backups, and a tested recovery procedure.

## What is encrypted

ART and PrEP client record fields are encrypted before Firestore writes, including names, UIC, Client Code, contact details, clinical history, and nested log values. Each field is JSON-serialized before encryption so strings, numbers, booleans, lists, and nested objects retain their types after decryption.

Only the minimal operational fields `isArchived` and `lastUpdatedAt`, plus the crypto version and keyed blind-index metadata, remain plaintext in client documents. Firestore document IDs are opaque HMAC-derived values, not raw UICs. Audit records store a keyed UIC blind index rather than the raw UIC.

The staff Flask service decrypts records only after the existing staff authentication, role, and facility context checks. Existing dashboards, filters, reports, exports, and QR identity flows receive decrypted values from Flask. ART/PrEP detail lookups and archive requests now send UIC in POST bodies rather than URL paths.

## Important: no migration was performed

This implementation deliberately does **not** convert existing Firestore records. It also has no plaintext compatibility fallback. The encrypted readers reject plaintext or unsupported record formats rather than silently treating them as valid encrypted records.

**Do not deploy this build to a facility whose ART or PrEP collections contain existing plaintext records unless you have separately planned how those records will be handled.** Existing plaintext records will remain unchanged, but encrypted registry reads, lookups, edits, and exports will fail on those records. New records and records written through the new encrypted paths use the encrypted format. Confirm the target data state before deployment.

## Google Sheets backups

The updated Flask backup endpoints for ART and PrEP do **not decrypt records for Google Sheets**. They fetch the encrypted Firestore documents and send an `encrypted_record` JSON string containing the two encrypted document envelopes, opaque HMAC-derived document IDs, and the limited operational/cryptographic metadata already stored with those documents. The raw UIC, names, contact details, and clinical values are not included as plaintext in the backup payload. The backup is blocked if either document is missing, has an unsupported crypto version, or contains a non-encrypted clinical field.

The facility Google Apps Script webhook must store `payload.encrypted_record` without flattening or decrypting it. Because Google Sheets limits a cell to 50,000 characters, the Apps Script should split the JSON string into chunks of at most 45,000 characters and append one row per chunk, using `backup_id`, `part_index`, and `part_count` to reassemble a backup. Store only the minimum operational columns needed (facility ID, backup ID, record type, crypto version, synchronization timestamp, chunk index/count, and encrypted chunk). It must **not** write individual client fields to separate columns. The format identifier is `tenant-db-encrypted-record-v1`. The Apps Script source was not included in this project package, so its sheet-writing behavior must be updated and tested separately before enabling this new payload format; the previous flat-column Apps Script may reject it or store it incorrectly.

The encrypted backup is not independently decryptable in Google Sheets. Recovery requires the matching application master key and the correct facility/program/collection context. Protect the spreadsheet, webhook URL, and shared signing secret anyway; ciphertext and operational metadata should still be access-controlled. Keep a separate verified backup of the master key.

## Deployment checklist

1. Back up the current source code and verify the target Firestore data state. Do not run a migration as part of this release.
2. Add `cryptography>=42,<47` from `requirements.txt` to the deployment environment.
3. Set the same `DATA_ENCRYPTION_MASTER_KEY` secret on the staff and superadmin Render services.
4. Deploy `data_crypto.py`, `staff.py`, `superadmin.py`, the updated templates, and `requirements.txt` together.
5. Test with a dedicated test facility/client first: create, lookup, edit, exact Client Code duplicate detection, archive, export, ART/PrEP imports, and QR identity lookup.
6. Inspect Firestore to confirm client values are ciphertext and document IDs do not contain UICs. Confirm authorized screens still show readable values.
7. Verify the Google Sheets backup access model separately; the spreadsheet is not encrypted by this change.

## Validation performed in this package

Run:

```bash
python -m py_compile staff.py superadmin.py data_crypto.py
python -m unittest discover -s tests -v
```

The included tests cover encryption/decryption round trips, typed values, tenant separation, field-context binding, tamper detection, opaque document IDs, blind-index normalization, missing-key fail-closed behavior, archive encryption, and encrypted partial updates.

These checks do **not** establish full legal compliance or prove the deployed environment, Firestore rules, staff permissions, Google Sheets access, or every live end-to-end workflow. Those require separate deployment and security testing.
