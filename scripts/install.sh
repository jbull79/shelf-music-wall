#!/usr/bin/env bash
# Provision a Shelf wall from a blank Raspberry Pi OS Lite install.
#
# Everything this does was previously prose: comments in docker/compose.pi.yml and a runbook a
# person followed by hand. That is fine once and a liability twice -- the knowledge lived in
# two files and one memory, and a step missed at 11pm is a fault found a week later.
#
#   sudo -v && ./scripts/install.sh          provision this machine
#   ./scripts/install.sh --check             report what is done and what is not; change nothing
#
# Safe to re-run. Every step checks before it acts, so a second run reports rather than repeats,
# and a half-finished install can be resumed by running it again.
#
# What it deliberately does NOT do, because these are physical or judgement calls:
#   - pair a Bluetooth speaker, or put a disc in a drive
#   - set the NAS account read-only (that lives on the NAS, and it is the real guarantee)
#   - fit or partition the NVMe
#   - log in to any registry, or handle any token
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
REPO="$PWD"

CHECK=0
[ "${1:-}" = "--check" ] && CHECK=1

USER_NAME="${SUDO_USER:-$USER}"
HOME_DIR="$(eval echo "~${USER_NAME}")"
MUSIC_DIR="${SHELF_MUSIC_DIR:-${HOME_DIR}/music}"

ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; }
todo() { printf '  \033[33m•\033[0m %s\n' "$1"; }
bad()  { printf '  \033[31m✗\033[0m %s\n' "$1"; }
step() { printf '\n\033[1m%s\033[0m\n' "$1"; }

# In --check mode every mutation becomes a report of what would happen. One code path, so the
# check cannot drift from what the install actually does -- which is the usual way a --dry-run
# starts lying.
act() {
  local what="$1"; shift
  if [ "$CHECK" -eq 1 ]; then todo "$what"; return 0; fi
  printf '  … %s\n' "$what"
  "$@"
}

# ---------------------------------------------------------------------------------------
step "0. Is this the right machine?"

if [ ! -e /etc/rpi-issue ] && ! grep -qi raspbian /etc/os-release 2>/dev/null; then
  bad "This does not look like Raspberry Pi OS. Refusing to reconfigure an unknown system."
  exit 2
fi
ok "Raspberry Pi OS"

ARCH="$(uname -m)"
if [ "$ARCH" != "aarch64" ]; then
  bad "Architecture is ${ARCH}; Shelf's images are arm64 only. Use the 64-bit image."
  exit 2
fi
ok "64-bit (${ARCH})"

if [ "$CHECK" -eq 0 ] && ! sudo -n true 2>/dev/null; then
  bad "Needs sudo. Run 'sudo -v' first, or re-run once passwordless sudo is set up below."
  exit 2
fi

# ---------------------------------------------------------------------------------------
step "1. Passwordless sudo"
# The mount sidecar and shelf's own power-off path both need it unattended.
SUDOERS="/etc/sudoers.d/010-${USER_NAME}"
# Tested by capability, not by filename. Pi OS ships its own grant (010_joe-nopasswd on the
# test box), and looking for one specific file reported "not configured" on a machine where
# passwordless sudo had been working for a fortnight -- then offered to add a second rule
# saying the same thing.
if sudo -n true 2>/dev/null; then
  ok "already works"
else
  act "grant ${USER_NAME} passwordless sudo" bash -c "
    echo '${USER_NAME} ALL=(ALL) NOPASSWD: ALL' | sudo tee '${SUDOERS}' >/dev/null
    sudo chmod 0440 '${SUDOERS}'
    # Verified before we walk away from it: a malformed sudoers file locks the machine out of
    # its own administration, and this is the one step that can do that.
    sudo visudo -c >/dev/null
  "
fi

# ---------------------------------------------------------------------------------------
step "2. Docker"
if command -v docker >/dev/null 2>&1; then
  ok "installed ($(docker --version 2>/dev/null | cut -d, -f1))"
else
  act "install Docker" bash -c "curl -fsSL https://get.docker.com | sudo sh"
fi

if id -nG "$USER_NAME" 2>/dev/null | tr ' ' '\n' | grep -qx docker; then
  ok "${USER_NAME} is in the docker group"
else
  act "add ${USER_NAME} to the docker group (needs a fresh login to take effect)" \
    sudo usermod -aG docker "$USER_NAME"
fi

if systemctl is-enabled docker >/dev/null 2>&1; then
  ok "docker starts at boot"
else
  # Without this the wall simply does not come back after a power cut, which is the one failure
  # nobody is present to notice.
  act "enable docker at boot" sudo systemctl enable --now docker
fi

# ---------------------------------------------------------------------------------------
step "3. CIFS, for NAS shares"
# mount.cifs lives in the sidecar image, but the kernel module is a host concern and must be
# loaded before any container tries to mount.
# Read from /proc/modules rather than by running lsmod: lsmod lives in /usr/sbin, which is not
# on an ordinary user's PATH, so the command failed silently and the module was reported
# missing on a Pi with a CIFS share mounted at the time. The runbook lists the same trap for
# rfkill; /proc is the version that cannot go wrong.
if grep -q '^cifs ' /proc/modules 2>/dev/null; then
  ok "cifs module loaded"
else
  act "load the cifs module" sudo modprobe cifs
fi
if [ -f /etc/modules-load.d/cifs.conf ]; then
  ok "cifs loads at boot"
else
  act "load cifs at boot" bash -c "echo cifs | sudo tee /etc/modules-load.d/cifs.conf >/dev/null"
fi

# ---------------------------------------------------------------------------------------
step "4. The music tree"
# /mnt/library is the whole tree as every container sees it: local is this machine's music, nas
# is where the sidecar puts shares. They have to nest on the host because Navidrome scans one
# folder and cannot have a mountpoint created inside its declared volume.
for d in /mnt/library/local /mnt/library/nas; do
  if [ -d "$d" ]; then ok "$d exists"; else act "create $d" sudo mkdir -p "$d"; fi
done
if [ -d "$MUSIC_DIR" ]; then
  ok "${MUSIC_DIR} exists"
else
  act "create ${MUSIC_DIR}" install -d -o "$USER_NAME" -g "$USER_NAME" "$MUSIC_DIR"
fi

FSTAB_LINE="${MUSIC_DIR}  /mnt/library/local  none  bind,ro,nofail  0  0"
if grep -qsF "/mnt/library/local" /etc/fstab; then
  ok "fstab bind present"
else
  # ro on the view, never on the source. That is what gives one directory two permissions:
  # music is added by writing to MUSIC_DIR -- where ripping will land -- while everything the
  # containers see is read-only, so the wall can never write to the collection.
  #
  # nofail matters as much: a bind whose source is missing must not stop the Pi booting.
  act "add the bind to /etc/fstab" bash -c "
    echo '${FSTAB_LINE}' | sudo tee -a /etc/fstab >/dev/null
    # Verified before it is trusted. A bad fstab is one of the few ways to make a Pi
    # unbootable, so this is checked before the machine is ever asked to use it.
    sudo findmnt --verify --fstab >/dev/null
    sudo systemctl daemon-reload
    sudo mount -a
  "
fi

if findmnt -no TARGET /mnt/library/local >/dev/null 2>&1; then
  ok "/mnt/library/local is mounted"
else
  [ "$CHECK" -eq 1 ] && todo "mount /mnt/library/local" || act "mount it" sudo mount -a
fi

# Propagation: nothing to do on a systemd host, but worth saying so rather than leaving the
# next person to wonder why the compose comments mention --make-rshared.
if [ "$(findmnt -no PROPAGATION / 2>/dev/null)" = "shared" ]; then
  ok "/ is shared — the sidecar's mounts propagate by themselves"
else
  bad "/ is not shared; NAS mounts will not reach the other containers"
fi

# ---------------------------------------------------------------------------------------
step "5. Audio and Bluetooth (PipeWire)"
if dpkg -s pipewire >/dev/null 2>&1; then
  ok "pipewire installed"
else
  act "install pipewire and the bluetooth codecs" \
    sudo apt-get install -y pipewire pipewire-pulse wireplumber libspa-0.2-bluetooth
fi

# Headless: without lingering, the user session -- and so PipeWire -- exists only while somebody
# is logged in, which on a wall display is never.
if loginctl show-user "$USER_NAME" -p Linger 2>/dev/null | grep -q yes; then
  ok "user session lingers (audio survives logout)"
else
  act "enable lingering for ${USER_NAME}" sudo loginctl enable-linger "$USER_NAME"
fi

# The server binds PipeWire's pulse dir (/run/user/<uid>/pulse) and will not let Docker create it
# (compose.pi.yml). At boot Docker can start before the lingering session has made it, and a missing
# bind source fails the container for good. So Docker waits for that session.
USER_UID="$(id -u "$USER_NAME")"
DOCKER_DROPIN=/etc/systemd/system/docker.service.d/10-shelf-after-user.conf
DROPIN_TEXT="[Unit]
Wants=user@${USER_UID}.service
After=user@${USER_UID}.service"
if [ "$(cat "$DOCKER_DROPIN" 2>/dev/null)" = "$DROPIN_TEXT" ]; then
  ok "docker starts after ${USER_NAME}'s session"
else
  act "start docker after ${USER_NAME}'s session (user@${USER_UID}.service)" bash -c "
    sudo install -d /etc/systemd/system/docker.service.d &&
    printf '%s\\n' '${DROPIN_TEXT}' | sudo tee '${DOCKER_DROPIN}' >/dev/null &&
    sudo systemctl daemon-reload
  "
fi

# WirePlumber drops Bluetooth audio when the user's session on the screen ends -- and the kiosk
# service IS that session, so restarting the kiosk disconnected the speaker Shelf was playing to
# (shelf, 2026-10-08). The wall has no other seat to hand audio to; keep Bluetooth up.
USER_HOME="$(getent passwd "$USER_NAME" | cut -d: -f6)"
WP_CONF="${USER_HOME}/.config/wireplumber/wireplumber.conf.d/90-shelf-bluetooth.conf"
# And a Bluetooth speaker never becomes the default output: WirePlumber ranks them above the Pi's
# own outputs, so one that reconnected by itself took over everything that plays to the default.
# Shelf plays to a speaker by name when it is chosen; nothing else should follow it there.
# And music only: Shelf never uses a microphone, but recording a speaker's monitor for the meters
# looked to WirePlumber like a call starting, and it switched the headphones to the mono 16 kHz
# headset profile ("tinny"). The headset profiles are not offered at all, and auto-switching is off.
WP_TEXT="wireplumber.profiles = {
  main = {
    monitor.bluez.seat-monitoring = disabled
  }
}
wireplumber.settings = {
  bluetooth.autoswitch-to-headset-profile = false
}
monitor.bluez.properties = {
  bluez5.roles = [ a2dp_source ]
}
monitor.bluez.rules = [
  {
    matches = [ { node.name = \"~bluez_output.*\" } ]
    actions = { update-props = { priority.session = 100, priority.driver = 100 } }
  }
]"
if [ "$(cat "$WP_CONF" 2>/dev/null)" = "$WP_TEXT" ]; then
  ok "bluetooth audio survives a kiosk restart and never becomes the default output"
else
  act "keep bluetooth up across kiosk restarts, never the default output (WirePlumber)" bash -c "
    sudo -u '${USER_NAME}' install -d '$(dirname "$WP_CONF")' &&
    printf '%s\\n' '${WP_TEXT}' | sudo -u '${USER_NAME}' tee '${WP_CONF}' >/dev/null
  "
fi

if grep -qs "^AutoEnable=true" /etc/bluetooth/main.conf; then
  ok "bluetooth powers on at boot"
else
  # The adapter ships down on a Lite image and stays down across reboots without this.
  act "set AutoEnable=true in /etc/bluetooth/main.conf" bash -c "
    if grep -qs '^\[Policy\]' /etc/bluetooth/main.conf; then
      sudo sed -i 's/^\[Policy\]/[Policy]\nAutoEnable=true/' /etc/bluetooth/main.conf
    else
      printf '\n[Policy]\nAutoEnable=true\n' | sudo tee -a /etc/bluetooth/main.conf >/dev/null
    fi
  "
fi

if command -v rfkill >/dev/null 2>&1 || [ -x /usr/sbin/rfkill ]; then
  if sudo /usr/sbin/rfkill list bluetooth 2>/dev/null | grep -q "Soft blocked: yes"; then
    act "unblock the bluetooth radio" sudo /usr/sbin/rfkill unblock bluetooth
  else
    ok "bluetooth radio not blocked"
  fi
fi

# ---------------------------------------------------------------------------------------
step "6. Shelf itself"
ENV_FILE="${REPO}/docker/.env"
if [ -f "$ENV_FILE" ]; then
  ok "docker/.env exists"
else
  # Generated rather than prompted for: this password exists only so two containers can talk to
  # each other, no human ever types it, and asking for one invites a weak one. No apostrophes --
  # shelf.sh *sources* this file.
  act "write docker/.env with a generated Navidrome password" bash -c "
    umask 077
    {
      echo '# Written by scripts/install.sh. Sourced by shelf.sh: no apostrophes in values.'
      echo 'SHELF_MUSIC_DIR=${MUSIC_DIR}'
      echo \"NAVIDROME_PASSWORD=\$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 28)\"
      echo '# The address a Sonos reaches this Pi on follows the live link (cable, else Wi-Fi) by'
      echo '# itself. Only for odd networks: pin one by hand -- the companion port, 8081.'
      echo '# SHELF_MEDIA_BASE_URL=http://192.168.1.218:8081'
    } > '${ENV_FILE}'
  "
fi

if [ -L /usr/local/bin/shelf ]; then
  ok "shelf is on PATH"
else
  act "put shelf on PATH" sudo ln -sf "${REPO}/scripts/shelf.sh" /usr/local/bin/shelf
fi

PROFILE="${HOME_DIR}/.profile"
if grep -qs "shelf commands" "$PROFILE"; then
  ok "login banner installed"
else
  # Guarded on an interactive TTY so it never emits into a scripted ssh session and garbles
  # whatever is parsing the output.
  act "add the login banner" bash -c "cat >> '${PROFILE}' <<'BANNER'

# >>> shelf commands >>>
if [ -n \"\$PS1\" ] && [ -t 1 ]; then
  printf '\n\033[1mShelf — wall service controls\033[0m\n'
  printf '  shelf up        start the stack\n'
  printf '  shelf update    take a new build from the registry\n'
  printf '  shelf down      stop it gracefully\n'
  printf '  shelf restart   restart\n'
  printf '  shelf status    what is running\n'
  printf '  shelf logs      follow logs (add a service name for one)\n'
  printf '  shelf -p        clean shutdown, then power off\n\n'
fi
# <<< shelf commands <<<
BANNER"
fi

# ---------------------------------------------------------------------------------------
step "7. Network — prefer wired, keep wireless the fallback"
# Option B (see docs/PI-SETUP.md): both interfaces keep their own address; ethernet is
# preferred for traffic whenever it is plugged, WiFi carries everything otherwise. Deliberately
# NOT a bond -- a wireless interface in a bond is fragile on a Pi regardless of model, and this
# gets the real goal (stable to reach, wired-preferred for bulk transfer) without that.
#
# This is the only automatable half. The stable *address* is a DHCP reservation on the router,
# which no script on the Pi can set and which must never be faked with a baked-in static IP --
# see the reminder below. The stable *name* is shelf.local, already provided by avahi.
if command -v nmcli >/dev/null 2>&1; then
  # NetworkManager prefers a lower route-metric. Ethernet below WiFi means the wired link wins
  # the default route whenever it is up, and WiFi takes over the moment it is not -- no bond,
  # no failover daemon. Changing a metric does not drop the link, so this is safe to run over
  # the very connection you are on.
  #
  # Through sudo. Over ssh polkit answers "auth" for settings.modify.system -- Pi OS only grants
  # it to the local seat -- so a bare nmcli failed with "Insufficient privileges" on the test box
  # and set -e took steps 8-9 down with it. On Pi OS the profiles are netplan's
  # (/etc/netplan/90-NM-<uuid>.yaml, rendered into /run/NetworkManager): NetworkManager writes a
  # root edit back into that yaml itself, so nmcli is still the right tool, and the netplan CLI
  # is not even installed.
  #
  # Picked by UUID, not NAME: NAME is user text ("netplan-wlan0-Home Wi-Fi") and -t escapes any
  # colon in it. Docker's veth profiles are also 802-3-ethernet, so they are skipped -- the first
  # "ethernet" in the list is not reliably eth0.
  set_metric() {
    local type="$1" want="$2" label="$3"
    local uuid
    uuid="$(nmcli -t -f UUID,TYPE,DEVICE connection show 2>/dev/null \
      | awk -F: -v t="$type" '$2==t && $3 !~ /^veth/ {print $1; exit}')"
    if [ -z "$uuid" ]; then
      todo "no ${label} connection yet — its route-metric will need setting once it first connects"
      return
    fi
    local name now
    name="$(nmcli -g connection.id connection show "$uuid" 2>/dev/null)"
    now="$(nmcli -g ipv4.route-metric connection show "$uuid" 2>/dev/null)"
    if [ "$now" = "$want" ]; then
      ok "${label} route-metric already ${want} (${name})"
    else
      # A failure here is reported, not fatal: the wall works without the preference, and the
      # steps after this one matter more.
      # The profile changes now; the live route follows on the link's next connect (or
      # 'sudo nmcli device reapply <dev>', which does not drop it).
      act "set ${label} route-metric ${want} (${name}; live from its next connect)" \
        sudo nmcli connection modify "$uuid" ipv4.route-metric "$want" \
        || todo "could not set ${label} route-metric — run: sudo nmcli connection modify ${uuid} ipv4.route-metric ${want}"
    fi
  }
  # 100/600 are NetworkManager's own defaults for wired/wifi, made explicit so the preference
  # is guaranteed rather than inherited -- and obvious to the next reader.
  set_metric "802-3-ethernet" 100 "ethernet"
  set_metric "802-11-wireless" 600 "WiFi"
else
  todo "NetworkManager (nmcli) not found — set ethernet's route-metric below WiFi's by hand"
fi

step "7b. Network from Settings — host side"
# Settings -> Network (the wall and the phone) changes Wi-Fi and Tailscale through the shelf-network
# helper, which runs as ${USER_NAME}'s uid. Three host grants make that work, and a dispatcher holds
# Wi-Fi off while the cable is connected -- on the host, so it works with the containers down.
if [ -d /etc/NetworkManager ]; then
  DISPATCHER=/etc/NetworkManager/dispatcher.d/90-shelf-wifi-follow-cable
  if cmp -s scripts/shelf-wifi-follow-cable "$DISPATCHER"; then
    ok "Wi-Fi follows the cable (NetworkManager dispatcher installed and current)"
  else
    # root-owned and not world-writable, or NetworkManager refuses to run it
    act "install the Wi-Fi-off-while-cabled dispatcher" \
      sudo install -m 0755 -o root -g root scripts/shelf-wifi-follow-cable "$DISPATCHER"
  fi

  POLKIT=/etc/polkit-1/rules.d/50-shelf-network.rules
  want="$(sed "s|@USER@|${USER_NAME}|g" scripts/shelf-network.polkit.rules)"
  if [ "$want" = "$(sudo -n cat "$POLKIT" 2>/dev/null)" ]; then
    ok "${USER_NAME} may control NetworkManager (polkit rule)"
  else
    act "let ${USER_NAME} control NetworkManager (polkit rule)" bash -c \
      'printf "%s\n" "$1" | sudo tee "$2" >/dev/null && sudo chmod 0644 "$2"' _ "$want" "$POLKIT"
  fi
else
  todo "NetworkManager not found — Settings -> Network will say Wi-Fi is not available"
fi

# Where the helper keeps the Wi-Fi-off-while-cabled setting, for the dispatcher to read. Made here
# with the right owner: Docker would make a missing bind source root's, and the helper could not write.
if [ "$(stat -c %U /var/lib/shelf-network 2>/dev/null)" = "$USER_NAME" ]; then
  ok "/var/lib/shelf-network belongs to ${USER_NAME}"
else
  act "make /var/lib/shelf-network for the network helper" \
    sudo install -d -m 0755 -o "$USER_NAME" -g "$USER_NAME" /var/lib/shelf-network
fi

if command -v tailscale >/dev/null 2>&1; then
  # The operator may run up/down/login/logout without root; the helper is that user.
  if sudo -n tailscale debug prefs 2>/dev/null | grep -q "\"OperatorUser\": \"${USER_NAME}\""; then
    ok "${USER_NAME} is Tailscale's operator"
  else
    act "make ${USER_NAME} Tailscale's operator" sudo tailscale set --operator="$USER_NAME"
  fi
else
  todo "Tailscale not installed — Settings -> Network shows it as not available"
fi

step "8. Power-off and restart buttons — host side"
# The wall's Settings panel has a power-off button. The server (unprivileged, in a container)
# cannot halt the host, so it drops /run/shelf/poweroff.request; these host units watch that
# and power down. Idempotent: re-running re-copies and re-enables.
if command -v systemctl >/dev/null 2>&1; then
  if [ -f /etc/systemd/system/shelf-poweroff.path ] \
     && cmp -s scripts/shelf-poweroff.path /etc/systemd/system/shelf-poweroff.path \
     && cmp -s scripts/shelf-poweroff.service /etc/systemd/system/shelf-poweroff.service \
     && cmp -s scripts/shelf-reboot.path /etc/systemd/system/shelf-reboot.path \
     && cmp -s scripts/shelf-reboot.service /etc/systemd/system/shelf-reboot.service \
     && [ -f /etc/tmpfiles.d/shelf.conf ]; then
    ok "power-off and restart watchers installed and current"
  else
    act "install the power-off and restart watcher units" bash -c '
      sudo install -m 0644 scripts/shelf-poweroff.path    /etc/systemd/system/shelf-poweroff.path &&
      sudo install -m 0644 scripts/shelf-poweroff.service /etc/systemd/system/shelf-poweroff.service &&
      sudo install -m 0644 scripts/shelf-reboot.path      /etc/systemd/system/shelf-reboot.path &&
      sudo install -m 0644 scripts/shelf-reboot.service   /etc/systemd/system/shelf-reboot.service &&
      sudo install -m 0644 scripts/shelf-poweroff.tmpfiles /etc/tmpfiles.d/shelf.conf &&
      sudo systemd-tmpfiles --create /etc/tmpfiles.d/shelf.conf &&
      sudo systemctl daemon-reload &&
      sudo systemctl enable --now shelf-poweroff.path shelf-reboot.path'
  fi
else
  todo "systemd not found — the wall's power-off button will have nothing to act on"
fi

step "8b. Logs that survive a reboot (10 days)"
# The journal defaults to memory, so a crash that needs a power-off leaves nothing to read.
# scripts/journald-shelf.conf keeps it on disk for 10 days (capped at 1 GB); the containers log
# into it (docker/compose.pi.yml).
if command -v systemctl >/dev/null 2>&1; then
  if cmp -s scripts/journald-shelf.conf /etc/systemd/journald.conf.d/90-shelf.conf; then
    ok "journal kept on disk for 10 days"
  else
    act "keep the journal on disk for 10 days" bash -c '
      sudo install -d -m 0755 /etc/systemd/journald.conf.d /var/log/journal &&
      sudo install -m 0644 scripts/journald-shelf.conf /etc/systemd/journald.conf.d/90-shelf.conf &&
      sudo systemd-tmpfiles --create --prefix /var/log/journal &&
      sudo systemctl restart systemd-journald'
  fi
fi

step "8c. The wall (native, packages/wall-rs)"
# The native wall is the wall: the Chromium kiosk was retired on 2026-10-25, and the wall needs no
# browser (shelf dropped Chromium 2026-10-27; a Pi that has it can `apt-get purge chromium`).
# cage gives it the screen. Its binary arrives with `shelf update`, so nothing on the
# screen is switched until that binary is here -- a Pi is never left with no wall at all.
if command -v cage >/dev/null; then
  ok "cage installed"
else
  act "install cage (the wall's compositor)" sudo apt-get install -y cage
fi
want="$(sed -e "s|@USER@|${USER_NAME}|g" -e "s|@HOME@|${HOME_DIR}|g" scripts/shelf-wall-rs.service)"
if [ "$want" = "$(cat /etc/systemd/system/shelf-wall-rs.service 2>/dev/null)" ]; then
  ok "native wall unit installed and current"
else
  act "install the native wall unit" bash -c \
    'printf "%s\n" "$1" | sudo tee /etc/systemd/system/shelf-wall-rs.service >/dev/null && sudo systemctl daemon-reload' _ "$want"
fi
if [ ! -x "${HOME_DIR}/.shelf/bin/wall-rs" ]; then
  todo "run shelf update (it brings the native wall), then this script again to put it on the screen"
else
  if [ -f /etc/systemd/system/shelf-kiosk.service ]; then
    act "retire the Chromium kiosk unit" bash -c '
      sudo systemctl disable --now shelf-kiosk 2>/dev/null || true
      sudo rm -f /etc/systemd/system/shelf-kiosk.service && sudo systemctl daemon-reload'
  else
    ok "no Chromium kiosk unit"
  fi
  if [ "$(systemctl is-enabled shelf-wall-rs 2>/dev/null)" = enabled ]; then
    ok "native wall on the screen (shelf wall)"
  else
    act "put the native wall on the screen" sudo systemctl enable --now shelf-wall-rs
  fi
fi

step "8d. Wall watchdog"
# If the wall stops answering (a hang, not a crash: systemd restarts a crash itself), restart it
# (scripts/shelf-wall-watchdog.sh). Named shelf-kiosk-watchdog until 2026-10-27; the old name goes.
if [ -f /etc/systemd/system/shelf-kiosk-watchdog.timer ]; then
  act "retire the old shelf-kiosk-watchdog name" bash -c '
    sudo systemctl disable --now shelf-kiosk-watchdog.timer 2>/dev/null || true
    sudo rm -f /etc/systemd/system/shelf-kiosk-watchdog.timer /etc/systemd/system/shelf-kiosk-watchdog.service \
               /usr/local/bin/shelf-kiosk-watchdog && sudo systemctl daemon-reload'
fi
if cmp -s scripts/shelf-wall-watchdog.sh /usr/local/bin/shelf-wall-watchdog \
   && cmp -s scripts/shelf-wall-watchdog.timer /etc/systemd/system/shelf-wall-watchdog.timer \
   && cmp -s scripts/shelf-wall-watchdog.service /etc/systemd/system/shelf-wall-watchdog.service; then
  ok "wall watchdog installed and current"
else
  act "install the wall watchdog" bash -c '
    sudo install -m 0755 scripts/shelf-wall-watchdog.sh      /usr/local/bin/shelf-wall-watchdog &&
    sudo install -m 0644 scripts/shelf-wall-watchdog.service /etc/systemd/system/shelf-wall-watchdog.service &&
    sudo install -m 0644 scripts/shelf-wall-watchdog.timer   /etc/systemd/system/shelf-wall-watchdog.timer &&
    sudo systemctl daemon-reload &&
    sudo systemctl enable --now shelf-wall-watchdog.timer'
fi

step "8e. A quiet start"
# No rainbow square, no logos, no kernel lines or login prompt on the screen before the wall's own
# splash (scripts/shelf-quiet-boot; the owner saw the text, 2026-10-27). The lines still reach the journal.
if [ -f /boot/firmware/cmdline.txt ] || [ -f /boot/cmdline.txt ]; then
  if scripts/shelf-quiet-boot --check 2>/dev/null; then
    ok "quiet start (cmdline.txt and config.txt)"
  else
    act "quiet the start: console off the screen, no splash (originals kept as *.shelf-bak)" \
      sudo scripts/shelf-quiet-boot
  fi
else
  todo "no cmdline.txt in /boot/firmware or /boot — not a Raspberry Pi OS boot partition; start left as it is"
fi
# The Shelf logo at start-up and power-off (Plymouth, scripts/plymouth-shelf). Made by hand on shelf
# on 2026-10-06; here since 2026-10-28 so every wall has it. The theme is built into the initramfs,
# so choosing it rebuilds that (-R), which takes a minute.
if command -v plymouth >/dev/null 2>&1 || [ -x /usr/sbin/plymouthd ]; then
  THEME=/usr/share/plymouth/themes/shelf
  if cmp -s scripts/plymouth-shelf/shelf.plymouth "$THEME/shelf.plymouth" \
     && cmp -s scripts/plymouth-shelf/shelf.script "$THEME/shelf.script" \
     && cmp -s scripts/plymouth-shelf/shelf-splash.png "$THEME/shelf-splash.png"; then
    ok "Shelf logo theme installed and current"
  else
    act "install the Shelf logo theme" bash -c "
      sudo install -d -m 0755 $THEME &&
      sudo install -m 0644 scripts/plymouth-shelf/shelf.plymouth scripts/plymouth-shelf/shelf.script \
                           scripts/plymouth-shelf/shelf-splash.png $THEME/ &&
      sudo plymouth-set-default-theme -R shelf"
  fi
  if [ "$(sudo -n plymouth-set-default-theme 2>/dev/null)" = shelf ]; then
    ok "the Shelf logo is the start-up screen"
  else
    act "make the Shelf logo the start-up screen (rebuilds the initramfs)" sudo plymouth-set-default-theme -R shelf
  fi
  QUIT=/etc/systemd/system/plymouth-quit.service.d/retain.conf
  if cmp -s scripts/plymouth-shelf/quit-retain.conf "$QUIT"; then
    ok "the logo stays until the wall draws"
  else
    act "keep the logo until the wall draws" bash -c "
      sudo install -D -m 0644 scripts/plymouth-shelf/quit-retain.conf $QUIT && sudo systemctl daemon-reload"
  fi
  # Power-off, reboot, halt, kexec: the logo straight away, no shutdown text first.
  for unit in poweroff:shutdown reboot:reboot halt:shutdown kexec:shutdown; do
    name="${unit%%:*}" mode="${unit##*:}"
    drop="/etc/systemd/system/plymouth-${name}.service.d/shelf-quiet.conf"
    want="$(sed "s|@MODE@|${mode}|" scripts/plymouth-shelf/shutdown-quiet.conf)"
    if [ "$want" = "$(cat "$drop" 2>/dev/null)" ]; then
      ok "no text before the logo at ${name}"
    else
      act "no text before the logo at ${name}" bash -c \
        'printf "%s\n" "$1" | sudo install -D -m 0644 /dev/stdin "$2" && sudo systemctl daemon-reload' _ "$want" "$drop"
    fi
  done
else
  todo "Plymouth not installed (sudo apt-get install plymouth) — no Shelf logo at start-up or power-off"
fi
# The login prompt on tty1 showed until the wall took the screen. The wall is the only thing there;
# a person at the Pi uses ssh, or another console (Ctrl+Alt+F2).
if [ "$(systemctl is-enabled getty@tty1 2>/dev/null)" = enabled ]; then
  act "no login prompt on the wall's screen (getty@tty1)" sudo systemctl disable getty@tty1
else
  ok "no login prompt on the wall's screen"
fi

step "9. Update button — host side"
# Settings -> Updates -> "Update now". Like power-off, the server cannot act on its host, so it
# drops /run/shelf/update.request (the same tmpfs dir, made by the tmpfiles entry above); these
# units watch it and run `shelf update-from-wall`, which reports back in /run/shelf/update.status.
# The overnight update (shelf-autoupdate.timer) is installed alongside but acts only once
# Settings -> Updates -> "Update automatically" is turned on: finished releases only, at the time
# chosen there, never while music plays. Until then the wall changes only when asked.
if command -v systemctl >/dev/null 2>&1; then
  if [ -f /etc/systemd/system/shelf-update.path ] \
     && cmp -s scripts/shelf-update.path /etc/systemd/system/shelf-update.path \
     && cmp -s scripts/shelf-update.service /etc/systemd/system/shelf-update.service; then
    ok "update watcher installed and current"
  else
    act "install the update watcher units" bash -c '
      sudo install -m 0644 scripts/shelf-update.path    /etc/systemd/system/shelf-update.path &&
      sudo install -m 0644 scripts/shelf-update.service /etc/systemd/system/shelf-update.service &&
      sudo systemctl daemon-reload &&
      sudo systemctl enable --now shelf-update.path'
  fi
  if [ -f /etc/systemd/system/shelf-autoupdate.timer ] \
     && cmp -s scripts/shelf-autoupdate.timer /etc/systemd/system/shelf-autoupdate.timer \
     && cmp -s scripts/shelf-autoupdate.service /etc/systemd/system/shelf-autoupdate.service; then
    ok "overnight update timer installed and current (off until turned on in Settings)"
  else
    act "install the overnight update timer (off until turned on in Settings)" bash -c '
      sudo install -m 0644 scripts/shelf-autoupdate.timer   /etc/systemd/system/shelf-autoupdate.timer &&
      sudo install -m 0644 scripts/shelf-autoupdate.service /etc/systemd/system/shelf-autoupdate.service &&
      sudo systemctl daemon-reload &&
      sudo systemctl enable --now shelf-autoupdate.timer'
  fi
else
  todo "systemd not found — the wall's Update now button will have nothing to act on"
fi

step "Left for a person"
# Stated every run, check or not. These are the steps that cannot be automated, and the way
# they get forgotten is by being mentioned once at the end of an install nobody re-reads.
if [ -f "$HOME_DIR/.docker/config.json" ] && grep -qs ghcr.io "$HOME_DIR/.docker/config.json"; then
  ok "logged in to ghcr.io — 'shelf update' can pull builds"
else
  todo "docker login ghcr.io -u <github-username>   (a classic PAT with read:packages)"
fi
wlan_mac="$(cat /sys/class/net/wlan0/address 2>/dev/null || echo unknown)"
todo "On the router, reserve a fixed IP for the WiFi MAC ${wlan_mac} (wlan0) so the wall's"
todo "  address never drifts. shelf.local is the stable name either way. A static IP baked into"
todo "  this script is deliberately avoided — it would misfire on any other network."
todo "Set the NAS account read-only on the NAS. That, not our encryption, is the guarantee."
todo "Pair a Bluetooth speaker by hand: bluetoothctl → scan on → pair/trust/connect <MAC>."
todo "Fit the NVMe, then follow §5 of docs/PI-SETUP.md — rip/ must be a sibling of music/."

if [ "$CHECK" -eq 1 ]; then
  printf '\nCheck only: nothing was changed.\n'
else
  cat <<NOTE

Provisioned. If the docker group was added just now, log out and back in before:

  shelf update      pull a build and start        (once logged in to ghcr.io)
  shelf up          start from locally built images

NOTE
fi
