# Verify an exact daily release artifact
Run this from an OperatorOS Git checkout containing the hosted candidate merge
commit. Use Python 3.11 or later. This reads a ZIP and Git objects; it neither
extracts files nor starts a service, applies a migration, or publishes anything.

Take the ZIP digest and merge commit from the **exact completed hosted workflow**.
Obtain the independently expected merge tree and ordered base and head SHAs
from the candidate reviewed for testing. Use the migration-plan SHA-256 and
database version from the last approved live baseline, not the candidate ZIP.

```sh
python3 scripts/parity/verify-release-artifact.py release.zip \
  --zip-hash "$HOSTED_ARTIFACT_SHA256" --commit "$HOSTED_MERGE_SHA" \
  --tree "$EXPECTED_TREE" --base "$EXPECTED_BASE" --head "$EXPECTED_HEAD" \
  --migration-hash "$APPROVED_MIGRATION_SHA256" --database-version "$APPROVED_DB_VERSION"
```

A result verifies the artifact identity, required 14 ordered checks and unchanged
migration plan. It does not prove the artifact is live or approve a publish.
Check hosted module/workflow and visual evidence, provider and daily attempt
state, and rollback separately. If any evidence disagrees or is missing, don't
publish. Never post the temporary signed artifact download URL.

Run the verifier's regression tests locally with
`python3 scripts/parity/test_release_artifact.py`. These tests do not need a
hosted download or account.
