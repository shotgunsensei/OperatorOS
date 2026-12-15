# Food Truck register, phase 1 checkpoint

Baseline: f3afb930339045e4d4a3cb57da25cc22be560815. This is a calculation
foundation only, not a register release or a live feature. No schema changes
or use of merchant/payment infrastructure.

| Scope | Evidence | Remaining |
| --- | --- | --- |
| FT-02 / FT-03 | Pure quote snapshots, exact cents and validated required modifier choices. | Persist and pin trusted menu versions per stop; hold and recover an order from the signed-in UI. |
| FT-04 | Partial cash leaves a balance; only applied cash participates in drawer totals. | Atomic order-bound tender posting, replay protection, and receipt gating. |
| FT-08 | Cash movement arithmetic and known-variance check. | Scoped drawer ownership, a transactional close and immutable actor-attributed movement records. |
| FT-01 / FT-06 | Not implemented. | Programmable register tiles and searchable original receipts. |

Focused Node 24 test: three cases covering snapshots, modifier cardinality,
rounding, exact cash/change, a $0.25 drawer shortage and invalid inputs.
The dependency-free test copy used a `.ts` relative import so Node could load
it directly; the repository test uses the existing `.js` TypeScript import
convention for tsx. No integration, database, hosted release, merge or
deployment verification is claimed.

Next: add authenticated register command contract tests for two tenants and
two drawers, then implement typed additive storage using the ordered database
release contract. Only a server-selected menu version can supply prices and
modifier definitions; no request-supplied quotes or cash totals are authority.
Keep the current Food Truck and earlier-v2 records intact. Do not publish this
foundation on its own.

## Settlement command checkpoint

`food-register-settlement.ts` defines the scoped cash command and its
transaction adapter. The command verifies current access before looking up
an existing posting. Only then can an exact retry return its original nullable
receipt ID, even when the current version or drawer status no longer matches.
A changed same-key request conflicts. A new posting with stale version or
closed drawer is rejected, and a partial payment never gets a receipt.

Six focused tests pass through the repository's installed tsx loader on Node
24 (including the previous three money cases). The new adapter tests use a
serial in-memory test double; they prove orchestration and refusal order, not
PostgreSQL isolation, indexes, inserts, or persistence.

Next: build the PostgreSQL adapter and its additive migration. Keep a
tenant/drawer/order/operation uniqueness constraint; lock the drawer and order
in that order, with actor membership scoped to the assigned drawer. Verify
commit stores audit, tender, order version and final receipt together. Run
a disposable PostgreSQL actual two-connection race: exact $7 replay on a $5
ticket opened on a $50 drawer produces one $5 applied tender, one receipt and
$2 change; a changed key or foreign request cannot get a second posting.
Do not register a public HTTP path until the scoped adapter is available.

## PostgreSQL persistence checkpoint (not installed by normal startup yet)

`food-register-postgres.ts` executes the cash command in one PostgreSQL
transaction, locks the assigned drawer before the order, and locks the
current write-capable membership against revocation. The order version,
cash posting, actor and final immutable receipt snapshot commit together;
a partial payment retains no receipt. The static SQL has tenant-relative
foreign keys and uniqueness constraints for operation keys, versions and
final receipts. None of the older event totals are touched.

The explicit `apps/api/test/disposable/food-register-postgres.test.ts` probe
passed against disposable PostgreSQL 16.16. This proves DDL reapply on an
isolated schema, two real concurrent connections on exact and different keys,
replay from a fresh pool, actor/tenant/drawer isolation, stale and closed
drawer handling, membership downgrade, and rollback of the order edit when a
synthetic insert fails. Six focused TypeScript tests also passed. The disposable
probe requires a loopback PostgreSQL URL named `food_register_test_*`; the
ordinary repository suite does not quietly skip that standalone probe.

## Ordered release and lifecycle checkpoint

The 70th root release step creates the three unseeded register tables, leaving
all 69 prior steps unchanged. Read-only startup verification requires the
scoped keys, final-receipt index and nullable actor/cashier deletion behavior.
Account deletion clears attribution but preserves the receipt and cash ledger;
an orphaned drawer cannot be used by its previous cashier. The existing
authorized tenant hard-delete transaction removes the three tenant-owned sets
in dependency order and remains compatible with a schema that predates them.

Disposable PostgreSQL 16.16: a clean root apply and read-only verification
passed, as did apply/reapply on a separate existing fixture. Across the money,
settlement, isolated PostgreSQL, release contract, runtime metadata/verifier
and platform hard-delete tests: 34 passed, zero failed or skipped. The real
platform route test deletes just the confirmed tenant even when a different
tenant holds the same drawer, order and receipt IDs. API typecheck passed.

Rollback: before the feature writes its first record, the preceding build
can ignore the three empty additive tables. After register activity, use a
rollback build retaining the v70 tenant-deletion hook (or hold tenant hard
deletes pending a reviewed forward fix); do not drop the tables to roll
back an app build. No production migration, register endpoint, signed-in
workflow, production build or deployment was run. Next: guarded cash API
and signed-in authorization tests, followed by order/menu/drawer actions
and the mobile register.

## Authenticated cash API checkpoint

The normal module shell mounts
`POST /v1/modules/food-truck-ops/register/drawers/:drawerId/orders/:orderId/cash`.
The command accepts only a stable operation ID, cash received in integer cents,
and the expected order version. Existing membership, module entitlement and
write guards run before settlement. Assigned-drawer authorization is enforced
inside the transaction; tenant/actor authority is session-derived. Responses
are not cacheable. A transient write/confirmation error instructs the client
to retry with the original operation ID.

On disposable PostgreSQL 16.16, the Fastify integration test used the actual
module cookie and registry rather than stubbed guards. It rejected a wrong
tenant/module cookie, an unauthorized employee, cross-tenant access, viewer
writes, disabled entitlement, unknown fields and noninteger cash. A $2 partial
posting and two concurrent retries for the $3 balance paid with $5 wrote
exactly two cash postings totaling $5 and one receipt. The existing Food Truck
and Pet Service workflow integration also passed: 2 tests, zero failures or
skips. API typecheck and scoped ESLint passed.

Fixtures prepare their own drawer and quote. This does not yet provide drawer
opening, manager menu/version setup, durable order creation, receipt search,
mobile UI, or full register acceptance. No production build or deploy.

## Station and opening drawer checkpoint

Database release 71 adds stable, tenant-owned stations for trucks/register
locations. A manager assigns a current tenant member as cashier. A cashier
can list their own stations and recover the active session, and only the
assigned cashier can open a drawer. A same-reference retry returns the same
session; a changed opening float or second open drawer conflicts. A row lock
and partial unique index serialize different opening attempts at one station.
Station IDs do not depend on the label or existing service-event rows.
Account deletion nulls station and drawer cashier references. Confirmed
tenant hard-delete removes the station and its ledger, but not a neighbor's
identical IDs.

On disposable PostgreSQL 16.16, root v71 apply, reapply and read-only verify
passed. The signed-in station test initially failed on the absent route, then
passed manager/cashier authorization, same-ID and different-ID races, recovery
reads and cross-tenant denial. Together with cash, runtime identity and tenant
deletion: 29 focused tests passed, no skips. No browser, physical register,
production build or production deployment was run. This checkpoint does not
yet provide reassignment, close/count or independently creating an order,
so it must not be published by itself. App rollback after use must preserve
the updated tenant-delete hook; do not remove station data to revert code.

## Versioned register menu checkpoint

Release 72 adds immutable menu revisions keyed by tenant and station. Managers
publish now or schedule one future revision per start time, with idempotent
same-ID retry. The assigned cashier sees only that station's active revision.
The server validates ordered favorites, item variants, integer prices, tax
basis points, required/exclusive modifier groups, add-ons and optional allergy
notes. Duplicate or missing IDs and impossible selection/price combinations
are rejected. A combo can require a side via a modifier group. Publishing a
new revision does not rewrite any prior definition.

Verified v72 apply, reapply and read-only verification on disposable PostgreSQL
16.16. The signed-in station test also covered authorization, immutable retry
and conflict, invalid definitions, future and duplicate times, choosing a new
immediate revision, and the untouched old definition. The focused station,
cash, money, platform tenant deletion and release suite passed 32 tests with
no skips. No code was deployed. A cashier cannot yet create a ticket from
this menu, and manager history/cancellation, final drawer operations and the
mobile register are not complete. Do not publish this checkpoint by itself.

## Recoverable order and server quote checkpoint

Database release 73 binds each new ticket to the same station as its drawer
and to a menu revision from that station. Cashiers select item, variant and
modifier IDs; the server snapshots versioned labels, prices, allergy notes,
tax and tip in integer cents. Only the assigned cashier can create or recover
the ticket. Stable ticket IDs replay the saved intent, even after a new menu
is published; changed requests and stale menu IDs for new tickets conflict.
Pending tickets can be loaded again with bounded cursor pagination. A paid
ticket leaves the pending list without losing its original quote. No arbitrary
cashier discount or client-supplied price is allowed by this slice.

A signed-in disposable PostgreSQL 16.16 workflow opened a real drawer, priced
a $5.25 combo with 8% tax to $5.67, recovered the same pending ticket after a
menu change and paid $7 for $1.33 change; one order and one receipt survived.
The 32 focused station, cash, money, tenant-deletion and release tests passed
with zero skips. Root v73 apply/reapply and read-only verification passed.
No live data, build, deployment or mobile browser was exercised. Still needed:
receipt reads, accountable drawer close/movements, editable hold/resume and
the mobile register. Do not publish this checkpoint in isolation.

## Original receipt retrieval checkpoint

Authorized assigned cashiers and register managers can find paid receipts by
drawer and ticket ID, browse recent receipts with a bounded cursor, and read
the original immutable final quote by receipt ID. The receipt shows each
posted cash tender in settlement order, including exact amounts received,
applied and returned. Internal notes, operation keys and actor IDs are not
included. Unpaid or partially paid tickets do not appear; cross-tenant or
wrong-drawer lookups return the same result as a missing receipt.

Disposable PostgreSQL 16.16 verified the real signed-in route after a menu
revision: two tenders produced one receipt with the original $5.67 quote,
$0.42 tax and $1.33 change. Cashier and manager reads agreed; unauthorized
users, wrong drawer and foreign/unknown cursors were denied. Eight focused
API, money and settlement tests passed with no skips. No new database
migration. Print/share UI, till accounting and browser acceptance remain
open; no production deploy.

## Blind drawer reconciliation checkpoint

Release 74 records one immutable close per assigned drawer. A cashier submits
only the counted amount; the API does not disclose expected cash before a
count is recorded. The server locks the drawer, refuses unfinished tickets,
totals applied cash rather than gross tender, and atomically records expected
cash, the count, variance and the drawer close. The same count can be retried;
a conflicting count or later cash posting is refused. Existing exact tender
replays and original receipt lookup still work. A new shift can open once the
old drawer closes. A manager can read an authorized posted count.

On disposable PostgreSQL 16.16 the signed-in journey closed with a $50 float
and $5.67 applied cash, $55.50 counted and a $0.17 shortage. Pre-close lookup,
wrong-actor/tenant, unsettled and partially paid tickets were denied. Two
simultaneous closes returned one record, later cash writes were blocked, and a
new shift opened. The root migration applied, reapplied and verified; 35 tests
passed with no skips. No production data, build, deployment or mobile browser
was used. Cash movements, void of untouched tickets, and mobile experience
are still missing; do not launch this checkpoint by itself.

## Untouched ticket void checkpoint

Additive release 75 records a reason, timestamp and current cashier or manager
on the original order, increments its version, and leaves its original price
and unpaid amount intact. A void is not a payment, refund or receipt. It
disappears from the open ticket queue and no longer blocks counting the
drawer. A ticket with cash already recorded must use a separate, explicit
correction flow; there is none in this slice. The same actor can replay the
original void after the drawer closes. A changed command or unauthorized
actor cannot overwrite it. Void and payment serialize under the drawer lock.

Node 24 with the repository tsx loader: 36 focused tests, zero failures or
skips, including two actual PostgreSQL 16.16 fixtures, signed-in manager void,
cross-tenant denial, partial-cash refusal, a cash-vs-void race and original
receipt/close regression. Root `database-release.ts --apply` twice and
`--verify-current` passed at v75 on the isolated prior-v74 database. API
typecheck, zero-warning lint of changed TypeScript and diff whitespace passed.
Do not downgrade to a build that can accept payment on a voided order;
stop register writes and deploy a compatible fix without removing data.
No production build, publish, mobile workflow, or cash movements yet.

## Cash movements checkpoint

Additive release 76 records pay-ins, pay-outs and safe drops per drawer with
a reason, actor, timestamp and retry reference. The operation determines the
sign of the amount; the client sends positive cents only. The drawer lock
serializes payment, movement and close, rejects an overdraft or a new entry
after close, and preserves exact replay for the same authorized actor.
Only the assigned cashier or an authorized manager can read the journal.
It does not disclose a proposed expected count.

Existing close figures and the v74 constraint remain unchanged in storage.
The new immutable movement-net field defaults to zero for old records; the
posted summary adds the net to the original expected amount and subtracts it
from the original variance. A previous build unaware of the journal cannot
reconcile a drawer that used it; suspend register writes before rollback to
such a build and retain all data. Tenant hard-delete includes the journal
without affecting an identical drawer or movement reference in another tenant.

Node 24/tsx with disposable PostgreSQL 16.16: 36 focused tests, no failures
or skips, including same-reference replay, cross-tenant refusal, overspend,
and concurrent movement vs close. Known result: $50 float, $5.67 applied
cash, +$10 pay-in, -$25 drop, -$0.50 pay-out, $40.17 expected and $55.50
counted. Apply/reapply and read-only v76/76 passed on the isolated prior-v75
database. API typecheck, changed-file lint and whitespace checks passed.
No published feature or interactive register acceptance.

## Mobile register checkpoint

The Food Truck workspace now opens an actual Register desk without changing
the earlier run sheet. The desk loads assigned stations and the active menu
through the same-origin module API. It renders favorite items first,
validates variant/modifier choices, opens the assigned drawer, stores held
tickets on the server, and accepts cash against the authoritative price.
Registers are cash-only and online in this slice. The receipt is read from
the immutable server record and can be retrieved or downloaded as text.
Cashier actions also include an unpaid-ticket void, pay-in/out/drop and a
blind count that displays expected cash only after confirmation.

If a cash write response is lost, this tab stores only the tenant/drawer
scoped order and cash command, never a credential or customer note. The desk
suppresses the next cash prompt until the original operation is recovered.
A lost closing response likewise pauses further register actions while the
original count is retried in the open desk. In-progress cart edits before
Hold, drawer-close recovery across a browser restart, and manager layout
editing are not implemented.

Verification: 4 Chromium phone/desktop component tests, 1 Chromium
390px signed-in browser against actual Fastify + disposable PostgreSQL 16.16,
and 36 focused API/database checks passed, zero failures/skips. The module
cookie was real but synthetic and the browser used the shipped workspace
component in a local test shell rather than the full deployed Next route.
The browser let the $5 final tender commit, dropped its response, reloaded,
proved the payment prompt stayed hidden, and posted only the original
reference to recover the same receipt and $1.33 change. Its two tender rows
and one listed receipt remained unchanged. After a $20 drop, the closing
count of $35.50 settled against $35.67 expected, even after dropping the
closing response and retrying the same count. Scoped ESLint and both package
typechecks passed. No new migration beyond v76; no production build, push,
merge, deployment or whole-phase completion claimed.

To reproduce locally, start an authorized disposable PostgreSQL environment,
then run the normal targeted Playwright config for
`e2e/food-register-postgres-browser.spec.ts` and
`e2e/food-pet-daily-workflows.spec.ts`. The browser suite seeds and removes its
own synthetic tenant and server. The next slices are a manager station/menu
editor and safe favorite publishing, receipt search and pagination, exact-host
production-build browser acceptance, and then remaining approved features in
order. Do not represent the existing test menu setup as the manager UI.

## Manager station and menu checkpoint

Authorized managers can create stations and select an eligible cashier from
the organization. The roster uses the central module entitlement decision,
returns only names and IDs for eligible accounts, and does not grant a role.
Station creation rechecks both module write entitlement and active
membership. Actual register requests still require the normal session,
role and object checks. See the earlier receipt and drawer sections.

The station editor builds another immutable menu revision with item variants,
allergy notes, modifier rules, and reordered favorite tiles. It can publish
now or schedule a future activation. Manager UI requests include the active
base revision (or explicitly no base); a stale draft gets a conflict instead
of quietly replacing someone else's active menu. Retrying the same revision
does not create another. Scheduling UI does not yet list or cancel future
revisions. Existing ticket quotes do not change on publish.

On actual local Fastify plus disposable PostgreSQL 16.16 at phone width,
manager created a second station from the roster and published a $6.00 Taco
revision with a $2.00 Sweet Tea favorite moved to the first tile. A held
$5.67 ticket retained its original tax and amount, reloaded, recovered the
same receipt after lost cash response, and reached blind close. The API
rejects a nonmanager roster read, assignment of a view-only member or a
foreign user, and stale menu publication. Focused API/database tests:
36 passed, zero failed/skipped. Chromium: 4 component plus 1 signed-in
database-backed browser test passed. API/web typecheck, scoped lint and
diff check passed. Still a fixture shell, not the compiled Next/SSO host.
No new migration beyond v76, no push, production build or deployment.

Next: authorized receipt search and shift history, drawer audit for managers,
then exercise the compiled operator workspace and production readiness
against disposable data. Keep card/offline and Kitchen phase evidence separate.

## Closed shifts and station receipt lookup

The register can find an original receipt by exact full receipt ID or ticket
ID after a reload or drawer change, without asking the cashier to remember the
old drawer. The original quote and tender details are reused; lookup never
issues a new receipt. Access is limited to the historical drawer's cashier or
a register manager in the same tenant and station. Ambiguous order references
return unavailable rather than choosing a sale.

Closed shift history lists 25 records per page with a scope-checked cursor.
It reads the immutable closing count, shortage or overage; no open drawer
totals are included. Tests cover the authorized cashier and manager, unknown
or open history cursor, coworker, another station, and foreign tenant.
A signed-in 390px browser against a disposable PostgreSQL database reloads
after closing, sees $35.50 counted against $35.67 expected, and finds the
same $5.67 original receipt. This does not establish compiled exact-host SSO
or production readiness. No schema change.

## Compiled exact-host cash-shift proof

Use the existing production build, unified runtime and exact-host TLS proxy on
an isolated, loopback disposable PostgreSQL database. Enable
`OPERATOROS_V2_SUBSCRIPTION_ACCESS=1` for the disposable database apply and
runtime so the managed native catalog is launchable; do not change live
flags. Use the core deployment settings from the release workflow with
disposable secrets only, and strip all outbound provider credentials. With
`E2E_PRODUCTION_HOSTS=1`, run
`corepack pnpm --dir apps/web exec playwright test e2e/food-register-exact-host.spec.ts`
against the existing local proxy. The checked-in browser config maps canonical
hosts to loopback; the test must not be run through the deployed config.

With compiled commit `7f1d9b522e5aa1a424bbb3c5f6f03bf897f0c015`, build
`a531d3fc611e284a7a65af26` and local runtime DB release 76/76, the test
used the browser's real S256 login, host-only secure cookie, and the actual
Workspace Food Truck tile at 390px. It opened the drawer, held a $2.50 ticket,
recorded cash, closed with $12.50 counted and $12.50 expected, reloaded and
found the same receipt in shift history without another sign-in. It used the
standard Next/Fastify processes, not an injected session or component stub.
One focused case passed. This tests compiled local artifacts; the full
release suite, production schema review, publication, cards and offline
register are not established by this test.

## Manager closed-shift cash movement audit

On a closed shift, managers can review each immutable pay-in, pay-out or safe
drop, its amount, reason, timestamp and recorded actor. The display name is
resolved only from current membership of the same tenant; historical actor
identity is not rewritten. The station, drawer, tenant, close snapshot,
manager entitlement and cursor are validated before returning a bounded page.
This is read-only: it cannot alter cash postings or reveal an active drawer's
expected cash. No database migration.


## Paid kitchen routing checkpoint

- The optional prep lane is a versioned menu-item setting. No-routing items and legacy quote snapshots do not queue work. New register orders pin routing at quote creation; changes to a menu affect only new orders.
- Paid cash, receipt, and two lane snapshots share one database transaction. Only item and variant names, quantity, modifier names, and menu allergy notes enter a prep snapshot. Partial cash or voids have no kitchen tickets. A failed queue insert rolls back the final tender and allows retry of the original reference.
- V77 appends one scoped queue table, not a rewrite. Existing tenant deletion removes queue rows before their referenced orders and drawers. Rollback must preserve new records: restore to a new database and switch traffic only after reviewing and reconciling the payment journal.
- Synthetic PostgreSQL 16.16: root `--apply` twice and `--verify-current`; the 36-test focused suite covered signed-in assignment and cash, two-lane routing despite a menu revision, a deliberately failed queue write, identical concurrent final replay, legacy/unrouted payments, and neighbor-tenant preservation during deletion. No production data, published dashboard or tablet evidence.


## Kitchen lane access checkpoint

- Managers see both prep lanes and can grant or remove one current employee per lane. An assigned employee uses Kitchen separately from Register and cannot read the other lane, manage staff, or see cash or customer notes. The screen polls the selected page, clears tickets on denied/unavailable reads, and can paginate the queue without changing the station's work.
- Assignments use the original current tenant membership row, a monotone revision and a scoped command reference. Concurrent replacements cannot overwrite a newer assignment; a same-command retry returns its original result only while it is still the current change. Removed membership clears the binding; rejoining does not re-enable it. Queue reads use current module authority and independently constrain the tenant, station and lane. Tenant deletion removes assignments before referenced station rows.
- The additive v78 step is unseeded. Isolated PostgreSQL 16.16 apply/reapply and read-only 78/78 verify, with focused signed-in tests covering assignment replay, changes, role downgrade, membership replacement, tenant separation and hard-delete. Nothing here completes, archives, or auto-marks paid kitchen tickets. Ready/recall, menu availability, offline cashier and production deployment remain separate.


## Kitchen ready and recall checkpoint

- Paid tickets start active. Assigned staff or a station manager can mark one ready, then recall it. The queue keeps original routing, line details and enqueue time. Pagination anchors must belong to the same station, lane and current queue state.
- V79 appends ticket revision/completion fields and an append-only action receipt table. A station lock serializes role assignment and prep updates; a live role/lane check precedes any ticket or receipt lookup. An exact command by the same authorized actor returns its original receipt without changing a subsequent state. New or altered commands cannot overwrite a stale revision. Prep actions never update cash, receipts or order totals.
- Isolated PostgreSQL apply/reapply and v79/79 verification passed. The focused API and release suite covered concurrent retries, unchanged original quotes and prep lines, ready and recall, two immutable action records, authorization denial, and tenant deletion. No customer notifications or production changes are implied by marking a ticket ready.

## Register item availability checkpoint

- A manager marks a stable menu item sold out or restocked for one register. This does not edit price, modifiers, planned menu activation, quantity stock or another register. An append-only, station-scoped v80 record keeps the actor, time, menu revision and resulting status. Exact replay returns its original result; stale commands are refused.
- Cashiers see disabled sold-out tiles. An unavailable draft must be corrected before it can become a new ticket; an obsolete menu draft must be rebuilt against current terms. The server checks new admissions under the same station lock as availability writes. Existing accepted tickets, pending tenders and original receipts retain the exact accepted quote and kitchen routing.
- The root release is additive and verified before serving. Tenant hard-delete includes the new rows before their referenced menus. Do not remove the table to roll back: restore to a separate verified database only after reconciling recorded register actions. No production migration, online menu sync, stock deduction, cards, or offline checkout is implied.

## Offline drawer isolation checkpoint

- The v81 database step adds an unresolved-grant ledger. Enrollment is internal only and requires a disposable loopback database verified against the bound pool and actual connection, one synthetic tenant, the current assigned cashier with write access, and P-256 proof over the exact actor/tenant/drawer/menu/grant/device binding. It takes the same drawer and station locks as normal admission. A held or partially paid online ticket prevents enrollment; voided and settled tickets do not. A grant pins the active menu revision and sold-out IDs and has a limited capture window.
- An unresolved grant blocks new online orders, drawer close, cash movements and station availability writes. Exact accepted replays still work. An expired grant is still unresolved; time alone never declares cash accounted for. Multiple devices cannot replace an open grant. This checkpoint has no enrollment/sync HTTP route, user-facing offline controls, or offline settlement. A future signed reconciliation must write exact-cent cash, one receipt and routed prep in one transaction before releasing the guard.
- This additive step does not modify existing rows. Never remove grants manually to resume a drawer. Before any approved production roll-forward or restore, preserve and reconcile both device and server journals. Tenant deletion removes grants before their referenced drawers and menus.
