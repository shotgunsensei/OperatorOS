# Verify the exact daily release artifact

Use the completed CI run for the frozen candidate. Derive the expected merge
tree, ordered base/head, primary case count and native manifest from the
reviewed source and test inventory, not the ZIP under verification. Take the
migration fingerprint and DB version from the approved baseline.

```sh
python3 scripts/parity/verify-release-artifact.py release.zip \
  --zip-hash "$HOSTED_ARTIFACT_SHA256" --commit "$HOSTED_MERGE_SHA" \
  --tree "$EXPECTED_TREE" --base "$EXPECTED_BASE" --head "$EXPECTED_HEAD" \
  --migration-hash "$APPROVED_MIGRATION_SHA256" --database-version "$APPROVED_DB_VERSION" \
  --native-manifest "$EXPECTED_NATIVE_MANIFEST" --check-browser-reports \
  --expected-primary-tests "$EXPECTED_PRIMARY_COUNT"
```

The manifest lists the ordered group and case IDs from
[`industry-native-proof.mjs`](../scripts/parity/lib/industry-native-proof.mjs).
The primary count was **477 for #758 and #759**; reassess when the selected
suite changes. Require exact `primaryFirstPassCases`, zero primary skips, six
required component cases, 13 visual contracts and all 14 ordered checks for
that baseline. A report with missing, mismatched, skipped or retry-only
evidence doesn't qualify. Use logs to diagnose a discrepancy, not to waive it
or routinely re-prove evidence already packaged.

This read-only check validates the artifact and DB plan; it does not stage an
app, install anything, run a migration, prove manual workflow acceptance or
authorize publishing. Follow [the release brief](CURRENT_RELEASE_GATE.md) for
the independent Replit, rollback and signed-in checks. Never post a temporary
signed artifact download URL.

Verifier unit tests: `python3 scripts/parity/test_release_artifact.py`.
