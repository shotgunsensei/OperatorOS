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
