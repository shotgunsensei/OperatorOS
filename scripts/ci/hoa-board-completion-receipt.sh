#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${PARITY_DATABASE_IS_DISPOSABLE:-} == 1 && ${GITHUB_REF:-} == refs/heads/stage/operatoros-hoa-board-exact-completion-receipt &&
   ${RUNNER_TEMP:-} == /* && ${RUNNER_TEMP:-} != / ]] || exit 1
[[ ${PLAYWRIGHT_BROWSERS_PATH:-} == "${RUNNER_TEMP%/}/operatoros-hoa-board-completion-receipt-browsers" ]] || exit 1
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
base=c9b97fa2435a8aadc2c9ea77993af04c31b138a0
base_tree=2a2d9e5e7ca1bda9aca5bfda23980c2cca64023b
[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:-}" && "$(git rev-parse "$base^{tree}")" == "$base_tree" && -z $(git status --porcelain --untracked-files=no) ]] || exit 1
git merge-base --is-ancestor "$base" HEAD
diff -u <(printf '%s\n' 'apps/api/src/lib/industry/property-board-followthrough.ts' 'apps/api/src/routes/property-board-followthrough-routes.ts' 'apps/web/src/components/industry/PropertyBoardFollowthrough.tsx' 'apps/api/test/disposable/property-board-followthrough-http.test.ts' 'apps/web/test/pilots/hoa-board-completion-receipt-signed.test.ts' '.github/workflows/hoa-board-completion-receipt.yml' 'scripts/ci/hoa-board-completion-receipt.sh' | sort) <(git diff --name-only "$base" HEAD | sort)
password=hoa_board_receipt_fixture_only
port=55468
database=operatoros_hoa_board_receipt_test
pg=/usr/lib/postgresql/16/bin
artifact=build/hoa-board-completion-receipt
mkdir -p "$artifact"
printf '%s\n' "head=$(git rev-parse HEAD)" "base=$base" "base_tree=$base_tree" > "$artifact/revisions.txt"
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted
  "RUNNER_TEMP=$RUNNER_TEMP" "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" PARITY_DATABASE_IS_DISPOSABLE=1 NODE_ENV=test APP_ENV=test
  OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled TRUST_PROXY=false
  SESSION_SECRET=hoa-worksheet-disposable-signing-only SSO_CODE_ENCRYPTION_SECRET=hoa-worksheet-disposable-sso-only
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
  node --import tsx --test --test-concurrency=1 --test-reporter=tap apps/web/test/pilots/hoa-board-completion-receipt-signed.test.ts 2>&1 | tee "$artifact/tap.txt"
grep -Fx '# pass 1' "$artifact/tap.txt"
grep -Fx '# fail 0' "$artifact/tap.txt"
grep -Fx '# skipped 0' "$artifact/tap.txt"
grep -Fx '# cancelled 0' "$artifact/tap.txt"
grep -Fx '# todo 0' "$artifact/tap.txt"
"${isolated[@]}" PGPASSWORD="$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U postgres -d postgres -X -v ON_ERROR_STOP=1 -v dbname="$database" <<'SQL'
DROP DATABASE :"dbname";
CREATE DATABASE :"dbname" OWNER church_fixture;
SQL
"${isolated[@]}" "DATABASE_URL=postgresql://church_fixture:$password@127.0.0.1:$port/$database" node --import tsx --test --test-concurrency=1 --test-reporter=tap apps/api/test/disposable/property-board-followthrough-http.test.ts 2>&1 | tee "$artifact/unit.txt"
grep -Fx '# pass 1' "$artifact/unit.txt"
grep -Fx '# fail 0' "$artifact/unit.txt"
grep -Fx '# skipped 0' "$artifact/unit.txt"
echo 'PASS: exact original board completion receipt recovered with no repeated write under signed officer and reviewer; wrong evidence/current source/role withheld. No new schema, grant, dispatch, or production activity.' | tee "$artifact/verdict.txt"
