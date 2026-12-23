# OperatorOS active release brief

## Current checkpoint: 2026-12-21, evening ET

| State | Evidence |
| --- | --- |
| Live | #450, source `e8744d8972be6c11a629756ee3611453d068b6a9`, build `06ac805d07a6f289363cd571`, DB v134 on [public](https://operatoros.net/readyz) and [app](https://app.operatoros.net/readyz) hosts. |
| Tested draft, not deployed | [#763](https://github.com/shotgunsensei/OperatorOS/pull/763), head `9689452f7093de1376c681c4f6e82bd82a68144d`; [run](https://github.com/shotgunsensei/OperatorOS/actions/runs/50921359247) and independently verified archive preserve all 477 first-pass cases and the unchanged v134 plan. Not Replit staging evidence. |
| Rollback | `rollback/operatoros-pr450-live-2026-12-20-v134` matches #450 source. |
| Publish decision | Dec. 21 skipped. Last Replit success was visible but complete same-day attempt history, exact staged identity, and independent signed-in phone/desktop acceptance of the candidate were unverified. No Dot attempt. |

Update this short table when a verified state changes. The
[historical release record](https://github.com/shotgunsensei/OperatorOS/blob/6fae393affb047c2b6baec3ee58e12947c205141/docs/CURRENT_RELEASE_GATE.md)
is retained for evidence, not as an instruction or a current baseline.

## Active work

- CallCommand is a reported release blocker: the owner could not search for or
  request phone numbers on the live app. Start at the signed-in entry point;
  distinguish app/auth/tenant failures, unavailable provider configuration,
  an empty successful result, and a real provider refusal. Prove read-only search
  and offer selection separately from purchase or verification messaging. A
  configured status or synthetic test is not proof that real search works.
- Close one complete user outcome per approved app in parallel. Keep the
  [108-item ledger](INDUSTRY_COMPETITOR_ACCEPTANCE.md) as scope, with actual
  evidence separate from mock/provider pilot cases. Current explicit evidence
  gaps are CH-16, CH-17, PW-08 and HOA-19. Do not advertise those, CallCommand,
  or other incomplete modules as working. No new feature scope in this brief.
- Work on outcome-sized branches with focused checks. Avoid stacked micro-PRs
  that each trigger the same full CI. No change to mandatory checks or branch
  protections without a separate review of that workflow.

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
