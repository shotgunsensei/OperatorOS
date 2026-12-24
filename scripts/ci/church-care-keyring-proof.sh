#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ ${CI:-} != true || ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${PARITY_DATABASE_IS_DISPOSABLE:-} != 1 || ${RUNNER_TEMP:-} != /* || ${RUNNER_TEMP:-} == / ||
      ${GITHUB_REF:-} != refs/heads/stage/operatoros-church-care-keyring-proof ]]; then
  echo 'Refusing care keyring proof outside the exact disposable job.' >&2
  exit 1
fi
cd "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
node_bin="$(command -v node)"
pg=/usr/lib/postgresql/16/bin
port=55462
database=operatoros_church_care_test
password=operatoros_care_keyring_fixture_only
artifact=build/church-care-keyring-proof
mkdir -p "$artifact"
# No inherited customer credentials, provider settings, or keys.
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC
  CI=true GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted "RUNNER_TEMP=$RUNNER_TEMP"
  PARITY_DATABASE_IS_DISPOSABLE=1 NODE_ENV=test APP_ENV=test
  OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled TRUST_PROXY=false
  SESSION_SECRET=care-keyring-disposable-session-only
  SSO_CODE_ENCRYPTION_SECRET=care-keyring-disposable-sso-only
  SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  OPERATOROS_BASE_URL=http://127.0.0.1:5000 INTERNAL_API_URL=http://127.0.0.1:5001)
cleanup(){ "${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port" || true; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
verify_tap(){
  local log=$1 expected=$2
  grep -Fxq "# tests $expected" "$log" && grep -Fxq "# pass $expected" "$log" &&
  grep -Fxq '# fail 0' "$log" && grep -Fxq '# cancelled 0' "$log" &&
  grep -Fxq '# skipped 0' "$log" && grep -Fxq '# todo 0' "$log"
}
"${isolated[@]}" "$node_bin" --import tsx --test --test-concurrency=1 --test-reporter=tap apps/api/test/church-care-content-crypto.test.ts 2>&1 | tee "$artifact/crypto.log"
verify_tap "$artifact/crypto.log" 2
"${isolated[@]}" PGPASSWORD="$password" bash scripts/ci/loopback-postgres.sh start "$port" "$database"
"${isolated[@]}" PGPASSWORD="$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U postgres -d "$database" -X -v ON_ERROR_STOP=1 -v dbname="$database" -v fixture_password="$password" <<'SQL'
CREATE ROLE church_fixture LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"dbname" OWNER TO church_fixture;
SQL
"${isolated[@]}" PGPASSWORD="$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U church_fixture -d "$database" -X -v ON_ERROR_STOP=1 -At -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port() || '|' || (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication))::text FROM pg_roles WHERE rolname=current_user" | grep -Fx "$database|church_fixture|127.0.0.1|127.0.0.1|$port|true"
"${isolated[@]}" "DATABASE_URL=postgresql://church_fixture:$password@127.0.0.1:$port/$database" CHURCH_CARE_INTEGRATED_FIXTURE=1 "$node_bin" --import tsx --test --test-concurrency=1 --test-reporter=tap apps/api/test/disposable/church-care-consent-routes.integration.test.ts 2>&1 | tee "$artifact/signed.log"
verify_tap "$artifact/signed.log" 1
