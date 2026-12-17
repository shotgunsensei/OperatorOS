# Food Truck offline screen: internal shell checkpoint

The same-origin test screen is `/food-register-offline/index.html`. It is
only a public static screen. It does not arm a drawer, expose a cashier
journal, or enable taking payment. There is no Workspace link or customer
checkout in this checkpoint.

The worker's registration cannot cover the rest of Workspace. Its cache
contains exactly the three public shell files identified in the worker.
Installation requires the expected content type, byte length and SHA-256
for every file. No credentials go into those downloads. Incomplete or
changed responses do not qualify. Requests for API data, authenticated
pages, arbitrary paths, queries, and non-GET requests are not handled by
the worker. Readiness is distinct from being controlled: the exact
controlling script rechecks its current release's complete cache.

For a shell update, bump the HTML's `data-register-shell` and the worker's
`VERSION`, then update the byte lengths and SHA-256 pins in `sw.js` after
editing the final files. Preserve LF bytes. Do not delete older caches to
force activation. No `skipWaiting` shortcut. Prove a cold install and
offline reopen, wrong/missing assets, exact scope, and readiness loss after
eviction before connecting cashier controls.

Browser readiness is not a guarantee that storage cannot be cleared or
evicted later. Before any cash is accepted, test durable handoff recording
for the specific assigned drawer and keep a human recovery path for money
physically accepted but not durably recorded. The opening pilot supports one
offline session per drawer. The same browser that created the unresolved
journal must reconcile it; an empty browser is not an empty drawer.

The disposable server enforces one offline enrollment per drawer, even after
reconciliation and from a fresh launcher. Reconciliation releases the hold
for normal online work and closing; it does not re-arm the old drawer.
Exact signed cash retries still return the original receipt after close.
A new assigned drawer can enroll independently. No schema change is needed.

Before a physical cash pilot, verify persistent browser storage when reopening
the intended launcher. If unavailable or denied, that launcher stays
online-only. Persistence does not guard against manual clearing, device loss,
or reinstallation. Missing local data must never clear an outstanding server
hold or invite another collection.

The journal must persist the exact sale as a pending handoff before the
cashier can be instructed to collect. Only the first confirmed marker write
can return permission to collect. A retry or reopen with a pending marker
means cash may already have changed hands: do not collect again or seal the
batch. If an attended count confirms cash was received, recording the same
sale atomically stores it and clears the marker, even after the grant expires.
A failed final write leaves the marker intact. There is no automatic
cancellation or assumption of payment, and no cashier-facing UI in this slice.

The synthetic enrollment response now includes the authoritative immutable menu
definition and its assigned station. The journal pins that snapshot and the
grant's sold-out list for this drawer, not a later menu fetch. It rejects
missing menus, a different station, or changes to a confirmed snapshot. The
server and journal use the same bounded integer-cent quote implementation,
including variants, required modifiers, tax and tips. The journal checks the
total before offering to collect; the server still computes it independently
from its own stored menu when syncing. Nothing from the grant is stored in
the public shell cache. No database migration or live cashier feature is
introduced here.

## Disposable cashier view (shell version 2)

The signed-in Workspace offers the launcher only when the assigned open
drawer passes the server's disposable setup read. The handoff contains
short-lived tab-local identifiers, not credentials. Enrollment still checks
the authoritative scope before an offline journal can offer collection.
The cashier view is explicitly marked for disposable test cash. Cash from
actual customers is not eligible. It never claims to have sent prep to the
kitchen while disconnected. The paid cash records and original receipts
still settle via a manually confirmed sync with the current signed-in user.

The build generates `pilot.js` from its checked-in TypeScript, verifies
the worker pins for all four public assets, and writes the bundle only
after verification. To refresh intentional source changes, run
`node scripts/build-food-offline-pilot.mjs --refresh-pins` and then the
production build and browser suite. A normal build does not rewrite pins.
Increment the shell version when changing cache compatibility. Do not
commit generated bundles, authenticated response data, or journal contents.

## Shell version 6: confirm the current test-cash total

Changing the item, size, quantity or options clears the old quote. Before
offering collection, the cashier view checks the current pinned quote and
explains how much tender is missing. An invalid or short amount does not
start a handoff or write an order. The existing signed journal still owns the
final amount check and the original payment survives a lost sync response.
Version 6 uses a separate verified cache; it does not change the journal
format, enable real cash, or remove previous cached assets.

### v5 → v6 upgrade rehearsal (2026-12-17 UTC)

The exact v5 pinned assets were reconstructed from
`655b5ff75f2d87f75a55493058588513170feb65`, and the v6 shell and signed
server from `c548513b23884d2c89a21bacdf64c7c20fc84243` (build
`69a1eb9e0cb631520a125a14`). Both builds verified the checked-in pins.
The generated pilot bundle SHA-256 values were
`45fda9807eee866ba0ce040b800364afd95ecf77282a0d6dd17454b9e67e1b1c` (v5)
and `54b963d0aea6b513c251123504cfbf65139f0e3d6bb44154fbe1aafabed29294` (v6).

A 390px Chromium browser used the canonical hostnames mapped to a
loopback TLS gateway, a signed synthetic cashier, and disposable
PostgreSQL. The adapted sealed-sync browser test did this in one profile:

1. Enrolled the assigned synthetic drawer in v5 and saved one $2.50
   test order with $3.00 tender, while offline. There was no server order yet.
2. Served the verified v6 assets and requested a worker update. The new
   worker waited while the v5 cashier tab still showed the original order.
3. Closed that tab so the worker could activate normally. Reopened v6
   while offline and verified the same selected drawer, grant, and order.
4. Reconnected. The server committed the original batch, then the test
   dropped the response. The browser blocked another collection, retried
   exactly the original payload after explicit action, showed the same
   receipt, and produced one cash posting and one kitchen ticket.

Result: 1/1 passed. No cache clearing, forced activation, physical device,
real till or live service was involved. This is version-specific
rehearsal evidence, separate from the normal hosted release gate. It
does not authorize a production cash pilot.
