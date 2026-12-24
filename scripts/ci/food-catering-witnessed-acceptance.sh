#!/usr/bin/env bash
# Proof of exactly the activation/recovery slice, not a production deployment or
# a repeated full release gate. All tenant/provider data are synthetic.
set -euo pipefail
umask 077
base=f3ff01fb56bfbac81f63fb17d9baf35d3eaeb0b8
base_tree=db36be9a1904bda84a1d219dcbe30dbc931cdef7
if [[ ${CI:-} != true || ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${GITHUB_REF:-} != refs/heads/stage/operatoros-food-catering-witnessed-acceptance ||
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
# Red checkpoint has only isolated harness and new test; subsequent exact product diff is allow-listed.
git diff --name-only "$base" "$head" | while read -r path; do
  case "$path" in
    .github/workflows/food-catering-witnessed-acceptance.yml|scripts/ci/food-catering-witnessed-acceptance.sh|apps/web/e2e/food-register-exact-host.spec.ts|apps/api/src/lib/industry/food-catering-witnessed-acceptance.ts|apps/api/src/routes/food-catering-routes.ts|apps/api/src/lib/database-release.ts|apps/api/src/lib/database-release-contract.ts|apps/web/src/lib/auth.ts|apps/web/src/components/industry/FoodTruckCatering.tsx|apps/web/src/components/industry/FoodTruckCateringWitnessedAcceptance.tsx) ;;
    *) echo "Unexpected changed path: $path" >&2; exit 1;;
  esac
done
node_bin="$(command -v node)"
pnpm_bin="$(command -v pnpm)"
[[ $("$node_bin" --version) == v20.19.5 && $("$pnpm_bin" --version) == 10.34.5 ]] || exit 1
[[ ${PLAYWRIGHT_BROWSERS_PATH:-} == "${RUNNER_TEMP%/}/operatoros-food-catering-witness-chromium" ]] || exit 1
artifact="$repo/build/food-catering-witnessed-acceptance"
mkdir -p "$artifact"
printf '%s\n' "head=$head" "base_tree=$base_tree" "base=$base" > "$artifact/revisions.txt"
pg=/usr/lib/postgresql/16/bin
password=operatoros_food_catering_witness_fixture_only
database=operatoros_food_catering_witness_test
port=55477
# The same guarded local harness as the full gate. Do not inherit any provider
# credentials, paid-operation switches, outbound proxies, or production DB.
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true
  GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted "RUNNER_TEMP=$RUNNER_TEMP"
  "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" NEXT_TELEMETRY_DISABLED=1
  PARITY_DATABASE_IS_DISPOSABLE=1 OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled
  SESSION_SECRET=activation-disposable-session-secret-only
  SSO_CODE_ENCRYPTION_SECRET=activation-disposable-sso-encryption-secret-only
  SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  "DATABASE_URL=postgresql://food_catering_witness_fixture:$password@127.0.0.1:$port/$database"
  "OPERATOROS_RELEASE_COMMIT=$head")
localenv=(APP_ENV=test NODE_ENV=test TRUST_PROXY=false
  OPERATOROS_BASE_URL=http://127.0.0.1:5000 INTERNAL_API_URL=http://127.0.0.1:5001
  E2E_API_URL=http://127.0.0.1:5001 E2E_WEB_URL=http://127.0.0.1:5000
  E2E_AUTO_START_WEB=0 E2E_PRODUCTION_HOSTS=0)
runtimeenv=(APP_ENV=production NODE_ENV=production TRUST_PROXY=true
  ADMIN_EMAIL=activation-fixture-admin@example.invalid ADMIN_PASSWORD=activation-fixture-admin-password-only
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

cleanup(){ "${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port" || true; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if ! "${isolated[@]}" "PGPASSWORD=$password" bash scripts/ci/loopback-postgres.sh start "$port" "$database"; then
  # Only the owned temporary local cluster; preserve failure diagnostics.
  log="${RUNNER_TEMP%/}/operatoros-ci-pg-$port/postgres.log"
  if [[ -f "$log" && ! -L "$log" ]]; then cp -- "$log" "$artifact/postgres-start.log"; cat -- "$artifact/postgres-start.log" >&2; fi
  exit 1
fi
"${isolated[@]}" "PGPASSWORD=$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U postgres -d "$database" -X -v ON_ERROR_STOP=1 \
  -v fixture_password="$password" -v dbname="$database" <<'SQL'
CREATE ROLE food_catering_witness_fixture LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"dbname" OWNER TO food_catering_witness_fixture;
SQL
"${isolated[@]}" "PGPASSWORD=$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U food_catering_witness_fixture -d "$database" -X -v ON_ERROR_STOP=1 -Atq \
 -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port() || '|' || (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication))::text FROM pg_roles WHERE rolname=current_user" \
 | grep -Fx "$database|food_catering_witness_fixture|127.0.0.1|127.0.0.1|$port|true"

# Minimal real build needed by start-unified-runtime plus existing generated
# production metadata and SDK/API/web/runner output. No full release gate.
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" scripts/generate-release-metadata.mjs
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" verify:techdeck:resolution-contract
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" build 2>&1 | tee "$artifact/build.log"
# Exact current v137 release plan on this empty dedicated cluster, before the
# start script's own read-only verification. No schema switch on any real DB.
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" --import tsx apps/api/src/scripts/database-release.ts --plan > "$artifact/migration-plan.json"
"$node_bin" --input-type=module -e 'import fs from "node:fs";import assert from "node:assert/strict";const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));assert.equal(p.contract.releaseVersion,137);assert.equal(p.steps.length,137);assert.equal(p.steps.at(-1).id,"food_catering_witnessed_acceptance");assert.equal(p.contract.destructive,false);assert.equal(p.contract.rollback,"restore-to-new-database-and-switch-traffic");' "$artifact/migration-plan.json"
"${isolated[@]}" "${runtimeenv[@]}" OPERATOROS_DATABASE_RELEASE_MODE=apply "$node_bin" --import tsx apps/api/src/scripts/database-release.ts --apply 2>&1 | tee "$artifact/disposable-db-apply.log"
# Reapply the single additive step to an existing database and verify the complete contract.
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" --import tsx --input-type=module -e 'import {ensureFoodCateringWitnessedAcceptance,verifyFoodCateringWitnessedAcceptance} from "./apps/api/src/lib/industry/food-catering-witnessed-acceptance.ts"; import {databasePool} from "./apps/api/src/db.ts"; try {await ensureFoodCateringWitnessedAcceptance();await verifyFoodCateringWitnessedAcceptance();} finally {await databasePool.end();}' | tee "$artifact/disposable-db-reapply.log"
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" --import tsx apps/api/src/scripts/database-release.ts --verify-current | tee "$artifact/disposable-db-verify.log"
# Use existing guarded exact-host suite with one name filter (not full gate).
# The selected fresh pilot tenant is allocated inside its runner. Require no
# retry/flaky outcome and exactly one passed test.
"${isolated[@]}" "${runtimeenv[@]}" OPERATOROS_FOOD_CATERING_ACCEPTANCE_ENABLED=1 PARITY_BROWSER_GREP='Food Truck exact-host manager-witnessed quote acceptance' E2E_PROXY_PORT=443 \
 "$node_bin" scripts/parity/run-browser-tests.mjs --suite e2e 2>&1 | tee "$artifact/food-signed-exact-host.log"
grep -Fq 'Food Truck exact-host manager-witnessed quote acceptance' "$artifact/food-signed-exact-host.log"
grep -Eq '(^|[[:space:]])1 passed[[:space:]]*\(' "$artifact/food-signed-exact-host.log"
if grep -Eiq '\(retry #[1-9]|[0-9]+ flaky|[0-9]+ skipped|[0-9]+ failed' "$artifact/food-signed-exact-host.log"; then
  echo 'Focused witnessed acceptance did not pass on the first attempt.' >&2; exit 1
fi
"${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port"
printf '%s\n' 'PASS: signed disposable PG/phone+desktop witnessed catering acceptance, exact replay and role/tenant isolation; no cash, invoice, payment or external sends. No full release gate or deployment.' | tee "$artifact/verdict.txt"
