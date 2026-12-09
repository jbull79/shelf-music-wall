#!/usr/bin/env bash
# The release run: the e2e suite on the wall itself (the owner, 2026-10-09: before a release the e2e runs
# on the Pi, like for like). The specs drive the native wall (packages/wall-rs) on the Pi through its
# test port -- its own GPU, screen and touch -- and playback goes through the Pi's own audio, silently.
#
# It TAKES OVER THE WALL for the run: ask first. Dev boxes only -- it needs the wall's test port
# (9223, ~/.shelf/wall-rs.env on shelf), which a production wall never has open.
#
# Usage: scripts/e2e-wall.sh [playwright args...]
#   PI_HOST (default pi@192.168.1.217)   PORT (local API port, default 18080)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PI_HOST="${PI_HOST:-pi@192.168.1.217}"
PORT="${PORT:-18080}"
SSH=(ssh -4 -o HostKeyAlias=shelf.local)
SINK=shelf_test_silent
PACTL="docker exec shelf-shelf-server-1 pactl"
SOCK="$(mktemp -u "${TMPDIR:-/tmp}/shelf-e2e-wall.XXXXXX")"
put_setting() {
  curl -fsS --max-time 5 -o /dev/null -X PUT -H 'content-type: application/json' \
    -d "{\"value\":\"$2\"}" "http://localhost:${PORT}/api/settings/$1"
}

# The kiosk API through the tunnel (as e2e-pi.sh), and the wall's test port.
"${SSH[@]}" -f -N -M -S "$SOCK" -o ExitOnForwardFailure=yes \
  -L "${PORT}:127.0.0.1:8080" -L "9223:127.0.0.1:9223" "$PI_HOST"

# A silent output, made the default for the run: "This screen" -- the Pi's own output, which the
# native wall plays to -- goes nowhere, so the specs can play for real (SHELF_AUDIBLE). Put back after.
WAS_DEFAULT="$("${SSH[@]}" "$PI_HOST" "$PACTL get-default-sink")"
MODULE="$("${SSH[@]}" "$PI_HOST" "$PACTL list short sinks | grep -q '\b$SINK\b' || $PACTL load-module module-null-sink sink_name=$SINK sink_properties=device.description=Shelf-test-silent")"
"${SSH[@]}" "$PI_HOST" "$PACTL set-default-sink $SINK"
REST_WAS=""
cleanup() {
  "${SSH[@]}" "$PI_HOST" "$PACTL set-default-sink $WAS_DEFAULT; ${MODULE:+$PACTL unload-module $MODULE}" || true
  if [ -n "$REST_WAS" ]; then
    read -r rest_mode screen_off <<<"$REST_WAS"
    put_setting rest_mode "$rest_mode" || true
    put_setting screen_off "$screen_off" || true
  fi
  "${SSH[@]}" -S "$SOCK" -O exit "$PI_HOST" 2>/dev/null || true
}
trap cleanup EXIT

if ! curl -fsS -o /dev/null --max-time 5 "http://localhost:${PORT}/api/shelf"; then
  echo "e2e-wall: kiosk not answering through the tunnel (http://localhost:${PORT})" >&2; exit 1
fi
if ! nc -z -w 5 localhost 9223 2>/dev/null; then
  echo "e2e-wall: no wall test port -- this runs on a dev wall only (~/.shelf/wall-rs.env: SHELF_WALL_ARGS=--automation-port 9223)" >&2; exit 1
fi

# Awake for the whole run, and put back after. A wall left alone rests after a couple of minutes
# and goes dark later, and a resting or dark wall draws no spines: after a deploy the music has
# stopped, so the run met a dark wall and every spec that looks for albums failed (2026-12-09).
# The rest spec sets these for its own cases and puts back what it found.
setting() { curl -fsS --max-time 5 "http://localhost:${PORT}/api/settings" | sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }
was_rest="$(setting rest_mode)"; was_off="$(setting screen_off)"
if [ -z "$was_rest" ] || [ -z "$was_off" ]; then echo "e2e-wall: could not read rest_mode/screen_off" >&2; exit 1; fi
REST_WAS="$was_rest $was_off"
put_setting rest_mode off
put_setting screen_off off
# any key wakes a resting or dark wall, and does nothing else there
printf '{"cmd":"key","key":"Escape"}\n' | nc -w 3 localhost 9223 >/dev/null || true
sleep 2

# The build the wall is running: what this run is evidence for.
BUILD="$(curl -fsS --max-time 5 "http://localhost:${PORT}/api/version" | sed -n 's/.*"build":"\([^"]*\)".*/\1/p')"

cd "$ROOT/e2e"
status=0
SHELF_WALL_RS_PORT=9223 SHELF_SERVER="http://localhost:${PORT}" SHELF_AUDIBLE=1 SHELF_WALL_RS_KIOSK=1 \
  npx playwright test --config playwright.wall-rs.config.ts "$@" || status=$?

# A full run that passed is what scripts/release.sh asks for before it tags: a record filed under
# the images the wall was running (scripts/image-commit.sh), so the release is what was tested.
# Output options do not make a run partial; naming specs or filtering tests does.
filtered=0
for a in "$@"; do
  case "$a" in --reporter=*|--workers=*|--retries=*|--trace=*|--quiet) ;; *) filtered=1 ;; esac
done
if [ "$status" -eq 0 ] && [ "$filtered" -eq 0 ] && [ -n "$BUILD" ]; then
  IMAGES="$("$ROOT/scripts/image-commit.sh" "$BUILD" 2>/dev/null || true)"
  if [ -n "$IMAGES" ]; then
    mkdir -p "$HOME/.shelf/release"
    printf 'images %s (build %s) passed the full wall run on %s against %s\n' \
      "$IMAGES" "$BUILD" "$(date -Iseconds)" "$PI_HOST" > "$HOME/.shelf/release/wall-e2e-${IMAGES}.ok"
    echo "e2e-wall: recorded a full pass for images ${IMAGES} (scripts/release.sh will accept it)"
  else
    echo "e2e-wall: passed, but build ${BUILD} is not in this checkout -- git pull, then run again" >&2
  fi
elif [ "$status" -eq 0 ]; then
  echo "e2e-wall: a filtered run -- passed, but only a full run counts towards a release"
fi
exit "$status"
