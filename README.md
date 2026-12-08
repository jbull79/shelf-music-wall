# Shelf

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/joewbull)

A music wall for the home. Shelf is a Raspberry Pi behind a long touch panel. It shows your albums
as spines on a shelf, plays them to the Pi's own speakers, a Sonos or a Bluetooth speaker, and can be
driven from a phone. The music comes from your own library: a NAS share or a local disk. Shelf also
has radio stations, podcasts, playlists (its own, mood playlists it fills itself, and playlist files
found on the share), Starred and a Top 20. A Library check finds problems in the library and, when
asked, fixes the ones it is sure of on Shelf's side, never in your files ([docs/library-problems.md](docs/library-problems.md)).

![The wall: albums as spines along a shelf](docs/media/1-wall.jpg)

| Scrolling the shelf | Moving between shelves |
|---|---|
| ![A finger pushes and flings the albums along the shelf](docs/media/scroll.gif) | ![A swipe up moves from Albums to Recent, Playlists and Radio, and back](docs/media/shelves.gif) |

| An album open to its cover | ☰ brings out its tracks |
|---|---|
| ![The Dark Side of the Moon opened to its cover among the spines](docs/media/2-album.jpg) | ![Wish You Were Here open, with its buttons and track list](docs/media/2-tracks.jpg) |

| Lyrics, in time with the song (blurred here) | The rest screen while music plays |
|---|---|
| ![The lyrics panel over the shelf, its lines blurred for this picture](docs/media/5-lyrics.jpg) | ![Now playing with the cover, the song and a level meter](docs/media/4-rest.jpg) |

| The Radio shelf | The Podcasts shelf |
|---|---|
| ![Radio stations as spines with their logos](docs/media/7-radio.jpg) | ![Podcasts as spines, grouped by category, with new-episode counts](docs/media/6-podcasts.jpg) |

The clips above are cut down; [the full video](docs/media/scroll.mp4) is 29 seconds. All taken from
the wall itself, on a real library.

It is built to be an appliance:
- It updates itself from the wall.
- It holds a song when the NAS stops answering, rather than skipping through the album.
- It restarts its own screen if it ever locks up.
- It needs no keyboard after setup.

**Status:** in development. One test Pi 4 runs it daily on a Corsair Xeneon Edge (2560×720). The
target hardware is a Pi 5 with a HiFiBerry amp; see [docs/PANEL-OPTIONS.md](docs/PANEL-OPTIONS.md)
for the panel search.

## Hardware

What runs Shelf today, and what it is being built for. Only the Pi, a screen and somewhere for the
music to live are needed; everything else is optional.

**Needed**

| Part | Tested on | Notes |
|---|---|---|
| Raspberry Pi | **Pi 4** (the daily test box) | The target is a **Pi 5, 4 GB**. Raspberry Pi OS Lite, 64-bit. |
| Power | PoE+ HAT on the Pi 4 | On a Pi 5, the official **27 W USB-C** supply (the screen draws from the Pi's USB). |
| Storage for the system | microSD card | An NVMe drive (Pi 5 M.2 HAT) is planned for a local library. |
| Touch screen | **Corsair Xeneon Edge**, 14.5", 2560×720, 5-point touch | Picture over HDMI, touch and power over USB-C; see [docs/XENEON-EDGE.md](docs/XENEON-EDGE.md). Any wide touch panel Linux sees as a plain display should work; [docs/PANEL-OPTIONS.md](docs/PANEL-OPTIONS.md) has the search for a bigger one. |
| Music | A NAS share (SMB/CIFS) or a USB disk | Shelf only reads it. Tested with a Synology NAS over the home network and Tailscale. |
| Network | Ethernet, or the Pi's Wi-Fi | Wi-Fi can be set from the wall. |

**Optional**

| Part | Used for |
|---|---|
| **Sonos** speakers | Playing to a room over the network (tested with linked pairs). |
| A Bluetooth speaker or headphones | Playing from the wall. A USB Bluetooth dongle (ASUS USB-BT500) gives better range than the Pi's own. |
| **HiFiBerry** amp board | Driving passive speakers straight from the Pi 5 (Amp100 or Amp4 Pro; not chosen yet). |
| USB Wi-Fi adapter (ALFA AXM) | Better Wi-Fi than the Pi's own; Shelf turns Wi-Fi off while a cable is plugged in. |
| A phone | The remote: pair it from the wall with a QR code. |
| 3D-printed mount | A frame that holds the Xeneon Edge with the Pi behind it, on a wall or a shelf; see [hardware/edge-mount](hardware/edge-mount). |
## What's in the box

| Part | Where | What it does |
|---|---|---|
| **Server** | [`packages/server`](packages/server) | Node 24 + TypeScript + SQLite. The library catalogue (via Navidrome), the player, destinations (Pi output, Sonos, Bluetooth), radio, podcasts, artwork, lyrics and settings. Serves the wall's API on loopback and the phone's on the LAN. |
| **Wall** | [`packages/wall-rs`](packages/wall-rs) | The screen: a native Rust app (wgpu) full-screen in `cage` on the Pi. See [docs/RUST-WALL.md](docs/RUST-WALL.md). |
| **Phone remote** | [`packages/remote`](packages/remote) | A paired web app (React) for now playing, browsing, the queue, output and network. |
| **Mount helper** | [`packages/mount`](packages/mount) | A sidecar that mounts and remounts NAS shares (CIFS) for the server. |
| **Bluetooth helper** | [`packages/bluetooth`](packages/bluetooth) | A sidecar between BlueZ (D-Bus) and the server: scan, pair, connect. |
| **Network helper** | [`packages/network`](packages/network) | A sidecar between NetworkManager and Tailscale and the server: Wi-Fi and Tailscale from Settings. |
| **End-to-end tests** | [`e2e`](e2e) | Playwright suites for the phone and for the real wall (driven over its dev-only test port). |
| **Scripts** | [`scripts`](scripts) | `install.sh` (sets up a Pi), `shelf.sh` (the `shelf` command on the Pi), publishing, the watchdog and host units. |

Navidrome indexes the music; Shelf talks to it over the Subsonic API and never writes to your files.

## How a change reaches the wall

```
Mac:     edit → git push main
GitHub:  CI tests, then builds arm64 images on GitHub's Arm runners and pushes them,
         public, to ghcr.io/jbull79/shelf-music-wall-*
Pi:      shelf update main   (or Settings → Maintenance → Update now)
```

The Pi never compiles. The details are in [BUILD.md](BUILD.md), and releases in [docs/RELEASE.md](docs/RELEASE.md).

## Setting up a Pi

From a blank card, follow [docs/PI-SETUP.md](docs/PI-SETUP.md). In short, flash Raspberry Pi OS Lite
(64-bit), clone this repo, then:

```bash
./scripts/install.sh --check   # what it would do
./scripts/install.sh           # do it (idempotent; safe to re-run)
shelf update main              # take the latest build (public images: no login needed)
```

The screen itself is covered in [docs/XENEON-EDGE.md](docs/XENEON-EDGE.md).

## Working on it

You need Node 24 and npm, a Rust stable toolchain for the wall, and Docker (colima on the Mac) for
the images.

```bash
npm ci
npm run typecheck
npm test                                  # every workspace
(cd packages/wall-rs && cargo test --locked)
for t in scripts/*.test.sh; do bash "$t"; done
```

To run the wall windowed on a Mac against a Pi's server, through an SSH tunnel:

```bash
ssh -N -L 18080:127.0.0.1:8080 pi@shelf.local &
(cd packages/wall-rs && cargo run --release -- --server http://127.0.0.1:18080)
```

`docker/compose.yml` with `compose.dev.yml` runs the stack on the Mac. With no `SHELF_MUSIC_DIR` it
uses the fake library in `fixtures/library`, which `tools/make-fake-library.ts` makes.

## Documents

- [BUILD.md](BUILD.md): building, deploying and the CI runner.
- [docs/PI-SETUP.md](docs/PI-SETUP.md): a Pi from scratch.
- [docs/RELEASE.md](docs/RELEASE.md): cutting a release.
- [docs/RUST-WALL.md](docs/RUST-WALL.md): the wall, its test port and its bench.
- [docs/XENEON-EDGE.md](docs/XENEON-EDGE.md): the test screen.
- [docs/DEV-VNC.md](docs/DEV-VNC.md): seeing the wall from the Mac (dev only).
- [docs/library-problems.md](docs/library-problems.md): what the library check finds and fixes.
- [docs/lyrics.md](docs/lyrics.md): lyrics sources.

## Licence

Shelf's own code is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). You may use it, change it and share it for any noncommercial purpose: at home, for study, or in a charity, school or public body. Selling it, or using it in a business, needs the owner's permission. Anyone who passes it on must pass on the licence and its `Required Notice` line with it.

### Third-party licences

Shelf is built on other people's software, data and services. Below is what each one allows, in
three groups:

1. free to use, including in something sold;
2. allowed if sold, but with duties that must be met and called out;
3. needs permission or a paid licence before Shelf could be sold.

Checked against the code on 2026-10-27, from the lock files, the Dockerfiles, `install.sh` and every
outside address the server calls. Re-checked on 2026-12-07: no package, crate or outside service
has been added since. **This is an engineer's inventory, not legal advice.** Have a
lawyer check it before anything is sold.

#### 1. Free to use, and to sell with

Keep the copyright and licence notices; nothing else is asked.

- **npm packages that ship:** about 130 packages for the server, the remote and the helpers (React,
  Fastify, better-sqlite3, dbus-next and their dependencies).
  - Licences: MIT, ISC, BSD-2/3-Clause, Apache-2.0, BlueOak-1.0.0 and 0BSD.
  - Three state no licence in `package.json`, but their own licence files say Apache-2.0 (`jsbi`),
    MIT (`map-stream`) and MIT/Apache-2.0 (`pause-stream`).
  - The exception is sharp's libvips: see group 2.
- **Rust crates in the wall:** 345 crates (wgpu, winit and their dependencies).
  - Licences: MIT, Apache-2.0, Zlib, BSD, ISC, Unlicense and CC0.
  - Two offer a choice: `self_cell` (Apache-2.0 or GPL-2.0) and `r-efi` (MIT, Apache-2.0 or
    LGPL-2.1). Take Apache-2.0 for `self_cell` and MIT for `r-efi`.
- **Runtime pieces on the Pi:**
  - Node.js (MIT);
  - cage (MIT), PipeWire (MIT) and Docker Engine (Apache-2.0);
  - the Tailscale client (BSD-3-Clause).
- **The wood photos for the shelf boards** (`packages/wall-rs/assets/boards`): CC0 plank photos
  from ambientCG (WoodFloor046, 040 and 043). Credit is optional.
- **MusicBrainz's core data** (artists, releases, IDs): CC0. The *service* that serves it is in
  group 3.

#### 2. Allowed if sold, but the duties must be met and called out

These are copyleft or attribution licences. Selling is allowed. Shipping them means including their
licence texts, an "open-source notices" page or file, and the source code of these parts (or a
written offer of it). None of them makes Shelf's own code open source, because each is a separate
program or a dynamically linked library.

| Component | Licence | Where it is | What a sale must do |
|---|---|---|---|
| Navidrome | GPL-3.0 | Its own container, unmodified | Licence text plus Navidrome's source, or an offer of it. |
| mpv, and the FFmpeg libraries it uses (Debian's build) | GPL-2.0-or-later | The server image, run as a separate process | Licence texts plus the Debian source packages, or an offer of them. Keep it a separate process: linking it into Shelf would make Shelf GPL. |
| pulseaudio-utils (`pactl`) | LGPL-2.1 / GPL | The server image | As above. |
| cifs-utils | GPL-3.0 | The mount helper image | As above. |
| libvips, inside sharp | LGPL-3.0-or-later | The server image, dynamically linked | Licence text, the library's source, and the user's right to swap in their own build. Only `sharp-libvips-linux-arm64` actually ships. |
| BlueZ, NetworkManager, the Linux kernel, Raspberry Pi OS | GPL-2.0 and others | The Pi, installed by `install.sh` from the OS | Nothing while each buyer installs them. **Selling a pre-flashed card or a finished box distributes the whole OS image**, which brings GPL source duties for all of it. |
| The Rubik ExtraBold font | SIL OFL-1.1 | Built into the wall binary, with `assets/fonts/OFL.txt` | Ship the OFL text. The font may not be sold on its own. |
| Liberation Sans, Noto Color Emoji, DejaVu | OFL-1.1 (DejaVu: the Bitstream Vera licence) | The Pi, from OS packages | Ship their licence texts if the OS image is shipped. |
| ICU and other Unicode crates | Unicode-3.0 | The wall | Keep the Unicode notice. |
| Apache-2.0 packages (npm and Rust) | Apache-2.0 | Throughout | Keep any `NOTICE` files they carry. |

#### 3. Needs permission or a paid licence before Shelf is sold

These are services, content and patents that Shelf uses today under personal or free terms.
Selling changes that.

| What | Used for | Why it needs permission |
|---|---|---|
| **BBC radio**: the RMS metadata API (`rms.api.bbc.co.uk`), BBC images (`ichef.bbci.co.uk`) and the BBC streams | Now-playing data, logos and playback for BBC stations | These are unofficial, personal-use endpoints. The BBC has limited its streams to authorised players. The only licensed route is Radioplayer's WRAPI, and the 2026 enquiry was a no. **Remove the BBC, or license it, before selling.** |
| **Song lyrics** (LRCLIB) | The lyrics view | LRCLIB is crowd-sourced. The lyrics are owned by music publishers, so showing them in a commercial product needs a lyrics licence (LyricFind or Musixmatch, for example). |
| **Apple**: the iTunes Search API, the top-podcasts RSS and its artwork (`itunes.apple.com`, `mzstatic.com`) | Cover art lookups and the podcast directory | Apple's terms allow these to promote Apple's own content. A commercial product needs to comply with Apple's terms, or get Apple's agreement. |
| **Cover Art Archive** images | Cover art | The images belong to the rights holders. The archive grants no licence to reuse them commercially. |
| **The MusicBrainz web service** (`musicbrainz.org/ws`) | Matching albums and finding art | Commercial users are asked to pay MetaBrainz (a supporter or data-licence agreement) and to keep to the rate limits. |
| **Open-Meteo** (weather) and **ipapi.co** (rough location for the weather) | The weather on the rest screen | Both are free for non-commercial use only; a commercial product needs their paid plans. |
| **Radio Browser** and the radio stations it lists | The station directory and streams | The directory is free to use, but each stream belongs to its broadcaster, so a commercial product should follow the broadcasters' terms. Separately, a buyer playing music in a business needs a public-performance licence (in the UK, TheMusicLicence from PPL PRS). That falls on the buyer, but is worth saying so. |
| **Podcast feeds** | Podcasts | The episodes belong to their publishers. Playing a public feed is normal, but don't re-host it or charge for it. |
| **Sonos** | Playing to Sonos speakers | Shelf uses Sonos's local UPnP control, which has no licence. Selling a product that controls Sonos, or naming Sonos on the box, should go through Sonos's partner programme ("Works with Sonos") and its trademark rules. |
| **Tidal** (connection code present, switched off) | Planned streaming | Tidal's developer terms allow personal or test use. Commercial playback needs a Tidal partnership. |
| **Audio codecs** | Playback | AAC decoding (through mpv and FFmpeg) is patent-licensed (Via LA) for commercial devices. LDAC (Sony) and aptX (Qualcomm) each have their own licensing and trademark programmes for products that advertise them. MP3, FLAC and SBC are free. |
| **Bluetooth** | Speakers and headphones | Any product sold with Bluetooth must be qualified and listed with the Bluetooth SIG, which costs a fee, before it can use the name or logo. |
| **Radio and safety approvals** | The finished box | UKCA, CE and FCC for the whole product. The Pi's own radio module certification helps, but any USB dongles need their own. |
| **Names and logos** | Docs and the UI | Raspberry Pi ("Powered by Raspberry Pi" has its own programme), Sonos, Tailscale, Navidrome, Corsair Xeneon, HiFiBerry, BBC and Apple are trademarks. Describing compatibility is fine; using their logos or implying endorsement needs permission. |

Tailscale itself is free to use on each buyer's own account. Nothing extra is needed unless Shelf
were to run a tailnet for its buyers.
