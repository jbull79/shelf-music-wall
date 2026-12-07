import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createArtCache } from "../art/cache.js";
import { createCatalogStore } from "../catalog/store.js";
import { createStars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { buildServer } from "../index.js";
import type { LibraryProvider } from "../library/types.js";

let dir: string; let db: Database; let app: ReturnType<typeof buildServer>;
let store: ReturnType<typeof createCatalogStore>;

const library: LibraryProvider = {
  async *listAlbums() {}, getAlbum: async () => { throw new Error("unused"); },
  streamUrl: () => "", artUrl: () => "", fetchArt: async () => Buffer.alloc(0),
  health: async () => ({ ok: true }),
};

function album(workId: string, albumArtist: string, title: string, year: number | null) {
  store.upsertAlbum({
    workId, albumArtist, title, year, trackCount: 1, durationS: 100, upstreamId: workId,
    artHash: null, sourceId: 1, missingSince: null,
  });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-artist-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  store = createCatalogStore(db);
  app = buildServer({
    store, db, stars: createStars(db),
    artCache: createArtCache({ dir: join(dir, "art"), library }),
  });
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

const ids = async (name: string) =>
  ((await app.inject({ url: `/api/artist?name=${encodeURIComponent(name)}` })).json()
    .albums as { workId: string }[]).map((a) => a.workId);

describe("GET /api/artist", () => {
  it("lists every album by exactly that artist", async () => {
    for (let i = 0; i < 70; i++) album(`va${i}`, "Various Artists", `Comp ${String(i).padStart(2, "0")}`, 2000);
    album("p1", "Portishead", "Dummy", 1994);
    album("p2", "Portishead", "Third", 2008);
    album("p0", "Portishead", "Portishead", 1997);
    album("tb", "Tribute Band", "Portishead Live Covers", 2010);
    album("q", "Guns N' Roses", "Appetite", 1987);
    album("s", "AC/DC", "Back in Black", 1980);
    album("e", "Beyoncé", "Lemonade", 2016);

    expect(await ids("Various Artists")).toHaveLength(70);
    // Ordered by year, then title; nothing by an artist whose name only contains it.
    expect(await ids("Portishead")).toEqual(["p1", "p0", "p2"]);
    expect(await ids("Guns N' Roses")).toEqual(["q"]);
    expect(await ids("AC/DC")).toEqual(["s"]);
    expect(await ids("Beyoncé")).toEqual(["e"]);
    expect(await ids("Beyonce")).toEqual([]);

    const body = (await app.inject({ url: "/api/artist?name=Beyonc%C3%A9" })).json();
    expect(body.albums[0]).toEqual({
      workId: "e", title: "Lemonade", artist: "Beyoncé", artHash: null, missing: false, degraded: false,
    });
  });

  it("leaves out hidden albums", async () => {
    album("a", "Radiohead", "Kid A", 2000);
    album("b", "Radiohead", "Amnesiac", 2001);
    store.setAlbumHidden("b", true);
    expect(await ids("Radiohead")).toEqual(["a"]);
  });

  it("a blank name is nothing", async () => {
    album("x", "", "Untitled", null);
    expect((await app.inject({ url: "/api/artist" })).json()).toEqual({ albums: [] });
    expect((await app.inject({ url: "/api/artist?name=%20" })).json()).toEqual({ albums: [] });
  });
});
