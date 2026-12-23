# Permit & Warranty — private correction file custody

This is an opt-in custody workflow for the exact assigned inspection correction.
The default runtime exposes no private file routes or file-upload capability.
Nothing in this source change activates production custody.

## Approval and activation (not a development step)

An authorized operator must verify the tenant's evidence-handling policy,
approved retention, trusted private scanner deployment, access roles and
encrypted storage/backups before enabling customer evidence. The deployment
requires all the following, plus an explicit restart and live signed acceptance
using only synthetic files before any customer data:

- `PERMIT_PRIVATE_PROOF_ENABLED=1`
- `PERMIT_PRIVATE_PROOF_TENANT_IDS` — exact comma-separated tenant UUIDs (1–100,
  no wildcard, no duplicates).
- `PERMIT_PRIVATE_PROOF_RETENTION_DAYS` — approved whole days, 1–3650.
  No default retention is assumed for production.
- Existing shared attachments: PostgreSQL blob adapter, maximum attachment
  size at least 2 MiB; actual private ClamAV configuration (`ATTACHMENT_SCANNER=clamav`,
  approved loopback/private scanner endpoint and supported timeout/port).
  Merely configuring a scanner does not confirm it responds.
- Existing shared-job worker is healthy and can process the signed attachment
  scan job. Accept only the real clean job result for the exact content digest.

There is no schema change: the existing shared attachment rows and blobs are
reused under a reserved object class that generic attachment downloads cannot
serve. The object encodes exact correction, assignment revision and assignee.
The dedicated route requires current tenant, permit-module access and write
permission; only the assigned worker stages/list-status and only a current
authorized manager with submitted/verified exact proof can download. A
homeowner is **not** automatically entitled to a worker's internal file.

## Workflow and rollback

Worker chooses one PDF/JPEG/PNG up to 2 MiB, sees the local check, stages it
explicitly, and waits for the scan. A lost POST reply reconciles via read-only
current staged-file metadata; an exact saved file can be selected after reload.
Byte-identical replay is protected and a new request key cannot create a second
copy of the same retained file for this assignment. A pending/unavailable/error/
infected scan is never accepted. Submitted proof pins the exact attachment
version and digest, staged correction revision and evidence-reference version.
A changed reference, reassignment, returned proof, role revocation or expiry
invalidates subsequent file retrieval; the manager can return a proof to the
worker for a replacement. The download uses fixed safe filenames and verifies
the actual bytes before offering them to the browser.

Disable the opt-in or remove a tenant from the allowlist and restart to withdraw
file access. No bytes are erased or silently re-authorized. Existing file pins
remain historical records; disabled custody cannot verify a private proof.
Retention expiry blocks access, **not automatic deletion**. Data deletion,
legal hold, evidence preservation, disaster recovery and retention choices
require owner-approved policy and backups; the read-only abandoned-draft
classifier is not authorization to purge. Never use generic attachment deletion
for this reserved proof class.

Offline limitation: the file draft is held only in memory until explicitly sent.
If connectivity fails while the tab remains open, the original request can be
retried after exact metadata readback. No raw bytes, file names or credentials
are persisted in local browser storage. Reload recovers staged metadata only;
unuploaded files must be chosen again. Durable encrypted offline storage,
annotation, controlled homeowner sharing and real device/network acceptance are
separate unfinished parts of PW-08.

Verification: dedicated synthetic unit, API/disposable DB, component and signed
phone-worker/desktop-manager fixtures. No real provider scan, live storage
validation, human policy or deployment approval is implied by those tests.
