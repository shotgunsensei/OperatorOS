# PET-16: reviewed native household and pet CSV intake

The existing local migration dry run remains a read-only tool for source
households, pets and opening-credit evidence. This additional manager desk
implements the native **household and multiple-pet intake** subset using a
bounded 64 KiB / 100-row source file. It never posts opening credits or accepts
payment, access, grant, notes, treatment, GPS, or communication data.

1. Choose a stable source-system namespace (case-sensitive reference, 1–64
   permitted characters), paste reviewed CSV and independently enter the
   source household and pet totals. Existing dry-run headers with empty
   pet_ref/opening_credits fields are accepted. Native intake also accepts
   optional native_id for an exact existing UUID; no name-as-identity.
2. Preview normalizes quoted CSV, deduplicates exact source references,
   rejects conflicting duplicates and missing household source rows. The
   server reviews the current tenant's exact native household/pet records,
   existing immutable bindings, and native IDs/versions/relationships.
   A possible name collision blocks creation rather than merging by name.
   Use the exact native ID lookup and explicitly map existing records only
   when the name, species and household all match.
3. Confirm the entire exact plan. The same native tenant/module advisory
   lock as ordinary industry intake serializes preview revalidation, exact
   mapping, native household creation, then every linked pet creation and
   immutable per-source binding and actor-owned receipt. Stale/blocked source
   cancels the transaction as a whole. No existing record is overwritten.
4. Review the recorded receipt, including mapped native UUIDs and recorded
   record versions. Refresh the native roster when ready. If the mutation
   response is lost, read the actor's exact command receipt; do not blindly
   repeat a write. The command ID is displayed before commitment. Reopen the
   saved historical receipt using its command ID in the same tenant/account.
   Exact replay checks the original source/preview digests and actor; later
   batches recognize the durable source bindings. No automatic rollback or
   deletion is claimed. Existing native records may change after intake.

No schema version changes: the two private workflow record types are hidden
from generic record listing and are written only through signed manager routes.
The existing native validation and actor audit are preserved. This is native
intake and reconciliation of household/pet record counts — not relocation of
opening credit, financial validation, consent, ownership grants, or outreach.
Do not claim full PET-16 parity; opening credits and a separately reviewed
safe reversal with dependency checks remain outside this release slice.

Focused verification: disposable PostgreSQL canonical v138/138 checked before
and after; signed Fastify integration verifies actor/tenant restriction, exact
existing mappings, conflicting duplicates and totals, wrong relationship,
no writes on stale plan, concurrent idempotency, native multi-pet intake,
original record preservation, no credit or grants, and receipt reopen.
Chromium desktop and 390px workflow confirms local control-total mismatch,
reviewed exact plan, explicit confirmation, one mutation and lost-response
readback/reopen without repeated writes. No real service or data used.

## Opening-credit and correction review

From the same manager's prior native intake command, open **Opening-credit reconciliation and import reversal readiness**. Use today's UTC date and the exact eight-column header shown in the desk. Only stable namespace household/pet source references and exact currently issued dated native package UUIDs are accepted. A source row with an unmatched service, validity period, household relationship, missing mapping or incomplete native audit history has an unknown native balance, never zero. Current unallocated credits (not guaranteed reservable credits) are derived from the existing native audit-chain reconciliation and compared against the independently supplied source total. Exact repeated rows are excluded; conflicting source references or repeated package IDs are rejected. Empty CSV and zero total allow a correction-readiness-only review.

Each reviewed row identifies source/native units and difference. The native intake receipt identifies records that predated import and must be retained, versus records created by import. The bounded dependency scan identifies direct scalar or serialized UUID references in retained module rows, including older receipts/bindings and deleted records; changed versions or missing originals appear explicitly. First resolve actual dependent visits, packages, records, consent or other bindings through their native authorized workflows; retain the source mapping and historical receipt. A zero-dependency result is **not** permission for deletion. There is no authorized generic migration posting, credit issuance, financial correction or native deletion primitive. No automatic rollback, credits, grants or outreach occur.

Review and confirm the source-pinned comparison; the current signed manager and exact original receipt are verified in the native tenant transaction, changes invalidate the preview, and the immutable private review has a recoverable request ID. Discrepancies may be recorded without any financial or native intake record alteration. Reopen the historical receipt with its exact ID; refresh/review again before acting on current records.


A manager may correct contact details on one exact pending current-edition intake without changing its household, pet cohort, service or waiver. A single transaction voids the original record and creates a fresh pending native intake under the existing current-edition/cohort/duplicate guards, so the intake gate never disappears between writes. The original details are retained in history; new details are entered deliberately, no acknowledgement or grant is copied. The private actor/command-bound receipt contains no contact information and supports exact read-only recovery after an uncertain response. Changed editions, already acknowledged intake, unauthorized actors and conflicting repeats are refused. No outreach, role grant or electronic signature is created.
