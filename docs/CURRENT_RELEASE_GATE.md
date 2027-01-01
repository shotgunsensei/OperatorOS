# OperatorOS active release brief

## Current checkpoint: Dec. 31, 2026, 6:49 p.m. Eastern

- **Live:** [#923](https://github.com/shotgunsensei/OperatorOS/pull/923), main `9ef2e3d8cd122c551fb4a41093ea88e26628b2e7`, tree `c19ad57f579e577dcf08ccd93cdb62281eceb5d7`, runtime build `7060c5cc88d8852d91a00096` promoted Dec. 31 18:20:11 UTC. Canonical public, app and API hosts returned HTTP 200, DB 142/142. [Integrated qualification](https://github.com/shotgunsensei/OperatorOS/actions/runs/52905425490) passed all 14 gates (3,636 API, 213 integration, 1,043 primary and 35 secondary browser checks). This is not paid-customer acceptance.
- **Trial:** Public pricing shows a 30-day included-platform trial after email verification, no card/automatic paid subscription, business annual prices $500/$1,000/$2,000; paid checkout is explicitly closed. Fresh anonymous signup/verified email/native entitlement and trial-only paid-tenant suppression require actual acceptance. Merged cumulative [#924](https://github.com/shotgunsensei/OperatorOS/pull/924) improves first-view signup, neutral resend and pending verification recovery, and confirms the award only after the existing verification transaction actually activates it. Main `a03744a18a2ee3240efe041d366831bb0f333dc0`, exact qualified tree `35032c21ebac8c09944c928b909ee254340ef437`; [qualification](https://github.com/shotgunsensei/OperatorOS/actions/runs/53045198401) passed all 14 gates (3,638 API, 213 integration, 1,046 primary and 35 secondary browser checks), semantic vector check passed. Both previous failures were resolved. Main is source-merged, not deployed; the automatic main check must settle. Separate cumulative successor improves exact record reopening for CallCommand, TradeFlowKit, TechDeck, OutCall, SnapProof and ScriptOps, with focused source/contract proof but no integrated qualification yet. Preserve the frozen #924 release fallback.
- **Stripe:** Separate test sandbox product/price catalog is aligned to all seven SKUs. Real provider test Checkout and signed settlement-to-entitlement remain pending a secure test-only key and isolated rehearsal. No real payment, live webhook activation, tax change, or price changes. Do not assume a successful return grants paid entitlement. Dedicated live signing/endpoint/account and separate activation authority remain gates.
- **Database and rollback:** Schema remains v142; prior verified #922 `fa35ba29d9743f3977d56a72a841883b2ec2acd0` is the prior compatible application release. No new schema migration. Preserve protected recovery evidence and prior exact stage references.
- **Daily publish:** Dec. 31 one ordinary paid deployment has already succeeded. NO second publish or preview/retry workaround today. Continue actual coding/checkpoints, then one integrated qualification of a cumulative successor for the next eligible Eastern day.

## Prior checkpoint: Dec. 30, 2026, 4:00 p.m. Eastern

Use this dated evidence to choose the next concrete customer outcome. Reconcile current production readiness and owner instructions before release. Stale checkpoints remain in Git history.

| State | Evidence |
| --- | --- |
| Verified live | [#922](https://github.com/shotgunsensei/OperatorOS/pull/922), main `fa35ba29d9743f3977d56a72a841883b2ec2acd0`, tree `e050777b489cd1b64c36b8040f4d3239e5629f96`, build `efeebc86fd0072156d693a8f`, deployed Dec. 30 20:40:06 UTC. Both [public](https://operatoros.net/readyz) and [app](https://app.operatoros.net/readyz) readiness returned 200 on the exact source and DB 142/142. |
| Integrated qualification | [#921 full gate](https://github.com/shotgunsensei/OperatorOS/actions/runs/52726982760) 14/14: 3,627 API, 1,043 primary and 35 secondary browser checks; [#922 full gate](https://github.com/shotgunsensei/OperatorOS/actions/runs/52798337131) green on the exact successor tree. These are integrated qualification, not real customer acceptance. |
| Database | Production v142 applied Dec. 30 20:21 UTC after fresh protected backup and isolated rehearsal; exact eight additive v135–142 steps verified. 20 protected table contents and all 79 historical null-tenant records preserved; 527→533 public tables. Do NOT replay historical backfills as part of a subsequent release or restore into live as rehearsal. |
| Rollback reference | Prior live `98469eaabde66f95322665d71a505982bee9df2c`; verify the preserved stage reference and exact tree before using. Older live runtime remained healthy after additive v142; no rollback authorized. |
| Publish cadence | Both Dec. 30 Eastern attempts are spent: ordinary #920 and separately approved #922. No further OperatorOS publication today. One ordinary attempt per Eastern calendar day, only for a new qualified frozen bundle. |

## Next customer outcomes — avoid reopening completed gates

1. **CallCommand P0:** The real AI conversation and demo follow-up delivery are observed; #922 repairs manual native handoff and configurable per-line automatic email. John should use his existing completed call, review it and select TechDeck, then confirm a durable reopened ticket/receipt; use one owner-controlled future call to confirm the configured line email and final delivery status. Do not create duplicate tickets, replay historical sends, place a paid test call, or assume a configured provider equals a successful action. Merged, not-yet-live #924 adds eligible no-preference manual intake discovery, explicit native destination selection and no-work review without arbitrary routing. Separately synced successor `c5bade04b716f19f7288c9d1943f7e08df77df3c` keeps the exact CallCommand review selected across capped history refresh; if unavailable, retry that record without substituting a different call. Also includes prior TechDeck/PulseDesk exact-record repairs in #924. These are source changes, not live handset acceptance. Security Confirmation (synthetic six-digit identity and guest) and OutCall actual delivery are separate acceptance paths.
2. **First paid-customer path:** verify the existing Stripe account connection, actual catalog/price/webhook identity and test-mode checkout-to-entitlement lifecycle, not a live payment, pricing change, or Connect/Terminal activation. Validate new customer sign-in, tenant creation, membership, subscription entitlement, module launch/reopen and billing reconciliation using appropriately isolated synthetic data. Resolve actual provider/account gates before activation, and keep TorqueShed credits distinct from platform subscriptions. No new vendor purchases or changes without scope-specific approval.
3. **Six industries:** all 68 partials received a parallel code-first implementation pass and the combined source passed the required integrated gate. This does not imply that all 108 rows passed their real business acceptance criteria. Retain the [108-item ledger](INDUSTRY_COMPETITOR_ACCEPTANCE.md), identify actual remaining provider/pilot, physical, legal/financial policy, privacy or customer authority boundaries, and implement unblocked native workflows rather than more tiny tests. No unsupported claims.
4. **Core/original secondaries:** exercise the existing real signed entry, write, persist, reopen and cross-module handoff workflows. Visual system and 34 compact identities shipped with #921/#922. Address verified product defects and mobile failure states rather than reopening full visual redesign or repeated broad qualification. FieldNode real device pairing/update/recovery remains a separate acceptance gate.
5. **Daily delivery:** no duplicate CI on the frozen live revision. Continue independent source work in batches, sync exact milestones, qualify one subsequent integrated candidate and merge normally. Only publish a new qualified candidate in an eligible window. No new broad speculative product scope before customer activation.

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
