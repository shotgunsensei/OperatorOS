# Pet household boundary (dormant)
The API registrar and 390px projection renderer are deliberately not mounted.
A workspace Viewer is not a dedicated customer identity, and can retain generic
workspace surfaces even with an explicit deny on the Pet module. Do not ask a
customer to join a workspace to try this feature.

The staged registrar uses existing platform authentication and active tenant
membership. A normal tenant manager can bind an already-authenticated Viewer
only when that account has an existing explicit deny for the generic Pet
module. The registrar creates no account, invite, role, entitlement or module
grant. One active binding per account and tenant links precisely one household.
Revocation keeps its history. Link, revoke and projected reads use the same
tenant/module lock. The general Pet registry does not recognize link records.

The projection derives the household from the authenticated account and
server-side active binding. No URL or request selects a different household.
It returns only pet display name, date, local appointment time and coarse
status. It does not return notes, location, staff identity, owner contact
data, IDs, payment/card data, invoices or owner-portal credentials. It does
not accept change requests.

Before mounting this or extending it, prove customer authentication cannot
inherit unrelated tenant/workspace access, obtain approval for the actual
customer identity lifecycle, and verify hosted signed route/session behavior
as well as explicit revoke and cross-household denial. The signed integration
fixture mounts the registrar only in a disposable Fastify server; browser
proof separately renders synthetic approved output with no API calls.

## Default-off non-member parent pilot

The separate `registerPetParentPilotRoutes` registrar is disabled unless a
fixture explicitly passes `{syntheticPilot:true}`. The web entry is also
unmounted. This is not a live customer portal and creates no login, contact,
invite, role, module grant, outbound link or customer token. Do not mount it by
reusing the ordinary Pet/tenant shell.

A tenant manager must confirm the existing opaque platform user ID and the
exact completed visit, version and household. The target must be an active,
ordinary platform user without membership in the business tenant or generic Pet
access. This is different from the earlier staged Viewer projection above.
An account has at most one active pilot grant across tenants. The signed parent
only sees admission status until explicitly accepting this one-report scope;
there is no URL-selected household, report, or tenant. A read resolves the grant
again and returns only pet display name, local service date, an allowed care
outcome and the report's previously designated owner summary. It does not
include homework, employee identity, locations, notes, payment information,
identifiers or customer-contact information. Every read checks active status
and unchanged exact report fingerprint. A manager can retrieve the current
version and revoke the grant; the next recheck fails without a fallback.
Responses are private/no-store. The browser keeps the released report in
memory only and clears it before rechecking.

HOA draft #151 demonstrates why a tenant Viewer by itself is not a safe
customer boundary: durable portal-only state is enforced across shared
tenant-auth/control-plane/search/legacy surfaces rather than only in the
resident screen. This pilot avoids granting a Viewer or membership at all.
It does not claim subsequent central role changes are globally prevented;
a new independent tenant membership immediately denies the dedicated pilot
but can have its usual workspace effects. Production still needs reviewed
customer identity lifecycle and exact-host, cross-surface egress tests, not
just the synthetic no-membership tests. The ordinary Pet route denies these
nonmembers and cannot read/patch the pilot record type. No production
registrar or public/customer page is changed here.

## Manager-recorded same-day class drop-in
An authenticated Pet manager can confirm a present pet and a dated qualified worker from the group roster while an exact time-zoned published series occurrence is in progress. The database clock and pinned occurrence time provide the check-in window. Classes with only an unzoned local time, future/ended sessions, full rosters, or an active queued/held seat cannot take drop-ins. This deliberately leaves an ineligible front entry to the existing audited defer/review workflow, rather than skipping the queue. Current intake/eligibility, prerequisite attendance, worker membership/qualification/time-off and comparable household/worker schedule conflicts are checked again inside the tenant's enrollment lock. A legacy floating-time individual visit on the same business-local day can block a drop-in rather than assuming an unknown worker is free. Ordinary group classes do not configure a staff assignment; only explicit class drop-in worker evidence is considered when comparing class staffing.

One immutable manager-only receipt and one attended seat commit together. Repeating the same actor's exact class, pet, date and qualification reopens the original receipt; changing terms does not claim another seat. No package credit, checkout, payment, notice, portal admission, or external contact is performed. The public/owner pilot remains unmounted.

## Private service eligibility queue
Managers explicitly scan one, seven, or thirty calendar dates for already booked visits. The server compares the visit date to the same dated eligibility and latest intake evidence used by booking/check-in. Missing explicit records are a review item, not a new automatic restriction. A manager may record follow-up required, or expiry monitoring only where recorded clearance is still valid on the visit date. The audit receipt binds the exact booking version and server-derived proof; changed evidence requires a new review. An earlier receipt remains immutable and does not suppress the new issue. No notice is sent, visit is moved, or existing clearance is modified. A scan above 80 bookings shows no partial result and asks for a shorter window. No private notes, contact information or original intake content are returned by the queue.

## Dormant alternate-time request pilot
A second explicit manager release names one already-booked visit and exact version in the same household as the signed, admitted nonmember grant. The parent cannot submit a booking ID, choose a household, see schedules or worker availability, or elect to change the visit directly. The dedicated phone view asks for a preferred civil date and broad morning/afternoon/evening/any window, requires acknowledgment, and shows only pending/reviewed. Managers have a paginated private queue and can record follow-up required or declined against the exact request and still-current booking/release. Revocation, membership drift, changed booking version, or mismatched scope denies parent reads/submits and further review; the manager history is retained. One request per release, exact retries are idempotent, and conflicting terms cannot rewrite it. It does not create accounts, change bookings, move money, or contact anyone.

The API remains inside the explicit synthetic-only registrar. The report UI only includes this staged booking component when a separate synthetic prop is enabled; no hosted parent route, proxy exception, account lifecycle, or generic workspace navigation was added. Manager queue/release/review currently has signed API proof, not production staff navigation or a hosted manager UI. Do not invite customers until hosted account lifecycle and cross-workspace egress checks establish isolation.
