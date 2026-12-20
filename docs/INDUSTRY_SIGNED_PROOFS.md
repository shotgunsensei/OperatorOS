# Repeating signed OperatorOS workflow proofs
These checks are synthetic. Use a fresh loopback disposable PostgreSQL database and local TLS proxy with test-only credentials. Perform the ordered release apply and then read-only verify before launching the browser suite. Do not replace the normal production authentication limits; reusing a busy test database can yield legitimate rate-limit denials before the workflows start.

After building the API and web artifacts from the exact checked-out revision, run `node scripts/parity/run-browser-tests.mjs --suite industry-proofs` with the repository's disposable parity environment. This dedicated group covers Food Truck held pickup capacity without a payment, Permit historical unit pricing, Pet explicit package renewal and the browser-only Pet migration preview. The existing `e2e` group remains unchanged.

For a disposable pilot proof only, set `OPERATOROS_HOA_ADVISORY_POLLS_ENABLED=1` in that test process to include the existing exact-host manager and resident/vendor fences case. A separate test-only OPERATOROS_HOA_GOVERNANCE_BUDGET_ENABLED=1 includes the draft budget and no-self-approval check. Neither local flag says anything about production enablement. Keep actual customer records, domains obtained outside the mapped exact localhost proxy, commercial credentials, communications and payments out of this suite.

Run `--suite industry-launchpad` against a fresh disposable database to verify that one signed Launchpad opens all six entitled industry workspaces at phone and desktop widths and a separately named Church producer can advance only their current cue. The desktop case uses actual Tab and Enter navigation from the work-area skip link into a first-task draft, and the phone case opens the same draft from the visible action. Synthetic entry is read-only: it does not submit or establish that the resulting workflow persists. This checks the authenticated application workspace, not the public marketing catalog.

## Scope and evidence review for a daily bundle

Run `node scripts/parity/verify-industry-acceptance.mjs` from the checked-out
candidate. The report lists the approved workflow IDs by declaration
(Verified draft, Partial, Not evidenced, Provider/pilot gate), not just their
counts. These are ledger statements, not verdicts from a build or test.

To compare with another exact reviewed revision, capture that revision's
`docs/INDUSTRY_COMPETITOR_ACCEPTANCE.md` through Git into a temporary file and
pass its path to `--compare-file`. Record both exact commit IDs separately.
A structural error in either ledger makes the comparison fail. Review
classification changes separately from revised evidence within an unchanged
classification. Use the exact signed/browser and database artifacts to assess
any claimed promotion. Nothing in this command authorizes publication,
provider work, real funds, or production data changes.
