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
