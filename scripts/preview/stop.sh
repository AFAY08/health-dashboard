#!/usr/bin/env bash
# Stops what start.sh started. Each server runs in its own process group (setsid),
# so killing the group also stops npx's child processes.
RUN=${PREVIEW_RUN_DIR:-/tmp}
for name in next mock; do
  f="$RUN/preview-$name.pid"
  [ -f "$f" ] || continue
  pid=$(cat "$f")
  kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
  rm -f "$f"
done
