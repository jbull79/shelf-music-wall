import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createArtCache } from "../art/cache.js";
import { createCatalogStore } from "../catalog/store.js";
import { migrate, openDb, type Database } from "../db/index.js";
import type { LibraryProvider } from "../library/types.js";
import { revertArt } from "./revert.js";
import type { ArtProvider } from "./types.js";
import { upgradeArt } from "./upgrade.js";

let dir: string; let db: Database;
let store: ReturnType<typeof createCatalogStore>;
let artCache: ReturnType<typeof createArtCache>;
let libraryArt: ReturnType<typeof vi.fn>;

const square = async (px: number, shade: number): Promise<Buffer> =>
  sharp({ create: { width: px, height: px, channels: 3, background: { r: shade, g: 40, b: 90 } } })
    .jpeg().toBuffer();

const provider: ArtProvider = {
  name: "test",
  findCandidates: async () => [
    { id: "remote-1", title: "In Rainbows", artist: "Radiohead", trackCount: 10, score: 1 },
  ],
  fetchArt: async () => square(1200, 200),
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-revert-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  store = createCatalogStore(db);

  // The library's own art: small, which is why the album is a candidate at all.
  libraryArt = vi.fn(async () => square(160, 20));
  const library = {
    async *listAlbums() {}, getAlbum: async () => { throw new Error("unused"); },
    streamUrl: () => "", artUrl: () => "", fetchArt: libraryArt, health: async () => ({ ok: true }),
  } as unknown as LibraryProvider;
  artCache = createArtCache({ dir: join(dir, "art"), library });

  store.upsertAlbum({
    workId: "h1:a", albumArtist: "Radiohead", title: "In Rainbows", year: 2007, trackCount: 10,
    durationS: 600, upstreamId: "u1", artHash: null, sourceId: 1, missingSince: null,
  });
  const first = await artCache.ensure("h1:a", "cover-1");
  store.setArtHash("h1:a", first.artHash);
  store.setArtPx("h1:a", first.sourcePx);
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const runUpgrade = () =>
  upgradeArt({ store, artCache, provider, options: { wantPx: 900 } });

describe("reverting a replacement", () => {
  it("puts the library's own artwork back", async () => {
    await runUpgrade();
    expect(store.getAlbum("h1:a")!.artPx).toBe(1200);

    await revertArt({ store, artCache, workId: "h1:a" });

    expect(store.getAlbum("h1:a")!.artPx).toBe(160);
    expect(store.getAlbum("h1:a")!.artSource).toBe("library");
  });

  // The original is never copied anywhere: it lives in the library and is simply fetched
  // again. That is one fewer thing to keep in step, and it cannot rot.
  it("rebuilds from the library rather than from a stored copy", async () => {
    await runUpgrade();
    const before = libraryArt.mock.calls.length;
    await revertArt({ store, artCache, workId: "h1:a" });
    expect(libraryArt.mock.calls.length).toBeGreaterThan(before);
  });

  it("rebuilds the spines too, not just the cover", async () => {
    await runUpgrade();
    await revertArt({ store, artCache, workId: "h1:a" });
    for (const theme of ["slice", "palette", "jewel", "jewelslice"] as const) {
      expect(existsSync(artCache.spinePath("h1:a", theme, "small"))).toBe(true);
    }
  });

  // Without the lock the next run finds the same too-small artwork, makes the same confident
  // match, and puts the same wrong sleeve straight back.
  it("stops the job choosing the same wrong sleeve again", async () => {
    await runUpgrade();
    await revertArt({ store, artCache, workId: "h1:a" });

    const report = await runUpgrade();

    expect(report.considered).toBe(0);
    expect(store.getAlbum("h1:a")!.artPx).toBe(160);
  });

  it("records provenance when it replaces, so the match can be traced", async () => {
    await runUpgrade();
    const album = store.getAlbum("h1:a")!;
    expect(album.artSource).toBe("remote:test:remote-1");
    expect(Date.parse(album.artUpgradedAt!)).not.toBeNaN();
  });

  it("lists what it changed, newest first", async () => {
    await runUpgrade();
    expect(store.listUpgraded().map((a) => a.workId)).toEqual(["h1:a"]);

    await revertArt({ store, artCache, workId: "h1:a" });
    // Reverted albums drop off the review list: there is nothing left to review.
    expect(store.listUpgraded()).toEqual([]);
  });

  it("does nothing for an album that does not exist", async () => {
    expect(await revertArt({ store, artCache, workId: "h1:nope" })).toEqual({ reverted: false });
  });
});
