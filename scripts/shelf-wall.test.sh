#!/usr/bin/env bash
# Proves `shelf wall` (wall_cmd in shelf.sh) now that the native wall is the only wall: status says
# how it is, and the old switches say why they are gone. Run against a stand-in systemctl.
set -euo pipefail
cd "$(dirname "$0")"
eval "$(sed -n '/^wall_cmd() {/,/^}/p' shelf.sh)"

# The stand-in: UNITS lists "unit:enabled-state:active-state"; a unit not listed is not installed.
systemctl() {
  local verb="$1" unit="$2" row
  row="$(tr ' ' '\n' <<<"${UNITS:-}" | grep "^${unit}:" || true)"
  case "$verb" in
    is-enabled) [ -n "$row" ] && cut -d: -f2 <<<"$row" || { echo not-found; return 1; } ;;
    is-active) [ -n "$row" ] && cut -d: -f3 <<<"$row" || { echo inactive; return 3; } ;;
  esac
}

failures=0
check() { # name, wanted exit, wanted substring, [unwanted substring]; runs wall_cmd with $ARGS
  local out code=0
  out="$( (wall_cmd ${ARGS:-}) 2>&1)" || code=$?
  if [ "$code" != "$2" ] || [[ "$out" != *"$3"* ]] || { [ -n "${4:-}" ] && [[ "$out" == *"$4"* ]]; }; then
    echo "FAIL: $1 -- exit $code, said: $out"; failures=$((failures + 1)); return
  fi
  echo "ok: $1"
}

UNITS="shelf-wall-rs:enabled:active" ARGS="status" \
  check "status names the native wall's state" 0 "shelf-wall-rs  enabled, active" "shelf-kiosk"
UNITS="shelf-wall-rs:enabled:active" ARGS="" \
  check "no argument is status" 0 "shelf-wall-rs  enabled, active"
UNITS="shelf-wall-rs:enabled:active shelf-kiosk:disabled:inactive" ARGS="status" \
  check "a kiosk unit still here is pointed at install.sh" 0 "scripts/install.sh"
UNITS="" ARGS="status" \
  check "no wall installed says so" 0 "shelf-wall-rs  not installed"
ARGS="web" check "the Chromium wall is gone" 2 "the native wall is the only wall"
ARGS="rust" check "so there is nothing to switch to" 2 "the native wall is the only wall"

# shelf update on a Pi still showing the Chromium kiosk: the new server gives Chromium no page, so
# the native wall takes the screen at once (move_to_native_wall), once its binary is here.
eval "$(sed -n '/^move_to_native_wall() {/,/^}/p' shelf.sh)"
home="$(mktemp -d)"; trap 'rm -rf "$home"' EXIT
did=""
sudo() { [ "$1" = -n ] && shift; did="${did}$* ;"; }
systemctl() {
  local verb="$1" unit="$2" row
  row="$(tr ' ' '\n' <<<"${UNITS:-}" | grep "^${unit}:" || true)"
  case "$verb" in
    is-enabled) [ -n "$row" ] && cut -d: -f2 <<<"$row" || { echo not-found; return 1; } ;;
    cat) [ -n "$row" ] ;;
  esac
}
moved() { # name, wanted substring of what was run (empty: nothing), [binary present]
  did=""; rm -rf "$home/.shelf"; [ "${3:-}" = bin ] && mkdir -p "$home/.shelf/bin" && touch "$home/.shelf/bin/wall-rs" && chmod +x "$home/.shelf/bin/wall-rs"
  HOME="$home" move_to_native_wall >/dev/null 2>&1 || true
  if { [ -z "$2" ] && [ -n "$did" ]; } || { [ -n "$2" ] && [[ "$did" != *"$2"* ]]; }; then
    echo "FAIL: $1 -- ran: ${did:-nothing}"; failures=$((failures + 1)); return
  fi
  echo "ok: $1"
}
UNITS="shelf-kiosk:enabled shelf-wall-rs:disabled" moved "kiosk on, binary here: the native wall takes the screen" "systemctl disable --now shelf-kiosk ;systemctl enable --now shelf-wall-rs ;" bin
UNITS="shelf-kiosk:enabled shelf-wall-rs:disabled" moved "kiosk on, no binary yet: left alone" ""
UNITS="shelf-wall-rs:enabled" moved "already the native wall: nothing to do" "" bin
UNITS="shelf-kiosk:enabled" moved "no native wall unit yet: left for install.sh" "" bin

[ "$failures" -eq 0 ] && echo "all passed" || { echo "$failures failed"; exit 1; }
