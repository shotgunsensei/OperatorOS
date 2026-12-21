# OperatorOS: build, verify, deliver

## Start here
- Work in personal `shotgunsensei/OperatorOS`, on an isolated branch/worktree from
  the latest verified candidate. Check the remote, exact revision, active owners,
  and working tree. Preserve other work. Do not use Xodus or a live Replit editor
  as the development checkout. A legacy local path is not an instruction to reset.
- Use [the active release brief](docs/CURRENT_RELEASE_GATE.md) to select a blocker
  and [the six-app scope ledger](docs/INDUSTRY_COMPETITOR_ACCEPTANCE.md) to track
  results. Older plans, prompt packs and reports are reference, not current orders.
  Read the code, tests and contract for the workflow you touch, not the whole archive.
- Deliver the smallest **complete user workflow**, from its real entry point to a
  persisted outcome that can be reopened. Fix broken existing workflows before
  adding more polish, menu options or edge-case tests. One owner per workflow and
  one integration owner. Parallelize independent work; wait only when a specific
  dependency actually blocks the next step. Do not stop for routine decisions.
- Batch related work on one branch and open or update one reviewable PR per
  outcome. The 15-minute cadence is a work checkpoint, not a reason for a new PR,
  full-suite rerun or status note. Sync finished changes to GitHub on authorized
  topic branches; no force push or unapproved merge.

## Test the risk, not the size of the checklist
1. Reuse evidence that still covers the same behavior, revision and inputs. For a
   new defect, prove the failure once, fix it, then run the smallest check that
   proves the affected job and material failure paths. Prefer existing fixtures.
2. For docs, check links, instructions, scope and diff. For normal UI or module
   code, run focused tests and type/lint checks for the changed area; use a
   representative browser path when behavior changes. Use isolated PostgreSQL
   and signed authority/replay or isolation checks when those boundaries change.
   Auth, schema, payment and shared-runtime changes merit broader coverage.
3. Run the required broad checks on the frozen integrated release candidate.
   Honor existing CI and branch protections. Don't start an additional duplicate
   run for each edit or claim a passing result from another revision. Retries
   diagnose; they don't turn a failed release run into a clean first pass.

## Contracts that must not move
- OperatorOS owns identity, tenant selection, entitlements, billing, audit and the
  module registry. Use [the SSO contract](docs/auth/OPERATOROS_SSO_CONTRACT_V1.md)
  and [integration contract](docs/OPERATOROS_ECOSYSTEM_INTEGRATION_CONTRACT.md).
  Keep exact-host short-lived single-use codes, host-only `Secure`/`HttpOnly`
  cookies, and tenant/module/object/role enforcement on the server. Never expose
  cross-tenant records, introduce module-local credentials, or treat client
  headers/UI hiding as authority.
- Use typed durable state, exact reads and evidenced retries when outcomes
  matter. No fake success, sample data presented as live, or assumed provider
  success. Keep provider pilot work and business payments separate from platform
  subscriptions. No live payments, number purchases, calls, sends, credentials,
  real customer data or provider enablement without separate authority.
- Use only disposable test data and the ordered
  [database release contract](apps/api/src/lib/database-release-contract.ts).
  Use `corepack pnpm db:plan` to inspect, never unapproved production SQL. Keep
  migrations additive, review apply/reapply and rollback, and follow
  [backup/restore](docs/DATABASE_BACKUP_RESTORE.md) for approved migration work.
  Child source snapshots under `apps/modules/*/source` are read-only reference;
  never run them or apply their migrations to OperatorOS.
- Preserve user work and secrets. No staging, publishing, production data change,
  or spending outside the authorized scope. See the release brief for the daily
  publish cap, exact build, acceptance and rollback checks.

## Finish the checkpoint
Record feature ID, exact revision, useful change, focused proof, remaining
blocker and next executable step. Update the ledger when evidence changes the
status; don't write long duplicate notes per edit. Distinguish coded, tested,
merged, staged, live and accepted. A green suite is not a commercial verdict.
