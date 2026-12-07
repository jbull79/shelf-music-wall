import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createCatalogStore } from "../catalog/store.js";
import { createStars } from "./stars.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-stars-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  const store = createCatalogStore(db);
  store.upsertAlbum({
    workId: "h1:alb", albumArtist: "Radiohead", title: "In Rainbows", year: 2007,
    trackCount: 2, durationS: 400, upstreamId: "u1", artHash: null, sourceId: 1, missingSince: null,
  });
  for (const [i, t] of ["Nude", "Reckoner"].entries()) {
    store.upsertTrack({
      workId: `h1:tr${i}`, albumWorkId: "h1:alb", title: t, artist: "Radiohead",
      disc: 1, track: i + 1, durationS: 200, upstreamId: `s${i}`, missingSince: null,
    });
  }
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

describe("stars", () => {
  it("sets and reads a star", () => {
    const s = createStars(db);
    expect(s.isStarred("h1:tr0")).toBe(false);
    s.set("h1:tr0", "track", true);
    expect(s.isStarred("h1:tr0")).toBe(true);
  });

  it("unsets a star", () => {
    const s = createStars(db);
    s.set("h1:tr0", "track", true);
    s.set("h1:tr0", "track", false);
    expect(s.isStarred("h1:tr0")).toBe(false);
  });

  it("is idempotent when starring twice", () => {
    const s = createStars(db);
    s.set("h1:tr0", "track", true);
    s.set("h1:tr0", "track", true);
    expect(db.prepare("SELECT COUNT(*) AS n FROM stars").get()).toEqual({ n: 1 });
  });

  it("lists the starred tracks of one album", () => {
    const s = createStars(db);
    s.set("h1:tr1", "track", true);
    expect([...s.starredIn("h1:alb")]).toEqual(["h1:tr1"]);
  });

  it("survives the album row being replaced by a resync", () => {
    const s = createStars(db);
    s.set("h1:tr0", "track", true);
    createCatalogStore(db).upsertAlbum({
      workId: "h1:alb", albumArtist: "Radiohead", title: "In Rainbows", year: 2007,
      trackCount: 2, durationS: 400, upstreamId: "u1-new", artHash: null, sourceId: 1, missingSince: null,
    });
    expect(s.isStarred("h1:tr0")).toBe(true);
  });
});
