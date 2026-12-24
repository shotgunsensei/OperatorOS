#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${PARITY_DATABASE_IS_DISPOSABLE:-} == 1 && ${GITHUB_REF:-} == refs/heads/stage/operatoros-consignment-statement-pilot &&
   ${RUNNER_TEMP:-} == /* && ${RUNNER_TEMP:-} != / ]] || exit 1
[[ ${PLAYWRIGHT_BROWSERS_PATH:-} == "${RUNNER_TEMP%/}/operatoros-consignment-statement-browsers" ]] || exit 1
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:-}" ]] || exit 1
password=consignment_statement_fixture_only
port=55460
database=operatoros_consignment_statement_test
pg=/usr/lib/postgresql/16/bin
artifact=build/consignment-statement-pilot
mkdir -p "$artifact"
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted
  "RUNNER_TEMP=$RUNNER_TEMP" "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" PARITY_DATABASE_IS_DISPOSABLE=1 NODE_ENV=test APP_ENV=test
  OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled TRUST_PROXY=false
  SESSION_SECRET=consignment-statement-disposable-signing-only SSO_CODE_ENCRYPTION_SECRET=consignment-statement-disposable-sso-only
  SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  OPERATOROS_BASE_URL=http://127.0.0.1:5000 INTERNAL_API_URL=http://127.0.0.1:5001)
trap '"${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port" || true' EXIT
"${isolated[@]}" PGPASSWORD="$password" bash scripts/ci/loopback-postgres.sh start "$port" "$database"
"${isolated[@]}" PGPASSWORD="$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U postgres -d "$database" -X -v ON_ERROR_STOP=1 -v dbname="$database" -v fixture_password="$password" <<'SQL'
CREATE ROLE church_fixture LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"dbname" OWNER TO church_fixture;
SQL
"${isolated[@]}" PGPASSWORD="$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U church_fixture -d "$database" -X -v ON_ERROR_STOP=1 -At \
  -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port()" \
  | grep -Fx "$database|church_fixture|127.0.0.1|127.0.0.1|$port"
"${isolated[@]}" "DATABASE_URL=postgresql://church_fixture:$password@127.0.0.1:$port/$database" \
  node --import tsx --test --test-concurrency=1 --test-reporter=tap apps/web/test/pilots/consignment-statement-pilot-signed.test.ts 2>&1 | tee "$artifact/tap.txt"
grep -Fx '# pass 1' "$artifact/tap.txt"
grep -Fx '# fail 0' "$artifact/tap.txt"
grep -Fx '# skipped 0' "$artifact/tap.txt"
