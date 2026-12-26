# OperatorOS active release brief

## Current checkpoint: Dec. 24, 2026, 7:30 p.m. Eastern

| State | Evidence |
| --- | --- |
| Last verified live | [#789](https://github.com/shotgunsensei/OperatorOS/pull/789) signed merge `f2ba1442a4f0cc98aed19822e0e26fcc3adf0787`, tree `e587e5472e4f3cba0b66ab15a41239e869733a03`, build `c62a6d928cd4af49026791fb`, deployment Dec. 24 23:10 UTC, database v134/134 on [public](https://operatoros.net/readyz) and [app](https://app.operatoros.net/readyz) hosts. Ten public entry points passed; signed-in production and provider acceptance not yet established. |
| Dec. 24 testing increment | [14/14 run](https://github.com/shotgunsensei/OperatorOS/actions/runs/51605276931), exact code-only v134; Replit managed database migrations disabled. Single publish invocation 23:00 UTC succeeded. Daily slot spent; no retry, preview or second publish today. |
| Held next release | [#793](https://github.com/shotgunsensei/OperatorOS/pull/793), signed merge `d815dfdaca6d98e8ee36baad459111975ad12a75`, tree `443c9c44a16c59aa68be52dc3ec354e2bc0b32f2`, [14/14 integrated qualification](https://github.com/shotgunsensei/OperatorOS/actions/runs/51651258448), disposable v137 only. No production DB migration authorization. |
| New focused work | Pet manual request-to-native-booking `aee4485c491ad32875c5b95c4d5fb80ad3f198e0`, [signed proof](https://github.com/shotgunsensei/OperatorOS/actions/runs/51689705742); Permit homeowner-to-native change-order draft `4a6a97ec06f81028ae88702d735c5fa68fb9f835`, [signed proof](https://github.com/shotgunsensei/OperatorOS/actions/runs/51693056401); HOA resident disposition/correction `d44cee4e5568168d106ca04825f33eb640559542`, [signed proof](https://github.com/shotgunsensei/OperatorOS/actions/runs/51693146348). Only verified product/test files integrated; pending combined release gate. No new schema, provider or production changes. |
| Rollback | `stage/operatoros-release-789-dec24-v134` matches the latest verified live tree. Earlier `rollback/operatoros-pr772-live-2026-12-23-v134` remains preserved. Verify before approved rollout; another paid publish is not automatically authorized. |
| Next publish decision | Dec. 25 default 4:30 p.m. ET or first eligible later tick. Recheck exact staged revision, current approved DB plan, rollback and complete same-day attempts. No production DB migration approval for v135–137. |

This table is a timestamped checkpoint. Update it after a real change. Keep the
[historical release record](https://github.com/shotgunsensei/OperatorOS/blob/6fae393affb047c2b6baec3ee58e12947c205141/docs/CURRENT_RELEASE_GATE.md)
for evidence; do not treat older observations as the current baseline.

## Remaining decisions, not new feature scope

1. **Daily test delivery:** Dec. 24 is complete. Prepare the next exact eligible bundle and verify both hosts and intended signed workflows. Do not delay a green compatible bundle for unrelated held improvements or publish an already-live tree.
2. **Database:** v135–137 is additive in disposable PostgreSQL, not an approved production migration. Before any schema promotion, obtain an exact approved plan, confirm a restorable production recovery point and isolated restore rehearsal, and obtain the separate migration authorization. The code-only Replit opt-out must remain in place for v134.
3. **CallCommand / OutCall:** existing Replit Twilio connector (CallCommand REST path) returned credential rejection; OutCall's separate environment account had a valid Verify service but its sender did not match exact owned E.164 format. Reconnect/verify existing active account and distinct owned senders, then check actual read-only inventory and sender ownership. No number purchase, call, SMS or billing from a readiness check. Resend domain verified in workspace; inbox delivery remains unproven.
4. **Stripe / TorqueShed:** recover access to existing billing account, verify live price/catalog and webhook identities, then approve an exact release pin and commercial activation only when independent payment proof exists. Do not bypass stale pin or substitute deterministic/synthetic provider results for live confirmation. Stripe Connect/Terminal, OutCall spending policy, and private ClamAV production operations remain separate gates.
5. **FieldNode:** hub information page works; dedicated hostname returned 404. Confirm the canonical public hosting attachment and exact TLS authority/upstream origins, then prove signed local-factor and device-grant access. Do not change the registered SSO origin or substitute an unverified proxy.
6. **Six industry workflows:** keep the full [108-item ledger](INDUSTRY_COMPETITOR_ACCEPTANCE.md). Use existing native business flows and real scoped signed synthetic evidence, not mock responses, file downloads alone, or cosmetic feature counts. Physical device, real customer/vendor, legal/financial policy and provider acceptance remain explicitly out of scope until evidenced. Do not advertise preview/pilot routes as fully operational.

**Engineering cadence:** freeze one cumulative candidate. Work independently on separate modules, sync each exact tested topic branch, and integrate verified product/test changes. On failure investigate the exact failing step/trace; correct the cause and run the affected focused proof once. Preserve all previous valid evidence and assertions. Do not repeat a full gate on a superseded branch, trigger a broad gate for every micro-change, disable authentication/rate limits or count a green rerun as first-pass. Run one integrated gate on the combined candidate after focused checks; account-specific production readiness remains separate. The hosted full gate now deliberately stops with a nonzero ``Not qualified`` notice for independent, non-main-targeting draft topic PRs before dependency installation. That is an operational deferral, not a product test failure or a green skip. The exact focused proof and semantic check still belong on the topic branch. Draft integration/stage candidates, all main-targeting or ready-for-review PRs, main pushes, and explicit workflow dispatches run the full, unchanged 14-step contract.

## Publish one frozen daily test candidate

1. Freeze and review the exact included scope; required full and semantic CI
   must pass on the intended candidate. See
   [artifact verification](VERIFY_DAILY_RELEASE_ARTIFACT.md).
2. Verify exact Replit staged Git tree/build and unchanged approved DB plan,
   rollback availability, complete same-day provider attempt history (including
   manual, failed, pending and unknown attempts), signed-in phone and desktop
   acceptance for the same candidate, plus the testing scope. No green rerun in
   place of a failing first pass.
3. Use at most one Replit publish attempt per America/New_York day, at the
   existing 4:30 p.m. Eastern decision. If a prerequisite is unknown, a publish
   already happened, or an attempt is pending, skip. No preview/retry workaround.
   A skipped day does not carry credit. No live vendor activation or unapproved
   schema changes.
4. Check both canonical hosts after any authorized publish for exact source,
   build, timestamp and DB; smoke the intended signed workflows and record the
   outcome separately from the GitHub result. Test release is not commercial
   acceptance.

### Required API fixtures and fail-fast runs

A failed required API gate (including missing, skipped, cancelled, or todo
tests) stops the release run before apply/reapply, production build, or browser
checks. The report records the failed step and checks not run; it cannot
qualify a release. A passing candidate still runs all 14 checks in order.
For an isolated pilot, provision and run its disposable fixtures explicitly
before asking for full release verification. Do not fold a fixture-dependent
test into the mandatory API glob unless its fixture can run in hosted CI.
Use the individual targeted commands when diagnosing multiple failures.


### Same-day attempt evidence

The Replit connector's latest publish status cannot prove the full attempt
history or staged Git tree. Obtain the authoritative deployment attempt
history from the existing OperatorOS app, including manual, failed, cancelled,
unknown and pending attempts, and reconcile it separately with the durable
release ledger. Treat missing data as unknown, not “no attempts.” Do not make
a deployment merely to obtain evidence.

The read-only consistency check takes two independently verified JSON
records, each with `complete`, `coversFrom`, `coversThrough`, and `attempts`
(each attempt has exact `startedAt` and `status`). The verified coverage must
span Eastern midnight through the actual 4:30 p.m. Eastern decision time.
Keep the raw records private and do not set `complete` from a latest-status
response or an unverified empty list.

```sh
python3 scripts/parity/replit_attempt_window.py --decision-at "$DECISION_AT" provider-history.json release-ledger.json
```

Even a clear attempt window does not authorize a publish. Confirm the exact
staged store, runtime and Git identity, signed phone/desktop acceptance, DB plan
and rollback independently as described above.
