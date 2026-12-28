# Ninjamation migration and cutover

## Source pins

- Application: `AutomationPacks` `master` at
  `cca75338d04ed35b89f28d614eb51559735aa32f`.
- Endpoint catalog: `AutomationPacks` `main` at
  `ca0e55fd086f6751a43964927166bfa69db012b6`.
- Evidence snapshot: `apps/modules/ninjamation/source`.

The source application database was not accessed and no export was supplied.
The snapshot contains source code only. AutoWorkFlowHub is discontinued and
must not appear in an export, mapping, or cutover plan.

## Dry-run

Create an authorized JSON descriptor:

```json
{
  "sourceCommit": "cca75338d04ed35b89f28d614eb51559735aa32f",
  "catalogCommit": "ca0e55fd086f6751a43964927166bfa69db012b6",
  "export": {
    "scripts": [],
    "users": [],
    "sessions": []
  }
}
```

Run:

```powershell
corepack pnpm import:ninjamation:dry-run -- --file <authorized-export.json>
```

The planner is deterministic and has no apply mode. It reports commit pins,
export SHA-256, counts, mappings, exclusions, and blockers.

The versioned zero-row descriptor at
`docs/modules/ninjamation/fixtures/empty-export.json` verifies the command and
current pins only. It is not evidence that a standalone data export is empty.

## Apply prerequisites

No apply is authorized in Phase 12A. A future reviewed apply must have:

1. OperatorOS tenant/user mapping and destination approval.
2. Source export ownership and license evidence per script.
3. Secret scan, deterministic static analysis, and human code review.
4. Import as tenant-private `catalog_import` drafts only.
5. No legacy users, sessions, billing, credentials, admin authority, mutable
   counters, or execution state.
6. Pre-apply backup, restore rehearsal, source write freeze, row/hash
   thresholds, reconciliation report, and rollback owner.
7. Tenant-admin approval after import before any download.

## Rollback

The database release is additive. Before an approved apply, follow
`docs/DATABASE_BACKUP_RESTORE.md`. Rollback restores into a new database,
validates it, and switches traffic; it never performs an in-place destructive
down migration. The quarantined snapshot and legacy `module_automations` rows
remain evidence and are not activated.

## Release-owned reviewed catalog edition (separate from historical migration pin)

The historical application/catalog snapshot and dry-run import descriptor above remain pinned to the original evidence. The operational Phase 36 catalog pin now references canonical personal `shotgunsensei/AutomationPacks` `main` commit `9abc598855ef8e018ac1b1513f76fa29fb4f267c`, which adds only the exact reviewed read-only inventory edition and review note. The original scripts and Apache-2.0 license are unchanged.

The sole reviewed entry is `packs/reviewed/read-only/pack5_inventory_health.ps1`, raw Git blob `678d3012ec862b5845e2a0e8599b5d6e4ae1f91e`, raw SHA-256 `0469cc20a14f2390b8ab550905067517ad2c48d38c7dfbdb61e8d8e2846033c0`, normalized catalog SHA-256 `74886f8880804b17113a4098efd62e9f475796b6f78f4f635fc2687d30c8cf5d`. Named human review: John T. Williams Jr., December 27, 2026, 19:05 Eastern (minute precision), `SNAP-20261227-INV-01`; first-party Apache-2.0 redistribution approved, limited to this exact low-risk read-only edition. The source repository carries the review note at `docs/reviews/pack5-inventory-health.md`.

The native catalog lists review metadata without content. An organization administrator must deliberately adopt the exact manifest digest; normal user-submitted or ordinary sync drafts remain subject to the existing review workflow. Existing conflicting drafts are not silently upgraded. Member access/download stays within the existing tenant role and edition checks. Source approval is not endpoint execution authority. No actual endpoint measurements, tenant activation, deployment or external commercial acceptance are asserted.

Additional entries remain gated: the repository owner must identify an exact first-party path, Git blob and SHA-256 at the pinned AutomationPacks catalog commit, recorded human reviewer/reference/time, redistribution approval, verified Apache-2.0 license, low-risk read-only intent and zero deterministic findings. Static analysis alone is not human approval. No Xodus/customer script, secret, unauthorized export or inferred license is eligible.

## Previous runbook receipt

For an already approved, active immutable tenant script, the Script Ops detail
now offers a separate read-only **Find existing TechDeck package** action. It
requires current access to both applications, existing fabric run visibility and
the original native destination document/revision/evidence role gates. The exact
current version and checksum must match one stored completed fabric run and its
original non-executing runbook + checksum evidence links. The original immutable
revision and evidence witness are checked against the current approved script
bytes. If the source changed, is retired, the destination was archived/restricted,
or the saved evidence is unclear, the action withholds the links. It never
creates another run, writes a record, downloads a script or executes anything.
Opening the canonical links is still subject to TechDeck's own current access
checks. This is recovery of an existing documentation package, not approval of
its latest edited content or live endpoint operation.
