import os
import unittest
import base64

from data_crypto import (
    DataEncryptionError,
    blind_index,
    build_encrypted_backup_document,
    decrypt_record,
    document_id,
    encrypt_record,
    encrypt_record_patch,
    encrypt_archive_payload,
    decrypt_archive_payload,
    _derive,
    _aesgcm,
)


class TenantCryptoTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["DATA_ENCRYPTION_MASTER_KEY"] = base64.urlsafe_b64encode(os.urandom(32)).decode("ascii")

    def test_typed_record_round_trip_and_sensitive_fields_are_ciphertext(self):
        original = {
            "firstName": "Sample",
            "lastName": "Client",
            "generated_serial_code": "ABC-0001",
            "vlLogs": [{"date": "2026-01-01", "result": 42}],
            "pillsRemaining": 30,
            "isArchived": False,
            "lastUpdatedAt": "2026-12-05T00:00:00+00:00",
        }
        encrypted = encrypt_record("facility-a", "ART", "clients_demographics", "UIC-001", original)

        self.assertTrue(encrypted["firstName"].startswith("enc:v1:"))
        self.assertTrue(encrypted["generated_serial_code"].startswith("enc:v1:"))
        self.assertTrue(encrypted["uic"].startswith("enc:v1:"))
        self.assertFalse(encrypted["isArchived"])
        self.assertEqual(encrypted["lastUpdatedAt"], original["lastUpdatedAt"])
        self.assertNotIn("UIC-001", str(encrypted))
        self.assertNotIn("Sample", str(encrypted))

        decrypted = decrypt_record("facility-a", encrypted, "ART", "clients_demographics")
        self.assertEqual(decrypted["firstName"], "Sample")
        self.assertEqual(decrypted["lastName"], "Client")
        self.assertEqual(decrypted["generated_serial_code"], "ABC-0001")
        self.assertEqual(decrypted["vlLogs"], [{"date": "2026-01-01", "result": 42}])
        self.assertEqual(decrypted["pillsRemaining"], 30)
        self.assertEqual(decrypted["uic"], "UIC-001")

    def test_tenant_isolation_for_encryption_and_blind_indexes(self):
        encrypted = encrypt_record("facility-a", "ART", "clients_demographics", "UIC-001", {"firstName": "Sample"})
        with self.assertRaises(DataEncryptionError):
            decrypt_record("facility-b", encrypted, "ART", "clients_demographics")
        self.assertNotEqual(
            blind_index("facility-a", "uic", "UIC-001"),
            blind_index("facility-b", "uic", "UIC-001"),
        )

    def test_uic_and_client_code_indexes_are_deterministic_and_case_normalized(self):
        self.assertEqual(
            blind_index("facility-a", "uic", "uic-001"),
            blind_index("facility-a", "uic", "UIC-001"),
        )
        self.assertEqual(
            blind_index("facility-a", "client_code", "AbC-001"),
            blind_index("facility-a", "client_code", "abc-001"),
        )

    def test_document_id_is_opaque_and_shared_between_program_collections(self):
        a = document_id("facility-a", "ART", "clients_demographics", "UIC-001")
        b = document_id("facility-a", "ART", "clients_registry", "UIC-001")
        prep = document_id("facility-a", "PREP", "prep_registry", "UIC-001")
        self.assertEqual(a, b)
        self.assertNotEqual(a, prep)
        self.assertNotIn("UIC-001", a)

    def test_plaintext_sensitive_record_is_rejected(self):
        with self.assertRaises(DataEncryptionError):
            decrypt_record("facility-a", {"cryptoVersion": 1, "firstName": "plaintext"}, "ART", "clients_demographics")

    def test_missing_key_fails_closed(self):
        key = os.environ.pop("DATA_ENCRYPTION_MASTER_KEY", None)
        _derive.cache_clear()
        _aesgcm.cache_clear()
        try:
            with self.assertRaises(DataEncryptionError):
                encrypt_record("facility-a", "ART", "clients_demographics", "UIC-001", {"firstName": "Sample"})
        finally:
            if key:
                os.environ["DATA_ENCRYPTION_MASTER_KEY"] = key
            _derive.cache_clear()
            _aesgcm.cache_clear()

    def test_field_context_and_ciphertext_tampering_are_rejected(self):
        encrypted = encrypt_record("facility-a", "ART", "clients_demographics", "UIC-001", {"firstName": "Sample"})
        with self.assertRaises(DataEncryptionError):
            decrypt_record("facility-a", encrypted, "PREP", "prep_demographics")

        altered = dict(encrypted)
        token = altered["firstName"]
        altered["firstName"] = token[:-4] + ("AAAA" if token[-4:] != "AAAA" else "BBBB")
        with self.assertRaises(DataEncryptionError):
            decrypt_record("facility-a", altered, "ART", "clients_demographics")

    def test_encrypted_partial_update_remains_decryptable_after_merge(self):
        original = encrypt_record(
            "facility-a", "ART", "clients_demographics", "UIC-001",
            {"firstName": "Sample", "lastName": "Client", "isArchived": False},
        )
        patch = encrypt_record_patch(
            "facility-a", "ART", "clients_demographics",
            {"isArchived": True, "archivedBy": "Authorized Staff", "archiveReason": "Soft deleted"},
        )
        merged = {**original, **patch}
        decrypted = decrypt_record("facility-a", merged, "ART", "clients_demographics")
        self.assertEqual(decrypted["firstName"], "Sample")
        self.assertTrue(decrypted["isArchived"])
        self.assertEqual(decrypted["archivedBy"], "Authorized Staff")
        self.assertEqual(decrypted["archiveReason"], "Soft deleted")

    def test_archive_payload_is_encrypted_and_round_trips(self):
        payload = {
            "record_type": "ART",
            "uic_reference_key": "UIC-001",
            "historicalDemographics": {"firstName": "Sample"},
            "facility_id": "facility-a",
            "archivedAtTimestamp": "2026-12-05T00:00:00Z",
        }
        encrypted = encrypt_archive_payload("facility-a", payload)
        self.assertNotIn("UIC-001", str(encrypted))
        self.assertNotIn("Sample", str(encrypted))
        self.assertEqual(decrypt_archive_payload("facility-a", encrypted), payload)


    def test_encrypted_backup_envelope_contains_ciphertext_and_opaque_identity_only(self):
        encrypted = encrypt_record(
            "facility-a", "ART", "clients_demographics", "UIC-123",
            {"firstName": "Alice", "contactNumber": "09170000000", "isArchived": False},
        )
        opaque_id = document_id("facility-a", "ART", "clients_demographics", "UIC-123")
        envelope = build_encrypted_backup_document("clients_demographics", opaque_id, encrypted)

        self.assertEqual(envelope["document_id"], opaque_id)
        self.assertNotIn("UIC-123", str(envelope))
        self.assertNotIn("Alice", str(envelope))
        self.assertTrue(envelope["fields"]["firstName"].startswith("enc:v1:"))
        self.assertFalse(envelope["fields"]["isArchived"])

    def test_encrypted_backup_rejects_plaintext_or_invalid_document_id(self):
        with self.assertRaises(DataEncryptionError):
            build_encrypted_backup_document(
                "clients_demographics", "a" * 64,
                {"cryptoVersion": 1, "firstName": "Plaintext"},
            )
        with self.assertRaises(DataEncryptionError):
            build_encrypted_backup_document(
                "clients_demographics", "UIC-123",
                {"cryptoVersion": 1, "firstName": "enc:v1:abc"},
            )



if __name__ == "__main__":
    unittest.main()
