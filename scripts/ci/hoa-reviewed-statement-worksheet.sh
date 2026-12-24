#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${PARITY_DATABASE_IS_DISPOSABLE:-} == 1 && ${GITHUB_REF:-} == refs/heads/stage/operatoros-hoa-reviewed-statement-worksheet &&
   ${RUNNER_TEMP:-} == /* && ${RUNNER_TEMP:-} != / ]] || exit 1
[[ ${PLAYWRIGHT_BROWSERS_PATH:-} == "${RUNNER_TEMP%/}/operatoros-hoa-reviewed-statement-worksheet-browsers" ]] || exit 1
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
base=7dbb177752827546ec88fff2e0b88004d8973d1e
base_tree=0796260e56f95875b405843e133c0dea4e61b904
[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:-}" && "$(git rev-parse "$base^{tree}")" == "$base_tree" && -z $(git status --porcelain --untracked-files=no) ]] || exit 1
git merge-base --is-ancestor "$base" HEAD
diff -u <(printf '%s\n' '.github/workflows/hoa-reviewed-statement-worksheet.yml' 'scripts/ci/hoa-reviewed-statement-worksheet.sh' 'apps/web/test/pilots/hoa-reviewed-statement-worksheet-signed.test.ts' 'apps/web/src/components/industry/property-journal-close-client.ts' 'apps/web/src/components/industry/PropertyJournalClosePilot.tsx' 'apps/web/test/property-journal-close-client.test.ts' | sort) <(git diff --name-only "$base" HEAD | sort)
password=hoa_worksheet_fixture_only
port=55467
database=operatoros_hoa_worksheet_test
pg=/usr/lib/postgresql/16/bin
artifact=build/hoa-reviewed-statement-worksheet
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
  node --import tsx --test --test-concurrency=1 --test-reporter=tap apps/web/test/pilots/hoa-reviewed-statement-worksheet-signed.test.ts 2>&1 | tee "$artifact/tap.txt"
grep -Fx '# pass 1' "$artifact/tap.txt"
grep -Fx '# fail 0' "$artifact/tap.txt"
grep -Fx '# skipped 0' "$artifact/tap.txt"
grep -Fx '# cancelled 0' "$artifact/tap.txt"
grep -Fx '# todo 0' "$artifact/tap.txt"
"${isolated[@]}" node --import tsx --test --test-concurrency=1 --test-reporter=tap apps/web/test/property-journal-close-client.test.ts 2>&1 | tee "$artifact/unit.txt"
grep -Fx '# pass 4' "$artifact/unit.txt"
grep -Fx '# fail 0' "$artifact/unit.txt"
grep -Fx '# skipped 0' "$artifact/unit.txt"
echo 'PASS: exact read-only worksheet projection, signed manager/bookkeeper download, changed-source withholding and role/fund isolation. No posting/close, live data or production mount.' | tee "$artifact/verdict.txt"
