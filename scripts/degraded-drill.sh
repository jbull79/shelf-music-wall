#!/usr/bin/env bash
# The library-offline drill (Plan 3 Task 29), against the Pi test box.
#
# Stops the music index (Navidrome) on shelf, runs e2e/degraded.spec.ts through the usual
# tunnel, and starts the index again on the way out -- on success, failure or Ctrl-C. The spec
# checks the wall keeps working from its own catalogue and art cache, and that a song that
# cannot be streamed pauses and says why.
#
# Usage: scripts/degraded-drill.sh        PI_HOST (default pi@shelf.local)
set -euo pipefail

PI_HOST="${PI_HOST:-pi@shelf.local}"
INDEX="${INDEX_CONTAINER:-shelf-navidrome-1}"

restore() {
  echo "degraded-drill: starting ${INDEX} again"
  ssh -4 "$PI_HOST" "docker start ${INDEX} >/dev/null" || echo "degraded-drill: could not restart ${INDEX} -- run 'docker start ${INDEX}' on the Pi" >&2
}
trap restore EXIT

echo "degraded-drill: stopping ${INDEX} on ${PI_HOST}"
ssh -4 "$PI_HOST" "docker stop ${INDEX} >/dev/null"

SHELF_DEGRADED=1 "$(dirname "$0")/e2e-pi.sh" e2e/degraded.spec.ts --reporter=line "$@"
