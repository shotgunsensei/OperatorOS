# Permit & Warranty: private correction file boundary

**Status: internal, default-inaccessible.** There is no upload, list, download route, UI, migration, or live enablement. Correction references already in use are unchanged. The reserved file type stays out of generic attachment and grant operations.

The worker preview reader accepts trusted session scope and an exact correction revision. It returns only the byte buffer and verified digest, not search results, filenames, grant URLs or other metadata. An active, entitled worker must still be assigned to a live project and the exact open correction. A single server-owned binding ties the project, correction revision, worker, file version and digest together. Ambiguous bindings fail closed. The file must remain clean, present, undeleted, unexpired and byte-for-byte consistent. Returning or reassigning a correction makes its previous preview unavailable; owner and manager roles do not override the assignee check.

Evidence: disposable PostgreSQL fixtures cover exact access, missing and conflicting bindings, wrong tenant/project/revision, no owner override, unclean, expired, undated, deleted or corrupted content, membership downgrade, entitlement removal, and assignment change. The separate signed shared-platform fixture verifies ordinary file behavior and generic exclusion of this type.

The next slice must define a short retention window and its physical purge lifecycle, transactional and idempotent custody writes, immutable scanner input and binding, authenticated file streaming and audit, and a separately scoped manager review path. No feature claim or enablement until those pass native authorization, storage and browser checks.
