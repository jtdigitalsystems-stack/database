DATA CENTRAL — SECURITY UPDATE PACKAGE

Start with SECURITY_REVIEW_AND_DEPLOYMENT.md before deployment.

IMPORTANT:
- This ZIP intentionally excludes .env, Firebase service-account JSON files,
  .git history, dump/ backups, and Python caches.
- Restore credentials only through your hosting provider's secret manager.
- Rotate all exposed credentials. Rotation of DATA_ENCRYPTION_MASTER_KEY
  requires a planned decrypt/re-encrypt migration to avoid data loss.
- This package is syntax-checked and the 11 included data_crypto unit tests pass.
- It is not a penetration-test certification or proof of compliance.
