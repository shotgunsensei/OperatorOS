#!/usr/bin/env bash
# Signed local Food register proof; no physical cash or provider calls.
set -euo pipefail
umask 077
base=bda0bc9a981516c200e6f0cea50a25613e98c31f
base_tree=0e78a24e367699066b2595b8bcb140f20223d0da
if [[ ${CI:-} != true || ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${GITHUB_REPOSITORY:-} != shotgunsensei/OperatorOS || ${GITHUB_REF:-} != refs/heads/stage/operatoros-food-reviewed-stop-export ||
      ${PARITY_DATABASE_IS_DISPOSABLE:-} != 1 || ${RUNNER_TEMP:-} != /* || ${RUNNER_TEMP:-} == / ||
      ${GITHUB_WORKSPACE:-} != /* || ${GITHUB_WORKSPACE:-} == / ]]; then
  echo 'Refusing reviewed stop proof outside dedicated disposable hosted branch.' >&2; exit 1
fi
[[ ${PLAYWRIGHT_BROWSERS_PATH:-} == "${RUNNER_TEMP%/}/operatoros-food-stop-export-browsers" ]] || exit 1
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
[[ $repo == "$(realpath -- "$GITHUB_WORKSPACE")" ]] || exit 1
cd "$repo"
head="$(git rev-parse HEAD)"
[[ $head == "${GITHUB_SHA:-}" && "$(git rev-parse "$base^{tree}")" == "$base_tree" ]] || exit 1
git merge-base --is-ancestor "$base" "$head"
git diff --quiet && git diff --cached --quiet || exit 1
diff -u <(printf '%s\n' '.github/workflows/food-reviewed-stop-export.yml' 'scripts/ci/food-reviewed-stop-export.sh' 'apps/api/src/routes/food-register-stop-ledger-routes.ts' 'apps/api/test/food-register-station-api.test.ts' 'apps/web/src/lib/auth.ts' 'apps/web/src/components/industry/food-stop-ledger-export.ts' 'apps/web/src/components/industry/FoodTruckStopRegisterLedger.tsx' 'apps/web/e2e/food-stop-register-ledger-component.spec.ts' | sort) \
  <(git diff --name-only "$base" "$head" | sort)
artifact="$repo/build/food-reviewed-stop-export"
mkdir -p "$artifact"
git rev-parse HEAD HEAD^{tree} > "$artifact/revision.txt"
pg=/usr/lib/postgresql/16/bin
password=operatoros_stop_export_fixture_only
database=operatoros_stop_export_test
port=55467
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true
  GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted PARITY_DATABASE_IS_DISPOSABLE=1
  "RUNNER_TEMP=$RUNNER_TEMP" "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH"
  NODE_ENV=test APP_ENV=test OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled TRUST_PROXY=false
  SESSION_SECRET=stop-export-disposable-session-secret-only
  SSO_CODE_ENCRYPTION_SECRET=stop-export-disposable-sso-encryption-secret-only
  SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  OPERATOROS_BASE_URL=http://127.0.0.1:5000 INTERNAL_API_URL=http://127.0.0.1:5001
  E2E_API_URL=http://127.0.0.1:5001 E2E_WEB_URL=http://127.0.0.1:5000
  E2E_AUTO_START_WEB=0 E2E_PRODUCTION_HOSTS=0)
cleanup(){ "${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port" || true; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${isolated[@]}" PGPASSWORD="$password" bash scripts/ci/loopback-postgres.sh start "$port" "$database"
"${isolated[@]}" PGPASSWORD="$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U postgres -d "$database" -X -v ON_ERROR_STOP=1 \
 -v dbname="$database" -v fixture_password="$password" <<'SQL'
CREATE ROLE stop_export_fixture LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"dbname" OWNER TO stop_export_fixture;
SQL
"${isolated[@]}" PGPASSWORD="$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U stop_export_fixture -d "$database" -X -v ON_ERROR_STOP=1 -At \
 -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port() || '|' || (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication))::text FROM pg_roles WHERE rolname=current_user" \
 | grep -Fx "$database|stop_export_fixture|127.0.0.1|127.0.0.1|$port|true"
node_bin="$(command -v node)"
api_log="$artifact/signed-stop.log"
"${isolated[@]}" "DATABASE_URL=postgresql://stop_export_fixture:$password@127.0.0.1:$port/$database" \
 "$node_bin" --import tsx --test --test-concurrency=1 --test-reporter=tap apps/api/test/food-register-station-api.test.ts 2>&1 | tee "$api_log"
for line in '# tests 1' '# pass 1' '# fail 0' '# cancelled 0' '# skipped 0' '# todo 0'; do grep -Fxq "$line" "$api_log"; done
grep -Fq 'FT-review-export: signed manager exact review export' "$api_log"
"${isolated[@]}" "DATABASE_URL=postgresql://stop_export_fixture:$password@127.0.0.1:$port/$database" \
 PLAYWRIGHT_JSON_OUTPUT_FILE="$artifact/browser.json" pnpm --dir apps/web exec playwright test \
 --workers=1 --retries=0 --reporter=line,json e2e/food-stop-register-ledger-component.spec.ts \
 --grep '390px documented return reveals net amounts but requires a fresh manager review' 2>&1 | tee "$artifact/browser.log"
"$node_bin" --input-type=module - "$artifact/browser.json" <<'JS'
import fs from 'node:fs';import assert from 'node:assert/strict';
const p=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const specs=(p.suites??[]).flatMap(function collect(s){return [...(s.specs??[]),...(s.suites??[]).flatMap(collect)];});
assert.equal(specs.length,1);assert.equal(p.stats.expected,1);
for(const k of ['unexpected','flaky','skipped'])assert.equal(p.stats[k],0,k);
assert.equal(specs[0].tests.length,1);assert.equal(specs[0].tests[0].results.length,1);
assert.equal(specs[0].tests[0].results[0].status,'passed');assert.equal(specs[0].tests[0].results[0].retry,0);
JS
printf '%s\n' 'PASS: signed manager current reviewed stop export and 390px actual CSV/invalid scope/unknown/stale read denial. No deployment, physical cash or payment provider.' | tee "$artifact/verdict.txt"
