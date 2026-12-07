import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCatalogStore } from "../catalog/store.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { createPlaylists } from "./playlists.js";
import { MOODS, moodMatches, pickForDay, refreshMoods } from "./moods.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-moods-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

function album(workId: string, genre: string | null, opts: { missing?: boolean } = {}) {
  createCatalogStore(db).upsertAlbum({
    workId, albumArtist: "A", title: workId, year: 2000, trackCount: 1, durationS: 200, upstreamId: workId,
    artHash: null, sourceId: 1, missingSince: opts.missing ? "2026-01-01" : null, genre,
  });
  createCatalogStore(db).upsertTrack({
    workId: `${workId}:t`, albumWorkId: workId, title: "t", artist: "A", disc: 1, track: 1, durationS: 200, upstreamId: `${workId}:t`, missingSince: null,
  });
}

describe("moods", () => {
  it("matches an album's genre by its words, whatever the case", () => {
    const sunday = MOODS.find((m) => m.auto === "sunday")!;
    expect(moodMatches(sunday, "Jazz")).toBe(true);
    expect(moodMatches(sunday, "Singer/Songwriter")).toBe(true);
    expect(moodMatches(sunday, "Chillout")).toBe(true);
    expect(moodMatches(sunday, "Death Metal")).toBe(false);
    expect(moodMatches(sunday, null)).toBe(false);
  });

  it("keeps rock, metal, punk and rap out of the quiet moods (The owner's library: Blues Rock, Folk Rock)", () => {
    const sunday = MOODS.find((m) => m.auto === "sunday")!;
    const late = MOODS.find((m) => m.auto === "late-night")!;
    for (const g of ["Blues Rock", "Folk Rock", "Country Rock", "Folk Punk", "Jazz Rock", "Funk Metal"]) {
      expect(moodMatches(sunday, g), g).toBe(false);
      expect(moodMatches(late, g), g).toBe(false);
    }
    for (const g of ["Ballad", "Americana", "Big Band", "Blues", "Easy Listening"]) expect(moodMatches(sunday, g), g).toBe(true);
    expect(moodMatches(late, "Contemporary R&B")).toBe(true);
    expect(moodMatches(MOODS.find((m) => m.auto === "upbeat")!, "Blues Rock")).toBe(true);
  });

  it("picks the same albums all day and different ones another day", () => {
    const ids = Array.from({ length: 50 }, (_, i) => `a${i}`);
    const today = pickForDay(ids, "sunday", "2026-11-04", 20);
    expect(today).toHaveLength(20);
    expect(new Set(today).size).toBe(20);
    expect(pickForDay(ids, "sunday", "2026-11-04", 20)).toEqual(today);
    expect(pickForDay(ids, "sunday", "2026-11-05", 20)).not.toEqual(today);
    expect(pickForDay(ids.slice(0, 3), "sunday", "2026-11-04", 20).sort()).toEqual(["a0", "a1", "a2"]);
  });

  it("makes a playlist per mood that has albums, Shelf's own, first on the shelf", () => {
    album("h1:jazz", "Jazz");
    album("h1:folk", "Folk");
    album("h1:gone", "Jazz", { missing: true });
    album("h1:metal", "Metal");
    const playlists = createPlaylists(db);
    playlists.create("Aardvark");
    refreshMoods(createCatalogStore(db), playlists, "2026-11-04");
    const list = playlists.list();
    const sunday = list.find((p) => p.auto === "sunday")!;
    expect(sunday.name).toBe("Sunday music");
    expect(playlists.items(sunday.id).map((i) => i.workId).sort()).toEqual(["h1:folk", "h1:jazz"]);
    expect(playlists.items(sunday.id).every((i) => i.kind === "album")).toBe(true);
    expect(list.at(-1)!.name).toBe("Aardvark", "the person's own come after Shelf's");
    expect(list.some((p) => p.auto === "upbeat")).toBe(false, "no albums for it: no playlist");
  });

  it("Recently played follows what was played, and an emptied mood goes away", () => {
    album("h1:jazz", "Jazz");
    const store = createCatalogStore(db);
    const playlists = createPlaylists(db);
    refreshMoods(store, playlists, "2026-11-04");
    expect(playlists.list().some((p) => p.auto === "recent")).toBe(false);
    store.recordPlay("h1:jazz:t", "test");
    refreshMoods(store, playlists, "2026-11-04");
    const recent = playlists.list().find((p) => p.auto === "recent")!;
    expect(recent.name).toBe("Recently played");
    expect(playlists.items(recent.id).map((i) => i.workId)).toEqual(["h1:jazz"]);
    db.prepare("UPDATE albums SET genre = 'Metal'").run();
    refreshMoods(store, playlists, "2026-11-04");
    expect(playlists.list().some((p) => p.auto === "sunday")).toBe(false);
  });

  it("leaves a person's playlist of the same name alone", () => {
    album("h1:jazz", "Jazz");
    const playlists = createPlaylists(db);
    const mine = playlists.create("Sunday music");
    refreshMoods(createCatalogStore(db), playlists, "2026-11-04");
    expect(playlists.items(mine.id)).toEqual([]);
    expect(playlists.list().find((p) => p.auto === "sunday")!.name).toBe("Sunday music (Shelf)");
  });
});
