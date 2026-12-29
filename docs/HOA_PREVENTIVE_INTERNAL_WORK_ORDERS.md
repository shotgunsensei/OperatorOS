# HOA-05 explicit preventive occurrence work order

The existing schedule completes inspections and advances fixed cadence; its missed-inspection desk can hold a follow-up but does not create a work order. This private manager-only addition verifies one current due or overdue occurrence (not future, completed, retired unit, or held for future internal review). Explicit confirmation creates a native same-unit `industry_v1:maintenance` item in initial `reported` status, using the native parser/state validator, active same-tenant parent, same generic advisory lock and neutral activity receipt. No private schedule label, source/plan ID, note or PII in the ordinary work item. The native assignment transition still requires its real work-order controls. One occurrence receipt remains private and permanent under ordinary soft deletion or cadence advance; racing managers converge on the original exact receipt. Follow-through is unassigned, unscheduled and never automatically dispatched, marked complete, or priced. No quotes, provider, money or notices.

Root may add `mountPropertyPreventiveWorkOrderIfEnabled(app,environment)` after the current preventive/exception mounts and apply the isolated DDL only in assigned release slot. `OPERATOROS_HOA_PREVENTIVE_WORK_ORDER_ENABLED=1` option (unset by default), existing/private and new schema verification before mount. No shared registry, platform role fallback or live enable. Evidence selectors `property-preventive-work-order-http.test.ts` and `property-preventive-work-order.spec.ts`.

## Completed inspection corrective work

In the existing, gated manager-only preventive work desk an exact recorded observation can justify one **standard**, unassigned, reported corrective work order. The manager must explicitly decide correction is required and choose a current or future internal due date. The existing occurrence receipt is shared with the due-order workflow, so a previously recorded order suppresses creation. The private corrective fingerprint covers the original occurrence, plan/unit, completion time/author/observation, selected due date and fixed internal triage policy. A drifted result or unavailable unit refuses the write; retry uses exactly the existing receipt without changing schedule or proof. Free-form observations are never auto-classified and are not copied to the ordinary work item. No scheduling, dispatch, alert, money or compliance action is performed.

## Explicit performed inspection from independently accepted work

An accepted original due-occurrence work order is not itself an inspection. A currently authorized manager distinct from the authenticated actor who submitted the native work can inspect its exact native accepted version, original receipt, current due occurrence and two consecutive audit transitions (submitted by one actor, accepted by another), then attest and record the actual observed inspection. A repurposed, corrective, changed, missing, self-reviewed or already completed work order cannot supply this basis. The original plan lock and existing industry lock serialize ordinary and linked completion. One transaction inserts the normal preventive completion, advances the same original fixed cadence once, and records a private immutable linkage containing version, source digest, actor evidence and observation digest. Original native work, its resolution, acceptance, and all prior records stay unchanged. An exact original same-actor read-only recovery checks both source and ordinary native completion, even after the plan has advanced; it never creates or adopts a completion. A failed or ambiguous response cannot confirm success without the exact receipt. Older code still sees a genuine ordinary native completed inspection and correctly advanced cadence. No new database release step, automatic work generation, notice, dispatch or payment.

Focused signed test: `apps/web/test/pilots/hoa-preventive-accepted-inspection-signed.test.ts`; existing signed regression `apps/api/test/disposable/property-preventive-work-order-http.test.ts`. Browser proof is a local native component with signed disposable PG, not hosted acceptance.

## Optional scheduled physical-asset generation (not activated)

The existing preventive work-order opt-in and a second server flag
`OPERATOROS_HOA_PREVENTIVE_AUTO_ORDER_ENABLED=1` are both required. With either
off, the worker does not run. With both enabled, the hosted process checks its
bounded due queue every minute; it creates only an ordinary unassigned native
work order per genuine current due occurrence. Enablement also requires a
signed tenant owner/admin with an explicit existing write-capable module grant
and enabled tenant module record. No grants are created. Each participating
physical-asset plan requires deliberate separate authorization, pinned to the
current asset revision and immutable binding. Changing the asset version,
withdrawing the grant, tenant/module suspension, private portal restriction,
retirement, or a current hold prevents future generation. Reauthorization
requires fresh exact review. Disable retains prior history. Existing native
receipt and transaction locks prevent duplicate orders across workers.

No inspection completion, cadence advance, assignment, vendor dispatch,
provider notification or payment occurs automatically. The actual completed
inspection remains the only native cadence advance. Physical replacement
does not silently transfer the existing plan to a new asset. The exact signed
disposable PG16 test at 3048a6af78b24e736156b6e387adcff0a841f7d8 passed 1/1
(33.8 seconds), including two parallel cycles, stale asset revision, revoked
write grant, explicit disable and preserved historical receipts. This is not
live worker activation or hosted acceptance.
