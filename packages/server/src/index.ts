import type { Database } from "better-sqlite3";
import Fastify, { type FastifyInstance } from "fastify";
import { registerCoverArtRoute, registerSpineArtRoute } from "./api/art.js";
import { registerArtUpgradeRoutes } from "./api/artUpgrade.js";
import { registerStorageRoutes } from "./api/storage.js";
import { registerBluetoothRoutes } from "./api/bluetooth.js";
import { registerNetworkRoutes } from "./api/network.js";
import { registerSonosRoutes, type SonosSpeaker } from "./api/sonos.js";
import { createSonosClient } from "./sinks/sonos/soap.js";
import type { NetworkClient } from "./network/client.js";
import type { BluetoothClient } from "./bluetooth/client.js";
import type { Codecs } from "./bluetooth/codecs.js";
import { registerSystemRoutes } from "./api/system.js";
import { registerRestRoutes } from "./api/rest.js";
import { registerMergeRoutes, registerRelinkRoutes } from "./api/relink.js";
import { registerCoreRoutes, registerStarAndSettingRoutes } from "./api/routes.js";
import { registerPlaylistRoutes } from "./api/playlists.js";
import { registerPlayerRoutes, registerVolumeLimitRoute, registerDestinationRoutes, registerStreamRoute } from "./api/player.js";
import { registerLibraryCheckRoutes, type LibraryCheckDeps } from "./api/libraryCheck.js";
import { registerHealthRoutes, registerRepairRoutes, registerRipRoutes, type RepairDeps } from "./api/maintenance.js";
import type { LogEntry } from "./obs/logbuffer.js";
import { registerRadioRoutes } from "./api/radio.js";
import { registerPairingRoutes } from "./api/pairing.js";
import { registerPodcastRoutes } from "./api/podcasts.js";
import { registerLyricsRoutes } from "./lyrics/routes.js";
import type { PairingStore } from "./auth/pairingStore.js";
import type { DeviceStore } from "./auth/deviceStore.js";
import type { createArtCache } from "./art/cache.js";
import type { createCatalogStore } from "./catalog/store.js";
import { cachedTrusted } from "./catalog/trust.js";
import type { createPlaylists } from "./collection/playlists.js";
import type { Stars } from "./collection/stars.js";
import { makeEpisodeStream } from "./podcasts/audio.js";
import type { fetchFeed } from "./podcasts/fetchFeed.js";
import type { PodcastDirectory } from "./podcasts/directory.js";
import type { Podcasts } from "./podcasts/store.js";
import type { ArtProvider } from "./artprovider/types.js";
import type { createAlbumMerges } from "./catalog/albumMerges.js";
import type { createRelink } from "./collection/relink.js";
import type { createSources } from "./storage/sources.js";
import type { MountClient } from "./storage/client.js";
import type { SecretBox } from "./storage/secretbox.js";
import type { createPlayerService } from "./player/service.js";
import type { DestinationRouter } from "./player/routing.js";
import type { Health } from "./system/health.js";
import type { DriveProbe } from "./rip/drive.js";
import type { createSamples } from "./system/samples.js";
import type { createStationHistory } from "./radio/history.js";
import type { createStations } from "./radio/stations.js";
import type { ScheduleEntry, StationProvider } from "./radioprovider/types.js";
import type { LibraryProvider } from "./library/types.js";
import type { Readiness } from "./readiness.js";

/** The one piece of the catalog store /api/health needs. Kept narrow deliberately. */
export interface HealthStore {
  getSyncState(key: string): string | undefined;
}

export interface ServerDeps {
  artCache?: ReturnType<typeof createArtCache>;
  /** When provided, /api/health reports whether the library backend is reachable. */
  library?: LibraryProvider;
  /**
   * When provided, /api/health reports when the last sync last completed. Typed as the
   * narrow HealthStore so a caller that only wants the liveness check can pass a bare
   * `{ getSyncState }` without building a whole catalog store. The shelf/album/star
   * routes registered below need the full CatalogStore surface; a caller that wants
   * those passes the real store, which structurally satisfies HealthStore too.
   */
  store?: HealthStore | ReturnType<typeof createCatalogStore>;
  /** When provided together with `store` and `db`, wires up the shelf/album/star routes. */
  stars?: Stars;
  db?: Database;
  /** When provided together with `store`, wires up the playlist routes. */
  playlists?: ReturnType<typeof createPlaylists>;
  /** When provided, wires up the transport routes. */
  player?: ReturnType<typeof createPlayerService>;
  /** When provided, the wall can be told where to play. Without it there is one destination. */
  destinations?: DestinationRouter;
  /** When provided, /api/system reports how the machine is bearing up. */
  health?: Health;
  /** When provided, /api/rip/status exists and the wall can show ripping. */
  drive?: DriveProbe;
  /** When provided, POST /api/catalog/repair exists, and a rescan syncs once it has finished. */
  repair?: RepairDeps["repair"];
  /** The library check (catalog/libraryCheck.ts): what it found, and fixes on a yes. */
  libraryCheck?: LibraryCheckDeps["libraryCheck"];
  /** How often, and how many times, POST /api/sync/scan looks for its scan to start. */
  scanStartPollMs?: number;
  scanStartPolls?: number;
  /** The recorded history behind the health panel's trends. */
  systemSamples?: ReturnType<typeof createSamples>;
  /** When provided, the radio shelf exists and stations can be kept (P7 Task 51b). */
  stations?: ReturnType<typeof createStations>;
  /** The station directory. Without it a station can still be typed in by hand. */
  stationProvider?: StationProvider;
  /** What stations have announced, so a station fold-out has contents (P7 Task 51c). */
  stationHistory?: ReturnType<typeof createStationHistory>;
  /** Per-track now-playing artwork held on this side (BBC RMS), served by the proxy route. */
  nowPlayingArt?: { get(stationId: number): { image: Buffer; contentType: string } | null };
  /** A metadata source for a station's day schedule (BBC RMS); drives the schedule route. */
  rms?: { schedule(serviceId: string): Promise<ScheduleEntry[]> };
  /** When provided, wires up the guided-relink routes (spec §5.2). */
  relink?: ReturnType<typeof createRelink>;
  /** When provided, wires up the album-merge routes (P5 Task 39). */
  merges?: ReturnType<typeof createAlbumMerges>;
  /** Lets a route ask the entrypoint's sync loop to run now rather than on its next tick. */
  requestSync?: () => void;
  /** Powers the host off (drops a sentinel the host watches). Absent hides the power button. */
  onPowerOff?: () => Promise<void> | void;
  onReboot?: () => Promise<void> | void;
  /** The resting wall (Settings > Dev spikes): weather for the clock, the display switch. */
  weather?: import("./weather/weather.js").Weather;
  onDisplayPower?: (on: boolean) => Promise<void> | void;
  /** Artwork still being made for newly added albums; drives the wall's "still coming in" line. */
  artProgress?: () => { done: number; total: number } | null;
  /** "Update now" in Settings (system/updates.ts). Absent hides the Updates section. */
  updates?: import("./system/updates.js").Updates;
  /** The wall page's heartbeat (system/kioskWatch.ts), for the host's watchdog. */
  kiosk?: import("./system/kioskWatch.js").KioskWatch;
  /** Recent warnings and errors for the maintenance log view. Absent leaves /api/logs a 404. */
  logs?: () => LogEntry[];
  /** Ids of offline sources, so their albums show degraded. */
  offlineSourceIds?: () => number[];
  /** Drives /api/ready and the client's startup gate. Absent means the wall is ready at once. */
  readiness?: Readiness;
  /** When provided with artCache and store, wires up the cover-art upgrade job (P4a). */
  artProvider?: ArtProvider;
  /** When provided, wires up the storage routes (Plan 3 Task 27). */
  sources?: ReturnType<typeof createSources>;
  /** The privileged mount sidecar. Without it, shares can be seen but not added. */
  mount?: MountClient | undefined;
  /** The Bluetooth helper. Without it the Bluetooth routes answer "not available". */
  bluetooth?: BluetoothClient | undefined;
  /** The network helper (Settings -> Network). Without it the routes answer "not available". */
  network?: NetworkClient | undefined;
  /** The Sonos speakers found now, for Settings -> Sonos (their own sound). Absent: no such fold. */
  sonosSpeakers?: () => SonosSpeaker[];
  /** Bluetooth codec choice (Settings tick boxes); absent without PipeWire. */
  codecs?: Codecs | undefined;
  /** A Bluetooth action succeeded: re-read the paired speakers (destinations.refreshBluetooth). */
  onBluetoothChanged?: () => void | Promise<void>;
  /** Encrypts stored share passwords. Absent means passwords are not stored (no auto-reconnect). */
  secretBox?: SecretBox;
  /** Serialises everything that writes the art cache, so two jobs cannot corrupt each other. */
  artWork?: { run<T>(fn: () => Promise<T>): Promise<T>; busy(): boolean };
  /**
   * Injected so the stream proxy can be tested without a live Navidrome. Production leaves
   * it unset and gets the global fetch.
   */
  fetchImpl?: typeof fetch;
  /** Human build identity (the git commit the image was built from). Shown in Settings. */
  version?: string;
  /** When provided together, the kiosk exposes the device-pairing routes (start / list / revoke). */
  pairing?: PairingStore;
  devices?: DeviceStore;
  /** The URL a phone reaches the companion surface at, for the pairing QR. Null = no LAN address. */
  companionUrl?: string | null | (() => string | null);
  /** DEV ONLY: pairing routes answer the LAN, not just the wall. */
  pairingFromLan?: boolean;
  /** When provided, podcasts exist (behind their own on/off setting). */
  podcasts?: Podcasts;
  /** The optional lyrics feature (lyrics/). Absent = off: no route, no button. */
  lyrics?: import("./lyrics/service.js").LyricsService;
  /** Apple's podcast directory. Without it a feed can still be pasted. */
  podcastDirectory?: Pick<PodcastDirectory, "search" | "topChart">;
  /** Injected for tests; production reads feeds with podcasts/fetchFeed. */
  podcastFetchFeed?: typeof fetchFeed;
  /** Called when a show is unsubscribed (the player lets go of it). */
  onPodcastUnsubscribed?: (showId: number) => void;
  /** Called when podcasts are switched on (the refresher catches up). */
  onPodcastsEnabled?: () => void;
}

/**
 * `store` may be the bare HealthStore a health-only test passes, or the real catalog store.
 * The shelf, album and star routes need the real one, so narrow by checking for a method
 * only it has. A cast here would compile for a caller that passed a HealthStore alongside
 * stars and db, then crash on the first request — the guard makes that combination simply
 * not register the routes instead.
 */
function isCatalogStore(
  store: ServerDeps["store"],
): store is ReturnType<typeof createCatalogStore> {
  return store !== undefined && typeof (store as { listAlbums?: unknown }).listAlbums === "function";
}

/**
 * What a person may change from the wall or a paired phone: stars and the wall's settings,
 * playlists, kept stations, podcast subscriptions and Bluetooth speakers. Admin (storage, the
 * NAS, updates, repair, the library check, pairing) stays on the kiosk alone (buildServer).
 */
/** Settings only the wall may change: when it updates itself. */
const KIOSK_ONLY_SETTINGS = ["auto_update", "auto_update_at"] as const;

export function registerControlRoutes(app: FastifyInstance, deps: ServerDeps, opts: { phone?: boolean } = {}): void {
  if (deps.stars && deps.db) {
    registerStarAndSettingRoutes(app, { stars: deps.stars, db: deps.db, ...(opts.phone ? { kioskOnly: KIOSK_ONLY_SETTINGS } : {}) });
  }

  if (deps.playlists && isCatalogStore(deps.store)) {
    registerPlaylistRoutes(app, { playlists: deps.playlists, store: deps.store });
  }

  if (deps.stations) {
    registerRadioRoutes(app, {
      stations: deps.stations,
      ...(opts.phone ? { phone: true } : {}),
      ...(deps.stationProvider ? { provider: deps.stationProvider } : {}),
      ...(deps.stationHistory ? { history: deps.stationHistory } : {}),
      ...(deps.artCache ? { artCache: deps.artCache } : {}),
      ...(deps.nowPlayingArt ? { nowPlayingArt: deps.nowPlayingArt } : {}),
      ...(deps.rms ? { rms: deps.rms } : {}),
      ...(deps.player
        ? {
          onNowPlaying: (id: number, title: string | null) => deps.player!.setLiveTitle(id, title),
          onForgotten: (id: number) => deps.player!.stopIfStation(id),
        }
        : {}),
    });
  }

  if (deps.podcasts) {
    const podcasts = deps.podcasts;
    registerPodcastRoutes(app, {
      podcasts,
      ...(deps.podcastDirectory ? { directory: deps.podcastDirectory } : {}),
      ...(deps.podcastFetchFeed ? { fetchFeed: deps.podcastFetchFeed } : {}),
      ...(deps.artCache ? { artCache: deps.artCache } : {}),
      episodeStream: makeEpisodeStream({ podcasts }),
      onUnsubscribed: (id) => { deps.player?.stopIfShow(id); deps.onPodcastUnsubscribed?.(id); },
      ...(deps.onPodcastsEnabled ? { onEnabled: deps.onPodcastsEnabled } : {}),
    });
  }

  registerBluetoothRoutes(app, {
    bluetooth: deps.bluetooth, onChanged: deps.onBluetoothChanged, destinations: deps.destinations,
    codecs: deps.codecs,
  });
}

export function buildServer(deps: ServerDeps = {}): FastifyInstance {
  const app = Fastify({ logger: false });

  /**
   * Always 200: the wall serves cached content from the mirror and art cache while
   * the library backend is down, so the Docker HEALTHCHECK must never kill the
   * container over that alone. The real status — is the library reachable, when did
   * a sync last succeed — lives in the body instead. Both fields are omitted when
   * the corresponding dep isn't wired up (e.g. in tests that only need the bare
   * liveness check), so the plain `{ status: "ok" }` shape callers already depend on
   * is unaffected.
   */
  app.get("/api/health", async () => {
    const body: { status: "ok"; library?: { ok: boolean; detail?: string }; lastSyncAt?: string | null } =
      { status: "ok" };
    if (deps.library) {
      const health = await deps.library.health();
      body.library = health.ok
        ? { ok: true }
        : { ok: false, ...(health.detail !== undefined ? { detail: health.detail } : {}) };
    }
    if (deps.store) {
      body.lastSyncAt = deps.store.getSyncState("last_full_sync") ?? null;
    }
    return body;
  });

  if (deps.artCache) {
    registerSpineArtRoute(app, deps.artCache);
    registerCoverArtRoute(app, deps.artCache);
  }

  if (isCatalogStore(deps.store) && deps.stars && deps.db) {
    registerCoreRoutes(app, {
      store: deps.store, stars: deps.stars, db: deps.db,
      ...(deps.artProgress ? { artProgress: deps.artProgress } : {}),
      ...(deps.library ? { library: deps.library } : {}),
      ...(deps.requestSync ? { requestSync: deps.requestSync } : {}),
      ...(deps.repair ? { repair: deps.repair } : {}),
      ...(deps.scanStartPollMs !== undefined ? { scanStartPollMs: deps.scanStartPollMs } : {}),
      ...(deps.scanStartPolls !== undefined ? { scanStartPolls: deps.scanStartPolls } : {}),
      ...(deps.playlists ? { playlists: deps.playlists } : {}),
      ...(deps.stations ? { stations: deps.stations } : {}),
      ...(deps.readiness ? { readiness: deps.readiness } : {}),
      ...(deps.offlineSourceIds ? { offlineSourceIds: deps.offlineSourceIds } : {}),
      ...(deps.podcasts ? { podcasts: deps.podcasts } : {}),
    });
  }

  registerControlRoutes(app, deps);

  if (deps.player) {
    registerPlayerRoutes(app, {
      player: deps.player,
      ...(isCatalogStore(deps.store) ? { store: deps.store } : {}),
    });
    registerVolumeLimitRoute(app, { player: deps.player });
  }

  if (deps.destinations) {
    registerDestinationRoutes(app, { destinations: deps.destinations });
  }

  if (deps.drive) {
    registerRipRoutes(app, { drive: deps.drive });
  }

  if (deps.repair) {
    registerRepairRoutes(app, { repair: deps.repair });
  }

  if (deps.libraryCheck) {
    registerLibraryCheckRoutes(app, { libraryCheck: deps.libraryCheck });
  }

  registerRestRoutes(app, {
    ...(deps.weather ? { weather: deps.weather } : {}),
    ...(deps.onDisplayPower ? { onDisplayPower: deps.onDisplayPower } : {}),
  });

  registerSystemRoutes(app, {
    ...(deps.onPowerOff ? { onPowerOff: deps.onPowerOff } : {}),
    ...(deps.onReboot ? { onReboot: deps.onReboot } : {}),
    ...(deps.updates ? { updates: deps.updates } : {}),
    ...(deps.version ? { build: deps.version } : {}),
    ...(deps.kiosk ? { kiosk: deps.kiosk } : {}),
  });

  if (deps.logs) {
    // Recent warnings and errors for the Maintenance log view. Read-only.
    const readLogs = deps.logs;
    app.get("/api/logs", async () => ({ entries: readLogs() }));
  }

  if (deps.health) {
    registerHealthRoutes(app, {
      health: deps.health,
      ...(deps.systemSamples ? { samples: deps.systemSamples } : {}),
    });
  }

  if (deps.lyrics) registerLyricsRoutes(app, deps.lyrics);

  if (deps.sources) {
    registerStorageRoutes(app, {
      sources: deps.sources,
      ...(deps.db ? { db: deps.db } : {}),
      ...(deps.mount ? { mount: deps.mount } : {}),
      ...(deps.secretBox ? { secretBox: deps.secretBox } : {}),
    });
  }

  registerNetworkRoutes(app, { network: deps.network });
  if (deps.sonosSpeakers) registerSonosRoutes(app, { speakers: deps.sonosSpeakers, client: (host) => createSonosClient(host) });

  if (deps.devices && deps.pairing) {
    registerPairingRoutes(app, {
      devices: deps.devices,
      pairing: deps.pairing,
      companionUrl: deps.companionUrl ?? null,
      pairingFromLan: deps.pairingFromLan ?? false,
    });
  }

  if (deps.relink) registerRelinkRoutes(app, { relink: deps.relink });

  if (deps.merges) {
    registerMergeRoutes(app, {
      merges: deps.merges,
      ...(deps.store && "listTracks" in deps.store ? { store: deps.store } : {}),
      ...(deps.requestSync ? { requestSync: deps.requestSync } : {}),
    });
  }

  if (isCatalogStore(deps.store) && deps.db && deps.library) {
    registerStreamRoute(app, {
      store: deps.store, db: deps.db, library: deps.library,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
  }

  if (deps.artProvider && deps.artCache && isCatalogStore(deps.store)) {
    registerArtUpgradeRoutes(app, {
      store: deps.store, artCache: deps.artCache, provider: deps.artProvider,
      ...(deps.artWork ? { artWork: deps.artWork } : {}),
      ...(deps.db ? { trusted: cachedTrusted(deps.db) } : {}),
    });
  }

  /**
   * The build identity -- the git commit the image was built from -- for the native wall's
   * Settings, to map straight to `shelf update sha-<x>`. `version` is the same string: it was the
   * web wall's reload fingerprint, and nothing reloads on it any more. This surface serves no files.
   */
  app.get("/api/version", async () => {
    const build = deps.version ?? "dev";
    return { version: build, build };
  });

  return app;
}
