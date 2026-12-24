#!/usr/bin/env bash
# Proof of exactly the church_volunteer_interest/recovery slice, not a production deployment or
# a repeated full release gate. All tenant/provider data are synthetic.
set -euo pipefail
umask 077
base=69520b3d81ef5252e16f2059e45f88216aa42fe3
base_tree=ad5b1fb6136856dfdf9bc3b8139b22b3828650cd
if [[ ${CI:-} != true || ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${GITHUB_REF:-} != refs/heads/stage/operatoros-church-volunteer-interest ||
      ${PARITY_DATABASE_IS_DISPOSABLE:-} != 1 || ${RUNNER_TEMP:-} != /* || ${RUNNER_TEMP:-} == / ||
      ${GITHUB_WORKSPACE:-} != /* || ${GITHUB_WORKSPACE:-} == / ]]; then
  echo 'Refusing recovery qualification outside its disposable GitHub-hosted branch.' >&2
  exit 1
fi
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
[[ $repo == "$(realpath -- "$GITHUB_WORKSPACE")" ]] || exit 1
cd "$repo"
head="$(git rev-parse HEAD)"
[[ $head == "${GITHUB_SHA:-}" && "$(git rev-parse "$base^{tree}")" == "$base_tree" ]] || exit 1
git merge-base --is-ancestor "$base" "$head"
[[ -z $(git status --porcelain --untracked-files=no) ]] || exit 1
diff -u <(printf '%s\n' 'apps/api/src/routes/church-volunteer-interest-routes.ts' 'apps/api/src/routes/industry-operations-routes.ts' 'apps/web/src/components/industry/ChurchOperations.tsx' 'apps/web/src/components/pages/MyAppsPage.tsx' 'apps/web/src/components/industry/ChurchVolunteerInterest.tsx' 'apps/web/src/app/app/church-volunteer-interest/page.tsx' 'apps/web/e2e/church-volunteer-interest-exact-host.spec.ts' '.github/workflows/church-volunteer-interest-qualification.yml' 'scripts/ci/church-volunteer-interest-qualification.sh' | sort) <(git diff --name-only "$base" "$head" | sort)

node_bin="$(command -v node)"
pnpm_bin="$(command -v pnpm)"
[[ $("$node_bin" --version) == v20.19.5 && $("$pnpm_bin" --version) == 10.34.5 ]] || exit 1
[[ ${PLAYWRIGHT_BROWSERS_PATH:-} == "${RUNNER_TEMP%/}/operatoros-church-volunteer-interest-proof-chromium" ]] || exit 1
artifact="$repo/build/church-volunteer-interest-proof"
mkdir -p "$artifact"
printf '%s\n' "head=$head" "base_tree=$base_tree" "base=$base" > "$artifact/revisions.txt"
pg=/usr/lib/postgresql/16/bin
password=operatoros_church_volunteer_interest_fixture_only
database=operatoros_church_volunteer_interest_recovery_test
port=55473
# The same guarded local harness as the full gate. Do not inherit any provider
# credentials, paid-operation switches, outbound proxies, or production DB.
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true
  GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted "RUNNER_TEMP=$RUNNER_TEMP"
  "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" NEXT_TELEMETRY_DISABLED=1
  PARITY_DATABASE_IS_DISPOSABLE=1 OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled
  SESSION_SECRET=church_volunteer_interest-disposable-session-secret-only
  SSO_CODE_ENCRYPTION_SECRET=church_volunteer_interest-disposable-sso-encryption-secret-only
  SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  "DATABASE_URL=postgresql://church_volunteer_interest_fixture:$password@127.0.0.1:$port/$database"
  "OPERATOROS_RELEASE_COMMIT=$head")
localenv=(APP_ENV=test NODE_ENV=test TRUST_PROXY=false
  OPERATOROS_BASE_URL=http://127.0.0.1:5000 INTERNAL_API_URL=http://127.0.0.1:5001
  E2E_API_URL=http://127.0.0.1:5001 E2E_WEB_URL=http://127.0.0.1:5000
  E2E_AUTO_START_WEB=0 E2E_PRODUCTION_HOSTS=0)
runtimeenv=(APP_ENV=production NODE_ENV=production TRUST_PROXY=true
  ADMIN_EMAIL=church_volunteer_interest-fixture-admin@example.invalid ADMIN_PASSWORD=church_volunteer_interest-fixture-admin-password-only
  OPERATOROS_BASE_URL=https://operatoros.net OPERATOROS_APPS_URL=https://app.operatoros.net/
  INTERNAL_API_URL=http://localhost:5001
  TRADEFLOWKIT_URL=https://tradeflowkit.operatoros.net TORQUESHED_URL=https://torqueshed.operatoros.net
  TECHDECK_URL=https://techdeck.operatoros.net PULSEDESK_URL=https://pulsedesk.operatoros.net
  FAULTLINELAB_URL=https://faultlinelab.operatoros.net OPERATOR_POOL_HALL_URL=https://operatorpoolhall.operatoros.net
  NINJA_POOL_HALL_URL=https://operatorpoolhall.operatoros.net BRANDFORGEOS_URL=https://brandforgeos.operatoros.net
  SNAPPROOFOS_URL=https://snapproofos.operatoros.net STUDYFORGE_AI_URL=https://studyforge-ai.operatoros.net
  DEPLOY_OPS_URL=https://deployops.operatoros.net NINJA_LAUNCH_KIT_URL=https://deployops.operatoros.net
  CALLCOMMAND_AI_URL=https://callcommand-ai.operatoros.net SCRIPT_OPS_URL=https://scriptops.operatoros.net
  NINJAMATION_URL=https://scriptops.operatoros.net OUTCALL_URL=https://outcall.operatoros.net)

runtime_pid= proxy_pid=
cleanup(){
  [[ -z "$proxy_pid" ]] || { kill -TERM "$proxy_pid" 2>/dev/null || true; wait "$proxy_pid" || true; }
  [[ -z "$runtime_pid" ]] || { kill -TERM "$runtime_pid" 2>/dev/null || true; wait "$runtime_pid" || true; }
  "${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port" || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${isolated[@]}" "PGPASSWORD=$password" bash scripts/ci/loopback-postgres.sh start "$port" "$database"
"${isolated[@]}" "PGPASSWORD=$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U postgres -d "$database" -X -v ON_ERROR_STOP=1 \
  -v fixture_password="$password" -v dbname="$database" <<'SQL'
CREATE ROLE church_volunteer_interest_fixture LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"dbname" OWNER TO church_volunteer_interest_fixture;
SQL
"${isolated[@]}" "PGPASSWORD=$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U church_volunteer_interest_fixture -d "$database" -X -v ON_ERROR_STOP=1 -Atq \
 -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port() || '|' || (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication))::text FROM pg_roles WHERE rolname=current_user" \
 | grep -Fx "$database|church_volunteer_interest_fixture|127.0.0.1|127.0.0.1|$port|true"


# Production-shaped compile plus disposable-only v137 (no new schema).
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" scripts/generate-release-metadata.mjs
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" verify:techdeck:resolution-contract
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" build 2>&1 | tee "$artifact/build.log"
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" --dir apps/api exec tsc --noEmit 2>&1 | tee "$artifact/api-typecheck.log"
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" --dir apps/web exec tsc --noEmit 2>&1 | tee "$artifact/web-typecheck.log"
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" --import tsx apps/api/src/scripts/database-release.ts --plan > "$artifact/migration-plan.json"
"$node_bin" --input-type=module -e 'import fs from "node:fs";import assert from "node:assert/strict";const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));assert.equal(p.contract.releaseVersion,137);assert.equal(p.steps.length,137);assert.equal(p.contract.destructive,false);' "$artifact/migration-plan.json"
"${isolated[@]}" "${runtimeenv[@]}" OPERATOROS_DATABASE_RELEASE_MODE=apply "$node_bin" --import tsx apps/api/src/scripts/database-release.ts --apply 2>&1 | tee "$artifact/disposable-db-apply.log"
tenant="$("$node_bin" -e 'console.log(require("node:crypto").randomUUID())')"
exactenv=(OPERATOROS_CH_VOLUNTEER_INTEREST_ENABLED=1 "OPERATOROS_CH_VOLUNTEER_INTEREST_PILOT_TENANT_ID=$tenant"
  E2E_PRODUCTION_HOSTS=1 E2E_PROXY_PORT=443 E2E_PROXY_HOST=127.0.0.1 E2E_PROXY_TARGET=http://127.0.0.1:5000
  E2E_WEB_URL=http://127.0.0.1:5000 E2E_API_URL=http://127.0.0.1:5001 E2E_ROOT_URL=https://operatoros.net
  E2E_APP_URL=https://app.operatoros.net E2E_AUTO_START_WEB=0 E2E_WEB_BASE_URL=https://operatoros.net
  PORT=5000 API_PORT=5001 TRUST_PROXY=1 ALLOW_LEGACY_SSO_ROLLBACK=false OPERATOROS_SELF_SERVICE_TRIALS_ENABLED=false)
"${isolated[@]}" "${runtimeenv[@]}" "${exactenv[@]}" "$node_bin" scripts/start-unified-runtime.mjs > "$artifact/runtime.log" 2>&1 &
runtime_pid=$!
for i in $(seq 1 180); do
  kill -0 "$runtime_pid" || { tail -80 "$artifact/runtime.log"; exit 1; }
  if curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:5000/api/health >/dev/null 2>&1; then break; fi
  sleep 1
done
curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:5000/api/health >/dev/null
"${isolated[@]}" "${runtimeenv[@]}" "${exactenv[@]}" "$node_bin" apps/web/e2e/production-host-proxy.mjs > "$artifact/exact-host-proxy.log" 2>&1 &
proxy_pid=$!
for i in $(seq 1 30); do
  kill -0 "$proxy_pid" || { tail -80 "$artifact/exact-host-proxy.log"; exit 1; }
  if timeout 1 bash -c '</dev/tcp/127.0.0.1/443' >/dev/null 2>&1; then break; fi
  sleep 1
done
timeout 1 bash -c '</dev/tcp/127.0.0.1/443'
"${isolated[@]}" "${runtimeenv[@]}" "${exactenv[@]}" PLAYWRIGHT_JSON_OUTPUT_FILE="$artifact/browser.json" "$pnpm_bin" --dir apps/web exec playwright test --retries=0 --workers=1 --reporter=line,json e2e/church-volunteer-interest-exact-host.spec.ts 2>&1 | tee "$artifact/browser.log"
"$node_bin" --input-type=module - "$artifact/browser.json" <<'JS'
import fs from 'node:fs';
import assert from 'node:assert/strict';
const report=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const specs=(report.suites??[]).flatMap(function collect(s){return [...(s.specs??[]),...(s.suites??[]).flatMap(collect)]});
assert.equal(specs.length,1);assert.equal(report.stats.expected,1);
for(const key of ['unexpected','flaky','skipped'])assert.equal(report.stats[key],0,key);
assert.equal(specs[0].tests.length,1);assert.equal(specs[0].tests[0].status,'expected');
assert.equal(specs[0].tests[0].results.length,1);assert.equal(specs[0].tests[0].results[0].status,'passed');
assert.equal(specs[0].tests[0].results[0].retry,0);
JS
echo 'PASS: signed phone adult and desktop coordinator, narrow consent and exact linked roster review, loss/recovery, membership revocation, no new role or assignment. No production activation or deployment.' | tee "$artifact/verdict.txt"
