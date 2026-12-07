#!/usr/bin/env bash
# Proves the NetworkManager dispatcher that holds Wi-Fi off while the cable is in (spec goal 4):
# its decision table, the setting file, and whole runs against a stand-in nmcli. Nothing here
# touches a real network.
set -euo pipefail
cd "$(dirname "$0")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

failures=0
is() { # name, got, wanted
  if [ "$2" != "$3" ]; then echo "FAIL: $1 -- got '$2', wanted '$3'"; failures=$((failures + 1)); else echo "ok: $1"; fi
}

# shellcheck source=shelf-wifi-follow-cable
SHELF_DISPATCH_SOURCED=1 . ./shelf-wifi-follow-cable

is "cable in, setting on: Wi-Fi off" "$(decide on yes up)" off
is "no cable, setting on: Wi-Fi on" "$(decide on no down)" on
is "start-up with no cable: Wi-Fi on (it may have been left off)" "$(decide on no hostname)" on
is "connectivity change with the cable: off" "$(decide on yes connectivity-change)" off
is "setting off: hands off the radio" "$(decide off yes up)$(decide off no down)$(decide off no hostname)" ""
is "other actions: nothing" "$(decide on yes dhcp4-change)$(decide on yes pre-up)$(decide on no vpn-down)" ""

# The setting file: absent is on (the spec's default), anything but "off" is on.
is "no setting file: on" "$(SETTING=$work/none setting)" on
echo off > "$work/s"; is "off: off" "$(SETTING=$work/s setting)" off
echo junk > "$work/s"; is "junk: on" "$(SETTING=$work/s setting)" on

# Whole runs, with nmcli and logger stood in. DEVICES is what `nmcli -t -f TYPE,STATE device`
# prints; RADIO what `nmcli radio wifi` prints. Every other nmcli call is recorded.
mkdir -p "$work/bin"
cat > "$work/bin/nmcli" <<STUB
#!/bin/sh
case "\$*" in
  "-t -f TYPE,STATE device") printf '%b' "\$DEVICES" ;;
  "radio wifi") echo "\$RADIO" ;;
  *) echo "\$*" >> "$work/nmcli.log" ;;
esac
STUB
printf '#!/bin/sh\necho "$*" >> "%s/logger.log"\n' "$work" > "$work/bin/logger"
chmod +x "$work/bin/nmcli" "$work/bin/logger"
run() { PATH="$work/bin:$PATH" SHELF_NETWORK_SETTING="$work/setting" bash ./shelf-wifi-follow-cable "$@"; }
log() { cat "$work/nmcli.log" 2>/dev/null || true; }
reset() { rm -f "$work/nmcli.log" "$work/logger.log"; }
CABLED='ethernet:connected\nwifi:connected\nbridge:connected (externally)\nloopback:connected (externally)\n'
UNPLUGGED='ethernet:unavailable\nwifi:connected\nloopback:connected (externally)\n'

rm -f "$work/setting"; reset
DEVICES="$CABLED" RADIO=enabled run eth0 up
is "the cable connecting turns the radio off" "$(log)" "radio wifi off"
is "and says so in the journal" "$(cat "$work/logger.log")" "-t shelf-network Wi-Fi off: the cable is connected (eth0 up)"
reset
DEVICES="$UNPLUGGED" RADIO=disabled run eth0 down
is "the cable pulled turns it back on" "$(log)" "radio wifi on"
reset
DEVICES="$UNPLUGGED" RADIO=disabled run "" hostname
is "started without the cable after shutting down cabled: back on" "$(log)" "radio wifi on"
reset
DEVICES="$CABLED" RADIO=disabled run eth0 up
DEVICES="$UNPLUGGED" RADIO=enabled run wlan0 up
is "already as wanted: nmcli is not asked, the journal not told" "$(log)$(cat "$work/logger.log" 2>/dev/null || true)" ""
echo off > "$work/setting"
DEVICES="$CABLED" RADIO=enabled run eth0 up
DEVICES="$UNPLUGGED" RADIO=disabled run eth0 down
is "the setting off: the radio is left alone both ways" "$(log)" ""
reset
DEVICES='ethernet:connecting (getting IP configuration)\n' RADIO=enabled run eth0 up
is "a cable with no address yet is not a working link" "$(log)" ""

[ "$failures" -eq 0 ] && echo "all passed" || { echo "$failures failed"; exit 1; }
