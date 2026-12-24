# OperatorOS active release brief

## Current checkpoint: Dec. 24, 2026, 1:30 p.m. Eastern

| State | Evidence |
| --- | --- |
| Last verified live | #772 signed merge `27e12d69b280067964a80b4f7b13f3f2bc22c35c`, tree `37e452c3ab4c2676e998563ef3f7480add0c0d9a`, build `d6f78983e470c58938d4088b`, deployment Dec. 23 20:42 UTC, database v134/134 on [public](https://operatoros.net/readyz) and [app](https://app.operatoros.net/readyz) hosts. This is the last observed source, not a permanent live assertion. |
| Today's qualified test candidate | [#789](https://github.com/shotgunsensei/OperatorOS/pull/789), signed merge `f2ba1442a4f0cc98aed19822e0e26fcc3adf0787`, tree `e587e5472e4f3cba0b66ab15a41239e869733a03`, [14/14 run](https://github.com/shotgunsensei/OperatorOS/actions/runs/51605276931), exact code-only v134. Stage branch fetched and verified in personal Replit at 12:02 p.m. ET; clean tree, exact lockfile, managed database migrations explicitly disabled. Not published yet. |
| Held next release | [#792](https://github.com/shotgunsensei/OperatorOS/pull/792) exact head `762795bfe90d61651d93881819ea688a49b46447`, v137; semantic/focused checks passed, [integrated qualification](https://github.com/shotgunsensei/OperatorOS/actions/runs/51639063046) still in progress at 1:30 p.m. ET. New portal pilot branches are synced, not production-active. |
| Rollback | `rollback/operatoros-pr772-live-2026-12-23-v134` matches the last verified live tree. Verify before any approved rollout; a rollback that needs another Replit attempt is not authorized automatically. |
| Publish decision | Dec. 24 default 4:30 p.m. ET. Recheck exact staged revision, complete same-day provider attempt history and rollback before using the one permitted attempt. Dec. 23 used its slot. No production DB migration approval for v135–137. |

This table is a timestamped checkpoint. Update it after a real change. Keep the
[historical release record](https://github.com/shotgunsensei/OperatorOS/blob/6fae393affb047c2b6baec3ee58e12947c205141/docs/CURRENT_RELEASE_GATE.md)
for evidence; do not treat older observations as the current baseline.

## Remaining decisions, not new feature scope

1. **Daily test delivery:** publish the one exact eligible code-only bundle, then verify both hosts and the intended signed workflows. Do not delay a green compatible bundle for unrelated held improvements.
2. **Database:** v135–137 is additive in disposable PostgreSQL, not an approved production migration. Before any schema promotion, obtain an exact approved plan, confirm a restorable production recovery point and isolated restore rehearsal, and obtain the separate migration authorization. The code-only Replit opt-out must remain in place for v134.
3. **CallCommand / OutCall:** existing Replit Twilio connector (CallCommand REST path) returned credential rejection; OutCall's separate environment account had a valid Verify service but its sender did not match exact owned E.164 format. Reconnect/verify existing active account and distinct owned senders, then check actual read-only inventory and sender ownership. No number purchase, call, SMS or billing from a readiness check. Resend domain verified in workspace; inbox delivery remains unproven.
4. **Stripe / TorqueShed:** recover access to existing billing account, verify live price/catalog and webhook identities, then approve an exact release pin and commercial activation only when independent payment proof exists. Do not bypass stale pin or substitute deterministic/synthetic provider results for live confirmation. Stripe Connect/Terminal, OutCall spending policy, and private ClamAV production operations remain separate gates.
5. **Six industry workflows:** keep the full [108-item ledger](INDUSTRY_COMPETITOR_ACCEPTANCE.md). Use existing native business flows and real scoped signed synthetic evidence, not mock responses, file downloads alone, or cosmetic feature counts. Physical device, real customer/vendor, legal/financial policy and provider acceptance remain explicitly out of scope until evidenced. Do not advertise preview/pilot routes as fully operational.

**Engineering cadence:** freeze one cumulative candidate. Work independently on separate modules, sync each exact tested topic branch, and integrate verified product/test changes. On failure investigate the exact failing step/trace; correct the cause and run the affected focused proof once. Preserve all previous valid evidence and assertions. Do not repeat a full gate on a superseded branch, trigger a broad gate for every micro-change, disable authentication/rate limits or count a green rerun as first-pass. Run one integrated gate on the combined candidate after focused checks; account-specific production readiness remains separate.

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
