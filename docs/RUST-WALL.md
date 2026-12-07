# The native wall (wall-rs)

The wall, written in Rust (`packages/wall-rs`), on the panel. Since 2026-10-25 it is the only wall:
the Chromium kiosk and its web app (`packages/web`) were retired, and the phone remote has its own
package (`packages/remote`, served by the companion). Design:
`docs/superpowers/specs/2026-10-16-rust-wall-design.md`. Stage 1 draws the whole shelf: every
shelf kind and the swipe between them, the switcher and the A–Z rail, boards and bookends, titles
with star, badge, playing state and marquee, the now-playing mark and glow, the chrome, the splash,
the welcome and empty shelf, the art pill and the reconnecting banner. Stage 2 opens things: the
jewel case's turn and close, the album, playlist, station, show, Play Queue, Top 20 and Starred
views, the Add sheet and the undo toast. Stage 3 plays: the player bar (its handle and tuck,
transport, the scrub, volume and mute, Live and errors), the destination picker on the bar and the
welcome, and lyrics. "This screen" on the native wall is the Pi's own output: the HiFiBerry when it
is fitted, else the headphone jack, with the volume set in software. Stage 4 searches: the wall
keyboard and the chrome's search box, the shelves filtered in place (classic) or grouped results
(rich, the `rich_search` setting), opening an album or a song (marked) from them, the artist view
(every album, from `GET /api/artist`), and the Add sheet's New playlist. A real keyboard types into
the focused field too. Stage 5 adds the chrome's panels: ♫ Playlists (the list, one playlist with
Rename, Delete and its items' ✕), 📻 Radio (search the directory, Keep, the kept stations with ▶
and −, which asks first) and 🎙️ Podcasts (search, a pasted feed, the shows with −, results by
genre, the Top 10 charts with their jumps). Stage 6 rests: after the Settings > Rest screen rest time with
no touch (only full screen, as the kiosk runs), the clock with its weather, or, while music plays,
the album with the track's words and a VU or spectrum meter fed by the server; at night or after
the screen-off time (counted from the last touch or the music stopping, whichever is later,
since 2026-11-17), a black screen or the display powered off (`screen_off_method`), back on at
the first touch, which wakes the wall and does nothing else. Stage 7 is Settings (⚙, and the
welcome's Connect music): every fold but Wall graphics, in the web's five groups — Appearance's
cards, the spine width slider and their pickers; Where the music lives (sources, Reconnect, a
share added, its second address), the Compact disc, Cover artwork with Still to find, albums in
pieces, changed or missing, and removed; Paired devices with the pairing QR (also full screen from
the chrome's 📱 and the welcome's Pair a phone) and Bluetooth speakers with their codecs; How the
wall is doing (the charts, 1h to 7d, a finger across one reading it off), Recent errors, Missing
albums and Updates; Dev's rest-mode rows; Restart and Power off in the corner, each asking first.
The remote is a later stage.

**Opens that rest on their cover** (2026-10-27): with Settings → Appearance → *Show contents when
opened* set to Cover only, anything opened -- an album, a playlist, a station, a show, Top 20,
Starred, the Play Queue -- turns open to its cover alone, the spines a spine's width
from it; ▶/⏸ at the cover's bottom right plays, pauses and resumes it (a show plays its episode to
play next: one part-played, else the one after the newest finished, else the most recent) (a long push, held 600 ms,
queues it last on ▶, or stops it and closes on ⏸), and ☰ at its top right slides today's buttons
and tracks in -- and, in either mode, folds them back to the cover. ✕ closes the album, as always,
and so does touching the rest of the cover.

## On the Pi

```bash
shelf wall           # how the wall is: enabled, running
```

The watchdog restarts the wall if its heartbeat stops (`journalctl -t shelf-watchdog`); a wall that
crashes is started again 3 s later, however often. Going back to an older wall is `shelf update
<older build>`.

**One heartbeat at a time.** The server keeps only the latest heartbeat. A native wall run from the
Mac against shelf (below) beats too, so while it runs the watchdog cannot see a frozen wall on
shelf. Don't leave one running for long.

## Installing and updating

- `scripts/install.sh` installs `cage` and the unit (`/etc/systemd/system/shelf-wall-rs.service`), and
  once `shelf update` has brought the binary, retires a Chromium kiosk unit left from before and
  enables the wall.
- `shelf update [tag]` copies the binary for that build out of the `shelf-wall` image into
  `~/.shelf/bin/wall-rs` and restarts the wall when the binary changed. A build from before
  the native wall has no `shelf-wall` image; the update says so and goes ahead without it.
- CI builds the image with the others (`scripts/publish.sh`, labelled `main` / `sha-…` / `vX.Y.Z`).
  The Rust build image is pinned in `docker/images.lock.env` (`RUST_IMAGE`, from `rust:1.99-bookworm`).
- **Release gate:** `scripts/e2e-wall.sh` runs the `e2e/wall-rs*.spec.ts` specs on the Pi's own wall
  through its test port; `scripts/release.sh` will not tag images that run has not passed on
  (`scripts/image-commit.sh`). Run the bench too before a release that changes the wall.

## Logs

```bash
journalctl -t shelf-wall-rs -f        # the wall: start, GPU, albums, socket, every 15 min its memory
curl -s localhost:8080/api/system/kiosk   # the last heartbeat: "wall":"native" when it is this one
```

## Developing

```bash
cd packages/wall-rs
cargo test                                         # the logic (cargo test -- --ignored for the GPU tests)
ssh -N -L 18080:127.0.0.1:8080 -o HostKeyAlias=shelf.local pi@192.168.1.217 &
cargo run --release -- --server http://127.0.0.1:18080           # windowed on the Mac, shelf's data
cargo run --release -- --server http://127.0.0.1:18080 --bench   # the scripted scroll run
cargo run --release -- --server http://127.0.0.1:18080 --automation-port 9224 --window 1600x720  # a panel-height test window
```

The Mac window opens at 1600 × 450 unless `--window WxH` says otherwise; the e2e specs expect the
panel's 720 px height. The window sits on the owner's screen and he may use it: close it after a check.

On the owner's Mac cargo needs `CARGO_HTTP_MULTIPLEXING=false` (NordVPN stalls its downloads), and
rustup comes from Homebrew (`/opt/homebrew/opt/rustup/bin`).

## The test port (dev only)

`--automation-port N` opens a test port on 127.0.0.1: newline-delimited JSON, one reply per
request. The e2e suite drives it with `e2e/wallRs.ts`:

```bash
cd e2e
SHELF_WALL_RS_PORT=9223 ../../node_modules/.bin/playwright test -c playwright.wall-rs.config.ts
```

| Request | Reply |
|---|---|
| `{"id":1,"cmd":"tree"}` | `{"id":1,"elements":[{"testid","key","rect":[x,y,w,h],"text","state"}]}` (the last presented frame) |
| `{"cmd":"tap","x","y"}` | `{"ok":true}` once the frame it caused is presented |
| `{"cmd":"touch","phase":"down|move|up","x","y","finger"}` | `{"ok":true}` |
| `{"cmd":"wheel","dx","dy"}` | `{"ok":true}` |
| `{"cmd":"stats"}` | `{"frames","p90","over25","rssMB","inFlight","queued","animating","wakeInMs"}` (`animating`: why the last frame asked for another — `Marquee`, `Eq`, `Shimmer`, `Pulse` at ≤ 30 fps; `ChromeSlide`, `RailSwell`, `Ambient` at once; `Moving` (a drag, coast or shelf ease), `Uploads` (pictures still waiting), `Bench`; empty when still. `wakeInMs`: when the next timed wake is due (the chrome hiding, a retry), null when none. `p90`/`over25` count only frames wanted at once) |
| `{"cmd":"refresh"}` | `{"ok":true}` once every shelf has been fetched again and drawn |
| `{"cmd":"scrub","ys":[y…]}` | `{"ok":true}`: a finger down the A–Z rail through those heights, then lifted |
| `{"cmd":"shot","path"}` | `{"ok":true,"path"}` — the PNG is written on the wall's own machine |
| `{"cmd":"key","key"}` | `{"ok":true}`: `Escape` anywhere; an arrow, `Home` or `End` as the keyboard's (Settings' slider, else ↑/↓ one shelf); `Backspace` and `Enter` in the focused field. On a resting or dark wall any key only wakes it |
| `{"cmd":"type","text"}` | `{"ok":true}`: the text typed into the focused field, as a real keyboard types it (on a resting wall it only wakes it) |
| `{"cmd":"rest-now","playing"}` | `{"ok":true}`: rest until the next touch, windowed or not (Settings > Rest screen's "Show it now"); `"playing":true` rests as if the paused track were playing, for the meters without sound |
| `{"cmd":"meter","left","right","bands":[…]}` | `{"ok":true}`: one meter frame, as the server's feed sends it; only while a meter shows (`rest-now` with `"playing":true`, or real playback), dropped otherwise |

On shelf the port is a **dev exception**:
`~/.shelf/wall-rs.env` holds `SHELF_WALL_ARGS=--automation-port 9223`, and the Mac reaches it with
`ssh -L 9223:127.0.0.1:9223`. Remove that file before the project closes; never set it on a wall
that is not a test box.

Elements carry the Chromium wall's test ids where it has one (`shelf-tab-<kind>`, `spine`, `bookend`,
`az-rail`, `az-bubble`, `shelf-empty`, `welcome`, `welcome-radio`, `chrome`, `chrome-handle`,
`surprise`, `rescanning`, `art-coming`, `now-eq`, `ambient`, `loading`, `offline-banner`), plus
`shelves` (`state.shelf` = the shelf in view) and `az-letter` (`state.letter`, `state.empty`).
`e2e/wall-rs-shelves.spec.ts` changes `bookend_style` and `album_sort` through the server and puts
them back; it reaches the server at `SHELF_SERVER` (default `http://127.0.0.1:18080`).
`e2e/wall-rs-open.spec.ts` opens every kind of view and drives the album's buttons, the Add sheet and
Undo. It stars, queues, hides an album and makes a temporary playlist (`e2e-wall-rs-…`, and one an
interrupted run left goes at the start), and puts each back; nothing in it plays unless
`SHELF_AUDIBLE=1` (the announced audible run: Play all reaches the player, which is put back after).
The open views carry the Chromium wall's ids too (`gl-open`, `album-view` with
`state.workId`, `album-title`, `track-row`, `track-star`, `album-close`, `add-sheet`, `playlist-row`,
`undo-toast`, `undo-hide`, `station-view`, `show-view`, `queue-view`, `top-played-view`,
`favourites-view`, …), plus `cover-badge` (the queue's "N queued").
`e2e/wall-rs-player.spec.ts` drives the bar: `bar-handle`, `now-playing` (`state.status`),
`scrub` (`state.valueNow`, `valueMax`), `transport-pause|next|previous`, `np-volume-bar`
(`state.value`), `np-mute`, `np-destination-button`, `np-destination-menu`, `np-destination-row`
(key = the destination's id, `state.selected`, `disabled`), `np-lyrics`, `lyrics-panel`,
`lyrics-now`, `np-live`, `np-time`. **It makes sound**: it plays a track, a station and (when one is
available) Sonos, pausing at once after each check, and puts back the destination, the volume and
the track. Every case plays, so the whole spec is skipped unless `SHELF_AUDIBLE=1`; announce the
run before setting it on shelf.
`e2e/wall-rs-search.spec.ts` drives the search: `search` (`state.focused`, `state.value`),
`search-clear`, `wall-keyboard`, `kb-<char>`, `kb-space`, `kb-shift` (`state.on`), `kb-backspace`,
`kb-layer`, `kb-clear`, `kb-enter`, `kb-hide`, `search-results`, `search-empty`,
`search-artists|albums|songs`, `search-artist|album|song` (key = the name or work id),
`artist-view`, `artist-close`, `artist-album`, `artist-message`, `artist-retry`, `new-playlist`,
`new-playlist-name`, `new-playlist-save`, `add-sheet-error`. Silent: it switches `rich_search` both
ways and puts it back, deletes the playlist it makes, and never taps where a row could play.
`e2e/wall-rs-panels.spec.ts` drives the panels with the web's ids: `playlists`, `playlists-close`,
`playlists-empty`, `playlist-entry` (key = id), `playlist-back`, `playlist-name`, `playlist-rename`,
`playlist-rename-name`, `playlist-rename-save`, `playlist-delete`, `playlist-delete-confirm`,
`playlist-delete-cancel`, `playlist-empty`, `playlist-item` (key = position), `playlist-item-remove`,
`radio-panel`, `radio-close`, `radio-search-input`, `radio-search-go`, `radio-error`, `radio-results`,
`radio-no-results`, `radio-keep` (key = ref, `state.disabled`), `radio-kept`, `radio-empty`,
`radio-play`, `radio-forget`, `podcasts-panel`, `podcasts-close`, `podcast-search-input`,
`podcast-search-go`, `podcast-feed-input`, `podcast-feed-add`, `podcast-error`, `podcast-shows`,
`podcast-unsubscribe`, `podcast-unsubscribe-confirm`, `podcast-unsubscribe-cancel`,
`podcast-show-charts`, `podcast-results`, `podcast-group` (key = genre), `podcast-result`,
`podcast-subscribe`, `podcast-categories`, `podcast-category`, `podcast-chart` (key = id,
`state.category`); plus `radio-forget-confirm`, `radio-forget-cancel` (Radio's − asks first) and
`playlist-error`. The panel's own element carries `state.scroll` and `state.height`. Silent: it never
taps ▶, compares the whole player after each case, and undoes only what it made (a playlist named
`e2e-panel-…` an interrupted run left is deleted at the start; the test podcast feed already
subscribed fails the case rather than be removed).
`e2e/wall-rs-rest.spec.ts` drives the rest view: `rest-view` (`state.rest` = `rest` or `off`),
`rest-time`, `rest-date`, `rest-weather`, `rest-cover`, `rest-title`, `rest-artist`, `rest-album`,
`rest-where`, `rest-meter` (`state.kind` = `vu` or `spectrum`, `state.source` = `server` or `still`
on a Sonos, `state.level` = how high it reads). Silent: it reads the rest settings first, keeps
them in `$TMPDIR/shelf-wall-rs-rest-saved.json` until they are back (a run that finds the file
puts those back first), and wakes the wall before it ends. Resting from idle, the night's screen off and an open album holding the wall awake need the
kiosk (the wall rests only full screen): they run only with `SHELF_WALL_RS_KIOSK=1`, on shelf,
and take about three minutes.

Stage 8 ported the web wall's remaining cases, under the web's titles, with the hooks they read:
`loading-spine` (a placeholder on the start-up splash), `welcome-step` (key = `1`–`3`), a spine's
`state.look` (`texture`, `mosaic`, `logo`, `drawn` or `bookend`) and `state.ink` (its lettering's
`[r,g,b]`), `album-cover`'s `state.tiles` (the pictures in its mosaic), `track-row`'s `state.alpha`
(how strongly the row is drawn: 1, a missing one less), and the Library check in Settings:
`library-check-toggle`, `library-check`, `lc-row` (key = the finding's id, `state.ticked`,
`state.fixing`), `lc-tick` (`state.checked`), `lc-fix` (key = the id), `lc-fix-all`, `lc-fix-ticked`,
`lc-tick-all`, `lc-tick-none`, `lc-nothing`, `lc-error`, `lc-hide-fixed`, `lc-fixed`. Added since:
`lc-intro`, `lc-summary` and `lc-summary-seen` (a new library's summary), `lc-section` (key = the
kind, `unsure`, `corrections` or `left`), `lc-add-all` (playlist files), `lc-correction` and
`lc-undo` (Shelf's own corrections), and from 2026-11-27 `lc-unsure-note`, `lc-show-unsure`,
`lc-leave`, `lc-left`, `lc-show-left` and `lc-list-again` (Couldn't be sure, Leave it, Left as
they are). No spec presses a fix, Add, Leave it or List again. What a run needs, and what it touches:

- `SHELF_AUDIBLE=1` runs the cases that play: the player spec, Play all and a playlist's rows in the
  open and shelves specs, the Pi's audio-out case, the drill's ▶. Only in a run announced to the owner.
  Each holds the player (`holdPlayer`, `wallRs.ts`) and puts back what was on it (a track, a station
  or an episode at its place, or nothing), the volume and the destination; a put-back that fails
  fails the run.
- `SHELF_WALL_RS_BIN` (with `SHELF_WALL_RS_SPARE_PORT`, default 9225) lets a case start a fresh wall
  of its own (`launchWallRs`): the splash, where a wall starts, the chrome at first load, a setting
  after a restart, a wall that never connected (reached through a door that passes the server's
  reads and refuses its socket). It will not start one on a port something already answers on, and
  its walls go with the run's worker. Without it those cases (or those halves of them) skip.
- `SHELF_EMPTY_SERVER` (a scratch server with no music) is the welcome spec's brand-new wall;
  `SHELF_DEGRADED=1` is set only by `scripts/degraded-drill.sh`, by hand.
- The shelves and open specs name what they make `e2e-wall-rs-…` (stations `e2e-wall-rs …`) and
  delete it after, or at the next run's start when a run was killed; the stars the favourites cases
  make are kept in `$TMPDIR/shelf-wall-rs-stars-made.json`, under the `SHELF_SERVER` they were made
  on, until they are undone. A killed run's are undone only by a run against that same server (an
  h1 id is the same on every server over the same library, so elsewhere the album may be one the owner
  starred); a run against another leaves them and says so.
- `e2e/wall-rs-harness.spec.ts` checks the harness itself against a fake wall and a fake server
  (no wall needed; only under `playwright.wall-rs.config.ts`): the player spec plays nothing without
  `SHELF_AUDIBLE`, `holdPlayer`'s put-backs, `launchWallRs`, the bookends case leaving the owner's stars
  alone, and the sweeps.

## The bench

`--bench` runs a script and prints, per phase, the share of frames over 25 ms (the gate is ≤ 2 %),
then the time the frame's work took in its parts and every slow frame with what it did:
load · scroll into new art · scroll back and forth · swipe between shelves · jump with the rail ·
idle where it stopped · idle with a marquee in view · open and close · switch while open · slide
an open album · a panel (♫ opened, its list flicked down and up, closed; 📻 opened) · idle with a
panel open (frames drawn: none) · type a search (the box focused, "the" on the wall keyboard a key at a time, then
✕; it says which search mode ran) · show the bar and scrub (with a track on the player; two drags along the scrub ended
by a cancel, so nothing seeks; skipped when nothing is playing or paused) · rest with the clock (in,
held, woken) · rest with a meter (the album view as if playing, fed frames through the test port's
path; with a track on the player, else it shows the clock) · settings (⚙ opened, Shelf board,
Albums and Spine style open, the page flicked, then Cover artwork and its Still to find of hundreds
of rows flicked while the art status polls, closed) · health charts (How the wall is doing
opened, the CPU chart scrubbed twice, the page flicked over the charts). `SHELF_BENCH=settings`
runs only the load and those two phases, three times. `SHELF_BENCH=rest` runs only the load
and the two rest phases, three times. `SHELF_BENCH=rail` runs only
the load and ten rail sweeps to different places (about 40 s), for working on the rail. Each slow
frame's line splits the shelf's part of the scene (spines, baked titles, plain letters, and how
many titles were plain), and the summary counts the pictures and titles made, and how many of
them had been made before (the idle phases report frames a second: none
when still, ≤ 30 with a marquee or the EQ bars on screen). The splash's 4.5 s minimum is skipped.
