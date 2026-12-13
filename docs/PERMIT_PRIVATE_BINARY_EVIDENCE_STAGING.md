# Permit private binary evidence: disposable prototype only

This draft contains an intentionally unmounted adapter and a signed disposable-PostgreSQL fixture. Do not add the prototype route to the production app or ship a file picker for it. The existing Permit register stores text references and the closeout manifest correctly reports **zero original files included**.

## Verified safe primitives and blockers

- Shared Postgres attachment metadata and binary storage exist, including transactional file creation, digest-verified reads, an internal ClamAV scan queue, and bounded retained-blob deletion. The Permit prototype adds stricter 5 MiB per-file and 24 MiB / 12 retained files per job, with PDF/JPEG/PNG allowlist, canonical encoding and matching signatures. The staging fixture purges only its own validated, versioned record.
- Scope is tenant + job + exact assigned correction + attachment. Upload requires the actor to be the current assignee and the correction to be in the assigned stage; the worker or current Permit manager may read a clean file only. File names are never pushed into global search, outbound jobs or UI notifications. Deduplication is deliberately within a single correction so a match never leaks another worker's attachment.
- Shared control-plane attachment grant creation still permits generic tenant-admin bearer grants by module for shared attachment object types, and the generic admin operations query lists names without a Permit job/assignee lookup. Wiring Permit evidence to that storage unchanged would violate the no-public-URL/strict assignment promise.
- Before activation, the shared grant-creation **and consumption** selection must deny the future private Permit object type, including an already-issued grant if present; the generic operations metadata/editor/export/search paths must not expose that type outside the exact role/record check. Prefer explicit opt-out for narrowly private attachment object kinds plus tests against the generic surfaces. Do not build a public fallback or rely on UUID secrecy. Confirm tenant/job limits and soft-delete/byte-purge invariants under the real storage configuration.
- Require a verified attached private scanner and fail closed when unavailable, pending, infected or in error. The shared helper normally treats unavailable as readable: the Permit prototype deliberately checks for `clean` before serving. Test with synthetic scanner outcomes only. A production scanner/retention rollout, including any backup retention and legal holds, is a separate review; no decision made here.

## Test boundary

Only the disposable signed fixture explicitly mounts the route `/v1/modules/permit-warranty/projects/:projectId/corrections/:correctionId/staged-evidence`. The adapter validates the actual captured pool target as loopback, explicitly disposable PostgreSQL, and requires test mode. The normal Permit registration does not import or mount it.

The test exercises two tenants, two jobs, unassigned staff, manager upload denial, wrong MIME/signature/path/size, same-scope replay and cross-scope digest separation, pending and unavailable download refusals, exact signed byte download, and manager-only purge. No file is deployed or shared. Any production integration needs the separate shared-route privacy fence first.
