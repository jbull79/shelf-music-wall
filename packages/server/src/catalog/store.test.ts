import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createCatalogStore } from "./store.js";
import { createStars } from "../collection/stars.js";

let dir: string; let db: Database;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-cat-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const album = {
  workId: "h1:aaaaaaaaaaaaaaaa", albumArtist: "Radiohead", title: "In Rainbows",
  year: 2007, trackCount: 10, durationS: 2559, upstreamId: "u1",
  artHash: null, sourceId: 1, missingSince: null,
};

describe("catalog store", () => {
  it("upserts an album and reads it back", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album);
    expect(s.getAlbum(album.workId)).toMatchObject({ title: "In Rainbows", year: 2007 });
  });

  it("updates rather than duplicating on a second upsert", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album);
    s.upsertAlbum({ ...album, title: "In Rainbows (Remaster)" });
    expect(s.listAlbums()).toHaveLength(1);
    expect(s.getAlbum(album.workId)!.title).toBe("In Rainbows (Remaster)");
  });

  it("lists tracks in disc then track order", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album);
    const t = (n: number, d = 1) => ({
      workId: `h1:t${d}${n}`, albumWorkId: album.workId, title: `T${n}`, artist: "Radiohead",
      disc: d, track: n, durationS: 100, upstreamId: `s${n}`, missingSince: null,
    });
    s.upsertTrack(t(2)); s.upsertTrack(t(1)); s.upsertTrack(t(1, 2));
    expect(s.listTracks(album.workId).map((x) => [x.disc, x.track]))
      .toEqual([[1, 1], [1, 2], [2, 1]]);
  });

  it("marks unseen rows missing without deleting them", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album);
    s.upsertAlbum({ ...album, workId: "h1:bbbbbbbbbbbbbbbb", title: "Amnesiac" });
    const marked = s.markMissing(new Set([album.workId]), [1], "2026-08-30T00:00:00Z");
    expect(marked).toBe(1);
    expect(s.listAlbums()).toHaveLength(2);
    expect(s.getAlbum("h1:bbbbbbbbbbbbbbbb")!.missingSince).toBe("2026-08-30T00:00:00Z");
    expect(s.getAlbum(album.workId)!.missingSince).toBeNull();
  });

  it("only marks rows belonging to the sources it was told are connected", () => {
    const s = createCatalogStore(db);
    db.prepare("INSERT INTO sources (id, kind, label, path) VALUES (2,'smb','NAS','/nas')").run();
    s.upsertAlbum(album);
    s.upsertAlbum({ ...album, workId: "h1:nas1", title: "On The NAS", sourceId: 2 });
    const marked = s.markMissing(new Set(), [1], "2026-08-30T00:00:00Z");
    expect(marked).toBe(1);
    expect(s.getAlbum("h1:nas1")!.missingSince).toBeNull();
  });

  it("never marks a row whose source is unknown, whatever sources are connected", () => {
    // NULL IN (...) is never true in SQL, so a row with no source is permanently exempt.
    // That is the safe direction — it fails towards "never expire" rather than "expire
    // everything" — and this test exists so that anyone "tidying" the WHERE clause into
    // `OR source_id IS NULL` breaks a test instead of silently greying out a library.
    const s = createCatalogStore(db);
    s.upsertAlbum({ ...album, workId: "h1:nosource", sourceId: null });
    s.upsertAlbum(album);

    expect(s.markMissing(new Set(), [1], "2026-08-30T00:00:00Z")).toBe(1);
    expect(s.getAlbum("h1:nosource")!.missingSince).toBeNull();

    // Still exempt even when every source id is offered.
    expect(s.markMissing(new Set(), [1, 2, 3, 4, 5], "2026-08-30T00:00:00Z")).toBe(0);
    expect(s.getAlbum("h1:nosource")!.missingSince).toBeNull();
  });

  it("records the art hash so the UI can cache-bust its art URLs", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album);
    expect(s.getAlbum(album.workId)!.artHash).toBeNull();
    s.setArtHash(album.workId, "abc123def4567890");
    expect(s.getAlbum(album.workId)!.artHash).toBe("abc123def4567890");
    // A coverless album records null rather than keeping a stale hash.
    s.setArtHash(album.workId, null);
    expect(s.getAlbum(album.workId)!.artHash).toBeNull();
  });

  it("upserts an album and its tracks in a single transaction, so one bad track rolls back the album too", () => {
    // Sync runs 900+ of these per cycle today; per-album transactions (not per-row,
    // and not one whole-run transaction) are what keeps a cycle to one commit per
    // album while still preserving all-or-nothing per album. A foreign-key violation
    // on the track is a real, enforced failure (foreign_keys = ON) that forces
    // better-sqlite3's db.transaction() to roll back everything it did, including the
    // album row -- which only happens if both writes share one transaction.
    const s = createCatalogStore(db);
    const badTrack = {
      workId: "h1:track-bad", albumWorkId: "h1:does-not-exist-anywhere", title: "T",
      artist: "Radiohead", disc: 1, track: 1, durationS: 100, upstreamId: null, missingSince: null,
    };
    expect(() => s.upsertAlbumWithTracks(album, [badTrack])).toThrow(/FOREIGN KEY/i);
    expect(s.getAlbum(album.workId)).toBeUndefined();
  });

  it("upserts an album with all its tracks visible after the call returns", () => {
    const s = createCatalogStore(db);
    const t = (n: number) => ({
      workId: `h1:tx${n}`, albumWorkId: album.workId, title: `T${n}`, artist: "Radiohead",
      disc: 1, track: n, durationS: 100, upstreamId: `s${n}`, missingSince: null,
    });
    s.upsertAlbumWithTracks(album, [t(1), t(2)]);
    expect(s.getAlbum(album.workId)).toBeDefined();
    expect(s.listTracks(album.workId)).toHaveLength(2);
  });

  it("persists mbid and disc_count on an album, and the provider-supplied track fields", () => {
    // Plan 2's expanded-album metadata block renders "format · source", which needs
    // these to actually reach SQLite instead of persisting as NULL forever.
    const s = createCatalogStore(db);
    s.upsertAlbum({ ...album, mbid: "rg-abc-123", discCount: 2 });
    const stored = s.getAlbum(album.workId)!;
    expect(stored.mbid).toBe("rg-abc-123");
    expect(stored.discCount).toBe(2);

    s.upsertTrack({
      workId: "h1:trackfields", albumWorkId: album.workId, title: "Nude", artist: "Radiohead",
      disc: 1, track: 1, durationS: 200, upstreamId: "s1", missingSince: null,
      mbid: "rt-def-456", path: "/music/Radiohead/In Rainbows/01 Nude.flac",
      format: "flac", samplerate: 44100, bitDepth: 16, bitRate: 1411, sourceId: 1,
    });
    const track = s.listTracks(album.workId).find((t) => t.workId === "h1:trackfields")!;
    expect(track).toMatchObject({
      mbid: "rt-def-456", path: "/music/Radiohead/In Rainbows/01 Nude.flac",
      format: "flac", samplerate: 44100, bitDepth: 16, bitRate: 1411, sourceId: 1,
    });
  });

  it("defaults the new upstream-metadata fields to null (or 1 for disc_count) when omitted", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album);
    expect(s.getAlbum(album.workId)).toMatchObject({ mbid: null, discCount: 1 });

    s.upsertTrack({
      workId: "h1:trackdefaults", albumWorkId: album.workId, title: "T", artist: "Radiohead",
      disc: 1, track: 1, durationS: 100, upstreamId: null, missingSince: null,
    });
    const track = s.listTracks(album.workId).find((t) => t.workId === "h1:trackdefaults")!;
    expect(track).toMatchObject({
      mbid: null, path: null, format: null, samplerate: null, bitDepth: null, bitRate: null, sourceId: null,
    });
  });

  it("clears missing when a row reappears", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum({ ...album, missingSince: "2026-01-01T00:00:00Z" });
    s.clearMissing(album.workId);
    expect(s.getAlbum(album.workId)!.missingSince).toBeNull();
  });
});

describe("hiding without deleting", () => {
  it("takes an album off listAlbums but keeps it in the catalogue", () => {
    const store = createCatalogStore(db);
    store.upsertAlbum({
      workId: "h1:hide", albumArtist: "X", title: "Y", year: 2020, trackCount: 1,
      durationS: 100, upstreamId: "u", artHash: null, sourceId: 1, missingSince: null,
    });
    expect(store.listAlbums().some((a) => a.workId === "h1:hide")).toBe(true);

    expect(store.setAlbumHidden("h1:hide", true)).toBe(true);
    expect(store.listAlbums().some((a) => a.workId === "h1:hide")).toBe(false);
    expect(store.getAlbum("h1:hide")).toBeDefined();
    expect(store.listHiddenAlbums().map((a) => a.workId)).toEqual(["h1:hide"]);
  });

  // The whole reason this exists rather than deletion: the file is still there, a re-sync
  // re-reports it, and the decision to hide it must stand regardless.
  it("stays hidden across a re-sync that re-reports the same album", () => {
    const store = createCatalogStore(db);
    const album = {
      workId: "h1:keep", albumArtist: "X", title: "Y", year: 2020, trackCount: 1,
      durationS: 100, upstreamId: "u", artHash: null, sourceId: 1, missingSince: null,
    };
    store.upsertAlbum(album);
    store.setAlbumHidden("h1:keep", true);

    // Exactly what sync does when the files are still on disk.
    store.upsertAlbum({ ...album, title: "Y (retagged)" });

    expect(store.listAlbums().some((a) => a.workId === "h1:keep")).toBe(false);
    expect(store.getAlbum("h1:keep")!.hiddenAt).not.toBeNull();
    expect(store.getAlbum("h1:keep")!.title).toBe("Y (retagged)");
  });

  it("unhiding brings it back exactly as it was", () => {
    const store = createCatalogStore(db);
    store.upsertAlbum({
      workId: "h1:back", albumArtist: "X", title: "Y", year: 2020, trackCount: 1,
      durationS: 100, upstreamId: "u", artHash: null, sourceId: 1, missingSince: null,
    });
    store.setAlbumHidden("h1:back", true);
    store.setAlbumHidden("h1:back", false);
    expect(store.listAlbums().some((a) => a.workId === "h1:back")).toBe(true);
    expect(store.listHiddenAlbums()).toEqual([]);
  });

  it("hiding an album hides its tracks, so they do not play", () => {
    const store = createCatalogStore(db);
    store.upsertAlbum({
      workId: "h1:alb2", albumArtist: "X", title: "Y", year: 2020, trackCount: 2,
      durationS: 200, upstreamId: "u", artHash: null, sourceId: 1, missingSince: null,
    });
    store.upsertTrack({
      workId: "h1:t1", albumWorkId: "h1:alb2", title: "A", artist: "X", disc: 1, track: 1,
      durationS: 100, upstreamId: "s1", missingSince: null,
    });
    store.setAlbumHidden("h1:alb2", true);
    expect(store.listTracks("h1:alb2")).toEqual([]);
    expect(store.listTracks("h1:alb2", { includeHidden: true })).toHaveLength(1);
  });

  it("a single track hides without taking the album down", () => {
    const store = createCatalogStore(db);
    store.upsertAlbum({
      workId: "h1:alb3", albumArtist: "X", title: "Y", year: 2020, trackCount: 2,
      durationS: 200, upstreamId: "u", artHash: null, sourceId: 1, missingSince: null,
    });
    for (const [i, id] of ["h1:x1", "h1:x2"].entries()) {
      store.upsertTrack({
        workId: id, albumWorkId: "h1:alb3", title: id, artist: "X", disc: 1, track: i + 1,
        durationS: 100, upstreamId: `s-${id}`, missingSince: null,
      });
    }
    expect(store.setTrackHidden("h1:x1", true)).toBe(true);
    expect(store.listTracks("h1:alb3").map((t) => t.workId)).toEqual(["h1:x2"]);
    expect(store.listAlbums().some((a) => a.workId === "h1:alb3")).toBe(true);
  });
});

describe("random and recent", () => {
  const seed = (s: ReturnType<typeof createCatalogStore>, id: string, over: Partial<typeof album> = {}) =>
    s.upsertAlbum({ ...album, workId: id, title: id, ...over });

  it("randomAlbum returns null on an empty shelf and an album once there is one", () => {
    const s = createCatalogStore(db);
    expect(s.randomAlbum()).toBeNull();
    seed(s, "h1:r1");
    expect(s.randomAlbum()?.workId).toBe("h1:r1");
  });

  it("randomAlbum never returns a hidden or a missing album", () => {
    const s = createCatalogStore(db);
    seed(s, "h1:gone", { missingSince: "2026-08-01T00:00:00Z" });
    seed(s, "h1:hid");
    s.setAlbumHidden("h1:hid", true);
    // The only candidates are excluded, so there is nothing to pick.
    expect(s.randomAlbum()).toBeNull();
  });

  it("recentAlbums lists a played album, newest first, and excludes the unplayed", () => {
    const s = createCatalogStore(db);
    for (const id of ["h1:a", "h1:b"]) {
      seed(s, id);
      s.upsertTrack({
        workId: `${id}:t`, albumWorkId: id, title: "t", artist: "X", disc: 1, track: 1,
        durationS: 100, upstreamId: `u-${id}`, missingSince: null,
      });
    }
    s.recordPlay("h1:a:t", "browser");
    expect(s.recentAlbums(10).map((a) => a.workId)).toEqual(["h1:a"]);
  });
});

describe("topPlayed", () => {
  const seedTrack = (s: ReturnType<typeof createCatalogStore>, id: string, over: Partial<typeof album> = {}) => {
    s.upsertAlbum({ ...album, workId: id, title: id, ...over });
    s.upsertTrack({
      workId: `${id}:t`, albumWorkId: id, title: `${id} song`, artist: "X", disc: 1, track: 1,
      durationS: 100, upstreamId: `u-${id}`, missingSince: null,
    });
    return `${id}:t`;
  };

  it("ranks songs by play count, most first, with the count", () => {
    const s = createCatalogStore(db);
    const a = seedTrack(s, "h1:a");
    const b = seedTrack(s, "h1:b");
    seedTrack(s, "h1:c"); // never played -- must not appear
    for (let i = 0; i < 3; i++) s.recordPlay(a, "browser");
    s.recordPlay(b, "browser");

    const top = s.topPlayed(20);
    expect(top.map((t) => [t.workId, t.playCount])).toEqual([[a, 3], [b, 1]]);
    expect(top[0]!.albumTitle).toBe("h1:a");
  });

  it("a cleared Top 20 counts again from then, and Recent keeps its albums", () => {
    // The owner 2026-10-27: Top 20's Clear list starts it over; the play history itself stays
    const s = createCatalogStore(db);
    const a = seedTrack(s, "h1:a");
    const b = seedTrack(s, "h1:b");
    for (let i = 0; i < 3; i++) s.recordPlay(a, "browser");
    s.clearTopPlayed();
    expect(s.topPlayed(20)).toEqual([]);
    s.recordPlay(b, "browser");
    expect(s.topPlayed(20).map((t) => [t.workId, t.playCount])).toEqual([[b, 1]]);
    expect(s.recentAlbums(10).map((x) => x.workId).sort()).toEqual(["h1:a", "h1:b"], "Recent untouched");
  });

  it("albumPlayCounts counts every play of an album's tracks, by album", () => {
    const s = createCatalogStore(db);
    const a = seedTrack(s, "h1:a");
    const b = seedTrack(s, "h1:b");
    seedTrack(s, "h1:c");
    for (let i = 0; i < 3; i++) s.recordPlay(a, "browser");
    s.recordPlay(b, "browser");
    s.recordPlay("station:9", "sonos");
    expect([...s.albumPlayCounts()].sort()).toEqual([["h1:a", 3], ["h1:b", 1]]);
  });

  it("only real tracks appear -- a station play is never counted here", () => {
    const s = createCatalogStore(db);
    const a = seedTrack(s, "h1:a");
    s.recordPlay(a, "browser");
    // A play_history row whose work_id is not a track (as a station or podcast would be) is
    // dropped by the join, so it can never reach the list.
    s.recordPlay("station:9", "sonos");
    expect(s.topPlayed(20).map((t) => t.workId)).toEqual([a]);
  });

  it("excludes hidden and missing tracks", () => {
    const s = createCatalogStore(db);
    const a = seedTrack(s, "h1:a");
    const b = seedTrack(s, "h1:b");
    s.recordPlay(a, "browser");
    s.recordPlay(b, "browser");
    s.setTrackHidden(a, true);
    expect(s.topPlayed(20).map((t) => t.workId)).toEqual([b]);
  });

  it("returns at most the requested number", () => {
    const s = createCatalogStore(db);
    for (let i = 0; i < 25; i++) s.recordPlay(seedTrack(s, `h1:n${i}`), "browser");
    expect(s.topPlayed(20)).toHaveLength(20);
  });
});

describe("upgraded-art review list", () => {
  it("shows remote-sourced art awaiting a verdict, and drops it once ruled on", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum({ ...album, workId: "h1:up" });
    db.prepare("UPDATE albums SET art_source = 'remote:musicbrainz:x' WHERE work_id = ?").run("h1:up");
    expect(s.listUpgraded().map((a) => a.workId)).toContain("h1:up");

    // Keeping (or reverting) locks it -- a person has ruled -- so it leaves the review list.
    s.setArtLocked("h1:up", true);
    expect(s.listUpgraded().map((a) => a.workId)).not.toContain("h1:up");
  });

  describe("search across albums, songs and artists", () => {
    const seed = (s: ReturnType<typeof createCatalogStore>) => {
      s.upsertAlbumWithTracks(
        { ...album, workId: "h1:rainbows", albumArtist: "Radiohead", title: "In Rainbows" },
        [{ workId: "h1:nude", albumWorkId: "h1:rainbows", title: "Nude", artist: "Radiohead", disc: 1, track: 1, durationS: 100, upstreamId: "n", missingSince: null }],
      );
      s.upsertAlbumWithTracks(
        { ...album, workId: "h1:veneer", albumArtist: "José González", title: "Veneer" },
        [{ workId: "h1:heartbeats", albumWorkId: "h1:veneer", title: "Heartbeats", artist: "José González", disc: 1, track: 1, durationS: 100, upstreamId: "h", missingSince: null }],
      );
    };

    it("finds an album by title or artist, order-free", () => {
      const s = createCatalogStore(db); seed(s);
      expect(s.search("rainbows radiohead").albums.map((a) => a.workId)).toEqual(["h1:rainbows"]);
    });

    it("finds a song the client never loaded, with its album for context", () => {
      const s = createCatalogStore(db); seed(s);
      const songs = s.search("nude").songs;
      expect(songs).toHaveLength(1);
      expect(songs[0]).toMatchObject({ workId: "h1:nude", albumWorkId: "h1:rainbows", albumTitle: "In Rainbows" });
    });

    it("folds accents like the client — 'jose' finds 'José'", () => {
      const s = createCatalogStore(db); seed(s);
      expect(s.search("jose gonzalez").artists.map((a) => a.name)).toEqual(["José González"]);
      expect(s.search("jose").songs.map((x) => x.workId)).toContain("h1:heartbeats");
    });

    it("groups artists with an album count", () => {
      const s = createCatalogStore(db); seed(s);
      expect(s.search("radiohead").artists).toEqual([{ name: "Radiohead", albumCount: 1 }]);
    });

    it("returns nothing for an empty query — it is a search, not a listing", () => {
      const s = createCatalogStore(db); seed(s);
      expect(s.search("   ")).toEqual({ albums: [], songs: [], artists: [] });
    });

    it("excludes hidden rows", () => {
      const s = createCatalogStore(db); seed(s);
      s.setAlbumHidden("h1:rainbows", true);
      expect(s.search("rainbows").albums).toEqual([]);
    });
  });
});

describe("artwork lookup overrides", () => {
  it("stores, reads back and clears a lookup override", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album);
    s.setArtLookup(album.workId, { artist: "Various Artists", title: null, disc: 2 });
    expect(s.getAlbum(album.workId)).toMatchObject({ artLookupArtist: "Various Artists", artLookupTitle: null, artLookupDisc: 2 });
    s.setArtLookup(album.workId, null);
    expect(s.getAlbum(album.workId)).toMatchObject({ artLookupArtist: null, artLookupTitle: null, artLookupDisc: null });
  });

  it("records what an upgrade matched the album as", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album);
    s.setArtMatchedAs(album.workId, "Radiohead — In Rainbows");
    expect(s.getAlbum(album.workId)?.artMatchedAs).toBe("Radiohead — In Rainbows");
  });

  it("survives a resync: upsert never touches the lookup", () => {
    const s = createCatalogStore(db);
    s.upsertAlbum(album);
    s.setArtLookup(album.workId, { artist: null, title: "In Rainbows", disc: null });
    s.upsertAlbum({ ...album, title: "In Rainbows (Deluxe)" });
    expect(s.getAlbum(album.workId)?.artLookupTitle).toBe("In Rainbows");
  });
});

describe("starredTracks", () => {
  const seedAlbum = (s: ReturnType<typeof createCatalogStore>, id: string, artist: string, title: string) =>
    s.upsertAlbum({ ...album, workId: id, albumArtist: artist, title });
  const seedTrack = (s: ReturnType<typeof createCatalogStore>, albumId: string, n: number, disc = 1) => {
    const workId = `${albumId}:d${disc}t${n}`;
    s.upsertTrack({
      workId, albumWorkId: albumId, title: `${albumId} ${disc}-${n}`, artist: "X", disc, track: n,
      durationS: 100, upstreamId: `u-${workId}`, missingSince: null,
    });
    return workId;
  };

  it("lists starred songs by album artist, album title, disc, track -- and only songs", () => {
    const s = createCatalogStore(db);
    const stars = createStars(db);
    seedAlbum(s, "h1:b", "Adele", "25");
    seedAlbum(s, "h1:a", "ABBA", "Gold");
    const b2 = seedTrack(s, "h1:b", 2);
    const b1d2 = seedTrack(s, "h1:b", 1, 2);
    const a3 = seedTrack(s, "h1:a", 3);
    stars.set(b2, "track", true);
    stars.set(b1d2, "track", true);
    stars.set(a3, "track", true);
    stars.set("h1:a", "album", true);   // an album star is not a song
    expect(s.starredTracks().map((t) => t.workId)).toEqual([a3, b2, b1d2]);
    expect(s.starredTracks()[0]!.albumTitle).toBe("Gold");
  });

  it("leaves out hidden songs and songs of hidden albums, keeps missing ones", () => {
    const s = createCatalogStore(db);
    const stars = createStars(db);
    seedAlbum(s, "h1:a", "ABBA", "Gold");
    seedAlbum(s, "h1:z", "Zed", "Zed");
    const kept = seedTrack(s, "h1:a", 1);
    const hid = seedTrack(s, "h1:a", 2);
    const inHidden = seedTrack(s, "h1:z", 1);
    const gone = seedTrack(s, "h1:a", 3);
    for (const w of [kept, hid, inHidden, gone]) stars.set(w, "track", true);
    s.setTrackHidden(hid, true);
    s.setAlbumHidden("h1:z", true);
    s.upsertTrack({
      workId: gone, albumWorkId: "h1:a", title: "gone", artist: "X", disc: 1, track: 3,
      durationS: 100, upstreamId: `u-${gone}`, missingSince: "2026-09-01T00:00:00Z",
    });
    const got = s.starredTracks();
    expect(got.map((t) => t.workId)).toEqual([kept, gone]);
    expect(got[1]!.missingSince).not.toBeNull();
  });
});

describe("albumsStarredAsAlbums", () => {
  it("returns only albums starred as albums, not albums holding starred songs", () => {
    const s = createCatalogStore(db);
    const stars = createStars(db);
    s.upsertAlbum({ ...album, workId: "h1:a" });
    s.upsertAlbum({ ...album, workId: "h1:b" });
    s.upsertTrack({
      workId: "h1:b:t", albumWorkId: "h1:b", title: "t", artist: "X", disc: 1, track: 1,
      durationS: 100, upstreamId: "u-b", missingSince: null,
    });
    stars.set("h1:a", "album", true);
    stars.set("h1:b:t", "track", true);
    expect([...stars.albumsStarredAsAlbums()]).toEqual(["h1:a"]);
  });
});
