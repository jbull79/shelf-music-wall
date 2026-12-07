# Driving the wall over VNC (dev only)

**Dev only. Never on a production wall.** Nothing here is in `install.sh`, compose or an image;
it is set up by hand on a test Pi with `scripts/dev-vnc.sh`.

While testing it is useful to see and drive the actual screen from the Mac — the open album, the
rest screen, a dialog — without standing at the wall. Set up 2026-10-08 on shelf.

## How it works

- The wall runs inside **cage**, a single-app Wayland compositor. `wayvnc` mirrors it:
  screen capture and mouse/keyboard input both work with cage (verified on the Xeneon Edge,
  2560×720).
- `wayvnc` runs as a **user service** (`shelf-vnc.service`, user `pi`) bound to
  **127.0.0.1:5900** only. The Mac reaches it through an SSH tunnel, so SSH keys are the login
  and nothing new is open on the LAN. The VNC session itself has no password for that reason.
- Pi OS's packaged `wayvnc.service` listens on **every interface** with a PAM (system password)
  login. `setup` disables it; do not re-enable it.

## Use

```bash
scripts/dev-vnc.sh setup     # once per test Pi
scripts/dev-vnc.sh connect   # leaves a tunnel open; Ctrl-C closes it
```

Then open **TigerVNC Viewer** (`brew install --cask tigervnc-viewer`) and connect to
`localhost:5900`.

## Gotchas

- **macOS Screen Sharing won't connect**: it insists on a password and the session has none
  (deliberately — the tunnel is the lock). Use TigerVNC.
- **No pointer**: the wall hides its cursor (`cursor: none` on the touch screen), so VNC has no
  cursor image to send. In TigerVNC, Options → Input → **Show dot when no cursor**.
- Mouse clicks and drags arrive as pointer events, which the shelf handles like touches.
- If the kiosk restarts, the service reconnects by itself within a few seconds.
- `scripts/dev-vnc.sh remove` takes it all off a Pi again.
