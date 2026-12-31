#!/usr/bin/env bash
# Both writers share one lock. A human push can still advance main.
set -eu
for attempt in 1 2 3; do
  if git push origin HEAD:main; then
    exit 0
  fi
  if [ "$attempt" -lt 3 ]; then
    sleep "$((attempt * 5))"
    git pull --rebase origin main
  fi
done
echo "::error::Could not publish collected data after three attempts." >&2
exit 1
