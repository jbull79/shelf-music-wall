#!/usr/bin/env bash
# Proves `shelf update`'s schema guard (schema_guard in shelf.sh) without a registry or a stack.
#
# The guard is the one thing between "Update now" on a wall whose database is ahead of the last
# release and a server that will not start (final review, 2026-10-21). It is lifted out of
# shelf.sh and run against a stand-in `docker` that answers from the variables each case sets.
set -euo pipefail
cd "$(dirname "$0")"
said="$(mktemp)"; trap 'rm -f "$said"' EXIT

eval "$(sed -n '/^schema_guard() {/,/^}/p' shelf.sh)"
compose=(docker compose -f compose.yml -f compose.pi.yml)

# The stand-in. PULL=fail fails the pull; MIGRATIONS is the image's migration listing; LIVE is
# what the running server reports for its schema (empty: no server running).
docker() {
  case "$1" in
    pull) [ "${PULL:-ok}" = ok ] ;;
    run) printf '%s\n' ${MIGRATIONS:-} ;;
    compose) [ -n "${LIVE:-}" ] && echo "$LIVE" || return 1 ;;
    *) echo "unexpected docker $*" >&2; return 2 ;;
  esac
}

failures=0
check() {
  local name="$1" want="$2" out code=0
  # Called the way shelf.sh calls it: in this shell, under set -e, on the left of ||.
  schema_guard "ghcr.io/x/shelf-server:v0.3.0" >"$said" 2>&1 || code=$?
  out="$(cat "$said")"
  if [ "$code" != "$want" ]; then
    echo "FAIL: $name -- exit $code, wanted $want. Said: $out"; failures=$((failures + 1)); return
  fi
  if [ -n "${3:-}" ] && [[ "$out" != *"$3"* ]]; then
    echo "FAIL: $name -- said \"$out\", wanted it to mention \"$3\""; failures=$((failures + 1)); return
  fi
  echo "ok: $name"
}

MIGRATIONS="001_init.sql 027_x.sql 028_lyrics_ask_again.sql" LIVE=30 \
  check "an older build than the database is refused" 1 "up to version 28, and this wall's is at 30"
MIGRATIONS="001_init.sql 028_x.sql 029_y.sql 030_z.sql" LIVE=30 \
  check "a build that knows the database goes ahead" 0
MIGRATIONS="001_init.sql 030_z.sql 031_new.sql" LIVE=30 \
  check "a newer build goes ahead (it will migrate)" 0
MIGRATIONS="001_init.sql 028_x.sql" LIVE="" \
  check "no server running: nothing to compare, goes ahead" 0
MIGRATIONS="" LIVE=30 \
  check "an image with no migration list: goes ahead" 0
PULL=fail MIGRATIONS="001_init.sql 028_x.sql" LIVE=30 \
  check "a failed pull is left to the update's own pull to report" 0
MIGRATIONS="001_init.sql 009_x.sql" LIVE=10 \
  check "versions compare as numbers, not text (009 < 10)" 1 "up to version 9"

[ "$failures" -eq 0 ] && echo "all passed" || { echo "$failures failed"; exit 1; }
