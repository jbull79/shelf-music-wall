import { createKioskWatch } from "./system/kioskWatch.js";
import { adoptOldDbName } from "./db/adoptOldName.js";
import { createLyrics } from "./lyrics/service.js";
import { createLrclib } from "./lyrics/lrclib.js";
import { createArtCache } from "./art/cache.js";
import { createProviderChain } from "./artprovider/chain.js";
import { createITunesProvider } from "./artprovider/itunes.js";
import { createMusicBrainzProvider } from "./artprovider/musicbrainz.js";
import { createAlbumMerges } from "./catalog/albumMerges.js";
import { createCorrections } from "./catalog/corrections.js";
import { watchShelves } from "./catalog/shelfSignature.js";
import { memberSet } from "./catalog/albumMembers.js";
import { createLibraryCheck } from "./catalog/libraryCheck.js";
import { trustedAlbums } from "./catalog/trust.js";
import { cutShortFiles, refreshCutShort } from "./library/cutShort.js";
import { createPlaylistWalkGate, findPlaylistFiles, readPlaylistText } from "./library/playlistFiles.js";
import { refreshPlaylistFiles } from "./library/playlistOffer.js";
import { findPlacement, findReleaseTitles } from "./catalog/trackList.js";
import { upgradeArt } from "./artprovider/upgrade.js";
import { createCatalogStore } from "./catalog/store.js";
import { createPlaylists } from "./collection/playlists.js";
import { refreshMoods } from "./collection/moods.js";
import { createRelink } from "./collection/relink.js";
import { createStars } from "./collection/stars.js";
import { rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createWeather } from "./weather/weather.js";
import { loadConfig } from "./config.js";
import { migrate, openDb } from "./db/index.js";
import { adoptOldSnapshots, pruneBackups } from "./db/backups.js";
import { createMusicConnection, sourceForPath } from "./player/musicConnection.js";
import { createSourceProbe } from "./storage/probe.js";
import { readSetting, writeSetting } from "./db/settings.js";
import { registerWs } from "./api/ws.js";
import { createMeterSource } from "./meter/capture.js";
import { createMeterWiring, STATION_STREAM } from "./boot/meterWiring.js";
import { createPositionClock } from "./meter/clock.js";
import { createRadioTaps } from "./meter/liveTimeline.js";
import { createSonosMeter } from "./meter/sonosMeter.js";
import { decodeTimeline } from "./meter/timeline.js";
import { createPlayerService } from "./player/service.js";
import { createNowPlayingPoller } from "./radio/nowPlayingPoll.js";
import { createNoOutputSink } from "./sinks/none.js";
import { buildServer, registerControlRoutes, type ServerDeps } from "./index.js";
import { buildCompanion } from "./companion.js";
import { makeStationStream } from "./api/radio.js";
import { createDeviceStore } from "./auth/deviceStore.js";
import { createPairingStore } from "./auth/pairingStore.js";
import { createReadiness } from "./readiness.js";
import { createNavidromeProvider } from "./library/navidrome.js";
import { createMountClient } from "./storage/client.js";
import { createBluetoothClient } from "./bluetooth/client.js";
import { createNetworkClient } from "./network/client.js";
import { createShareAddresses } from "./storage/addresses.js";
import { createSources } from "./storage/sources.js";
import { createSecretBox, loadOrCreateKey } from "./storage/secretbox.js";
import { createMediaSessions } from "./player/mediaSessions.js";
import { createDriveProbe } from "./rip/drive.js";
import { createMutex } from "./syncCycle.js";
import { createLogBuffer } from "./obs/logbuffer.js";
import { createPodcasts } from "./podcasts/store.js";
import { createPodcastDirectory } from "./podcasts/directory.js";
import { createPodcastRefresher } from "./podcasts/refresher.js";
import { refreshShow } from "./podcasts/subscribe.js";
import { makeEpisodeStream } from "./podcasts/audio.js";
import { createUpdates } from "./system/updates.js";
import { createCatalogCycle } from "./boot/catalogCycle.js";
import { buildDestinations } from "./boot/destinations.js";
import { buildRadio } from "./boot/radio.js";
import { installShutdown } from "./boot/shutdown.js";
import { startSystemHealth } from "./boot/systemHealth.js";
import { reconnectShares, warmup } from "./boot/warmup.js";

// Started first so it catches warnings and errors from the whole of startup. Tees console.warn
// and console.error into a small in-memory ring the Maintenance log view reads (/api/logs).
const logBuffer = createLogBuffer();
logBuffer.capture();

const config = loadConfig();

if (adoptOldDbName(config.dbPath)) console.log(`db: took longbox.db as ${config.dbPath} (the rename to Shelf)`);
// The wall page's heartbeat, for the host's kiosk watchdog (system/kioskWatch.ts).
const kioskWatch = createKioskWatch();
const db = openDb(config.dbPath);
// Every copy of the database -- each migration's and each `shelf update`'s -- lives in one folder,
// pruned to the newest 10 on every start (db/backups.ts).
const backupsDir = join(dirname(config.dbPath), "backups");
const adopted = adoptOldSnapshots(dirname(config.dbPath), backupsDir);
if (adopted.length) console.log(`db: moved ${adopted.length} old pre-migration copies into ${backupsDir}`);
const migration = migrate(db, {
  dir: new URL("./db/migrations", import.meta.url).pathname,
  snapshotDir: backupsDir,
});
console.log(`schema ${migration.from} -> ${migration.to}${migration.snapshot ? ` (snapshot ${migration.snapshot})` : ""}`);
const pruned = pruneBackups(backupsDir);
if (pruned.length) console.log(`db: pruned ${pruned.length} old copies, kept the newest 10`);

const library = createNavidromeProvider({
  baseUrl: config.navidromeUrl,
  user: config.navidromeUser,
  password: config.navidromePassword,
});
const store = createCatalogStore(db);
const artCache = createArtCache({ dir: config.artCachePath, library });
const sources = createSources(db, { nasPath: config.nasPath });
// Whether a source answers, bounded in time: one for the prober and the player alike.
const sourceProbe = createSourceProbe({ musicPath: config.musicPath });

// The startup gate the client's loading screen reads. See readiness.ts and boot/warmup.ts.
const readiness = createReadiness();

const stars = createStars(db);
const playlists = createPlaylists(db);
const relink = createRelink({ db, store });
const merges = createAlbumMerges({ db, store });
// Podcasts (P7 Task 53): off by default; the shelf, 🎙️ and refreshing exist only while on.
const podcasts = createPodcasts(db);
const podcastDirectory = createPodcastDirectory();

// Everything that writes the art cache goes through here. See createMutex for what happens
// when two such jobs overlap.
const artWork = createMutex();

// The sync, the scan trigger and the repair that shares the sync's single flight.
// Assigned once the artwork lookup exists (below); the cycle only reaches it after a sync.
let libraryCheck: ReturnType<typeof createLibraryCheck> | null = null;
const playlistWalkDue = createPlaylistWalkGate();
let playlistWalking = false;
let playlistFilesSeen = new Map<string, { mtimeMs: number; hash: string }>();
const corrections = createCorrections(db);
// A sync that changes the albums tells the walls, which fetch their shelves again: otherwise a wall
// keeps an album's old id and search (which asks the server) finds one it cannot go to (2026-12-11).
const shelvesChanged = watchShelves(db, () => hub?.broadcastChanged());
const catalog = createCatalogCycle({
  store, library, sources, merges, corrections, albumMembers: () => memberSet(db), relink, artCache, artWork, musicPath: config.musicPath, sourceProbe,
  afterSync: (result, connectedSourceIds) => {
    shelvesChanged();
    libraryCheck?.run({ seenTracks: result.seenTracks, connectedSourceIds, ...(result.strays ? { strays: result.strays } : {}) });
    // Playlist files (spec 2026-10-24): the shares this sync read are walked for them, read-only,
    // and each new or changed one sorted; the next check lists what was found. Not under the
    // sync's lock and not awaited, so warm-up and the next sync do not wait on a walk of the NAS,
    // and only when the sync saw something new or an hour has passed (review I4). A share it could
    // not read keeps its files as they were.
    const all = sources.list();
    const readRoots = all.filter((s) => connectedSourceIds.includes(s.id)).map((s) => s.path);
    const unreadRoots = all.filter((s) => !connectedSourceIds.includes(s.id)).map((s) => s.path);
    if (playlistWalking || !playlistWalkDue(`${result.albums}:${result.tracks}:${result.markedMissing}:${readRoots.join("|")}`)) return;
    playlistWalking = true;
    void findPlaylistFiles(readRoots, playlistFilesSeen)
      .then((files) => {
        playlistFilesSeen = new Map(files.map((f) => [f.path, { mtimeMs: f.mtimeMs, hash: f.hash }]));
        refreshPlaylistFiles(db, files, { read: readPlaylistText, readRoots, unreadRoots });
      })
      // and MP3s whose header promises more than the file holds (library/cutShort.ts): only new or
      // changed files are read, so after the first sweep this is a stat per file; the next check lists them
      .then(() => refreshCutShort(db))
      .then((read) => { if (read > 0) console.log(`cut short: ${read} file(s) read, ${cutShortFiles(db).length} cut short`); })
      .catch((e: unknown) => console.error(`playlist files and cut-short sweep: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { playlistWalking = false; });
  },
});

// MusicBrainz requires a contactable user agent and asks for at most one request per second.
// Both are configurable, and both default to being a good citizen rather than a fast one.
// MusicBrainz first: it is the source with real release metadata, and an album that carries
// its own release id needs no searching at all. Apple second, because the Cover Art Archive
// has no sleeve for a great many releases -- 362 of 407 albums came back unimproved on the
// first full run, and that is a coverage gap rather than a matching failure. Both apply the
// same certainty rule; the second is another chance at a right answer, not a lower bar.
// Held on its own too: the library check places unnumbered discs and songs by its track lists.
const musicBrainz = createMusicBrainzProvider({
  contact: config.artContact,
  minIntervalMs: config.artMinIntervalMs,
});
const artProvider = createProviderChain([
  musicBrainz,
  createITunesProvider({ minIntervalMs: config.artMinIntervalMs + 1000 }),
]);

// The library check: finds copies, broad merges, borrowed covers and the newer kinds (wrong song
// artists, unnumbered discs and songs, one singer filed as Various Artists) after each sync, and
// fixes them only on a yes from Settings (catalog/libraryCheck.ts).
libraryCheck = createLibraryCheck({
  db, store, merges, lock: catalog.lock,
  resync: () => catalog.sync.fresh(),
  findCover: async (workId) => {
    const r = await upgradeArt({
      store, artCache, provider: artProvider, trusted: trustedAlbums(db),
      options: { wantPx: 900, only: new Set([workId]), lock: artWork.run.bind(artWork) },
    });
    // nothing considered: the album's cover is a person's ruling (or the album has gone)
    return r.considered === 0 ? "notAsked" : r.replaced > 0 ? "replaced" : r.failed > 0 ? "failed" : "leftAlone";
  },
  corrections,
  place: (album, tracks) => findPlacement(musicBrainz, album, tracks),
  releaseTitles: (album) => findReleaseTitles(musicBrainz, album),
  // the player is made below; a fix only runs once the server is up
  onRepoint: (moves) => player.followRepoint(moves),
});

// The hub can only be registered once the app exists, after the player that broadcasts through
// it: `hub` is assigned later and read lazily inside the closures rather than captured.
let hub: Awaited<ReturnType<typeof registerWs>> | null = null;
// Where the player starts: nowhere, until the remembered destination is restored at boot
// (startSpeakers). Also "This screen" on a machine with no sound output.
const sink = createNoOutputSink();

const radio = buildRadio({ db, contact: config.artContact });
const { stations, stationHistory, stationProvider, rms, nowPlayingArt } = radio;
// Declared before the player so its onChange can drive the poller; assigned just after.
let poller: ReturnType<typeof createNowPlayingPoller> | null = null;

const meter = createMeterSource();
// A Sonos plays the song itself: its meters come from the file, at where it says it is.
const sonosClock = createPositionClock();
// A station on a Sonos: frames from the bytes it is sent (the companion media route below)
const radioTaps = createRadioTaps();
const sonosMeter = createSonosMeter({
  clock: sonosClock,
  decode: (url) => {
    const station = STATION_STREAM.exec(new URL(url).pathname);
    if (!station) return decodeTimeline(url);
    const id = Number(station[1]);
    return { frameAt: (s) => radioTaps.frameAt(id, s), stop: () => undefined };
  },
});
const meterWiring = createMeterWiring(meter, { source: sonosMeter, localBaseUrl: `http://127.0.0.1:${config.port}` });
// Whether a song's music answers, asked before the player moves past a song that would not play:
// a song held while its NAS is away, not skipped (shelf 2026-10-26). Its source is the one
// whose folder holds its file; failing a path, the track's or its album's recorded one.
const musicConnection = createMusicConnection({
  sourceOf: (workId) => {
    const track = store.getTrack(workId);
    if (!track) return null;
    // by where its file is now: the share's path may have moved since the last sync filed it
    if (track.path) return sourceForPath(sources.list(), track.path);
    const id = track.sourceId ?? store.getAlbum(track.albumWorkId)?.sourceId ?? null;
    return id === null ? null : sources.get(id) ?? null;
  },
  probe: sourceProbe,
});
const player = createPlayerService({
  db, store, stars, playlists, stations, podcasts, sink,
  connection: musicConnection,
  healStation: radio.healStation,
  onChange: (state) => {
    hub?.broadcastState(state); poller?.onPlayerState(state);
    sonosClock.update({ status: state.status, workId: state.current?.workId ?? null, positionS: state.positionS });
    meterWiring.playerChanged(state);
  },
  onSinkChanged: (next) => meterWiring.sinkChanged(next),
});

// Hourly while podcasts are on; switching them on catches up at once. Show art goes straight to
// the cache, the same way the radio routes reach it -- neither serialises through artWork.
const podcastRefresher = createPodcastRefresher({
  podcasts,
  refresh: (id) => refreshShow({ podcasts, artCache }, id),
});
podcastRefresher.start();
// A first pass shortly after boot, off the critical path.
setTimeout(() => { void podcastRefresher.runOnce(); }, 60_000).unref();

poller = createNowPlayingPoller({
  rms, stations, history: stationHistory,
  onTitle: (id, liveTitle) => player.setLiveTitle(id, liveTitle),
  art: nowPlayingArt,
  onArt: (id, path) => player.setLiveArt(id, path),
  intervalMs: config.rmsIntervalMs,
});

/**
 * The mount sidecar, when the deployment has one.
 *
 * Written, typed and threaded through buildServer since Plan 3 -- and never constructed, so
 * `canAddShares` has been false everywhere and the storage panel's add form has never
 * rendered. The socket is a Unix socket shared by a volume; there is no network involved.
 */
const mount = config.mountSocket === null ? undefined : createMountClient(config.mountSocket);
const bluetooth = config.bluetoothSocket === null ? undefined : createBluetoothClient(config.bluetoothSocket);
// Settings -> Network (Wi-Fi, Tailscale); absent on a dev Mac, where the fold says not available.
const network = config.networkSocket === null ? undefined : createNetworkClient(config.networkSocket);

// Encrypts stored share passwords so a NAS can be brought back on boot. The key is made on
// first use and kept in a 0600 file off the database (or supplied by the environment).
const secretBox = createSecretBox(loadOrCreateKey({ path: config.secretKeyPath, envKey: config.secretKey }));

// Permission for a speaker that cannot authenticate. Empty until something plays to one.
const mediaSessions = createMediaSessions();

const { mediaBase, destinations, router: destinationRouter, codecs } = buildDestinations({ config, db, sink, player, mediaSessions, onLocalOutputChanged: meterWiring.refresh,
  // the outputs are read after boot's restore, so "This screen"'s can turn up late: apply it then
  onScreenChanged: () => { void destinationRouter.screenChanged(); },
  ...(bluetooth ? { bluetooth } : {}) });

const { health, systemSamples } = startSystemHealth({ db, musicPath: config.musicPath });

// Ripping shows nothing at all where there is no drive, so this is always wired: it is the
// thing that decides whether the UI exists, not a feature flag for it.
const drive = createDriveProbe();

// Companion pairing (P8 Task 56). The stores are shared with the companion instance below.
const devices = createDeviceStore(db);
const pairing = createPairingStore(db);
// The LAN URL a phone reaches the companion at. Since P8 Phase 2 the media base *is* the companion
// surface, so the two are the same address -- the live link's, read as each pairing starts: no LAN
// address -> pairing cannot work either, and /api/pairing/start says so with a 503.
const companionUrl = (): string | null => mediaBase.current();
if (config.pairingFromLan) {
  console.warn("SHELF_PAIRING_FROM_LAN=1: device pairing answers the LAN, not just the wall. Dev only.");
}

// Lyrics: optional and removable (docs/lyrics.md). SHELF_LYRICS=0 leaves it out entirely.
const lyrics = config.lyrics
  ? createLyrics({ db, store, library, lrclib: createLrclib() })
  : undefined;

// The resting wall's weather (Settings > Dev spikes). It asks nothing until the wall rests with
// the clock showing and weather on.
const weather = createWeather({
  readSetting: (key) => readSetting(db, key),
  writeSetting: (key, value) => writeSetting(db, key, value),
});
// A request file for a host watcher to act on: its presence is the request, the time a courtesy.
const touchRequest = (path: string): Promise<void> => writeFile(path, `${new Date().toISOString()}\n`);
// The display switch: like power-off, a request file the host acts on (scripts/shelf-display-*).
// The opposite request is removed first, so the newest wish is the only one on disk.
const onDisplayPower = config.displayRequestDir
  ? async (on: boolean): Promise<void> => {
      const dir = config.displayRequestDir;
      await rm(join(dir, on ? "display-off.request" : "display-on.request"), { force: true });
      await touchRequest(join(dir, on ? "display-on.request" : "display-off.request"));
    }
  : undefined;

const serverDeps: ServerDeps = {
  weather,
  ...(onDisplayPower ? { onDisplayPower } : {}),
  ...(lyrics ? { lyrics } : {}),
  artCache, library, store, stars, playlists, player, relink, merges, db, mount,
  ...(bluetooth ? { bluetooth, onBluetoothChanged: () => destinations.refreshBluetooth() } : {}),
  ...(codecs ? { codecs } : {}),
  ...(network ? { network } : {}),
  // Settings -> Sonos: the speakers SSDP has found, with the address each answers on
  sonosSpeakers: () => destinations.list().filter((d) => d.kind === "sonos").flatMap((d) => {
    const device = destinations.deviceFor(d.id);
    return device ? [{ id: d.id, room: device.room, model: device.model, host: device.host }] : [];
  }),
  devices, pairing, companionUrl, pairingFromLan: config.pairingFromLan,
  stations, stationProvider, stationHistory, nowPlayingArt, rms,
  podcasts, podcastDirectory, onPodcastsEnabled: () => { void podcastRefresher.runOnce(); },
  readiness, secretBox, destinations: destinationRouter, health, systemSamples, drive,
  requestSync: () => { void catalog.sync(); },
  repair: catalog.repair,
  libraryCheck,
  artProgress: catalog.artProgress,
  logs: () => logBuffer.recent(),
  artProvider,
  artWork,
  sources,
  version: config.version,
  // An offline source's albums show greyed and unplayable, and un-grey when it reconnects.
  offlineSourceIds: () => sources.list().filter((x) => x.state === "offline").map((x) => x.id),
  // Power-off drops a sentinel on the /data volume; a host path-unit watches it and halts the
  // Pi (scripts/install.sh). Only wired when a path is set, so dev boxes hide the button.
  ...(config.rebootRequestPath
    ? { onReboot: () => touchRequest(config.rebootRequestPath) }
    : {}),
  ...(config.powerRequestPath
    ? { onPowerOff: () => touchRequest(config.powerRequestPath) }
    : {}),
  // "Update now": the same host-watcher pattern (scripts/shelf-update.path). Hidden without one.
  ...(config.updateRequestPath ? { updates: createUpdates({ requestPath: config.updateRequestPath }) } : {}),
  kiosk: kioskWatch,
};
const app = buildServer(serverDeps);

hub = await registerWs(app, {
  getState: () => player.getState(),
  meter: { onFrame: (cb) => { meter.onFrame(cb); sonosMeter.onFrame(cb); } },
  onMeterDemand: meterWiring.demand,
  onKioskAlive: (info) => kioskWatch.alive(info),
});

// Comes back paused, never playing: a wall display that blasts music when the power returns
// is not what anyone wants. See createPlayerService.restore().
player.restore();

// The kiosk binds config.kioskHost: 0.0.0.0 in bridge-mode dev (so the published port reaches it),
// 127.0.0.1 on the Pi, where host networking makes the app bind the only boundary (P8 Phase 2).
await app.listen({ port: config.port, host: config.kioskHost });
console.log(`shelf-server (kiosk) listening on ${config.kioskHost}:${config.port}`);

// The companion LAN surface (P8 Task 56): a paired remote control on its own port, sharing the
// same service objects as the kiosk. HTTP by choice (spec Phase 4); the security is the pairing.
const companion = buildCompanion({
  devices, pairing,
  read: {
    store, stars, db, playlists, stations, podcasts,
    offlineSourceIds: () => sources.list().filter((x) => x.state === "offline").map((x) => x.id),
  },
  player,
  // The Sonos media route: unguarded, session-token authorised, on the LAN surface (P8 Phase 2).
  // Stations we proxy ride the same session route, since the proxy is on the loopback kiosk.
  media: {
    store, db, library, mediaSessions,
    station: makeStationStream({
      stations, history: stationHistory,
      onNowPlaying: (id, title) => player.setLiveTitle(id, title),
      tap: (id) => radioTaps.open(id),
    }),
    episode: makeEpisodeStream({ podcasts }),
  },
  artCache,
  nowPlayingArt,
  destinations: destinationRouter,
  // Full control from a paired phone: the wall's own routes, the same handlers (the owner 2026-11-02)
  control: (scoped) => registerControlRoutes(scoped, serverDeps, { phone: true }),
  ...(network ? { network } : {}),
  ...(hub ? { ws: hub } : {}),
  ...(config.remoteRoot ? { remoteRoot: config.remoteRoot } : {}),
});
await companion.listen({ port: config.companionPort, host: "0.0.0.0" });
console.log(`companion surface listening on ${config.companionPort}`);

installShutdown({
  stopTimers: () => { mediaBase.stop(); destinationRouter.stop(); poller?.stop(); rms.stop(); destinations.stop(); meter.stop(); sonosMeter.stop(); },
  stopPlayer: () => player.shutdown(),
  closeServer: () => app.close(),
});

void warmup({
  minMs: config.warmupMinMs,
  maxMs: config.warmupMaxMs,
  readiness,
  library,
  reconnectShares: () => reconnectShares({ sources, mount, secretBox }),
  maybeScan: catalog.maybeScan,
  sync: () => catalog.sync(),
  firstCatalogSettled: catalog.firstCatalogSettled,
  startSpeakers: async () => { destinations.start(); await destinationRouter.restore(); },
});
setInterval(() => { void catalog.sync(); }, config.syncIntervalMs);
// A share with two addresses (home network and Tailscale) moves to the other when the one in use
// stops answering, and back to the chosen one when it returns and nothing is playing.
const shareAddresses = createShareAddresses({
  sources, mount, secretBox, canMoveBack: () => player.getState().status !== "playing",
});
setInterval(() => { void shareAddresses.watch().catch((e) => console.error(`storage watch: ${e}`)); }, 30_000).unref();
// Shelf's own playlists (collection/moods.ts): refilled now and every 5 min (Recently played
// follows the plays; a mood's pick changes with the day).
const refreshShelfPlaylists = (): void => {
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  try { refreshMoods(store, playlists, day); } catch (e) { console.error(`shelf playlists: ${e}`); }
};
refreshShelfPlaylists();
setInterval(refreshShelfPlaylists, 5 * 60_000).unref();
// Shelf-owned, readiness-gated scan trigger, replacing Navidrome's own scheduler.
setInterval(() => { void catalog.maybeScan(); }, config.scanIntervalMs);
