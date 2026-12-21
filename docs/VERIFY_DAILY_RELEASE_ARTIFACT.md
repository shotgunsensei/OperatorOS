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

For the daily release decision, also pass `--native-manifest "$EXPECTED_NATIVE_MANIFEST"`.
Prepare that JSON independently from the reviewed candidate source, not from the
ZIP. Its `groups` and `ids` arrays must match the ordered group and case IDs in
`scripts/parity/lib/industry-native-proof.mjs`. The verifier checks every case,
not only the green summary. A plain identity check without this option returns
`"nativeProofCases": null`; it is not enough for the daily decision.

Also pass `--check-browser-reports` for the daily decision. It requires the
primary browser skip audit with zero skips, six exact component fixture
filenames and titles with a single successful first attempt each, and a clean
report for all 13 visual contracts. Require `primarySkippedCases: 0` in the
result; a missing skip, receipt or visual count is not proof. Keep
checking the primary hosted browser run log for the exact run and first-pass
count: its full report is separate from the six component fixtures. The fixtures do not establish signed
backend or manual workflow acceptance.

A result verifies the artifact identity, required 14 ordered checks and unchanged
migration plan. It does not prove the artifact is live or approve a publish.
Check hosted module/workflow and visual evidence, provider and daily attempt
state, and rollback separately. If any evidence disagrees or is missing, don't
publish. Never post the temporary signed artifact download URL.

Run the verifier's regression tests locally with
`python3 scripts/parity/test_release_artifact.py`. These tests do not need a
hosted download or account.
