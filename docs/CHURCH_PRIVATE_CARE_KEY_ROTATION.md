# Private care: dedicated read-key rotation contract

Private care remains unavailable without its separate, enabled tenant policy and dedicated encryption configuration. This code does not activate or migrate a production tenant, modify retention, enable the purge worker, automatically rewrite ciphertext, or rotate/revoke secrets.

The existing current-write secret pair is unchanged:

- `CHURCH_CARE_ENCRYPTION_KEY` — dedicated 32-byte key (64 hex characters or canonical base64/base64url).
- `CHURCH_CARE_ENCRYPTION_KEY_VERSION` — unique 1–60 character version made only of letters, digits, underscore, dot or hyphen.
- `CHURCH_CARE_PREVIOUS_READ_KEYS` — optional secret containing a JSON array of explicit [version, encoded-key] tuples, oldest/newest ordering irrelevant. Schematic example (not usable secrets): `[["prior-v1","<prior-dedicated-key>"]]`. Omit or use `[]` if there are no historical read keys. At most 16 historical keys. Duplicate versions, duplicate key bytes, malformed or missing current pair, malformed explicit history, and unknown stored versions fail closed. Never log or publish these values.

New intake writes always use the current version. A read or exact idempotent intake receipt may only use its stored version if present in the explicitly configured read set. AES-GCM authentication and HMAC binding continue to include the exact tenant, case, subject and key version. Rotation preserves encrypted bodies and digests; no opportunistic re-encryption or fallback to any shared/application key.

Before any actual key rotation, the authorized operator must verify retention/backup coverage, key-custody access, read/receipt availability using synthetic data under the exact release, compatible rollback builds with the same read set, and a rehearsed deployment configuration switch. Keep the old key explicitly available while ciphertext or authorized backup material under that version must remain readable; removing a version denies reads and old exact request retries but does not delete the stored ciphertext or act as data-purge proof. Do not rotate keys as part of an unrelated deployment. Old binaries without keyring support cannot reliably reopen both versions, so they are not a verified rollback path for an activated rotated tenant. Any restoration and retention/disposition of historical key material requires separately approved policy and controlled secret access.
