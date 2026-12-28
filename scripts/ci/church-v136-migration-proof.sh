#!/usr/bin/env bash
# Prove the release CLI on an isolated, disposable GitHub-hosted PostgreSQL 16
# cluster; never deploy or apply against an existing, external or caller DB.
set -euo pipefail
umask 077
base=d35eee8fcf27b6073ec26937aef1291a88cfb89e
plan=6df67e4b3f5ebb49184f2c482eb725d37c72af20
plan_tree=9d36ca829e2fb2805a731172edff2dce2bc4bf0b
if [[ ${CI:-} != true || ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${GITHUB_REF:-} != refs/heads/stage/operatoros-v136-church-migration-plan-dec23 ||
      ${PARITY_DATABASE_IS_DISPOSABLE:-} != 1 || ${RUNNER_TEMP:-} != /* || ${RUNNER_TEMP:-} == / ||
      ${GITHUB_WORKSPACE:-} != /* || ${GITHUB_WORKSPACE:-} == / ]]; then
  echo 'Refusing migration proof outside the dedicated disposable GitHub-hosted branch.' >&2
  exit 1
fi
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
[[ $repo == "$(realpath -- "$GITHUB_WORKSPACE/migration-proof-checkout")" ]] || exit 1
cd "$repo"
head="$(git rev-parse HEAD)"
[[ $head == "${GITHUB_SHA:-}" && "$(git rev-parse "$plan^{tree}")" == "$plan_tree" &&
   "$(git rev-parse "$plan^")" == "$base" ]] || exit 1
git merge-base --is-ancestor "$plan" "$head"
[[ -z $(git status --porcelain --untracked-files=no) ]] || exit 1
changed=(apps/api/src/lib/database-release-contract.ts apps/api/src/lib/database-release.ts apps/api/test/database-release-contract.test.ts)
diff -u <(printf '%s\n' "${changed[@]}" | sort) <(git diff --name-only "$base" "$plan" | sort)
# Pin the migration source: the only branch additions after the plan are the
# workflow and proof script. No unrelated code can enter this rehearsal.
diff -u <(printf '%s\n' '.github/workflows/church-v136-migration-proof.yml' 'scripts/ci/church-v136-migration-proof.sh' | sort) \
     <(git diff --name-only "$plan" "$head" | sort)

node_bin="$(command -v node)"
[[ $("$node_bin" --version) == v20.19.5 && $(pnpm --version) == 10.34.5 ]] || exit 1
pg=/usr/lib/postgresql/16/bin
password=operatoros_church_migration_fixture_only
database=operatoros_church_v136_test
port=55455
artifact="$repo/build/church-v136-migration-proof"
mkdir -p "$artifact"
printf '%s\n' "head=$head" "v134=$base" "migration_plan=$plan" "plan_tree=$plan_tree" > "$artifact/revisions.txt"

# Only fabricated credentials and loopback are exposed to child processes.
# Deliberately absent: admin/demo passwords, provider credentials, pilot key,
# giving tenant allowlist, purge worker enablement, external or production URL.
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true NODE_ENV=test APP_ENV=test
  GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted "RUNNER_TEMP=$RUNNER_TEMP"
  PARITY_DATABASE_IS_DISPOSABLE=1 OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled TRUST_PROXY=false
  SESSION_SECRET=church-migration-disposable-session-secret-only
  SSO_CODE_ENCRYPTION_SECRET=church-migration-disposable-sso-secret-only
  SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  ADMIN_EMAIL=never-created-admin@example.invalid DEMO_EMAIL=never-created-demo@example.invalid
  OPERATOROS_BASE_URL=http://127.0.0.1:5000 INTERNAL_API_URL=http://127.0.0.1:5001
  "DATABASE_URL=postgresql://church_fixture:$password@127.0.0.1:$port/$database")
restore_sources() { git restore --source="$head" --worktree -- "${changed[@]}"; }
cleanup() {
  restore_sources || true
  "${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port" || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${isolated[@]}" "PGPASSWORD=$password" bash scripts/ci/loopback-postgres.sh start "$port" "$database"
"${isolated[@]}" "PGPASSWORD=$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U postgres -d "$database" -X -v ON_ERROR_STOP=1 \
  -v fixture_password="$password" -v dbname="$database" <<'SQL'
CREATE ROLE church_fixture LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"dbname" OWNER TO church_fixture;
SQL
psql_fixture() {
  "${isolated[@]}" "PGPASSWORD=$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U church_fixture -d "$database" -X -v ON_ERROR_STOP=1 -Atq "$@"
}
psql_fixture -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port() || '|' || (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication))::text FROM pg_roles WHERE rolname=current_user" \
  | grep -Fx "$database|church_fixture|127.0.0.1|127.0.0.1|$port|true"

cli=apps/api/src/scripts/database-release.ts
db_plan() { "${isolated[@]}" "$node_bin" --import tsx "$cli" --plan > "$artifact/$1.json"; }
db_apply() {
  "${isolated[@]}" OPERATOROS_DATABASE_RELEASE_MODE=apply "$node_bin" --import tsx "$cli" --apply 2>&1 | tee "$artifact/$1.log"
}
db_verify() {
  "${isolated[@]}" "$node_bin" --import tsx "$cli" --verify-current 2>&1 | tee "$artifact/$1.log"
  grep -Fq "current v$2/$2 verified" "$artifact/$1.log"
}
# Only these 3 paths differ between the old and new revision; temporarily read
# the real old version in the dedicated temporary checkout for the real v134 apply.
git restore --source="$base" --worktree -- "${changed[@]}"
git diff --exit-code "$base" -- "${changed[@]}"
db_plan plan-v134
db_apply apply-v134
db_verify verify-v134 134
psql_fixture -c "SELECT to_regnamespace('church_private_care') IS NULL AND to_regclass('church_giving_finance_grants') IS NULL AND to_regclass('church_giving_funds') IS NULL AND to_regclass('church_giving_events') IS NULL AND to_regnamespace('hoa_journal_close_pilot') IS NULL" | grep -Fx t

# Existing synthetic accounts, tenant, real memberships, and business rows
# (including separate tenants) exercise the real schema before upgrade.
psql_fixture <<'SQL'
INSERT INTO users(id,email,password_hash,name,status) VALUES
 ('00000000-0000-4000-8000-000000000001','migration-fixture-one@example.invalid','non-login-fixture','Migration fixture one','active'),
 ('00000000-0000-4000-8000-000000000002','migration-fixture-two@example.invalid','non-login-fixture','Migration fixture two','active');
INSERT INTO tenants(id,name,slug,type,owner_user_id,metadata) VALUES
 ('00000000-0000-4000-8100-000000000001','Fixture tenant one','personal-00000000-0000-4000-8000-000000000001','personal','00000000-0000-4000-8000-000000000001','{"migration":"one"}'),
 ('00000000-0000-4000-8100-000000000002','Fixture tenant two','personal-00000000-0000-4000-8000-000000000002','personal','00000000-0000-4000-8000-000000000002','{"migration":"two"}');
UPDATE users SET current_tenant_id=CASE id WHEN '00000000-0000-4000-8000-000000000001' THEN '00000000-0000-4000-8100-000000000001' ELSE '00000000-0000-4000-8100-000000000002' END
 WHERE id IN ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
INSERT INTO tenant_users(id,tenant_id,user_id,role) VALUES
 ('00000000-0000-4000-8200-000000000001','00000000-0000-4000-8100-000000000001','00000000-0000-4000-8000-000000000001','owner'),
 ('00000000-0000-4000-8200-000000000002','00000000-0000-4000-8100-000000000002','00000000-0000-4000-8000-000000000002','owner');
INSERT INTO tradeflowkit_customers(id,tenant_id,created_by_user_id,name,notes,version) VALUES
 ('00000000-0000-4000-8300-000000000001','00000000-0000-4000-8100-000000000001','00000000-0000-4000-8000-000000000001','Synthetic business one','Keep exact pre-migration note',7),
 ('00000000-0000-4000-8300-000000000002','00000000-0000-4000-8100-000000000002','00000000-0000-4000-8000-000000000002','Synthetic business two','Keep separate tenant note',9);
SQL
snapshot() {
  local target="$artifact/$1.json"
  psql_fixture > "$target" <<'SQL'
SELECT jsonb_build_object(
  'users',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM users t WHERE id IN ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002')),
  'tenants',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM tenants t WHERE id IN ('00000000-0000-4000-8100-000000000001','00000000-0000-4000-8100-000000000002')),
  'memberships',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM tenant_users t WHERE tenant_id IN ('00000000-0000-4000-8100-000000000001','00000000-0000-4000-8100-000000000002')),
  'business',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM tradeflowkit_customers t WHERE tenant_id IN ('00000000-0000-4000-8100-000000000001','00000000-0000-4000-8100-000000000002')));
SQL
  "$node_bin" --input-type=module -e 'import {readFileSync} from "node:fs"; import assert from "node:assert/strict"; const m=JSON.parse(readFileSync(process.argv[1],"utf8")); for(const k of ["users","tenants","memberships","business"])assert.equal(m[k]?.length,2,k);' "$target"
}
snapshot baseline-v134
restore_sources
git diff --exit-code "$head" -- "${changed[@]}"
git diff --exit-code "$plan" -- "${changed[@]}"
db_plan plan-v136
"$node_bin" --input-type=module - "$artifact" <<'JS'
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.argv[2];
const read=name=>JSON.parse(readFileSync(root+'/'+name+'.json','utf8'));
const a=read('plan-v134'),b=read('plan-v136');
assert.equal(a.contract.releaseVersion,134);
assert.equal(b.contract.releaseVersion,136);
assert.equal(a.steps.length,134);
assert.equal(b.steps.length,136);
assert.deepEqual(b.contract,{...a.contract,releaseVersion:136});
assert.equal(b.contract.destructive,false);
assert.deepEqual(b.steps.slice(0,134),a.steps);
assert.equal(createHash('sha256').update(JSON.stringify(a.steps)).digest('hex'),'6f2a8f7d4be3b45a710ba1dc809dfe91834d8db79f639d323e4e85df636124fb');
assert.deepEqual(b.steps.slice(134),[
 {id:'church_private_care_pilot',kind:'ddl'},
 {id:'church_giving_aggregate_ledger_pilot',kind:'ddl'},
]);
assert.equal(new Set(b.steps.map(x=>x.id)).size,136);
console.log('Exact v134 ordered prefix and only two additive v136 steps verified.');
JS
# Verify without apply first: it must fail specifically because the two new
# stores do not exist, not because old rows were removed or DB is unreachable.
if "${isolated[@]}" "$node_bin" --import tsx "$cli" --verify-current > "$artifact/pre-upgrade-v136-expected-failure.log" 2>&1; then
  echo 'Unexpected success verifying v136 against v134.' >&2; exit 1
fi
grep -Fq 'Church private-care schema is unavailable.' "$artifact/pre-upgrade-v136-expected-failure.log"

check_inactive() {
  psql_fixture <<'SQL' | grep -Fx t
SELECT
 (SELECT count(*)=0 FROM church_private_care.policies) AND
 (SELECT count(*)=0 FROM church_private_care.recipients) AND
 (SELECT count(*)=0 FROM church_private_care.cases) AND
 (SELECT count(*)=0 FROM church_private_care.consent_events) AND
 (SELECT count(*)=0 FROM church_giving_finance_grants) AND
 (SELECT count(*)=0 FROM church_giving_funds) AND
 (SELECT count(*)=0 FROM church_giving_events) AND
 to_regnamespace('hoa_journal_close_pilot') IS NULL AND
 (SELECT count(*)=0 FROM users WHERE email IN ('never-created-admin@example.invalid','never-created-demo@example.invalid'));
SQL
  # Default-off column values must hold even if someone creates a new policy.
  # This assertion is rolled back; no tenant was activated or policy retained.
  psql_fixture <<'SQL' | grep -Fx 'false|false'
BEGIN;
INSERT INTO church_private_care.policies(tenant_id,retention_hours,roster_hours)
 VALUES('00000000-0000-4000-8100-000000000001',48,24)
 RETURNING enabled::text || '|' || purge_expired_content::text;
ROLLBACK;
SQL
}
db_apply upgrade-v136
db_verify verify-v136 136
check_inactive
snapshot upgraded-v136
cmp "$artifact/baseline-v134.json" "$artifact/upgraded-v136.json"
db_apply reapply-v136
db_verify reverify-v136 136
check_inactive
snapshot reapplied-v136
cmp "$artifact/baseline-v134.json" "$artifact/reapplied-v136.json"

# Real runtime default decisions, not just DDL defaults. No key or activation
# env exists; giving's actual mount must return disabled without adding routes.
"${isolated[@]}" "$node_bin" --import tsx --input-type=module <<'JS' | tee "$artifact/default-off.log"
import assert from 'node:assert/strict';
import {churchCareKey,churchCarePolicy} from './apps/api/src/lib/industry/church-care-consent-store.ts';
import {mountChurchGivingLedgerIfEnabled} from './apps/api/src/routes/church-giving-ledger-routes.ts';
import {databasePool} from './apps/api/src/db.ts';
try {
  assert.equal(churchCareKey(),null);
  assert.equal(process.env.CHURCH_CARE_PURGE_WORKER_ENABLED,undefined);
  assert.ok(!(await churchCarePolicy(databasePool,'00000000-0000-4000-8100-000000000001')));
  assert.equal(await mountChurchGivingLedgerIfEnabled(new Proxy({}, {get(){throw new Error('Default-off giving touched route registration');}})), 'disabled');
  console.log('No care key, policy or purge worker; no giving route mount or finance grants.');
} finally { await databasePool.end(); }
JS
git diff --exit-code "$head" -- "${changed[@]}"
"${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port"
printf '%s\n' 'PASS: actual disposable v134 -> v136, exact prefix, read-only verify, second apply and unchanged synthetic rows; both pilots default off.' | tee "$artifact/verdict.txt"
