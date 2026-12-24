#!/usr/bin/env bash
# PW08 actual clamd INSTREAM proof; synthetic inputs and GitHub-hosted fixture only.
set -euo pipefail
umask 077
if [[ ${CI:-} != true || ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${GITHUB_REPOSITORY:-} != shotgunsensei/OperatorOS ||
      ${GITHUB_REF:-} != refs/heads/stage/operatoros-pw08-clamav-proof ||
      ${PARITY_DATABASE_IS_DISPOSABLE:-} != 1 || ${RUNNER_TEMP:-} != /* || ${RUNNER_TEMP:-} == / ]]; then
  echo 'Refusing PW08 proof outside the dedicated disposable hosted branch.' >&2; exit 1
fi
: "${PLAYWRIGHT_BROWSERS_PATH:?Use the fixed isolated browser path}"
[[ $PLAYWRIGHT_BROWSERS_PATH == "${RUNNER_TEMP%/}/operatoros-pw08-clamav-browsers" ]] || exit 1
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
cd "$repo"
[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:-}" ]] || exit 1
git diff --quiet && git diff --cached --quiet || { echo 'Tracked checkout changed' >&2; exit 1; }
artifact="$repo/build/permit-clamav-pilot"
mkdir -p "$artifact"
fixture="$(mktemp -d "${RUNNER_TEMP%/}/operatoros-pw08-clamav.XXXXXXXX")"
mkdir -m 700 "$fixture/db"
pg=/usr/lib/postgresql/16/bin
password=operatoros_pw08_fixture_only
database=operatoros_permit_custody_test
port=55455
scanner_pid=
cluster_started=0
isolated=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 TZ=UTC CI=true
  GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted PARITY_DATABASE_IS_DISPOSABLE=1
  "RUNNER_TEMP=$RUNNER_TEMP" "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH"
  NODE_ENV=test APP_ENV=test OPERATOROS_DETERMINISTIC_PROVIDER_MODE=1 RUNNER_MODE=disabled TRUST_PROXY=false
  SESSION_SECRET=pw08-disposable-session-secret-only
  SSO_CODE_ENCRYPTION_SECRET=pw08-disposable-sso-encryption-secret-only
  SHARED_SECRET_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  OPERATOROS_BASE_URL=http://127.0.0.1:5000 INTERNAL_API_URL=http://127.0.0.1:5001)
cleanup(){
  if [[ -n "$scanner_pid" ]]; then kill -TERM "$scanner_pid" 2>/dev/null || true; wait "$scanner_pid" || true; fi
  if (( cluster_started )); then "${isolated[@]}" bash scripts/ci/loopback-postgres.sh stop "$port" || true; fi
  rm -rf -- "$fixture"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Create one benign, synthetic signature; no freshclam/live signature service,
# no malware and no customer bytes. The fixture proves actual engine verdicts
# and custody state transitions, not efficacy against current real threats.
python3 - "$fixture/db/pw08.ndb" <<'PY'
import pathlib,sys
marker=b'OperatorOS harmless PW08 scanner qualification marker'
pathlib.Path(sys.argv[1]).write_text('OperatorOS.PW08.Fixture:0:*:'+marker.hex()+'\n', encoding='ascii')
PY
cat > "$fixture/clamd.conf" <<EOF
Foreground yes
DatabaseDirectory $fixture/db
TemporaryDirectory /tmp
TCPSocket 55456
TCPAddr 127.0.0.1
StreamMaxLength 25M
MaxScanSize 25M
MaxFileSize 25M
AlertExceedsMax yes
MaxThreads 2
LogVerbose yes
LogTime yes
LogClean no
EOF
# Use the scanner package's permitted default temporary location. Never relax
# AppArmor or grant the daemon arbitrary filesystem permissions.
# Never bind a public address. The second fixed port is deliberately unused.
python3 - <<'PY'
import socket
for port in (55456,55457):
    s=socket.socket()
    try:
        s.bind(('127.0.0.1',port))
    finally:
        s.close()
PY
dpkg-query -W -f='${Version}\n' clamav-daemon | tee "$artifact/clamav-package-version.txt"
git rev-parse HEAD HEAD^{tree} > "$artifact/revision.txt"
"${isolated[@]}" /usr/sbin/clamd --config-file="$fixture/clamd.conf" > "$fixture/clamd.log" 2>&1 &
scanner_pid=$!
if ! python3 - <<'PY'
import socket,time
end=time.monotonic()+45
while time.monotonic()<end:
    try:
        with socket.create_connection(('127.0.0.1',55456),timeout=1) as s:
            s.sendall(b'zPING\0')
            data=b''
            while not data.endswith(b'\0') and len(data)<32:
                part=s.recv(32)
                if not part: break
                data+=part
            if data==b'PONG\0':
                print('Actual clamd on fixed loopback returned exact PONG.')
                break
    except OSError:
        pass
    time.sleep(.2)
else:
    raise SystemExit('Local clamd never produced a complete PONG.')
PY
then
    tail -n 25 "$fixture/clamd.log" >&2
    exit 1
fi
kill -0 "$scanner_pid"
# Local protocol probe is independent of our client. The only responses printed
# are classifications of two synthetic fixtures, never file contents.
if ! python3 - <<'PY'
import base64,socket,struct
samples = (
 ('harmless-signature', b'%PDF-1.7\n%OperatorOS harmless PW08 scanner qualification marker\n'),
 ('clean-png',base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQiFn2HwAD5AIigjVZHAAAAABJRU5ErkJggg==')),
)
for label,data in samples:
    with socket.create_connection(('127.0.0.1',55456),timeout=3) as s:
        s.sendall(b'zINSTREAM\0')
        s.sendall(struct.pack('>I',len(data)))
        s.sendall(data)
        s.sendall(struct.pack('>I',0))
        reply=b''
        while len(reply)<1025:
            part=s.recv(1025-len(reply))
            if not part: break
            reply += part
        print(f'Local fixture protocol {label}: {reply!r}')
        if label=='harmless-signature':
            if reply!=b'stream: OperatorOS.PW08.Fixture.UNOFFICIAL FOUND\0':
                raise SystemExit('Real daemon did not return the intended synthetic signature verdict.')
        elif reply!=b'stream: OK\0':
            raise SystemExit('Real daemon did not return the clean synthetic PNG verdict.')
PY
then
    echo 'Direct local synthetic scan failed; actual daemon log follows:' >&2
    tail -n 50 "$fixture/clamd.log" >&2
    exit 1
fi
cluster_started=1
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
unit_log="$artifact/private-rescan-unit.log"
"${isolated[@]}" "$node_bin" --import tsx --test --test-concurrency=1 --test-reporter=tap apps/api/test/attachment-rescan.test.ts 2>&1 | tee "$unit_log"
for line in '# tests 4' '# pass 4' '# fail 0' '# cancelled 0' '# skipped 0' '# todo 0'; do grep -Fxq "$line" "$unit_log"; done
log="$artifact/signed-custody.log"
"${isolated[@]}" "DATABASE_URL=postgresql://church_fixture:$password@127.0.0.1:$port/$database" \
 PERMIT_CUSTODY_SIGNED_FIXTURE=1 PERMIT_CUSTODY_CLAMAV_FIXTURE=1 \
 "$node_bin" --import tsx --test --test-concurrency=1 --test-reporter=tap apps/web/test/pilots/permit-correction-custody-signed.test.ts 2>&1 | tee "$log" || { echo 'Actual signed fixture failed; local synthetic daemon diagnostic:' >&2; tail -n 35 "$fixture/clamd.log" >&2; exit 1; }
for line in '# tests 1' '# pass 1' '# fail 0' '# cancelled 0' '# skipped 0' '# todo 0'; do grep -Fxq "$line" "$log"; done
grep -Fq 'PW08-CLAMAV: actual daemon matched the harmless synthetic signature' "$log"
grep -Fq 'PW08-CLAMAV: refused connection retained pending storage and exact retry job' "$log"
grep -Fq 'PW08-CLAMAV: same original job retried against the actual daemon' "$log"
grep -Fq 'PW08-CLAMAV: explicit unavailable receipt recovered only through authorized private route' "$log"
grep -Fq 'PW08-CLAMAV: actual five-attempt dead-letter recovered through signed phone workflow' "$log"
printf '%s\n' 'PASS: real loopback ClamAV with synthetic signature, signed blocked infected/outage, exact clean retry, private dead-letter and unavailable recovery, one original job, phone-to-desktop custody; not a production scanner or threat-feed efficacy proof.' | tee "$artifact/verdict.txt"
