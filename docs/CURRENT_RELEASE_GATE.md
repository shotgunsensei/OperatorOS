# OperatorOS active release brief

## Current checkpoint: Dec. 28, 2026, 8:15 a.m. Eastern

This dated checkpoint is evidence, not authority to deploy. Reconcile the latest authenticated production readiness, candidate CI, release ledger and John's current instructions before action. Never treat old rows as live.

| State | Evidence |
| --- | --- |
| Last verified live | [#899](https://github.com/shotgunsensei/OperatorOS/pull/899), exact merge `9014fd0143bcfbab0c3e3d1bae05cd0246d75b5a`, tree `ef7a3e98417bf8c8d199fdd6235871b2b5a7deaa`, production build `ea8dd046b34b139f8be2a427`, deployed Dec. 28 07:27 UTC, DB 134/134 on [public](https://operatoros.net/readyz) and [app](https://app.operatoros.net/readyz) hosts. Root, app, CallCommand, FieldNode returned HTML 200; actual signed customer workflows and provider acceptance are still required. |
| Dec. 28 paid publish | [14/14 code-only v134 gate](https://github.com/shotgunsensei/OperatorOS/actions/runs/52209259662); one publish attempted 07:13 UTC, succeeded. **Dec. 28 Eastern slot spent.** |
| Next compatible candidate | [#906](https://github.com/shotgunsensei/OperatorOS/pull/906), exact merge `a071ea9c0fd32365eff0af32e9f783ef3cfffcf3`, tree `a474aa6afa78f0034878e2b27cbcc9fd4b9e0d92`, build `df7bfacb2843af1dbde6e9e7`. [14/14 pass](https://github.com/shotgunsensei/OperatorOS/actions/runs/52285942880), 3,495 API, 211 integration, 563 primary browser, isolated DB134/134; exact `stage/operatoros-release-906-dec29-v134`. Qualified, not deployed; #903 retained fallback. |
| Held v138 | [#905](https://github.com/shotgunsensei/OperatorOS/pull/905), exact merge `f04049eb58582c63e9b670fd2e0c4a2b28afd8f4`, tree `fec2ca9541bd73f6cad8badf86aa7a224bc121c2`, build `8fd0c605429bf6ec10dd1211`. [14/14 pass](https://github.com/shotgunsensei/OperatorOS/actions/runs/52293960518), 3,503 API, 211 integration, 572 primary browser, isolated DB138/138; exact `stage/operatoros-held-905-dec29-v138`. Prior #904 retained fallback. No production schema approval. |
| Rollback | `stage/operatoros-release-899-dec28-v134` matches live; prior known production `stage/operatoros-release-867-dec27-v134` remains preserved (exact merge `e388922856e9c8e772d28b8d331c1bbe58d8a476`). |
| Next decision | Next Eastern calendar day, ordinary 4:30 p.m. slot or first eligible subsequent tick, unless explicitly directed otherwise. Confirm exact qualified stage, complete same-day history and applicable approval; no second attempt and no unapproved schema change. |

Do not run a duplicate gate only for documentation. Keep historical checkpoint evidence in Git history; the release register records newer outcomes.

## Active work

- **Database:** Production stays v134. v138 is held and synthetic upgrade/reapply/rollback verification is not a production-data restore. John approved backup and isolated restore rehearsal only, not applying production schema. Actual recoverable encrypted backup and independently verified isolated restore remain separate gates.
- **CallCommand / OutCall:** Existing CallCommand number search, saving, SMS verification and inbound greeting have worked. The previous real call failed during AI continuation; live #899 repairs parent/child carrier status and records bounded provider diagnostics. Replacement OpenAI key was saved and workspace metadata GET succeeded; this is not actual paid voice acceptance. Next user-owned test: existing number, press 1, natural conversation, hang up; verify real carrier history, AI connection, chosen ticket receipt and any bounded error. Do not initiate another provider call or SMS without distinct approval. New six-digit Security Confirmation is contact routing only, not MFA or account recovery, and is qualified on both exact candidates but remains unshipped until verified deployment. After deployment, the tenant admin creates a synthetic test contact, enables Security Confirmation on the exact published workflow/line, and independently verifies a synthetic leading-zero six-digit match, immediate # guest, and * guest after its brief interdigit pause; keep the prior live #899 press-1 test separate. The actual history and reviewed native ticket identify the matched business contact; a guest must stay unverified. Never enter personal MFA codes, record the six-digit code in ticket text, or send external notifications without explicit review. OutCall and Resend real destination delivery remain separate.
- **Stripe / TorqueShed:** Existing account, prices, webhook and exact credit catalog pin require reconciliation before commercial activation; no new subscription, number purchase or spending assumed. FieldNode dedicated HTTPS hostname is attached and renders; authenticated real device pairing, update and recovery remain separate.
- **Six industry apps:** use the [108-item ledger](INDUSTRY_COMPETITOR_ACCEPTANCE.md). Hold separate provider, legal/financial/retention and physical-device gates; do not copy later-schema features blindly onto v134. Preserve qualified #905 and prior #904 separately and never describe a pilot as a live commercial workflow.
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
