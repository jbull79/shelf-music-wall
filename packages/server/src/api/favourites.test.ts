import { createPlaylists } from "../collection/playlists.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createArtCache } from "../art/cache.js";
import { createCatalogStore } from "../catalog/store.js";
import { createStars, type Stars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { buildServer } from "../index.js";
import type { LibraryProvider } from "../library/types.js";
import { favouritesSection } from "./favourites.js";

describe("favouritesSection", () => {
  it("is empty when nothing is starred", () => {
    expect(favouritesSection([], 0)).toEqual([]);
  });

  it("puts a bookend before the albums and another before the songs spine", () => {
    const items = favouritesSection([{ id: "h1:a" }, { id: "h1:b" }], 12);
    expect(items.map((i) => i.id)).toEqual(["bookend:albums", "h1:a", "h1:b", "bookend:songs", "favourites:"]);
    const songs = items[4] as { title: string; subtitle: string; kind: string; artHash: null };
    expect(songs).toMatchObject({ title: "Starred songs", subtitle: "12 songs", kind: "playlists", artHash: null });
    expect(items[0]).toMatchObject({ bookend: true, kind: "playlists", title: "", subtitle: "" });
  });

  it("drops a section and its bookend when that section is empty", () => {
    expect(favouritesSection([{ id: "h1:a" }], 0).map((i) => i.id)).toEqual(["bookend:albums", "h1:a"]);
    expect(favouritesSection([], 1).map((i) => i.id)).toEqual(["bookend:songs", "favourites:"]);
    expect((favouritesSection([], 1)[1] as { subtitle: string }).subtitle).toBe("1 song");
  });
});

let dir: string; let db: Database; let app: ReturnType<typeof buildServer>; let stars: Stars;
let store: ReturnType<typeof createCatalogStore>;

const library: LibraryProvider = {
  async *listAlbums() {}, getAlbum: async () => { throw new Error("unused"); },
  streamUrl: () => "", artUrl: () => "",
  fetchArt: async () =>
    sharp({ create: { width: 600, height: 600, channels: 3, background: { r: 20, g: 90, b: 60 } } }).jpeg().toBuffer(),
  health: async () => ({ ok: true }),
};

const albumRow = (workId: string, albumArtist: string, title: string) => ({
  workId, albumArtist, title, year: 2000, trackCount: 2, durationS: 400, upstreamId: `u-${workId}`,
  artHash: null, sourceId: 1, missingSince: null,
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-fav-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  store = createCatalogStore(db);
  store.upsertAlbum(albumRow("h1:b", "Adele", "25"));
  store.upsertAlbum(albumRow("h1:a", "ABBA", "Gold"));
  for (const [albumId, n] of [["h1:a", 1], ["h1:a", 2], ["h1:b", 1]] as const) {
    store.upsertTrack({
      workId: `${albumId}:t${n}`, albumWorkId: albumId, title: `${albumId} ${n}`, artist: "X",
      disc: 1, track: n, durationS: 200, upstreamId: `s-${albumId}-${n}`, missingSince: null,
    });
  }
  stars = createStars(db);
  app = buildServer({ store, db, stars, artCache: createArtCache({ dir: join(dir, "art"), library }) });
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

const playlistIds = async (): Promise<string[]> =>
  ((await app.inject({ url: "/api/shelves/playlists" })).json() as { items: { id: string }[] }).items.map((i) => i.id);

describe("GET /api/shelves/playlists spines", () => {
  it("are plain colours, no cover mosaic (the owner 2026-11-05: too busy to read)", async () => {
    store.upsertAlbum({ ...albumRow("h1:a", "ABBA", "Gold"), artHash: "ab" });
    const playlists = createPlaylists(db);
    const p = playlists.create("Mix");
    playlists.addItems(p.id, [{ workId: "h1:a", kind: "album" }]);
    await app.close();
    app = buildServer({ store, db, stars, playlists, artCache: createArtCache({ dir: join(dir, "art"), library }) });
    const items = ((await app.inject({ url: "/api/shelves/playlists" })).json() as { items: { id: string; covers: unknown[]; artHash: unknown }[] }).items;
    expect(items[0]).toMatchObject({ id: `playlist:${p.id}`, covers: [], artHash: null });
  });
});

describe("GET /api/shelves/playlists with favourites", () => {
  it("is unchanged when nothing is starred", async () => {
    expect(await playlistIds()).toEqual([]);
  });

  it("appends starred albums (albums-shelf order) and the starred-songs spine behind bookends", async () => {
    stars.set("h1:b", "album", true);
    stars.set("h1:a", "album", true);
    stars.set("h1:a:t2", "track", true);
    expect(await playlistIds()).toEqual(["bookend:albums", "h1:a", "h1:b", "bookend:songs", "favourites:"]);
    const items = ((await app.inject({ url: "/api/shelves/playlists" })).json() as
      { items: { id: string; kind: string; starred: boolean; subtitle: string }[] }).items;
    expect(items[1]).toMatchObject({ kind: "albums", starred: true, subtitle: "ABBA" });
    expect(items[4]).toMatchObject({ subtitle: "1 song" });
  });

  it("an album holding a starred song is not a starred album", async () => {
    stars.set("h1:b:t1", "track", true);
    expect(await playlistIds()).toEqual(["bookend:songs", "favourites:"]);
  });
});

describe("GET /api/album/:workId albumStarred", () => {
  it("is false when only a song is starred, true when the album itself is starred", async () => {
    stars.set("h1:a:t1", "track", true);
    const before = (await app.inject({ url: "/api/album/h1:a" })).json() as { albumStarred: boolean };
    expect(before.albumStarred).toBe(false);

    stars.set("h1:a", "album", true);
    const after = (await app.inject({ url: "/api/album/h1:a" })).json() as { albumStarred: boolean };
    expect(after.albumStarred).toBe(true);
  });
});

describe("GET /api/favourites/songs", () => {
  it("lists starred songs in album artist, album, track order", async () => {
    stars.set("h1:b:t1", "track", true);
    stars.set("h1:a:t2", "track", true);
    stars.set("h1:a:t1", "track", true);
    const res = await app.inject({ url: "/api/favourites/songs" });
    expect(res.statusCode).toBe(200);
    const { songs } = res.json() as { songs: { workId: string; albumTitle: string; missing: boolean }[] };
    expect(songs.map((s) => s.workId)).toEqual(["h1:a:t1", "h1:a:t2", "h1:b:t1"]);
    expect(songs[0]).toMatchObject({ albumTitle: "Gold", missing: false });
  });

  it("marks a starred song whose file is gone as missing", async () => {
    stars.set("h1:a:t1", "track", true);
    store.upsertTrack({
      workId: "h1:a:t1", albumWorkId: "h1:a", title: "h1:a 1", artist: "X", disc: 1, track: 1,
      durationS: 200, upstreamId: "s-h1:a-1", missingSince: "2026-09-01T00:00:00Z",
    });
    const { songs } = (await app.inject({ url: "/api/favourites/songs" })).json() as { songs: { missing: boolean }[] };
    expect(songs[0]!.missing).toBe(true);
  });
});

describe("POST /api/top-played/clear", () => {
  it("starts the Top 20 over, and it fills again from the next play", async () => {
    const album = store.listAlbums()[0]!;
    const song = store.listTracks(album.workId)[0]?.workId;
    expect(song, "a song to play").toBeTruthy();
    store.recordPlay(song!, "browser");
    expect((await app.inject({ url: "/api/top-played" })).json().songs.length).toBe(1);
    expect((await app.inject({ method: "POST", url: "/api/top-played/clear" })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/top-played" })).json().songs).toEqual([]);
    store.recordPlay(song!, "browser");
    expect((await app.inject({ url: "/api/top-played" })).json().songs.length).toBe(1);
  });
});
