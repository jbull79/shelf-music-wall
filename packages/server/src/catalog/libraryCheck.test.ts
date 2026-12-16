import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import type { LibraryProvider, UpstreamAlbum, UpstreamTrack } from "../library/types.js";
import { createPlaylists } from "../collection/playlists.js";
import { createStars } from "../collection/stars.js";
import { createPlayerService } from "../player/service.js";
import { recordingSink } from "../sinks/testSink.js";
import { createMutex } from "../syncCycle.js";
import { createAlbumMerges } from "./albumMerges.js";
import { memberSet } from "./albumMembers.js";
import { createCorrections } from "./corrections.js";
import type { KindTrack } from "./libraryKinds.js";
import type { ListEntry, Placement } from "./trackList.js";
import { createLibraryCheck, type CoverOutcome } from "./libraryCheck.js";
import { createCatalogStore } from "./store.js";
import { runSync } from "./sync.js";
import { refreshPlaylistFiles } from "../library/playlistOffer.js";
import { clearEndedEarly, noteEndedEarly } from "../library/cutShort.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-check-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

type Up = { a: UpstreamAlbum; t: UpstreamTrack[] };
function fakeLibrary(albums: Up[]): LibraryProvider {
  return {
    async *listAlbums() { for (const x of albums) yield x.a; },
    async getAlbum(id) {
      const found = albums.find((x) => x.a.upstreamId === id);
      if (!found) throw new Error(`no album ${id}`);
      return { album: found.a, tracks: found.t };
    },
    streamUrl: (id) => `http://nd/stream/${id}`,
    artUrl: (id) => `http://nd/art/${id}`,
    fetchArt: async () => Buffer.alloc(10),
    health: async () => ({ ok: true }),
  };
}
const song = (id: string, title: string, artist: string, n: number, folder = artist): UpstreamTrack => ({
  upstreamId: id, mbid: null, title, artist, disc: 1, track: n, durationS: 200,
  path: `${folder}/Greatest Hits/${n} - ${title}.mp3`, format: "mp3", samplerate: 44100, bitDepth: 16,
});
const gh = (id: string, artist: string, t: UpstreamTrack[], title = "Greatest Hits"): Up => ({
  a: { upstreamId: id, mbid: null, albumArtist: artist, title, year: 2000, trackCount: t.length,
       durationS: 200 * t.length, coverArtId: `art-${id}` },
  t,
});
const RULES = () => new Map([["greatest hits", "Various Artists"]]);

/** A world: the store, the merges, the lock, a sync over whatever `lib` holds, and the check. */
function world(cover: (workId: string) => Promise<CoverOutcome> = async () => "replaced",
  opts: { resync?: "skipped" | "hangs"; onRepoint?: (moves: ReadonlyMap<string, string>) => void;
    place?: (album: { albumArtist: string; title: string; trackCount: number }, tracks: KindTrack[]) => Promise<{ placed: Placement } | { unsure: string }>;
    releaseTitles?: (album: { albumArtist: string; title: string; trackCount: number }) => Promise<{ titles: string[] } | { unsure: string }> } = {}) {
  const store = createCatalogStore(db);
  const corrections = createCorrections(db);
  const merges = createAlbumMerges({ db, store });
  const lock = createMutex();
  let lib: Up[] = [];
  let resyncs = 0;
  const sync = async () => {
    const r = await runSync({ store, library: fakeLibrary(lib), sourceId: 1, connectedSourceIds: [1], mergeRules: merges.rulesMap(), corrections, albumMembers: memberSet(db) });
    merges.retireMergedFragments();
    return r;
  };
  const check = createLibraryCheck({
    db, store, merges, lock,
    resync: async () => {
      // a sync that read nothing (no source, the index down) runs no check; one that hangs is a
      // server that died before it finished
      resyncs++;
      if (opts.resync === "skipped") return;
      if (opts.resync === "hangs") return new Promise<void>(() => {});
      const r = await sync(); check.run({ ...r, connectedSourceIds: [1] });
    },
    findCover: cover,
    corrections,
    place: opts.place ?? (async () => ({ unsure: "no release it was sure of" })),
    releaseTitles: opts.releaseTitles ?? (async () => ({ unsure: "no release it was sure of" })),
    ...(opts.onRepoint ? { onRepoint: opts.onRepoint } : {}),
  });
  return {
    store, merges, lock, check,
    set: (l: Up[]) => { lib = l; },
    syncAndCheck: async () => { const r = await sync(); check.run({ ...r, connectedSourceIds: [1] }); return r; },
    resyncs: () => resyncs,
    sync,
  };
}

const live = (store: ReturnType<typeof createCatalogStore>, artist: string) =>
  store.listAlbums().find((a) => a.missingSince === null && a.albumArtist === artist);
const ids = (w: ReturnType<typeof world>) => w.check.state().findings.map((f) => f.id);

// Shelf-dev, 2026-10-21: Bon Jovi's songs moved to their own album while a lone Tom Petty song
// kept the ruled "Greatest Hits" alive, and the old copies stayed under it.
async function movedCopies(w: ReturnType<typeof world>) {
  w.merges.confirm("Greatest Hits", "Various Artists");
  const petty = gh("tp", "Tom Petty", [song("tp1", "Breakdown", "Tom Petty", 12)]);
  const before = ["Prayer", "Bad Name", "Bed", "Always"].map((t, i) => song(`bj${i}`, t, "Bon Jovi", [2, 5, 7, 9][i]!));
  w.set([petty, gh("bj", "Bon Jovi", before)]);
  await w.syncAndCheck();
  w.set([petty, gh("bj", "Bon Jovi", before.map((t, i) => ({ ...t, track: i + 1 })))]);
  await w.syncAndCheck();
}

// A merge rule that has swallowed an artist's own album, as an old sync left it.
async function swallowedIn(w: ReturnType<typeof world>) {
  w.merges.confirm("Greatest Hits", "Various Artists");
  w.set([
    gh("a", "Cat Stevens", ["Peace Train", "Wild World", "Moonshadow", "Father and Son"].map((t, i) => song(`a${i}`, t, "Cat Stevens", i + 1))),
    gh("b", "Tom Petty", [song("b1", "Free Fallin'", "Tom Petty", 7)]),
  ]);
  await w.syncAndCheck();
  const va = live(w.store, "Various Artists")!.workId;
  const cat = live(w.store, "Cat Stevens")!.workId;
  db.prepare(`INSERT INTO tracks (work_id, album_work_id, mbid, title, artist, disc_no, track_no, duration_s, path, format,
      samplerate, bit_depth, upstream_id, source_id, missing_since)
    SELECT 'h1:old' || work_id, ?, mbid, title, artist, disc_no, track_no, duration_s, path, format, samplerate, bit_depth,
      upstream_id, source_id, NULL FROM tracks WHERE album_work_id = ?`).run(va, cat);
  w.store.recountAlbums([va]);
  await w.syncAndCheck();
}

describe("the library check", () => {
  describe("duplicate copies", () => {
    it("sync no longer removes moved copies: the check finds them instead", async () => {
      const w = world();
      await movedCopies(w);
      const va = live(w.store, "Various Artists")!;
      expect(w.store.listTracks(va.workId).filter((t) => t.missingSince === null)).toHaveLength(5);
      expect(ids(w)).toEqual([`copies:${va.workId}:${live(w.store, "Bon Jovi")!.workId}`]);
    });

    it("finds a file on two albums and names the real copy", async () => {
      const w = world();
      await movedCopies(w);
      const f = w.check.state().findings[0]!;
      expect(f).toMatchObject({ kind: "copies", fixLabel: "Remove copies", ticked: true });
      expect(f.subject).toBe("Bon Jovi – Prayer, and 3 more");
      expect(f.detail).toContain("Greatest Hits · Various Artists");
    });

    it("remove copies deletes every copy, moving a star, a playlist entry and a queue place onto the real songs (C10)", async () => {
      const w = world();
      await movedCopies(w);
      expect(w.check.state().findings[0]!.detail).toContain("moves to the real song");
      const va = live(w.store, "Various Artists")!;
      const bj = () => live(w.store, "Bon Jovi")!.workId;
      const copy = (title: string) => w.store.listTracks(va.workId).find((t) => t.title === title)!.workId;
      const real = (title: string) => w.store.listTracks(bj()).find((t) => t.title === title)!.workId;
      db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(copy("Bed"));
      db.prepare("INSERT INTO playlists (id, name) VALUES (1, 'Mine')").run();
      db.prepare("INSERT INTO playlist_items (playlist_id, position, work_id, kind) VALUES (1, 0, ?, 'track')").run(copy("Prayer"));
      db.prepare("INSERT INTO queue (position, work_id, source) VALUES (0, ?, 'player')").run(copy("Always"));
      await w.check.fix(ids(w));
      expect(w.store.listTracks(va.workId).map((t) => t.title)).toEqual(["Breakdown"]);
      expect(w.store.getAlbum(va.workId)!.trackCount).toBe(1);
      expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: real("Bed") }]);
      expect(db.prepare("SELECT work_id FROM playlist_items").all()).toEqual([{ work_id: real("Prayer") }]);
      expect(db.prepare("SELECT work_id FROM queue").all()).toEqual([{ work_id: real("Always") }]);
      expect(w.check.state().findings).toEqual([]);
      expect(w.check.state().fixed.map((f) => f.kind)).toEqual(["copies"]);
    });
  });

  describe("a merge that is too broad", () => {
    // A merge rule that has swallowed an artist's own album: songs 1 to 4 of Cat Stevens's
    // Greatest Hits filed under Various Artists, as an old sync left them (shelf,
    // 2026-10-21: Bon Jovi's 30). Sync no longer files a whole album under a rule; these are the
    // copies an earlier one left.
    async function swallowed(w: ReturnType<typeof world>) {
      w.merges.confirm("Greatest Hits", "Various Artists");
      w.set([
        gh("a", "Cat Stevens", ["Peace Train", "Wild World", "Moonshadow", "Father and Son"].map((t, i) => song(`a${i}`, t, "Cat Stevens", i + 1))),
        gh("b", "Tom Petty", [song("b1", "Free Fallin'", "Tom Petty", 7)]),
      ]);
      await w.syncAndCheck();
      const va = live(w.store, "Various Artists")!.workId;
      const cat = live(w.store, "Cat Stevens")!.workId;
      db.prepare(`INSERT INTO tracks (work_id, album_work_id, mbid, title, artist, disc_no, track_no, duration_s, path, format,
          samplerate, bit_depth, upstream_id, source_id, missing_since)
        SELECT 'h1:old' || work_id, ?, mbid, title, artist, disc_no, track_no, duration_s, path, format, samplerate, bit_depth,
          upstream_id, source_id, NULL FROM tracks WHERE album_work_id = ?`).run(va, cat);
      w.store.recountAlbums([va]);
      await w.syncAndCheck();
      return { va, cat };
    }

    it("finds a merge rule holding an artist's own album, and not compilations whose songs share numbers", async () => {
      const w = world();
      await swallowed(w);
      w.merges.confirm("Now 42", "Various Artists");
      w.merges.confirm("Billboard Hot 100", "Various Artists");
      w.set([
        ...["Cat Stevens", "Tom Petty"].map((a, i) => gh(`k${i}`, a, i === 0
          ? ["Peace Train", "Wild World", "Moonshadow", "Father and Son"].map((t, n) => song(`a${n}`, t, a, n + 1))
          : [song("b1", "Free Fallin'", a, 7)])),
        // Now 42: discs not told apart, so two songs at 1 and two at 4 -- still one compilation
        ...["Cher", "Emilia", "Boyzone", "Emmie"].map((a, i) => gh(`n${i}`, a, [song(`n${i}`, "Hit", a, i < 2 ? 1 : 4)], "Now 42")),
        // a chart with one artist's songs scattered through it
        gh("pm", "Post Malone", [3, 17, 42, 60, 88].map((n) => song(`pm${n}`, `Song ${n}`, "Post Malone", n)), "Billboard Hot 100"),
      ]);
      await w.syncAndCheck();
      expect(ids(w).filter((i) => i.startsWith("merge:"))).toEqual(["merge:greatest hits"]);
      const f = w.check.state().findings.find((x) => x.kind === "merge")!;
      expect(f).toMatchObject({ subject: "“Greatest Hits” is filed under Various Artists", fixLabel: "Undo the merge" });
      expect(f.detail).toContain("Cat Stevens");
    });

    // Atom Heart Mother came in two pieces, all Pink Floyd's, and was merged under Pink Floyd
    // (the owner, 2026-09-29): an artist's album filed under that artist is the rule doing its job.
    it("does not flag a merge filed under the very artist whose album it holds", async () => {
      const w = world();
      w.merges.confirm("Atom Heart Mother", "Pink Floyd");
      w.set([
        gh("p1", "Pink Floyd", [song("p1", "Atom Heart Mother", "Pink Floyd", 1), song("p2", "If", "Pink Floyd", 2)], "Atom Heart Mother"),
        gh("p2", "Various Artists", [song("p3", "Summer '68", "Pink Floyd", 3), song("p4", "Fat Old Sun", "Pink Floyd", 4), song("p5", "Alan's", "Pink Floyd", 5)], "Atom Heart Mother"),
      ]);
      await w.syncAndCheck();
      expect(live(w.store, "Pink Floyd")).toBeDefined();
      expect(ids(w)).toEqual([]);
    });

    it("undo the merge removes the rule, syncs, and puts the pieces back with their stars, playlist entries, queue places and history", async () => {
      const w = world();
      await swallowed(w);
      const va = live(w.store, "Various Artists")!;
      const t = w.store.listTracks(va.workId);
      const peace = t.find((x) => x.title === "Peace Train")!;
      const free = t.find((x) => x.title === "Free Fallin'")!;
      db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(peace.workId);
      db.prepare("INSERT INTO playlists (id, name) VALUES (1, 'Mine')").run();
      db.prepare("INSERT INTO playlist_items (playlist_id, position, work_id, kind) VALUES (1, 0, ?, 'track')").run(free.workId);
      db.prepare("INSERT INTO queue (position, work_id, source) VALUES (0, ?, 'album')").run(free.workId);
      db.prepare("INSERT INTO play_history (work_id, sink) VALUES (?, 'browser')").run(peace.workId);

      await w.check.fix(["merge:greatest hits"]);

      expect(w.merges.rules()).toEqual([]);
      const cat = live(w.store, "Cat Stevens")!;
      const petty = live(w.store, "Tom Petty")!;
      const catPeace = w.store.listTracks(cat.workId).find((x) => x.title === "Peace Train")!;
      const pettyFree = w.store.listTracks(petty.workId).find((x) => x.title === "Free Fallin'")!;
      expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: catPeace.workId }]);
      expect(db.prepare("SELECT work_id FROM playlist_items").all()).toEqual([{ work_id: pettyFree.workId }]);
      expect(db.prepare("SELECT work_id FROM queue").all()).toEqual([{ work_id: pettyFree.workId }]);
      expect(db.prepare("SELECT work_id FROM play_history").all()).toEqual([{ work_id: catPeace.workId }]);
      // and nothing is left on a greyed ghost album
      expect(w.store.getAlbum(va.workId)).toBeUndefined();
      expect(w.check.state().fixed.map((f) => f.id)).toEqual(["merge:greatest hits"]);
    });

    it("an album star goes to the piece with the most songs on undo", async () => {
      const w = world();
      await swallowed(w);
      const va = live(w.store, "Various Artists")!;
      db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'album')").run(va.workId);
      await w.check.fix(["merge:greatest hits"]);
      expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: live(w.store, "Cat Stevens")!.workId }]);
    });

    it("fix all runs the merge before the copies, and a copies finding made stale by the undo is dropped, not fixed", async () => {
      const w = world();
      await swallowed(w);
      expect(w.check.state().findings.map((f) => f.kind).sort()).toEqual(["copies", "merge"]);

      const order: string[] = [];
      await w.check.fix(ids(w), { onStep: (id) => order.push(id) });

      expect(order[0]).toBe("merge:greatest hits");
      // the undo took the ruled album away, so its copies finding is gone, not "fixed"
      expect(w.check.state().fixed.map((f) => f.kind)).toEqual(["merge"]);
      expect(w.check.state().findings).toEqual([]);
      expect(live(w.store, "Cat Stevens")).toBeDefined();
    });
  });

  describe("borrowed covers", () => {
    async function covers(w: ReturnType<typeof world>) {
      const artists = ["INXS", "Bob Dylan", "Queen", "Bruce Springsteen"];
      const stand = Array.from({ length: 10 }, (_, i) => `Stand In ${i}`);
      w.set([
        ...artists.map((a, i) => gh(`g${i}`, a, [song(`g${i}`, "Hit", a, 1)])),
        ...stand.map((a, i) => gh(`s${i}`, a, [song(`s${i}`, "Song", a, 1)], `Album ${i}`)),
        gh("d1", "Queen", [song("q1", "One", "Queen", 1)], "Live Disc 1"),
        gh("d2", "Queen", [song("q2", "Two", "Queen", 1)], "Live Disc 2"),
        gh("lk", "Locked One", [song("lk", "x", "Locked One", 1)], "Locked"),
        gh("up", "Upgraded One", [song("up", "x", "Upgraded One", 1)], "Upgraded"),
      ]);
      await w.syncAndCheck();
      const byArtist = (a: string, title = "Greatest Hits") =>
        w.store.listAlbums().find((x) => x.albumArtist === a && x.title === title)!.workId;
      for (const a of artists) w.store.setArtHash(byArtist(a), "springsteen");
      for (let i = 0; i < 10; i++) w.store.setArtHash(byArtist(`Stand In ${i}`, `Album ${i}`), "bluerecord");
      w.store.setArtHash(byArtist("Queen", "Live Disc 1"), "queenlive");
      w.store.setArtHash(byArtist("Queen", "Live Disc 2"), "queenlive");
      const lk = byArtist("Locked One", "Locked"); w.store.setArtHash(lk, "springsteen"); w.store.setArtLocked(lk, true);
      const up = byArtist("Upgraded One", "Upgraded"); w.store.setArtHash(up, "springsteen"); w.store.setArtSource(up, "remote:itunes:1", "2026-10-21");
      await w.syncAndCheck();
      return byArtist;
    }

    it("finds a cover shared with 2 to 9 other artists' albums, owner included, but not the stand-in shared by 10 or more, one artist's own discs, a locked one, or an upgraded one", async () => {
      const w = world();
      const byArtist = await covers(w);
      expect(ids(w).sort()).toEqual(["INXS", "Bob Dylan", "Queen", "Bruce Springsteen"].map((a) => `cover:${byArtist(a)}`).sort());
      const inxs = w.check.state().findings.find((f) => f.id === `cover:${byArtist("INXS")}`)!;
      expect(inxs).toMatchObject({ subject: "INXS – Greatest Hits", fixLabel: "Find its cover" });
      expect(inxs.detail).toContain("5 other artists");
    });

    it("find its cover treats the borrowed picture as no art, replaces it when the lookup is sure, and leaves it with the reason when it is not or the network fails", async () => {
      const asked: string[] = [];
      const outcomes: Record<string, CoverOutcome> = {};
      const w = world(async (id) => { asked.push(id); return outcomes[id] ?? "replaced"; });
      const byArtist = await covers(w);
      outcomes[byArtist("Bob Dylan")] = "leftAlone";
      outcomes[byArtist("Queen")] = "failed";
      // what replacing does: the album gets its own cover and an art source
      const inxs = byArtist("INXS");
      await w.check.fix([`cover:${inxs}`, `cover:${byArtist("Bob Dylan")}`, `cover:${byArtist("Queen")}`]);
      expect(asked.sort()).toEqual([inxs, byArtist("Bob Dylan"), byArtist("Queen")].sort());
      const s = w.check.state();
      expect(s.fixed.map((f) => f.id)).toEqual([`cover:${inxs}`]);
      const dylan = s.findings.find((f) => f.id === `cover:${byArtist("Bob Dylan")}`)!;
      const queen = s.findings.find((f) => f.id === `cover:${byArtist("Queen")}`)!;
      expect(dylan).toMatchObject({ ticked: true, error: "The lookup found no cover it was sure of." });
      expect(queen).toMatchObject({ ticked: true, error: "Couldn't reach the artwork services. Try again later." });
    });

    /** Three artists' albums wearing one picture, INXS's tagged with MusicBrainz in its own folder. */
    async function tidyInxs(w: ReturnType<typeof world>) {
      const REL = "6d5e3f1a-0b2c-4d3e-8f9a-1b2c3d4e5f60";
      const tidy = gh("g0", "INXS", [{ ...song("g0", "Hit", "INXS", 1), mbid: "00000000-0000-4000-8000-000000000001" }]);
      w.set([{ ...tidy, a: { ...tidy.a, mbid: REL } },
        ...["Bob Dylan", "Queen"].map((a, i) => gh(`g${i + 1}`, a, [song(`g${i + 1}`, "Hit", a, 1)]))]);
      await w.syncAndCheck();
      const byArtist = (a: string) => w.store.listAlbums().find((x) => x.albumArtist === a)!.workId;
      for (const a of ["INXS", "Bob Dylan", "Queen"]) w.store.setArtHash(byArtist(a), "shared");
      await w.syncAndCheck();
      return byArtist;
    }

    it("a trusted album is never a borrowed cover", async () => {
      const w = world();
      const byArtist = await tidyInxs(w);
      expect(ids(w).sort()).toEqual([`cover:${byArtist("Bob Dylan")}`, `cover:${byArtist("Queen")}`].sort());
    });

    it("state() counts the trusted albums", async () => {
      const w = world();
      await tidyInxs(w);
      expect(w.check.state().trusted).toBe(1);
    });
  });

  describe("findings", () => {
    it("a finding keeps its id and tick across checks, and drops off once it is no longer true", async () => {
      const w = world();
      await movedCopies(w);
      const [id] = ids(w);
      w.check.tick([id!], false);
      await w.syncAndCheck();
      expect(w.check.state().findings).toMatchObject([{ id, ticked: false }]);
      // the copies leave by other means (the old album retired)
      w.merges.reopen("Greatest Hits");
      await w.syncAndCheck();
      expect(w.check.state().findings).toEqual([]);
      expect(w.check.state().fixed).toEqual([]);
    });

    it("a check never writes the catalogue", async () => {
      const w = world();
      await movedCopies(w);
      const snap = () => JSON.stringify([
        db.prepare("SELECT * FROM albums ORDER BY work_id").all(),
        db.prepare("SELECT * FROM tracks ORDER BY work_id").all(),
        db.prepare("SELECT * FROM album_merges ORDER BY title_normalised").all(),
      ]);
      const before = snap();
      w.check.run({ seenTracks: new Set(w.store.listAlbums().flatMap((a) => w.store.listTracks(a.workId).map((t) => t.workId))) });
      expect(snap()).toBe(before);
    });

    it("a sync and a fix never interleave", async () => {
      const w = world();
      await movedCopies(w);
      let release: () => void = () => {};
      const held = w.lock.run(() => new Promise<void>((r) => { release = r; }));
      const fixing = w.check.fix(ids(w));
      await new Promise((r) => setTimeout(r, 20));
      // the sync holds the lock: nothing fixed yet
      expect(w.check.state().fixed).toEqual([]);
      expect(w.check.state().fixing).toBe(ids(w)[0]);
      release();
      await held; await fixing;
      expect(w.check.state().fixed).toHaveLength(1);
    });

    it("fixed findings show for 24 hours", async () => {
      const w = world();
      await movedCopies(w);
      await w.check.fix(ids(w));
      expect(w.check.state().fixed).toHaveLength(1);
      db.prepare("UPDATE library_findings SET fixed_at = ?").run(new Date(Date.now() - 25 * 3600_000).toISOString());
      expect(w.check.state().fixed).toEqual([]);
    });
  });

  describe("review A", () => {
    const four = (artist: string, id: string, title = "Greatest Hits") =>
      gh(id, artist, ["One", "Two", "Three", "Four"].map((t, i) => song(`${id}${i}`, `${artist} ${t}`, artist, i + 1)), title);
    /** A stale copy of `fromAlbum`'s track `n` put on `toAlbum`, as an older sync left it. */
    const staleCopy = (fromAlbum: string, n: number, toAlbum: string, id: string) =>
      db.prepare(`INSERT INTO tracks (work_id, album_work_id, mbid, title, artist, disc_no, track_no, duration_s, path, format,
          samplerate, bit_depth, upstream_id, source_id, missing_since)
        SELECT ?, ?, mbid, title || ' (old tags)', artist, disc_no, track_no, duration_s, path, format, samplerate, bit_depth,
          upstream_id, source_id, NULL FROM tracks WHERE album_work_id = ? AND track_no = ? AND work_id NOT LIKE 'h1:000000%'`).run(id, toAlbum, fromAlbum, n);
    const liveTitles = (w: ReturnType<typeof world>, album: string) =>
      w.store.listTracks(album).filter((t) => t.missingSince === null).map((t) => t.title).sort();

    it("remove copies on one album takes the stale row and keeps the real songs", async () => {
      // a retag inside one album: the old row beside the new, the same file (Review A #1)
      const w = world();
      w.set([four("Cat Stevens", "a")]);
      await w.syncAndCheck();
      const cat = live(w.store, "Cat Stevens")!.workId;
      staleCopy(cat, 1, cat, "h1:0000000000000001");
      await w.syncAndCheck();
      expect(ids(w)).toEqual([`copies:${cat}:${cat}`]);
      expect(w.check.state().findings[0]!.detail).toContain("twice");
      await w.check.fix(ids(w));
      expect(liveTitles(w, cat)).toEqual(["Cat Stevens Four", "Cat Stevens One", "Cat Stevens Three", "Cat Stevens Two"]);
      expect(w.store.getAlbum(cat)!.missingSince).toBeNull();
    });

    it("a swapped pair: fixing one side removes only that side's stale row", async () => {
      const w = world();
      w.set([four("Cat Stevens", "a", "Tea"), four("Tom Petty", "b", "Wildflowers")]);
      await w.syncAndCheck();
      const a = live(w.store, "Cat Stevens")!.workId;
      const b = live(w.store, "Tom Petty")!.workId;
      staleCopy(b, 1, a, "h1:0000000000000002");
      staleCopy(a, 1, b, "h1:0000000000000003");
      await w.syncAndCheck();
      expect(ids(w).sort()).toEqual([`copies:${a}:${b}`, `copies:${b}:${a}`].sort());
      await w.check.fix([`copies:${a}:${b}`]);
      expect(liveTitles(w, a)).toEqual(["Cat Stevens Four", "Cat Stevens One", "Cat Stevens Three", "Cat Stevens Two"]);
      expect(liveTitles(w, b)).toHaveLength(5);
    });

    it("a finding a sync made stale while the fix waited for the lock is not fixed", async () => {
      const w = world();
      w.set([four("Cat Stevens", "a")]);
      await w.syncAndCheck();
      const cat = live(w.store, "Cat Stevens")!.workId;
      staleCopy(cat, 1, cat, "h1:0000000000000004");
      await w.syncAndCheck();
      let release: () => void = () => {};
      const held = w.lock.run(() => new Promise<void>((r) => { release = r; }));
      const fixing = w.check.fix(ids(w));
      await new Promise((r) => setTimeout(r, 20));
      // the sync holding the lock retired the stale row and checked again
      db.prepare("UPDATE tracks SET missing_since = 'x' WHERE work_id = 'h1:0000000000000004'").run();
      await w.syncAndCheck();
      release();
      await held; await fixing;
      expect(w.check.state().fixed).toEqual([]);
      expect(liveTitles(w, cat)).toHaveLength(4);
    });

    it("two fix runs at once are one: each finding is fixed once", async () => {
      const asked: string[] = [];
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => { release = r; });
      const w = world(async (id) => { asked.push(id); await gate; return "replaced"; });
      w.set([four("INXS", "a"), four("Bob Dylan", "b")]);
      await w.syncAndCheck();
      for (const a of ["INXS", "Bob Dylan"]) w.store.setArtHash(live(w.store, a)!.workId, "springsteen");
      await w.syncAndCheck();
      const [x, y] = ids(w);
      const one = w.check.fix([x!]);
      const two = w.check.fix([x!, y!]);
      release();
      await one; await two;
      expect(asked.sort()).toEqual([x!, y!].map((i) => i.slice("cover:".length)).sort());
    });

    it("an undo whose sync could not read the library puts the merge back", async () => {
      const w = world(undefined, { resync: "skipped" });
      await swallowedIn(w);
      const va = live(w.store, "Various Artists")!.workId;
      const copy = w.store.listTracks(va).find((t) => t.title === "Peace Train")!;
      db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(copy.workId);
      await w.check.fix(["merge:greatest hits"]);
      expect(w.merges.rules().map((r) => r.titleNormalised)).toEqual(["greatest hits"]);
      const f = w.check.state().findings.find((x) => x.id === "merge:greatest hits")!;
      expect(f.error).toBe("The library couldn't be read, so the merge was put back. Try again later.");
      expect(w.check.state().fixed).toEqual([]);
      expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: copy.workId }]);
    });

    it("an undo cut short by a restart is finished by the next sync", async () => {
      const w = world(undefined, { resync: "hangs" });
      await swallowedIn(w);
      const va = live(w.store, "Various Artists")!.workId;
      const copy = w.store.listTracks(va).find((t) => t.title === "Peace Train")!;
      db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(copy.workId);
      void w.check.fix(["merge:greatest hits"]);
      await new Promise((r) => setTimeout(r, 20));
      // the server restarts: a new check over the same database, and a good sync
      const store = createCatalogStore(db);
      const merges = createAlbumMerges({ db, store });
      const again = createLibraryCheck({ db, store, merges, lock: createMutex(), resync: async () => {}, findCover: async () => "replaced",
        corrections: createCorrections(db), place: async () => ({ unsure: "no release it was sure of" }), releaseTitles: async () => ({ unsure: "x" }) });
      const r = await w.sync();
      again.run({ ...r, connectedSourceIds: [1] });
      const cat = live(store, "Cat Stevens")!.workId;
      const home = store.listTracks(cat).find((t) => t.title === "Peace Train")!;
      expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: home.workId }]);
      expect(again.state().fixed.map((f) => f.id)).toEqual(["merge:greatest hits"]);
      expect(store.getAlbum(va)).toBeUndefined();
    });

    it("a skipped sync keeps the copies findings and their ticks", async () => {
      const w = world();
      await movedCopies(w);
      const [id] = ids(w);
      w.check.tick([id!], false);
      w.check.run({ seenTracks: new Set(), connectedSourceIds: [] });
      expect(w.check.state().findings).toMatchObject([{ id, ticked: false }]);
    });

    it("an undo clears a relink proposal naming the merged album", async () => {
      const w = world();
      await swallowedIn(w);
      const va = live(w.store, "Various Artists")!.workId;
      const cat = live(w.store, "Cat Stevens")!.workId;
      db.prepare("INSERT INTO relink_candidates (missing_work_id, candidate_work_id, score, state) VALUES (?, ?, 0.8, 'pending')").run(va, cat);
      await w.check.fix(["merge:greatest hits"]);
      expect(db.prepare("SELECT count(*) n FROM relink_candidates WHERE missing_work_id = ? OR candidate_work_id = ?").get(va, va)).toEqual({ n: 0 });
      expect(w.store.getAlbum(va)).toBeUndefined();
    });

    it("an undo moves a star to the copy the sync produced, not to a stale one", async () => {
      const w = world();
      await swallowedIn(w);
      const va = live(w.store, "Various Artists")!.workId;
      const cat = live(w.store, "Cat Stevens")!.workId;
      staleCopy(cat, 1, cat, "h1:0000000000000005");
      const copy = w.store.listTracks(va).find((t) => t.title === "Peace Train")!;
      db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(copy.workId);
      await w.check.fix(["merge:greatest hits"]);
      const star = (db.prepare("SELECT work_id FROM stars").get() as { work_id: string }).work_id;
      expect(star).not.toBe("h1:0000000000000005");
      expect(w.store.listTracks(cat).find((t) => t.workId === star)!.title).toBe("Peace Train");
    });

    it("an album left empty by remove copies is kept, missing, when a person has ruled on it", async () => {
      const w = world();
      w.set([four("Cat Stevens", "a")]);
      const r = await w.sync();
      const cat = live(w.store, "Cat Stevens")!.workId;
      db.prepare("INSERT INTO albums (work_id, album_artist, title, year, track_count, duration_s, source_id, hidden_at) VALUES ('h1:ghostalbum00000', 'Various Artists', 'Old', 2000, 1, 200, 1, '2026-10-01')").run();
      staleCopy(cat, 1, "h1:ghostalbum00000", "h1:0000000000000006");
      w.check.run({ ...r, connectedSourceIds: [1] });
      await w.check.fix([`copies:h1:ghostalbum00000:${cat}`]);
      expect(w.store.getAlbum("h1:ghostalbum00000")!.missingSince).not.toBeNull();
    });

    it("find its cover says so when the album's cover is set by hand", async () => {
      const w = world(async () => "notAsked");
      w.set([four("INXS", "a"), four("Bob Dylan", "b")]);
      await w.syncAndCheck();
      for (const a of ["INXS", "Bob Dylan"]) w.store.setArtHash(live(w.store, a)!.workId, "springsteen");
      await w.syncAndCheck();
      await w.check.fix([ids(w)[0]!]);
      expect(w.check.state().findings[0]!.error).toBe("This album's cover is set by hand, so it is left alone.");
    });
  });

  describe("review B", () => {
    it("an undo of a merge filed under one of its pieces' own artists finishes", async () => {
      // the rule's album id is that piece's own: it stays live after the undo (Review B #1)
      const w = world();
      w.merges.confirm("Greatest Hits", "Cat Stevens");
      w.set([
        gh("a", "Cat Stevens", ["Peace Train", "Wild World", "Moonshadow", "Father and Son"].map((t, i) => song(`a${i}`, t, "Cat Stevens", i + 1))),
        gh("p", "Tom Petty", ["Free Fallin'", "Breakdown", "Refugee", "Wildflowers"].map((t, i) => song(`p${i}`, t, "Tom Petty", i + 1))),
      ]);
      await w.syncAndCheck();
      const cat = live(w.store, "Cat Stevens")!.workId;
      const petty = live(w.store, "Tom Petty")!.workId;
      // an older sync left Tom Petty's whole album inside Cat's ruled one
      db.prepare(`INSERT INTO tracks (work_id, album_work_id, mbid, title, artist, disc_no, track_no, duration_s, path, format,
          samplerate, bit_depth, upstream_id, source_id, missing_since)
        SELECT 'h1:old' || work_id, ?, mbid, title, artist, disc_no, track_no, duration_s, path, format, samplerate, bit_depth,
          upstream_id, source_id, NULL FROM tracks WHERE album_work_id = ?`).run(cat, petty);
      w.store.recountAlbums([cat]);
      await w.syncAndCheck();
      expect(ids(w)).toContain("merge:greatest hits");
      const old = w.store.listTracks(cat).find((t) => t.title === "Refugee")!;
      db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(old.workId);
      await w.check.fix(["merge:greatest hits"]);
      expect(w.check.state().fixed.map((f) => f.id)).toEqual(["merge:greatest hits"]);
      expect(w.merges.rules()).toEqual([]);
      expect(w.store.getAlbum(cat)!.missingSince).toBeNull();
      expect(w.store.listTracks(cat).filter((t) => t.missingSince === null).map((t) => t.artist)).toEqual(Array(4).fill("Cat Stevens"));
      const home = w.store.listTracks(petty).find((t) => t.title === "Refugee")!;
      expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: home.workId }]);
    });

    it("remove copies that finds nothing to remove says why instead of fixed", async () => {
      // a finding kept from a sync that could not read its source (Review B minor 1)
      const w = world();
      await movedCopies(w);
      const [id] = ids(w);
      w.check.run({ seenTracks: new Set(), connectedSourceIds: [] });
      await w.check.fix([id!]);
      expect(w.check.state().fixed).toEqual([]);
      expect(w.check.state().findings[0]!.error).toBe("Its music couldn't be read just now, so nothing was removed. Try again later.");
    });
  });

  describe("final review", () => {
    const cat = () => gh("a", "Cat Stevens", ["Peace Train", "Wild World", "Moonshadow", "Father and Son"].map((t, i) => song(`a${i}`, t, "Cat Stevens", i + 1)));
    const petty = () => gh("p", "Tom Petty", ["Free Fallin'", "Breakdown", "Refugee", "Wildflowers"].map((t, i) => song(`p${i}`, t, "Tom Petty", i + 1)));
    /** `from`'s rows put inside `into`, as an older sync left them. */
    const swallow = (into: string, from: string) => {
      db.prepare(`INSERT INTO tracks (work_id, album_work_id, mbid, title, artist, disc_no, track_no, duration_s, path, format,
          samplerate, bit_depth, upstream_id, source_id, missing_since)
        SELECT 'h1:old' || work_id, ?, mbid, title, artist, disc_no, track_no, duration_s, path, format, samplerate, bit_depth,
          upstream_id, source_id, NULL FROM tracks WHERE album_work_id = ?`).run(into, from);
      createCatalogStore(db).recountAlbums([into]);
    };
    const undone = (w: ReturnType<typeof world>) => {
      expect(w.merges.rules()).toEqual([]);
      expect(w.check.state().fixed.map((f) => f.id)).toEqual(["merge:greatest hits"]);
      expect(w.check.state().findings.find((f) => f.id === "merge:greatest hits")).toBeUndefined();
    };

    it("an undo finishes when a piece of the title is tagged with the rule's own Various Artists", async () => {
      // loose songs tagged Various Artists keep the merged ids with or without the rule, and none
      // is sung by "Various Artists" (final review C2/C5)
      const w = world();
      w.merges.confirm("Greatest Hits", "Various Artists");
      w.set([cat(), gh("v", "Various Artists", [song("v1", "Baby Love", "The Supremes", 1), song("v2", "My Girl", "The Temptations", 2)])]);
      await w.syncAndCheck();
      swallow(live(w.store, "Various Artists")!.workId, live(w.store, "Cat Stevens")!.workId);
      await w.syncAndCheck();
      expect(ids(w)).toContain("merge:greatest hits");
      await w.check.fix(["merge:greatest hits"]);
      undone(w);
      const va = live(w.store, "Various Artists")!;
      expect(w.store.listTracks(va.workId).filter((t) => t.missingSince === null).map((t) => t.title)).toEqual(["Baby Love", "My Girl"]);
    });

    it("an undo under an artist's own name finishes when one of their songs is credited to their band", async () => {
      // performer() drops only guests: "& The E Street Band" is not Bruce Springsteen (final review C2)
      const w = world();
      w.merges.confirm("Greatest Hits", "Bruce Springsteen");
      w.set([
        gh("s", "Bruce Springsteen", [song("s1", "Born to Run", "Bruce Springsteen", 1), song("s2", "Thunder Road", "Bruce Springsteen & The E Street Band", 2)]),
        petty(),
      ]);
      await w.syncAndCheck();
      swallow(live(w.store, "Bruce Springsteen")!.workId, live(w.store, "Tom Petty")!.workId);
      await w.syncAndCheck();
      expect(ids(w)).toContain("merge:greatest hits");
      await w.check.fix(["merge:greatest hits"]);
      undone(w);
    });

    it("an undo leaves a star on the real song, not on an older copy of it on the same album", async () => {
      // the stale copy is the older row, so it comes first (final review C7)
      const w = world();
      w.merges.confirm("Greatest Hits", "Cat Stevens");
      w.set([cat(), petty()]);
      await w.syncAndCheck();
      const catId = live(w.store, "Cat Stevens")!.workId;
      const real = w.store.listTracks(catId).find((t) => t.title === "Peace Train")!;
      const row = db.prepare("SELECT upstream_id FROM tracks WHERE work_id = ?").get(real.workId) as { upstream_id: string };
      db.prepare("DELETE FROM tracks WHERE work_id = ?").run(real.workId);
      db.prepare("INSERT INTO tracks (work_id, album_work_id, title, artist, disc_no, track_no, upstream_id, source_id) VALUES ('h1:stalepeace', ?, 'Peace Train (old tags)', 'Cat Stevens', 1, 1, ?, 1)")
        .run(catId, row.upstream_id);
      swallow(catId, live(w.store, "Tom Petty")!.workId);
      await w.syncAndCheck();
      expect(ids(w)).toContain("merge:greatest hits");
      db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(real.workId);
      await w.check.fix(["merge:greatest hits"]);
      undone(w);
      expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: real.workId }]);
      expect(w.store.getTrack(real.workId)!.missingSince).toBeNull();
    });

    it("an undo clears away a merged album whose cover the lookup found and nobody ruled on", async () => {
      // a found cover waits for review: it is not a person's ruling, so no ghost spine (final review C9)
      const w = world();
      await swallowedIn(w);
      const va = live(w.store, "Various Artists")!.workId;
      w.store.setArtSource(va, "remote:itunes:123", "2026-10-05");
      await w.check.fix(["merge:greatest hits"]);
      undone(w);
      expect(w.store.getAlbum(va)).toBeUndefined();
    });

    it("an undo keeps the relink pairs a person has rejected or confirmed", async () => {
      // a rejected pair must stay rejected rather than be proposed again (003_relink.sql; C14)
      const w = world();
      w.merges.confirm("Greatest Hits", "Cat Stevens");
      w.set([cat(), petty()]);
      await w.syncAndCheck();
      const catId = live(w.store, "Cat Stevens")!.workId;
      swallow(catId, live(w.store, "Tom Petty")!.workId);
      await w.syncAndCheck();
      const pair = db.prepare("INSERT INTO relink_candidates (missing_work_id, candidate_work_id, score, state) VALUES (?, ?, 0.8, ?)");
      pair.run("h1:gone1", catId, "rejected");
      pair.run("h1:gone2", catId, "confirmed");
      pair.run("h1:gone3", catId, "pending");
      await w.check.fix(["merge:greatest hits"]);
      undone(w);
      expect(db.prepare("SELECT missing_work_id m, state FROM relink_candidates ORDER BY m").all())
        .toEqual([{ m: "h1:gone1", state: "rejected" }, { m: "h1:gone2", state: "confirmed" }]);
    });

    it("a merged album a decided relink pair names is kept, missing, and says it holds no songs", async () => {
      // what a relink row points at is never lost, so the album stays; its songs went to the
      // pieces, and it does not claim the five it held (the final review's skeptic, P2)
      const w = world();
      await swallowedIn(w);
      const va = live(w.store, "Various Artists")!.workId;
      expect(w.store.getAlbum(va)!.trackCount).toBe(5);
      db.prepare("INSERT INTO relink_candidates (missing_work_id, candidate_work_id, score, state) VALUES ('h1:gone', ?, 0.8, 'rejected')").run(va);
      await w.check.fix(["merge:greatest hits"]);
      undone(w);
      expect(w.store.listTracks(va, { includeHidden: true })).toEqual([]);
      expect(w.store.getAlbum(va)).toMatchObject({ trackCount: 0, durationS: 0 });
      expect(w.store.getAlbum(va)!.missingSince).not.toBeNull();
    });

    it("a copies finding with no rows of its own drops off once it is no longer true", async () => {
      // written by the first deploy, before findings kept their rows (030): nothing to judge it by
      // (final review C13)
      const w = world();
      w.set([gh("a", "Cat Stevens", [song("a1", "Peace Train", "Cat Stevens", 1)])]);
      await w.syncAndCheck();
      db.prepare("INSERT INTO library_findings (id, kind, subject, detail) VALUES ('copies:h1:x:h1:y', 'copies', 'Bon Jovi – Prayer', 'old')").run();
      await w.syncAndCheck();
      expect(ids(w)).toEqual([]);
    });

    it("a borrowed cover stays found on an album still wearing it after the others wearing it get their own", async () => {
      // shelf, 2026-10-21: six albums in Springsteen's picture; a lookup that is not sure for
      // one leaves it the last one wearing it, and it is still the index's guess (final review K1)
      let unsure = "";
      const w = world(async (id) => {
        if (id === unsure) return "leftAlone";
        // what replacing does: the album's own cover, with its source
        w.store.setArtHash(id, `own-${id}`);
        w.store.setArtSource(id, "remote:itunes:1", "2026-10-21");
        return "replaced";
      });
      const artists = ["INXS", "Bob Dylan", "Queen", "Bruce Springsteen"];
      w.set(artists.map((a, i) => gh(`g${i}`, a, [song(`g${i}`, "Hit", a, 1)])));
      await w.syncAndCheck();
      for (const a of artists) w.store.setArtHash(live(w.store, a)!.workId, "springsteen");
      await w.syncAndCheck();
      const dylan = live(w.store, "Bob Dylan")!.workId;
      unsure = dylan;
      await w.check.fix(ids(w));
      await w.syncAndCheck();
      expect(w.check.state().findings).toMatchObject([{ id: `cover:${dylan}`, ticked: true, error: "The lookup found no cover it was sure of." }]);
      expect(w.check.state().fixed).toHaveLength(3);
      // and it says what is true now: no other album wears the picture (the final review's skeptic, P1)
      expect(w.check.state().findings[0]!.detail)
        .toBe("Wears a picture the music index gave other artists' albums too: its guess. Shelf will look up its own cover.");
      // its own art at last: no longer true
      w.store.setArtHash(dylan, "dylan-own");
      await w.syncAndCheck();
      expect(ids(w)).toEqual([]);
    });

    describe("the running player", () => {
      // The player holds its queue in memory and writes it back on every change: a fix that moved
      // the queue's rows and removed the old ids would see them written back, the next song not
      // play (/api/stream knows no such track) and its play counted on nothing (final review
      // K0). The sink is a recorder: nothing plays.
      function withPlayer() {
        const commands: { type: string }[] = [];
        let player: ReturnType<typeof createPlayerService> | null = null;
        const w = world(undefined, { onRepoint: (moves) => player!.followRepoint(moves) });
        player = createPlayerService({
          db, store: w.store, stars: createStars(db), playlists: createPlaylists(db),
          sink: recordingSink((c) => commands.push(c as { type: string })), onChange: () => {},
        });
        return { w, player, loads: () => commands.filter((c) => c.type === "load").length };
      }
      /** What /api/stream serves: a live row with a file. */
      const playable = (workId: string) => {
        const t = db.prepare("SELECT upstream_id, missing_since FROM tracks WHERE work_id = ?").get(workId) as
          { upstream_id: string | null; missing_since: string | null } | undefined;
        return t !== undefined && t.upstream_id !== null && t.missing_since === null;
      };
      const queued = () => (db.prepare("SELECT work_id FROM queue ORDER BY position").all() as { work_id: string }[]).map((r) => r.work_id);

      async function followed(p: ReturnType<typeof withPlayer>, fix: string[], album: string) {
        const { w, player } = p;
        player.playAlbum(album, "all");
        const titles = player.getState().queue.map((q) => q.title);
        const loads = p.loads();
        await w.check.fix(fix);
        const queue = player.getState().queue;
        expect(queue.map((q) => q.title)).toEqual(titles);
        expect(queue.filter((q) => !playable(q.workId))).toEqual([]);
        expect(queued()).toEqual(queue.map((q) => q.workId));
        // the song playing goes on playing: no new load for the same file under its new id
        expect(p.loads()).toBe(loads);
        // the next change writes the same ids back, and a song heard to the end counts on a real one
        player.next();
        expect(queued()).toEqual(queue.map((q) => q.workId));
        player.reportPosition(200);
        player.trackEnded();
        const heard = (db.prepare("SELECT work_id FROM play_history").all() as { work_id: string }[]).map((r) => r.work_id);
        expect(heard).toHaveLength(1);
        expect(playable(heard[0]!)).toBe(true);
      }

      it("an undo moves the player's queue onto the pieces' songs", async () => {
        const p = withPlayer();
        await swallowedIn(p.w);
        await followed(p, ["merge:greatest hits"], live(p.w.store, "Various Artists")!.workId);
      });

      it("remove copies moves the player's queue onto the real songs, and deletes the copies (C10)", async () => {
        const p = withPlayer();
        const { w, player } = p;
        await movedCopies(w);
        player.playAlbum(live(w.store, "Various Artists")!.workId, "all");
        await w.check.fix(ids(w));
        expect(w.check.state().fixed.map((f) => f.kind)).toEqual(["copies"]);
        const queue = player.getState().queue.map((q) => q.workId);
        expect(queue.filter((id) => w.store.getTrack(id) === undefined)).toEqual([]);
        expect(queue.filter((id) => w.store.getTrack(id)!.missingSince !== null)).toEqual([]);
        expect(queued()).toEqual(queue);
      });
    });

    describe("a large library", () => {
      // Everything here runs on the server's one thread, under the catalogue lock: while it runs,
      // the wall, the companion and /api/stream wait (final review C4, C8, C11).
      const insAlbum = () => db.prepare("INSERT INTO albums (work_id, album_artist, title, track_count, source_id) VALUES (?, ?, ?, ?, 1)");
      const insTrack = () => db.prepare("INSERT INTO tracks (work_id, album_work_id, title, artist, disc_no, track_no, upstream_id, source_id) VALUES (?, ?, ?, ?, 1, ?, ?, 1)");

      it("a finding of thousands of copies is fixed in well under a second", async () => {
        // a box set retagged: 3000 old rows beside the real ones, in a 2000-album catalogue
        const w = world();
        const seen = new Set<string>();
        const a = insAlbum(); const t = insTrack();
        db.transaction(() => {
          for (let i = 0; i < 2000; i++) {
            a.run(`h1:al${i}`, `Artist ${i}`, `Album ${i}`, 12);
            for (let n = 0; n < 12; n++) { t.run(`h1:tr${i}_${n}`, `h1:al${i}`, `Song ${n}`, `Artist ${i}`, n + 1, `up${i}_${n}`); seen.add(`h1:tr${i}_${n}`); }
          }
          a.run("h1:box", "Box Artist", "Box", 3000);
          for (let n = 0; n < 3000; n++) {
            t.run(`h1:bx${n}`, "h1:box", `Song ${n}`, "Box Artist", n + 1, `upbox${n}`); seen.add(`h1:bx${n}`);
            t.run(`h1:bxold${n}`, "h1:box", `Song ${n} (old)`, "Box Artist", n + 1, `upbox${n}`);
          }
        })();
        w.check.run({ seenTracks: seen, connectedSourceIds: [1] });
        expect(ids(w)).toEqual(["copies:h1:box:h1:box"]);
        const t0 = performance.now();
        await w.check.fix(ids(w));
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(w.store.listTracks("h1:box")).toHaveLength(3000);
      }, 60_000);

      it("fix all lets the server answer between findings", async () => {
        const w = world();
        w.set(Array.from({ length: 6 }, (_, i) => gh(`g${i}`, `Artist ${i}`, [song(`g${i}`, "Hit", `Artist ${i}`, 1)])));
        await w.syncAndCheck();
        for (const a of w.store.listAlbums()) w.store.setArtHash(a.workId, "springsteen");
        await w.syncAndCheck();
        expect(ids(w)).toHaveLength(6);
        // a request arriving as the run starts: answered part-way through, not after it all
        let fixedWhenAnswered: number | null = null;
        const answer = setImmediate(() => { fixedWhenAnswered = w.check.state().fixed.length; });
        await w.check.fix(ids(w));
        clearImmediate(answer);
        expect(w.check.state().fixed).toHaveLength(6);
        expect(fixedWhenAnswered).not.toBeNull();
        expect(fixedWhenAnswered).toBeLessThan(6);
      });

      it("a check reads the albums once, however many merge rules there are", async () => {
        const w = world();
        w.set(Array.from({ length: 30 }, (_, i) => gh(`g${i}`, `Artist ${i}`, [song(`g${i}`, "Hit", `Artist ${i}`, 1)], `Album ${i}`)));
        for (let i = 0; i < 30; i++) w.merges.confirm(`Album ${i}`, "Various Artists");
        const r = await w.sync();
        let read = 0;
        const listAlbums = w.store.listAlbums.bind(w.store);
        w.store.listAlbums = () => { read++; return listAlbums(); };
        w.check.run({ ...r, connectedSourceIds: [1] });
        expect(read).toBe(1);
      });
    });
  });
});


describe("overhaul (2026-10-23)", () => {
  const at = (id: string, title: string, artist: string, n: number, path: string, disc = 1): UpstreamTrack => ({
    upstreamId: id, mbid: null, title, artist, disc, track: n, durationS: 200, path: `/music/nas/2/${path}`, format: "mp3", samplerate: null, bitDepth: null,
  });
  const al = (id: string, artist: string, title: string, t: UpstreamTrack[]): Up => ({
    a: { upstreamId: id, mbid: null, albumArtist: artist, title, year: null, trackCount: t.length, durationS: 200 * t.length, coverArtId: null }, t,
  });
  const ledZep = () => al("lz", "Led Zeppelin", "Early Years", [1, 2, 3].map((n) => at(`lz${n}`, `Zep ${n}`, "Led Zep", n, `Led Zeppelin/Early Years/0${n} Zep ${n}.mp3`)));
  const elton = (folders: boolean) => al("ej", "Elton John", "Greatest Hits", ["Levon", "Your Song", "Blue Eyes", "Tiny Dancer", "Border Song", "Sad Songs"].map((title, i) => {
    const disc = i < 3 ? i + 1 : i - 2; const n = i < 3 ? 1 : 2;
    return at(`ej${i}`, title, "Elton John", n, folders ? `Elton John/GH/Disc${disc}/0${n} ${title}.mp3` : `Elton John/GH/0${n} ${title}.mp3`);
  }));
  const avicii = () => al("av", "Avicii", "Avicii", [at("av1", "Levels", "Avicii", 0, "Avicii/Avicii/07 Levels.mp3"), at("av2", "Wake Me Up", "Avicii", 0, "Avicii/Avicii/08 Wake Me Up.mp3")]);
  const ccr = () => al("cr", "Various Artists", "Chronicle", [1, 2, 3, 4].map((n) => at(`cr${n}`, `Proud ${n}`, "Creedence Clearwater Revival", n, `VA/Chronicle/0${n} Proud ${n}.mp3`)));
  const sinead = () => al("so", "Sinéad O'Connor", "The Lion and the Cobra", [1, 2, 3, 4, 5, 6, 7, 8, 203].map((n) => at(`so${n}`, `Cobra ${n}`, "Sinéad O'Connor", n, `Sinead/Cobra/${n} Cobra.mp3`)));
  const albumOf = (w: ReturnType<typeof world>, artist: string) => live(w.store, artist)!;
  const kinds = (w: ReturnType<typeof world>) => w.check.state().findings.map((f) => f.kind).sort();
  const starSong = (title: string) => {
    const id = (db.prepare("SELECT work_id FROM tracks WHERE title = ? AND missing_since IS NULL").get(title) as { work_id: string }).work_id;
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(id);
    return id;
  };
  const starOf = (title: string) => (db.prepare(`SELECT count(*) n FROM stars s JOIN tracks t ON t.work_id = s.work_id
    WHERE t.title = ? AND t.missing_since IS NULL`).get(title) as { n: number }).n;

  it("finds the five new kinds on a library that has them", async () => {
    const w = world();
    w.set([ledZep(), elton(false), avicii(), ccr(), sinead()]);
    await w.syncAndCheck();
    expect(kinds(w)).toEqual(["artist", "discs", "files", "numbers", "singer"]);
    const files = w.check.state().findings.find((f) => f.kind === "files")!;
    expect([files.fixable, files.detail]).toEqual([false, expect.stringContaining("Sinead/Cobra")]);
    expect(w.check.state().findings.find((f) => f.kind === "artist")!.fixLabel).toBe("Use “Led Zeppelin”");
  });

  it("Sort into discs from folders: three discs, a star moves with its song", async () => {
    const w = world();
    w.set([elton(true)]);
    await w.syncAndCheck();
    const old = starSong("Your Song");
    await w.check.fix([`discs:${albumOf(w, "Elton John").workId}`]);
    const discs = db.prepare("SELECT title, disc_no d FROM tracks WHERE missing_since IS NULL ORDER BY title").all();
    expect(discs).toContainEqual({ title: "Your Song", d: 2 });
    expect(discs).toContainEqual({ title: "Blue Eyes", d: 3 });
    expect(db.prepare("SELECT count(*) n FROM tracks").get()).toEqual({ n: 6 });
    expect(starOf("Your Song")).toBe(1);
    expect(db.prepare("SELECT count(*) n FROM stars WHERE work_id = ?").get(old)).toEqual({ n: 0 });
    expect(kinds(w)).toEqual([]);
    expect(w.check.state().corrections).toEqual([expect.objectContaining({ id: `discs:${albumOf(w, "Elton John").workId}`, kind: "discs" })]);
  });

  it("Number them from file names", async () => {
    const w = world();
    w.set([avicii()]);
    await w.syncAndCheck();
    await w.check.fix([`numbers:${albumOf(w, "Avicii").workId}`]);
    expect(db.prepare("SELECT title, track_no n FROM tracks WHERE missing_since IS NULL ORDER BY n").all())
      .toEqual([{ title: "Levels", n: 7 }, { title: "Wake Me Up", n: 8 }]);
  });

  it("Use the album artist leaves ids alone", async () => {
    const w = world();
    w.set([ledZep()]);
    await w.syncAndCheck();
    const before = db.prepare("SELECT work_id FROM tracks ORDER BY work_id").all();
    await w.check.fix([`artist:${albumOf(w, "Led Zeppelin").workId}`]);
    expect(db.prepare("SELECT work_id FROM tracks ORDER BY work_id").all()).toEqual(before);
    expect(db.prepare("SELECT DISTINCT artist FROM tracks").all()).toEqual([{ artist: "Led Zeppelin" }]);
  });

  it("File under the singer moves the album's star", async () => {
    const w = world();
    w.set([ccr()]);
    await w.syncAndCheck();
    const va = albumOf(w, "Various Artists").workId;
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'album')").run(va);
    await w.check.fix([`singer:${va}`]);
    const now = albumOf(w, "Creedence Clearwater Revival").workId;
    expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: now }]);
    expect(db.prepare("SELECT count(*) n FROM albums").get()).toEqual({ n: 1 });
  });

  it("an unsure fix unticks its row and a second Fix all makes no lookup", async () => {
    let asked = 0;
    const w = world(undefined, { place: async () => { asked++; return { unsure: "no release it was sure of" }; } });
    w.set([elton(false), ledZep()]);
    await w.syncAndCheck();
    const id = `discs:${albumOf(w, "Elton John").workId}`;
    await w.check.fix(ids(w));
    const f = w.check.state().findings.find((x) => x.id === id)!;
    expect([asked, f.ticked, f.unsure]).toEqual([1, false, expect.stringContaining("no release it was sure of")]);
    await w.check.fix(ids(w));
    expect(asked).toBe(1);
  });

  it("its own button tries again", async () => {
    let asked = 0;
    const w = world(undefined, { place: async () => { asked++; return { unsure: "no release it was sure of" }; } });
    w.set([elton(false)]);
    await w.syncAndCheck();
    const id = `discs:${albumOf(w, "Elton John").workId}`;
    await w.check.fix([id]);
    await w.check.fix([id]);
    expect(asked).toBe(1);
    await w.check.fix([id], { again: true });
    expect(asked).toBe(2);
  });

  it("a sync that changes the album clears unsure", async () => {
    const w = world();
    w.set([elton(false)]);
    await w.syncAndCheck();
    const id = `discs:${albumOf(w, "Elton John").workId}`;
    await w.check.fix([id]);
    expect(w.check.state().findings[0]!.unsure).not.toBeNull();
    const e = elton(false);
    e.t.push(at("ej9", "Daniel", "Elton John", 3, "Elton John/GH/03 Daniel.mp3"));
    w.set([e]);
    await w.syncAndCheck();
    expect(w.check.state().findings[0]!.unsure).toBeNull();
  });

  describe("leave it (2026-11-27)", () => {
    // 166 rows Shelf couldn't be sure of, from a newly added library's messy tags: The owner looks, and
    // says "that one's fine as it is"
    it("takes a finding off the list and out of Fix all, and keeps it off across syncs", async () => {
      let asked = 0;
      const w = world(undefined, { place: async () => { asked++; return { unsure: "no release it was sure of" }; } });
      w.set([elton(false), ledZep()]);
      await w.syncAndCheck();
      const id = `discs:${albumOf(w, "Elton John").workId}`;
      expect(w.check.leave(id)).toBe(true);
      expect(ids(w)).not.toContain(id);
      expect(w.check.state().left).toEqual([expect.objectContaining({ id, kind: "discs", subject: "Elton John – Greatest Hits" })]);
      await w.check.fix([id], { again: true });
      expect(asked).toBe(0);
      await w.syncAndCheck();
      expect(ids(w)).not.toContain(id);
      expect(w.check.state().left.map((l) => l.id)).toEqual([id]);
    });

    it("lists it again once its album changes", async () => {
      const w = world();
      w.set([elton(false)]);
      await w.syncAndCheck();
      const id = `discs:${albumOf(w, "Elton John").workId}`;
      w.check.leave(id);
      const e = elton(false);
      e.t.push(at("ej9", "Daniel", "Elton John", 3, "Elton John/GH/03 Daniel.mp3"));
      w.set([e]);
      await w.syncAndCheck();
      expect(ids(w)).toContain(id);
      expect(w.check.state().left).toEqual([]);
    });

    it("List again puts it back at once, unticked", async () => {
      const w = world();
      w.set([elton(false)]);
      await w.syncAndCheck();
      const id = `discs:${albumOf(w, "Elton John").workId}`;
      w.check.leave(id);
      expect(w.check.listAgain(id)).toBe(true);
      expect(w.check.state().findings.find((f) => f.id === id)).toEqual(expect.objectContaining({ ticked: false }));
      expect(w.check.state().left).toEqual([]);
      expect(w.check.listAgain(id)).toBe(false);
    });

    it("forgets one whose problem has gone", async () => {
      const w = world();
      w.set([elton(false)]);
      await w.syncAndCheck();
      w.check.leave(`discs:${albumOf(w, "Elton John").workId}`);
      // the album taken off the NAS
      w.set([ledZep()]);
      await w.syncAndCheck();
      expect(w.check.state().left).toEqual([]);
    });

    it("leaves a file cut short too, but not a playlist file, and not one it doesn't have", async () => {
      const w = world();
      w.set([sinead()]);
      await w.syncAndCheck();
      const files = w.check.state().findings.find((f) => f.kind === "files")!;
      expect(w.check.leave(files.id)).toBe(true);
      await w.syncAndCheck();
      expect(kinds(w)).not.toContain("files");
      expect(w.check.leave("nope")).toBe(false);
    });
  });

  it("undo puts references back on the original ids", async () => {
    const w = world();
    w.set([ccr()]);
    await w.syncAndCheck();
    const va = albumOf(w, "Various Artists").workId;
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'album')").run(va);
    await w.check.fix([`singer:${va}`]);
    await w.syncAndCheck();
    expect(await w.check.undoCorrection(`singer:${va}`)).toBe(true);
    expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: va }]);
    expect(albumOf(w, "Various Artists").workId).toBe(va);
    expect(db.prepare("SELECT count(*) n FROM albums").get()).toEqual({ n: 1 });
    expect(w.check.state().corrections).toEqual([]);
    expect(kinds(w)).toEqual(["singer"]);
    expect(await w.check.undoCorrection("singer:nope")).toBe(false);
  });

  it("files findings have no fix and Fix all passes over them", async () => {
    const w = world();
    w.set([sinead()]);
    await w.syncAndCheck();
    await w.check.fix(ids(w));
    expect(w.check.state().findings.map((f) => [f.kind, f.error, f.unsure])).toEqual([["files", null, null]]);
  });

  it("remove copies moves a played copy's history to the real song and deletes the copy (C10)", async () => {
    const w = world();
    await movedCopies(w);
    const va = live(w.store, "Various Artists")!.workId;
    const copy = w.store.listTracks(va).find((t) => t.title === "Prayer")!;
    db.prepare("INSERT INTO play_history (work_id, sink) VALUES (?, 'local')").run(copy.workId);
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(copy.workId);
    await w.check.fix(ids(w));
    const real = w.store.listTracks(live(w.store, "Bon Jovi")!.workId).find((t) => t.title === "Prayer")!;
    expect(w.store.getTrack(copy.workId)).toBeUndefined();
    expect(db.prepare("SELECT work_id FROM play_history").all()).toEqual([{ work_id: real.workId }]);
    expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: real.workId }]);
  });

  it("a cover the lookup confirms is kept, and the finding stays cleared though others still wear it (C12)", async () => {
    // a picture really shared: the lookup's sure answer records where it came from, and a cover
    // with a source is never a borrowed one, whatever else wears it
    let w!: ReturnType<typeof world>;
    w = world(async (workId) => {
      db.prepare("UPDATE albums SET art_source = 'remote:musicbrainz:r1' WHERE work_id = ?").run(workId);
      return "replaced";
    });
    w.set(["Bruce Springsteen", "Queen", "Bob Dylan"].map((artist, i) => gh(`g${i}`, artist, [song(`g${i}1`, "One", artist, 1)])));
    await w.syncAndCheck();
    db.prepare("UPDATE albums SET art_hash = 'shared'").run();
    await w.syncAndCheck();
    const first = ids(w).find((id) => id.startsWith("cover:"))!;
    expect(first).toMatch(/^cover:/);
    await w.check.fix([first]);
    await w.syncAndCheck();
    expect(ids(w)).not.toContain(first);
    expect(w.check.state().fixed.map((f) => f.id)).toContain(first);
  });

  describe("final review", () => {
    const at = (id: string, title: string, artist: string, n: number, path: string): UpstreamTrack => ({
      upstreamId: id, mbid: null, title, artist, disc: 1, track: n, durationS: 200, path: `/music/nas/2/${path}`, format: "mp3", samplerate: null, bitDepth: null,
    });
    const al = (id: string, artist: string, title: string, t: UpstreamTrack[]): Up => ({
      a: { upstreamId: id, mbid: null, albumArtist: artist, title, year: null, trackCount: t.length, durationS: 200 * t.length, coverArtId: null }, t,
    });
    const zep = (k: number) => al(`z${k}`, "Led Zeppelin", `Early Years ${k}`, [1, 2].map((n) => at(`z${k}${n}`, `Zep ${k}${n}`, "Led Zep", n, `LZ/${k}/0${n} Zep.mp3`)));
    const ccr = () => al("cr", "Various Artists", "Chronicle", [1, 2, 3, 4].map((n) => at(`cr${n}`, `Proud ${n}`, "Creedence Clearwater Revival", n, `VA/Chronicle/0${n} Proud ${n}.mp3`)));

    it("Fix all over several album fixes syncs once (I3)", async () => {
      const w = world();
      w.set([zep(1), zep(2), zep(3)]);
      await w.syncAndCheck();
      await w.check.fix(ids(w));
      expect(w.resyncs()).toBe(1);
      expect(db.prepare("SELECT DISTINCT artist FROM tracks").all()).toEqual([{ artist: "Led Zeppelin" }]);
      expect(w.check.state().fixed.map((f) => f.kind)).toEqual(["artist", "artist", "artist"]);
    });

    it("a restart between a fix and its sync loses nothing (I2)", async () => {
      const w = world(undefined, { resync: "skipped" });
      w.set([ccr()]);
      await w.syncAndCheck();
      const va = live(w.store, "Various Artists")!.workId;
      db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'album')").run(va);
      await w.check.fix([`singer:${va}`]);
      // the server restarts: a new check over the same database, then a good sync
      const store = createCatalogStore(db);
      const again = createLibraryCheck({ db, store, merges: createAlbumMerges({ db, store }), lock: createMutex(), resync: async () => {},
        findCover: async () => "replaced", corrections: createCorrections(db), place: async () => ({ unsure: "x" }), releaseTitles: async () => ({ unsure: "x" }) });
      const r = await runSync({ store, library: fakeLibrary([ccr()]), sourceId: 1, connectedSourceIds: [1], corrections: createCorrections(db) });
      again.run({ ...r, connectedSourceIds: [1] });
      const now = live(store, "Creedence Clearwater Revival")!.workId;
      expect(db.prepare("SELECT work_id FROM stars").all()).toEqual([{ work_id: now }]);
      expect(db.prepare("SELECT count(*) n FROM albums").get()).toEqual({ n: 1 });
    });

    it("the singer fix takes though a song of the album is hidden, keeps it hidden, and holds when a song is added (I1)", async () => {
      const five = () => al("cr", "Various Artists", "Chronicle", [1, 2, 3, 4, 5].map((n) => at(`cr${n}`, `Proud ${n}`, "Creedence Clearwater Revival", n, `VA/Chronicle/0${n} Proud ${n}.mp3`)));
      const w = world();
      w.set([five()]);
      await w.syncAndCheck();
      const va = live(w.store, "Various Artists")!.workId;
      db.prepare("UPDATE tracks SET hidden_at = '2026-10-23' WHERE upstream_id = 'cr5'").run();
      await w.check.fix([`singer:${va}`]);
      expect(live(w.store, "Various Artists")).toBeUndefined();
      const ccrAlbum = live(w.store, "Creedence Clearwater Revival")!.workId;
      expect(db.prepare("SELECT album_work_id a, hidden_at h FROM tracks WHERE upstream_id = 'cr5'").all()).toEqual([{ a: ccrAlbum, h: "2026-10-23" }]);
      const more = five();
      more.t.push(at("cr6", "Proud 6", "Creedence Clearwater Revival", 6, "VA/Chronicle/06 Proud 6.mp3"));
      w.set([more]);
      await w.syncAndCheck();
      expect(live(w.store, "Various Artists")).toBeUndefined();
      expect(ids(w).filter((id) => id.startsWith("singer:"))).toEqual([]);
    });
  });

  describe("a song on the wrong album? (2026-10-24)", () => {
    const qsong = (id: string, title: string, artist: string, n: number): UpstreamTrack => ({
      upstreamId: id, mbid: null, title, artist, disc: 1, track: n, durationS: 200, path: `/music/nas/2/Queen/Greatest Hits/${n} ${title}.mp3`, format: "mp3", samplerate: null, bitDepth: null,
    });
    const queen = () => gh("q", "Queen", ["Champions", "Killer Queen", "Somebody", "Best Friend", "Now I'm Here", "Seven Seas", "Body Language", "Save Me", "Don't Stop Me Now"]
      .map((t, i) => qsong(`q${i}`, t, "Queen", [2, 4, 5, 8, 10, 12, 13, 14, 15][i]!)));
    const stray = () => gh("rh", "Queen", [qsong("rh3", "Californication", "Red Hot Chili Peppers", 3)]);
    const setUp = async (w: ReturnType<typeof world>) => {
      w.merges.confirm("Greatest Hits", "Various Artists");
      w.set([queen(), stray(), gh("tp", "Tom Petty", [song("tp1", "Breakdown", "Tom Petty", 12)])]);
      await w.syncAndCheck();
    };
    const misfiled = (w: ReturnType<typeof world>) => w.check.state().findings.find((f) => f.kind === "misfiled");
    const onQueen = () => (db.prepare(`SELECT a.album_artist aa FROM tracks t JOIN albums a ON a.work_id = t.album_work_id
      WHERE t.upstream_id = 'rh3' AND t.missing_since IS NULL`).get() as { aa: string }).aa;

    it("a stray is listed, and Queen keeps her album", async () => {
      const w = world();
      await setUp(w);
      expect(misfiled(w)).toMatchObject({ id: "misfiled:rh3", subject: "Californication · Red Hot Chili Peppers", fixLabel: "Check online", fixable: true });
      expect(misfiled(w)!.detail).toContain("Queen – Greatest Hits");
      expect(live(w.store, "Queen")).toBeDefined();
      expect(onQueen()).toBe("Various Artists");
    });

    it("on the release: it goes back on the album", async () => {
      const w = world(undefined, { releaseTitles: async () => ({ titles: ["We Are the Champions", "Californication"] }) });
      await setUp(w);
      await w.check.fix(["misfiled:rh3"]);
      expect(onQueen()).toBe("Queen");
      expect(w.check.state().fixed.map((f) => f.id)).toContain("misfiled:rh3");
      expect(misfiled(w)).toBeUndefined();
    });

    it("not on the release: listed for fixing in the files, with no button", async () => {
      const w = world(undefined, { releaseTitles: async () => ({ titles: ["We Are the Champions", "Killer Queen"] }) });
      await setUp(w);
      await w.check.fix(["misfiled:rh3"]);
      await w.syncAndCheck();
      const f = misfiled(w)!;
      expect([f.fixable, f.detail]).toEqual([false, expect.stringContaining("/music/nas/2/Queen/Greatest Hits/3 Californication.mp3")]);
      expect(onQueen()).toBe("Various Artists");
    });

    it("no sure release: says so, unticked", async () => {
      const w = world();
      await setUp(w);
      await w.check.fix(["misfiled:rh3"]);
      expect(misfiled(w)).toMatchObject({ ticked: false, unsure: expect.stringContaining("no release it was sure of") });
    });
  });
});

// Spec 2026-10-24: playlist files are offered, asked about, and never added without a yes.
describe("playlist files", () => {
  const LIST = "/music/Playlists/Mix.m3u";
  const STRAY = "/music/Queen/Greatest Hits/mix.m3u";
  const at = (id: string, title: string, artist: string, n: number): UpstreamTrack => ({
    upstreamId: id, mbid: null, title, artist, disc: 1, track: n, durationS: 200,
    path: `/music/${artist}/Greatest Hits/${n} ${title}.mp3`, format: "mp3", samplerate: null, bitDepth: null,
  });
  const files: Record<string, string> = {
    [LIST]: "/music/Queen/Greatest Hits/1 Killer Queen.mp3\n/music/Gone/x.mp3\n",
    [STRAY]: "1 Killer Queen.mp3\n/music/INXS/Greatest Hits/1 Need You Tonight.mp3\n",
  };
  const refresh = () => refreshPlaylistFiles(db, Object.keys(files).map((path) => ({ path, hash: path + files[path], mtimeMs: 1 })),
    { read: (p) => files[p]!, readRoots: ["/music"] });
  async function setUp(w: ReturnType<typeof world>) {
    w.set([gh("q", "Queen", [at("q1", "Killer Queen", "Queen", 1)]), gh("i", "INXS", [at("i1", "Need You Tonight", "INXS", 1)])]);
    await w.sync();
    refresh();
    await w.syncAndCheck();
  }
  const playlists = () => createPlaylists(db).list();

  it("playlist files are listed, and Fix all never adds one", async () => {
    const w = world();
    await setUp(w);
    const s = w.check.state();
    expect(s.findings.find((f) => f.kind === "playlist")).toMatchObject({
      id: `playlist:${LIST}`, subject: "Mix", detail: "Playlist file · 2 songs, 1 found", fixLabel: "Add", fixable: true, ticked: false,
    });
    expect(s.findings.find((f) => f.kind === "stray")).toMatchObject({
      id: `stray:${STRAY}`, detail: "This list isn't this album's: move it to your playlists folder, or ignore it.", fixLabel: "Ignore", ticked: false,
    });
    // Fix all, Fix ticked: every finding at once -- no playlist made, no file ignored
    await w.check.fix(s.findings.map((f) => f.id));
    w.check.tick([`playlist:${LIST}`], true);
    await w.check.fix(w.check.state().findings.filter((f) => f.ticked).map((f) => f.id));
    expect(playlists()).toEqual([]);
    expect(w.check.state().findings.map((f) => f.kind).sort()).toEqual(["playlist", "stray"]);
    // its own Add
    await w.check.fix([`playlist:${LIST}`]);
    expect(playlists()).toMatchObject([{ name: "Mix", itemCount: 1 }]);
    expect(w.check.state().fixed.map((f) => f.id)).toContain(`playlist:${LIST}`);
  });

  it("Add all adds every playlist offered", async () => {
    const w = world();
    await setUp(w);
    expect(await w.check.addAll()).toBe(1);
    expect(playlists()).toMatchObject([{ name: "Mix" }]);
  });

  it("ignore is remembered across syncs", async () => {
    const w = world();
    await setUp(w);
    expect(w.check.ignoreFile(`stray:${STRAY}`)).toBe(true);
    expect(w.check.ignoreFile("stray:/nowhere.m3u")).toBe(false);
    expect(ids(w)).toEqual([`playlist:${LIST}`]);
    refresh();
    await w.syncAndCheck();
    expect(ids(w)).toEqual([`playlist:${LIST}`]);
  });
});

// Spec 2026-10-24: adding a library shows its summary after its first full sync.
describe("a new library's summary", () => {
  const REL = "6d5e3f1a-0b2c-4d3e-8f9a-1b2c3d4e5f60";
  const tagged = (id: string, title: string, artist: string, n: number): UpstreamTrack => ({
    upstreamId: id, mbid: `00000000-0000-4000-8000-00000000000${n}`, title, artist, disc: 1, track: n, durationS: 200,
    path: `/music/${artist}/Album/${n} ${title}.mp3`, format: "mp3", samplerate: null, bitDepth: null,
  });
  const library = (): Up[] => {
    const tidy = gh("t", "Radiohead", [tagged("t1", "Airbag", "Radiohead", 1), tagged("t2", "Lucky", "Radiohead", 2)], "OK Computer");
    return [{ ...tidy, a: { ...tidy.a, mbid: REL } }, gh("m", "[Unknown Artist]", [song("m1", "Loose", "Someone", 1), song("m2", "Song", "Someone", 2)], "Odds")];
  };
  const pending = () => db.prepare("INSERT INTO settings (key, value) VALUES ('library_new:1', 'pending')").run();

  it("adding a source leaves a summary pending", async () => {
    const w = world();
    pending();
    expect(w.check.state().summary).toBeNull();
  });

  it("the first sync that reads it fills in the summary", async () => {
    const w = world();
    pending();
    w.set(library());
    // a sync that could not read it leaves it pending
    const r = await w.sync();
    w.check.run({ ...r, connectedSourceIds: [] });
    expect(w.check.state().summary).toBeNull();
    await w.syncAndCheck();
    expect(w.check.state().summary).toEqual({
      sourceId: 1, label: "Local library", songs: 4, mbidShare: 0.5, albumArtistShare: 0.5, trustedShare: 0.5, playlistFiles: 0,
    });
  });

  it("a summary is shown until seen, then gone", async () => {
    const w = world();
    pending();
    w.set(library());
    await w.syncAndCheck();
    expect(w.check.state().summary).not.toBeNull();
    await w.syncAndCheck();
    expect(w.check.state().summary?.songs).toBe(4);
    w.check.summarySeen(1);
    expect(w.check.state().summary).toBeNull();
    await w.syncAndCheck();
    expect(w.check.state().summary).toBeNull();
  });
});

describe("files cut short (2026-11-17)", () => {
  // 2-12 Feel The Tide: its header promised 3:41, the file held 3:07, and its album ended early
  async function tide(w: ReturnType<typeof world>): Promise<string> {
    w.set([gh("ms", "Mumford & Sons", [song("ft", "Feel The Tide", "Mumford & Sons", 12)], "Sigh No More")]);
    await w.syncAndCheck();
    return (db.prepare("SELECT work_id, path FROM tracks").get() as { work_id: string; path: string }).work_id;
  }
  const cut = (w: ReturnType<typeof world>) => w.check.state().findings.filter((f) => f.kind === "files");

  it("lists an MP3 whose header promises more than the file holds, with no fix", async () => {
    const w = world();
    const workId = await tide(w);
    const path = (db.prepare("SELECT path FROM tracks WHERE work_id = ?").get(workId) as { path: string }).path;
    db.prepare("INSERT INTO file_heads (path, size, mtime_ms, promised, have) VALUES (?, 1, 1, 4934710, 4128896)").run(path);
    await w.syncAndCheck();
    expect(cut(w)).toEqual([expect.objectContaining({
      id: `short:${workId}`, subject: "Feel The Tide · Mumford & Sons", fixable: false,
      detail: `Plays 2:47 of its 3:20: the file is cut short. A fresh copy of it is the fix: ${path}`,
    })]);
  });

  it("lists a song the player heard stop early, until it plays to its end", async () => {
    const w = world();
    const workId = await tide(w);
    noteEndedEarly(db, workId, 150, 200);
    await w.syncAndCheck();
    expect(cut(w)).toEqual([expect.objectContaining({
      id: `short:${workId}`, fixable: false,
      detail: expect.stringMatching(/^Stopped at 2:30 of 3:20 last time it played, with its music answering: the file looks cut short\./),
    })]);
    clearEndedEarly(db, workId);
    await w.syncAndCheck();
    expect(cut(w)).toEqual([]);
  });
});

// 2026-12-09: Chinese Democracy held its songs twice -- once tagged at 320 kbps, once as an iPod's
// untitled copies (DKOJ.mp3 ...) at ~250 kbps, numbered 0. Shelf hides the extras, on its own side.
describe("extra copies of songs", () => {
  const real = (id: string, title: string, n: number, durationS: number): UpstreamTrack => ({
    upstreamId: id, mbid: null, title, artist: "Guns N' Roses", disc: 1, track: n, durationS,
    path: `GNR/Chinese Democracy/0${n} ${title}.mp3`, format: "mp3", samplerate: 44100, bitDepth: 16, bitRate: 320,
  });
  const ipod = (id: string, name: string, durationS: number, bitRate = 250): UpstreamTrack => ({
    upstreamId: id, mbid: null, title: name, artist: "Guns N' Roses", disc: 1, track: 0, durationS,
    path: `GNR/Chinese Democracy/${name}.mp3`, format: "mp3", samplerate: 44100, bitDepth: 16, bitRate,
  });
  const cd = (copies: UpstreamTrack[]): Up => gh("cd", "Guns N' Roses",
    [real("r1", "Chinese Democracy", 1, 282), real("r2", "Shackler's Revenge", 2, 216), real("r3", "Better", 3, 298), ...copies],
    "Chinese Democracy");
  const twice = [ipod("i1", "DKOJ", 283), ipod("i2", "FOMO", 217), ipod("i3", "SSVD", 298)];
  const album = (w: ReturnType<typeof world>) => live(w.store, "Guns N' Roses")!;
  const titles = (w: ReturnType<typeof world>) => w.store.listTracks(album(w).workId).map((t) => t.title).sort();

  it("lists the album once, as extra copies, not as songs with no number", async () => {
    const w = world();
    w.set([cd(twice)]);
    await w.syncAndCheck();
    expect(w.check.state().findings).toEqual([expect.objectContaining({
      id: `extras:${album(w).workId}`, kind: "extras", subject: "Guns N' Roses – Chinese Democracy",
      fixLabel: "Hide the extra copies", fixable: true, ticked: true,
    })]);
    expect(w.check.state().findings[0]!.detail).toContain("3 songs");
  });

  it("hides the copies and keeps the real songs; what a person starred moves to the real song", async () => {
    const w = world();
    w.set([cd(twice)]);
    await w.syncAndCheck();
    const stars = createStars(db);
    const fomo = w.store.listTracks(album(w).workId).find((t) => t.title === "FOMO")!;
    const shackler = w.store.listTracks(album(w).workId).find((t) => t.title === "Shackler's Revenge")!;
    stars.set(fomo.workId, "track", true);
    await w.check.fix([`extras:${album(w).workId}`]);
    expect(titles(w)).toEqual(["Better", "Chinese Democracy", "Shackler's Revenge"]);
    expect(stars.isStarred(shackler.workId)).toBe(true);
    // the next sync re-reads the files and leaves them hidden: nothing to list
    await w.syncAndCheck();
    expect(titles(w)).toHaveLength(3);
    expect(ids(w)).toEqual([]);
    expect(w.check.state().corrections).toEqual([expect.objectContaining({
      id: `extras:${album(w).workId}`, kind: "extras", detail: "3 extra copies hidden",
    })]);
  });

  it("Undo brings the copies back, and the finding with them", async () => {
    const w = world();
    w.set([cd(twice)]);
    await w.syncAndCheck();
    const id = `extras:${album(w).workId}`;
    await w.check.fix([id]);
    expect(await w.check.undoCorrection(id)).toBe(true);
    expect(titles(w)).toHaveLength(6);
    expect(w.check.state().corrections).toEqual([]);
    expect(ids(w)).toEqual([id]);
  });

  it("never hides a copy that is better than its song", async () => {
    const w = world();
    w.set([cd([ipod("i1", "DKOJ", 283, 999), ipod("i2", "FOMO", 217), ipod("i3", "SSVD", 298)])]);
    await w.syncAndCheck();
    // left as they are, they are songs with no titles, to name from the release
    expect(w.check.state().findings.map((f) => f.kind)).toEqual(["untitled"]);
  });

  it("guesses at nothing when an unnamed file has no song of its length", async () => {
    const w = world();
    w.set([cd([ipod("i1", "DKOJ", 283), ipod("i2", "ZWTI", 400)])]);
    await w.syncAndCheck();
    // left as they are, they are songs with no titles, to name from the release
    expect(w.check.state().findings.map((f) => f.kind)).toEqual(["untitled"]);
  });
});

// 2026-12-09: an iPod's songs that are the only copy -- DBUJ.mp3 titled "DBUJ", no number. Named
// and numbered from the release's track list by length, as Shelf-side corrections.
describe("songs with no titles", () => {
  const ipod = (id: string, name: string, durationS: number): UpstreamTrack => ({
    upstreamId: id, mbid: null, title: name, artist: "Jethro Tull", disc: 1, track: 0, durationS,
    path: `Jethro Tull/Aqualung/${name}.mp3`, format: "mp3", samplerate: 44100, bitDepth: 16, bitRate: 160,
  });
  const lp = (): Up => gh("aq", "Jethro Tull", [ipod("a1", "GZQZ", 395), ipod("a2", "ABCD", 245)], "Aqualung");
  const release: ListEntry[] = [
    { disc: 1, position: 1, title: "Aqualung", lengthS: 394 }, { disc: 1, position: 2, title: "Cross-Eyed Mary", lengthS: 246 },
    { disc: 1, position: 3, title: "Cheap Day Return", lengthS: 81 },
  ];
  const byRelease = async (_a: unknown, ts: KindTrack[]) => {
    const { placeByTrackList } = await import("./trackList.js");
    const placed = placeByTrackList(ts, release);
    return placed ? { placed } : { unsure: "the release's songs don't match ours" };
  };
  const album = (w: ReturnType<typeof world>) => live(w.store, "Jethro Tull")!;
  const songs = (w: ReturnType<typeof world>) => w.store.listTracks(album(w).workId).map((t) => `${t.track} ${t.title}`);

  it("lists the album as songs with no titles, not as songs with no number", async () => {
    const w = world();
    w.set([lp()]);
    await w.syncAndCheck();
    expect(w.check.state().findings).toEqual([expect.objectContaining({
      id: `untitled:${album(w).workId}`, kind: "untitled", fixLabel: "Name them", subject: "Jethro Tull – Aqualung",
    })]);
    expect(w.check.state().findings[0]!.detail).toContain("2 of 2 songs have no titles");
  });

  it("Name them sets each song's title and number from the release, on Shelf's side; Undo takes them back", async () => {
    const w = world(undefined, { place: byRelease });
    w.set([lp()]);
    await w.syncAndCheck();
    const id = `untitled:${album(w).workId}`;
    await w.check.fix([id]);
    expect(songs(w)).toEqual(["1 Aqualung", "2 Cross-Eyed Mary"]);
    expect(ids(w)).toEqual([]);
    expect(w.check.state().corrections).toEqual([expect.objectContaining({ kind: "untitled", detail: "Titles set on 2 songs" })]);
    expect(await w.check.undoCorrection(id)).toBe(true);
    expect(songs(w).sort()).toEqual(["0 ABCD", "0 GZQZ"]);
  });

  it("no release it is sure of: says so, and names nothing", async () => {
    const w = world();
    w.set([lp()]);
    await w.syncAndCheck();
    await w.check.fix([`untitled:${album(w).workId}`]);
    expect(w.check.state().findings[0]!.unsure).toMatch(/Couldn't be sure/);
    expect(songs(w).sort()).toEqual(["0 ABCD", "0 GZQZ"]);
  });
});
