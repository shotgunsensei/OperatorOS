#!/usr/bin/env bash
# GitHub-hosted disposable pilot proof only. Never use a developer/external DB.
set -euo pipefail
umask 077
if [[ ${CI:-} != true || ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${PARITY_DATABASE_IS_DISPOSABLE:-} != 1 || ${GITHUB_REF:-} != refs/heads/stage/operatoros-volunteer-response-recovery-proof || ${RUNNER_TEMP:-} != /* || ${RUNNER_TEMP:-} == / ]]; then
  echo 'Refusing industry pilot qualification outside a disposable GitHub-hosted runner.' >&2
  exit 1
fi
: "${PLAYWRIGHT_BROWSERS_PATH:?Install the pinned browser to an explicit runner-local path first}"
[[ $PLAYWRIGHT_BROWSERS_PATH == "${RUNNER_TEMP%/}/operatoros-volunteer-recovery-browsers" ]] || exit 1
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
cd "$repo"
pg=/usr/lib/postgresql/16/bin
password=operatoros_volunteer_recovery_fixture_only
browser_path=$PLAYWRIGHT_BROWSERS_PATH
pnpm_bin="$(command -v pnpm)"
node_bin="$(command -v node)"
artifact="$repo/build/church-volunteer-recovery-proof"
mkdir -p "$artifact"
# Prevent accidental credential/activation inheritance, even when called from
# another CI context. No provider keys, tokens, external host/proxy overrides,
# NODE_OPTIONS, production account credentials or deployment switches cross.
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC
  CI=true GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted
  "RUNNER_TEMP=$RUNNER_TEMP" "PLAYWRIGHT_BROWSERS_PATH=$browser_path"
  PARITY_DATABASE_IS_DISPOSABLE=1 NODE_ENV=test APP_ENV=test
  OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled TRUST_PROXY=false
  SESSION_SECRET=industry-disposable-session-secret-only
  SSO_CODE_ENCRYPTION_SECRET=industry-disposable-sso-encryption-secret-only
  SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  OPERATOROS_BASE_URL=http://127.0.0.1:5000 INTERNAL_API_URL=http://127.0.0.1:5001
  E2E_API_URL=http://127.0.0.1:5001 E2E_WEB_URL=http://127.0.0.1:5000
  E2E_AUTO_START_WEB=0 E2E_PRODUCTION_HOSTS=0)
clusters=()
stop_cluster() {
  "${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$1"
}
cleanup() {
  local port
  for port in "${clusters[@]}"; do stop_cluster "$port" || true; done
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The fixed port/name pairs below are never supplied by callers. Each fixture
# starts its own new cluster (care browser requires the exact same DB name,
# but must not inherit consent history from the API test). The unprivileged
# test login owns only the new named database and cannot create new roles/DBs.
start_cluster() {
  local port=$1 database=$2
  clusters+=("$port")
  "${isolated[@]}" PGPASSWORD="$password" bash scripts/ci/loopback-postgres.sh start "$port" "$database" || return
  "${isolated[@]}" PGPASSWORD="$password" "$pg/psql"     -h 127.0.0.1 -p "$port" -U postgres -d "$database" -X -v ON_ERROR_STOP=1     -v dbname="$database" -v fixture_password="$password" <<'SQL' || return
CREATE ROLE church_fixture LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"dbname" OWNER TO church_fixture;
SQL
  "${isolated[@]}" PGPASSWORD="$password" "$pg/psql"     -h 127.0.0.1 -p "$port" -U church_fixture -d "$database" -X -v ON_ERROR_STOP=1 -At     -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port()"     | grep -Fx "$database|church_fixture|127.0.0.1|127.0.0.1|$port"
}
verify_tap() {
  local log=$1 expected=$2
  [[ $expected =~ ^[1-9][0-9]*$ ]] &&
    grep -Fxq "# tests $expected" "$log" && grep -Fxq "# pass $expected" "$log" &&
    grep -Fxq '# fail 0' "$log" && grep -Fxq '# cancelled 0' "$log" &&
    grep -Fxq '# skipped 0' "$log" && grep -Fxq '# todo 0' "$log"
}
failures=0
status_file="$artifact/summary.tsv"
printf 'fixture\tverdict\tport\tdatabase\n' > "$status_file"
run_fixture() {
  local label=$1 port=$2 database=$3 file=$4 expected=$5
  shift 5
  local log="$artifact/$label.log"
  echo "::group::$label"
  if start_cluster "$port" "$database" &&
     "${isolated[@]}" "DATABASE_URL=postgresql://church_fixture:$password@127.0.0.1:$port/$database"        "HOA_CLOSE_FIXTURE_DATABASE_URL=postgresql://church_fixture:$password@127.0.0.1:$port/$database"        "$@" "$node_bin" --import tsx --test --test-concurrency=1 --test-reporter=tap "$file" 2>&1 | tee "$log" &&
     verify_tap "$log" "$expected" && stop_cluster "$port"; then
    printf '%s\tPASS\t%s\t%s\n' "$label" "$port" "$database" >> "$status_file"
  else
    printf '%s\tFAIL\t%s\t%s\n' "$label" "$port" "$database" >> "$status_file"
    failures=$((failures+1))
    stop_cluster "$port" || true
  fi
  echo '::endgroup::'
}


run_fixture CH05-response-db 55467 operatoros_church_volunteer_test apps/api/test/church-volunteer-self-integration.test.ts 1
run_fixture CH05-calendar-db 55468 operatoros_church_volunteer_test apps/api/test/church-volunteer-calendar-integration.test.ts 1
run_fixture CH05-rolebrief-db 55469 operatoros_church_volunteer_test apps/api/test/church-volunteer-role-brief-integration.test.ts 1
run_fixture CH05-signed-phone-desktop 55470 operatoros_church_volunteer_test apps/web/test/pilots/church-volunteer-recovery-signed.test.ts 1 CHURCH_VOLUNTEER_RECOVERY_FIXTURE=1
echo '::group::Existing phone response component behavior'
if start_cluster 55471 operatoros_church_volunteer_component_test &&
   "${isolated[@]}" "DATABASE_URL=postgresql://church_fixture:$password@127.0.0.1:55471/operatoros_church_volunteer_component_test" "PLAYWRIGHT_JSON_OUTPUT_NAME=$artifact/component-results.json" "$pnpm_bin" --dir apps/web exec playwright test --retries=0 --workers=1 --reporter=line,json e2e/church-volunteer-self.spec.ts 2>&1 | tee "$artifact/components.log" &&
   "$node_bin" --input-type=module -e 'import {readFileSync} from "node:fs";const {stats}=JSON.parse(readFileSync(process.argv[1],"utf8"));if(!stats||stats.expected!==2||stats.unexpected!==0||stats.flaky!==0||stats.skipped!==0)process.exit(1);' "$artifact/component-results.json" &&
   stop_cluster 55471;then
  printf 'CH05-existing-components\tPASS\t55471\toperatoros_church_volunteer_component_test\n' >> "$status_file"
else
  printf 'CH05-existing-components\tFAIL\t55471\toperatoros_church_volunteer_component_test\n' >> "$status_file";failures=$((failures+1));stop_cluster 55471 || true
fi
echo '::endgroup::'
cat "$status_file"
[[ $failures == 0 ]]
