#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${PARITY_DATABASE_IS_DISPOSABLE:-} == 1 && ${GITHUB_REF:-} == refs/heads/stage/operatoros-consignment-batch-payout-review &&
   ${RUNNER_TEMP:-} == /* && ${RUNNER_TEMP:-} != / ]] || exit 1
[[ ${PLAYWRIGHT_BROWSERS_PATH:-} == "${RUNNER_TEMP%/}/operatoros-consignment-batch-browsers" ]] || exit 1
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:-}" ]] || exit 1
base=7dbb177752827546ec88fff2e0b88004d8973d1e
[[ "$(git rev-parse "$base^{tree}")" == "0796260e56f95875b405843e133c0dea4e61b904" ]] || exit 1
git merge-base --is-ancestor "$base" HEAD
[[ -z $(git status --porcelain --untracked-files=no) ]] || exit 1
printf '%s\n' "head=$(git rev-parse HEAD)" "base=$base"
while IFS= read -r file; do
 case "$file" in
   .github/workflows/consignment-batch-payout-review.yml|scripts/ci/consignment-batch-payout-review.sh|apps/web/test/pilots/consignment-batch-payout-review-signed.test.ts|apps/api/src/lib/industry/consignment-payout-subset.ts|apps/web/src/components/industry/ConsignmentBatchPayoutReview.tsx|apps/web/src/components/industry/ConsignmentPayableProof.tsx) ;;
   *) echo "Unexpected changed path $file"; exit 1;;
 esac
done < <(git diff --name-only "$base" HEAD)
password=consignment_batch_payout_fixture_only
port=55466
database=operatoros_consignment_batch_payout_test
pg=/usr/lib/postgresql/16/bin
artifact=build/consignment-batch-payout-review
mkdir -p "$artifact"
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted
  "RUNNER_TEMP=$RUNNER_TEMP" "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" PARITY_DATABASE_IS_DISPOSABLE=1 NODE_ENV=test APP_ENV=test
  OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled TRUST_PROXY=false
  SESSION_SECRET=consignment-batch-disposable-signing-only SSO_CODE_ENCRYPTION_SECRET=consignment-batch-disposable-sso-only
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
  node --import tsx --test --test-concurrency=1 --test-reporter=tap apps/web/test/pilots/consignment-batch-payout-review-signed.test.ts 2>&1 | tee "$artifact/tap.txt"
grep -Fx '# pass 1' "$artifact/tap.txt"
grep -Fx '# fail 0' "$artifact/tap.txt"
grep -Fx '# skipped 0' "$artifact/tap.txt"
