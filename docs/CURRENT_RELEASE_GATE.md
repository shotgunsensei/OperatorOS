# OperatorOS active release brief

## Current checkpoint: Dec. 24, 2026, 9:20 p.m. Eastern

| State | Evidence |
| --- | --- |
| Last verified live | [#789](https://github.com/shotgunsensei/OperatorOS/pull/789), signed merge `f2ba1442a4f0cc98aed19822e0e26fcc3adf0787`, tree `e587e5472e4f3cba0b66ab15a41239e869733a03`, build `c62a6d928cd4af49026791fb`, deployed Dec. 24 23:10 UTC, database 134/134 on [public](https://operatoros.net/readyz) and [app](https://app.operatoros.net/readyz) hosts. Ten public entry points passed; live signed workflows/provider acceptance not proven. |
| Dec. 24 paid publish | [14/14 code-only v134 gate](https://github.com/shotgunsensei/OperatorOS/actions/runs/51605276931); one publish attempted 23:00 UTC, succeeded. Dec. 24 daily slot spent. |
| Held cumulative next release | [#794](https://github.com/shotgunsensei/OperatorOS/pull/794), exact merge `ecc3cc1b9fd75e7d26352dde56061f7948682772`, tree `781631aa1b1ceea4a01c174c62f4822f91929f05`, [14/14 pass](https://github.com/shotgunsensei/OperatorOS/actions/runs/51696486553), durable `stage/operatoros-held-794-dec24-v137`. Disposable DB v137, no production schema approval. |
| Compatible fallback candidate | Actual FT-11 kitchen recovery from [focused v134 proof](https://github.com/shotgunsensei/OperatorOS/actions/runs/51708133043), exact topic `995eab4d9691f36bf33a05871978b54b65e0c0c3`. Product and test files only on exact live baseline; no schema or production flag/config changes. Combined qualification pending. FT-14 private customer pickup status remains held with the cumulative release. |
| Rollback | `stage/operatoros-release-789-dec24-v134` matches live. Prior `rollback/operatoros-pr772-live-2026-12-23-v134` remains preserved. |
| Next decision | Dec. 25 default 4:30 p.m. Eastern or the first eligible later tick; confirm exact staged identity and complete attempt history. No repeat publish, no unapproved production migration. |

Keep historical checkpoints as evidence rather than active instructions. Do not run a duplicate gate only for documentation.

## Active work

- **Database:** v135–137 remains separately held, with no approved production apply or restore rehearsal. Code-only v134 keeps the managed-migration opt-out unchanged.
- **CallCommand / OutCall:** read-only active workspace CallCommand connector returned credential rejection; existing OutCall Verify ownership was confirmed but sender format/ownership and distinct numbers are not proven. Reconnect existing active credentials and verify distinct owned senders before approved carrier tests. Resend domain is verified in workspace; real inbox delivery is not established.
- **Stripe / TorqueShed:** existing account, prices, webhook and exact credit catalog pin require reconciliation before commercial activation; no new subscription/number purchase or spending assumed. FieldNode hub information works, dedicated host returns 404 pending verified public attachment and TLS authority/upstream.
- **Six industry apps:** use the [108-item ledger](INDUSTRY_COMPETITOR_ACCEPTANCE.md). Hold separate provider, legal/financial/retention and physical-device gates; do not copy later-schema features blindly onto v134. Preserve signed #794 separately and never describe a pilot as a live commercial workflow.
- **Delivery:** exact independent module proof, sync, and one combined release gate on a frozen candidate. Preserve existing tests, tenant authority and verified evidence. Stop at concrete blockers, not duplicate microfeatures. No production activation or second paid publish.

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
Use the individual targeted commands when diagnosing multiple failures. The full
browser gate requires first-attempt passes, no retries, and a clean inventory
of all selected cases. If primary or receipt-component checks fail, do not run
later visual/native lanes; the failed run cannot qualify. A passing candidate
still exercises every required lane.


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
