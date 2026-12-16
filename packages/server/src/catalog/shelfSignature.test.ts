import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createCatalogStore } from "./store.js";
import { shelfSignature, watchShelves } from "./shelfSignature.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-sig-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const album = (workId: string, title = "The Greatest Showman") => ({
  workId, albumArtist: "Various Artists", title, year: 2017, trackCount: 11, durationS: 2391, upstreamId: `u-${workId}`,
  artHash: null, sourceId: 1, missingSince: null,
});

// 2026-12-11: a sync gave The Greatest Showman a new id; the wall, told nothing, kept the old one,
// and search (which asks the server) found an album the wall could not travel to.
describe("what the shelves show, as one value", () => {
  it("is the same when nothing the shelves show has changed", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album("h1:a"));
    expect(shelfSignature(db)).toBe(shelfSignature(db));
  });

  it("changes when an album's id changes", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album("h1:old"));
    const before = shelfSignature(db);
    db.prepare("DELETE FROM albums WHERE work_id = 'h1:old'").run();
    s.upsertAlbum(album("h1:new"));
    expect(shelfSignature(db)).not.toBe(before);
  });

  it("changes when an album is renamed, gains songs, is hidden or goes missing", () => {
    const s = createCatalogStore(db);
    const fresh = () => { db.prepare("DELETE FROM albums").run(); s.upsertAlbum(album("h1:a")); return shelfSignature(db); };
    const base = fresh();
    s.upsertAlbum(album("h1:a", "The Greatest Showman (Reimagined)"));
    expect(shelfSignature(db)).not.toBe(base);
    expect(fresh()).toBe(base);
    db.prepare("UPDATE albums SET track_count = 12 WHERE work_id = 'h1:a'").run();
    expect(shelfSignature(db)).not.toBe(base);
    fresh();
    s.setAlbumHidden("h1:a", true);
    expect(shelfSignature(db)).not.toBe(base);
    fresh();
    db.prepare("UPDATE albums SET missing_since = '2026-12-11' WHERE work_id = 'h1:a'").run();
    expect(shelfSignature(db)).not.toBe(base);
  });
});

describe("telling the walls after a sync", () => {
  it("tells them once when the shelves changed, and not when they did not", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album("h1:old"));
    let told = 0;
    const afterSync = watchShelves(db, () => { told++; });
    afterSync();
    expect(told).toBe(0);
    db.prepare("DELETE FROM albums WHERE work_id = 'h1:old'").run();
    s.upsertAlbum(album("h1:new"));
    afterSync();
    expect(told).toBe(1);
    afterSync();
    expect(told).toBe(1);
  });
});
