import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import type { LibraryProvider, UpstreamAlbum, UpstreamTrack } from "../library/types.js";
import { createCorrections } from "./corrections.js";
import { markForMove, moveByFile } from "./moveByFile.js";
import { createCatalogStore } from "./store.js";
import { runSync } from "./sync.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-move-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const lib = (a: UpstreamAlbum, t: UpstreamTrack[]): LibraryProvider => ({
  async *listAlbums() { yield a; },
  async getAlbum() { return { album: a, tracks: t }; },
  streamUrl: (id) => id, artUrl: (id) => id, fetchArt: async () => Buffer.alloc(0), health: async () => ({ ok: true }),
});
const album = (albumArtist: string, mbid: string | null = null): UpstreamAlbum =>
  ({ upstreamId: "al", mbid, albumArtist, title: "Chronicle", year: null, trackCount: 2, durationS: 400, coverArtId: null });
const tr = (id: string, n: number, mbid: string | null = null): UpstreamTrack =>
  ({ upstreamId: id, mbid, title: `Song ${id}`, artist: "CCR", disc: 1, track: n, durationS: 200, path: null, format: "mp3", samplerate: null, bitDepth: null });

const now = "2026-10-23T20:00:00.000Z";
async function world(a: UpstreamAlbum, t: UpstreamTrack[]) {
  const store = createCatalogStore(db); const corrections = createCorrections(db); const library = lib(a, t);
  let current = library;
  const sync = () => runSync({ store, library: current, sourceId: 1, connectedSourceIds: [1], corrections, minObservedFraction: 0 });
  await sync();
  const trackId = (u: string) => (db.prepare("SELECT work_id FROM tracks WHERE upstream_id = ? AND missing_since IS NULL").get(u) as { work_id: string }).work_id;
  const albumId = () => (db.prepare("SELECT work_id FROM albums WHERE missing_since IS NULL").get() as { work_id: string }).work_id;
  return { store, corrections, sync, trackId, albumId, use: (l: LibraryProvider) => { current = l; } };
}
const refs = (id: string) => ["stars", "playlist_items", "queue", "play_history", "lyrics"]
  .reduce((n, t) => n + (db.prepare(`SELECT count(*) n FROM ${t} WHERE work_id = ?`).get(id) as { n: number }).n, 0);

describe("moveByFile", () => {
  it("moves a star, a playlist item, history and lyrics to the new ids and drops the old rows", async () => {
    const w = await world(album("Various Artists"), [tr("u1", 1), tr("u2", 2)]);
    const [t1, al] = [w.trackId("u1"), w.albumId()];
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track'), (?, 'album')").run(t1, al);
    db.prepare("INSERT INTO playlists (id, name) VALUES (1, 'p')").run();
    db.prepare("INSERT INTO playlist_items (playlist_id, position, work_id, kind) VALUES (1, 0, ?, 'track')").run(t1);
    db.prepare("INSERT INTO play_history (work_id, sink) VALUES (?, 'local')").run(t1);
    db.prepare("INSERT INTO lyrics (work_id, found, checked_at) VALUES (?, 1, ?)").run(t1, now);
    w.corrections.add(["u1", "u2"].map((u) => ({ upstreamId: u, field: "albumArtist" as const, value: "CCR", was: "Various Artists", findingId: "singer:x", madeAt: now })));
    markForMove(db, ["u1", "u2"]);
    const r = moveByFile(db, (await w.sync()).seenTracks);
    const [n1, nal] = [w.trackId("u1"), w.albumId()];
    expect(n1).not.toBe(t1);
    expect([refs(n1), refs(nal), refs(t1), refs(al)]).toEqual([4, 1, 0, 0]);
    expect(db.prepare("SELECT count(*) n FROM albums").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT count(*) n FROM tracks").get()).toEqual({ n: 2 });
    expect(r).toMatchObject({ moved: 5, tracksDropped: 2, albumsDropped: 1 });
  });

  it("drops an old song row its own album still holds live (a disc fix changes only song ids)", async () => {
    const w = await world(album("CCR"), [tr("u1", 1), tr("u2", 1)]);
    const t2 = w.trackId("u2");
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(t2);
    w.corrections.add([{ upstreamId: "u2", field: "disc", value: "2", was: "1", findingId: "discs:x", madeAt: now }]);
    markForMove(db, ["u1", "u2"]);
    moveByFile(db, (await w.sync()).seenTracks);
    expect(db.prepare("SELECT upstream_id u, disc_no d FROM tracks ORDER BY upstream_id").all()).toEqual([{ u: "u1", d: 1 }, { u: "u2", d: 2 }]);
    expect(refs(w.trackId("u2"))).toBe(1);
  });

  it("leaves mb: ids alone", async () => {
    const w = await world(album("CCR", "11111111-1111-1111-1111-111111111111"), [tr("u1", 1, "22222222-2222-2222-2222-222222222222"), tr("u2", 1)]);
    const t1 = w.trackId("u1");
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(t1);
    w.corrections.add([{ upstreamId: "u1", field: "disc", value: "2", was: "1", findingId: "discs:x", madeAt: now }]);
    markForMove(db, ["u1", "u2"]);
    const r = moveByFile(db, (await w.sync()).seenTracks);
    expect(w.trackId("u1")).toBe(t1);
    expect(refs(t1)).toBe(1);
    expect(r.moved).toBe(0);
  });

  it("removes the relink proposals a resync made for the old album", async () => {
    const w = await world(album("Various Artists"), [tr("u1", 1), tr("u2", 2)]);
    const al = w.albumId();
    w.corrections.add(["u1", "u2"].map((u) => ({ upstreamId: u, field: "albumArtist" as const, value: "CCR", was: "Various Artists", findingId: "singer:x", madeAt: now })));
    const seen = (await w.sync()).seenTracks;
    db.prepare("INSERT INTO relink_candidates (missing_work_id, candidate_work_id, score) VALUES (?, ?, 0.9)").run(al, w.albumId());
    markForMove(db, ["u1", "u2"]);
    moveByFile(db, seen);
    expect(db.prepare("SELECT count(*) n FROM relink_candidates").get()).toEqual({ n: 0 });
  });

  it("an old album something still points at is kept, missing", async () => {
    const w = await world(album("Various Artists"), [tr("u1", 1), tr("u2", 2)]);
    const al = w.albumId();
    // a song gone from the files long ago, still starred: not the move's to touch
    db.prepare(`INSERT INTO tracks (work_id, album_work_id, title, artist, upstream_id, missing_since)
      VALUES ('h1:old', ?, 'Old', 'CCR', 'u3', '2026-01-01')`).run(al);
    db.prepare("INSERT INTO stars (work_id, kind) VALUES ('h1:old', 'track')").run();
    w.corrections.add(["u1", "u2"].map((u) => ({ upstreamId: u, field: "albumArtist" as const, value: "CCR", was: "Various Artists", findingId: "singer:x", madeAt: now })));
    markForMove(db, ["u1", "u2"]);
    const r = moveByFile(db, (await w.sync()).seenTracks);
    expect((db.prepare("SELECT missing_since m FROM albums WHERE work_id = ?").get(al) as { m: string | null }).m).not.toBeNull();
    expect(r.albumsDropped).toBe(0);
  });

  it("never touches a file no fix changed, nor the row the sync produced (final review C1)", async () => {
    // u9 was track 1, then retagged to 2 at the source: its old row is an ordinary leftover copy
    const a = album("CCR");
    const w = await world(a, [tr("u1", 1), tr("u9", 1)]);
    w.use(lib(a, [tr("u1", 1), tr("u9", 2)]));
    await w.sync();
    const rows = () => db.prepare("SELECT work_id, track_no n FROM tracks WHERE upstream_id = 'u9' ORDER BY track_no").all() as { work_id: string; n: number }[];
    const [, real] = rows();
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(real!.work_id);
    // a fix elsewhere on the album: u1 only
    markForMove(db, ["u1"]);
    const r = moveByFile(db, (await w.sync()).seenTracks);
    expect(r).toMatchObject({ moved: 0, tracksDropped: 0 });
    expect(rows()).toHaveLength(2);
    expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: real!.work_id }]);
  });

  it("a marked file's leftover rows go to the row the sync produced, never the other way", async () => {
    const a = album("CCR");
    const w = await world(a, [tr("u1", 1), tr("u9", 1)]);
    w.use(lib(a, [tr("u1", 1), tr("u9", 2)]));
    const seen = (await w.sync()).seenTracks;
    const real = (db.prepare("SELECT work_id FROM tracks WHERE upstream_id = 'u9' AND track_no = 2").get() as { work_id: string }).work_id;
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(real);
    markForMove(db, ["u9"]);
    const r = moveByFile(db, seen);
    expect(r.tracksDropped).toBe(1);
    expect(db.prepare("SELECT work_id FROM tracks WHERE upstream_id = 'u9'").all()).toEqual([{ work_id: real }]);
    expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: real }]);
  });

  it("a marked file the sync did not read waits for the next sync (survives a restart)", async () => {
    const w = await world(album("Various Artists"), [tr("u1", 1), tr("u2", 2)]);
    const al = w.albumId();
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'album')").run(al);
    w.corrections.add(["u1", "u2"].map((u) => ({ upstreamId: u, field: "albumArtist" as const, value: "CCR", was: "Various Artists", findingId: "singer:x", madeAt: now })));
    markForMove(db, ["u1", "u2"]);
    expect(moveByFile(db, new Set()).moved).toBe(0);
    // a later sync (after a restart: nothing held in memory) finishes it
    moveByFile(db, (await w.sync()).seenTracks);
    expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: w.albumId() }]);
    expect(db.prepare("SELECT count(*) n FROM library_moves").get()).toEqual({ n: 0 });
  });
});
