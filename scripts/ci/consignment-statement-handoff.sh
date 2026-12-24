#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${PARITY_DATABASE_IS_DISPOSABLE:-} == 1 && ${GITHUB_REF:-} == refs/heads/stage/operatoros-consignment-statement-handoff &&
   ${RUNNER_TEMP:-} == /* && ${RUNNER_TEMP:-} != / ]] || exit 1
[[ ${PLAYWRIGHT_BROWSERS_PATH:-} == "${RUNNER_TEMP%/}/operatoros-consignment-statement-handoff-browsers" ]] || exit 1
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:-}" ]] || exit 1
base=c9b97fa2435a8aadc2c9ea77993af04c31b138a0
[[ "$(git rev-parse "$base^{tree}")" == "2a2d9e5e7ca1bda9aca5bfda23980c2cca64023b" ]] || exit 1
git merge-base --is-ancestor "$base" HEAD
[[ -z $(git status --porcelain --untracked-files=no) ]] || exit 1
printf '%s\n' "head=$(git rev-parse HEAD)" "base=$base"
while IFS= read -r file; do
 case "$file" in
   .github/workflows/consignment-statement-handoff.yml|scripts/ci/consignment-statement-handoff.sh|apps/web/test/pilots/consignment-statement-handoff-signed.test.ts|apps/api/src/lib/industry/consignment-document-preview.ts|apps/web/src/components/industry/ConsignmentDocumentPreview.tsx|apps/web/src/components/industry/consignment-document-scope.ts|apps/web/e2e/consignment-document-scope.spec.ts|scripts/parity/consignment-document-scope.test.mjs) ;;
   *) echo "Unexpected changed path $file"; exit 1;;
 esac
done < <(git diff --name-only "$base" HEAD)
password=consignment_statement_handoff_fixture_only
port=55468
database=operatoros_consignment_statement_handoff_test
pg=/usr/lib/postgresql/16/bin
artifact=build/consignment-statement-handoff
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
  -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port() || '|' || (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication))::text FROM pg_roles WHERE rolname=current_user" \
  | grep -Fx "$database|church_fixture|127.0.0.1|127.0.0.1|$port|true"
"${isolated[@]}" "DATABASE_URL=postgresql://church_fixture:$password@127.0.0.1:$port/$database" \
  node --import tsx --test --test-concurrency=1 --test-reporter=tap apps/web/test/pilots/consignment-statement-handoff-signed.test.ts 2>&1 | tee "$artifact/tap.txt"
grep -Fx '# pass 1' "$artifact/tap.txt"
grep -Fx '# fail 0' "$artifact/tap.txt"
grep -Fx '# skipped 0' "$artifact/tap.txt"

node --import tsx --test scripts/parity/consignment-document-scope.test.mjs 2>&1 | tee "$artifact/scope-tap.txt"
grep -Fx '# pass 2' "$artifact/scope-tap.txt"
grep -Fx '# fail 0' "$artifact/scope-tap.txt"
