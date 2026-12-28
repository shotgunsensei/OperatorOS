# OperatorOS active release brief

## Current checkpoint: Dec. 28, 2026, 11:48 a.m. Eastern

This dated checkpoint is evidence, not authority to deploy. Reconcile the latest authenticated production readiness, candidate CI, release ledger and John's current instructions before action. Never treat old rows as live.

| State | Evidence |
| --- | --- |
| Last verified live | [#899](https://github.com/shotgunsensei/OperatorOS/pull/899), exact merge `9014fd0143bcfbab0c3e3d1bae05cd0246d75b5a`, tree `ef7a3e98417bf8c8d199fdd6235871b2b5a7deaa`, production build `ea8dd046b34b139f8be2a427`, deployed Dec. 28 07:27 UTC, DB 134/134 on [public](https://operatoros.net/readyz) and [app](https://app.operatoros.net/readyz) hosts. Root, app, CallCommand, FieldNode returned HTML 200; actual signed customer workflows and provider acceptance are still required. |
| Dec. 28 paid publish | [14/14 code-only v134 gate](https://github.com/shotgunsensei/OperatorOS/actions/runs/52209259662); one publish attempted 07:13 UTC, succeeded. **Dec. 28 Eastern slot spent.** |
| Next compatible candidate | [#907](https://github.com/shotgunsensei/OperatorOS/pull/907), head `7d0ba4576e866ef2e4282b54a48ecaf7aa802050`, generated merge `3d73b256ffac7000be60ee872400eea5d1205334`, head tree `0882d66936df734fadcb4af71676b9b8d3b5889d`; [required gate](https://github.com/shotgunsensei/OperatorOS/actions/runs/52338696648) in progress; semantic passed. Preserve qualified, staged #906 as fallback. Not deployed. |
| Next v138 candidate | [#908](https://github.com/shotgunsensei/OperatorOS/pull/908), head `cef3a844078a3c7b93bd2a5c0c3946f8b117740b`, generated merge `df4bd686f72c0bfa3346ff632cd6fe3d05084ecd`, head tree `a993a0dd8e222d39f667c4ac9d44909bc31727f5`; [required gate](https://github.com/shotgunsensei/OperatorOS/actions/runs/52338703494) in progress; semantic passed. Preserve qualified #905 as fallback. Approved additive upgrade conditional on independently verified production recovery and intended exact release. Not deployed. |
| Rollback | `stage/operatoros-release-899-dec28-v134` matches live; prior known production `stage/operatoros-release-867-dec27-v134` remains preserved (exact merge `e388922856e9c8e772d28b8d331c1bbe58d8a476`). |
| Next decision | Earliest eligible Dec. 29 Eastern, after exact qualified cumulative staging, verified attempt history, and applicable preflight. Dec. 28 already spent. Do not spend another slot or apply a production migration without the approved recovery gates. |

Do not run a duplicate gate only for documentation. Keep historical checkpoint evidence in Git history; the release register records newer outcomes.

## Active work

- **Database:** Production is v134. On Dec. 28 the owner explicitly authorized the next completed additive v138 release with cumulative completed application work, conditional on the established recovery and release gates. Keep the exact original v134 prefix and four appended steps; follow `DATABASE_BACKUP_RESTORE.md` with recoverable encrypted archive, independently verified isolated restore and write continuity. A synthetic migration rehearsal is not a production restore. Do not turn on provider-managed reconciliation or apply the schema before recovery proof.
- **CallCommand / OutCall:** On Dec. 28 an expired failed preconnect call retained the sole assistant lane; exact carrier terminal evidence correlated to a failed terminal callback and two capacity refusals. With explicit owner approval, the one exact stale failed call/session and lease were reconciled; slot released, history retained, billing unchanged. This is not real AI acceptance. One owner handset test is pending; inspect actual provider and call history before declaring success. #907/#908 add bounded provider-terminal-proof recovery and explicit line defaults, guarded reassignment/archive, and actual TechDeck/TradeFlowKit/PulseDesk or external destination choices. Security Confirmation is tenant routing only, not MFA/account recovery; verify six-digit synthetic match, #/* guest, reviewed ticket, history after publication. Do not initiate live calls/SMS or send external notifications without separate authority. OutCall and Resend live delivery remain separate.
- **Revenue / Stripe / TorqueShed:** Current live v2 flagship pages, CTA and pricing explicitly say checkout is closed. #907/#908 add a product-specific inquiry to the already-public business inbox (visitor sends; no payment). Exact v134 desktop and phone buyer fixture passed. V2 paid access is server-enforced by `v2-subscription-access.ts`, but the only V2 checkout producers are deterministic/Stripe test-only routes and disposable sandbox persistence; legacy plan checkout is deliberately closed. Do not treat this as a missing price ID alone. Next revenue slice: verify exact authorized Stripe account/price contract in test mode; implement owner-scoped V2 checkout and signed idempotent settlement/renewal/cancellation using existing subscription scope; prove success, failed/duplicate/reordered payment, tenant binding, seat/entitlement enforcement and no paid access before settlement. Keep live checkout disabled until actual test-mode acceptance and separately approved activation. Never use live charges as testing. TorqueShed credit catalog and webhook gates remain separate. FieldNode HTTPS renders; real device pairing/update/recovery remain separate.
- **Six industry apps:** use the [108-item ledger](INDUSTRY_COMPETITOR_ACCEPTANCE.md). Hold separate provider, legal/financial/retention and physical-device gates; do not copy later-schema features blindly onto v134. Preserve qualified #905/#906 and prior candidates separately and never describe a pilot as a live commercial workflow.
- **Delivery:** finish concrete business workflow defects first, then focused proof, sync, and one combined release gate on a frozen candidate. Preserve existing tests, tenant authority and verified evidence. Stop at concrete blockers, not duplicate microfeatures. No production activation or second paid publish.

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
   first eligible verified daily decision (ordinary 4:30 p.m. unless the owner directs an earlier release). If a prerequisite is unknown, a publish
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

### December 28 protected database preflight supplement

The corrected release candidates #907 (v134) and #908 (v138) retain the
same manifest and only reposition the CallCommand line-open guard after
profile/flow compatibility checks. Their full qualification is separate.
Before any approved v138 production apply, inspect the selected database
using `scripts/sql/release-backfill-preflight.sql` in a read-only transaction
via the approved secure connection. It emits aggregate counts only: missing
or inconsistent personal tenant/membership, unset active tenant, all 12
owner-keyed NULL-tenant scopes, and the two dependent project/task scopes
that would become eligible after parent repair. Nonzero repair counts require
recorded reconciliation of intended ownership; they do not authorize a write.
Run it before backup, after isolated restore, and recheck at cutover as
appropriate to the accepted-write continuity plan. It is not the complete
release verification, whole-platform recovery test, or a substitute for the
protected backup and independent restore. It was syntax and scope checked
against the prior disposable PostgreSQL 16 v138 fixture, not production:
read-only on, two synthetic users, all 19 repair counts zero, transaction
rolled back, isolated cluster stopped. Production remains untouched.

### December 28 live continuity comparison

Full local Git tree comparisons (not the REST changed-file cap) between
exact deployed #899 merge `9014fd0143bcfbab0c3e3d1bae05cd0246d75b5a`,
corrected compatible #907 merge `21fcc2245de77e391da4adc87d4186eba7f5a70e`,
and held #908 merge `c81b0f2bbfbb5200df9be300297c281285caa7a8`:

- #899 -> #907: 80 paths (27 added, 53 modified, none deleted).
  Exact live Church group availability and Permit native completion routes,
  UI links and original tests are present; no .replit, existing OutCall,
  payment or password reset source diff. This is not exhaustive functional
  certification. #907 remains the compatible candidate pending full CI.
- #899 -> #908: 326 paths (134 added, 185 modified, seven deleted).
  All seven deleted paths are Church group availability and Permit native
  completion source/test files. Exact tree searches show both original route
  names and UI entry points absent. #908 has a newer Permit reviewed handoff
  workflow, not a compatible replacement for original exact receipts.
- #907 -> #908: 261 changed paths; additional omitted cross-calendar
  Permit tests and stronger CallCommand Health privacy/desktop assertions.
  CallCommand runtime code itself matches #907; retain stronger assertions.
  Other source differences need review by behavior, not commit count.

Hold future promotion until both live workflows, compatible exact receipts,
associated tests and any other missing live behavior are restored without
removing held enhancements. Two isolated repair topics own Church and Permit;
freeze #907/#908 for their original CI evidence. Integrate a successor only
when focused proof succeeds. Retain the exact prior live rollback and do not
move main until the chosen candidate is qualified and the canonical integration
is reviewed with full live-continuity mapping. This work does not authorize a
production database apply, a second Dec. 28 publish, or an automatic merge.
