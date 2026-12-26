#!/usr/bin/env bash
# Starts the mock Supabase (:54321) and the dashboard in dev mode against it (:3200).
# Synthetic data only; no real credentials are used. Stop with: scripts/preview/stop.sh
# PREVIEW_MISSING_SLEEP=1 removes the latest night's sleep/vitals (missing-data check).
# PREVIEW_SCENARIO=early: a new account (empty businesses, goals, habits; one $0 weekly sync).
set -euo pipefail
cd "$(dirname "$0")/../.."
# A stale .next served the old globals.css after a CSS change (Mistakes to Avoid row 23): start clean.
rm -rf .next
LOG=${PREVIEW_LOG_DIR:-/tmp}
RUN=${PREVIEW_RUN_DIR:-/tmp}
setsid node scripts/preview/mock-supabase.mjs > "$LOG/preview-mock.log" 2>&1 &
echo $! > "$RUN/preview-mock.pid"
NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321 NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=mock SUPABASE_SECRET_KEY=mock setsid \
  npx next dev -p "${PREVIEW_PORT:-3200}" > "$LOG/preview-next.log" 2>&1 &
echo $! > "$RUN/preview-next.pid"
for _ in $(seq 1 90); do curl -s -o /dev/null "http://localhost:${PREVIEW_PORT:-3200}/login" && break; sleep 1; done
echo "preview on http://localhost:${PREVIEW_PORT:-3200} (logs in $LOG/preview-*.log)"
