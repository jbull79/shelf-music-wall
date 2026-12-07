import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createCatalogStore } from "./store.js";
import { rehashWorkIds, type RecomputeWorkId } from "./rehashWorkIds.js";

let dir: string; let db: Database;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-rehash-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

/**
 * A deliberately different "algorithm generation" from the real one in workId.ts,
 * used to prove the migration recomputes from stored fields rather than editing
 * workId.ts to test itself. Prefixed "z2:" (never "h1:"/"h2:"/"mb:") so a test can
 * assert the new form was actually produced.
 */
function altAlgorithm(prefix = "z2"): RecomputeWorkId {
  return (input) => {
    if (input.mbid) return `mb:${input.mbid}`;
    if (input.kind === "album") return `${prefix}:album:${input.albumArtist.toLowerCase()}:${input.album.toLowerCase()}`;
    return `${prefix}:track:${input.albumArtist.toLowerCase()}:${input.album.toLowerCase()}:${input.disc}:${input.track}:${input.title.toLowerCase()}`;
  };
}

/** Same shape as altAlgorithm, but collapses every album by an artist to one id --
 *  used to force a deliberate collision so the merge path is exercised. */
function collidingAlbumAlgorithm(): RecomputeWorkId {
  return (input) => {
    if (input.mbid) return `mb:${input.mbid}`;
    if (input.kind === "album") return `z2:album:${input.albumArtist.toLowerCase()}`; // title dropped on purpose
    return `z2:track:${input.albumArtist.toLowerCase()}:${input.album.toLowerCase()}:${input.disc}:${input.track}:${input.title.toLowerCase()}`;
  };
}

function seedAlbum(db: Database, workId: string, albumArtist: string, title: string) {
  const store = createCatalogStore(db);
  store.upsertAlbumWithTracks(
    { workId, albumArtist, title, year: 2007, trackCount: 2, durationS: 400, upstreamId: `u-${workId}`,
      artHash: null, sourceId: 1, missingSince: null },
    [
      { workId: `${workId}-t1`, albumWorkId: workId, title: "Track One", artist: albumArtist,
        disc: 1, track: 1, durationS: 200, upstreamId: `s-${workId}-1`, missingSince: null },
      { workId: `${workId}-t2`, albumWorkId: workId, title: "Track Two", artist: albumArtist,
        disc: 1, track: 2, durationS: 200, upstreamId: `s-${workId}-2`, missingSince: null },
    ],
  );
  return store;
}

describe("rehashWorkIds", () => {
  it("carries every star, playlist entry and queue entry across to the new ids", () => {
    // The headline test: seed a real album with tracks, star two tracks, add one to
    // a playlist, queue one, log a play -- then rehash under a different algorithm
    // and confirm every one of those rows still points at the same music, just
    // under its new id. This must genuinely fail if the migration misses a table.
    seedAlbum(db, "h1:album-a", "Radiohead", "In Rainbows");
    const track1 = "h1:album-a-t1";
    const track2 = "h1:album-a-t2";

    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(track1);
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(track2);
    db.prepare("INSERT INTO playlists (id, name) VALUES (1, 'Faves')").run();
    db.prepare("INSERT INTO playlist_items (playlist_id, position, work_id, kind) VALUES (1, 0, ?, 'track')").run(track1);
    db.prepare("INSERT INTO queue (position, work_id, source) VALUES (0, ?, 'user')").run(track2);
    db.prepare("INSERT INTO play_history (id, work_id, sink, completed) VALUES (1, ?, 'browser', 1)").run(track1);

    const report = rehashWorkIds(db, altAlgorithm());

    const newAlbumId = "z2:album:radiohead:in rainbows";
    const newTrack1 = "z2:track:radiohead:in rainbows:1:1:track one";
    const newTrack2 = "z2:track:radiohead:in rainbows:1:2:track two";

    const store = createCatalogStore(db);
    expect(store.getAlbum(newAlbumId)).toBeDefined();
    expect(store.getAlbum("h1:album-a")).toBeUndefined();
    const tracks = store.listTracks(newAlbumId);
    expect(tracks.map((t) => t.workId).sort()).toEqual([newTrack1, newTrack2].sort());

    const stars = db.prepare("SELECT work_id FROM stars ORDER BY work_id").all() as { work_id: string }[];
    expect(stars.map((s) => s.work_id).sort()).toEqual([newTrack1, newTrack2].sort());

    const playlistItem = db.prepare("SELECT work_id FROM playlist_items WHERE playlist_id = 1 AND position = 0").get() as { work_id: string };
    expect(playlistItem.work_id).toBe(newTrack1);

    const queueItem = db.prepare("SELECT work_id FROM queue WHERE position = 0").get() as { work_id: string };
    expect(queueItem.work_id).toBe(newTrack2);

    const historyItem = db.prepare("SELECT work_id FROM play_history WHERE id = 1").get() as { work_id: string };
    expect(historyItem.work_id).toBe(newTrack1);

    expect(report.albumsExamined).toBe(1);
    expect(report.tracksExamined).toBe(2);
    expect(report.starsExamined).toBe(2);
    expect(report.playlistItemsExamined).toBe(1);
    expect(report.queueExamined).toBe(1);
    expect(report.playHistoryExamined).toBe(1);
    expect(report.idsChanged).toBeGreaterThan(0);
    expect(report.couldNotRecompute).toEqual([]);
  });

  it("runs in a single transaction: an error part-way leaves the database exactly as it was", () => {
    seedAlbum(db, "h1:album-a", "Radiohead", "In Rainbows");
    seedAlbum(db, "h1:album-b", "Poison", "Look What the Cat Dragged In");
    db.prepare("INSERT INTO stars (work_id, kind) VALUES ('h1:album-a-t1', 'track')").run();

    const before = {
      albums: db.prepare("SELECT * FROM albums ORDER BY work_id").all(),
      tracks: db.prepare("SELECT * FROM tracks ORDER BY work_id").all(),
      stars: db.prepare("SELECT * FROM stars ORDER BY work_id").all(),
    };

    const explodingAlgorithm: RecomputeWorkId = (input) => {
      if (input.albumArtist === "Poison") throw new Error("boom: cannot recompute this one");
      return altAlgorithm()(input);
    };

    expect(() => rehashWorkIds(db, explodingAlgorithm)).toThrow(/boom/);

    const after = {
      albums: db.prepare("SELECT * FROM albums ORDER BY work_id").all(),
      tracks: db.prepare("SELECT * FROM tracks ORDER BY work_id").all(),
      stars: db.prepare("SELECT * FROM stars ORDER BY work_id").all(),
    };
    expect(after).toEqual(before);
  });

  it("rolls back a write that already landed earlier in the same call, not just later ones", () => {
    // The test above shows recompute() throwing aborts before any write happens at
    // all -- true, but not proof the transaction itself rolls back a write that
    // already landed. This one forces that: two albums, Radiohead (seeded, and
    // therefore read back and processed, first) recomputes fine and its tracks get
    // renamed -- a real write lands -- before Poison's album recomputes to a
    // malformed id that better-sqlite3 rejects at bind time when reparenting
    // Poison's own tracks. That is a genuine mid-transaction SQL failure, arriving
    // strictly after Radiohead's tracks were already successfully rewritten.
    seedAlbum(db, "h1:album-a", "Radiohead", "In Rainbows");
    seedAlbum(db, "h1:album-b", "Poison", "Look What the Cat Dragged In");

    const before = {
      albums: db.prepare("SELECT * FROM albums ORDER BY work_id").all(),
      tracks: db.prepare("SELECT * FROM tracks ORDER BY work_id").all(),
    };

    const malformedAlgorithm: RecomputeWorkId = (input) => {
      if (input.kind === "album" && input.albumArtist === "Poison") {
        // Not a valid id: simulates a buggy recompute implementation producing
        // something better-sqlite3's bind step rejects. Poison's tracks still
        // recompute to valid ids below, so it is the reparenting of those tracks
        // onto this malformed album id that trips the bind error, mid-transaction,
        // after Radiohead's tracks already landed a successful rename.
        return undefined as unknown as string;
      }
      return altAlgorithm()(input);
    };

    expect(() => rehashWorkIds(db, malformedAlgorithm)).toThrow();

    const after = {
      albums: db.prepare("SELECT * FROM albums ORDER BY work_id").all(),
      tracks: db.prepare("SELECT * FROM tracks ORDER BY work_id").all(),
    };
    expect(after).toEqual(before);
    // Specifically: Radiohead's tracks, which did get a successful UPDATE before
    // the failure, are not left renamed -- the whole transaction rolled back.
    const store = createCatalogStore(db);
    expect(store.getAlbum("h1:album-a")).toBeDefined();
    expect(store.listTracks("h1:album-a").map((t) => t.workId).sort())
      .toEqual(["h1:album-a-t1", "h1:album-a-t2"]);
    expect(store.getAlbum("z2:album:radiohead:in rainbows")).toBeUndefined();
  });

  it("merges a collision deterministically without losing a star", () => {
    // Two distinct albums by the same artist; the injected algorithm deliberately
    // drops the album title, so both collide onto one new id. Neither star may be
    // silently dropped -- the migration must keep exactly one and both must still
    // resolve to real, playable music afterwards.
    seedAlbum(db, "h1:album-a", "Poison", "Look What the Cat Dragged In");
    seedAlbum(db, "h1:album-b", "Poison", "Open Up and Say... Ahh!");
    db.prepare("INSERT INTO stars (work_id, kind) VALUES ('h1:album-a', 'album')").run();
    db.prepare("INSERT INTO stars (work_id, kind) VALUES ('h1:album-b', 'album')").run();

    const report = rehashWorkIds(db, collidingAlbumAlgorithm());

    const store = createCatalogStore(db);
    const survivingAlbums = store.listAlbums();
    expect(survivingAlbums).toHaveLength(1);
    const survivorId = survivingAlbums[0]!.workId;
    expect(survivorId).toBe("z2:album:poison");

    // Every track that used to belong to either old album now belongs to the one
    // surviving album, and there are still tracks (nothing silently vanished).
    const tracks = store.listTracks(survivorId);
    expect(tracks.length).toBeGreaterThan(0);
    for (const t of tracks) expect(t.albumWorkId).toBe(survivorId);

    // Exactly one star remains, and it points at real, still-playable music.
    const stars = db.prepare("SELECT work_id FROM stars").all() as { work_id: string }[];
    expect(stars).toHaveLength(1);
    expect(stars[0]!.work_id).toBe(survivorId);
    expect(store.getAlbum(survivorId)).toBeDefined();

    expect(report.albumsMerged).toBe(1);
    expect(report.starsMerged).toBe(1);
  });

  it("reports a row it could not recompute instead of crashing or silently dropping it", () => {
    seedAlbum(db, "h1:album-a", "Radiohead", "In Rainbows");
    // Deliberately corrupt: a track whose album_work_id points at nothing. Only
    // reachable by going around the schema's own FK constraint, exactly as real
    // pre-existing data corruption would arrive already past that guard.
    db.pragma("foreign_keys = OFF");
    db.prepare(`
      INSERT INTO tracks (work_id, album_work_id, title, artist, disc_no, track_no, duration_s)
      VALUES ('h1:orphan-track', 'h1:does-not-exist', 'Orphan', 'Nobody', 1, 1, 100)
    `).run();
    db.pragma("foreign_keys = ON");

    const report = rehashWorkIds(db, altAlgorithm());

    expect(report.couldNotRecompute).toHaveLength(1);
    expect(report.couldNotRecompute[0]).toMatchObject({ table: "tracks", workId: "h1:orphan-track" });

    // The orphan is left exactly as it was -- not deleted, not silently renamed.
    const orphan = db.prepare("SELECT work_id, album_work_id FROM tracks WHERE work_id = 'h1:orphan-track'").get();
    expect(orphan).toEqual({ work_id: "h1:orphan-track", album_work_id: "h1:does-not-exist" });

    // Meanwhile the healthy album/track still gets migrated normally.
    const store = createCatalogStore(db);
    expect(store.getAlbum("z2:album:radiohead:in rainbows")).toBeDefined();
  });

  it("preserves mb: ids untouched by the hash algorithm change", () => {
    const store = createCatalogStore(db);
    store.upsertAlbumWithTracks(
      { workId: "mb:release-123", albumArtist: "Radiohead", title: "In Rainbows", year: 2007,
        trackCount: 1, durationS: 200, upstreamId: "u1", artHash: null, sourceId: 1, missingSince: null,
        mbid: "release-123" },
      [{ workId: "mb:track-456", albumWorkId: "mb:release-123", title: "Nude", artist: "Radiohead",
         disc: 1, track: 1, durationS: 200, upstreamId: "s1", missingSince: null, mbid: "track-456" }],
    );

    const report = rehashWorkIds(db, altAlgorithm());

    expect(store.getAlbum("mb:release-123")).toBeDefined();
    expect(store.listTracks("mb:release-123")[0]!.workId).toBe("mb:track-456");
    expect(report.idsChanged).toBe(0);
  });
  it("reports a star, playlist entry, queue entry or history row it cannot recompute", () => {
    // None of these four tables carries a foreign key, so a row can outlive the album or
    // track it names. Such a row keeps its old id -- guessing would be worse -- but it must
    // be reported, or an operator has no way to know part of the database is still on the
    // previous generation.
    db.prepare("INSERT INTO stars (work_id, kind) VALUES ('h1:ghost','track')").run();
    db.prepare("INSERT INTO playlists (name) VALUES ('Mix')").run();
    db.prepare(
      "INSERT INTO playlist_items (playlist_id, position, work_id, kind) VALUES (1,0,'h1:ghost','track')",
    ).run();
    db.prepare("INSERT INTO queue (position, work_id, source) VALUES (0,'h1:ghost','player')").run();
    db.prepare("INSERT INTO play_history (work_id, sink) VALUES ('h1:ghost','browser')").run();

    const report = rehashWorkIds(db, (input) =>
      input.kind === "album" ? "h2:alb" : `h2:t${input.track}`);

    const tables = report.couldNotRecompute.map((r) => r.table).sort();
    expect(tables).toEqual(["play_history", "playlist_items", "queue", "stars"]);
    for (const row of report.couldNotRecompute) {
      expect(row.workId).toBe("h1:ghost");
      expect(row.reason).toBeTruthy();
    }

    // The rows are left intact on their old id, not dropped.
    expect(db.prepare("SELECT work_id FROM stars").get()).toEqual({ work_id: "h1:ghost" });
    expect(db.prepare("SELECT work_id FROM queue").get()).toEqual({ work_id: "h1:ghost" });
  });

});
