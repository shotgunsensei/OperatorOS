# OperatorOS active release brief

## Current checkpoint: Dec. 28, 2026, 4:32 a.m. Eastern

This dated checkpoint is evidence, not authority to deploy. Reconcile the latest authenticated production readiness, candidate CI, release ledger and John's current instructions before action. Never treat old rows as live.

| State | Evidence |
| --- | --- |
| Last verified live | [#899](https://github.com/shotgunsensei/OperatorOS/pull/899), exact merge `9014fd0143bcfbab0c3e3d1bae05cd0246d75b5a`, tree `ef7a3e98417bf8c8d199fdd6235871b2b5a7deaa`, production build `ea8dd046b34b139f8be2a427`, deployed Dec. 28 07:27 UTC, DB 134/134 on [public](https://operatoros.net/readyz) and [app](https://app.operatoros.net/readyz) hosts. Root, app, CallCommand, FieldNode returned HTML 200; actual signed customer workflows and provider acceptance are still required. |
| Dec. 28 paid publish | [14/14 code-only v134 gate](https://github.com/shotgunsensei/OperatorOS/actions/runs/52209259662); one publish attempted 07:13 UTC, succeeded. **Dec. 28 Eastern slot spent.** |
| Next compatible candidate | [#901](https://github.com/shotgunsensei/OperatorOS/pull/901), exact merge `433c0354a727acd2df9908e33e8c0bd90ca2933f`, tree `e7728ca4fa1a792da3ea2957915de4937a856f7a`, build `67aa0843b4c130a416aecfa6`. [14/14 pass](https://github.com/shotgunsensei/OperatorOS/actions/runs/52255076322), 3,493 API, 562 primary browser, isolated DB134/134; exact `stage/operatoros-release-901-dec29-v134`. Qualified, not deployed. |
| Held v138 | [#902](https://github.com/shotgunsensei/OperatorOS/pull/902), exact merge `ef60bdbe78af0d0628bf94745a4657e296cdc675`, tree `730aabcc5cff0a8bf8181a51b9ae094f754c7af0`, build `f27319085d991eba2fb9acec`. [14/14 pass](https://github.com/shotgunsensei/OperatorOS/actions/runs/52257308904), 3,500 API, 572 primary browser, isolated DB138/138; exact `stage/operatoros-held-902-dec29-v138`. Prior #900 preserved. No production schema approval. |
| Rollback | `stage/operatoros-release-899-dec28-v134` matches live; prior known production `stage/operatoros-release-867-dec27-v134` remains preserved (exact merge `e388922856e9c8e772d28b8d331c1bbe58d8a476`). |
| Next decision | Next Eastern calendar day, ordinary 4:30 p.m. slot or first eligible subsequent tick, unless explicitly directed otherwise. Confirm exact qualified stage, complete same-day history and applicable approval; no second attempt and no unapproved schema change. |

Do not run a duplicate gate only for documentation. Keep historical checkpoint evidence in Git history; the release register records newer outcomes.

## Remaining decisions, not new feature scope

1. **Daily test delivery:** Dec. 28 is complete; #899 live, #901 qualified. Prepare the next exact eligible bundle and verify both hosts and intended signed workflows. Do not delay a green compatible bundle for unrelated held improvements or publish an already-live tree.
2. **Database:** v135–138 is additive in disposable PostgreSQL, not an approved production migration. John's approval covers backup and isolated rehearsal only; no production-data restore has yet been proven. Before any schema promotion, obtain an exact approved plan, confirm a restorable production recovery point and isolated restore rehearsal, and obtain the separate migration authorization. The code-only Replit opt-out must remain in place for v134.
3. **CallCommand / OutCall:** CallCommand number search, save, SMS verification and inbound greeting worked. Previous actual AI continuation failed; #899 repairs parent/child carrier status and captures bounded diagnostics. Replacement OpenAI key passed workspace metadata GET only. Next test is John calling his existing number, pressing 1, speaking naturally and hanging up; then verify exact real carrier and AI connection/history. New Security Confirmation is qualified on #901/#902 but unshipped; after deployment use a synthetic tenant contact, enable the exact published workflow/line, independently verify six-digit match and # or * guest, native ticket/history business identity and reviewed external notification opt-in. No personal MFA codes, raw code in ticket text, carrier purchase, call, SMS or billing from a readiness check. OutCall and Resend actual delivery remain unproved.
4. **Stripe / TorqueShed:** recover access to existing billing account, verify live price/catalog and webhook identities, then approve an exact release pin and commercial activation only when independent payment proof exists. Do not bypass stale pin or substitute deterministic/synthetic provider results for live confirmation. Stripe Connect/Terminal, OutCall spending policy, and private ClamAV production operations remain separate gates.
5. **FieldNode:** dedicated hostname and TLS are attached and render; authenticated signed real device pairing, update and recovery remain separate. Do not change registered SSO origin or substitute an unverified proxy.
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
