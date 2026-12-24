#!/usr/bin/env bash
# Exact #772 app-only rollback rehearsal; synthetic hosted loopback only.
set -euo pipefail
umask 077
fail(){ printf '%s\n' "Rollback proof refused: $1" >&2; exit 1; }
oldsha=27e12d69b280067964a80b4f7b13f3f2bc22c35c
oldtree=37e452c3ab4c2676e998563ef3f7480add0c0d9a
newsha=d6e2aa428603063af6ccb75823f657743d2d2d2a
newtree=94e8be74033a669ce52a0c50f9656920099a503b
[[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
 ${GITHUB_REF:-} == refs/heads/stage/operatoros-v136-rollback-proof &&
 ${PARITY_DATABASE_IS_DISPOSABLE:-} == 1 && ${GITHUB_WORKSPACE:-} == /* &&
 ${GITHUB_WORKSPACE:-} != / && ${RUNNER_TEMP:-} == /* && ${RUNNER_TEMP:-} != / ]] || fail 'hosted disposable execution guard'
new="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
old="$(realpath -- "$GITHUB_WORKSPACE/old-live")"
[[ "$new" == "$(realpath -- "$GITHUB_WORKSPACE/rollback-proof")" ]] || fail 'checkout path identity'
[[ "$(git -C "$old" rev-parse HEAD)" == "$oldsha" && "$(git -C "$old" rev-parse HEAD^{tree})" == "$oldtree" ]] || fail 'old exact revision or tree'
[[ "$(git -C "$new" rev-parse HEAD)" == "${GITHUB_SHA:-}" &&
 "$(git -C "$new" rev-parse "$newsha^{tree}")" == "$newtree" ]] || fail 'new revision or base tree'
git -C "$new" merge-base --is-ancestor "$newsha" HEAD || fail 'new checkout ancestry'
diff -u <(printf '%s\n' '.github/workflows/v136-rollback-proof.yml' 'scripts/ci/v136-rollback-proof.sh' | sort) \
 <(git -C "$new" diff --name-only "$newsha" HEAD | sort) || fail 'unexpected source file changes'
[[ -z $(git -C "$old" status --porcelain --untracked-files=no) && -z $(git -C "$new" status --porcelain --untracked-files=no) ]] || { git -C "$old" status --short --untracked-files=no; git -C "$new" status --short --untracked-files=no; fail 'tracked checkout dirt after frozen install'; }
node_bin="$(command -v node)"
pnpm_bin="$(command -v pnpm)"
[[ $("$node_bin" --version) == v20.19.5 && $("$pnpm_bin" --version) == 10.34.5 ]] || fail 'pinned runtime version mismatch'
pg=/usr/lib/postgresql/16/bin
port=55458
database=operatoros_v136_rollback_test
password=operatoros_rollback_disposable_fixture_only
artifact="$new/build/v136-rollback-proof"
mkdir -p "$artifact"
printf '%s\n' "old=$oldsha" "old_tree=$oldtree" "new=$newsha" "new_tree=$newtree" "head=$GITHUB_SHA" > "$artifact/revisions.txt"
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true
 GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted "RUNNER_TEMP=$RUNNER_TEMP"
 NEXT_TELEMETRY_DISABLED=1 PARITY_DATABASE_IS_DISPOSABLE=1 OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled
 SESSION_SECRET=rollback-disposable-session-secret-only
 SSO_CODE_ENCRYPTION_SECRET=rollback-disposable-sso-encryption-secret-only
 SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
 "DATABASE_URL=postgresql://rollback_fixture:$password@127.0.0.1:$port/$database")
localenv=(APP_ENV=test NODE_ENV=test TRUST_PROXY=false OPERATOROS_BASE_URL=http://127.0.0.1:5000 INTERNAL_API_URL=http://127.0.0.1:5001)
runtimeenv=(APP_ENV=production NODE_ENV=production TRUST_PROXY=true
 ADMIN_EMAIL=rollback-fixture-admin@example.invalid ADMIN_PASSWORD=rollback-fixture-admin-password-only
 OPERATOROS_BASE_URL=https://operatoros.net OPERATOROS_APPS_URL=https://app.operatoros.net/
 INTERNAL_API_URL=http://localhost:5001 OPERATOROS_RELEASE_COMMIT="$oldsha"
 TRADEFLOWKIT_URL=https://tradeflowkit.operatoros.net TORQUESHED_URL=https://torqueshed.operatoros.net
 TECHDECK_URL=https://techdeck.operatoros.net PULSEDESK_URL=https://pulsedesk.operatoros.net
 FAULTLINELAB_URL=https://faultlinelab.operatoros.net OPERATOR_POOL_HALL_URL=https://operatorpoolhall.operatoros.net
 NINJA_POOL_HALL_URL=https://operatorpoolhall.operatoros.net BRANDFORGEOS_URL=https://brandforgeos.operatoros.net
 SNAPPROOFOS_URL=https://snapproofos.operatoros.net STUDYFORGE_AI_URL=https://studyforge-ai.operatoros.net
 DEPLOY_OPS_URL=https://deployops.operatoros.net NINJA_LAUNCH_KIT_URL=https://deployops.operatoros.net
 CALLCOMMAND_AI_URL=https://callcommand-ai.operatoros.net SCRIPT_OPS_URL=https://scriptops.operatoros.net
 NINJAMATION_URL=https://scriptops.operatoros.net OUTCALL_URL=https://outcall.operatoros.net)
runtime_pid=
cleanup(){
 if [[ -n "$runtime_pid" ]]; then kill -TERM "$runtime_pid" 2>/dev/null || true; wait "$runtime_pid" || true; fi
 (cd "$new"; "${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port") || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cd "$new"
"${isolated[@]}" "PGPASSWORD=$password" bash scripts/ci/loopback-postgres.sh start "$port" "$database"
"${isolated[@]}" "PGPASSWORD=$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U postgres -d "$database" -X -v ON_ERROR_STOP=1 -v fixture_password="$password" -v dbname="$database" <<'SQL'
CREATE ROLE rollback_fixture LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER DATABASE :"dbname" OWNER TO rollback_fixture;
SQL
psql_fixture(){
 "${isolated[@]}" "PGPASSWORD=$password" "$pg/psql" -h 127.0.0.1 -p "$port" -U rollback_fixture -d "$database" -X -v ON_ERROR_STOP=1 -Atq "$@"
}
psql_fixture -c "SELECT current_database() || '|' || current_user || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port() || '|' || (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication))::text FROM pg_roles WHERE rolname=current_user" | grep -Fx "$database|rollback_fixture|127.0.0.1|127.0.0.1|$port|true"
cli=apps/api/src/scripts/database-release.ts
db_apply(){ (cd "$1"; "${isolated[@]}" "${localenv[@]}" OPERATOROS_DATABASE_RELEASE_MODE=apply "$node_bin" --import tsx "$cli" --apply) 2>&1 | tee "$artifact/$2.log"; }
db_verify(){ (cd "$1"; "${isolated[@]}" "${localenv[@]}" "$node_bin" --import tsx "$cli" --verify-current) 2>&1 | tee "$artifact/$2.log"; grep -Fq "current v$3/$3 verified" "$artifact/$2.log"; }
db_apply "$old" old-v134-apply
db_verify "$old" old-v134-before 134
db_apply "$new" new-v136-apply
db_verify "$new" new-v136-before 136
# This synthetic committed business write occurs AFTER migration, to prove
# app-only rollback does not replace the database with a pre-cutover snapshot.
psql_fixture <<'SQL'
INSERT INTO users(id,email,password_hash,name,status) VALUES
 ('00000000-0000-4000-8000-000000000001','rollback-fixture-owner@example.invalid','non-login-fixture','Rollback fixture owner','active');
INSERT INTO tenants(id,name,slug,type,owner_user_id,metadata) VALUES
 ('00000000-0000-4000-8100-000000000001','Rollback fixture tenant','personal-00000000-0000-4000-8000-000000000001','personal','00000000-0000-4000-8000-000000000001','{"rollback":"post-migration"}');
UPDATE users SET current_tenant_id='00000000-0000-4000-8100-000000000001' WHERE id='00000000-0000-4000-8000-000000000001';
INSERT INTO tenant_users(id,tenant_id,user_id,role) VALUES
 ('00000000-0000-4000-8200-000000000001','00000000-0000-4000-8100-000000000001','00000000-0000-4000-8000-000000000001','owner');
INSERT INTO tradeflowkit_customers(id,tenant_id,created_by_user_id,name,notes,version) VALUES
 ('00000000-0000-4000-8300-000000000001','00000000-0000-4000-8100-000000000001','00000000-0000-4000-8000-000000000001','Post-migration customer','Committed after v136 upgrade',7);
SQL
snapshot(){ psql_fixture -c "SELECT jsonb_build_object('user',(SELECT to_jsonb(t) FROM users t WHERE id='00000000-0000-4000-8000-000000000001'),'tenant',(SELECT to_jsonb(t) FROM tenants t WHERE id='00000000-0000-4000-8100-000000000001'),'membership',(SELECT to_jsonb(t) FROM tenant_users t WHERE id='00000000-0000-4000-8200-000000000001'),'business',(SELECT to_jsonb(t) FROM tradeflowkit_customers t WHERE id='00000000-0000-4000-8300-000000000001'))" > "$artifact/$1.json"; }
snapshot before-old-runtime
db_verify "$old" old-v134-on-v136 134
cd "$old"
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" scripts/generate-release-metadata.mjs
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" verify:techdeck:resolution-contract
"${isolated[@]}" "${runtimeenv[@]}" "$pnpm_bin" build 2>&1 | tee "$artifact/old-build.log"
"${isolated[@]}" "${runtimeenv[@]}" "$node_bin" scripts/start-unified-runtime.mjs >"$artifact/old-runtime.log" 2>&1 &
runtime_pid=$!
# The public gateway must actually become ready, not just bind TCP.
for _ in $(seq 1 180); do
 kill -0 "$runtime_pid" || exit 1
 if curl --noproxy '*' -fsS --max-time 2 -H 'Host: operatoros.net' -H 'X-Forwarded-Proto: https' http://127.0.0.1:5000/readyz -o "$artifact/readiness.json" && "$node_bin" --input-type=module - "$artifact/readiness.json" "$oldsha" <<'JS'
import assert from 'node:assert/strict';import fs from 'node:fs';
const d=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
assert.equal(d.ready,true);assert.equal(d.checks.database,'healthy');
assert.equal(d.release.commit,process.argv[3]);
for(const k of ['stripe','email','twilio','openai'])assert.equal(d.externalDependencies[k],'disabled');
JS
 then break; fi
 sleep 1
done
grep -Fq 'Fastify and Next ready; public HTTP/WebSocket gateway' "$artifact/old-runtime.log"
"$node_bin" --input-type=module - "$artifact/readiness.json" "$oldsha" <<'JS'
import assert from 'node:assert/strict';import fs from 'node:fs';
const d=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
assert.equal(d.ready,true);assert.equal(d.checks.database,'healthy');assert.equal(d.release.commit,process.argv[3]);
for(const k of ['stripe','email','twilio','openai'])assert.equal(d.externalDependencies[k],'disabled');
JS
kill -TERM "$runtime_pid"; wait "$runtime_pid"; runtime_pid=
snapshot after-old-runtime
cmp "$artifact/before-old-runtime.json" "$artifact/after-old-runtime.json"
db_verify "$new" new-v136-after-old 136
psql_fixture -c "SELECT (SELECT count(*)=0 FROM church_private_care.policies) AND (SELECT count(*)=0 FROM church_private_care.recipients) AND (SELECT count(*)=0 FROM church_private_care.cases) AND (SELECT count(*)=0 FROM church_private_care.consent_events) AND (SELECT count(*)=0 FROM church_giving_finance_grants) AND (SELECT count(*)=0 FROM church_giving_funds) AND (SELECT count(*)=0 FROM church_giving_events)" | grep -Fx t
printf '%s\n' 'PASS: old #772 read-only verifier and compiled unified runtime ready against v136; committed synthetic post-migration write preserved; new v136 still verifies and pilots empty. Not full workflow or production recovery proof.' | tee "$artifact/verdict.txt"
