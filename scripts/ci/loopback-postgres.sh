#!/usr/bin/env bash
# Disposable PostgreSQL 16 on a GitHub-hosted runner; never use an existing cluster.
set -euo pipefail
umask 077

if [[ ${CI:-} != true || ${PARITY_DATABASE_IS_DISPOSABLE:-} != 1 ||
      ${RUNNER_TEMP:-} != /* || ${RUNNER_TEMP:-} == / ]]; then
  echo 'A disposable CI runner and absolute temporary directory are required.' >&2
  exit 1
fi
mode=${1:-}
port=${2:-}
if [[ ! $port =~ ^[0-9]{4,5}$ ]] || (( 10#$port < 1024 || 10#$port > 65535 )); then
  echo 'Choose an unprivileged test port.' >&2
  exit 1
fi
pg=${OPERATOROS_CI_PG_BIN:-/usr/lib/postgresql/16/bin}
root="${RUNNER_TEMP%/}/operatoros-ci-pg-$port"
data="$root/data"
if [[ $mode == stop ]]; then
  if [[ ! -L $root && -f "$root/owned-by-operatoros-ci" && -f "$data/postmaster.pid" ]]; then
    "$pg/pg_ctl" -D "$data" -w -t 20 -m fast stop
  fi
  exit 0
fi
database=${3:-}
if [[ $mode != start || ! $database =~ ^operatoros_[a-z0-9_]+_(test|ci)$ || -z ${PGPASSWORD:-} ]]; then
  echo 'A disposable test database and fixture password are required.' >&2
  exit 1
fi
if ! "$pg/postgres" --version | grep -Eq '^postgres \(PostgreSQL\) 16\.'; then
  echo 'PostgreSQL major version 16 is required.' >&2
  exit 1
fi
mkdir -- "$root"
touch "$root/owned-by-operatoros-ci"
password=$(mktemp "$root/password.XXXXXX")
trap 'rm -f -- "$password"' EXIT
printf '%s\n' "$PGPASSWORD" > "$password"
"$pg/initdb" --pgdata="$data" --username=postgres --auth=scram-sha-256 --pwfile="$password" --encoding=UTF8 --no-locale >/dev/null
"$pg/pg_ctl" -D "$data" -l "$root/postgres.log" -w -t 45 \
  -o "-h 127.0.0.1 -p $port -c unix_socket_directories='' -c timezone=UTC" start
"$pg/createdb" -h 127.0.0.1 -p "$port" -U postgres -- "$database"
"$pg/psql" -h 127.0.0.1 -p "$port" -U postgres -d "$database" -v ON_ERROR_STOP=1 -AtX \
  -c "SELECT current_database() || '|' || host(inet_server_addr()) || '|' || current_setting('listen_addresses') || '|' || inet_server_port()" \
  | grep -Fx "$database|127.0.0.1|127.0.0.1|$port"
