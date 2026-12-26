#!/bin/bash
# SQL tests against a throwaway Postgres (never the live project): builds database "wl_test" from
# supabase-stubs.sql + every migration, then loads helpers.sql and runs each scripts/db/*.test.sql (they raise on failure).
# Usage: PGHOST=<socket dir or host> PGPORT=<port> PGUSER=postgres scripts/db/test.sh
# Needs Postgres 15+ binaries (psql). See vault/20-Guides/Running and Testing.md.
set -euo pipefail
cd "$(dirname "$0")/../.."
P="psql -v ON_ERROR_STOP=1 -q -X -t -o /dev/null"
$P -d postgres -c "drop database if exists wl_test" -c "create database wl_test"
$P -d wl_test -f scripts/db/supabase-stubs.sql
for f in supabase/migrations/*.sql; do $P -d wl_test -f "$f" >/dev/null || { echo "migration failed: $f"; exit 1; }; done
$P -d wl_test -f scripts/db/helpers.sql
for t in scripts/db/*.test.sql; do
  echo "== $t"
  $P -d wl_test -f "$t"
done
echo "all SQL tests passed"
