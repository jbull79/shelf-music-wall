import type { FastifyInstance } from "fastify";
import { summaryToOpen } from "../catalog/newLibrary.js";
import { z } from "zod";
import type { Database } from "better-sqlite3";
import { themeOrDefault } from "../art/themes.js";
import { readSetting as readDbSetting, writeSetting } from "../db/settings.js";
import { EXPIRY_OVERRIDE_KEY } from "../syncCycle.js";
import { displaySetting, readDisplaySettings, refuseDisplaySetting } from "../settings/display.js";
import { sortAlbums, type AlbumSort } from "../catalog/albumSort.js";
import type { createCatalogStore, SearchSong } from "../catalog/store.js";
import type { createPlaylists } from "../collection/playlists.js";
import type { Stars } from "../collection/stars.js";
import type { LibraryProvider } from "../library/types.js";
import { groupOnShelf } from "../podcasts/categories.js";
import { podcastArtId, podcastShelfId } from "../podcasts/ids.js";
import type { Podcasts } from "../podcasts/store.js";
import { stationWorkId } from "../radio/ids.js";
import { stationArtId } from "../radio/logo.js";
import type { createStations } from "../radio/stations.js";
import { ALWAYS_READY, type Readiness } from "../readiness.js";
import { favouritesSection } from "./favourites.js";
import { artistPayload, searchPayload } from "./search.js";


export interface CoreDeps {
  /** Artwork still being made for newly added albums (boot/catalogCycle.ts), or null between passes. */
  artProgress?: () => { done: number; total: number } | null;
  store: ReturnType<typeof createCatalogStore>;
  stars: Stars;
  db: Database;
  /** When provided, the playlists shelf has something on it. */
  playlists?: ReturnType<typeof createPlaylists>;
  /** When provided, the radio shelf exists. */
  stations?: ReturnType<typeof createStations>;
  /** When provided, the podcasts shelf exists while switched on. */
  podcasts?: Podcasts;
  /** Optional: when the provider can report it, /api/sync says whether a rescan is running. */
  library?: LibraryProvider;
  /** Lets /api/sync/scan follow an index rescan with a catalogue pass, rather than waiting. */
  requestSync?: () => void;
  /**
   * Waits for the index's scan to finish, then syncs. When present, /api/sync/scan hands over
   * to it once the scan it asked for has started, instead of syncing straight away.
   */
  repair?: () => Promise<unknown>;
  /** How often, and how many times, /api/sync/scan looks for its scan to start. */
  scanStartPollMs?: number;
  scanStartPolls?: number;
  /** Drives the startup gate. Absent means "always ready" -- see /api/ready below. */
  readiness?: Readiness;
  /**
   * The ids of sources that are currently offline, so their albums can be shown degraded.
   *
   * A function, read per request, because source state changes while the server runs -- a NAS
   * comes back and its albums must un-grey without a restart. Absent (or empty) means nothing
   * is degraded, which is the right default for a dev machine with no sidecar.
   */
  offlineSourceIds?: () => number[];
}

const starBody = z.object({
  workId: z.string().min(1).max(140),
  kind: z.enum(["album", "track"]),
  starred: z.boolean(),
});

const settingBody = z.object({ value: z.string().min(1).max(200) });

/** How many albums the recently-played shelf holds. Enough to be a memory, not a log. */
const RECENT_LIMIT = 40;
const TOP_PLAYED_LIMIT = 20;

/** One song row shared by /api/top-played and /api/favourites/songs -- everything but the count. */
function songRow(t: SearchSong, offline: Set<number>) {
  return {
    workId: t.workId, title: t.title, artist: t.artist,
    albumWorkId: t.albumWorkId, albumTitle: t.albumTitle, albumArtHash: t.albumArtHash,
    durationS: t.durationS,
    missing: t.missingSince !== null || (t.sourceId != null && offline.has(t.sourceId)),
  };
}

/**
 * The stored decision for the theme actually being rendered, defaulting to "light" -- the
 * colour the shelf used before this existed, so an album whose art has not been processed
 * yet renders exactly as it did rather than worse.
 */
function labelColourFor(stored: string | null | undefined, theme: string): "light" | "dark" {
  if (!stored) return "light";
  try {
    const parsed = JSON.parse(stored) as Record<string, unknown>;
    return parsed[theme] === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function registerCoreRoutes(app: FastifyInstance, deps: CoreDeps): void {
  const { store, stars, db } = deps;
  const offlineIds = (): Set<number> => new Set(deps.offlineSourceIds?.() ?? []);

  const readSetting = (key: string): string | undefined => readDbSetting(db, key);

  // ?albums=none leaves the album list out: the native wall reads only the settings here and takes
  // its albums, sorted, from /api/shelves/albums (packages/wall-rs).
  app.get<{ Querystring: { albums?: string } }>("/api/shelf", async (req) => {
    const withAlbums = req.query.albums !== "none";
    const starredAlbums = stars.starredAlbumIds();
    const offline = offlineIds();
    const display = readDisplaySettings(readSetting);
    const theme = display.theme;
    return {
      // theme, animation, richSearch, titleDir, trackRows, board: see settings/display.ts.
      ...display,
      // Whether the Podcasts shelf and the 🎙️ button exist, and what happens when an episode ends.
      podcasts: deps.podcasts?.enabled() ?? false,
      podcastOnEnd: deps.podcasts?.onEnd() ?? "stop",
      albums: (withAlbums ? store.listAlbums() : []).map((a) => ({
        workId: a.workId,
        title: a.title,
        albumArtist: a.albumArtist,
        year: a.year,
        trackCount: a.trackCount,
        durationS: a.durationS,
        // Carried so the UI can append ?v=<artHash> and let the art routes serve the long
        // immutable cache safely: without it a replaced cover shows the old spine for a year.
        artHash: a.artHash,
        // White text vanishes into pale sleeve art; the art pass already decided which
        // colour this spine's label needs, per theme, and this is where it reaches the UI.
        labelColour: labelColourFor(a.labelColours, theme),
        // How good the real artwork is, so the UI can say how many albums need better --
        // null means not measured yet, which is not the same as bad.
        artPx: a.artPx ?? null,
        starred: starredAlbums.has(a.workId),
        missing: a.missingSince !== null,
        // Distinct from missing: the file is not gone, its source is temporarily off (NAS
        // powered down, cable out). Shown greyed and unplayable, and un-greys on reconnect.
        degraded: a.sourceId != null && offline.has(a.sourceId),
      })),
    };
  });

  /**
   * Full-catalogue search across albums, songs and artists (the "rich search" spike).
   *
   * The album shelf can be filtered on the client because it is already loaded; songs and
   * artists are not, so they are searched here. Read-only, additive: nothing that already
   * works depends on it, and the client only calls it when the setting is on.
   */
  app.get<{ Querystring: { q?: string } }>("/api/search", async (req) =>
    searchPayload(store, offlineIds(), typeof req.query.q === "string" ? req.query.q : ""));

  /** Every album by exactly one album artist, uncapped: the wall's artist view. */
  app.get<{ Querystring: { name?: string } }>("/api/artist", async (req) =>
    artistPayload(store, offlineIds(), typeof req.query.name === "string" ? req.query.name : ""));

  /**
   * The twenty most-played songs, most first, each with its play count. Backs the permanent
   * "Top 20 Played" spine. Tracks only -- the store guarantees that (see store.topPlayed).
   */
  /** Top 20's Clear list: it counts again from now (store.clearTopPlayed). */
  app.post("/api/top-played/clear", async () => {
    store.clearTopPlayed();
    return { ok: true };
  });

  app.get("/api/top-played", async () => {
    const offline = offlineIds();
    return {
      songs: store.topPlayed(TOP_PLAYED_LIMIT).map((t) => ({ ...songRow(t, offline), playCount: t.playCount })),
    };
  });

  /** Every starred song, for the "Starred songs" spine's list. Same row shape as Top 20, minus the count. */
  app.get("/api/favourites/songs", async () => {
    const offline = offlineIds();
    return {
      songs: store.starredTracks().map((t) => songRow(t, offline)),
    };
  });

  /**
   * The shelves there are, and how much is on each.
   *
   * A shelf with nothing on it is still listed: an empty playlists shelf tells a person the
   * feature exists, where a hidden one tells them nothing and looks like a bug when it
   * appears later. Podcasts are the exception: listed only while switched on.
   */
  app.get("/api/shelves", async () => ({
    shelves: [
      { kind: "albums", label: "Albums", count: store.listAlbums().filter((a) => a.missingSince === null).length },
      { kind: "recent", label: "Recent", count: store.recentAlbums(RECENT_LIMIT).length },
      { kind: "playlists", label: "Playlists", count: deps.playlists?.list().length ?? 0 },
      { kind: "radio", label: "Radio", count: deps.stations?.list().length ?? 0 },
      // Only while switched on: podcasts are opt-in, and a shelf you never asked for is clutter.
      ...(deps.podcasts?.enabled()
        ? [{ kind: "podcasts", label: "Podcasts", count: deps.podcasts.listShows().length }]
        : []),
    ],
  }));

  app.get<{ Params: { kind: string } }>("/api/shelves/:kind", async (req, reply) => {
    const theme = themeOrDefault(readSetting("spine_theme"));
    const offline = offlineIds();
    // An album is unavailable if the catalogue marks it missing OR its source is offline right
    // now. The second greys a NAS album while the drive is off and clears when it returns --
    // the file is not gone, just unreachable, so it must not be marked missing in the catalogue.
    const unavailableFor = (a: { missingSince: string | null; sourceId: number | null }): boolean =>
      a.missingSince !== null || (a.sourceId != null && offline.has(a.sourceId));

    // One album shelf item, whichever shelf it sits on (albums, recent, or starred on playlists).
    const albumItem = (a: ReturnType<typeof store.listAlbums>[number], starred: Set<string>) => ({
      id: a.workId,
      kind: "albums" as const,
      title: a.title,
      subtitle: a.albumArtist,
      artHash: a.artHash,
      labelColour: labelColourFor(a.labelColours, theme),
      unavailable: unavailableFor(a),
      starred: starred.has(a.workId),
    });

    if (req.params.kind === "albums") {
      const starred = stars.starredAlbumIds();
      // Ordered by the chosen sort (Settings > Albums); a grouped sort stands a named bookend --
      // furniture, nothing to open -- at the head of every group, as the podcasts shelf does.
      const sort = displaySetting("album_sort", readSetting("album_sort")) as AlbumSort;
      const plays = sort === "played" ? store.albumPlayCounts() : new Map<string, number>();
      return {
        kind: "albums",
        items: sortAlbums(store.listAlbums(), sort, plays).map((a) => ("group" in a ? {
          id: `bookend:${a.id}`, kind: "albums" as const, title: a.title, subtitle: "", artHash: null,
          labelColour: "light" as const, unavailable: false, starred: false, bookend: true as const,
        } : albumItem(a, starred))),
      };
    }

    if (req.params.kind === "recent") {
      const starred = stars.starredAlbumIds();
      return {
        kind: "recent",
        // Items are ordinary albums -- kind "albums" so they render, open and mark exactly as
        // on the albums shelf. Only the shelf they sit on, and their order, differ.
        items: store.recentAlbums(RECENT_LIMIT).map((a) => albumItem(a, starred)),
      };
    }

    if (req.params.kind === "playlists") {
      const saved = (deps.playlists?.list() ?? []).map((p) => ({
        // Prefixed, because ids from different shelves end up in the same places -- the
        // selected item, a URL -- and a bare number would collide with nothing useful.
        id: `playlist:${p.id}`,
        kind: "playlists" as const,
        title: p.name,
        subtitle: p.auto === "recent" ? "your last albums"
          : p.auto !== null ? "today's pick"
          : p.itemCount === 1 ? "1 item" : `${p.itemCount} items`,
        // No sleeve and no mosaic: a playlist's spine is the colour seeded by its name (the owner
        // 2026-11-05: the mosaics made the shelf too busy to read).
        artHash: null,
        covers: [],
        labelColour: "light" as const,
        unavailable: false,
        starred: false,
      }));
      // Then the starred section (P5 Task 36): the albums starred as albums, in albums-shelf
      // order and built exactly as album items, and one spine for every starred song.
      const asAlbums = stars.albumsStarredAsAlbums();
      const starredAll = stars.starredAlbumIds();
      const starredAlbums = asAlbums.size === 0
        ? []
        : store.listAlbums().filter((a) => asAlbums.has(a.workId)).map((a) => albumItem(a, starredAll));
      return { kind: "playlists", items: [...saved, ...favouritesSection(starredAlbums, store.starredTracks().length)] };
    }

    if (req.params.kind === "radio") {
      return {
        kind: "radio",
        items: (deps.stations?.list() ?? []).map((s) => ({
          id: stationWorkId(s.id),
          kind: "radio" as const,
          title: s.name,
          subtitle: s.genre ?? "Radio",
          // The art is keyed differently from the item: `st:<id>` is what the art cache will
          // accept as a work id. Null artHash still means a drawn spine, which is what most
          // stations get -- plenty list a 32px favicon or a dead link.
          artId: stationArtId(s.id),
          artHash: s.artHash,
          labelColour: labelColourFor(s.labelColours, theme),
          // The directory's own verdict. Nothing here has been probed from this house.
          unavailable: !s.available,
          starred: false,
        })),
      };
    }

    if (req.params.kind === "podcasts" && deps.podcasts?.enabled()) {
      return {
        kind: "podcasts",
        // Stood in their groups (Comedy, News...), each headed by a bookend carrying its name.
        items: groupOnShelf(deps.podcasts.listShows(), (s) => s.category).map((s) => ("bookend" in s ? s : {
          id: podcastShelfId(s.id),
          kind: "podcasts" as const,
          title: s.title,
          subtitle: s.author ?? "Podcast",
          artId: podcastArtId(s.id),
          artHash: s.artHash,
          labelColour: labelColourFor(s.labelColours, theme),
          unavailable: false,
          starred: false,
          // Where an album shows its star, a show says how many episodes are new.
          ...(s.newCount > 0 ? { badge: `${s.newCount} new` } : {}),
        })),
      };
    }

    return reply.code(404).send({ error: "unknown shelf" });
  });

  app.get<{ Params: { workId: string } }>("/api/album/:workId", async (req, reply) => {
    const album = store.getAlbum(req.params.workId);
    if (!album) return reply.code(404).send({ error: "unknown album" });

    const starredTracks = stars.starredIn(album.workId);
    const tracks = store.listTracks(album.workId).map((t) => ({
      workId: t.workId, title: t.title, artist: t.artist, disc: t.disc, track: t.track,
      durationS: t.durationS, starred: starredTracks.has(t.workId), missing: t.missingSince !== null,
    }));

    return {
      album: {
        workId: album.workId, title: album.title, albumArtist: album.albumArtist,
        year: album.year, trackCount: album.trackCount, durationS: album.durationS,
        artHash: album.artHash,
        labelColour: labelColourFor(album.labelColours, themeOrDefault(readSetting("spine_theme"))),
        starred: starredTracks.size > 0 || stars.isStarred(album.workId),
        missing: album.missingSince !== null,
      },
      tracks,
      starredCount: starredTracks.size,
      albumStarred: stars.isStarred(album.workId),
    };
  });

  // The startup gate. The client holds the wall on its startup screen until this says ready,
  // showing `phase` while it waits. Absent readiness -> ALWAYS_READY, so a server with no
  // warm-up wiring (and every test that builds one) reports ready at once and nothing hangs.
  app.get("/api/ready", async () => (deps.readiness ?? ALWAYS_READY).snapshot());

  // "Artwork is still coming in" on the wall. Cheap on purpose -- the wall polls it -- so it only
  // reads a counter the sync keeps, unlike /api/sync, which asks the index about its scan.
  app.get("/api/art/progress", async () => ({ art: deps.artProgress?.() ?? null }));

  app.get("/api/sync", async () => {
    // Asked on every poll of this route, not cached: the whole point is to be current while
    // an index rebuild is in flight.
    const scan = deps.library?.scanStatus
      ? await deps.library.scanStatus()
      : { scanning: false, count: null };
    const raw = store.getSyncState("last_declined_sync");
    let declined: unknown = null;
    if (raw) {
      try { declined = JSON.parse(raw); } catch { declined = null; }
    }
    return {
      lastSyncAt: store.getSyncState("last_full_sync") ?? null,
      declined,
      scan,
      /** What our own mirror holds right now, so the UI can show the catalogue filling up. */
      albums: (db.prepare("SELECT COUNT(*) AS n FROM albums WHERE missing_since IS NULL")
        .get() as { n: number }).n,
      /** A library added in Settings, its first sync done, the wall not yet opened for it: the
       *  wall opens the Library check for it once, and says so (spec 2026-10-24, review M4). */
      newLibrary: (() => {
        const s = summaryToOpen(db);
        return s ? { sourceId: s.sourceId, label: s.label } : null;
      })(),
    };
  });

  /**
   * A person answering the mass-expiry guard. Consumed by the next sync cycle, which may
   * then stamp missing_since on what upstream no longer reports -- it does not delete
   * anything, and it does not stay on.
   */
  /**
   * Look at the files again, now.
   *
   * Two steps, because they are two different things: the index rescans the filesystem, and
   * then our catalogue reads the index. A share mounted a moment ago is invisible until both
   * have happened, and waiting for the index's own schedule -- fifteen minutes on the Pi --
   * reads as the share not having worked.
   */
  app.post("/api/sync/scan", async (_req, reply) => {
    if (!deps.library?.startScan) {
      return reply.code(503).send({ error: "this library cannot be asked to rescan" });
    }
    try {
      await deps.library.startScan();
    } catch {
      return reply.code(502).send({ error: "the music index could not be reached" });
    }
    // Our own pass runs after, so albums appear without a second press -- but only after the
    // index has read the files. Syncing the moment the scan was asked for read the index before
    // it had seen a single changed tag, so fixes showed up only at the next scheduled sync (the owner,
    // 2026-09-30). The scan takes a moment to report itself, so wait to see it start; repair then
    // waits for it to finish and syncs. A tiny library can finish before the first look, which
    // is why seeing nothing still ends in a sync.
    const { repair, library } = deps;
    if (repair && library.scanStatus) {
      const pollMs = deps.scanStartPollMs ?? 1000;
      const polls = deps.scanStartPolls ?? 15;
      void (async () => {
        for (let i = 0; i < polls; i++) {
          try { if ((await library.scanStatus!()).scanning) break; } catch { break; }
          await new Promise((r) => setTimeout(r, pollMs));
        }
        await repair();
      })().catch((e) => console.error(`scan: sync after scan failed — ${e}`));
    } else {
      deps.requestSync?.();
    }
    return { started: true };
  });

  const hiddenBody = z.object({ hidden: z.boolean() });

  /**
   * Take an album off the shelf, or put it back, without deleting a thing.
   *
   * This is the tool the catalogue lacked: a file that is present but unwanted -- a bad rip, a
   * duplicate, a heap of test fixtures -- could only be removed by removing the file. Hiding
   * leaves the file and the row exactly where they are, survives every re-sync, and is undone
   * by unhiding, nothing else.
   */
  app.post<{ Params: { workId: string } }>("/api/albums/:workId/hidden", async (req, reply) => {
    const parsed = hiddenBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid request" });
    if (!store.setAlbumHidden(req.params.workId, parsed.data.hidden)) {
      return reply.code(404).send({ error: "no such album" });
    }
    return { ok: true };
  });

  app.post<{ Params: { workId: string } }>("/api/tracks/:workId/hidden", async (req, reply) => {
    const parsed = hiddenBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid request" });
    if (!store.setTrackHidden(req.params.workId, parsed.data.hidden)) {
      return reply.code(404).send({ error: "no such track" });
    }
    return { ok: true };
  });

  /** What has been hidden, so it can be restored. The shelf never shows these. */
  app.get("/api/hidden", async () => ({
    albums: store.listHiddenAlbums().map((a) => ({
      workId: a.workId, title: a.title, albumArtist: a.albumArtist,
      artHash: a.artHash, hiddenAt: a.hiddenAt,
    })),
  }));

  app.post("/api/sync/accept-expiry", async () => {
    store.setSyncState(EXPIRY_OVERRIDE_KEY, "1");
    return { ok: true };
  });

}

/**
 * Starring and the wall's settings: the kiosk's, and a paired phone's (registerControlRoutes).
 * The settings route writes only the display allowlist (settings/display.ts).
 */
export function registerStarAndSettingRoutes(app: FastifyInstance, deps: { stars: Stars; db: Database; kioskOnly?: readonly string[] }): void {
  const { stars, db } = deps;
  const kioskOnly = new Set(deps.kioskOnly ?? []);
  app.post("/api/stars", async (req, reply) => {
    const parsed = starBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid star request" });
    stars.set(parsed.data.workId, parsed.data.kind, parsed.data.starred);
    return { ok: true };
  });

  app.get("/api/settings", async () => {
    const rows = db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  });

  app.put<{ Params: { key: string } }>("/api/settings/:key", async (req, reply) => {
    const parsed = settingBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid setting" });

    // The allowlist is the point of this route: a settings table anyone can write arbitrary
    // keys into is a settings table nothing can be assumed about. Keys and values: settings/display.ts.
    if (kioskOnly.has(req.params.key)) return reply.code(403).send({ error: "Set this on the wall" });
    const refused = refuseDisplaySetting(req.params.key, parsed.data.value);
    if (refused !== null) return reply.code(400).send({ error: refused });

    writeSetting(db, req.params.key, parsed.data.value);
    return { ok: true };
  });
}
