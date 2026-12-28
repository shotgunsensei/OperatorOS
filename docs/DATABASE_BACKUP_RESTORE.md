# OperatorOS database backup and restore runbook

OperatorOS and its consolidated modules share one PostgreSQL authority. A
backup protects identity, tenant membership, entitlements, billing state,
audit history, SSO replay state, and module workflows together. Never back up,
restore, or migrate one active module schema independently in production.

## Policy

- Use provider-managed encrypted backups plus scheduled logical backups.
- Initial operating targets are RPO 24 hours and RTO 4 hours; tighten them
  before paid SLA commitments.
- Retain daily backups for 30 days and monthly backups for 12 months, subject
  to approved customer and legal retention policy.
- Encrypt exports, restrict restore authority, audit every backup/restore, and
  never place database URLs, dumps, credentials, tokens, or customer data in
  Git or public object storage.
- Rehearse restore into an isolated non-production database at least quarterly
  and before any high-risk release.
- Production backup, release apply, traffic switch, and restore are separate
  human-authorized operations.

## Supported database release

OperatorOS exposes one root release contract:

```powershell
corepack pnpm db:plan
$env:OPERATOROS_DATABASE_RELEASE_MODE='apply'
corepack pnpm db:apply
Remove-Item Env:OPERATOROS_DATABASE_RELEASE_MODE
corepack pnpm db:verify
```

`db:plan` is read-only and prints the exact candidate's ordered step identifiers without secrets
or a database connection. `db:apply` requires `DATABASE_URL` and the exact
release mode and holds a dedicated PostgreSQL advisory lock through final
verification. Run it only as a reviewed one-shot release operation after the
backup gate. `db:verify` is read-only. The production Autoscale supervisor runs
the compiled verification path on every wake and never owns apply authority;
its serving environment must leave `OPERATOROS_DATABASE_RELEASE_MODE` unset.

The release is idempotent and additive. Do not run imported child migrations,
`drizzle-kit push`, or an ad hoc SQL directory against OperatorOS. There is no
supported destructive down migration. Rollback means restore into a new
database and switch traffic after validation.

### v134 → v137 held candidate (December 26, 2026)

**Status: disposable migration proof passed; production apply and recovery are
not authorized or proven.** Last verified live #795 is v134 (signed merge
`8e244878dc20a8607eae76ce5e865bfdcd4d24f4`, tree
`3a4a26aa0e6787a467a76a20b0a86e882be876ec`). The held #807 candidate is
`7ce6862a9ff021fb3428d05c2e167070d75dd522`, tree
`54aea8d011f93bb0b6c6d0fb2e3de6f5ad22c196`. Keep the v134-compatible
#805 testing candidate (signed merge
`2c327608375b9e2c9f693e8c834fedd7b7b1a45d`) separate from migration authority.
Revalidate actual current revisions and the production database before cutover.

The exact real release CLI was exercised using two freshly created synthetic
databases on a uniquely owned loopback PostgreSQL 16.16 Windows cluster.
Exact source checkouts were used for both revisions; the package/lockfile and
internal package source were identical to the already installed dependency
checkout. Node 24.19.0 was used locally. This is local disposable evidence,
not a claim of a hosted CI run or a production restore.

- The v134 and v137 plans were read without a database and compared; all 134
  step identifiers/kinds were an exact ordered prefix (SHA-256
  `6f2a8f7d4be3b45a710ba1dc809dfe91834d8db79f639d323e4e85df636124fb`).
  The only appended steps were `church_private_care_pilot`,
  `church_giving_aggregate_ledger_pilot`, and
  `food_catering_witnessed_acceptance`, all DDL.
- The first fixture exposed an important limitation: after an actual v134
  apply/verify, a deliberately incomplete synthetic subscription with a null
  tenant_id was inserted. The v137 verifier correctly rejected the unmigrated
  database, apply/verify passed, but the pre-existing idempotent
  `backfillPersonalTenants` step filled that subscription's tenant_id with its
  owner's personal tenant. All other selected rows matched. This is expected
  historical repair behavior, not new v137 DDL, and means the root apply is
  **not guaranteed to leave every pre-existing field byte-identical**.
  Before any authorized cutover, count eligible null tenant_id rows in the
  existing user-owned billing, add-on subscriptions, entitlement overrides,
  billing events, admin audit logs and other historical backfill scopes.
  Reconcile the intended tenant ownership and permitted aggregate changes;
  never export customer identifiers in the release ledger.
- The second, fully populated v134-consistent fixture included 12 selected
  authority, membership, billing, business, catering inquiry and quote rows
  across two tenants. v134 apply/verify succeeded, new verifier rejected the old
  schema, v137 apply/verify and reapply/reverify succeeded. Selected full-row
  snapshots were byte-identical before/after/reapply (SHA-256
  `3619ddb4845be6909320c189924285456cdb97264bbe04b217b5bdcc71bb5b9b`).
  Eight new care/giving/witness tables remained empty. Creating a policy inside
  a rolled-back transaction verified both activation and purge default false;
  the actual candidate runtime returned no care keyring or enabled policy,
  had no purge-worker flag, and did not mount giving routes. No admin/demo
  credentials, external provider activation, real people or transactions.
- Same-database rollback **verifier** evidence: exact previous v134 verifier
  succeeded with the migrated v137 database, an additional synthetic customer
  row accepted after upgrade was byte-identical across that verifier, and the
  v137 verifier passed again. Post-upgrade row SHA-256
  `12d819f22c23c84c0b0e3faabfe1a85151975acf37c9222ad4b462293dd1af21`.
  The exact old compiled application runtime/host smoke was not rehearsed
  against v137; the earlier v136 hosted runtime proof below does not cover
  v137 or current production. This is not a whole-platform restore test.

The production cutover checklist below remains mandatory. Provider PITR's
confirmed seven-day retention is a recovery option, not a restore proof or
evidence of an independently verified whole-platform archive. Obtain separate
owner approval of the exact release/DB operation, dated recoverable backup
and isolated recovery/rollback evidence, retain accepted writes, and hold
the migration if actual evidence is missing. No production data was read,
copied, applied, restored, or changed in this rehearsal.

### v134 → v136 Church pilots: previous candidate (December 24, 2026)

**Status: not authorized for production application.** At that rehearsal, the verified production
release was #772 on database v134. v135 adds the encrypted private-care pilot
and v136 adds aggregate giving; both remain disabled by default. No real keys,
recipients, finance grants, sends, or payment activation are part of this
migration. Verify the actual live revision and database before the change.

Exact disposable evidence:
- [v136 rehearsal 51459944199](https://github.com/shotgunsensei/OperatorOS/actions/runs/51459944199):
  v134 apply/verify, v136 rejected the old contract before upgrade, v136 applied
  and reverified twice, eight synthetic records preserved, seven new pilot
  tables empty.
- [Same-database application rollback 51480774624](https://github.com/shotgunsensei/OperatorOS/actions/runs/51480774624):
  exact previously-live #772 compiled runtime and v134 verifier became ready
  against migrated disposable v136; committed synthetic post-upgrade customer
  record unchanged. This does not prove production recovery, every workflow,
  or compatibility if a pilot is subsequently activated or its encryption
  keys rotated. Do not restore an older snapshot merely to roll back code.

**Production cutover checklist (separate approved maintenance operation)**

1. Confirm the intended exact qualified candidate, production versus development
   database identity without printing connection strings, explicit authorization,
   and current rollback evidence. Keep automatic schema copying/changes off.
   Replit's migration diff does not cover all functions, triggers, grants and
   procedures; root apply/verify remains authoritative.
2. Confirm an actual dated recoverable provider backup/PITR point in the
   production database settings. [Replit recovery documentation](https://docs.replit.com/features/data-and-storage/data-recovery)
   distinguishes history inspection from live replacement: a restore replaces
   current data and cannot be moved forward through PITR. Scheduled backup
   creation is daily, not an immediate backup button; enabling the schedule
   alone is not a verified backup. The 7-day plan retention is shorter than
   OperatorOS's 30-day requirement; maintain a separately authorized encrypted
   logical-backup policy.
3. Verify a whole-platform encrypted logical archive and isolated recovery
   target, with independent schema and aggregate reconciliation. Replit documents
   [whole database Shell export](https://docs.replit.com/features/data-and-storage/work-with-your-data#export-from-the-shell).
   Do not follow the plaintext repository-file example for this application:
   use the exact owner-approved secure connection, a custom-format dump
   streamed directly to encryption, an approved private storage destination
   outside source/history, a restricted key, and an isolated non-production
   restore. Never enter a production URL or decrypted archive in chat,
   revision control, CI, shared preview, or a provider ticket. Retain only
   backup identifier/timestamp, encrypted archive SHA-256, aggregate verification,
   and restore result in the release ledger. The restored target must not
   accept production traffic, send email/text, or call payment/AI providers.
   A paid preview deploy is not automatically authorized by the one-publish
   rule; if a separate service, charge, or data-sharing change is required,
   get specific approval. Never use the live restore button as a rehearsal.
4. Before applying, record the confirmed backup recovery point and accepted-write
   continuity plan. Reconcile selected aggregate authority, billing, webhook and
   workflow records, not customer identifiers. Use the exact root apply once
   against the explicitly selected database(s), unset apply mode, and verify
   the new schema independently. The approved app-only rollback must preserve
   accepted writes; do not switch to a stale snapshot. A destructive or uncertain
   diff, missing backup/isolated restore proof, or changed schema candidate
   requires holding the migration. Keep v134-compatible test release available
   instead of forcing an unapproved upgrade.
5. Verify post-cutover exact release/build and both canonical host readiness,
   no provider/pilot activation, documented rollback and reconciliation. A
   production data restore or traffic switch is independently authorized,
   never part of rehearsal. Retain the prior recovered data if an incident
   requires reconciliation.

### Historical release v67 OutCall resource accounting

The October27 local quality/Workspace candidate is v68/68, ending in
`tool_purchase_ledger`. Verify the exact release manifest for any later
candidate; this historical v67 subsection is not current promotion authority.

The manifest appends `outcall_resource_tables` after unchanged v66. Two additive
tables store account approvals and tenant/actor/call reservations with constraints
and indexes. No approval, allowance, provider credential or migration backfill is
seeded. Clean apply/reapply/verify and populated v66 upgrade/reapply/verify pass
only on task-owned disposable loopback PostgreSQL; selected synthetic authority,
profile and call snapshots remain unchanged and approval count is zero.

Production target reconciliation, recoverable whole-platform backup/restore and
specific apply approval remain required. Use the root ordered apply and independent
verification to require v67/67 on each selected deployment database. Keep automatic
database copy/apply off and routine serving verify-only. Preserve reservations and
unknown monetary holds during rollback; v65/v66 application compatibility cannot
be assumed. Restore into a new database and authorize traffic switching separately.
Exact configuration, operator approval, accounting limits and rehearsal evidence:
[OutCall v67 ledger](outcall/RESOURCE_CONTROLS_V67_2026-10-14.md).

### Release v66 shared AI budgets (preserved preceding candidate)

The manifest appends only `shared_ai_budget_tables` after the existing v65 steps.
Tenant/module budget policies and actor-bound request reservations are additive.
Policies default disabled with zero monetary limits; the release inserts no
positive policy, request, customer backfill or provider credentials. PR117 and
landing/pricing add no migration. The conflicting PR114 research v66 is excluded.
Rehearse real populated v65 apply, v66 upgrade and repeat apply on a fresh
disposable database, checking unchanged authority/billing/work/usage snapshots.

Before publication, verify an approved recoverable backup and independently
apply/verify v66/66 on each explicitly selected development and production
database through the supported root operation. Keep automatic Replit database
copy/apply off, reject destructive diffs, and leave apply authority unset in the
serving environment. A v65-only app rejects a v66 ledger, so keep a reviewed
compatible v66 app/forward repair for application rollback. Data rollback uses
the separately authorized full restore into a new database; never drop budget
tables to force old application readiness. AI spending stays disabled through
publication. See [the coordinated sequence](COORDINATED_RELEASE_2026-10-07.md).

### Release v65 optional semantic search storage (previous candidate)

The candidate appends `techdeck_resolution_semantic_tables` after v64. It adds
tenant settings and revision-bound embeddings with portable PostgreSQL arrays.
No provider activation, incident backfill, extension install or customer-data
export occurs in the release. See the
[semantic search guide](techdeck/resolution-intelligence-semantic-search.md).
Read-only pgvector capability checks and an independently approved extension
setup are separate from ordinary schema release. Exact/text search remains
available without that extension. Back up and independently apply/verify v65/65
on both deployment databases before publishing this candidate. The previously
published v64 evidence below does not verify v65. Restore-to-new-database is the
rollback path; disabling semantic search is a non-destructive feature rollback.

### Release v64 Resolution Intelligence storage (previous release)

The manifest appends `techdeck_resolution_intelligence_tables`: 27 tenant-owned
tables with source-revision constraints, immutable raw evidence, typed relationships
and search projections. No source fixture or customer data is automatically imported.
Review the [data model](techdeck/resolution-intelligence-data-model.md) and current
implementation evidence before separately backing up/applying development and
production. Both must verify **v64/64**, ending in that step, before publication.
The server's routine wake verifies only; it cannot upgrade a v63 database.

Table/index parity alone does not establish v64 readiness. The ordered release
also installs `tdri_preserve_raw_export()` and the enabled
`tdri_raw_export_immutable` trigger. The 2026-09-27 Replit publish copied 27
Resolution tables but left these objects absent in production while development
had them; startup correctly remained closed. Run the supported backed-up root
apply and independent verification for the selected production database, rather
than relying on Replit's generated schema diff. See the
[read-only deployment diagnosis](techdeck/resolution-intelligence-v64-deployment-diagnosis.md).
The subsequently authorized backed-up root apply and independent v64/64 passes
are recorded in [v64 recovery evidence](RELEASE_V64_EVIDENCE.md).

Keep the existing shared schema and new additive tables during an application
rollback. For data rollback restore the full approved pre-release backup to a new
database, reconcile and switch after authorization. Never drop just these tables
from a live shared database. Reject destructive schema-diff proposals in Replit.
The TradeFlowKit declarative tenant-key alignment in this source release matches
existing initialized constraints; it adds no separate migration or data rewrite.

### Historical release v63 shared customers and account security

The ordered manifest appends v62 `shared_customer_links` and v63
`auth_security_controls`. Back up both the explicitly selected production database
and Replit's separate development database before their respective supported
one-shot applies. Production traffic must be paused during its release operation.
Verify both databases at v63/63 before requesting Replit publication; a stale
development schema can cause Replit to propose dropping the newly added
production tables and columns. Cancel that proposal and converge development
through `db:apply`; do not approve the drops or overwrite production data.

Confirm the validated BrandForge tenant-composite shared customer foreign key,
the shared customer address/link columns, and the three account security tables
using the supported verifier. Reconcile users, tenants, memberships, module
grants, subscriptions, shared customers, brands, proof customers, and webhook
deliveries. Existing idempotent backfills can create a missing personal workspace
and its standard free-app grants; investigate and explain count changes rather
than assuming every aggregate must be unchanged.

Keep `OPERATOROS_DATABASE_RELEASE_MODE` out of the serving environment. Replit's
production-data copy must stay off. Require live readiness to identify the
reviewed merge, the new build, and v63/63 ending in `auth_security_controls`.
The additive schema may remain during an application rollback, but reverting
account code also removes its new security guarantees. A database rollback uses
the restore-to-new-database procedure, never ad hoc table or column deletion.

See [v63 publication evidence](RELEASE_V63_EVIDENCE.md) for this release's recovery,
reconciliation, CI, and live-verification records.

### Release v61 guided setup

Release v61 appends `callcommand_guided_setup` without changing the first 60
steps. It adds a tenant-owned purchase-intent table with composite foreign keys
to the existing CallCommand profile, flow, and channel tables. Back up the full
shared authority before applying, capture aggregate tenant/subscription/grant/
webhook counts, use the supported one-shot apply, and independently verify
v61/61 plus the three validated composite foreign keys. Reconcile aggregate
counts after apply; no existing business rows should be removed or replaced.

Do not copy development data over production or let a provider-generated schema
diff replace the ordered release authority. The published supervisor verifies
v61 and must not retain `OPERATOROS_DATABASE_RELEASE_MODE`. Retain purchase
intent and provider/billing ownership on rollback; do not drop the new ledger
or assume reverting code cancels an external subscription or phone number.

The clean disposable PostgreSQL rehearsal on 2026-09-10 passed apply, immediate
reapply, and independent current verification at v61/61. Production evidence
must be recorded separately in `CURRENT_RELEASE_GATE.md`.

Release v60 appends `forward_commerce_contract` after the v59 evaluation-trial
step. It adds the one-time `subscriptions.legacy_access_grandfathered_at`
cutover marker and the tenant-owned `tenant_application_subscriptions` billing
authority for one Application Stack per organization. The first application
marks only the active or trialing legacy subscription rows that exist at that
cutover; later applications do not grandfather rows created after the sale
model closed. The step also converges required columns, constraints, and
indexes before final release verification.

### Release v60 production promotion gate

Treat the database apply and application redeploy as one controlled maintenance
window even though they remain separately authorized actions. The currently
deployed v59 application can still expose legacy sale paths, while the v60
artifact refuses to serve against a v59 database. Before applying v60:

1. Verify the provider-managed backup/PITR point, capture its timestamp and
   identifier outside Git, and prove restore access. Capture pre-cutover counts
   for active/trialing legacy subscriptions, tenant module grants, Stripe
   customers/subscriptions, and failed or processing webhook deliveries.
2. Quiesce checkout, portal, webhook, subscription, entitlement, and other
   application writes using the approved Replit/provider maintenance controls.
   This repository does not define a magic maintenance-mode environment flag;
   do not invent one. Leave the window closed until the v60 artifact is ready.
3. From the exact reviewed release commit, run `corepack pnpm db:plan`, set
   `OPERATOROS_DATABASE_RELEASE_MODE=apply` only for the one-shot process, run
   `corepack pnpm db:apply`, unset the variable, and run
   `corepack pnpm db:verify`. Never place `DATABASE_URL` or command output that
   contains customer/provider identifiers in a ticket or Git.
4. Reconcile the number of grandfathered subscription rows to the captured
   active/trialing pre-cutover count. Confirm the new stack table and every v60
   constraint/index pass the supported verifier. Investigate any difference
   before opening traffic; do not repair it with ad hoc SQL.
5. Redeploy the same v60 source commit, then require public `/readyz` to report
   that exact commit/build and database release v60/60 ending in
   `forward_commerce_contract` before reopening writes. Run owner/admin/member
   access checks and Stripe test-mode checkout, signed-webhook, cancellation,
   retry, and portal acceptance before live catalog activation.

For a Replit Linux shell, the one-shot release commands are:

```bash
corepack pnpm db:plan
export OPERATOROS_DATABASE_RELEASE_MODE=apply
corepack pnpm db:apply
unset OPERATOROS_DATABASE_RELEASE_MODE
corepack pnpm db:verify
```

Do not roll an older application artifact onto a v60 database as a routine code
rollback. Older entitlement code does not understand the one-time legacy
marker or Application Stack rows. The safe rollback choices are to retain the
v60-compatible application while new sales remain closed, or restore the
verified pre-v60 backup into a new database, validate it, and deliberately
switch traffic. Preserve the failed database for investigation.

### Release v60 disposable rehearsal (2026-09-05)

On an empty isolated PostgreSQL 16 Docker database, `corepack pnpm db:plan`
reported all 60 ordered non-destructive entries with
`forward_commerce_contract` last in 798 ms. The supported root apply path then
completed and verified the clean release in 18,916 ms; an immediate idempotent
reapply completed in 2,907 ms; and a separate read-only `db:verify` confirmed
current v60/60 in 1,860 ms. The disposable database was removed after the run.
No production database, customer record, Stripe object, provider, or Replit
deployment was read or changed.

Release v59 appends `core_suite_trial_tables` after the v58 managed-number
provisioning step. It adds `users.email_verified_at`, hashed single-use email
verification tokens, and the durable once-per-email Core Suite evaluation
ledger. Before production apply, require a verified backup covering users,
sessions, tenants, memberships, entitlements, billing, platform audit, trial
identity fingerprints, and all module data. Backup evidence must never include
verification tokens, HMAC key material, email-provider secrets, or customer
records. After apply, reconcile the release state, verification-token and trial
constraints/indexes, and trial/audit counts before enabling self-service starts.

Disabling `OPERATOROS_SELF_SERVICE_TRIALS_ENABLED` stops new starts but retains
active promised windows. The additive table and column may remain during an
application rollback. Do not route trial-derived module sessions through an
older artifact that cannot cap them to the database end. Retain the v59
entitlement/session guards, disable new starts and wait for active windows to
end, or restore a pre-v59 backup into a new database and switch traffic after
validation.

### Release v59 disposable rehearsal (2026-09-01)

On an isolated PostgreSQL 16 Docker database, the supported root release path
applied and verified all 59 ordered non-destructive operations in 19,924 ms with
final step `core_suite_trial_tables`. An immediate second application verified
the same release in 2,189 ms. Focused runtime coverage proves the exact
168-hour window, once-used ledger, personal-tenant isolation, expiry, and paid
plan/add-on precedence. No production database was contacted or modified.

Release v56 appends `auth_mfa_tables` after the v55 invitation-consent step. It
adds encrypted TOTP enrollment state, one-way recovery-code hashes with
single-use timestamps, and short-lived single-use login challenges with bounded
failure attempts. Before production apply, require a verified backup covering
users, credentials, sessions, tenant membership, invitations, entitlements,
billing, platform audit, and all module data. Backup evidence and release logs
must never include MFA plaintext secrets, challenge tokens, recovery codes, or
encryption keys. The additive tables may remain during application rollback,
but users enrolled on v56 cannot complete MFA through a v55 application. Do not
route authentication traffic to v55 while any account requires MFA; either
retain the v56 auth implementation or restore and validate a pre-v56 database
in a new database before an authorized traffic switch.

### Release v56 disposable rehearsal (2026-08-26)

On an isolated PostgreSQL 16 Docker database, the supported root release path
clean-applied and verified all 56 ordered operations in 22,083 ms with final
step `auth_mfa_tables`. An immediate second application verified the same
release in 2,848 ms. The integration aggregate then passed 28/28 with no skips,
including tenant isolation and shared-platform controls. The disposable reset
first releases foreign-key and relation locks in bounded autocommit operations,
so a stock PostgreSQL server does not require a `max_locks_per_transaction`
exception merely to prepare the test database. No production database was
contacted or modified.

Release v55 appends `tenant_invitation_consent` after the v54 identity and
onboarding integrity step. It adds nullable `tenant_invites.declined_at`, a
constraint preventing the same invitation from being both accepted and
declined, and a partial index for pending invitations. Before production apply,
require a verified backup covering users, tenants, memberships, invitations,
sessions, entitlements, billing, and audit history; after apply reconcile
pending, accepted, and declined invitation counts. The additive objects may
remain during application rollback, but an unpatched v54 application ignores
`declined_at` and could accept a declined invite. Do not route invite traffic
to v54. Retain the v55 guards, disable invite accept/decline endpoints, or
restore and validate a pre-v55 database in a new database before switching
traffic.

Release v44 appends `callcommand_complete_product_tables` after the v43 Ninja
Launch Kit step. Before applying it, require a verified backup that covers
CallCommand channels, calls/consent/events, receptionist profiles, flow
versions/traces, live sessions, protected ingestion, automation rules,
tickets/leads/tasks, action/transfer logs, reports, and usage. Rollback remains
restore-and-switch; there is no destructive down migration.

Release v45 appends `ninjamation_complete_product_tables` after the v44
CallCommand step. Before applying it, require a verified backup that covers the
existing Ninjamation scripts, immutable versions, reviews, generations, and
downloads plus the new favorites, catalog provenance, synchronization run/item
ledger, deprecation state, ownership, and usage counters. Rollback remains
restore-and-switch; do not run child migrations or delete deprecated catalog
rows as a rollback substitute.

Release v46 appends `callcommand_msp_automation_fabric_tables` after the v45
Ninjamation step. Before applying it, require a verified backup that covers
the complete CallCommand v44 domain plus MSP settings, organization/contact
profiles, approved lines, SupportLinks, provider connections, call contexts
and events, local cases, BMS links/outbox, rate limits, policy decisions,
verification challenges, approvals/executions, device/directory mappings, and
reset sessions. Emergency application rollback retains these additive tables,
disables the MSP channel/integrations, and returns traffic to the prior
artifact. Do not drop v46 tables or treat schema deletion as rollback.

Release v54 appends `identity_onboarding_integrity` after the v53 tenant
messenger step. It snapshots the actor email on platform audit rows, backfills
existing rows, makes the live `admin_id` reference nullable, and changes that
foreign key to `ON DELETE SET NULL`. Before applying it, require a verified
backup covering users, tenants, memberships, invitations, sessions, billing,
entitlements, module/product data, and the complete audit ledger. Application
rollback retains the additive snapshot column and relaxed foreign key. A user
or tenant hard-delete performed after v54 cannot be undone by application
rollback; recovery requires restore into a new database, validation, and an
authorized traffic switch.

Release v53 appends `tenant_messenger_tables` after the v52 Torque Assist
reservation contract. Before applying it, require a verified backup covering
all identity, tenant-membership, session, entitlement, billing, module, and
workflow data. The new tables contain tenant-private conversations,
participants, message history, unread/mute/hide state, presence leases, and
body-free messenger audit events. Application rollback retains these additive
tables and returns traffic to the prior artifact. Do not drop v53 tables,
truncate history, or treat presence cleanup as a database rollback. Database
rollback remains restore into a new database, validate, and switch traffic.

### Release v55 disposable rehearsal (2026-08-20)

On an empty isolated PostgreSQL 16 Docker database, the supported root
`corepack pnpm db:apply` path completed and verified all 55 ordered operations
in 17,724 ms with final step `tenant_invitation_consent`. An immediate second
run verified the same release in 1,751 ms. Focused invitation/onboarding/email
acceptance passed 21/21, including pending, accepted, declined, exact-email,
membership, active-tenant, retry, and audit behavior. No production database
was contacted or modified.

### Release v54 disposable rehearsal (2026-08-18)

On an empty isolated PostgreSQL 16 Docker database, the supported root
`corepack pnpm db:apply` path completed and verified all 54 ordered operations
in 18,929 ms with final step `identity_onboarding_integrity`. A second run of
the same supported root command against the populated database verified all 54
steps in 1,963 ms, proving the v54 release path remains re-entrant. Focused
tests then created and reconciled synthetic same-business-domain invitations,
created an account directly from an opaque invite, cascaded member/module/
entitlement and personal-tenant/workspace/product dependents, retained audit
snapshots, and proved billing/company-ownership safeguards. The database and
container were disposable; no production database, customer data, provider,
deployment, or traffic was touched. Production still requires a fresh verified
backup, authorized v54 apply, reconciliation, deployed invitation/removal
acceptance, and a rollback decision.

### Phase 53 disposable release rehearsal (2026-08-16)

On an empty loopback PostgreSQL 16 database containing synthetic users only,
`corepack pnpm db:plan` reported contract v1, release v53, 53 ordered steps,
`destructive: false`, and final step `tenant_messenger_tables`. The clean apply
verified 53/53 steps in 19,343 ms and immediate idempotent reapply verified
53/53 in 1,716 ms. Catalog inspection confirmed the required request hash and
the tenant/conversation-scoped reply and audit-message foreign keys.
The same release path upgraded a non-empty disposable browser fixture in
1,843 ms and backfilled request hashes for all six existing synthetic messages.
No production backup, restore, database, customer data, provider, domain, or
traffic was touched. Production still requires a fresh verified backup,
isolated restore rehearsal, authorized v53 apply, reconciliation, deployed
two-user/cross-tenant browser acceptance, and rollback decision.

### Phase 37 disposable release rehearsal (2026-08-13)

On an empty loopback PostgreSQL 16 database containing synthetic data only,
`corepack pnpm db:plan` reported contract v1, release v46, 46 ordered steps,
`destructive: false`, and final step
`callcommand_msp_automation_fabric_tables`. With
`OPERATOROS_DATABASE_RELEASE_MODE=apply`, the first apply completed and
verified all 46 steps in 5,598 ms; an immediate reapply completed and verified
all 46 steps in 2,565 ms. No production backup, restore, database, customer
data, or provider traffic was touched. Production still requires a fresh
provider snapshot and logical backup with readable TOC/checksum, an isolated
restore rehearsal, v46 apply/reconciliation, compiled readiness, and an
authorized traffic decision.

## Deployment order

1. Identify the exact reviewed application commit and database engine version.
2. Run `corepack pnpm db:plan` and review the ordered release.
3. Capture a provider snapshot and a logical backup; verify its manifest and
   checksum before deployment.
4. Validate the production core environment with
   `corepack pnpm preflight:production -- --core`.
5. In a trusted one-shot release environment, set apply mode, run
   `corepack pnpm db:apply`, unset apply mode, and run
   `corepack pnpm db:verify`. Do not put apply mode in Replit serving secrets.
6. Build with `corepack pnpm build:production`.
7. Start through `node scripts/start-unified-runtime.mjs`. The supervisor runs
   read-only release verification while starting private Next, then starts
   private Fastify and keeps public traffic at 503 until `/readyz` passes.
8. Require public root `/api/health`, `/readyz`, the 48-check read-only
   verifier, and
   authenticated browser acceptance before accepting traffic.
9. If any identity, tenant, entitlement, audit, persistence, SSO, or readiness
   gate fails, restore/switch according to the recovery procedure below.

## Logical backup

Run from a trusted operator environment with `DATABASE_URL` supplied by the
secret manager:

```powershell
pg_dump --format=custom --no-owner --no-acl --file operatoros.dump $env:DATABASE_URL
pg_restore --list operatoros.dump
Get-FileHash -Algorithm SHA256 -LiteralPath operatoros.dump
```

Record UTC time, application commit, release contract version, PostgreSQL
version, encrypted artifact location, checksum, byte size, duration, and
operator. A successful command without a readable TOC and checksum is not an
accepted backup.

## Restore rehearsal procedure

1. Provision an empty isolated PostgreSQL database with no production network
   access. Keep all provider integrations disabled.
2. Restore with:

   ```powershell
   pg_restore --clean --if-exists --exit-on-error --no-owner --no-acl --dbname $env:RESTORE_DATABASE_URL operatoros.dump
   ```

3. Compare source and target row counts for users, tenants, tenant membership,
   modules, tenant modules, entitlements, SSO handoffs, and audit rows.
4. Require zero unvalidated foreign keys and compare public table and foreign
   key counts.
5. Start the matching compiled OperatorOS release against the restored target.
   Permit only the supported idempotent release contract.
6. Require `/readyz`, database-backed auth/SSO/tenant/entitlement tests, and
   the production-host browser SSO gate. Do not send email, SMS, Stripe, AI, or
   webhook traffic.
7. Destroy the isolated database and securely delete the local dump after the
   evidence record is complete.

## Phase 1 rehearsal record

| Field | Recorded value |
| --- | --- |
| Rehearsal date | 2026-07-16 through 2026-07-17 |
| Candidate | Implementation commit `50d3b616ed2af8f50c983d29e161baf3c943130f` on `codex/phase-1-platform-deployment-gate` |
| Database | PostgreSQL 16.14 in isolated disposable Docker containers |
| Backup format | PostgreSQL custom archive; 435 TOC entries |
| Backup duration | 355 ms |
| Restore duration | 1,045 ms |
| Size | 196,552 bytes |
| SHA-256 | `6a1ab73c67a69a1bfe6a51d5f40b5df56f20302b779c9663e8002b408207932c` |
| Public tables | Source 61; restored target 61 |
| Foreign keys | Source 100; restored target 100 |
| Unvalidated foreign keys | Source 0; restored target 0 |
| Core row comparison | Exact match for users, tenants, tenant users, modules, tenant modules, tenant entitlements, SSO handoffs, and admin audit rows |
| Release on restored target | PASS; all 14 idempotent steps completed and required tables verified |
| Restored runtime readiness | PASS; Fastify and Next production artifacts reached ready state |
| Restored runtime SSO | PASS; 2/2 production-host browser scenarios |
| Aggregate regression | PASS; 675/675 on a separate clean disposable database |
| Provider traffic | None; Stripe, email, Twilio, and OpenAI disabled |

The dump was kept only under ignored `test-results` while evidence was being
captured. It is not a release artifact and must not be committed.

## Phase 10B additive release rehearsal

On 2026-07-22 the reviewed 22-step manifest, including
`ninja_pool_hall_tables`, was applied to a clean disposable PostgreSQL 16
database and immediately applied again. Both runs completed and verified all
22 steps. The compiled unified supervisor repeated the release successfully
before declaring Fastify/Next ready; canonical HTTPS `/healthz` and `/readyz`
then passed.

This was a schema/release rehearsal, not a backup/restore rehearsal and not a
production operation. No production snapshot, logical dump, restore, apply,
traffic switch, or source-data import occurred. Before deployment, execute the
full backup and restore procedure above against an authorized isolated target
and record the exact deployed revision and backup evidence.

## Phase 11E additive release rehearsal

On 2026-07-27 the reviewed 27-step manifest, including
`callcommand_tables`, was applied to a clean disposable PostgreSQL 16
database and immediately applied again. The clean apply completed in 10.169
seconds and the idempotent reapply in 1.618 seconds. The compiled unified
supervisor repeated all 27 steps before declaring Fastify, the shared worker
and Next ready; direct and web-proxied `/healthz` and `/readyz` then passed.

This was an additive schema/release rehearsal, not a production backup or
restore. No production data, standalone CallCommand export, provider traffic,
recording, source-data apply or traffic switch was authorized. Before
deployment, execute the full backup/restore procedure against an approved
isolated target and record the exact revision, consent/suppression
reconciliation and provider-jurisdiction review.

## Phase 2 schema-apply rehearsal

On 2026-07-17 the 15-step release, including `directory_tables`, applied twice
to a freshly reset disposable PostgreSQL 16 database and verified the shared
directory authority tables both times. The authoritative clean-database API
suite then passed 679/679 with no skips. This was an apply/idempotency rehearsal,
not a replacement backup/restore rehearsal. The later Phase 3 rehearsal below
includes the Phase 2 directory schema; deployed target validation remains a
release gate.

## Phase 3 backup/restore rehearsal

The 2026-07-18 rehearsal used PostgreSQL 16 in one local disposable Docker
container. The 16-step additive release, including `shared_service_tables`,
applied twice without drift before the source database was dumped and restored
to a newly created target database. No external provider traffic was enabled.

| Field | Recorded value |
| --- | --- |
| Candidate | Uncommitted Phase 3 source on `codex/phase-3-shared-services`, based on `bf7f4ff` |
| Backup format | PostgreSQL custom archive |
| Size | 297,545 bytes |
| SHA-256 | `b293127c835b2c6c6937cbae93a32916d038ad44f74a3ee700c5eda2fff2c0b1` |
| Public tables | Source 83; restored target 83 |
| Public constraints | Source 382; restored target 382 |
| Shared service tables | Source 10; restored target 10 |
| Critical vector | Exact source/restored match: `83|382|13|2|1|0|0|0|0` for public tables, public constraints, modules, tenants, users, outbox, jobs, usage, and activity |
| Release on source/restored target | PASS; all 16 idempotent steps completed and required shared tables verified |
| Restored runtime readiness | PASS; database, auth, SSO, module registry, and shared worker ready |
| Aggregate regression | PASS; 692 total, 686 passed, 0 failed, 6 HTTP-only skips on a separate clean database |
| Provider traffic | None; Stripe, email, Twilio, and OpenAI disabled |

This local dump and all rehearsal databases contained no production data and
were deleted with the disposable container after the evidence record was
completed.

## Phase 4 backup/restore rehearsal

The 2026-07-18 Phase 4 rehearsal used only disposable PostgreSQL 16. The
17-step release, including `tradeflowkit_tables`, applied idempotently before
backup. The custom archive was restored into a newly created database and the
restored database accepted the entire release again.

| Field | Recorded value |
| --- | --- |
| Candidate | Uncommitted Phase 4 source on `codex/phase-4-tradeflowkit-state-5`, based on `c969e0413192259318d8f8dacc513fdffededec5` |
| Backup format | PostgreSQL custom archive |
| Backup duration | 1.746 seconds |
| Restore duration | 3.570 seconds |
| SHA-256 | `d2df4f815a5fa678b058e1b602211fd7d8c878b32811807ed96e175130568c82` |
| Public tables | Source 94; restored target 94 |
| TradeFlowKit tables | Source 17; restored target 17 |
| Directory tables | Source 9; restored target 9 |
| Shared-service tables | Source 10; restored target 10 |
| Release on restored target | PASS; all 17 idempotent steps completed and required TradeFlowKit/shared tables verified in 2,418 ms |
| Provider traffic | None; Stripe, email, Twilio, and OpenAI disabled |

An initial post-restore query incorrectly assumed a persistent release-ledger
table. That query failed after the restore itself had completed. Verification
was corrected to compare the actual schema families and execute the supported
release apply; both passed. The dump and databases are disposable and removed
after final evidence capture.

## Phase 5 disposable release rehearsal

The 2026-07-18 Phase 5 rehearsal used only disposable PostgreSQL 16 databases.
The current 18-step release adds `techdeck_tables` after TradeFlowKit and before
shared services. It applied repeatedly without drift on clean databases and
through the compiled production supervisor; required TechDeck relationship,
document, and shared-service tables were verified. The complete API regression
used a separately created clean database.

No persistent or production database was migrated, so no new production-style
dump was necessary for this additive source rehearsal. The Phase 4 custom
archive above remains the latest restore evidence. Before any authorized
TechDeck production schema or standalone-data apply, take a fresh provider
snapshot and logical backup, verify the checksum, rehearse restore into a new
database, and require the matching 18-step release plus count/reference and
browser reconciliation. No Phase 5 apply or cutover has been authorized.

## Phase 14 backup/restore rehearsal

On 2026-07-27 a disposable PostgreSQL 16 source containing only synthetic test
data was archived in custom format and restored into a newly created database.
No archive left the local container and no provider traffic was enabled.

| Field | Recorded value |
| --- | --- |
| Candidate | Uncommitted `codex/phase-14-hardening` source based on Phase 13 commit `960c6f7` |
| Backup format | PostgreSQL custom archive; 2,019 TOC lines |
| Size | 1,061,361 bytes |
| SHA-256 | `7f9e35dfb6f06c6617cbe6016d14e7486dd92d8b64a2c5c7b373ddd451e0e918` |
| Public tables | Source/restored 228 |
| Foreign keys | Source/restored 712 |
| Unvalidated constraints | Source/restored 0 |
| Core vector after release | Exact match: `7 users | 7 tenants | 8 memberships | 13 modules | 21 tenant modules | 0 tenant entitlements | 0 SSO handoffs | 8 admin audit rows` |
| Release on source/restored | PASS; current 29-step release verified both targets |
| Restored runtime | Compiled API `/healthz` 200 and `/readyz` 200; database/auth/SSO/module registry/worker healthy |
| Provider traffic | None; Stripe, email, Twilio, OpenAI and scanners disabled |

This is current local restore evidence, not authorization to back up, restore,
or switch a production database.

## Phase 39 cumulative v48 restore rehearsal

On 2026-08-14 the cumulative 48-step release was applied to a clean,
loopback-only PostgreSQL 16 database and archived in PostgreSQL custom format.
The readable archive was restored into a separately named disposable database,
the complete schema/data vector matched exactly, zero unvalidated constraints
or cross-module reference/attachment invariants were found, and the supported
v48 release reapplied successfully to the restored target.

| Field | Recorded value |
| --- | --- |
| Scope | Local disposable PostgreSQL 16; no production/customer data |
| Archive | 1,753,870 bytes; 3,276 readable TOC entries |
| SHA-256 | `bf25267ab707935cbad3100b4c74bee92dd7a1461bec59b73565fa5c119b2fba` |
| Public tables | Source/restored 378 |
| Foreign keys | Source/restored 1,191 |
| Unvalidated constraints | Source/restored 0 |
| Core rows before reapply | Exact source/restored match: 1 user, 1 tenant, 0 memberships, 13 modules, 0 tenant modules |
| Forward-fix/reapply | First reapply repaired 1 missing membership and 3 free-module grants; second reapply produced the identical vector |
| Cross-module/attachment reconciliation | 0 orphan resource links; 0 orphan workflow sources; 0 invalid attachment hashes/sizes |
| Release on restored target | PASS; cumulative v48 idempotent reapply |
| Cleanup | Restore database and local/container archive deleted after checksum/evidence capture |
| Provider traffic | None |

This rehearsal is reproducible with `pnpm phase39:recovery` only when all
disposable guards and exact `operatoros_phase39*` database/container names are
present. It does not authorize a production backup, restore, release apply or
traffic switch; those remain explicit owner/operator gates.

## Phase 16A v31 additive release rehearsal

On 2026-08-01 the v31 release plan, clean apply, and idempotent reapply passed
against disposable PostgreSQL 16. The final step adds only
`tradeflowkit_lead_settings`, `tradeflowkit_lead_capture_forms`,
`tradeflowkit_lead_followups`, and `tradeflowkit_lead_source_events`; release
verification requires all four tables and reports v31/31 with
`tradeflowkit_lead_operations` last.

This rehearsal used synthetic data and did not touch a persistent or
production database, so it did not create a new backup/restore artifact. A
production apply still requires an approved fresh provider snapshot and
logical backup, checksum verification, restore into a new database, v31
release verification, row/reference reconciliation, authenticated browser
acceptance, and an explicit traffic-switch/rollback decision.

## Phase 27 v36 additive release rehearsal

On 2026-08-10 the 36-step release plan, apply, and immediate idempotent reapply
passed against the disposable loopback PostgreSQL 16 database retained from
the Phase 26 rehearsal. The final step, `pulsedesk_literal_tables`, follows the
Phase 26 `techdeck_literal_tables` step and verifies the tenant-scoped
connector, safe-event, inbound-message, and public-intake tables.

The focused Phase 27 database journey used synthetic users and messages only.
It verified four provider adapters, tenant isolation, OAuth state/revocation,
message replay protection, authenticity rejection, quarantine before ticket
creation, sender hashing, sensitive-summary rejection, and public intake. No
production database, standalone PulseDesk export, provider traffic, or
customer data was touched, so this additive source rehearsal did not create a
new backup artifact. Production apply still requires a fresh provider
snapshot and logical backup, checksum and restore verification, privacy-
reviewed reconciliation, real-provider acceptance, authenticated/public
browser acceptance, and an explicit cutover/rollback decision.

## Phase 28 v38 additive release rehearsal

On 2026-08-11 the 38-step production release applied to a new disposable
PostgreSQL database, verified every step, and passed an immediate idempotent
reapply before the compiled exact-host browser gate. The final
`torqueshed_web_api_tables` step adds only journal entries/parts, live-bay
state/membership/messages/rate windows, hashed share links, and user settings.

The focused product database tests used synthetic identities and records and
proved tenant/owner isolation, public projection limits, message ordering,
reconnect cursors, durable rate controls, idempotent client message IDs,
diagnostic reports, revocable shares, settings, and shared exports. No
production database, customer record, live provider, or standalone TorqueShed
export was read or changed, so this additive rehearsal did not create a
production backup artifact. Production apply still requires a fresh provider
snapshot and logical backup, checksum and restore verification, approved
source-data reconciliation, authenticated/deployed acceptance, and an explicit
cutover/rollback decision.

## Phase 30 v39 additive release rehearsal

On 2026-08-11 the 39-step production release plan, apply, and immediate
idempotent reapply passed against a new disposable loopback PostgreSQL 16
database. The final `ninja_pool_online_tables` step adds only the durable
tenant-scoped room, append-only event, and rate-limit tables used by
authenticated Ninja Pool Hall online matches. Direct catalog verification
confirmed `ninja_pool_online_rooms`, `ninja_pool_online_events`, and
`ninja_pool_online_rate_limits` after the reapply.

The focused multiplayer database journey used synthetic OperatorOS tenants,
users, entitlements, and match state only. It verified host/guest authority,
independent server shot simulation, sequence and idempotency controls,
cross-tenant denial, reconnect/rejoin, disconnect persistence, room expiry,
and durable abuse limits. No production database, customer data, or deployed
room was read or changed, so this rehearsal did not create a production backup
artifact. Production apply still requires a fresh provider snapshot and
logical backup, checksum and restore verification, authenticated exact-host
two-device acceptance, and an explicit cutover/rollback decision.

## Phase 31 v40 additive release rehearsal

On 2026-08-11 the 40-step production release applied to a disposable
loopback-only PostgreSQL 16 database and the complete BrandForgeOS database
journey passed with synthetic tenants and marketing records. The final
`brandforgeos_complete_product_tables` step adds offers, campaign production,
landing content, guided workflows, templates, provider projections and sync
history, recommendations, leads, reports, export jobs, and atomic credit
counters. It also adds copy favorites/scores and brand asset-reference fields;
it contains no destructive DDL.

The focused journey verified shared deterministic provider synchronization,
white-label persisted-fact reports, SHA-256 export integrity, background-job
completion, concurrent credit exhaustion and replay, viewer denial, restart
persistence, and cross-tenant non-enumeration. No production database, live
provider, customer data, or standalone BrandForgeOS export was read or changed,
so this rehearsal did not create a production backup artifact. Production apply
still requires a fresh logical backup, checksum and restore verification,
approved source-data reconciliation, authenticated exact-host/provider
acceptance, and an explicit cutover/rollback decision.

## Phase 32 v41 additive release rehearsal

On 2026-08-12 the 41-step release applied and immediately reapplied to a clean
disposable loopback PostgreSQL 16 database. The final
`snapproofos_complete_product_tables` step adds customers, templates, branding,
parts, labor, share links, public rate windows, complete field-job columns,
voice/file metadata, and persisted PDF/DOCX bytes. It contains no table drop or
truncate operation.

The synthetic journey verified customer/job/work/cost/file/report/share state,
logo and voice bytes, invalid-content rejection, scan state, export hashes,
approved history, cross-tenant/viewer denial, revocation, replay, and restart
persistence. No production database or source export was read or changed, so no
production backup artifact exists. Production v41 requires a fresh logical
backup, checksum and restore verification, scanner readiness, approved source
reconciliation, exact-host acceptance, and an explicit rollback decision.

## Phase 33 v42 additive release rehearsal

On 2026-08-12 the 42-step release applied and immediately reapplied to a clean
disposable loopback PostgreSQL 16 database. The final
`studyforge_complete_product_tables` step adds user preferences, folders,
complete study sets and short answers, exam countdowns, learning sessions,
card-review mutations, daily activity, and atomic usage counters. It extends
generation/review records additively and contains no drop or truncate.

The synthetic journey verified complete transactional generation, replay and
failure cleanup; flashcard/quiz/plan history; owner/role/tenant isolation;
Free/Pro/Tutor limit and export/countdown gates; concurrent credit exhaustion;
archive/restore/delete; streak/activity idempotency; and restart-visible
records. No production database, live AI provider, or standalone source export
was read or changed, so no production backup artifact exists. Production v42
requires a fresh logical backup with checksum and restore verification,
approved source reconciliation, live-provider and deployed exact-host
acceptance, and an explicit rollback decision.

## Production recovery

1. Freeze writes and preserve the failed database as read-only when safe.
2. Identify the last known-good application commit and backup before changing
   data or traffic.
3. Restore into a new database. Never overwrite the only recoverable copy.
4. Run the matching release contract and require schema/row/FK reconciliation,
   `/readyz`, auth/tenant/entitlement negatives, and authenticated smoke tests.
5. Switch traffic only after acceptance. Record the operator, timestamps,
   source/target database identifiers, checksum, and decision.
6. Roll traffic back if validation fails; investigate without weakening tenant,
   identity, SSO, audit, or persistence checks.
