#!/usr/bin/env bash
# Restarts the wall (packages/wall-rs) when it has stopped answering (run each minute by
# shelf-wall-watchdog.timer, as root).
#
# On 2026-10-11 the wall locked up -- titles over a frozen shelf, no menus -- while the server
# played on, and it took a power pull. The wall sends a heartbeat every 10 s over its
# socket (packages/wall-rs/src/server/ws.rs); the server says how long ago the last one came (GET
# /api/system/kiosk). Silence for KIOSK_SILENT_S restarts only the wall -- the music, played by
# the server, is untouched -- and says so in the journal (`journalctl -t shelf-watchdog`).
#
# Careful about when: a wall that has just started is left to load, a server that is down is not
# the wall's fault (nothing to restart), and one restart per KIOSK_COOLDOWN_S at most, so a wall
# that dies on start cannot put it in a restart loop.
set -uo pipefail

SILENT_S="${KIOSK_SILENT_S:-90}"
GRACE_S="${KIOSK_GRACE_S:-180}"
COOLDOWN_S="${KIOSK_COOLDOWN_S:-600}"
STAMP=/run/shelf/wall-watchdog.last
say() { logger -t shelf-watchdog "$*"; }

unit=shelf-wall-rs
systemctl is-active --quiet "$unit" || exit 0
started="$(systemctl show -p ActiveEnterTimestamp --value "$unit")"
up_s=$(( $(date +%s) - $(date -d "$started" +%s 2>/dev/null || date +%s) ))
[ "$up_s" -ge "$GRACE_S" ] || exit 0

status="$(curl -fsS --max-time 5 http://127.0.0.1:8080/api/system/kiosk 2>/dev/null)" || exit 0
ago_ms="$(sed -n 's/.*"aliveAgoMs":\([0-9]*\).*/\1/p' <<<"$status")"
watching_ms="$(sed -n 's/.*"watchingMs":\([0-9]*\).*/\1/p' <<<"$status")"
# Never heard from: measured from when the server started listening, not the kiosk -- right after
# a server restart (every update) the wall has simply not reconnected yet.
if [ -z "$ago_ms" ]; then ago_s=$(( ${watching_ms:-0} / 1000 )); else ago_s=$(( ago_ms / 1000 )); fi
[ "$ago_s" -ge "$SILENT_S" ] || exit 0

if [ -f "$STAMP" ] && [ $(( $(date +%s) - $(stat -c %Y "$STAMP") )) -lt "$COOLDOWN_S" ]; then
  say "wall ($unit) silent for ${ago_s}s, but it was restarted less than $((COOLDOWN_S / 60)) min ago; leaving it"
  exit 0
fi
say "wall ($unit) silent for ${ago_s}s (last heartbeat: ${status}); restarting it"
mkdir -p /run/shelf && touch "$STAMP"
systemctl restart "$unit"
