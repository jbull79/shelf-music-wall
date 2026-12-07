#!/usr/bin/env bash
# Run the phone-remote suite (e2e/remote.spec.ts) against the Pi test box (shelf) from the Mac.
#
# Since P8 Phase 2 the admin (kiosk) surface binds 127.0.0.1 on the Pi, so shelf.local:8080 is refused from
# the LAN -- by design. The suite reaches it the way the wall does, from the Pi's own loopback,
# through an SSH tunnel: Mac localhost:$PORT -> Pi 127.0.0.1:8080. The server sees the request
# as coming from loopback, exactly like the wall.
#
# Usage: scripts/e2e-pi.sh [playwright args...]
#   PI_HOST (default pi@192.168.1.217)   PORT (default 18080, clear of a local dev stack on 8080)
#   SHELF_COMPANION_URL (default http://<pi-lan-ip>:8081, for the phone-remote spec)
set -euo pipefail

PI_HOST="${PI_HOST:-pi@192.168.1.217}"
PORT="${PORT:-18080}"
SOCK="$(mktemp -u "${TMPDIR:-/tmp}/shelf-e2e-tunnel.XXXXXX")"

# shelf's .local name often fails to resolve from the Mac; connect by IP, check its key by name.
# -4: the hostname also resolves to an IPv6 ULA that sometimes answers "No route to host".
SSH=(ssh -4 -o HostKeyAlias=shelf.local)
# -M -S: a control socket, so the tunnel can be closed cleanly on exit instead of hunted by pid.
"${SSH[@]}" -f -N -M -S "$SOCK" -o ExitOnForwardFailure=yes \
  -L "${PORT}:127.0.0.1:8080" "$PI_HOST"
trap '"${SSH[@]}" -S "$SOCK" -O exit "$PI_HOST" 2>/dev/null || true' EXIT

# Fail fast with a clear message rather than thirty timeouts if the server is not up.
if ! curl -fsS -o /dev/null --max-time 5 "http://localhost:${PORT}/api/shelf"; then
  echo "e2e-pi: server not answering through the tunnel (http://localhost:${PORT})" >&2
  exit 1
fi

cd "$(dirname "$0")/../e2e"
# The companion (:8081) is LAN-facing, so the phone-remote spec reaches it directly, as a phone would.
SHELF_COMPANION_URL="${SHELF_COMPANION_URL:-http://$("${SSH[@]}" "$PI_HOST" hostname -I | awk '{print $1}'):8081}" \
SHELF_URL="http://localhost:${PORT}" npx playwright test "$@"
