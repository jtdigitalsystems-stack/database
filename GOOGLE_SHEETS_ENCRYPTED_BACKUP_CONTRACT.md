# Google Sheets encrypted-backup contract

## Payload produced by Flask

ART and PrEP backup endpoints now send the same versioned format:

- `backup_format`: `tenant-db-encrypted-record-v1`
- `backup_id`: random identifier for grouping chunks
- `record_type`: `ART` or `PREP`
- `crypto_version`: currently `1`
- `encrypted_record`: JSON string containing the two encrypted Firestore document envelopes
- `facility_id` and `synchronized_at`: added by the Flask sender as operational metadata

Each document envelope contains its collection name, opaque HMAC-derived Firestore document ID, and encrypted Firestore fields. Clinical fields must have the `enc:v1:` prefix. The only plaintext values inside the envelope are the existing minimal operational/cryptographic metadata (`cryptoVersion`, `uic_bidx`, `client_code_bidx`, `isArchived`, and `lastUpdatedAt`). The raw UIC, client name, contact information, and clinical values are not sent as plaintext.

Flask rejects a backup if either document is missing, the crypto version is unsupported, or a non-metadata field is not ciphertext. It does not decrypt the record to build the backup.

## Required Apps Script receiver behavior

The Apps Script receiver must:

1. Parse the JSON request body and require the exact `backup_format` above.
2. Verify the HMAC-SHA256 request signature before writing anything. Flask supplies `ts`, `nonce`, and `sig` as URL query parameters. The signed message is exactly `ts + "\n" + nonce + "\n" + raw_request_body`; the signature is the lowercase hex HMAC-SHA256 using the facility's `BACKUP_SHARED_SECRET` Script Property.
3. Reject timestamps outside a short freshness window (recommended: 5 minutes) and reject replayed nonces using `CacheService`.
4. Require `encrypted_record` to be a string. Do not parse it to extract client fields, decrypt it, or flatten it into clinical columns.
5. Split `encrypted_record` into chunks no larger than 45,000 characters. Append one row per chunk with the same `backup_id`, plus `facility_id`, `record_type`, `crypto_version`, `synchronized_at`, `part_index`, `part_count`, and the encrypted chunk. The 45,000-character limit stays below Google Sheets' 50,000-character cell limit.
6. Avoid logging request bodies, ciphertext, query signatures, or any client data. Return JSON `{ "success": true }` only after all chunks are written.

A recovery process must group rows by `backup_id`, sort by `part_index`, concatenate the encrypted chunks, parse the JSON envelope, and restore the encrypted Firestore documents using the matching application master key and facility context. Google Sheets does not have the key and must never decrypt the backup.

## Deployment caveats

- The Apps Script source was not present in the uploaded project, so this contract is not yet implemented in the spreadsheet receiver. The previous flat-column receiver is not compatible with this payload format.
- Do not deploy the new Flask backup format against the old receiver and assume the backup succeeded. Update and test the Apps Script first, using test records.
- This changes future backup writes only. It does not encrypt or remove historical plaintext rows already stored in Google Sheets. Review those rows separately under the applicable retention and access-control policy.
