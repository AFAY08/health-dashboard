#!/bin/bash
# Runs the SQL tests (scripts/db/test.sh) against a THROWAWAY local Postgres 15+ it starts and stops itself:
# never the live project. Usage: npm run test:db   (needs Postgres server binaries; skips with a message if absent)
# Works as root (runs the server as the `postgres` user) or as a normal user.
set -euo pipefail
cd "$(dirname "$0")/../.."
BIN=""
for d in /usr/lib/postgresql/*/bin /opt/homebrew/opt/postgresql@*/bin /usr/local/opt/postgresql@*/bin; do
  [ -x "$d/pg_ctl" ] && BIN="$d"
done
[ -z "$BIN" ] && BIN="$(dirname "$(command -v pg_ctl 2>/dev/null || true)")"
if [ -z "$BIN" ] || [ ! -x "$BIN/pg_ctl" ]; then echo "SKIPPED: no Postgres server binaries (pg_ctl) found. Install Postgres 15+ and rerun; SQL tests are required for any migration or SQL change."; exit 0; fi
D="$(mktemp -d)"; PORT=55440
if [ "$(id -u)" = "0" ]; then
  chown postgres "$D"; RUN() { su postgres -c "$*"; }
else RUN() { bash -c "$*"; }; fi
cleanup() { RUN "$BIN/pg_ctl -D $D/data stop -m fast >/dev/null 2>&1" || true; rm -rf "$D"; }
trap cleanup EXIT
RUN "$BIN/initdb -D $D/data -A trust >/dev/null"
RUN "$BIN/pg_ctl -D $D/data -o '-k $D -p $PORT -c listen_addresses=' -l $D/log -w start >/dev/null"
PGHOST="$D" PGPORT="$PORT" PGUSER=postgres scripts/db/test.sh
