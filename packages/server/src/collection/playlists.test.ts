import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createCatalogStore } from "../catalog/store.js";
import { createPlaylists } from "./playlists.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-pl-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

describe("playlists", () => {
  it("creates and lists a playlist with an item count", () => {
    const p = createPlaylists(db);
    const made = p.create("Sunday morning");
    expect(made).toMatchObject({ name: "Sunday morning", itemCount: 0 });
    expect(p.list()).toHaveLength(1);
  });

  it("rejects a duplicate name", () => {
    const p = createPlaylists(db);
    p.create("Kitchen loud");
    expect(() => p.create("Kitchen loud")).toThrow(/already exists/i);
  });

  it("covers the first distinct sleeves with art, in order, a track borrowing its album's", () => {
    const store = createCatalogStore(db);
    const base = {
      albumArtist: "X", title: "Y", year: 2020, trackCount: 1, durationS: 100,
      upstreamId: "u", sourceId: 1, missingSince: null,
    };
    store.upsertAlbum({ ...base, workId: "h1:al1", artHash: "hash1" });
    store.upsertAlbum({ ...base, workId: "h1:al2", artHash: "hash2" });
    store.upsertAlbum({ ...base, workId: "h1:al3", artHash: null }); // no art -> skipped
    store.upsertTrack({
      workId: "h1:t1", albumWorkId: "h1:al1", title: "t", artist: "X", disc: 1, track: 1,
      durationS: 100, upstreamId: "s1", missingSince: null,
    });

    const p = createPlaylists(db);
    const pl = p.create("Mix");
    p.addItems(pl.id, [
      { workId: "h1:al2", kind: "album" },
      { workId: "h1:t1", kind: "track" }, // borrows al1's cover
      { workId: "h1:al3", kind: "album" }, // art-less, left out
    ]);

    expect(p.covers(pl.id, 4).map((c) => c.workId)).toEqual(["h1:al2", "h1:al1"]);
    expect(p.covers(pl.id, 1).map((c) => c.workId)).toEqual(["h1:al2"]);
  });

  it("appends items and keeps positions contiguous", () => {
    const p = createPlaylists(db);
    const pl = p.create("Mix");
    p.addItems(pl.id, [{ workId: "h1:a", kind: "track" }, { workId: "h1:b", kind: "track" }]);
    p.addItems(pl.id, [{ workId: "h1:c", kind: "track" }]);
    expect(p.items(pl.id).map((i) => [i.position, i.workId]))
      .toEqual([[0, "h1:a"], [1, "h1:b"], [2, "h1:c"]]);
    expect(p.list()[0]!.itemCount).toBe(3);
  });

  it("allows the same track twice — a playlist is a sequence, not a set", () => {
    const p = createPlaylists(db);
    const pl = p.create("Mix");
    p.addItems(pl.id, [{ workId: "h1:a", kind: "track" }]);
    p.addItems(pl.id, [{ workId: "h1:a", kind: "track" }]);
    expect(p.items(pl.id)).toHaveLength(2);
  });

  it("removes an item and renumbers the rest", () => {
    const p = createPlaylists(db);
    const pl = p.create("Mix");
    p.addItems(pl.id, [
      { workId: "h1:a", kind: "track" }, { workId: "h1:b", kind: "track" }, { workId: "h1:c", kind: "track" },
    ]);
    p.removeItem(pl.id, 1, "h1:b");
    expect(p.items(pl.id).map((i) => [i.position, i.workId])).toEqual([[0, "h1:a"], [1, "h1:c"]]);
  });

  it("deletes a playlist and its items", () => {
    const p = createPlaylists(db);
    const pl = p.create("Mix");
    p.addItems(pl.id, [{ workId: "h1:a", kind: "track" }]);
    p.remove(pl.id);
    expect(p.list()).toHaveLength(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM playlist_items").get()).toEqual({ n: 0 });
  });

  it("renames a playlist", () => {
    const p = createPlaylists(db);
    const pl = p.create("Mix");
    p.rename(pl.id, "Better mix");
    expect(p.list()[0]!.name).toBe("Better mix");
  });
});
