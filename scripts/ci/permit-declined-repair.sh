#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${PARITY_DATABASE_IS_DISPOSABLE:-} == 1 && ${GITHUB_REF:-} == refs/heads/stage/operatoros-permit-declined-repair &&
   ${RUNNER_TEMP:-} == /* && ${RUNNER_TEMP:-} != / ]] || exit 1
[[ ${PLAYWRIGHT_BROWSERS_PATH:-} == "${RUNNER_TEMP%/}/operatoros-permit-decline-browsers" ]] || exit 1
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:-}" ]] || exit 1
base=bda0bc9a981516c200e6f0cea50a25613e98c31f
[[ "$(git rev-parse "$base^{tree}")" == "0e78a24e367699066b2595b8bcb140f20223d0da" ]] || exit 1
git merge-base --is-ancestor "$base" HEAD
[[ -z $(git status --porcelain --untracked-files=no) ]] || exit 1
printf '%s\n' "head=$(git rev-parse HEAD)" "base=$base"
while IFS= read -r file; do
 case "$file" in
   .github/workflows/permit-declined-repair.yml|scripts/ci/permit-declined-repair.sh|apps/web/test/pilots/permit-declined-repair-signed.test.ts|apps/api/src/lib/industry/construction-warranty-assigned-service.ts|apps/api/src/routes/construction-warranty-assigned-service-routes.ts|apps/api/src/routes/industry-operations-routes.ts|apps/web/src/components/industry/ConstructionWarrantyAssignedService.tsx|apps/web/src/components/industry/permit-warranty-acceptance-receipt.ts) ;;
   *) echo "Unexpected changed path $file"; exit 1;;
 esac
done < <(git diff --name-only "$base" HEAD)
password=permit_declined_repair_fixture_only
port=55467
database=operatoros_permit_declined_repair_test
pg=/usr/lib/postgresql/16/bin
artifact=build/permit-declined-repair
mkdir -p "$artifact"
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted
  "RUNNER_TEMP=$RUNNER_TEMP" "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" PARITY_DATABASE_IS_DISPOSABLE=1 NODE_ENV=test APP_ENV=test
  OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled TRUST_PROXY=false
  SESSION_SECRET=permit-decline-disposable-signing-only SSO_CODE_ENCRYPTION_SECRET=permit-decline-disposable-sso-only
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
  node --import tsx --test --test-concurrency=1 --test-reporter=tap apps/web/test/pilots/permit-declined-repair-signed.test.ts 2>&1 | tee "$artifact/tap.txt"
grep -Fx '# pass 1' "$artifact/tap.txt"
grep -Fx '# fail 0' "$artifact/tap.txt"
grep -Fx '# skipped 0' "$artifact/tap.txt"
