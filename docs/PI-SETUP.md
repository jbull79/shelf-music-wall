# Setting up a Shelf Pi from a blank card

Everything needed to go from a fresh SD card to a running wall. Written so it can be followed
without reading any other document, and kept current as things are learned on `shelf` — where
every step below has actually been run.

Order matters: the storage layout has to exist before the containers start, and Docker has to be
able to see it.

---

## 1. The image

**Raspberry Pi OS (64-bit), Lite.** No desktop — the wall is a native app in `cage`, not a desktop

> **The wall must talk to the server over loopback (`http://127.0.0.1:8080`, the native wall's
> default `--server`), not to the Pi's LAN name.**
> This is a requirement, not a preference. Only one client decodes audio, and the server now
> refuses a second claimer so that a phone opening the wall cannot take the music off the
> speakers and into a pocket. The wall has to be able to insist, and the way it is recognised
> is being served over loopback. A wall pointed at `http://shelf.local:8080` is
> indistinguishable from a phone and will lose the argument it needs to win.

## Playing to a Sonos needs two things the container cannot work out for itself

Both were found on shelf, not in a test, and both fail silently if missed.

1. **The address a *speaker* reaches the Pi on follows the live link** (since 2026-10-27). A
   Sonos fetches our audio itself, so this is never loopback and never a container address: the
   first deploy picked `172.18.0.4`, the Docker bridge. The server now reads the interface
   carrying the default route (cable, else Wi-Fi) every few seconds, which is only honest because
   it shares the host's network — `SHELF_HOST_NETWORK=1` in `compose.pi.yml` says so; without it a
   container's guess is still refused. Pull the cable and a playing Sonos is handed the track again
   at the Wi-Fi address, at the same place. `SHELF_MEDIA_BASE_URL` in `docker/.env` still wins
   (the companion port, `http://<ip>:8081`), but only for odd networks: it pins one address.
   **Don't set it on a wall that runs install.sh step 7b:** its dispatcher turns Wi-Fi off while
   cabled, which would leave a pinned Wi-Fi address dead. (Shelf's own pinned lines were removed;
   none were left on 2026-12-07.)

   **A paired phone is tied to the address it paired at.** Its pairing lives in the browser's
   storage for that address, and with Wi-Fi off while cabled the Pi's address changes with the
   cable (eth0's, or wlan0's). A phone paired on one must pair again on the other. Pair while the
   wall is as it usually is (cabled), or turn the hold off if phones matter more than the radio.

2. **`shelf-server` runs on the host network** (already set in `compose.pi.yml`). Discovery is
   SSDP — a UDP M-SEARCH to `239.255.255.250` — and that does not cross a Docker bridge. The
   same search from the Pi host found the speaker; from inside the container it found nothing.
   Because a host-network container has no service DNS, Navidrome publishes on
   `127.0.0.1:4533` and the server reaches it there. **Never widen that to `4533:4533`** — that
   puts the unauthenticated index back on the LAN.

## Taking a build, rather than making one

The Pi used to compile its own images. That cost minutes on the machine that is meant to be
playing music, and twice in one evening a deploy died with the connection part-way through.
Builds now happen on an Apple Silicon Mac — arm64, the same architecture as the Pi, so it
builds natively with no emulation — and the Pi pulls the result.

**One-time, on the Pi.** The registry is private, so Docker has to be able to read it:

```bash
docker login ghcr.io -u <your-github-username>
```

The password is a GitHub personal access token with the `read:packages` scope, made at
https://github.com/settings/tokens. Create it yourself and paste it at the prompt — it is a
credential, so it should not travel through anything else.

**Then, whenever there is a new build:**

```bash
shelf update              # pull the latest and restart
shelf update sha-a1b2c3d  # pull one exact build
```

The sha form is how a rollback works: `main` moves with every push, a sha tag never does.
What was pulled is recorded in `~/.shelf/deployed.env`, and every later `shelf up` reads it —
so a plain restart cannot silently revert the wall to whatever was last built by hand on the
Pi, which would undo an update without saying so.

**Every update copies the library database first.** Stars, merges, corrections, pairings and
playlists all live in one file, and migrations only go forwards, so `shelf update` takes a copy
(`/data/backups` in the server's volume, the newest 10 kept) before anything moves, and stops if
it cannot. `shelf backups` lists them; `shelf restore <backup>` puts one back, keeping what was
there as another copy. To undo an update: restore the copy taken before it, then
`shelf update <the build before>`.

**Logs are kept for 10 days, across reboots.** install.sh puts `scripts/journald-shelf.conf` in
place (the journal otherwise lives in memory and a power-off loses it), and every container logs
into the journal. After a crash:

```bash
journalctl -b -1 -p warning        # how the last boot ended: warnings and errors
journalctl -b -1 -u shelf-wall-rs  # the wall, last boot
journalctl CONTAINER_NAME=shelf-shelf-server-1 --since "2 hours ago"
```

**Updates.** `shelf update` installs the newest finished release (a `vX.Y.Z` tag) and moves the
checkout to that tag, so the compose files match the images. `shelf update <tag>` installs any
build instead -- `v0.3.0`, `sha-1a2b3c4`, or `main` for the latest build -- which is how a dev wall
is put where you want it and how a rollback works. Settings -> Maintenance -> Updates -> "Update
now" does the same as a plain `shelf update`.

**Overnight updates are off until someone turns them on** in Settings -> Updates -> "Update
automatically". Then `shelf-autoupdate.timer` (installed by install.sh) installs a newer finished
release at the time chosen there (default 04:30), never while music is playing, and Settings shows
how the last night went. Releases only: a release has passed the e2e suite on a wall
(docs/RELEASE.md). A dev wall leaves it off and is updated by hand.

**If the registry is unreachable**, nothing is stuck: `docker/compose.pi.yml` still defaults to
the locally built image names, so `docker compose build` on the Pi works exactly as before.

## Reboot, verified end to end 2026-09-06

`sudo systemctl reboot` on shelf, untouched afterwards. SSH returned in ~150s; all three
containers came back on their own (`restart: unless-stopped` plus docker enabled at boot); the
`/mnt/library/local` bind returned from fstab; the NAS share reconnected by itself using the
stored encrypted credentials; 582 albums intact; the queue survived and came back **paused**;
volume persisted; the Kitchen Sonos was rediscovered; Navidrome stayed refused from the LAN;
ready in 20s, which is the configured floor.

Only the `local` bind needs an fstab line. The `/mnt/library/nas` self-bind and `--make-rshared`
in the compose comments are *not* needed here, because `/` is already `shared` on a systemd
host and the sidecar's mounts propagate without them — confirmed by `findmnt` after the reboot.

session. Flash with Raspberry Pi Imager and set, in its advanced options:

- hostname (`shelf` for the test box)
- username `pi`, and **your SSH public key** — not a password
- wifi and locale

```bash
ssh -4 pi@<hostname>.local          # -4: mDNS resolves to a v6 address that may not route
sudo apt update && sudo apt full-upgrade -y && sudo reboot
```

## 2. Passwordless sudo

The deploy script and the mount sidecar both need it unattended.

```bash
echo "pi ALL=(ALL) NOPASSWD: ALL" | sudo tee /etc/sudoers.d/010-pi-nopasswd
sudo visudo -c                      # must say "parsed OK" before you log out
```

## 3. Docker

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker pi         # log out and back in for this to take effect
sudo systemctl enable --now docker  # must be enabled, or nothing comes back after a reboot
```

## 4. CIFS, for NAS shares

The sidecar runs `mount.cifs`, but the **kernel module lives on the host** and must be present
before the container tries.

```bash
sudo modprobe cifs
echo cifs | sudo tee /etc/modules-load.d/cifs.conf   # survives reboot
```

## 5. The music tree

`/mnt/library` is the whole music tree as every container sees it. `local` is this machine's own
music; `nas` is where the mount sidecar puts shares.

```bash
sudo mkdir -p /mnt/library/local /mnt/library/nas
mkdir -p ~/music                     # until the NVMe arrives, this is the local library
```

Persist the bind in `/etc/fstab` so it survives a reboot:

```
/home/pi/music  /mnt/library/local  none  bind,ro,nofail  0  0
```

```bash
sudo findmnt --verify --fstab        # must be clean before you trust it
sudo mount -a && sudo systemctl daemon-reload
```

**Why `ro` here and not on the source.** The bind gives one directory two permissions: the source
stays read/write — that is where ripping will write — while everything Shelf sees is read-only,
so the wall can never write to the collection.

**No propagation entry is needed.** On a systemd host `/` is already `shared`, so mounts the
sidecar makes under `/mnt/library/nas` propagate to the other containers by themselves. Verify
with `findmnt -o TARGET,PROPAGATION /`.

### When the NVMe arrives

Keep both halves of that split, and leave room for ripping. Do **not** mount the disk straight
onto `/mnt/library/local` — that makes the only copy read-only and leaves nowhere to rip to.

```
UUID=<nvme-uuid>  /srv/shelf          ext4  defaults,noatime,nofail  0  2
/srv/shelf/music  /mnt/library/local  none  bind,ro,nofail           0  0
```

`/srv/shelf/rip` is the ripping staging area and is a **sibling** of `music/`, never a child:
anything under `music/` gets scanned, and a half-written FLAC must never be. One filesystem, so
publishing a finished rip is an atomic `rename()`. Then point `SHELF_MUSIC_DIR` at
`/srv/shelf/music`. See `docs/superpowers/plans/2026-09-04-shelf-p9-ripping.md`.

## 6. Bluetooth and audio (PipeWire)

**Decided 2026-09-04: PipeWire**, not bluez-alsa. Not on features — on the fact that it is what
Pi OS ships and tests, and Bluetooth is the thing most likely to misbehave. The app only ever
addresses a *named output*, so this is a provisioning choice, reversible without touching Shelf.

```bash
sudo apt install -y pipewire pipewire-pulse wireplumber libspa-0.2-bluetooth
# Headless: the session must run without anyone logging in.
sudo loginctl enable-linger pi
systemctl --user enable --now pipewire pipewire-pulse wireplumber
```

The adapter ships **rfkill-blocked and down** on a Lite image:

```bash
sudo rfkill unblock bluetooth        # /usr/sbin — use sudo or it is "command not found"
sudo hciconfig hci0 up
```

Make it power on at boot — add under `[Policy]` in `/etc/bluetooth/main.conf`:

```
AutoEnable=true
```

Pairing is done on the wall: **Settings → Bluetooth speakers → Find speakers**, with the speaker
in pairing mode, then **Pair**. Choose it in the output picker to play to it. The
`shelf-bluetooth` container drives BlueZ over the host's system D-Bus; the server plays through
PipeWire's pulse socket (`/run/user/1000/pulse`, bound alone at `/run/pulse` -- never all of
`/run/user/1000`, which holds pi's systemd user bus), which needs the lingering session above.
The helper talks to BlueZ as uid 1000 under BlueZ's default D-Bus policy (never as root).

Docker must start after that session, or at boot the pulse directory may not exist yet and the
server container fails to start (the bind is deliberately not created for it). `install.sh` adds
a drop-in that orders Docker after `user@1000.service`; on an existing Pi (shelf) do it by hand:

```bash
sudo mkdir -p /etc/systemd/system/docker.service.d
printf '[Unit]\nWants=user@%s.service\nAfter=user@%s.service\n' "$(id -u)" "$(id -u)" \
  | sudo tee /etc/systemd/system/docker.service.d/10-shelf-after-user.conf
sudo systemctl daemon-reload
```

Two WirePlumber behaviours are wrong for a wall (both found 2026-10-08): it drops Bluetooth audio
when the user's session on the screen ends -- and the kiosk service is that session, so restarting
the kiosk disconnected the speaker Shelf was playing to -- and it ranks a Bluetooth speaker above
the Pi's own outputs, so a speaker that reconnects by itself becomes the default output. A third:
recording a speaker's monitor for the meters looked to it like a call starting, and it switched the
headphones to the mono 16 kHz headset profile -- so only the music (A2DP) profiles are offered. And
only the *sending* one: with the Pi also offered as a speaker, an Echo connected from its own end
("Alexa, connect Bluetooth") took the Pi as *its* speaker and left Shelf no output to play to
(2026-10-09). Shelf
plays to a speaker by name when it is chosen; nothing else should follow it there. `install.sh`
fixes both for the user; by hand on an existing Pi:

```bash
mkdir -p ~/.config/wireplumber/wireplumber.conf.d
cat > ~/.config/wireplumber/wireplumber.conf.d/90-shelf-bluetooth.conf <<'CONF'
wireplumber.profiles = {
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
    matches = [ { node.name = "~bluez_output.*" } ]
    actions = { update-props = { priority.session = 100, priority.driver = 100 } }
  }
]
CONF
systemctl --user restart wireplumber
```

A speaker connected while WirePlumber restarts can come back with its call profile only: disconnect
and reconnect it (Settings → Bluetooth speakers) and it returns on A2DP.

**USB Bluetooth adapter.** The Pi's own Bluetooth sits on a UART, and LDAC crackled on it
(2026-10-08), so Shelf defaults to aptX there. A USB adapter moves Bluetooth onto USB, where LDAC
should hold. Plug it in and that is all: the helper prefers a USB adapter whenever one is present,
powers the onboard one off by itself (and back on if the dongle is pulled), and Settings →
Bluetooth speakers then says "USB Bluetooth adapter — LDAC by default". No `config.txt` edit, no
reboot. Pairings belong to an adapter, so each speaker must be **paired again, once, on the
dongle**. What to buy: a Bluetooth 5.x USB adapter with mainline Linux support (Realtek RTL8761B or
an Intel chipset are safe), ideally with an external antenna. A connected speaker's codec can be
changed by hand in the same fold (LDAC / aptX tick boxes); the choice is remembered per speaker.
See `docs/superpowers/specs/2026-10-08-bluetooth-codec-choice.md`.

`bluetoothctl` still works for diagnosis.
The Pi's own identity is `shelf` / `E4:5F:01:0F:52:67` on the test box.

## 7. Shelf itself

```bash
git clone git@github.com:<owner>/shelf.git ~/shelf     # deploy key must be on the repo
cd ~/shelf/docker
```

Create `docker/.env` — **no apostrophes in any value**, the deploy script *sources* this file:

```
SHELF_MUSIC_DIR=/home/pi/music
NAVIDROME_PASSWORD=<something long>
```

Then bring it up:

```bash
~/shelf/scripts/shelf.sh up
sudo ln -sf /home/pi/shelf/scripts/shelf.sh /usr/local/bin/shelf   # then just `shelf up`
```

`shelf` controls the stack: `up`, `down`, `restart`, `status`, `logs [service]`, and `shelf -p`
for a clean shutdown followed by power off — which matters, because pulling the power on a live
stack kills SQLite mid-write.

**A login banner** listing those commands lives at the end of `~/.profile`, guarded by
`[ -n "$PS1" ] && [ -t 1 ]` so it never emits into a scripted ssh session.

### What comes up by itself after this

- Containers are `restart: unless-stopped` and Docker is enabled, so the stack returns on boot
- The NAS reconnects unattended — its password is stored encrypted (`/data/secret.key`, 0600)
- The local bind is in fstab
- `shelf update` copies a new wall binary out of its image and restarts the wall when it changed

## 7b. Network — prefer wired, keep wireless the fallback (option B)

Both interfaces keep their own address. Ethernet is preferred for traffic whenever it is
plugged (a lower NetworkManager route-metric — 100 wired vs 600 WiFi, which is NM's own default
made explicit), and WiFi carries everything when it is not. WiFi is enough for streaming;
ethernet is for the occasional bulk transfer. `install.sh` sets the metrics (`sudo nmcli`: over
ssh polkit refuses a plain one, and NetworkManager writes the change back into Pi OS's netplan
yaml itself). The new metric is live from the link's next connect.

**Deliberately not a bond.** A wireless interface in an active-backup bond is fragile on a Pi
regardless of model — the fragility is in wifi-in-a-bond, not the hardware, so the Pi 5 does not
improve it. Route-metric preference gets the real goal (stable to reach, wired-preferred for
data) without it.

**The stable address is a router job, not the Pi's.** Reserve a fixed IP for the **wlan0 MAC**
on the router (DHCP reservation) so the wall's address never drifts. `install.sh` prints the MAC.
A static IP is deliberately never baked into the script — it would misfire on any other network.
`shelf.local` is the stable name regardless, via avahi.

**Settings → Network** (the wall's fold and the phone's Network tab) joins Wi-Fi, forgets saved
networks, switches Wi-Fi, and turns Tailscale on, off, signs it in and out — no SSH. The
`shelf-network` container does it, as `shelf-bluetooth` does Bluetooth: root only to make its
socket, then uid 1000, over the host's system D-Bus to NetworkManager and tailscaled's socket.
`install.sh` (step 7b) grants that user what it needs and installs the cable hold:

- a polkit rule, `/etc/polkit-1/rules.d/50-shelf-network.rules` (from
  `scripts/shelf-network.polkit.rules`), for NetworkManager's Wi-Fi, scan and connection actions;
- `sudo tailscale set --operator=<user>`, so that user may run up, down, login and logout;
- `/var/lib/shelf-network`, owned by the user, where the helper keeps "Turn Wi-Fi off while the
  cable is connected" (one word, `on`/`off`; absent is on);
- the dispatcher `/etc/NetworkManager/dispatcher.d/90-shelf-wifi-follow-cable`, which reads that
  file and turns the radio off while a cable is connected and on when it is not. It is on the host
  so a cable pulled with the containers down still brings Wi-Fi back. Its log lines are
  `journalctl -t shelf-network`.

Turning Wi-Fi off, or forgetting the network in use, is refused while no cable is connected:
that would cut the Pi off. A Wi-Fi password from the phone crosses the LAN in plain HTTP with the
pairing token — acceptable on the home LAN, and a known limit.

**Power note:** on the Pi 5 this is clean because ethernet is *not* the power source — it runs
on its own USB-C PSU (a Pi 5 + HiFiBerry cannot also take a PoE HAT; they share the GPIO
header). So ethernet genuinely comes and goes. The shelf test box is PoE-powered, which is
scaffolding — there, the ethernet cable is also the power, so it is not removable.

## 7c. The rest of the host side

`install.sh` also puts these on the host. (Its step numbers run one behind this document's: its
step 1 is §2 here.)

- **Power-off and restart buttons** (its step 8). The server can't halt its host, so Settings'
  Power off and Restart drop a file in `/run/shelf`. `shelf-poweroff.path` and `shelf-reboot.path`
  watch for it and act.
- **Logs kept for 10 days** (8b): see "Logs are kept for 10 days, across reboots" above.
- **The wall** (8c): `cage` and the `shelf-wall-rs` unit. The wall's binary arrives with
  `shelf update`, so on a new Pi run `shelf update` and then `install.sh` again to put it on the
  screen. A Chromium kiosk unit from before 2026-10-25 is removed.
- **The wall watchdog** (8d): `shelf-wall-watchdog.timer` restarts a wall that stops answering
  (a crash restarts by itself). `journalctl -t shelf-watchdog`.
- **A quiet start** (8e, since 2026-10-27/28):
  - `scripts/shelf-quiet-boot` takes the console and its text off the screen, and removes the
    rainbow square and the logos, in `cmdline.txt` and `config.txt`. The originals are kept as
    `*.shelf-bak`. The lines still reach the journal.
  - The Shelf logo (Plymouth theme `scripts/plymouth-shelf`) shows at start-up until the wall
    draws, and at power-off and restart with no text before it.
  - There's no login prompt on the wall's screen (`getty@tty1` off). Use ssh, or Ctrl+Alt+F2.
- **The Update button** (9): `shelf-update.path` runs `shelf update-from-wall` for Settings →
  Updates → Update now. `shelf-autoupdate.timer` is installed too, but does nothing until
  "Update automatically" is turned on.

The mount helper runs on the host's network (since 2026-10-28), so it can let every share go at a
power-off while the network is still up. Before that, a power-off waited 90 s for the NAS.

## 8. Things that are deliberately not automated

- **Putting a speaker in pairing mode**, or a disc in a drive. Physical acts.
- **The NAS account.** Make it **read-only on the NAS**. That, not our encryption, is what makes
  a leaked password harmless — encryption at rest guards a copied database, not root on the Pi.
- **The NVMe.** Fit it, then follow §5.

---

## Known hardware gotchas

- **A bus-powered USB CD drive browns out on spin-up.** It enumerates, then drops with
  `error -71` / `unable to enumerate`. The Pi is not throttling — the drive simply wants more
  than the port gives. Use the official 27W PSU, a powered hub, or a self-powered drive.
- **`rfkill` is in `/usr/sbin`**, so it is "command not found" without `sudo`.
- **mDNS may resolve to IPv6.** Use `ssh -4` if it hangs.
