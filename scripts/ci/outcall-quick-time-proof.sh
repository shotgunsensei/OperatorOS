#!/usr/bin/env bash
# Verify exact signed callback timing; no provider or production operation.
set -euo pipefail
umask 077
base=1ddeb38c12a25e84c9f8892e0d816c1bf6e4da37
base_tree=cfd64842199cd8fc36e38b30605c43b516ab99fb
if [[ ${CI:-} != true || ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${GITHUB_REF:-} != refs/heads/stage/operatoros-outcall-quick-time-proof ||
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
diff -u <(printf '%s\n' '.github/workflows/outcall-quick-time-proof.yml' 'scripts/ci/outcall-quick-time-proof.sh' 'apps/web/src/components/module-shells/OutCallWorkspace.tsx' 'apps/web/src/components/module-shells/OutCallWorkspace.module.css' 'apps/web/src/components/module-shells/outcall-exact-setup.ts' 'apps/web/test/outcall-exact-setup.test.ts' 'apps/web/e2e/phase50-outcall-routes.spec.ts' | sort) <(git diff --name-only "$base" "$head" | sort)

node_bin="$(command -v node)"
pnpm_bin="$(command -v pnpm)"
[[ $("$node_bin" --version) == v20.19.5 && $("$pnpm_bin" --version) == 10.34.5 ]] || exit 1
[[ ${PLAYWRIGHT_BROWSERS_PATH:-} == "${RUNNER_TEMP%/}/operatoros-outcall-quick-time-proof-proof-chromium" ]] || exit 1
artifact="$repo/build/outcall-quick-time-proof-proof"
mkdir -p "$artifact"
printf '%s\n' "head=$head" "base_tree=$base_tree" "base=$base" > "$artifact/revisions.txt"
pg=/usr/lib/postgresql/16/bin
password=operatoros_outcall_quick_time_fixture_only
database=operatoros_outcall_quick_time_recovery_test
port=55465
# The same guarded local harness as the full gate. Do not inherit any provider
# credentials, paid-operation switches, outbound proxies, or production DB.
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true
  GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted "RUNNER_TEMP=$RUNNER_TEMP"
  "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" NEXT_TELEMETRY_DISABLED=1
  PARITY_DATABASE_IS_DISPOSABLE=1 OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled
  SESSION_SECRET=outcall_quick_time-disposable-session-secret-only
  SSO_CODE_ENCRYPTION_SECRET=outcall_quick_time-disposable-sso-encryption-secret-only
  SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  "DATABASE_URL=postgresql://outcall_quick_time_fixture:$password@127.0.0.1:$port/$database"
  "OPERATOROS_RELEASE_COMMIT=$head")
localenv=(APP_ENV=test NODE_ENV=test TRUST_PROXY=false
  OPERATOROS_BASE_URL=http://127.0.0.1:5000 INTERNAL_API_URL=http://127.0.0.1:5001
  E2E_API_URL=http://127.0.0.1:5001 E2E_WEB_URL=http://127.0.0.1:5000
  E2E_AUTO_START_WEB=0 E2E_PRODUCTION_HOSTS=0)
runtimeenv=(APP_ENV=production NODE_ENV=production TRUST_PROXY=true
  ADMIN_EMAIL=outcall_quick_time-fixture-admin@example.invalid ADMIN_PASSWORD=outcall_quick_time-fixture-admin-password-only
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
CREATE ROLE outcall_quick_time_fixture LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"dbname" OWNER TO outcall_quick_time_fixture;
SQL
"${isolated[@]}" "PGPASSWORD=$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U outcall_quick_time_fixture -d "$database" -X -v ON_ERROR_STOP=1 -Atq \
 -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port() || '|' || (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication))::text FROM pg_roles WHERE rolname=current_user" \
 | grep -Fx "$database|outcall_quick_time_fixture|127.0.0.1|127.0.0.1|$port|true"


# Verify account/organization scope, then the signed profile against a disposable runtime.
"${isolated[@]}" "$node_bin" --import tsx --test apps/web/test/outcall-exact-setup.test.ts | tee "$artifact/callback-unit.log"
# Production-shaped compile plus disposable-only v134 (no new schema).
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" scripts/generate-release-metadata.mjs
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" verify:techdeck:resolution-contract
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" build 2>&1 | tee "$artifact/build.log"
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" --import tsx apps/api/src/scripts/database-release.ts --plan > "$artifact/migration-plan.json"
"$node_bin" --input-type=module -e 'import fs from "node:fs";import assert from "node:assert/strict";const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));assert.equal(p.contract.releaseVersion,134);assert.equal(p.steps.length,134);assert.equal(p.contract.destructive,false);' "$artifact/migration-plan.json"
"${isolated[@]}" "${runtimeenv[@]}" OPERATOROS_DATABASE_RELEASE_MODE=apply "$node_bin" --import tsx apps/api/src/scripts/database-release.ts --apply 2>&1 | tee "$artifact/disposable-db-apply.log"
# This existing phase50 runner starts the compiled API in test mode and the
# compiled web in production mode against loopback only; explicit test adapter
# cannot reach Twilio. Fresh env has no service credentials.
"${isolated[@]}" "${runtimeenv[@]}" APP_ENV=test OUTCALL_TEST_ADAPTER=enabled PHASE50_SKIP_BUILD=1 PHASE50_BROWSER_SPEC=outcall "$node_bin" scripts/phase50-business-operations-browser.mjs 2>&1 | tee "$artifact/browser.log"
grep -E '^ *1 passed' "$artifact/browser.log"
if grep -Eq '([1-9][0-9]* (flaky|failed|skipped)|\(retry #[1-9])' "$artifact/browser.log"; then
  echo 'Unexpected retry or failed/skipped path' >&2; exit 1
fi
echo 'PASS: exact signed test-adapter route, quick picks do not request a call, invalid past date blocked, scheduled and immediate requests remain explicit. No real carrier requests or production deployment.' | tee "$artifact/verdict.txt"
