# OperatorOS industry launch acceptance ledger

This is the 108-item competitor slate approved December 10. It is a release gate, not launch copy. Nothing on this page establishes production deployment. The audit uses the tested December 13 industry drafts and integrated v97 candidate, distinguishing isolated component, compiled application, and production evidence. Evidence at the candidate stage must still be repeated in the exact released build and in a representative phone/desktop business workflow. Some approved optional provider functions need separate controlled sandbox or pilot authorization; do not enable or market them as complete.

- **Verified draft:** the stated operating function has concrete isolated evidence; no claim that the whole app or every integration is ready.
- **Partial:** meaningful behavior or an authored candidate exists, but an approved workflow or acceptance step remains open.
- **Not evidenced:** no complete integrated proof found; do not imply a shipped feature.
- **Provider/pilot gate:** external, regulated, hardware, or privacy-heavy acceptance missing. No live transactions or messages were sent in this audit.

| App | Verified draft | Partial | Not evidenced | Provider/pilot | Total |
|---|---:|---:|---:|---:|---:|
| Food Truck Ops | 2 | 12 | 2 | 1 | 17 |
| Consignment | 2 | 12 | 3 | 1 | 18 |
| Church Ops | 0 | 11 | 4 | 3 | 18 |
| Permit & Warranty | 1 | 13 | 3 | 1 | 18 |
| HOA & Small Property | 0 | 8 | 9 | 2 | 19 |
| Pet Service Business Manager | 1 | 10 | 3 | 4 | 18 |

## Food Truck Ops

| ID | Approved workflow | Status and next uncovered step |
|---|---|---|
| FT-01 | Programmable mobile register. Manager assigns big favorite tiles per truck/location; cashier can ring popular items without navigating forms. | **Verified draft**. Manager menu/station configuration and cashier favorites; phone duty flow tested. |
| FT-02 | Versioned menus and modifiers. Scheduled/by-stop menus, variants, combos, allergy notes, required/exclusive modifiers and add-on prices; old tickets keep their sold prices. | **Partial**. Versioned menu/modifier prices are frozen per ticket; no scheduled/by-stop series or full combos proof. |
| FT-03 | Recoverable tabs and order ledger. Hold/resume cart, walk-up/pickup, notes, durable ticket ID and integer-cent tax/discount/tip snapshot. | **Partial**. Server-backed held and reopened tickets with frozen quote; full discount/tip cashier policy and browser proof remain. |
| FT-04 | Cash and split tenders. Calculate change; keep order open until settled; don't mistake funds received for sales. | **Partial**. Cash and multiple cash installments tested; mixed card/cash not supported in this proof. |
| FT-05 | Per-truck Stripe Terminal. Connected-account onboarding, paired reader, card/tap, decline/cancel/retry and verified settlement against the same ticket; sandbox before live. | **Provider/pilot gate**. No Terminal Connect/reader sandbox flow or merchant enablement; do not reuse subscription billing. |
| FT-06 | Searchable receipts. Itemize modifiers, taxes, tips and tender; print or share once using the original receipt, with clear refund history. | **Partial**. Original receipt lookup/download and stored itemization; refund history staged, print/share path still incomplete. |
| FT-07 | Controlled exceptions. Named authorization and reason for discounts, comps, voids and partial/full refunds; refund limits tied to original tender. | **Partial**. Reasoned void and receipt-capped cash refunds plus an authorized, bounded discount before the first cash tender. Original frozen pricing and recipe remain auditable; no comps, card refunds, or cash splitting on a discounted sale. |
| FT-08 | Cash drawer sessions. Start float, pay-in/out, drops, blind count and over/short with cashier and truck attribution. | **Verified draft**. Assigned register, opening float, movements, drops, blind count and over/short proven with clear role boundaries. |
| FT-09 | Shift settlement and reporting. Close cash/card/tip/tax/fees/refunds to an exportable journal; flag pending payments and reconcile deposits separately. | **Partial**. Closed exact cash journal includes movements; recorded refund staged, no card fees/deposits or unified shift export proof. |
| FT-10 | Offline cash continuity. Draft and cash receipt persist through reload; reconnect dedupes, exposes conflicts, and never shows a declined/unconfirmed card as paid. | **Partial**. Real disconnected browser pilot and reconnect/replay passed with synthetic cash; production deliberately off and physical device retention not proved. |
| FT-11 | Kitchen/expediter screen. Route items by station, show modifiers and allergy notes, bump/recall and mark ready. | **Partial**. Scoped route, ready/recall and explicit offline lane decisions tested; full allergen/expo and device handoff not yet proven. |
| FT-12 | Sold-out control. One stock decrement or timed cap across till and web; two devices ordering the last item cannot both succeed. | **Partial**. Manual sold-out/restock under tenant/station scope; no inventory quantity or web POS shared cap proven. |
| FT-13 | Stop-linked QR and preorder. Live menu and pickup window, cap/pause controls, schedule/map and order handoff to kitchen. | **Not evidenced**. No tested stop-linked QR ordering and pickup allocation. |
| FT-14 | Pickup status. Order number/status by screen or opted-in notification; failures stay visible. | **Partial**. Authorized staff popup shows only anonymous ready codes on a controlled display; default-off selected-tenant pilot with recall/expiry/refund suppression. No public portal, texts or customer account. |
| FT-15 | Recipe inventory and waste. Ingredient yields, counts, low-stock and cost per portion tied to actual tickets and waste events. | **Partial**. Manual counts, deliveries and waste plus final online cash deduction for the exact frozen supported recipe. Unsupported or insufficient stock produces a separate recorded exception without deducting any ingredient. Unit conversion and business costing remain unproved. |
| FT-16 | Stop and item contribution. Revenue, taxes, tips, fees, refunds and cost estimates separated; unknown inputs stay unknown. Compare stops and trucks with drill-through. | **Partial**. A manager explicitly reconciles closed drawers to a service stop; exact known cash revenue and direct cost basis produce an internal reviewed contribution. Ambiguous refunds, missing costs and cash discrepancies withhold the margin. No recipe-quantity-derived money or multi-truck report. |
| FT-17 | Catering workflow. Inquiry → quote → approved deposit → prep → invoice/balance; a deposit reduces amount due only once. | **Not evidenced**. No proven catering deposit-to-prep and invoice loop. |

## Consignment Shop Management

| ID | Approved workflow | Status and next uncovered step |
|---|---|---|
| CS-01 | Version signed agreements and item/store/consignor split rules; freeze applicable terms and audit overrides. | **Partial**. Effective-dated terms frozen at intake tested; full override hierarchy and signed agreement evidence incomplete. |
| CS-02 | Batch intake with item condition, photos, bins and intake receipt; separate store-owned from consigned. | **Partial**. Single intake with stage/lookup; batch/photo/bin and owner-vs-consigned operating proof missing. |
| CS-03 | Print/reprint and scan stable barcodes for finding stock and checkout. | **Partial**. Printable Code39 and exact scanner lookup with ambiguity rejection; scan-to-actual checkout still incomplete. |
| CS-04 | Tablet register with scan/cart/tax/authorized discount and itemized receipt for cash and recorded external tender. | **Partial**. Phone scan/hold and exact recorded external-tender basket with immutable original receipt proven; no native drawer, live tender or internal tax rules. |
| CS-05 | Drawer float, entries, blind count and clerk close reconciliation. | **Not evidenced**. No proven drawer open-to-blind-close for Consignment. |
| CS-06 | Single-item holds/resume/expiration; one-of-one item can be sold once across registers. | **Verified draft**. Exclusive one-of-one hold, release/expiry and conflicting sale exclusion under lock. |
| CS-07 | Receipt-linked returns with line caps, stock disposition and post-payout adjustments, not rewritten statements. | **Partial**. Original full recorded return quarantines item and reverses exact unpaid share; later adjustments independent, no complete partial/post-payout proof. |
| CS-08 | Map real POS CSV formats, retain each row, preview exceptions, post once and reconcile imports against local sales. | **Partial**. Existing review matches/dedupes rows; durable row-level resume in development, confirmed once posting to sales not proven. |
| CS-09 | Immutable period close and reproducible statements with explicit next-period corrections. | **Verified draft**. Exact immutable archived statement and next-period signed correction (one per original sale); date/replay/carry proof. |
| CS-10 | Payout worksheet by consignor, thresholds, approval, and external reference; no automatic movement of funds. | **Partial**. Reviewable exact positive archived balance and all-unpaid item lines support an already completed external payout receipt. Corrections, partials, and larger batches are intentionally not handled by this worksheet. |
| CS-11 | Enforce owner/bookkeeper/clerk roles and override audit server-side. | **Partial**. Existing manager vs clerk and tenant rules; explicit bookkeeper/override matrix incomplete. |
| CS-12 | Scheduled markdowns, exceptions and authorized price changes with history. | **Partial**. Reviewed future price, manual due-day apply only while the active floor stock version and price still match, and immutable before/after evidence. No automatic schedule execution, cancel/expiry or exclusion-rule proof. |
| CS-13 | Unsold/expiry pickup and donation handling, reminders and disposition confirmation; no automatic forfeiture. | **Partial**. Reviewed withdrawal/pickup/recall/donation with no auto-forfeiture; notices not sent by app. |
| CS-14 | Location cycle counts with scan and reviewed discrepancies. | **Partial**. A scoped phone spot count over up to 12 floor items seals observations and the missing-item correction reference. Active inventory can also be scanned and moved between explicit bins with exact source/version and history. No complete location counts, resume, or automatic stock corrections. |
| CS-15 | Consignor portal for own active stock, sold/unpaid items, statements and payout history. | **Not evidenced**. No authorized consignor self-service with direct link denial proven. |
| CS-16 | Aging/sell-through, liability roll-forward and exportable tender-to-ledger reports. | **Partial**. Historical payable evidence plus scoped current intake age and sell-through reporting from exact recorded sale/reversal facts. Unknown and inconsistent records are retained for drill-down, unresolved data withholds a ratio. No full roll-forward or tender export. |
| CS-17 | Separate customer store-credit ledger, issue/redeem and authorized reversals, never mingle with money owed to consignors. | **Not evidenced**. No separate tested customer credit ledger. |
| CS-18 | Optional Stripe Terminal sandbox tender, refunds and settlement reconciliation before any merchant enablement. | **Provider/pilot gate**. No merchant sandbox reader/refund reconciliation proof. |

## Church Ops

| ID | Approved workflow | Status and next uncovered step |
|---|---|---|
| CH-01 | Enforce coordinator, ministry lead, volunteer, kiosk, care and finance scopes on reads, writes, direct links and exports. | **Partial**. Church manager/member protected; specialized lead/kiosk/care/finance roles not evidenced. |
| CH-02 | People/households, adult volunteer self-enrollment, consent-aware CSV import and audited duplicate merges. | **Partial**. Manager CSV preview and atomic reviewed name/team-only import proven; household, consent-specific registration and merges not complete. |
| CH-03 | Recurring templates, multi-service/campus scheduling, timezone-safe edits and one-date exceptions. | **Partial**. Manager four-date explicit templates with civil time verified; full campuses/rolling exceptions not done. |
| CH-04 | Volunteer availability/qualifications, candidate suggestions, conflict checks and cleared-status-only safeguarding rules. | **Partial**. Blackout and same-start checks under lock; not duration-wide, not qualification/safeguarding proof. |
| CH-05 | Volunteer self-service with accept/decline, role-scoped materials, and calendar subscription; declines reopen a staffing gap. | **Partial**. Explicit linked real volunteer sees only their own role and can accept or decline with a retained receipt without workspace permission. Calendar subscriptions, broader materials and notice delivery are not proven. |
| CH-06 | Requested → accepted → coordinator-approved substitutions with concurrency protection and original assignment history. | **Partial**. Manager-reviewed exact-version substitution has one winner and separate final confirmation; no authenticated volunteer acceptance scope proven. |
| CH-07 | Live producer run-of-show with control roles, Now/Next, durations, resource versions and multi-device sync. | **Partial**. Now/Next and cue flow; no producer desk/multi-device control or versions proven. |
| CH-08 | Team-owned Sunday readiness lists with due dates, blocker escalation, exception sign-off and handoff/after-action export. | **Partial**. Owned dated blockers and explicit manager exceptions guard recording a service as held; immutable after-action note is available to authorized staff. General escalation and specific team ACLs remain missing. |
| CH-09 | Room/equipment booking, setup windows, conflict detection and approvals. | **Partial**. Same-day room/equipment request, setup/use/reset collision and approval/release proven; overnight and campus scheduling not covered. |
| CH-10 | Public event registration, capacity limits, family registration and waitlists; free events first. | **Partial**. Signed eligible organization members can request one free spot, retain an exact receipt, or wait FIFO when full. Cancellation promotes the oldest eligible member. No public, family or paid registration, or notifications. |
| CH-11 | Staffed family/volunteer check-in, scoped kiosks and minimal labels; test printer and attendance dedupe. | **Partial**. Staffed manager check-in for a confirmed adult assignment records one immutable attendance receipt; duplicate, stale, withdrawn and foreign assignments rejected. No family/child check-in, kiosk or printer proof. |
| CH-12 | Guarded child pickup with short-lived release proof, authorized adults, supervised recovery and no release from stale records. | **Provider/pilot gate**. Child pickup requires explicit safe pilot and role/identity policy; not proven. |
| CH-13 | Small-group operations with scoped leaders, rosters, attendance, join requests and approved public discovery. | **Not evidenced**. No scoped small-group operating evidence. |
| CH-14 | Deduplicated newcomer intake, assigned follow-up, due dates and opt-out handling. | **Not evidenced**. No deduplicated newcomer follow-through evidence. |
| CH-15 | Consent-aware scheduled announcements and reminders, templates, failure receipts and suppression on unsubscribe. | **Provider/pilot gate**. Manager-only internal drafts bind the exact currently opted-in team and channel and reject stale audience, including same-size substitutions. Nothing is scheduled or sent; provider delivery/failure and suppression after queueing remain open. |
| CH-16 | Private care/prayer intake, explicit sharing consent, limited-role access and retention. | **Not evidenced**. No private-care permission and retention workflow proven. |
| CH-17 | Giving ledger for manual/imported batches, fund allocation, independent review, reconciliation and immutable corrections. | **Not evidenced**. No reviewed contributions ledger proof. |
| CH-18 | Optional hosted giving and donor receipts/statements from verified processor events; finance-only access and sandbox first. | **Provider/pilot gate**. No hosted giving/sandbox or finance-only receipts proof. |

## Permit & Warranty

| ID | Approved workflow | Status and next uncovered step |
|---|---|---|
| PW-01 | Lead, site and contact intake with duplicate detection; convert an accepted request into a job once. | **Partial**. Project/site records; no qualified lead conversion and deduped intake proof. |
| PW-02 | Versioned estimates, unit costs/alternates and locked accepted proposals. | **Partial**. Manager accepted estimate/base price/durable decision proof; unit cost/alternates scope incomplete. |
| PW-03 | Trade dispatch calendar, milestones, dependencies and double-booking warnings. | **Partial**. Managers schedule a named worker to a same-job milestone; overlapping shifts across jobs reject and the assignee can acknowledge. Replacement preserves original history. No full resource/dependency calendar. |
| PW-04 | Signed change orders that update approved cost/schedule with a documented delta. | **Partial**. Internal estimate-linked manager review and one immutable proposal; not a signed change updating approved cost/schedule. |
| PW-05 | Versioned jurisdiction packet/checklist, missing documents and submission receipt log. | **Partial**. Manager-reviewed frozen checklist version and separately recorded actual submission receipt; reference archive, no automated filing. Exact-host synthetic manager tested downloaded digest and verified the authority record stayed unchanged. |
| PW-06 | Pre-inspection readiness checklist with required evidence, separate from official result. | **Partial**. Existing approval/checklist references; pre-inspection proof independent from regulator not complete. |
| PW-07 | Immutable failure → assigned correction → reinspection history; due dates and outcome visible. | **Verified draft**. Same-inspection failure, named correction, worker-authored proof, recorded passing reinspection and independent approval were exercised in authenticated PostgreSQL and the phone action flow. |
| PW-08 | Actual private photos/PDF uploads, annotation, offline queue, dedupe and bounded access. | **Not evidenced**. Evidence currently references text, not private upload/offline recovery. |
| PW-09 | Location/trade punch lists with ownership, before/after proof and independent acceptance. | **Partial**. Signed worker submission and independent manager return/acceptance preserve prior proof and decisions. A return blocks closeout until fresh same-job proof is accepted. Evidence references only; offline camera/upload proof remains open. |
| PW-10 | Scoped homeowner portal for approved files, dates, selections and change requests; hide staff-only notes and costs. | **Not evidenced**. No homeowner portal or leakage tests proven. |
| PW-11 | Assigned subcontractor work orders, acknowledgement and restricted job/files access. | **Partial**. Assigned crew milestone history; subcontractor-only files/ack not proven. |
| PW-12 | Required closeout gates and signed, versioned PDF/ZIP with manifests, certificates and manuals. | **Partial**. Private attested reference manifest/bytes and version lineage tested in isolated adapter; no real files/PDF/ZIP or external signature. |
| PW-13 | Warranty coverage terms per trade or asset and clock tied to documented install/accepted handoff. | **Partial**. Recorded warranty terms/callback milestones; installation/handoff clock and outside access unproven. |
| PW-14 | Homeowner defect intake with photos, duplicate linking, triage, coverage review by a human and escalation. | **Partial**. Internal callbacks only; no homeowner intake/photo/coverage review and assignment proof. |
| PW-15 | Warranty service dispatch, arrival, repair evidence, customer acceptance and reopening. | **Partial**. Callback and repair outcome records; full dispatch/arrival/reopen/customer acceptance not proven. |
| PW-16 | Subcontractor bids/POs and actual-versus-budget job costs, commitments and margin variance. | **Partial**. Commitments and accepted estimates; no full subcontract/PO margin and cost-to-complete evidence. |
| PW-17 | Approved milestone invoice drafts with accounting export/sandbox sync; no live charges without approval. | **Provider/pilot gate**. No linked invoice accounting sandbox proof. |
| PW-18 | Cross-job exceptions for looming permits, stalled jobs, missed inspections and overdue claims, with deduped reminders. | **Not evidenced**. No cross-job exception ownership/reminder evidence. |

## HOA & Small Property

| ID | Approved workflow | Status and next uncovered step |
|---|---|---|
| HOA-01 | Units, owners and occupants as dated relationships, import preview, opening balances and ownership transfer controls. | **Partial**. Standard unit records, private resident grant; no complete owner/occupant dated transfer/import/opening balances. |
| HOA-02 | Revocable mobile resident, board, treasurer and vendor roles with current-unit or assigned-job limits. | **Partial**. Restricted resident/vendor and assigned reviewer gates; board/treasurer access matrix incomplete. |
| HOA-03 | Resident repair requests with photos, triage, acknowledgement, emergency-routing notice and resident-visible status separate from staff notes. | **Partial**. Private resident text request/follow-up/status and private manager note isolation; no photo/emergency routing parity. |
| HOA-04 | Vendor directory, scoped assignment, accept/decline, visit notices, evidence and sign-off. | **Partial**. Scoped vendor assignment/proof/accept/revoke mounted and exact-host tested; no directory/accept-decline/visit notices proof. |
| HOA-05 | Asset/common-area register and recurring preventive work orders; retry won't generate duplicate work. | **Partial**. Mounted manager preventive schedule, one occurrence/history, next due and vendor denial proven; no automated work orders or wider asset service policies. |
| HOA-06 | Recurring/special assessments or installments, preview allocations/exemptions and post one approved batch. | **Partial**. Exact-cent equal-unit internal assessment review pins dated primary-owner receipts and rejects stale confirmation. Approval is only a review, with no posted balances or charges. |
| HOA-07 | Exact-cent owner subledger with partial cash/check, credits, reversals and printable statements. | **Not evidenced**. No exact-cent owner subledger and statements demonstrated. |
| HOA-08 | Delinquency review, grace periods, payment plans, approved waivers and governed notices; no autonomous collections. | **Not evidenced**. No owner-aging/waiver workflow demonstrated. |
| HOA-09 | Bank CSV reconciliation with fee/payout matching, exceptions and controlled month lock. | **Not evidenced**. No bank CSV/month-lock flow demonstrated. |
| HOA-10 | Optional association-owned hosted cards/ACH/autopay, separating pending, received, deposited and returned funds. | **Provider/pilot gate**. No association merchant/ACH/autopay sandbox, no payment claims. |
| HOA-11 | Vendor bills, quote/invoice/closeout matching, two-person approval where required, operating/reserve allocation and external paid receipt. | **Partial**. An internal manager matches a frozen quote to an actual invoice after accepted scoped work, explains any variance, and a different manager reviews the exact digest. No allocation to reserves, posting, payment, or external paid evidence. |
| HOA-12 | Budget vs. actual, aging, reserves and traceable month-end board packet and exports. | **Not evidenced**. No reconciled board finance packet demonstrated. |
| HOA-13 | Architectural request workflows with guidelines version, revisions, recusal, approved conditions and inspection. | **Not evidenced**. No scoped architectural approvals demonstrated. |
| HOA-14 | Violations, private proof, approved notice, hearing/cure and reinspection; no automatic fines or liens. | **Not evidenced**. No approved violation/cure/reinspection case flow demonstrated. |
| HOA-15 | Board meetings, minutes, motions, accountable actions, explicit supersession, terms and expiring handoff. | **Partial**. Manager minutes and action owners are bound to a frozen revision and signed by an independent reviewer; corrections keep past signed evidence. This does not run elections, assert quorum or control officer terms. |
| HOA-16 | Private document versions and role-aware signed downloads or approved records request releases. | **Not evidenced**. No role-scoped private document downloads/records requests proven. |
| HOA-17 | Eligibility-frozen nonbinding polling first; binding elections only with approved bylaws/jurisdiction rules and audit. | **Not evidenced**. No eligibility snapshot polling/election proof. |
| HOA-18 | Targeted notices/events with preferences, approvals, delivery logs and acknowledgement distinct from legal service. | **Provider/pilot gate**. No approved sends or delivery acknowledgement proof. |
| HOA-19 | Verified double-entry HOA ledger with operating/reserve funds and chart, adjusting entries, trial balance, balance sheet and income/expense report. Close and reconcile against bookkeeper-approved policy before promising accounting replacement. | **Not evidenced**. No bookkeeper-verified double entry or statements; no accounting replacement claim. |

## Pet Service Business Manager

| ID | Approved workflow | Status and next uncovered step |
|---|---|---|
| PET-01 | Enforce owner/admin, scheduler, assigned staff, household and finance permissions, including immediate revocation. | **Partial**. Manager/qualified assigned worker guards tested, immediate reassignment; full household/scheduler/finance authority missing. |
| PET-02 | Repeat bookings, service buffers, real staff/room availability, time off and single-date changes across DST. | **Partial**. Room capacity/buffer and recurring group dates with safe DST; full appointment recurrence/staff time-off exceptions incomplete. |
| PET-03 | Prospect-to-client intake with multiple pets and versioned electronic waivers. | **Partial**. Private multi-pet intake and exact-version internally recorded acknowledgements tested; actual household e-sign, communications and self-service not proven. |
| PET-04 | Service-specific readiness, document expiry review, emergency and pickup contacts, with visible policy holds. | **Partial**. Dated eligibility and service holds block real actions; emergency/pickup/private attachment scope incomplete. |
| PET-05 | Scoped pet-parent portal and approval queue for booking/change requests; pending is not booked or billed. | **Not evidenced**. Owner-safe exports are not an authenticated owner portal or request approval queue. |
| PET-06 | Package expiry, renewal boundaries, service-matched entitlements and compensating corrections tied to an audit ledger. | **Partial**. Dated service eligibility and compensating credit moves are verified. A manager can explicitly freeze inclusive future use dates without changing credit, expiry, or history; outstanding reservations or concurrent booking block approval. No live renewal or membership billing. |
| PET-07 | Mobile checklists and approvals for owner-visible visit reports/photos, with private notes separate and offline draft recovery. | **Partial**. An assigned signed worker attests a completed care checklist with server actor/time. Owner-safe download only shares explicitly chosen observations and timestamp, never internal notes/account IDs. No field photos or offline evidence proof. |
| PET-08 | Late/missed-visit dispatch and incident escalation, qualified backup assignment and preserved history. | **Verified draft**. Protected late/missed dispatch, qualified backup and preserved original appointment/history; isolated real PG/mobile proof. |
| PET-09 | Group class enrollment, capacity, prerequisites, attendance and completion. | **Partial**. Capacity and attendance are tracked for one class or a recurring series. An earlier completed class may be required; the exact same pet must have attended. Staff qualifications, graduation and owner booking proof remain open. |
| PET-10 | Waitlists, expiring offers, makeups and drop-ins without oversell or replay. | **Partial**. Expiring FIFO/eligible offers and scope proof; active deferral follow-up in draft, makeups/drop-in not proven. |
| PET-11 | Training goals, progress and approved homework/media revisions with household acknowledgement. | **Partial**. Measured goals and explicit current approved homework edition with pinned instructions/video reference in the owner-safe export; no owner portal acknowledgement or hosted media. |
| PET-12 | Household communication inbox, configurable reminders, opt-outs and visible delivery failures. | **Provider/pilot gate**. No owner inbox, consent delivery, or external sends proven. |
| PET-13 | Visit-linked invoices, discounts, deposits/tips/refunds and tenant Stripe sandbox checkout; idempotent reconciliation. | **Provider/pilot gate**. An internal approved invoice for a completed standalone visit computes exact cents and excludes package-covered service. No sandbox settlement, card funds, refunds or tips proved. |
| PET-14 | Recurring plans with pause/cancel policy and single issuance of renewal credits. | **Not evidenced**. No subscription renewal pause/single issuance evidence. |
| PET-15 | Utilization, visits, deferred package balances, money reconciliation, payroll-ready time/mileage and permissioned exports. | **Partial**. Visit and wallet logs; no reconciled payroll/mileage or permissioned financial reporting package. |
| PET-16 | Dry-run migration for households/pets/open credits with dedupe, reconciled totals and reversibility. | **Not evidenced**. No deduped household/credit migration proof. |
| PET-17 | Assigned-time-limited key/access-code custody and auditable check-out and return; no home entry data in generic exports or offline cache. | **Provider/pilot gate**. No residential access-code workflow; out of pilot without strict time/scope and storage proof. |
| PET-18 | Optional per-service on-duty location proof with consent/visibility controls; no continuous tracking and no service block if GPS is declined. | **Provider/pilot gate**. No location proof pilot; no continuous tracking. |

## Candidate evidence

- Food register proven signed-in on compiled v85 (order and cash settlement, real disconnected cash on a disposable tenant, reopen and per-lane Kitchen review). The compiled v87 draft (application build b5970187ecace78e34d4450e) additionally passed manager-recorded cash refund and adjusted shift cash; no electronic refunds or card operation.
- Consignment draft #153 includes stock tags, immutable statement/correction and witnessed custody proof. Church #152 tests two competing substitution decisions, one approval. Permit #149 tests private closeout reference bytes. HOA v87 passed both resident and vendor exact signed-in browser journeys; the original vendor session stays excluded from the general board after work revocation. Pet #150 tests dated eligibility, dispatch and owner-safe selective evidence. These are workflow proofs, not whole-app parity.
- v89 compiled app build 60556b2caeea1fd700d09db6 passed actual phone-width Workspace → stock count/waste/recipe → cash register and close on disposable PostgreSQL. The compiled v93 follow-up passed the same-host phone register scenario with 850 mL before sale, 600 mL after the exact paid recipe, visible movement and receipt, recorded financial-only refund, drawer close and scoped kitchen handoff. The v93 database cases also verify unsupported and insufficient stock do not partly deduct.
- Exact-host private Church volunteer sign-in (build c09054a744dce2552745ea8a) and the internal HOA assessment approval, redacted download and continued vendor denial (build 4be38eb32303e16df924c27e) passed in synthetic browser runs. The manager review does not post charges.
- Global order: finish core record flows and their actual authority/replay rules; demonstrate two authorized roles with independent accounts at 390px and desktop; verify disposable restore and exact hosted test; finish explicit final polish; count marketed and provider-backed workflows only after evidence.
