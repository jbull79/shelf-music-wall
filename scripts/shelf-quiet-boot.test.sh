#!/usr/bin/env bash
# Proves the quiet-boot edits (shelf-quiet-boot): what they make of a Pi's cmdline.txt and
# config.txt, that a second run changes nothing, and that a whole run keeps a backup. A mistake in
# cmdline.txt stops a Pi booting, so every shape of line Pi OS ships is here. Nothing real is touched.
set -euo pipefail
cd "$(dirname "$0")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

failures=0
is() { # name, got, wanted
  if [ "$2" != "$3" ]; then echo "FAIL: $1 -- got '$2', wanted '$3'"; failures=$((failures + 1)); else echo "ok: $1"; fi
}

# shellcheck source=shelf-quiet-boot
SHELF_QUIET_BOOT_SOURCED=1 . ./shelf-quiet-boot

Z=0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
COLOURS="vt.default_red=$Z vt.default_grn=$Z vt.default_blu=$Z"
LITE='console=serial0,115200 console=tty1 root=PARTUUID=1234-02 rootfstype=ext4 fsck.repair=yes rootwait cfg80211.ieee80211_regdom=GB'
QUIET='console=serial0,115200 console=tty3 root=PARTUUID=1234-02 rootfstype=ext4 fsck.repair=yes rootwait cfg80211.ieee80211_regdom=GB quiet splash loglevel=3 logo.nologo vt.global_cursor_default=0 plymouth.ignore-serial-consoles '"$COLOURS"

is "Pi OS Lite: the console moves off the screen, the rest is kept in order" "$(printf '%s\n' "$LITE" | quiet_cmdline)" "$QUIET"
is "a second run changes nothing" "$(printf '%s\n' "$QUIET" | quiet_cmdline)" "$QUIET"
is "already quiet with its own loglevel: replaced, not doubled" \
  "$(echo 'console=tty1 root=/dev/x quiet loglevel=7' | quiet_cmdline)" 'console=tty3 root=/dev/x quiet loglevel=3 splash logo.nologo vt.global_cursor_default=0 plymouth.ignore-serial-consoles '"$COLOURS"
is "no screen console at all: one is put on tty3" \
  "$(echo 'console=serial0,115200 root=/dev/x rootwait' | quiet_cmdline)" 'console=serial0,115200 root=/dev/x rootwait console=tty3 quiet splash loglevel=3 logo.nologo vt.global_cursor_default=0 plymouth.ignore-serial-consoles '"$COLOURS"
is "the video= line from the Xeneon Edge runbook survives" \
  "$(echo 'console=tty1 root=/dev/x video=HDMI-A-1:2560x720@60' | quiet_cmdline)" 'console=tty3 root=/dev/x video=HDMI-A-1:2560x720@60 quiet splash loglevel=3 logo.nologo vt.global_cursor_default=0 plymouth.ignore-serial-consoles '"$COLOURS"
is "the serial console is left alone" "$(echo 'console=serial0,115200 console=tty1' | quiet_cmdline | grep -c 'console=serial0,115200')" 1
is "extra spaces and a CRLF still make one clean line" \
  "$(printf 'console=tty1   root=/dev/x\r\n' | quiet_cmdline)" 'console=tty3 root=/dev/x quiet splash loglevel=3 logo.nologo vt.global_cursor_default=0 plymouth.ignore-serial-consoles '"$COLOURS"
SHELF_PI='console=serial0,115200 console=tty3 root=PARTUUID=6b779e65-02 rootfstype=ext4 fsck.repair=yes rootwait ds=nocloud;i=rpi-imager-1788419781568 cfg80211.ieee80211_regdom=GB quiet splash loglevel=3 logo.nologo vt.global_cursor_default=0 plymouth.ignore-serial-consoles'
is "shelf's own line, quieted by hand in another order: kept as it is, the colours added" "$(printf '%s' "$SHELF_PI" | quiet_cmdline)" "$SHELF_PI $COLOURS"
is "a colour someone set is made black where it stands, not doubled" \
  "$(echo "root=/dev/x vt.default_red=1,2 $COLOURS" | quiet_cmdline | grep -o 'vt.default_red=[0-9,]*' | paste -sd ' ' -)" "vt.default_red=$Z"
is "always exactly one line" "$(printf '%s\n' "$LITE" | quiet_cmdline | wc -l | tr -d ' ')" 1

CONFIG=$'# comment\ndtparam=audio=on\n\n[cm4]\notg_mode=1\n\n[all]\narm_boost=1'
is "config.txt: the rainbow square goes, under [all] so no other section swallows it" \
  "$(printf '%s\n' "$CONFIG" | quiet_config | tail -2)" $'[all]\ndisable_splash=1'
is "config.txt: everything before is kept" "$(printf '%s\n' "$CONFIG" | quiet_config | head -8)" "$CONFIG"
is "config.txt: a second run changes nothing" \
  "$(printf '%s\n' "$CONFIG" | quiet_config | quiet_config | grep -c disable_splash)" 1
is "config.txt: one already set to 0 is turned to 1, not doubled" \
  "$(printf 'disable_splash=0\n' | quiet_config)" 'disable_splash=1'

# Whole runs against copies of the two files.
printf '%s\n' "$LITE" > "$work/cmdline.txt"
printf '%s\n' "$CONFIG" > "$work/config.txt"
out="$(BOOT="$work" main)"
is "a run edits cmdline.txt" "$(cat "$work/cmdline.txt")" "$QUIET"
is "a run keeps the original cmdline.txt beside it" "$(cat "$work/cmdline.txt.shelf-bak")" "$LITE"
is "a run keeps the original config.txt beside it" "$(cat "$work/config.txt.shelf-bak")" "$CONFIG"
is "a run says a reboot shows it" "$(echo "$out" | grep -c 'next boot')" 1
out="$(BOOT="$work" main)"
is "a second run: nothing to do, the first backup kept" "$out$(cat "$work/cmdline.txt.shelf-bak")" "$LITE"
is "--check on a quiet Pi: done" "$(BOOT="$work" main --check && echo done)" done
printf '%s\n' "$LITE" > "$work/cmdline.txt"
is "--check on a noisy Pi: not done" "$(BOOT="$work" main --check || echo todo)" todo
is "--check changes nothing" "$(cat "$work/cmdline.txt")" "$LITE"
: > "$work/cmdline.txt"
is "an empty cmdline.txt is refused, never written" "$(BOOT="$work" main 2>/dev/null || echo refused)$(wc -c < "$work/cmdline.txt" | tr -d ' ')" refused0

[ "$failures" -eq 0 ] && echo "all passed" || { echo "$failures failed"; exit 1; }
