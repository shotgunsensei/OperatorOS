#!/usr/bin/env bash
# Exact hosted signed private custody and transient manager review. Synthetic
# fixture inputs only; previously verified real scanner adapter unchanged.
set -euo pipefail
umask 077
base=7dbb177752827546ec88fff2e0b88004d8973d1e
base_tree=0796260e56f95875b405843e133c0dea4e61b904
if [[ ${CI:-} != true || ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${GITHUB_REPOSITORY:-} != shotgunsensei/OperatorOS ||
      ${GITHUB_REF:-} != refs/heads/stage/operatoros-pw08-manager-review ||
      ${PARITY_DATABASE_IS_DISPOSABLE:-} != 1 || ${RUNNER_TEMP:-} != /* || ${RUNNER_TEMP:-} == / ||
      ${GITHUB_WORKSPACE:-} != /* || ${GITHUB_WORKSPACE:-} == / ]]; then
  echo 'Refusing PW08 review outside its disposable hosted branch.' >&2; exit 1
fi
: "${PLAYWRIGHT_BROWSERS_PATH:?Use the fixed isolated browser path}"
[[ $PLAYWRIGHT_BROWSERS_PATH == "${RUNNER_TEMP%/}/operatoros-pw08-manager-review-browsers" ]] || exit 1
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
[[ $repo == "$(realpath -- "$GITHUB_WORKSPACE")" ]] || exit 1
cd "$repo"
head="$(git rev-parse HEAD)"
[[ $head == "${GITHUB_SHA:-}" && "$(git rev-parse "$base^{tree}")" == "$base_tree" ]] || exit 1
git merge-base --is-ancestor "$base" "$head"
git diff --quiet && git diff --cached --quiet || { echo 'Tracked checkout changed' >&2; exit 1; }
diff -u <(printf '%s\n' '.github/workflows/permit-manager-review-pilot.yml' 'scripts/ci/permit-manager-review-pilot.sh' 'apps/web/src/components/industry/ConstructionPrivateCorrectionProof.tsx' 'apps/web/src/components/industry/construction-correction-private-file.ts' 'apps/web/test/pilots/permit-correction-custody-signed.test.ts' | sort) \
  <(git diff --name-only "$base" "$head" | sort)
artifact="$repo/build/permit-manager-review-pilot"
mkdir -p "$artifact"
git rev-parse HEAD HEAD^{tree}> "$artifact/revision.txt"
pg=/usr/lib/postgresql/16/bin
password=operatoros_pw08_review_fixture_only
database=operatoros_permit_custody_test
port=55463
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true
  GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted PARITY_DATABASE_IS_DISPOSABLE=1
  "RUNNER_TEMP=$RUNNER_TEMP" "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH"
  NODE_ENV=test APP_ENV=test OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled TRUST_PROXY=false
  SESSION_SECRET=pw08-review-disposable-session-secret-only
  SSO_CODE_ENCRYPTION_SECRET=pw08-review-disposable-sso-encryption-secret-only
  SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  OPERATOROS_BASE_URL=http://127.0.0.1:5000 INTERNAL_API_URL=http://127.0.0.1:5001)
cleanup(){ "${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port" || true; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${isolated[@]}" PGPASSWORD="$password" bash scripts/ci/loopback-postgres.sh start "$port" "$database"
"${isolated[@]}" PGPASSWORD="$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U postgres -d "$database" -X -v ON_ERROR_STOP=1 \
 -v dbname="$database" -v fixture_password="$password" <<'SQL'
CREATE ROLE church_fixture LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"dbname" OWNER TO church_fixture;
SQL
"${isolated[@]}" PGPASSWORD="$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U church_fixture -d "$database" -X -v ON_ERROR_STOP=1 -At \
 -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port() || '|' || (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication))::text FROM pg_roles WHERE rolname=current_user" \
 | grep -Fx "$database|church_fixture|127.0.0.1|127.0.0.1|$port|true"
node_bin="$(command -v node)"
log="$artifact/signed-review.log"
"${isolated[@]}" "DATABASE_URL=postgresql://church_fixture:$password@127.0.0.1:$port/$database" \
 PERMIT_CUSTODY_SIGNED_FIXTURE=1 \
 "$node_bin" --import tsx --test --test-concurrency=1 --test-reporter=tap apps/web/test/pilots/permit-correction-custody-signed.test.ts 2>&1 | tee "$log"
for line in '# tests 1' '# pass 1' '# fail 0' '# cancelled 0' '# skipped 0' '# todo 0'; do grep -Fxq "$line" "$log"; done
grep -Fq 'PW08: signed manager review reauthorized exact clean metadata' "$log"
printf '%s\n' 'PASS: signed disposable phone custody and desktop in-board exact manager image preview, no automatic download, altered bytes/final denial blocked, offline withdrawal. No new scanner proof or production activation.' | tee "$artifact/verdict.txt"
