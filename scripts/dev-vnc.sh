#!/usr/bin/env bash
# DEV ONLY. See and drive the wall's screen from the Mac, over VNC, while testing away from it.
#
# Never part of a production install: nothing here is in install.sh, compose, or any image. It
# sets up `wayvnc` on a test Pi (shelf) as a user service bound to the Pi's loopback only,
# and reaches it through an SSH tunnel -- so the LAN gains nothing and SSH keys are the login.
# docs/DEV-VNC.md has the why and the gotchas.
#
# Usage:
#   scripts/dev-vnc.sh setup     # once per test Pi: install wayvnc, add the user service
#   scripts/dev-vnc.sh connect   # open the tunnel (Ctrl-C to close); then point TigerVNC at localhost:5900
#   scripts/dev-vnc.sh remove    # take it all off the Pi again
#
#   PI_HOST (default pi@192.168.1.217)   PORT (local port, default 5900)
set -euo pipefail

PI_HOST="${PI_HOST:-pi@192.168.1.217}"
PORT="${PORT:-5900}"
# shelf's .local name often fails to resolve from the Mac; connect by IP, check its key by name.
SSH=(ssh -o HostKeyAlias=shelf.local "$PI_HOST")

case "${1:-}" in
  setup)
    "${SSH[@]}" 'set -euo pipefail
      sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq wayvnc >/dev/null
      # Pi OS ships wayvnc as a system service listening on every interface with a PAM login.
      # That is a LAN-wide remote desktop onto the wall; we want loopback only, so it stays off.
      sudo systemctl disable --now wayvnc.service wayvnc-control.service 2>/dev/null || true
      mkdir -p ~/.config/systemd/user
      cat > ~/.config/systemd/user/shelf-vnc.service <<UNIT
[Unit]
Description=DEV ONLY: VNC of the wall (cage) on 127.0.0.1:5900, reached by SSH tunnel

[Service]
Environment=WAYLAND_DISPLAY=wayland-0
# The kiosk (cage) is a system service; a user unit cannot order after it, so wait it out.
ExecStart=/usr/bin/wayvnc 127.0.0.1 5900
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT
      systemctl --user daemon-reload
      systemctl --user enable --now shelf-vnc.service
      sleep 2; systemctl --user --no-pager --lines=3 status shelf-vnc.service | head -5'
    ;;
  connect)
    # A tunnel already holding the port (another terminal, an earlier run) would make ssh fail with
    # "Address already in use": if something there already speaks VNC, just say so.
    if nc -z -G 1 127.0.0.1 "$PORT" 2>/dev/null; then
      if [ "$(head -c 3 < /dev/tcp/127.0.0.1/"$PORT" 2>/dev/null)" = "RFB" ]; then
        echo "dev-vnc: a tunnel is already open on localhost:${PORT} -- just connect TigerVNC to it"
        exit 0
      fi
      echo "dev-vnc: localhost:${PORT} is taken by something else -- try PORT=5901 scripts/dev-vnc.sh connect" >&2
      exit 1
    fi
    echo "dev-vnc: tunnel open on localhost:${PORT} -- connect TigerVNC to localhost:${PORT} (Ctrl-C to close)"
    exec "${SSH[@]}" -N -o ExitOnForwardFailure=yes -L "${PORT}:127.0.0.1:5900"
    ;;
  remove)
    "${SSH[@]}" 'systemctl --user disable --now shelf-vnc.service 2>/dev/null || true
      rm -f ~/.config/systemd/user/shelf-vnc.service; systemctl --user daemon-reload
      sudo apt-get remove -y -qq wayvnc >/dev/null && echo "dev-vnc: removed"'
    ;;
  *)
    sed -n '2,15p' "$0"; exit 1 ;;
esac
