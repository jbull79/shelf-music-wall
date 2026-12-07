# Testing the wall on a Corsair Xeneon Edge

**Status:** researched 2026-10-03; **run on shelf (Pi 4) 2026-10-06** and corrected from what
happened. The Pi 5 sections are still unverified.

The Xeneon Edge is a 14.5" 2560×720 (32:9) touchscreen with 5-point capacitive touch. It has two
inputs: HDMI 2.0, and USB-C with DisplayPort Alt Mode.

## What it needs from the Pi, and what it doesn't

- **No Corsair software.** iCUE is Windows-only. The "iCUE Widget Runner for Raspberry Pi"
  (github.com/Corsair-Labs/iCUE-widget-runner-RaspberryPi) is an Electron host for Corsair's own
  dashboard widgets, not a driver, and the wall does not need it. Corsair's own page says Linux sees
  the screen as a standard display.
- **Touch is plain USB HID.** Under cage, libinput picks it up with no extra driver. It shows
  up as `wch.cn TouchScreen` (27c0:0859, `hid-multitouch`) behind a small hub inside the screen,
  next to a `Corsair XENEON EDGE` device (1b1c:1d0d) the wall does not use.
- **The touch controller is also a mouse.** Its second HID interface is a plain mouse, so cage
  draws a pointer on a touch-only wall. A udev rule hides that one interface (see Software).
- **Optional:** EdgeLine (github.com/aabdelghani/corsair-xeneon-edge-linux) sets brightness over
  DDC/CI (`ddcutil`). It's only worth a look if the wall should dim at night. Not needed to test.

## Cabling (Pi 4 on PoE: shelf)

shelf is a Pi 4 powered by a PoE+ HAT, which frees its USB-C port (normally power-in). The Edge's
USB-C plugs straight into it: the screen draws its power from the HAT's 5 V rail (up to 4 A, more
headroom than the USB-A ports' 1.2 A shared), and touch works once the port's controller is put in
host mode in `/boot/firmware/config.txt`:

```ini
[pi4]
dtoverlay=dwc2,dr_mode=host
[all]
```

**Only on a Pi that is not powered through that USB-C port.** Picture is HDMI from either port; a
screen plugged in after boot shows a stale 1024x768 mode list until a reboot.

## Cabling (Pi 5)

The Pi 5's USB-C port is power-in only, with no DisplayPort Alt Mode. So the Edge uses **both** cables:

1. **Micro-HDMI → HDMI**, from the Pi's HDMI0 port (the one nearer the USB-C power) to the Edge's
   HDMI. This carries the picture.
2. **USB-C → USB-A**, from the Edge to one of the Pi's **blue USB 3** ports. This carries the touch
   **and powers the screen**. Corsair says a USB-C connection is always required to power it.

**Power is the catch.** The Edge is rated 5 V 2 A and measured up to ~10.5 W at full brightness. A Pi 5
gives at most **1.6 A shared across all four USB-A ports**, and only with the official 27 W (5 A)
supply. With a lesser supply it gives 600 mA.

- Use the official **27 W USB-C PSU** on the Pi.
- If the screen flickers, browns out or resets at full brightness, put a **powered USB hub** (with
  data) between the Pi and the Edge, or turn the brightness down from the screen's buttons.
- Only if the PSU is not the official one but can supply 5 A: add `usb_max_current_enable=1` to
  `/boot/firmware/config.txt`. Do not do this on a weaker supply.

## Software

shelf runs Raspberry Pi OS **Lite**, with no desktop (see PI-SETUP.md). The wall is the native
wall (`packages/wall-rs`) full-screen in **cage**, a single-app Wayland compositor; no browser is
needed. `scripts/install.sh` installs cage and the wall's unit (`scripts/shelf-wall-rs.service`),
and `shelf update` brings the binary (docs/RUST-WALL.md). Alongside it:

```bash
sudo apt update
sudo apt install -y wlr-randr fontconfig fonts-dejavu-core fonts-liberation2 fonts-noto-color-emoji python3-evdev
```

**Fonts are not optional.** The wall draws its words in Liberation Sans and the player's ⏮ ⏸ ⏭
and the 🎙 📻 🔊 🎲 icons in Noto Color Emoji; Pi OS Lite ships no fonts at all. Also check
`/usr/share/fonts` is readable by everyone: fonts copied in by hand as root (shelf's Meslo Nerd
Fonts) had left it `drwx------`, which hides every font from the wall's user. Fix with
`sudo find /usr/share/fonts -type d -exec chmod 755 {} + && sudo find /usr/share/fonts -type f -exec chmod 644 {} + && sudo fc-cache -f`.

**Park the pointer.** A touch-only screen shows an arrow in the middle until a mouse moves, which
on a touch panel never happens. The wall hides its own pointer, and `scripts/shelf-park-cursor`
(a short-lived virtual mouse, needs `python3-evdev`, installed as `/usr/local/bin/shelf-park-cursor`)
moves any arrow left into the bottom-right corner for the wall's first 20 seconds. The unit runs it:

```ini
ExecStartPost=-+/usr/local/bin/shelf-park-cursor --hold 20
```

(`+` runs it as root, for `/dev/uinput`; `-` means a failure here never takes the wall down.)

**Hide the touch controller's mouse interface**, so a touch is only ever a touch --
`/etc/udev/rules.d/90-xeneon-edge-no-pointer.rules`:

```
ACTION=="add|change", KERNEL=="event*", ENV{ID_VENDOR_ID}=="27c0", ENV{ID_MODEL_ID}=="0859", ENV{ID_INPUT_MOUSE}=="1", ENV{ID_INPUT_TOUCHSCREEN}!="1", ENV{LIBINPUT_IGNORE_DEVICE}="1"
```

then `sudo udevadm control --reload && sudo udevadm trigger --action=change`. A real mouse plugged
in still works.

**Watchdog.** `scripts/install.sh` also adds `shelf-wall-watchdog.timer`: the wall sends a
heartbeat every 10 s, and if it goes silent for 90 s (a lock-up, as on 2026-10-11) the wall is
restarted -- the music, played by the server, carries on -- at most once every 10 minutes. Each
restart is in the journal: `journalctl -t shelf-watchdog`.

### Smoothness on a Pi 4

The native wall's scroll on shelf's Pi 4 measures p90 17 ms, 2% of frames over 25 ms
(2026-10-25). To measure, run the wall's `--bench` (docs/RUST-WALL.md, "The bench").

## If something is off

| Symptom | Try |
|---|---|
| No picture, or the wrong resolution | `wlr-randr` (apt `wlr-randr`) inside the session lists the modes. Force the mode with `video=HDMI-A-1:2560x720@60` at the end of the single line in `/boot/firmware/cmdline.txt`, then reboot. |
| Picture upside down, or touch mirrored | Rotate the output with `wlr-randr --output HDMI-A-1 --transform 180`. libinput maps touch to the output, so touch follows. |
| Touch does nothing | `sudo libinput list-devices` should list a Corsair/touch device. If it doesn't, check that the USB-C cable is in a USB port on the Pi and not a charger. |
| Screen resets or flickers | Power: see Cabling above. |
| No sound from "This screen" | "This screen" is the Pi's own output (the HiFiBerry, else the headphone jack). If the picker says "No sound output on this machine", PipeWire lists neither: `pactl list short sinks`. |

## Things to look at on the wall itself

- 720 px tall is shorter than the dev screen. Check the spine pool sizing (memory: spine pool
  size tuning) and that the open album's track list fits. Compact track rows were made for this.
- Bookends, the new sorts and the A–Z rail at 32:9.
- `touch-action` on the panel (memory: CSS renderer retirement).

## Screen off (Settings > Screen off)

cage 0.3 does not offer `wlr-output-power-management`, so `wlopm` cannot switch the Edge off
("Wayland server does not support wlr-output-power-management-v1"). The Edge does answer DDC/CI
(VCP 2.2) with **power mode (D6)** and brightness (10), so `scripts/shelf-display-{on,off}.service`
use `ddcutil --model "XENEON EDGE" setvcp d6 01|04`. Install `ddcutil` and load `i2c-dev` at boot
(`echo i2c-dev | sudo tee /etc/modules-load.d/i2c-dev.conf`). Whether touch still reaches the Pi
while the Edge is in standby is the open question the spike answers.
