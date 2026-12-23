#!/usr/bin/env bash
# Proof of exactly the activation/recovery slice, not a production deployment or
# a repeated full release gate. All tenant/provider data are synthetic.
set -euo pipefail
umask 077
base=d35eee8fcf27b6073ec26937aef1291a88cfb89e
source=ddf70b808fd59a433bbd4a11f393b3cdae896af0
source_tree=9d0d76607e768fb90d72cb6469e740a998ca4beb
if [[ ${CI:-} != true || ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${GITHUB_REF:-} != refs/heads/stage/operatoros-dec24-activation-recovery-next ||
      ${PARITY_DATABASE_IS_DISPOSABLE:-} != 1 || ${RUNNER_TEMP:-} != /* || ${RUNNER_TEMP:-} == / ||
      ${GITHUB_WORKSPACE:-} != /* || ${GITHUB_WORKSPACE:-} == / ]]; then
  echo 'Refusing recovery qualification outside its disposable GitHub-hosted branch.' >&2
  exit 1
fi
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
[[ $repo == "$(realpath -- "$GITHUB_WORKSPACE")" ]] || exit 1
cd "$repo"
head="$(git rev-parse HEAD)"
[[ $head == "${GITHUB_SHA:-}" && "$(git rev-parse "$source^{tree}")" == "$source_tree" &&
   "$(git rev-parse "$source^")" == "$base" ]] || exit 1
git merge-base --is-ancestor "$source" "$head"
[[ -z $(git status --porcelain --untracked-files=no) ]] || exit 1
diff -u <(printf '%s\n' '.github/workflows/activation-recovery-qualification.yml' 'scripts/ci/activation-recovery-qualification.sh' | sort) \
     <(git diff --name-only "$source" "$head" | sort)
[[ $(git diff --name-only "$base" "$source" | wc -l) == 15 ]] || exit 1
git diff --exit-code "$source" "$head" -- apps scripts/parity scripts/start-unified-runtime.mjs package.json pnpm-lock.yaml

node_bin="$(command -v node)"
pnpm_bin="$(command -v pnpm)"
[[ $("$node_bin" --version) == v20.19.5 && $("$pnpm_bin" --version) == 10.34.5 ]] || exit 1
[[ ${PLAYWRIGHT_BROWSERS_PATH:-} == "${RUNNER_TEMP%/}/operatoros-activation-proof-chromium" ]] || exit 1
artifact="$repo/build/activation-recovery-proof"
mkdir -p "$artifact"
printf '%s\n' "head=$head" "source=$source" "source_tree=$source_tree" "base=$base" > "$artifact/revisions.txt"
pg=/usr/lib/postgresql/16/bin
password=operatoros_activation_fixture_only
database=operatoros_activation_recovery_test
port=55456
# The same guarded local harness as the full gate. Do not inherit any provider
# credentials, paid-operation switches, outbound proxies, or production DB.
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true
  GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted "RUNNER_TEMP=$RUNNER_TEMP"
  "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" NEXT_TELEMETRY_DISABLED=1
  PARITY_DATABASE_IS_DISPOSABLE=1 OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled
  SESSION_SECRET=activation-disposable-session-secret-only
  SSO_CODE_ENCRYPTION_SECRET=activation-disposable-sso-encryption-secret-only
  SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  "DATABASE_URL=postgresql://activation_fixture:$password@127.0.0.1:$port/$database"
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
"${isolated[@]}" "PGPASSWORD=$password" bash scripts/ci/loopback-postgres.sh start "$port" "$database"
"${isolated[@]}" "PGPASSWORD=$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U postgres -d "$database" -X -v ON_ERROR_STOP=1 \
  -v fixture_password="$password" -v dbname="$database" <<'SQL'
CREATE ROLE activation_fixture LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"dbname" OWNER TO activation_fixture;
SQL
"${isolated[@]}" "PGPASSWORD=$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U activation_fixture -d "$database" -X -v ON_ERROR_STOP=1 -Atq \
 -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port() || '|' || (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication))::text FROM pg_roles WHERE rolname=current_user" \
 | grep -Fx "$database|activation_fixture|127.0.0.1|127.0.0.1|$port|true"

# Twenty-one exact tests, four selected files. Require every one to pass without
# the broader API glob, unrelated unit tests, or any provider calls.
"${isolated[@]}" "${localenv[@]}" "$node_bin" --import tsx --test --test-reporter=tap --test-concurrency=1 \
 apps/api/test/telephony-rest-credentials.test.ts \
 apps/api/test/callcommand-commercial-security-contract.test.ts \
 apps/api/test/callcommand-transfer-check-race.test.ts \
 apps/web/test/callcommand-transfer-verification.test.ts 2>&1 | tee "$artifact/selected-unit.log"
grep -Fxq '# tests 21' "$artifact/selected-unit.log"
grep -Fxq '# pass 21' "$artifact/selected-unit.log"
for outcome in fail cancelled skipped todo; do grep -Fxq "# $outcome 0" "$artifact/selected-unit.log"; done

# Both synthetic component specs have exactly 16 tests total; no runtime build
# necessary for these, no real API/provider traffic. JSON checks reject skipped,
# flaky, intercepted missing results or an unexpectedly different selection.
"${isolated[@]}" "${localenv[@]}" PLAYWRIGHT_JSON_OUTPUT_FILE="$artifact/component-results.json" \
 "$pnpm_bin" --dir apps/web exec playwright test --retries=0 --workers=1 --reporter=line,json \
 e2e/outcall-readiness-component.spec.ts e2e/callcommand-workspace-retry-component.spec.ts \
 2>&1 | tee "$artifact/components.log"
"$node_bin" --input-type=module - "$artifact/component-results.json" <<'JS'
import fs from 'node:fs';
import assert from 'node:assert/strict';
const report=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const specs=(report.suites??[]).flatMap(function collect(suite){return [...(suite.specs??[]),...(suite.suites??[]).flatMap(collect)];});
assert.equal(specs.length,16);
assert.equal(report.stats.expected,16);
for(const key of ['unexpected','flaky','skipped'])assert.equal(report.stats[key],0,key);
assert.equal(specs.filter(s=>s.file.endsWith('outcall-readiness-component.spec.ts')).length,15);
assert.equal(specs.filter(s=>s.file.endsWith('callcommand-workspace-retry-component.spec.ts')).length,1);
for(const s of specs){assert.equal(s.tests.length,1,s.title);const [t]=s.tests;assert.equal(t.status,'expected',s.title);assert.equal(t.results.length,1,s.title);assert.equal(t.results[0].status,'passed',s.title);assert.equal(t.results[0].retry,0,s.title);}
JS
# Minimal real build needed by start-unified-runtime plus existing generated
# production metadata and SDK/API/web/runner output. No full release gate.
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" scripts/generate-release-metadata.mjs
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" verify:techdeck:resolution-contract
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" build 2>&1 | tee "$artifact/build.log"
# Exact current v134 release plan on this empty dedicated cluster, before the
# start script's own read-only verification. No schema switch on any real DB.
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" --import tsx apps/api/src/scripts/database-release.ts --plan > "$artifact/migration-plan.json"
"$node_bin" --input-type=module -e 'import fs from "node:fs";import assert from "node:assert/strict";const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));assert.equal(p.contract.releaseVersion,134);assert.equal(p.steps.length,134);assert.equal(p.contract.destructive,false);' "$artifact/migration-plan.json"
"${isolated[@]}" "${runtimeenv[@]}" OPERATOROS_DATABASE_RELEASE_MODE=apply "$node_bin" --import tsx apps/api/src/scripts/database-release.ts --apply 2>&1 | tee "$artifact/disposable-db-apply.log"
# Built-in exact-host suite runs only one signed Food offline test, with a new
# random pilot tenant, local TLS proxy, local DB and zero retries. Enable its
# existing first-pass audit mode only here, on this isolated branch; no edits
# to the reporter, no changes to release gate or test.
audit="$repo/build/parity/playwright-skip-audit.json"
rm -f "$audit"
"${isolated[@]}" "${runtimeenv[@]}" OPERATOROS_FULL_BROWSER_GATE=1 E2E_PROXY_PORT=443 \
 "$node_bin" scripts/parity/run-browser-tests.mjs --suite industry-offline-cash-proof 2>&1 | tee "$artifact/food-signed-exact-host.log"
cp "$audit" "$artifact/food-signed-first-pass.json"
"$node_bin" --input-type=module -e 'import fs from "node:fs";import assert from "node:assert/strict";const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));assert.equal(p.schemaVersion,1);assert.deepEqual(p.skipped,[]);assert.equal(p.primary.selected,1);assert.equal(p.primary.firstPass,1);' "$artifact/food-signed-first-pass.json"
grep -Fq 'Food Truck exact-host sealed offline cash retry preserves the original batch' "$artifact/food-signed-exact-host.log"
"${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port"
printf '%s\n' 'PASS: 21 targeted unit/API assertions, 16 component cases, one real signed Food exact-host offline retry (synthetic cash, not physical/provider). No full gate or deployment.' | tee "$artifact/verdict.txt"
