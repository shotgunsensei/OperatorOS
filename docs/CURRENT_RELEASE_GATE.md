# OperatorOS active release brief

## Current checkpoint: 2026-12-24, 01:33 ET

| State | Evidence |
| --- | --- |
| Live testing release | [#772](https://github.com/shotgunsensei/OperatorOS/pull/772), signed merge `27e12d69b280067964a80b4f7b13f3f2bc22c35c`, build `d6f78983e470c58938d4088b`, deployed 2026-12-23 15:42 ET; DB v134. [Public](https://operatoros.net/readyz) and [app](https://app.operatoros.net/readyz) both returned 200 with the exact identity when checked at 01:33 ET. |
| Qualified fallback, not deployed | [#780](https://github.com/shotgunsensei/OperatorOS/pull/780), head `ffa6a58763421c9c573f248f0291f8d105471599`, signed merge `aa1963929351fc4fb68f2ac10c55530b27e24262`, tree `4a735b9ebe164fb78b61b088d0b794366f20e45b`. [Run](https://github.com/shotgunsensei/OperatorOS/actions/runs/51501083069): 14/14 required gates, 528 first-pass browser checks, 38 signed workflows, 3,432 API tests, 210 integration tests. DB v134. Replit exact staging still needs confirmation. |
| Current cumulative draft | [#782](https://github.com/shotgunsensei/OperatorOS/pull/782), head `dac6842d4da25619a2c2175b311e3da7c3e88d9e`, tree `a92cff29f4f22f193d5b887956c30820bf384ee2`, [corrected full run](https://github.com/shotgunsensei/OperatorOS/actions/runs/51527356789) in progress. Includes TradeFlowKit/SnapProof and TorqueShed/OutCall/CallCommand/ScriptOps workflow polish, runtime isolation, and fail-fast browser gate changes; not a qualified release until complete. |
| Rollback | `rollback/operatoros-pr772-live-2026-12-23-v134`, verified identical to live #772. |
| Publish decision | Dec. 23 slot used once, successful. Dec. 24 slot not attempted by the release operator as of 01:33 ET; reconfirm complete provider and durable-ledger history at the release decision. Default 16:30 ET. DB v136 remains held pending separate approval. |

Update this table at a verified release or acceptance change, not every tick.
Historical checkpoints are evidence, not active instructions. Keep exact run
and artifact provenance, and distinguish qualified draft, staged, live and
commercially accepted. Do not launch a duplicate gate just for documentation.

## Active work

- **CallCommand:** the owner reported that number search and verification did
  not work in production. The suspended-account configuration was corrected
  in the development workspace; the actual active Twilio account and
  read-only 910-area inventory returned HTTP 200 (five available numbers).
  The approved Verify service also returned HTTP 200. Existing configured
  CallCommand and OutCall numbers are not owned by the active account.
  Reconcile separate owned numbers and production deployment settings before
  authorized end-to-end signed-in tests. No purchased number, verification
  send, live call or production provider behavior is proven by these checks.
- **Six industry apps:** use the [108-item ledger](INDUSTRY_COMPETITOR_ACCEPTANCE.md)
  as scope. Prioritize end-to-end staff workflows, not new menu options. CH-16,
  CH-17, PW-08 and HOA-19 need explicit role-bound custody/retention, giving,
  file custody and bookkeeper-close acceptance respectively; pilots and
  held DB v136 work are not production acceptance. Reuse isolated proofs and
  do not undo newer integrated changes while recovering old local work.
- **Delivery:** work on outcome-sized branches with focused tests. The
  previous #781 run exposed an actual gateway ECONNRESET and fixture rate
  limits; #782 corrects gateway connection isolation and ordinary fixture
  addressing without weakening the production limiter. Run every required
  lane for a green candidate, but stop at known failure rather than burning
  time on retry-only passes or later visual/native tests. Do not weaken
  mandatory checks or branch protections; distinguish scope from readiness.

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
