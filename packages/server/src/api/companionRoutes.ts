import type { FastifyInstance } from "fastify";
import type { Database } from "better-sqlite3";
import { readSetting as readDbSetting } from "../db/settings.js";
import { readDisplaySettings } from "../settings/display.js";
import type { createCatalogStore } from "../catalog/store.js";
import type { Stars } from "../collection/stars.js";
import type { createPlaylists } from "../collection/playlists.js";
import type { createStations } from "../radio/stations.js";
import { playlistContents } from "./playlists.js";
import { stationList } from "./radio.js";
import { searchPayload } from "./search.js";
import { registerPodcastReadRoutes } from "./podcasts.js";
import type { Podcasts } from "../podcasts/store.js";

/** The read-only slice a remote control needs. Deliberately a subset of the kiosk's core routes. */
export interface CompanionReadDeps {
  store: ReturnType<typeof createCatalogStore>;
  stars: Stars;
  db: Database;
  offlineSourceIds?: () => number[];
  playlists?: ReturnType<typeof createPlaylists>;
  stations?: ReturnType<typeof createStations>;
  podcasts?: Podcasts;
}

export function registerCompanionRoutes(app: FastifyInstance, deps: CompanionReadDeps): void {
  const { store, stars, db } = deps;
  const offline = (): Set<number> => new Set(deps.offlineSourceIds?.() ?? []);
  const readSetting = (key: string): string | undefined => readDbSetting(db, key);

  app.get("/api/shelf", async () => {
    const { theme, board } = readDisplaySettings(readSetting);
    const off = offline();
    const starred = stars.starredAlbumIds();
    return {
      theme,
      board,
      albums: store.listAlbums().map((a) => ({
        workId: a.workId, title: a.title, albumArtist: a.albumArtist, year: a.year,
        trackCount: a.trackCount, durationS: a.durationS, artHash: a.artHash,
        starred: starred.has(a.workId),
        missing: a.missingSince !== null,
        degraded: a.sourceId != null && off.has(a.sourceId),
      })),
    };
  });

  app.get("/api/shelves", async () => ({
    shelves: [{ kind: "albums", label: "Albums", count: store.listAlbums().filter((a) => a.missingSince === null).length }],
  }));

  app.get<{ Params: { workId: string } }>("/api/album/:workId", async (req, reply) => {
    const album = store.getAlbum(req.params.workId);
    if (!album) return reply.code(404).send({ error: "unknown album" });
    const starredTracks = stars.starredIn(album.workId);
    return {
      album: {
        workId: album.workId, title: album.title, albumArtist: album.albumArtist,
        year: album.year, trackCount: album.trackCount, durationS: album.durationS, artHash: album.artHash,
        missing: album.missingSince !== null,
      },
      tracks: store.listTracks(album.workId).map((t) => ({
        workId: t.workId, title: t.title, artist: t.artist, disc: t.disc, track: t.track,
        durationS: t.durationS, starred: starredTracks.has(t.workId), missing: t.missingSince !== null,
      })),
      albumStarred: stars.isStarred(album.workId),
    };
  });

  app.get<{ Querystring: { q?: string } }>("/api/search", async (req) =>
    searchPayload(store, offline(), typeof req.query.q === "string" ? req.query.q : ""));

  if (deps.playlists) {
    const playlists = deps.playlists;
    app.get("/api/playlists", async () => ({ playlists: playlists.list() }));
    app.get<{ Params: { id: string } }>("/api/playlists/:id", async (req, reply) =>
      playlistContents({ playlists, store }, Number(req.params.id)) ?? reply.code(404).send({ error: "unknown playlist" }));
  }

  if (deps.stations) {
    const stations = deps.stations;
    app.get("/api/radio/stations", async () => stationList(stations));
  }

  // Browse and play only: subscribing and settings stay on the wall.
  if (deps.podcasts) registerPodcastReadRoutes(app, deps.podcasts);
}
