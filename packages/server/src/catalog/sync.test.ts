import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import type { LibraryProvider, UpstreamAlbum, UpstreamTrack } from "../library/types.js";
import { createAlbumMerges } from "./albumMerges.js";
import { createCatalogStore, type CatalogTrack } from "./store.js";
import { createCorrections } from "./corrections.js";
import { runSync } from "./sync.js";
import { trackWorkId } from "./workId.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-sync-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

function fakeLibrary(albums: { a: UpstreamAlbum; t: UpstreamTrack[] }[]): LibraryProvider {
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

/** fakeLibrary, but reporting a scan in progress -- the state that poisons a sync. */
function scanningLibrary(
  albums: { a: UpstreamAlbum; t: UpstreamTrack[] }[], scanning: boolean,
): LibraryProvider {
  return { ...fakeLibrary(albums), scanStatus: async () => ({ scanning, count: albums.length }) };
}

const album = (id: string, title: string): UpstreamAlbum => ({
  upstreamId: id, mbid: null, albumArtist: "Radiohead", title,
  year: 2007, trackCount: 1, durationS: 200, coverArtId: `art-${id}`,
});
const track = (id: string, title: string, n: number): UpstreamTrack => ({
  upstreamId: id, mbid: null, title, artist: "Radiohead", disc: 1, track: n,
  durationS: 200, path: null, format: "mp3", samplerate: 44100, bitDepth: 16,
});

/**
 * One piece of an album as the library reports it: songs numbered `ns`, every one sung by the
 * album artist, a "Greatest Hits" unless said. `mbid` is its release MBID; `trackMbids` gives
 * each song a recording MBID of its own.
 */
const piece = (id: string, artist: string, ns: number[],
  o: { title?: string; mbid?: string; disc?: number; trackMbids?: boolean } = {}): { a: UpstreamAlbum; t: UpstreamTrack[] } => ({
  a: { upstreamId: id, mbid: o.mbid ?? null, albumArtist: artist, title: o.title ?? "Greatest Hits",
       year: 1995, trackCount: ns.length, durationS: 200 * ns.length, coverArtId: `art-${id}` },
  t: ns.map((n) => ({
    upstreamId: `${id}-${n}`, mbid: o.trackMbids ? `recording-${id}-${n}` : null,
    title: `Song ${n}`, artist, disc: o.disc ?? 1, track: n,
    durationS: 200, path: null, format: "mp3", samplerate: 44100, bitDepth: 16,
  })),
});

/** The live albums, and the track numbers each holds. */
const liveAlbums = (store: ReturnType<typeof createCatalogStore>) => store.listAlbums().filter((a) => a.missingSince === null);
const numbers = (store: ReturnType<typeof createCatalogStore>, workId: string): number[] =>
  store.listTracks(workId).map((t) => t.track).sort((a, b) => a - b);

describe("runSync", () => {
  it("mirrors albums and tracks into the catalog", async () => {
    const store = createCatalogStore(db);
    const library = fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]);
    const r = await runSync({ store, library, sourceId: 1, connectedSourceIds: [1] });
    expect(r).toMatchObject({ albums: 1, tracks: 1, skipped: false });
    expect(store.listAlbums()[0]!.title).toBe("In Rainbows");
  });

  it("stores each album's genre and the date it was added upstream", async () => {
    const store = createCatalogStore(db);
    const lib = (addedAt: string | null) => fakeLibrary([{
      a: { ...album("u1", "In Rainbows"), genre: "alternative rock", addedAt },
      t: [track("s1", "Nude", 1)],
    }]);
    await runSync({ store, library: lib("2020-05-01T12:00:00Z"), sourceId: 1, connectedSourceIds: [1] });
    expect(store.listAlbums()[0]).toMatchObject({ genre: "alternative rock", addedAt: "2020-05-01T12:00:00Z" });
    // An index that stops reporting the date does not wipe the one already known.
    await runSync({ store, library: lib(null), sourceId: 1, connectedSourceIds: [1] });
    expect(store.listAlbums()[0]!.addedAt).toBe("2020-05-01T12:00:00Z");
  });

  it("reports the cover art id for each album so art jobs can be queued", async () => {
    const store = createCatalogStore(db);
    const library = fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]);
    const onAlbum = vi.fn();
    await runSync({ store, library, sourceId: 1, connectedSourceIds: [1], onAlbum });
    expect(onAlbum).toHaveBeenCalledWith(expect.stringMatching(/^h1:/), "art-u1");
  });

  it("marks vanished albums missing without deleting them", async () => {
    const store = createCatalogStore(db);
    const two = fakeLibrary([
      { a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] },
      { a: album("u2", "Amnesiac"), t: [track("s2", "Pyramid Song", 1)] },
    ]);
    await runSync({ store, library: two, sourceId: 1, connectedSourceIds: [1] });

    const one = fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]);
    const r = await runSync({ store, library: one, sourceId: 1, connectedSourceIds: [1] });

    expect(r.markedMissing).toBe(1);
    expect(store.listAlbums()).toHaveLength(2);
    expect(store.listAlbums().find((a) => a.title === "Amnesiac")!.missingSince).not.toBeNull();
  });

  it("un-marks an album that comes back", async () => {
    const store = createCatalogStore(db);
    const two = fakeLibrary([
      { a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] },
      { a: album("u2", "Amnesiac"), t: [track("s2", "Pyramid Song", 1)] },
    ]);
    await runSync({ store, library: two, sourceId: 1, connectedSourceIds: [1] });
    await runSync({
      store,
      library: fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]),
      sourceId: 1, connectedSourceIds: [1],
    });
    await runSync({ store, library: two, sourceId: 1, connectedSourceIds: [1] });
    expect(store.listAlbums().find((a) => a.title === "Amnesiac")!.missingSince).toBeNull();
  });

  it("skips entirely when no source is connected, marking nothing missing", async () => {
    const store = createCatalogStore(db);
    const lib = fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]);
    await runSync({ store, library: lib, sourceId: 1, connectedSourceIds: [1] });
    const r = await runSync({ store, library: lib, sourceId: 1, connectedSourceIds: [] });
    expect(r).toMatchObject({ skipped: true, markedMissing: 0 });
    expect(store.listAlbums()[0]!.missingSince).toBeNull();
  });

  it("keeps already-synced albums and marks nothing missing when upstream dies part-way", async () => {
    // The failure that matters: a previous run stored two albums; this run fetches the
    // first and then upstream dies. The second album is absent from this run's view purely
    // because the run aborted, so stamping it missing would be wrong. Anything that runs
    // markMissing on a partial view -- a try/finally, an early call -- must fail here.
    const store = createCatalogStore(db);
    const one = { a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] };
    const two = { a: album("u2", "Amnesiac"), t: [track("s2", "Pyramid Song", 1)] };
    await runSync({ store, library: fakeLibrary([one, two]), sourceId: 1, connectedSourceIds: [1] });
    expect(store.listAlbums()).toHaveLength(2);

    const partial: LibraryProvider = {
      async *listAlbums() { yield one.a; yield two.a; },
      async getAlbum(id) {
        if (id === "u1") return { album: one.a, tracks: one.t };
        throw new Error("upstream died on the second album");
      },
      streamUrl: () => "", artUrl: () => "",
      fetchArt: async () => Buffer.alloc(0),
      health: async () => ({ ok: false }),
    };

    await expect(runSync({ store, library: partial, sourceId: 1, connectedSourceIds: [1] }))
      .rejects.toThrow(/upstream died on the second album/);

    // Both albums survive, and neither is stamped -- least of all the one the aborted run
    // never reached.
    const rows = store.listAlbums();
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.missingSince).toBeNull();
  });

  it("declines to mark anything missing when upstream returns zero albums", async () => {
    // The failure this guards: the NVMe fails to mount, Navidrome scans an empty
    // /music and returns zero albums over a successful HTTP 200. The whole mirror
    // must survive that, not grey out.
    const store = createCatalogStore(db);
    const three = fakeLibrary([
      { a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] },
      { a: album("u2", "Amnesiac"), t: [track("s2", "Pyramid Song", 1)] },
      { a: album("u3", "OK Computer"), t: [track("s3", "Airbag", 1)] },
    ]);
    await runSync({ store, library: three, sourceId: 1, connectedSourceIds: [1] });

    const empty = fakeLibrary([]);
    const r = await runSync({ store, library: empty, sourceId: 1, connectedSourceIds: [1] });

    expect(r).toMatchObject({ albums: 0, markedMissing: 0, declined: true });
    expect(r.declinedReason).toMatch(/zero/i);
    expect(store.listAlbums()).toHaveLength(3);
    for (const a of store.listAlbums()) expect(a.missingSince).toBeNull();
  });

  it("declines to mark anything missing when upstream returns far fewer albums than the mirror holds", async () => {
    // A rescan in progress, not a deletion: Navidrome rescans at boot and our sync
    // can land against a partially-built index.
    const store = createCatalogStore(db);
    const three = fakeLibrary([
      { a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] },
      { a: album("u2", "Amnesiac"), t: [track("s2", "Pyramid Song", 1)] },
      { a: album("u3", "OK Computer"), t: [track("s3", "Airbag", 1)] },
    ]);
    await runSync({ store, library: three, sourceId: 1, connectedSourceIds: [1] });

    const partialRescan = fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]);
    const r = await runSync({ store, library: partialRescan, sourceId: 1, connectedSourceIds: [1] });

    expect(r).toMatchObject({ albums: 1, markedMissing: 0, declined: true });
    expect(r.declinedReason).toBeTruthy();
    expect(store.listAlbums()).toHaveLength(3);
    for (const a of store.listAlbums()) expect(a.missingSince).toBeNull();
  });

  // Without this the guard has no release valve: the ratio never improves on its own, so
  // every later cycle declines for the same reason and the mirror stays stale forever.
  it("records the decline so a person can answer it, and clears it once one does", async () => {
    const store = createCatalogStore(db);
    const three = fakeLibrary([
      { a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] },
      { a: album("u2", "Amnesiac"), t: [track("s2", "Pyramid Song", 1)] },
      { a: album("u3", "OK Computer"), t: [track("s3", "Airbag", 1)] },
    ]);
    await runSync({ store, library: three, sourceId: 1, connectedSourceIds: [1] });

    const one = fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]);
    await runSync({ store, library: one, sourceId: 1, connectedSourceIds: [1] });

    const recorded = JSON.parse(store.getSyncState("last_declined_sync")!) as
      { reason: string; observed: number; known: number; at: string };
    expect(recorded).toMatchObject({ observed: 1, known: 3 });
    expect(recorded.reason).toBeTruthy();
    expect(Date.parse(recorded.at)).not.toBeNaN();

    // A person confirms it: the same shortfall now expires, and the record is cleared so
    // the UI cannot keep asking about something already resolved.
    const accepted = await runSync({
      store, library: one, sourceId: 1, connectedSourceIds: [1], minObservedFraction: 0,
    });
    expect(accepted).toMatchObject({ declined: false, markedMissing: 2 });
    expect(store.getSyncState("last_declined_sync")).toBe("");
  });

  it("still marks a genuine single deletion out of a healthy-sized library", async () => {
    const store = createCatalogStore(db);
    const ten = Array.from({ length: 10 }, (_, i) => ({
      a: album(`u${i}`, `Album ${i}`), t: [track(`s${i}`, "Track", 1)],
    }));
    await runSync({ store, library: fakeLibrary(ten), sourceId: 1, connectedSourceIds: [1] });

    const nine = fakeLibrary(ten.slice(1)); // drop the first — one deletion out of ten
    const r = await runSync({ store, library: nine, sourceId: 1, connectedSourceIds: [1] });

    expect(r).toMatchObject({ albums: 9, markedMissing: 1, declined: false });
    expect(store.listAlbums()).toHaveLength(10);
    expect(store.listAlbums().find((a) => a.title === "Album 0")!.missingSince).not.toBeNull();
  });

  it("honours the minObservedFraction threshold at its boundary", async () => {
    const store = createCatalogStore(db);
    const ten = Array.from({ length: 10 }, (_, i) => ({
      a: album(`u${i}`, `Album ${i}`), t: [track(`s${i}`, "Track", 1)],
    }));
    await runSync({ store, library: fakeLibrary(ten), sourceId: 1, connectedSourceIds: [1] });

    // At exactly the threshold fraction (9/10 = 0.9 with an overridden 0.9 threshold)
    // the sync must proceed, not decline.
    const nine = fakeLibrary(ten.slice(1));
    const atBoundary = await runSync({
      store, library: nine, sourceId: 1, connectedSourceIds: [1], minObservedFraction: 0.9,
    });
    expect(atBoundary).toMatchObject({ declined: false, markedMissing: 1 });

    // Reset the mirror and go one below the boundary (8/10 = 0.8 < 0.9): must decline.
    await runSync({ store, library: fakeLibrary(ten), sourceId: 1, connectedSourceIds: [1] });
    const eight = fakeLibrary(ten.slice(2));
    const belowBoundary = await runSync({
      store, library: eight, sourceId: 1, connectedSourceIds: [1], minObservedFraction: 0.9,
    });
    expect(belowBoundary).toMatchObject({ declined: true, markedMissing: 0 });
  });

  it("stamps albums with the caller's own sourceId, independent of what connectedSourceIds gates", async () => {
    // connectedSourceIds decides what may be expired; sourceId decides who owns the
    // rows this run writes. Conflating them (stamping with connectedSourceIds[0])
    // means the day a second source is connected, every album synced under this
    // provider silently flips to whichever source happens to sort first.
    const store = createCatalogStore(db);
    db.prepare("INSERT INTO sources (id, kind, label, path) VALUES (2,'smb','NAS','/nas')").run();
    const lib = fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]);

    const r = await runSync({ store, library: lib, sourceId: 2, connectedSourceIds: [1, 2] });

    expect(r.declined).toBe(false);
    expect(store.getAlbum(store.listAlbums()[0]!.workId)!.sourceId).toBe(2);
  });

  it("carries the provider's mbid, path, format, samplerate, bit depth and disc count into the mirror", async () => {
    const store = createCatalogStore(db);
    const richAlbum: UpstreamAlbum = {
      upstreamId: "u1", mbid: "rg-mbid-123", albumArtist: "Radiohead", title: "In Rainbows",
      year: 2007, trackCount: 2, durationS: 400, coverArtId: "art-u1",
    };
    const richTracks: UpstreamTrack[] = [
      { upstreamId: "s1", mbid: "rt-mbid-1", title: "15 Step", artist: "Radiohead",
        disc: 1, track: 1, durationS: 200, path: "/music/rh/ir/01.flac",
        format: "flac", samplerate: 44100, bitDepth: 16 },
      { upstreamId: "s2", mbid: "rt-mbid-2", title: "Bodysnatchers", artist: "Radiohead",
        disc: 2, track: 1, durationS: 200, path: "/music/rh/ir/02.flac",
        format: "flac", samplerate: 44100, bitDepth: 16 },
    ];
    const lib = fakeLibrary([{ a: richAlbum, t: richTracks }]);

    await runSync({ store, library: lib, sourceId: 1, connectedSourceIds: [1] });

    const stored = store.listAlbums()[0]!;
    expect(stored.mbid).toBe("rg-mbid-123");
    expect(stored.discCount).toBe(2); // the highest disc number actually seen

    const tracks = store.listTracks(stored.workId);
    expect(tracks).toHaveLength(2);
    for (const t of tracks) {
      expect(t.format).toBe("flac");
      expect(t.samplerate).toBe(44100);
      expect(t.bitDepth).toBe(16);
      expect(t.path).toMatch(/^\/music\/rh\/ir\//);
      expect(t.sourceId).toBe(1);
    }
  });

  it("leaves the mirror untouched when upstream fails mid-run", async () => {
    const store = createCatalogStore(db);
    await runSync({
      store,
      library: fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]),
      sourceId: 1, connectedSourceIds: [1],
    });
    const broken: LibraryProvider = {
      async *listAlbums() { yield album("u1", "In Rainbows"); throw new Error("upstream died"); },
      getAlbum: async () => { throw new Error("upstream died"); },
      streamUrl: () => "", artUrl: () => "",
      fetchArt: async () => Buffer.alloc(0),
      health: async () => ({ ok: false }),
    };
    await expect(runSync({ store, library: broken, sourceId: 1, connectedSourceIds: [1] })).rejects.toThrow(/upstream died/);
    expect(store.listAlbums()[0]!.missingSince).toBeNull();
  });

  it("marks the old identity missing (never deletes it) when a re-tag changes work_id, keeping a star recoverable", async () => {
    // The precondition a future relink tool depends on: a genuine tag edit changes
    // what work_id an album/track hashes to (sync has no way to know the new row
    // "is" the old one -- see the design doc), so sync just sees a vanished
    // identity and a new one. Nothing may delete the old row, because its star is
    // still attached to it and a relink tool needs that row to still exist to
    // reattach the star later.
    const store = createCatalogStore(db);
    const before = fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]);
    await runSync({ store, library: before, sourceId: 1, connectedSourceIds: [1] });

    const oldAlbum = store.listAlbums()[0]!;
    const oldTrack = store.listTracks(oldAlbum.workId)[0]!;
    db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(oldTrack.workId);

    // Same upstream album (same upstreamId), but its tags changed -- the title Navidrome
    // now reports is different, which is exactly the scenario the design doc's empirical
    // finding covers: Navidrome's own id and reported path are both tag-derived, so
    // upstreamId alone cannot be trusted as continuity either. Only the title changes
    // here; upstreamId "u1" is deliberately kept the same to show that even an unchanged
    // upstream id does not save the identity once tags move the computed work_id.
    const after = fakeLibrary([{ a: album("u1", "In Rainbows (Remastered)"), t: [track("s1", "Nude", 1)] }]);
    const r = await runSync({ store, library: after, sourceId: 1, connectedSourceIds: [1] });

    expect(r.markedMissing).toBe(1);

    // The old album row survives, marked missing, not deleted.
    const survivedOldAlbum = store.getAlbum(oldAlbum.workId);
    expect(survivedOldAlbum).toBeDefined();
    expect(survivedOldAlbum!.missingSince).not.toBeNull();

    // A brand new album row exists under the new identity.
    const newAlbum = store.listAlbums().find((a) => a.workId !== oldAlbum.workId)!;
    expect(newAlbum).toBeDefined();
    expect(newAlbum.title).toBe("In Rainbows (Remastered)");
    expect(newAlbum.missingSince).toBeNull();

    // The star, still keyed on the old (now-missing) track's work_id, was never
    // touched by sync and is still exactly where a relink tool would look for it.
    const star = db.prepare("SELECT work_id FROM stars WHERE work_id = ?").get(oldTrack.workId);
    expect(star).toEqual({ work_id: oldTrack.workId });

    // The old track row underneath the old album survives too, also marked missing.
    const survivedOldTrack = store.listTracks(oldAlbum.workId).find((t) => t.workId === oldTrack.workId);
    expect(survivedOldTrack).toBeDefined();
    expect(survivedOldTrack!.missingSince).not.toBeNull();
  });

  describe("album merge rules", () => {
    // Bad tags in the wild: one album, a different ARTIST on every track, no ALBUMARTIST.
    const shattered = () => fakeLibrary([
      {
        a: { upstreamId: "u1", mbid: null, albumArtist: "ZAYN", title: "Fifty Shades Darker",
             year: 2017, trackCount: 1, durationS: 245, coverArtId: "art-u1" },
        t: [{ upstreamId: "s1", mbid: null, title: "I Don't Wanna Live Forever", artist: "ZAYN",
              disc: 1, track: 1, durationS: 245, path: null, format: "mp3", samplerate: 44100, bitDepth: 16 }],
      },
      {
        a: { upstreamId: "u2", mbid: null, albumArtist: "Halsey", title: "Fifty Shades Darker",
             year: 2017, trackCount: 1, durationS: 226, coverArtId: "art-u2" },
        t: [{ upstreamId: "s2", mbid: null, title: "Not Afraid Anymore", artist: "Halsey",
              disc: 1, track: 2, durationS: 226, path: null, format: "mp3", samplerate: 44100, bitDepth: 16 }],
      },
    ]);

    it("shatters the album without a rule, and collapses it with one", async () => {
      const store = createCatalogStore(db);
      await runSync({ store, library: shattered(), sourceId: 1, connectedSourceIds: [1] });
      expect(store.listAlbums()).toHaveLength(2);

      // The decision, applied where the ids are computed.
      await runSync({
        store, library: shattered(), sourceId: 1, connectedSourceIds: [1],
        mergeRules: new Map([["fifty shades darker", "Various Artists"]]),
      });

      const live = store.listAlbums().filter((a) => a.missingSince === null);
      expect(live).toHaveLength(1);
      expect(live[0]).toMatchObject({ albumArtist: "Various Artists", title: "Fifty Shades Darker" });
      // Both tracks land under it -- track ids take the album artist too, so a rule that
      // redirected only the album would strand them under the artist it exists to discard.
      expect(store.listTracks(live[0]!.workId).map((t) => t.track).sort()).toEqual([1, 2]);
    });

    // The whole reason the decision is stored as a rule rather than as its result: a merge
    // done by rewriting rows is undone by the next sync, which recomputes the same ids from
    // the same unchanged tags.
    it("survives a later sync", async () => {
      const store = createCatalogStore(db);
      const rules = new Map([["fifty shades darker", "Various Artists"]]);
      await runSync({ store, library: shattered(), sourceId: 1, connectedSourceIds: [1], mergeRules: rules });
      await runSync({ store, library: shattered(), sourceId: 1, connectedSourceIds: [1], mergeRules: rules });

      expect(store.listAlbums().filter((a) => a.missingSince === null)).toHaveLength(1);
    });

    // A rule is stored by title, so it reaches every album with that title. Queen's own
    // Platinum Collection must not be refiled because some loose pieces sharing the title were.
    it("leaves another artist's whole album alone", async () => {
      const store = createCatalogStore(db);
      const queen = fakeLibrary([{
        a: { upstreamId: "q", mbid: null, albumArtist: "Queen", title: "The Platinum Collection",
             year: 2000, trackCount: 4, durationS: 800, coverArtId: "art-q" },
        t: ["Bohemian Rhapsody", "Killer Queen", "Flash", "Innuendo"].map((title, i) => ({
          upstreamId: `q${i}`, mbid: null, title, artist: "Queen", disc: 1, track: i + 1, durationS: 200,
          path: null, format: "mp3", samplerate: 44100, bitDepth: 16,
        })),
      }]);
      await runSync({
        store, library: queen, sourceId: 1, connectedSourceIds: [1],
        mergeRules: new Map([["platinum collection", "Various Artists"]]),
      });
      expect(store.listAlbums().filter((a) => a.missingSince === null).map((a) => a.albumArtist)).toEqual(["Queen"]);
    });

    // Several songs by one artist inside a chart compilation are still pieces of it: their
    // numbers sit scattered through the chart, where a real album numbers from 1.
    it("still reaches one artist's several songs inside a chart compilation", async () => {
      const store = createCatalogStore(db);
      const chart = fakeLibrary([{
        a: { upstreamId: "pm", mbid: null, albumArtist: "Post Malone", title: "Billboard Hot 100 Singles Chart",
             year: 2018, trackCount: 5, durationS: 1000, coverArtId: "art-pm" },
        t: [3, 17, 42, 60, 88].map((n, i) => ({
          upstreamId: `pm${i}`, mbid: null, title: `Song ${n}`, artist: "Post Malone", disc: 1, track: n, durationS: 200,
          path: null, format: "mp3", samplerate: 44100, bitDepth: 16,
        })),
      }]);
      await runSync({
        store, library: chart, sourceId: 1, connectedSourceIds: [1],
        mergeRules: new Map([["billboard hot 100 singles chart", "Various Artists"]]),
      });
      expect(store.listAlbums().filter((a) => a.missingSince === null).map((a) => a.albumArtist)).toEqual(["Various Artists"]);
    });

    it("folds in a track that arrives later under a new artist", async () => {
      const store = createCatalogStore(db);
      const rules = new Map([["fifty shades darker", "Various Artists"]]);
      await runSync({ store, library: shattered(), sourceId: 1, connectedSourceIds: [1], mergeRules: rules });

      const grown = fakeLibrary([
        ...([] as { a: UpstreamAlbum; t: UpstreamTrack[] }[]),
        {
          a: { upstreamId: "u3", mbid: null, albumArtist: "Sia", title: "Fifty Shades Darker",
               year: 2017, trackCount: 1, durationS: 252, coverArtId: "art-u3" },
          t: [{ upstreamId: "s3", mbid: null, title: "Helium", artist: "Sia",
                disc: 1, track: 9, durationS: 252, path: null, format: "mp3", samplerate: 44100, bitDepth: 16 }],
        },
      ]);
      await runSync({ store, library: grown, sourceId: 1, connectedSourceIds: [1], mergeRules: rules });

      const live = store.listAlbums().filter((a) => a.missingSince === null);
      expect(live).toHaveLength(1);
      expect(store.listTracks(live[0]!.workId).some((t) => t.title === "Helium")).toBe(true);
    });

    // A fragment carrying its own release MBID would otherwise keep an mb: id and refuse to
    // join the others. A person saying "these are one album" outranks a tagger's release id.
    it("overrides a release MBID on a ruled title", async () => {
      const store = createCatalogStore(db);
      const withMbid = fakeLibrary([
        {
          a: { upstreamId: "u1", mbid: "8f6bd1e4-fbe1-4f50-aa9b-94c450ec0f11", albumArtist: "ZAYN",
               title: "Fifty Shades Darker", year: 2017, trackCount: 1, durationS: 245, coverArtId: "art-u1" },
          t: [{ upstreamId: "s1", mbid: null, title: "One", artist: "ZAYN", disc: 1, track: 1,
                durationS: 245, path: null, format: "mp3", samplerate: 44100, bitDepth: 16 }],
        },
        {
          a: { upstreamId: "u2", mbid: null, albumArtist: "Halsey", title: "Fifty Shades Darker",
               year: 2017, trackCount: 1, durationS: 226, coverArtId: "art-u2" },
          t: [{ upstreamId: "s2", mbid: null, title: "Two", artist: "Halsey", disc: 1, track: 2,
                durationS: 226, path: null, format: "mp3", samplerate: 44100, bitDepth: 16 }],
        },
      ]);

      await runSync({
        store, library: withMbid, sourceId: 1, connectedSourceIds: [1],
        mergeRules: new Map([["fifty shades darker", "Various Artists"]]),
      });

      const live = store.listAlbums().filter((a) => a.missingSince === null);
      expect(live).toHaveLength(1);
      expect(live[0]!.workId.startsWith("mb:")).toBe(false);
    });

    // Shelf-dev, 2026-10-21: Navidrome split Springsteen's Greatest Hits into six albums of one
    // to four songs. None is whole alone, so a "greatest hits" rule filed all six under Various
    // Artists. Together they are his album.
    it("keeps one artist's album that comes in pieces under that artist, whatever the rule", async () => {
      const store = createCatalogStore(db);
      const song = (id: string, artist: string, n: number): UpstreamTrack => ({
        upstreamId: id, mbid: null, title: `Song ${n}`, artist, disc: 1, track: n, durationS: 200,
        path: null, format: "mp3", samplerate: 44100, bitDepth: 16,
      });
      const piece = (id: string, artist: string, ns: number[]) => ({
        a: { upstreamId: id, mbid: null, albumArtist: artist, title: "Greatest Hits",
             year: 1995, trackCount: ns.length, durationS: 200 * ns.length, coverArtId: `art-${id}` },
        t: ns.map((n) => song(`${id}-${n}`, artist, n)),
      });
      const lib = fakeLibrary([
        piece("b1", "Bruce Springsteen", [1]),
        piece("b2", "Bruce Springsteen", [7, 8, 9, 10]),
        piece("tp", "Tom Petty", [2]),
        piece("b3", "Bruce Springsteen", [3, 5]),
        piece("b4", "Bruce Springsteen", [11, 15, 18]),
      ]);
      await runSync({ store, library: lib, sourceId: 1, connectedSourceIds: [1], mergeRules: new Map([["greatest hits", "Various Artists"]]) });

      const live = store.listAlbums().filter((a) => a.missingSince === null);
      const bruce = live.find((a) => a.albumArtist === "Bruce Springsteen");
      expect(bruce).toBeDefined();
      expect(store.listTracks(bruce!.workId).map((t) => t.track).sort((a, b) => a - b)).toEqual([1, 3, 5, 7, 8, 9, 10, 11, 15, 18]);
      // the loose song is still the rule's
      const va = live.find((a) => a.albumArtist === "Various Artists")!;
      expect(store.listTracks(va.workId).map((t) => t.artist)).toEqual(["Tom Petty"]);
    });

    // Shelf-dev: Shania Twain's Greatest Hits is songs 2 to 21, fourteen of them, all hers. A
    // rip that lost its first song is still her album; the chart test (Post Malone) is the
    // half-the-range rule, which this passes.
    it("keeps an artist's album that lacks its first song", async () => {
      const store = createCatalogStore(db);
      const ns = [2, 3, 5, 6, 11, 12, 13, 14, 15, 17, 18, 19, 20, 21];
      const lib = fakeLibrary([{
        a: { upstreamId: "st", mbid: null, albumArtist: "Shania Twain", title: "Greatest Hits",
             year: 2004, trackCount: ns.length, durationS: 200 * ns.length, coverArtId: "art-st" },
        t: ns.map((n) => ({ upstreamId: `st${n}`, mbid: null, title: `Song ${n}`, artist: "Shania Twain", disc: 1, track: n,
                            durationS: 200, path: null, format: "mp3", samplerate: 44100, bitDepth: 16 })),
      }]);
      await runSync({ store, library: lib, sourceId: 1, connectedSourceIds: [1], mergeRules: new Map([["greatest hits", "Various Artists"]]) });
      expect(store.listAlbums().filter((a) => a.missingSince === null).map((a) => a.albumArtist)).toEqual(["Shania Twain"]);
    });

    // However short: the design's "a rip missing its first song" names no length.
    it("keeps a short rip that lacks only its first song", async () => {
      const store = createCatalogStore(db);
      await runSync({
        store, sourceId: 1, connectedSourceIds: [1], mergeRules: new Map([["greatest hits", "Various Artists"]]),
        library: fakeLibrary([piece("di", "Dido", [2, 3, 4, 5]), piece("tp", "Tom Petty", [1])]),
      });

      const dido = liveAlbums(store).filter((a) => a.albumArtist === "Dido");
      expect(dido).toHaveLength(1);
      expect(numbers(store, dido[0]!.workId)).toEqual([2, 3, 4, 5]);
    });

    // Shelf-dev, 2026-10-24: Queen's Greatest Hits, nine songs from 2, with Californication by the
    // Red Hot Chili Peppers mis-tagged into it. The stray is not the album's; Queen's songs are.
    it("a song another act sings, tagged onto an artist's album, does not take the album from them", async () => {
      const store = createCatalogStore(db);
      const queen = piece("q", "Queen", [2, 4, 5, 8, 10, 12, 13, 14, 15]);
      const stray = piece("rhcp", "Queen", [3]);
      stray.t = stray.t.map((t) => ({ ...t, title: "Californication", artist: "Red Hot Chili Peppers" }));
      const r = await runSync({
        store, sourceId: 1, connectedSourceIds: [1], mergeRules: new Map([["greatest hits", "Various Artists"]]),
        library: fakeLibrary([queen, stray, piece("tp", "Tom Petty", [1])]),
      });
      const q = liveAlbums(store).find((a) => a.albumArtist === "Queen")!;
      expect(numbers(store, q.workId)).toEqual([2, 4, 5, 8, 10, 12, 13, 14, 15]);
      const va = liveAlbums(store).find((a) => a.albumArtist === "Various Artists")!;
      expect(store.listTracks(va.workId).map((t) => t.title)).toContain("Californication");
      expect(r.strays).toEqual([expect.objectContaining({ upstreamId: "rhcp-3", albumArtist: "Queen", album: "Greatest Hits", artist: "Red Hot Chili Peppers", title: "Californication" })]);
    });

    // Final review C3: one act's songs 5 to 8 of a merged soundtrack, tagged with the act as album
    // artist, cover their range; they are still the soundtrack's, not a spine of their own.
    it("leaves one act's run of songs inside a merged compilation on it", async () => {
      const store = createCatalogStore(db);
      await runSync({
        store, sourceId: 1, connectedSourceIds: [1], mergeRules: new Map([["twin peaks", "Various Artists"]]),
        library: fakeLibrary([
          piece("va", "Various Artists", [1, 2, 3, 4, 9, 10], { title: "Twin Peaks" }),
          piece("jc", "Julee Cruise", [5, 6, 7, 8], { title: "Twin Peaks" }),
        ]),
      });

      expect(liveAlbums(store).map((a) => a.albumArtist)).toEqual(["Various Artists"]);
      expect(numbers(store, liveAlbums(store)[0]!.workId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });

    // However long the run: the score's eight songs, 9 to 16, are still the soundtrack's.
    it("leaves one act's long run of songs inside a merged compilation on it", async () => {
      const store = createCatalogStore(db);
      await runSync({
        store, sourceId: 1, connectedSourceIds: [1], mergeRules: new Map([["twin peaks", "Various Artists"]]),
        library: fakeLibrary([
          piece("va", "Various Artists", [1, 2, 3, 4, 5, 6, 7, 8], { title: "Twin Peaks" }),
          piece("ab", "Angelo Badalamenti", [9, 10, 11, 12, 13, 14, 15, 16], { title: "Twin Peaks" }),
        ]),
      });

      expect(liveAlbums(store).map((a) => a.albumArtist)).toEqual(["Various Artists"]);
      expect(numbers(store, liveAlbums(store)[0]!.workId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    });

    // Final review C0: pieces kept as their artist's album were filed one by one, each under
    // its own release MBID, so Springsteen's album was back on three spines.
    it("files an artist's album that comes in MBID-tagged pieces as one album", async () => {
      const store = createCatalogStore(db);
      await runSync({
        store, sourceId: 1, connectedSourceIds: [1], mergeRules: new Map([["greatest hits", "Various Artists"]]),
        library: fakeLibrary([
          piece("b1", "Bruce Springsteen", [1, 2], { mbid: "release-a", trackMbids: true }),
          piece("b2", "Bruce Springsteen", [3, 5], { mbid: "release-b" }),
          piece("b3", "Bruce Springsteen", [7, 8, 9, 10]),
          piece("tp", "Tom Petty", [2]),
        ]),
      });

      const bruce = liveAlbums(store).filter((a) => a.albumArtist === "Bruce Springsteen");
      expect(bruce).toHaveLength(1);
      expect(numbers(store, bruce[0]!.workId)).toEqual([1, 2, 3, 5, 7, 8, 9, 10]);
      const va = liveAlbums(store).find((a) => a.albumArtist === "Various Artists")!;
      expect(store.listTracks(va.workId).map((t) => t.artist)).toEqual(["Tom Petty"]);
    });

    // A rule naming the album's own artist is a person saying "these are one album", so it
    // joins them as any rule does -- The Wall's two discs, one MB-tagged, on one spine.
    it("joins an album's pieces under a rule naming its own artist, whatever their MBIDs", async () => {
      const store = createCatalogStore(db);
      await runSync({
        store, sourceId: 1, connectedSourceIds: [1], mergeRules: new Map([["wall", "Pink Floyd"]]),
        library: fakeLibrary([
          piece("w1", "Pink Floyd", [1, 2, 3, 4, 5, 6], { title: "The Wall", mbid: "release-wall", trackMbids: true }),
          piece("w2", "Pink Floyd", [1, 2, 3, 4, 5, 6], { title: "The Wall", disc: 2 }),
        ]),
      });

      const live = liveAlbums(store);
      expect(live).toHaveLength(1);
      expect(live[0]!.workId.startsWith("mb:")).toBe(false);
      expect(store.listTracks(live[0]!.workId)).toHaveLength(12);
    });

    // Atom Heart Mother came as a Various Artists piece and a Pink Floyd one. Under a rule naming
    // Pink Floyd, their own pieces go to the rule however their album artist is spelled.
    it("files every spelling of a rule's own artist under the rule, with the rest of the album", async () => {
      const store = createCatalogStore(db);
      const va = piece("va", "Various Artists", [6], { title: "Atom Heart Mother" });
      await runSync({
        store, sourceId: 1, connectedSourceIds: [1], mergeRules: new Map([["atom heart mother", "Pink Floyd"]]),
        library: fakeLibrary([
          { a: va.a, t: va.t.map((t) => ({ ...t, artist: "Pink Floyd" })) },
          piece("pf", "Pink Floyd feat. Ron Geesin", [1, 2, 3, 4, 5], { title: "Atom Heart Mother" }),
        ]),
      });

      const live = liveAlbums(store);
      expect(live.map((a) => a.albumArtist)).toEqual(["Pink Floyd"]);
      expect(numbers(store, live[0]!.workId)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    // Final review C1: a piece whole on its own was filed before the rest were looked at, so the
    // others, too few alone, went to the rule -- songs the person never saw in its proposal.
    it("keeps the rest of an artist's album with the piece of it that is whole alone", async () => {
      const store = createCatalogStore(db);
      await runSync({
        store, sourceId: 1, connectedSourceIds: [1], mergeRules: new Map([["greatest hits", "Various Artists"]]),
        library: fakeLibrary([
          piece("b1", "Bruce Springsteen", [1, 2, 3, 4]),
          piece("b2", "Bruce Springsteen", [7]),
          piece("b3", "Bruce Springsteen", [9, 10]),
          piece("tp", "Tom Petty", [2]),
          piece("bj", "Bon Jovi", [5]),
        ]),
      });

      const bruce = liveAlbums(store).filter((a) => a.albumArtist === "Bruce Springsteen");
      expect(bruce).toHaveLength(1);
      expect(numbers(store, bruce[0]!.workId)).toEqual([1, 2, 3, 4, 7, 9, 10]);
      const va = liveAlbums(store).find((a) => a.albumArtist === "Various Artists")!;
      expect(store.listTracks(va.workId).map((t) => t.artist).sort()).toEqual(["Bon Jovi", "Tom Petty"]);
    });

    // Changing an album's id detaches whatever points at it, so a piece whole on its own keeps
    // the ids its own tags give it, MBIDs and all. Its artist's stray piece joins it there.
    it("keeps the mb: ids of an album whole on its own, and files its artist's stray piece onto it", async () => {
      const store = createCatalogStore(db);
      const pieces = [
        piece("q", "Queen", [1, 2, 3, 4], { title: "The Platinum Collection", mbid: "release-q", trackMbids: true }),
        piece("q5", "Queen", [5], { title: "The Platinum Collection" }),
        piece("la", "Louis Armstrong", [1], { title: "The Platinum Collection" }),
      ];
      await runSync({ store, library: fakeLibrary(pieces), sourceId: 1, connectedSourceIds: [1] });
      const before = store.listTracks("mb:release-q").map((t) => t.workId);
      expect(before).toHaveLength(4);

      await runSync({
        store, library: fakeLibrary(pieces), sourceId: 1, connectedSourceIds: [1],
        mergeRules: new Map([["platinum collection", "Various Artists"]]),
      });

      const queen = liveAlbums(store).filter((a) => a.albumArtist === "Queen");
      expect(queen.map((a) => a.workId)).toEqual(["mb:release-q"]);
      expect(store.listTracks("mb:release-q").filter((t) => t.track <= 4).map((t) => t.workId)).toEqual(before);
      expect(numbers(store, "mb:release-q")).toEqual([1, 2, 3, 4, 5]);
      const va = liveAlbums(store).find((a) => a.albumArtist === "Various Artists")!;
      expect(store.listTracks(va.workId).map((t) => t.artist)).toEqual(["Louis Armstrong"]);
    });

    it("leaves every other album alone", async () => {
      const store = createCatalogStore(db);
      await runSync({
        store, library: fakeLibrary([{ a: album("u9", "In Rainbows"), t: [track("s9", "Nude", 1)] }]),
        sourceId: 1, connectedSourceIds: [1],
        mergeRules: new Map([["fifty shades darker", "Various Artists"]]),
      });
      expect(store.listAlbums()[0]).toMatchObject({ albumArtist: "Radiohead", title: "In Rainbows" });
    });
  });

  // confirm() moves stars onto the ids it says the next sync will produce, then retires the old
  // rows. If the sync files the pieces any other way, a star points at no row and drops out of
  // Starred, and nothing can find it again (final review C0).
  describe("a merge confirmed, then synced", () => {
    async function confirmThenSync(pieces: { a: UpstreamAlbum; t: UpstreamTrack[] }[], title: string, artist: string, starred: (t: CatalogTrack) => boolean) {
      const store = createCatalogStore(db);
      const merges = createAlbumMerges({ db, store });
      const library = fakeLibrary(pieces);
      await runSync({ store, library, sourceId: 1, connectedSourceIds: [1] });
      const stars = createStars(db);
      for (const a of store.listAlbums()) for (const t of store.listTracks(a.workId)) if (starred(t)) stars.set(t.workId, "track", true);

      merges.confirm(title, artist);
      await runSync({ store, library, sourceId: 1, connectedSourceIds: [1], mergeRules: merges.rulesMap() });
      merges.retireMergedFragments();
      return store;
    }

    /** Each starred song: whose album it is on, and whether that row and its album are live. */
    const starredRows = (store: ReturnType<typeof createCatalogStore>) =>
      (db.prepare("SELECT work_id FROM stars ORDER BY work_id").all() as { work_id: string }[]).map(({ work_id }) => {
        const t = store.getTrack(work_id);
        const a = t && store.getAlbum(t.albumWorkId);
        return { title: t?.title, on: a?.albumArtist, live: t?.missingSince === null && a?.missingSince === null };
      }).sort((x, y) => (x.title ?? "").localeCompare(y.title ?? ""));

    it("keeps a star on a playable song when a rule names the album's own artist (The Wall)", async () => {
      const store = await confirmThenSync([
        piece("w1", "Pink Floyd", [1, 2, 3, 4, 5, 6], { title: "The Wall", mbid: "release-wall", trackMbids: true }),
        piece("w2", "Pink Floyd", [1, 2, 3, 4, 5, 6], { title: "The Wall", disc: 2 }),
      ], "The Wall", "Pink Floyd", (t) => t.title === "Song 6" && t.disc === 1);

      expect(starredRows(store)).toEqual([{ title: "Song 6", on: "Pink Floyd", live: true }]);
      expect(store.starredTracks().map((t) => t.title)).toEqual(["Song 6"]);
    });

    it("keeps a star on a playable song of an artist's album that came in MBID-tagged pieces", async () => {
      const store = await confirmThenSync([
        piece("b1", "Bruce Springsteen", [1, 2], { mbid: "release-a", trackMbids: true }),
        piece("b2", "Bruce Springsteen", [3, 5], { mbid: "release-b" }),
        piece("b3", "Bruce Springsteen", [7, 8, 9, 10]),
        piece("tp", "Tom Petty", [2]),
        piece("bj", "Bon Jovi", [5]),
      ], "Greatest Hits", "Various Artists", (t) => t.artist === "Bruce Springsteen" && [2, 5, 8].includes(t.track));

      expect(starredRows(store)).toEqual(["Song 2", "Song 5", "Song 8"].map((title) => ({ title, on: "Bruce Springsteen", live: true })));
      expect(liveAlbums(store).filter((a) => a.albumArtist === "Bruce Springsteen")).toHaveLength(1);
    });

    // The sync files a hidden album too, so confirm() has to count it when it decides.
    it("keeps a star on a playable song of an artist's album one of whose pieces is hidden", async () => {
      const store = createCatalogStore(db);
      const merges = createAlbumMerges({ db, store });
      const library = fakeLibrary([
        piece("b1", "Bruce Springsteen", [1, 2, 3], { mbid: "release-a" }),
        piece("b2", "Bruce Springsteen", [4, 5, 6, 7]),
        piece("tp", "Tom Petty", [2]),
      ]);
      await runSync({ store, library, sourceId: 1, connectedSourceIds: [1] });
      store.setAlbumHidden("mb:release-a", true);
      const five = liveAlbums(store).flatMap((a) => store.listTracks(a.workId)).find((t) => t.artist === "Bruce Springsteen" && t.track === 5)!;
      createStars(db).set(five.workId, "track", true);

      merges.confirm("Greatest Hits", "Various Artists");
      await runSync({ store, library, sourceId: 1, connectedSourceIds: [1], mergeRules: merges.rulesMap() });
      merges.retireMergedFragments();

      expect(starredRows(store)).toEqual([{ title: "Song 5", on: "Bruce Springsteen", live: true }]);
    });

    it("keeps a star on a playable song of an artist's album whose biggest piece is whole alone", async () => {
      const store = await confirmThenSync([
        piece("b1", "Bruce Springsteen", [1, 2, 3, 4], { mbid: "release-a", trackMbids: true }),
        piece("b2", "Bruce Springsteen", [7], { trackMbids: true }),
        piece("b3", "Bruce Springsteen", [9, 10]),
        piece("tp", "Tom Petty", [2]),
      ], "Greatest Hits", "Various Artists", (t) => t.artist === "Bruce Springsteen" && [2, 7, 9].includes(t.track));

      expect(starredRows(store)).toEqual(["Song 2", "Song 7", "Song 9"].map((title) => ({ title, on: "Bruce Springsteen", live: true })));
      expect(liveAlbums(store).filter((a) => a.albumArtist === "Bruce Springsteen").map((a) => a.workId)).toEqual(["mb:release-a"]);
      expect(numbers(store, "mb:release-a")).toEqual([1, 2, 3, 4, 7, 9, 10]);
    });
  });
  /**
   * The shelf bug, exactly. Navidrome's boot rescan reported 2500 of ~3400 albums --
   * 73%, which sails past the 0.5 fraction guard -- and the not-yet-scanned 27% were stamped
   * missing. The deterministic fix is to notice Navidrome says it is scanning and mark nothing.
   */
  it("marks nothing missing while the upstream reports it is scanning, even above the fraction guard", async () => {
    const store = createCatalogStore(db);
    const full = Array.from({ length: 10 }, (_, i) =>
      ({ a: album(`u${i}`, `Album ${i}`), t: [track(`s${i}`, `T${i}`, 1)] }));
    await runSync({ store, library: fakeLibrary(full), sourceId: 1, connectedSourceIds: [1] });

    // 8 of 10 = 80%, comfortably past 0.5. Without the scan gate this marks the other 2 missing.
    const midScan = scanningLibrary(full.slice(0, 8), true);
    const r = await runSync({ store, library: midScan, sourceId: 1, connectedSourceIds: [1] });

    expect(r).toMatchObject({ markedMissing: 0, declined: true });
    expect(r.declinedReason).toMatch(/scan/i);
    for (const a of store.listAlbums()) expect(a.missingSince).toBeNull();
  });

  it("still upserts what it saw during a scan -- a new album appears, nothing is expired", async () => {
    const store = createCatalogStore(db);
    await runSync({ store, library: fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]), sourceId: 1, connectedSourceIds: [1] });

    const scanning = scanningLibrary([
      { a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] },
      { a: album("u2", "The Bends"), t: [track("s2", "Bones", 1)] },
    ], true);
    await runSync({ store, library: scanning, sourceId: 1, connectedSourceIds: [1] });

    // The new album is present (upsert ran); nothing is missing (markMissing was skipped).
    expect(store.listAlbums().map((a) => a.title).sort()).toEqual(["In Rainbows", "The Bends"]);
    for (const a of store.listAlbums()) expect(a.missingSince).toBeNull();
  });

  it("marks missing as normal when the upstream reports it is NOT scanning", async () => {
    const store = createCatalogStore(db);
    const two = scanningLibrary([
      { a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] },
      { a: album("u2", "Amnesiac"), t: [track("s2", "Pyramid Song", 1)] },
    ], false);
    await runSync({ store, library: two, sourceId: 1, connectedSourceIds: [1] });

    // One album genuinely gone, scan complete: this is a real deletion and must be caught.
    const one = scanningLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }], false);
    const r = await runSync({ store, library: one, sourceId: 1, connectedSourceIds: [1] });
    expect(r.markedMissing).toBe(1);
    expect(store.listAlbums().find((a) => a.title === "Amnesiac")!.missingSince).not.toBeNull();
  });

  it("falls back to the fraction guard when scanStatus itself throws", async () => {
    const store = createCatalogStore(db);
    const three = fakeLibrary([
      { a: album("u1", "A"), t: [track("s1", "x", 1)] },
      { a: album("u2", "B"), t: [track("s2", "y", 1)] },
      { a: album("u3", "C"), t: [track("s3", "z", 1)] },
    ]);
    await runSync({ store, library: three, sourceId: 1, connectedSourceIds: [1] });

    const broken: LibraryProvider = {
      ...fakeLibrary([{ a: album("u1", "A"), t: [track("s1", "x", 1)] }]),
      scanStatus: async () => { throw new Error("status unreachable"); },
    };
    // A broken status call must not make things worse: the fraction guard still catches the
    // 1-of-3 drop exactly as it does today.
    const r = await runSync({ store, library: broken, sourceId: 1, connectedSourceIds: [1] });
    expect(r).toMatchObject({ markedMissing: 0, declined: true });
    for (const a of store.listAlbums()) expect(a.missingSince).toBeNull();
  });
});

describe("an album the library reports in fragments", () => {
  // A compilation filed under each track's artist folder comes back from the library as one
  // "album" per folder, all with the same album artist and title -- so all one work_id.
  const fragment = (id: string, tracks: UpstreamTrack[]): { a: UpstreamAlbum; t: UpstreamTrack[] } => ({
    a: { upstreamId: id, mbid: null, albumArtist: "Various Artists", title: "Now 55 - CD 2", year: 2003,
      trackCount: tracks.length, durationS: tracks.reduce((s, t) => s + t.durationS, 0), coverArtId: `art-${id}` },
    t: tracks,
  });
  const t = (id: string, n: number, durationS: number): UpstreamTrack => ({
    upstreamId: id, mbid: null, title: `Song ${n}`, artist: `Artist ${n}`, disc: 1, track: n,
    durationS, path: null, format: "mp3", samplerate: 44100, bitDepth: 16,
  });

  it("counts every fragment's tracks, not just the last fragment's", async () => {
    const store = createCatalogStore(db);
    const library = fakeLibrary([
      fragment("f1", [t("s1", 1, 234), t("s2", 2, 168)]),
      fragment("f2", [t("s3", 3, 244)]),
      fragment("f3", [t("s4", 4, 208), t("s5", 5, 188)]),
    ]);
    await runSync({ store, library, sourceId: 1, connectedSourceIds: [1] });
    const [only] = store.listAlbums();
    expect(store.listAlbums()).toHaveLength(1);
    expect(only).toMatchObject({ trackCount: 5, durationS: 234 + 168 + 244 + 208 + 188 });
  });

  it("heals a stale count on the next sync", async () => {
    const store = createCatalogStore(db);
    const library = fakeLibrary([fragment("f1", [t("s1", 1, 100)]), fragment("f2", [t("s2", 2, 100)])]);
    await runSync({ store, library, sourceId: 1, connectedSourceIds: [1] });
    db.prepare("UPDATE albums SET track_count = 1, duration_s = 100").run();
    await runSync({ store, library, sourceId: 1, connectedSourceIds: [1] });
    expect(store.listAlbums()[0]).toMatchObject({ trackCount: 2, durationS: 200 });
  });

  it("leaves an ordinary album's count as the library reported it", async () => {
    const store = createCatalogStore(db);
    await runSync({ store, library: fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }]), sourceId: 1, connectedSourceIds: [1] });
    expect(store.listAlbums()[0]).toMatchObject({ trackCount: 1, durationS: 200 });
  });

  it("a correction survives a resync and decides the ids", async () => {
    const store = createCatalogStore(db);
    const corrections = createCorrections(db);
    corrections.add([{ upstreamId: "s2", field: "disc", value: "2", was: "1", findingId: "discs:x", madeAt: "2026-10-23T20:00:00.000Z" }]);
    const library = fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1), track("s2", "Faust Arp", 1)] }]);
    const want = trackWorkId({ albumArtist: "Radiohead", album: "In Rainbows", disc: 2, track: 1, title: "Faust Arp" });
    for (let i = 0; i < 2; i++) {
      await runSync({ store, library, sourceId: 1, connectedSourceIds: [1], corrections });
      const t = store.listTracks(store.listAlbums()[0]!.workId).find((x) => x.title === "Faust Arp")!;
      expect([t.disc, t.workId]).toEqual([2, want]);
    }
  });

  // Shelf-dev, 2026-10-24: six worse copies set aside from RHCP's Californication, and the stray
  // Californication from Queen's Greatest Hits -- the files gone, their albums still read. Sync
  // retired whole albums only, so the songs stayed listed.
  describe("a song whose file has gone from an album still there", () => {
    const lib3 = (keep: string[]) => fakeLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1), track("s2", "Faust Arp", 2), track("s3", "Reckoner", 3)].filter((t) => keep.includes(t.upstreamId)) }]);
    const titles = (store: ReturnType<typeof createCatalogStore>) =>
      (db.prepare("SELECT title, missing_since m FROM tracks ORDER BY title").all() as { title: string; m: string | null }[]).map((r) => `${r.title}${r.m ? " (missing)" : ""}`);

    it("is removed when nothing points at it", async () => {
      const store = createCatalogStore(db);
      await runSync({ store, library: lib3(["s1", "s2", "s3"]), sourceId: 1, connectedSourceIds: [1] });
      await runSync({ store, library: lib3(["s1", "s3"]), sourceId: 1, connectedSourceIds: [1] });
      expect(titles(store)).toEqual(["Nude", "Reckoner"]);
      expect(store.listAlbums()[0]).toMatchObject({ trackCount: 2 });
    });

    it("is kept, missing, when a star points at it", async () => {
      const store = createCatalogStore(db);
      await runSync({ store, library: lib3(["s1", "s2", "s3"]), sourceId: 1, connectedSourceIds: [1] });
      const id = (db.prepare("SELECT work_id FROM tracks WHERE upstream_id = 's2'").get() as { work_id: string }).work_id;
      db.prepare("INSERT INTO stars (work_id, kind) VALUES (?, 'track')").run(id);
      await runSync({ store, library: lib3(["s1", "s3"]), sourceId: 1, connectedSourceIds: [1] });
      expect(titles(store)).toEqual(["Faust Arp (missing)", "Nude", "Reckoner"]);
    });

    it("a file that moved to another album is a copy, left for the library check", async () => {
      const store = createCatalogStore(db);
      await runSync({ store, library: lib3(["s1", "s2", "s3"]), sourceId: 1, connectedSourceIds: [1] });
      const moved = fakeLibrary([
        { a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1), track("s3", "Reckoner", 3)] },
        { a: album("u2", "Faust Arp Single"), t: [track("s2", "Faust Arp", 1)] },
      ]);
      await runSync({ store, library: moved, sourceId: 1, connectedSourceIds: [1] });
      expect((db.prepare("SELECT count(*) n FROM tracks WHERE upstream_id = 's2' AND missing_since IS NULL").get() as { n: number }).n).toBe(2);
    });

    it("not when the sync declined (a scan running)", async () => {
      const store = createCatalogStore(db);
      await runSync({ store, library: lib3(["s1", "s2", "s3"]), sourceId: 1, connectedSourceIds: [1] });
      await runSync({ store, library: scanningLibrary([{ a: album("u1", "In Rainbows"), t: [track("s1", "Nude", 1)] }], true), sourceId: 1, connectedSourceIds: [1] });
      expect(titles(store)).toEqual(["Faust Arp", "Nude", "Reckoner"]);
    });
  });
});

describe("runSync: each song's source is the one whose folder holds it", () => {
  // shelf, 2026-10-26: every row was filed under the local source (/music), whose folder
  // holds the NAS share's (/music/nas/2) too, so a NAS that dropped never showed greyed and its
  // albums counted as local ones the sync could mark missing.
  const LOCAL = 1;
  let NAS: number;
  beforeEach(() => {
    NAS = Number(db.prepare("INSERT INTO sources (kind, label, path, state) VALUES ('smb', 'Nas', '/music/nas/2', 'connected')").run().lastInsertRowid);
  });
  const folders = () => [{ id: LOCAL, path: "/music" }, { id: NAS, path: "/music/nas/2/" }];
  const at = (t: UpstreamTrack, path: string | null): UpstreamTrack => ({ ...t, path });
  const onNas = { a: album("n1", "Amnesiac"), t: [at(track("ns1", "Pyramid Song", 1), "/music/nas/2/Radiohead/Amnesiac/01.flac")] };
  const onLocal = { a: album("l1", "In Rainbows"), t: [at(track("ls1", "Nude", 1), "/music/Radiohead/In Rainbows/01.flac")] };

  it("files a song and its album under the nearest source folder, and a song with no path under the fallback", async () => {
    const store = createCatalogStore(db);
    const noPath = { a: album("x1", "Kid A"), t: [track("xs1", "Idioteque", 1)] };
    await runSync({ store, library: fakeLibrary([onNas, onLocal, noPath]), sourceId: LOCAL, sources: folders(), connectedSourceIds: [LOCAL, NAS] });
    const byTitle = (title: string) => store.listAlbums().find((a) => a.title === title)!;
    expect(byTitle("Amnesiac").sourceId).toBe(NAS);
    expect(store.listTracks(byTitle("Amnesiac").workId)[0]!.sourceId).toBe(NAS);
    expect(byTitle("In Rainbows").sourceId).toBe(LOCAL);
    expect(store.listTracks(byTitle("In Rainbows").workId)[0]!.sourceId).toBe(LOCAL);
    expect(byTitle("Kid A").sourceId).toBe(LOCAL);
  });

  it("does not take a folder that only shares a prefix with the share's", async () => {
    const store = createCatalogStore(db);
    const lookalike = { a: album("y1", "Hail to the Thief"), t: [at(track("ys1", "2 + 2 = 5", 1), "/music/nas/20/Radiohead/01.flac")] };
    await runSync({ store, library: fakeLibrary([lookalike]), sourceId: LOCAL, sources: folders(), connectedSourceIds: [LOCAL, NAS] });
    expect(store.listAlbums()[0]!.sourceId).toBe(LOCAL);
  });

  it("files an album under the source most of its songs are on", async () => {
    const store = createCatalogStore(db);
    const mixed = { a: { ...album("m1", "OK Computer"), trackCount: 3 }, t: [
      at(track("ms1", "Airbag", 1), "/music/nas/2/Radiohead/OKC/01.flac"),
      at(track("ms2", "Paranoid Android", 2), "/music/nas/2/Radiohead/OKC/02.flac"),
      at(track("ms3", "Subterranean", 3), "/music/Radiohead/OKC/03.flac"),
    ] };
    await runSync({ store, library: fakeLibrary([mixed]), sourceId: LOCAL, sources: folders(), connectedSourceIds: [LOCAL, NAS] });
    const a = store.listAlbums()[0]!;
    expect(a.sourceId).toBe(NAS);
    expect(store.listTracks(a.workId).map((t) => t.sourceId)).toEqual([NAS, NAS, LOCAL]);
  });

  it("never marks a dropped share's albums missing while the local source answers", async () => {
    // The share drops: the prober has it down, only the local source is connected, and the index
    // lists none of the share's albums. Not the fraction guard's doing -- it is switched off here.
    const store = createCatalogStore(db);
    await runSync({ store, library: fakeLibrary([onNas, onLocal]), sourceId: LOCAL, sources: folders(), connectedSourceIds: [LOCAL, NAS] });
    const r = await runSync({ store, library: fakeLibrary([onLocal]), sourceId: LOCAL, sources: folders(), connectedSourceIds: [LOCAL], minObservedFraction: 0 });
    expect(r.markedMissing).toBe(0);
    expect(store.listAlbums().every((a) => a.missingSince === null)).toBe(true);
    expect(store.listTracks(store.listAlbums().find((a) => a.title === "Amnesiac")!.workId)[0]!.missingSince).toBeNull();
  });

  it("still marks an album gone from a connected share missing", async () => {
    const store = createCatalogStore(db);
    await runSync({ store, library: fakeLibrary([onNas, onLocal]), sourceId: LOCAL, sources: folders(), connectedSourceIds: [LOCAL, NAS] });
    const r = await runSync({ store, library: fakeLibrary([onLocal]), sourceId: LOCAL, sources: folders(), connectedSourceIds: [LOCAL, NAS], minObservedFraction: 0 });
    expect(r.markedMissing).toBe(1);
  });
});
