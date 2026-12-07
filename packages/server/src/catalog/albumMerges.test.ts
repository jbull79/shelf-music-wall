import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPlaylists } from "../collection/playlists.js";
import { createStars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { artistFor, createAlbumMerges, isWholeAlbum, namesArtist, VARIOUS_ARTISTS, mergeEvidence } from "./albumMerges.js";
import { createCatalogStore } from "./store.js";
import { albumWorkId, trackWorkId } from "./workId.js";

let dir: string; let db: Database;
let store: ReturnType<typeof createCatalogStore>;

/** One fragment: an album row holding a single track, as bad tags produce. */
function fragment(artist: string, title: string, trackTitle: string): string {
  const workId = albumWorkId({ mbid: null, albumArtist: artist, album: title });
  store.upsertAlbum({
    workId, albumArtist: artist, title, year: 2017, trackCount: 1, durationS: 200,
    upstreamId: `u-${workId}`, artHash: `art-${artist}`, sourceId: 1, missingSince: null,
  });
  store.upsertTrack({
    workId: trackWorkId({ mbid: null, albumArtist: artist, album: title, disc: 1, track: 1, title: trackTitle }),
    albumWorkId: workId, title: trackTitle, artist, disc: 1, track: 1,
    durationS: 200, upstreamId: `s-${workId}`, missingSince: null,
  });
  return workId;
}

/** A whole album: one album row, every song by its album artist, numbered 1..n. */
function album(artist: string, title: string, songs: string[]): string {
  const workId = albumWorkId({ mbid: null, albumArtist: artist, album: title });
  store.upsertAlbum({
    workId, albumArtist: artist, title, year: 2000, trackCount: songs.length, durationS: 200 * songs.length,
    upstreamId: `u-${workId}`, artHash: `art-${artist}`, sourceId: 1, missingSince: null,
  });
  songs.forEach((song, i) => store.upsertTrack({
    workId: trackWorkId({ mbid: null, albumArtist: artist, album: title, disc: 1, track: i + 1, title: song }),
    albumWorkId: workId, title: song, artist, disc: 1, track: i + 1,
    durationS: 200, upstreamId: `s-${workId}-${i}`, missingSince: null,
  }));
  return workId;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-merges-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  store = createCatalogStore(db);
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const build = () => createAlbumMerges({ db, store });

describe("album merge proposals", () => {
  it("proposes a title held by more than one album, and ignores titles held by one", () => {
    fragment("ZAYN", "Fifty Shades Darker", "I Don't Wanna Live Forever");
    fragment("Halsey", "Fifty Shades Darker", "Not Afraid Anymore");
    fragment("Radiohead", "In Rainbows", "Nude");

    const proposals = build().propose();
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ title: "Fifty Shades Darker", suggestedArtist: VARIOUS_ARTISTS });
    expect(proposals[0]!.fragments).toHaveLength(2);
  });

  // The wall is unusable at 4000 spines and fine at 600, and the first few decisions do most
  // of that work -- so the worst offender has to be the first thing a person meets.
  it("orders by fragment count, worst first", () => {
    for (const a of ["A", "B", "C", "D"]) fragment(a, "Billboard Hot 100", `t${a}`);
    for (const a of ["E", "F"]) fragment(a, "Now 42", `t${a}`);

    expect(build().propose().map((p) => [p.title, p.fragments.length]))
      .toEqual([["Billboard Hot 100", 4], ["Now 42", 2]]);
  });

  // Cover art is evidence, not a gate. Gating on it was measured and rejected: the worst
  // offender in the real library has one distinct cover per fragment.
  it("reports how many distinct covers the fragments have without excluding any", () => {
    fragment("ZAYN", "Fifty Shades Darker", "a");
    fragment("Halsey", "Fifty Shades Darker", "b");
    const p = build().propose()[0]!;
    expect(p.distinctCovers).toBe(2);
  });

  it("suggests the shared artist when every fragment already agrees", () => {
    store.upsertAlbum({
      workId: "h1:one", albumArtist: "Billy Joel", title: "Greatest Hits", year: 1985,
      trackCount: 1, durationS: 200, upstreamId: "u1", artHash: "a", sourceId: 1, missingSince: null,
    });
    store.upsertAlbum({
      workId: "h1:two", albumArtist: "Billy Joel", title: "greatest hits", year: 1985,
      trackCount: 1, durationS: 200, upstreamId: "u2", artHash: "b", sourceId: 1, missingSince: null,
    });
    expect(build().propose()[0]!.suggestedArtist).toBe("Billy Joel");
  });

  it("stops proposing a title once it has been decided either way", () => {
    fragment("ZAYN", "Fifty Shades Darker", "a");
    fragment("Halsey", "Fifty Shades Darker", "b");
    fragment("Queen", "Greatest Hits", "c");
    fragment("Billy Joel", "Greatest Hits", "d");

    const merges = build();
    merges.confirm("Fifty Shades Darker", VARIOUS_ARTISTS);
    merges.dismiss("Greatest Hits");

    expect(merges.propose()).toEqual([]);
    expect(merges.rules().map((r) => r.albumArtist)).toEqual([VARIOUS_ARTISTS]);
  });

  it("proposes a title again once its decision is reopened", () => {
    fragment("ZAYN", "Fifty Shades Darker", "a");
    fragment("Halsey", "Fifty Shades Darker", "b");
    const merges = build();
    merges.dismiss("Fifty Shades Darker");
    expect(merges.propose()).toEqual([]);
    merges.reopen("Fifty Shades Darker");
    expect(merges.propose()).toHaveLength(1);
  });

  it("ignores albums that have gone missing", () => {
    const gone = fragment("ZAYN", "Fifty Shades Darker", "a");
    fragment("Halsey", "Fifty Shades Darker", "b");
    db.prepare("UPDATE albums SET missing_since = '2026-01-01' WHERE work_id = ?").run(gone);
    expect(build().propose()).toEqual([]);
  });

  // The owner, 2026-09-30: "the Louis Armstrong song is not a Queen song ... Queen is the band, so is
  // Louis Armstrong, and they are different." A piece that is a whole album by its own artist
  // is an album, not a fragment of someone else's.
  it("does not suggest two artists' own albums that share a title (Gold: ABBA / Status Quo)", () => {
    album("ABBA", "Gold", ["Dancing Queen", "Waterloo", "Mamma Mia", "SOS"]);
    album("Status Quo", "Gold", ["Caroline", "Down Down", "Rockin' All Over the World", "Paper Plane"]);
    expect(build().propose()).toEqual([]);
  });

  it("does not offer another artist's lone song as a piece of a band's own album (Queen / Louis Armstrong)", () => {
    album("Queen", "The Platinum Collection", ["Bohemian Rhapsody", "Killer Queen", "Flash", "Innuendo"]);
    fragment("Louis Armstrong", "The Platinum Collection", "Love Walked In");
    expect(build().propose()).toEqual([]);
  });

  it("still joins a Various Artists piece to the band whose songs it holds (Frank)", () => {
    album("Amy Winehouse", "Frank", ["Stronger Than Me", "Know You Now", "Fuck Me Pumps", "In My Bed"]);
    const va = fragment("Various Artists", "Frank", "October Song");
    db.prepare("UPDATE tracks SET artist = 'Amy Winehouse' WHERE album_work_id = ?").run(va);
    const proposals = build().propose();
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.fragments).toHaveLength(2);
    expect(proposals[0]!.suggestedArtist).toBe("Amy Winehouse");
  });

  it("still suggests the small pieces left over once a whole album stands alone", () => {
    album("Queen", "The Platinum Collection", ["Bohemian Rhapsody", "Killer Queen", "Flash", "Innuendo"]);
    fragment("Louis Armstrong", "The Platinum Collection", "Love Walked In");
    fragment("Ella Fitzgerald", "The Platinum Collection", "Summertime");
    const proposals = build().propose();
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.fragments.map((f) => f.albumArtist).sort()).toEqual(["Ella Fitzgerald", "Louis Armstrong"]);
  });
});

describe("confirming a merge", () => {
  it("moves stars and playlist entries onto the album the next sync will produce", () => {
    const zayn = fragment("ZAYN", "Fifty Shades Darker", "I Don't Wanna Live Forever");
    fragment("Halsey", "Fifty Shades Darker", "Not Afraid Anymore");
    const trackId = store.listTracks(zayn)[0]!.workId;

    const stars = createStars(db);
    stars.set(zayn, "album", true);
    stars.set(trackId, "track", true);
    const playlists = createPlaylists(db);
    const pl = playlists.create("Mix");
    playlists.addItems(pl.id, [{ workId: trackId, kind: "track" }]);

    build().confirm("Fifty Shades Darker", VARIOUS_ARTISTS);

    const merged = albumWorkId({ mbid: null, albumArtist: VARIOUS_ARTISTS, album: "Fifty Shades Darker" });
    const mergedTrack = trackWorkId({
      mbid: null, albumArtist: VARIOUS_ARTISTS, album: "Fifty Shades Darker",
      disc: 1, track: 1, title: "I Don't Wanna Live Forever",
    });
    expect(stars.isStarred(merged)).toBe(true);
    expect(stars.isStarred(mergedTrack)).toBe(true);
    expect(stars.isStarred(zayn)).toBe(false);
    expect(playlists.items(pl.id)[0]!.workId).toBe(mergedTrack);
  });

  // "It still shows hundreds of the same album" -- leaving the fragments to be stamped
  // missing keeps them on the shelf, greyed, which is right for music that has gone and wrong
  // for an id that has merely been superseded.
  // The rule is stored by title; Queen's own album of that title is not one of the pieces.
  it("leaves another artist's whole album, its rows and its stars, alone", () => {
    const queen = album("Queen", "The Platinum Collection", ["Bohemian Rhapsody", "Killer Queen", "Flash", "Innuendo"]);
    fragment("Louis Armstrong", "The Platinum Collection", "Love Walked In");
    fragment("Ella Fitzgerald", "The Platinum Collection", "Summertime");
    const stars = createStars(db);
    stars.set(queen, "album", true);

    build().confirm("The Platinum Collection", VARIOUS_ARTISTS);

    expect(store.getAlbum(queen)).toBeDefined();
    expect(store.listTracks(queen)).toHaveLength(4);
    expect(stars.isStarred(queen)).toBe(true);
  });

  it("retires the fragment rows so the shelf stops showing them", () => {
    fragment("ZAYN", "Fifty Shades Darker", "a");
    fragment("Halsey", "Fifty Shades Darker", "b");
    fragment("Radiohead", "In Rainbows", "Nude");

    const result = build().confirm("Fifty Shades Darker", VARIOUS_ARTISTS);

    expect(result.retired).toBe(2);
    expect(store.listAlbums().map((a) => a.title)).toEqual(["In Rainbows"]);
    // Their tracks go with them; the next sync brings the same files back under the merged id.
    expect(db.prepare("SELECT COUNT(*) AS n FROM tracks").get()).toEqual({ n: 1 });
  });

  it("leaves albums with other titles untouched", () => {
    fragment("ZAYN", "Fifty Shades Darker", "a");
    fragment("Halsey", "Fifty Shades Darker", "b");
    const keep = fragment("Radiohead", "In Rainbows", "Nude");

    build().confirm("Fifty Shades Darker", VARIOUS_ARTISTS);
    expect(store.getAlbum(keep)).toBeDefined();
    expect(store.listTracks(keep)).toHaveLength(1);
  });

  it("is idempotent", () => {
    fragment("ZAYN", "Fifty Shades Darker", "a");
    fragment("Halsey", "Fifty Shades Darker", "b");
    const merges = build();
    merges.confirm("Fifty Shades Darker", VARIOUS_ARTISTS);
    expect(() => merges.confirm("Fifty Shades Darker", VARIOUS_ARTISTS)).not.toThrow();
    expect(merges.rules()).toHaveLength(1);
  });

  // Hiding is a person's ruling on that album; confirming leaves it as it always did.
  it("leaves an album a person hid where it is", () => {
    const zayn = fragment("ZAYN", "Fifty Shades Darker", "a");
    fragment("Halsey", "Fifty Shades Darker", "b");
    store.setAlbumHidden(zayn, true);

    build().confirm("Fifty Shades Darker", VARIOUS_ARTISTS);
    expect(store.getAlbum(zayn)?.hiddenAt).not.toBeNull();
    expect(store.listTracks(zayn, { includeHidden: true })).toHaveLength(1);
  });

  it("keeps one star when both fragments were starred", () => {
    const a = fragment("ZAYN", "Fifty Shades Darker", "a");
    const b = fragment("Halsey", "Fifty Shades Darker", "b");
    const stars = createStars(db);
    stars.set(a, "album", true);
    stars.set(b, "album", true);

    build().confirm("Fifty Shades Darker", VARIOUS_ARTISTS);
    expect(db.prepare("SELECT COUNT(*) AS n FROM stars").get()).toEqual({ n: 1 });
  });

  it("hands runSync a map it can apply", () => {
    fragment("ZAYN", "Fifty Shades Darker", "a");
    fragment("Halsey", "Fifty Shades Darker", "b");
    const merges = build();
    merges.confirm("Fifty Shades Darker", VARIOUS_ARTISTS);
    expect(merges.rulesMap().get("fifty shades darker")).toBe(VARIOUS_ARTISTS);
  });
});

describe("sweeping up fragments of already-merged titles", () => {
  it("removes missing fragments of a merged title and nothing else", () => {
    const zayn = fragment("ZAYN", "Fifty Shades Darker", "a");
    const halsey = fragment("Halsey", "Fifty Shades Darker", "b");
    const other = fragment("Radiohead", "In Rainbows", "Nude");

    // A rule confirmed before confirm() retired its own fragments: the rows survive, and the
    // sync has since stamped them missing.
    db.prepare("INSERT INTO album_merges (title_normalised, album_artist) VALUES (?, ?)")
      .run("fifty shades darker", VARIOUS_ARTISTS);
    for (const id of [zayn, halsey, other]) {
      db.prepare("UPDATE albums SET missing_since = '2026-01-01' WHERE work_id = ?").run(id);
    }

    const result = build().retireMergedFragments();

    expect(result.retired).toBe(2);
    expect(store.listAlbums().map((a) => a.title)).toEqual(["In Rainbows"]);
  });

  // An offline NAS stamps Queen's album missing; that is not a reason to delete it.
  it("never removes another artist's whole album that shares the title", () => {
    const queen = album("Queen", "The Platinum Collection", ["Bohemian Rhapsody", "Killer Queen", "Flash", "Innuendo"]);
    db.prepare("INSERT INTO album_merges (title_normalised, album_artist) VALUES (?, ?)")
      .run("platinum collection", VARIOUS_ARTISTS);
    db.prepare("UPDATE albums SET missing_since = '2026-01-01' WHERE work_id = ?").run(queen);

    expect(build().retireMergedFragments().retired).toBe(0);
    expect(store.getAlbum(queen)).toBeDefined();
  });

  it("never removes the merged album itself, even when it is temporarily missing", () => {
    const merged = albumWorkId({ mbid: null, albumArtist: VARIOUS_ARTISTS, album: "Fifty Shades Darker" });
    store.upsertAlbum({
      workId: merged, albumArtist: VARIOUS_ARTISTS, title: "Fifty Shades Darker", year: 2017,
      trackCount: 2, durationS: 400, upstreamId: "u", artHash: null, sourceId: 1,
      missingSince: "2026-01-01",
    });
    db.prepare("INSERT INTO album_merges (title_normalised, album_artist) VALUES (?, ?)")
      .run("fifty shades darker", VARIOUS_ARTISTS);

    expect(build().retireMergedFragments().retired).toBe(0);
    expect(store.getAlbum(merged)).toBeDefined();
  });

  it("leaves fragments of an undecided title alone", () => {
    const a = fragment("ZAYN", "Fifty Shades Darker", "a");
    db.prepare("UPDATE albums SET missing_since = '2026-01-01' WHERE work_id = ?").run(a);
    expect(build().retireMergedFragments().retired).toBe(0);
  });

  it("leaves a live fragment alone -- upstream still reports it under that id", () => {
    fragment("ZAYN", "Fifty Shades Darker", "a");
    db.prepare("INSERT INTO album_merges (title_normalised, album_artist) VALUES (?, ?)")
      .run("fifty shades darker", VARIOUS_ARTISTS);
    expect(build().retireMergedFragments().retired).toBe(0);
  });

  // The fragments it sweeps were left by a filing that has since changed -- an older rule, or an
  // older build -- so nothing moved what points at them (final review C0). A star on one has to
  // follow the song, never vanish with the row.
  describe("what points at a fragment", () => {
    const missing = (workId: string) => db.prepare("UPDATE albums SET missing_since = '2026-01-01' WHERE work_id = ?").run(workId);
    const rule = (title: string, artist: string) =>
      db.prepare("INSERT INTO album_merges (title_normalised, album_artist) VALUES (?, ?)").run(title, artist);
    /** An album row as a sync filed it: songs numbered `ns` by its album artist. */
    function filed(workId: string, artist: string, title: string, ns: number[], trackId: (n: number) => string): void {
      store.upsertAlbum({
        workId, albumArtist: artist, title, year: 1995, trackCount: ns.length, durationS: 200 * ns.length,
        upstreamId: `u-${workId}`, artHash: null, sourceId: 1, missingSince: null,
      });
      for (const n of ns) store.upsertTrack({
        workId: trackId(n), albumWorkId: workId, title: `Song ${n}`, artist, disc: 1, track: n,
        durationS: 200, upstreamId: `s-${workId}-${n}`, missingSince: null,
      });
    }

    it("moves onto the song the sync filed in its place", () => {
      const zayn = fragment("ZAYN", "Fifty Shades Darker", "a");
      const song = store.listTracks(zayn)[0]!;
      const stars = createStars(db);
      stars.set(zayn, "album", true);
      stars.set(song.workId, "track", true);
      const merged = albumWorkId({ mbid: null, albumArtist: VARIOUS_ARTISTS, album: "Fifty Shades Darker" });
      const mergedSong = trackWorkId({ mbid: null, albumArtist: VARIOUS_ARTISTS, album: "Fifty Shades Darker", disc: 1, track: 1, title: "a" });
      store.upsertAlbum({
        workId: merged, albumArtist: VARIOUS_ARTISTS, title: "Fifty Shades Darker", year: 2017,
        trackCount: 1, durationS: 200, upstreamId: "u", artHash: null, sourceId: 1, missingSince: null,
      });
      store.upsertTrack({
        workId: mergedSong, albumWorkId: merged, title: "a", artist: "ZAYN", disc: 1, track: 1,
        durationS: 200, upstreamId: song.upstreamId, missingSince: null,
      });
      rule("fifty shades darker", VARIOUS_ARTISTS);
      missing(zayn);

      expect(build().retireMergedFragments().retired).toBe(1);
      expect(store.getAlbum(zayn)).toBeUndefined();
      expect(stars.isStarred(merged)).toBe(true);
      expect(stars.isStarred(mergedSong)).toBe(true);
    });

    it("keeps the fragment, missing, when the sync filed nothing in its place", () => {
      const zayn = fragment("ZAYN", "Fifty Shades Darker", "a");
      createStars(db).set(store.listTracks(zayn)[0]!.workId, "track", true);
      rule("fifty shades darker", VARIOUS_ARTISTS);
      missing(zayn);

      expect(build().retireMergedFragments().retired).toBe(0);
      expect(store.getAlbum(zayn)?.missingSince).not.toBeNull();
      expect(store.listTracks(zayn)).toHaveLength(1);
    });

    it("keeps the fragment, missing, while a relink proposal names it", () => {
      const zayn = fragment("ZAYN", "Fifty Shades Darker", "a");
      const elsewhere = fragment("ZAYN", "Hands of Love", "a");
      db.prepare("INSERT INTO relink_candidates (missing_work_id, candidate_work_id, score) VALUES (?, ?, 0.9)").run(zayn, elsewhere);
      rule("fifty shades darker", VARIOUS_ARTISTS);
      missing(zayn);

      expect(build().retireMergedFragments().retired).toBe(0);
      expect(store.getAlbum(zayn)).toBeDefined();
    });

    // Decided as the sync decides it, beside the albums it filed: a missing MB-tagged piece of
    // Springsteen's album belongs to his album, not to the rule's.
    it("moves onto the artist's own album when the piece was part of it", () => {
      const bruce = albumWorkId({ mbid: null, albumArtist: "Bruce Springsteen", album: "Greatest Hits" });
      const bruceSong = (n: number) => trackWorkId({ mbid: null, albumArtist: "Bruce Springsteen", album: "Greatest Hits", disc: 1, track: n, title: `Song ${n}` });
      filed(bruce, "Bruce Springsteen", "Greatest Hits", [1, 2, 3, 5, 7, 8, 9, 10], bruceSong);
      filed("mb:release-a", "Bruce Springsteen", "Greatest Hits", [1, 2], (n) => `mb:recording-${n}`);
      createStars(db).set("mb:recording-2", "track", true);
      rule("greatest hits", VARIOUS_ARTISTS);
      missing("mb:release-a");

      expect(build().retireMergedFragments().retired).toBe(1);
      expect(store.getAlbum("mb:release-a")).toBeUndefined();
      expect(createStars(db).isStarred(bruceSong(2))).toBe(true);
    });
  });
});

describe("the evidence shown beside a suggestion", () => {
  const t = (track: number, path: string, disc = 1) => ({ disc, track, path });

  it("one folder and numbers that fit together: one album split up", () => {
    const e = mergeEvidence([t(1, "VA/Now 80/01 a.mp3"), t(2, "VA/Now 80/02 b.mp3"), t(3, "VA/Now 80/03 c.mp3")]);
    expect(e).toEqual({ folders: ["VA/Now 80"], clash: false, fits: true, trackTotal: 3, clashes: [], ownAlbums: null });
  });

  it("two track 1s: different albums that share a title", () => {
    const e = mergeEvidence([t(1, "Queen/Greatest Hits/01.mp3"), t(1, "ABBA/Greatest Hits/01.mp3"), t(2, "ABBA/Greatest Hits/02.mp3")]);
    expect(e).toMatchObject({ folders: ["ABBA/Greatest Hits", "Queen/Greatest Hits"], clash: true, fits: false });
  });

  it("gaps in the numbering do not count as fitting", () => {
    expect(mergeEvidence([t(1, "a/x.mp3"), t(3, "a/y.mp3")]).fits).toBe(false);
  });

  it("each disc numbers from 1", () => {
    expect(mergeEvidence([t(1, "a/1.mp3"), t(2, "a/2.mp3"), t(1, "a/3.mp3", 2), t(2, "a/4.mp3", 2)]).fits).toBe(true);
  });
});

describe("who a merged album is filed under", () => {
  it("the one performer of every song, whatever the album-artist tags say (Atom Heart Mother)", () => {
    const r = artistFor(["Pink Floyd", "Various Artists"], ["Pink Floyd", "Pink Floyd", "Pink Floyd", "Pink Floyd", "Pink Floyd"]);
    expect(r.suggested).toBe("Pink Floyd");
    expect(r.choices).toEqual(["Pink Floyd", "Various Artists"]);
  });

  it("the one real album artist when the performers differ (a band plus guests)", () => {
    expect(artistFor(["Billy Joel", "Billy Joel"], ["Billy Joel", "Billy Joel & Ray Charles"]).suggested).toBe("Billy Joel");
  });

  it("Various Artists for a compilation, with the names seen offered as choices", () => {
    const r = artistFor(["Bob Marley", "Bob Marley & The Wailers", "Various Artists"],
      ["Bob Marley", "Bob Marley", "Bob Marley & The Wailers", "Toots"]);
    expect(r.suggested).toBe(VARIOUS_ARTISTS);
    expect(r.choices).toEqual([VARIOUS_ARTISTS, "Bob Marley", "Bob Marley & The Wailers", "Toots"]);
  });
});

describe("an artist's own whole album", () => {
  const songs = (artist: string, ns: number[]) => ns.map((track) => ({ artist, disc: 1, track }));

  it("four songs numbered from 1", () => {
    expect(isWholeAlbum("Queen", songs("Queen", [1, 2, 3, 4]))).toBe(true);
  });

  // Shelf-dev, 2026-10-21: rips that lost their first song are still the artist's.
  it("a rip missing its first song: Shania Twain's fourteen, 2 to 21, and Queen's nine", () => {
    expect(isWholeAlbum("Shania Twain", songs("Shania Twain", [2, 3, 5, 6, 11, 12, 13, 14, 15, 17, 18, 19, 20, 21]))).toBe(true);
    expect(isWholeAlbum("Queen", songs("Queen", [2, 3, 4, 6, 8, 10, 12, 14, 17]))).toBe(true);
  });

  // The design's own words (library-check-design.md): "a rip missing its first song", however
  // short the rip.
  it("a short rip missing only its first song", () => {
    expect(isWholeAlbum("Dido", songs("Dido", [2, 3, 4, 5]))).toBe(true);
    expect(isWholeAlbum("Dido", songs("Dido", [2, 3, 4, 5, 6, 7]))).toBe(true);
  });

  it("not an artist's songs scattered through a chart (Post Malone at 3, 17, 42, 60 and 88)", () => {
    expect(isWholeAlbum("Post Malone", songs("Post Malone", [3, 17, 42, 60, 88]))).toBe(false);
  });

  // Final review C3: one act's block inside a soundtrack or a live compilation, tagged with that
  // act as its album artist, covers its range too -- it is not the act's album.
  it("not one act's run of songs inside a compilation", () => {
    expect(isWholeAlbum("Julee Cruise", songs("Julee Cruise", [3, 4, 5, 6]))).toBe(false);
    expect(isWholeAlbum("Julee Cruise", songs("Julee Cruise", [5, 6, 7, 8]))).toBe(false);
    expect(isWholeAlbum("Julee Cruise", songs("Julee Cruise", [5, 6, 7, 8, 9]))).toBe(false);
  });

  // However long: a soundtrack's score block, a split release's second side, a concert's second
  // set are often eight songs or more.
  it("not one act's long run of songs inside a compilation", () => {
    expect(isWholeAlbum("Angelo Badalamenti", songs("Angelo Badalamenti", [9, 10, 11, 12, 13, 14, 15, 16]))).toBe(false);
    expect(isWholeAlbum("Band B", songs("Band B", [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]))).toBe(false);
  });
});

// The owner, 2026-10-24: "check each song and confirm it is part of the album and not mis-tagged, and
// keep the rule of the artist singing the whole album". A guest credit is the artist singing.
describe("a song that names the album's artist", () => {
  it("the artist, or the artist with a guest", () => {
    for (const a of ["Queen", "QUEEN", "Queen feat. Elton John", "Queen with Elton John", "Queen & David Bowie", "David Bowie & Queen", "Queen + Paul Rodgers"]) {
      expect(namesArtist("Queen", a), a).toBe(true);
    }
  });
  it("not another act, nor a name that merely contains it", () => {
    for (const a of ["Red Hot Chili Peppers", "Queens Of The Stone Age", "Freddie Mercury", "Dancing Queen Tribute"]) {
      expect(namesArtist("Queen", a), a).toBe(false);
    }
  });
  it("an album whose songs all name the artist is whole, guests and all", () => {
    const ts = [1, 2, 3, 4, 5].map((track) => ({ artist: track === 3 ? "Queen & David Bowie" : "Queen", disc: 1, track }));
    expect(isWholeAlbum("Queen", ts)).toBe(true);
  });
});

// The owner, 2026-10-24, of the Greatest Hits proposal: "what songs are they? surely you can tell if
// they are from the same album and labelled incorrectly or are from different albums".
describe("what a merge proposal says of its pieces", () => {
  const t = (title: string, artist: string, track: number) => ({ title, artist, disc: 1, track, path: `/music/${artist}/Greatest Hits/${track}.mp3` });
  it("names the songs that share a number", () => {
    const e = mergeEvidence([t("Breakdown", "Tom Petty", 2), t("We Are The Champions", "Queen", 2), t("Peace Train", "Cat Stevens", 0)]);
    expect(e.clashes).toEqual([{ disc: 1, track: 2, songs: [{ title: "Breakdown", artist: "Tom Petty" }, { title: "We Are The Champions", artist: "Queen" }] }]);
  });
  it("says when every piece is a different artist's own songs", () => {
    const pieces = [
      { albumArtist: "Tom Petty", tracks: [t("Breakdown", "Tom Petty", 2), t("Free Fallin'", "Tom Petty", 14)] },
      { albumArtist: "Lighthouse Family", tracks: [t("Absolutely Everything", "Lighthouse Family", 15)] },
      { albumArtist: "Cat Stevens", tracks: [t("Peace Train", "Cat Stevens", 0)] },
    ];
    expect(mergeEvidence(pieces.flatMap((p) => p.tracks), pieces).ownAlbums)
      .toEqual([{ artist: "Tom Petty", songs: 2 }, { artist: "Lighthouse Family", songs: 1 }, { artist: "Cat Stevens", songs: 1 }]);
  });
  it("not when the pieces are one compilation's songs split by the tags", () => {
    const pieces = [
      { albumArtist: "Various Artists", tracks: [t("A", "X", 1), t("B", "Y", 2)] },
      { albumArtist: "", tracks: [t("C", "Z", 3)] },
    ];
    expect(mergeEvidence(pieces.flatMap((p) => p.tracks), pieces).ownAlbums).toBeNull();
  });
});

describe("a proposal leaves out an artist's whole album, though a song is mis-tagged onto it", () => {
  it("Queen's Greatest Hits with Californication is not a piece of the loose songs", () => {
    const store = createCatalogStore(db);
    const merges = createAlbumMerges({ db, store });
    const album = (id: string, artist: string) => store.upsertAlbumWithTracks(
      { workId: id, albumArtist: artist, title: "Greatest Hits", year: null, trackCount: 1, durationS: 0, upstreamId: id, artHash: null, sourceId: 1, missingSince: null, mbid: null, discCount: 1 }, []);
    album("h1:q", "Queen"); album("h1:tp", "Tom Petty"); album("h1:cs", "Cat Stevens");
    const song = (al: string, id: string, title: string, artist: string, n: number) => store.upsertTrack({
      workId: id, albumWorkId: al, title, artist, disc: 1, track: n, durationS: 200, upstreamId: id, missingSince: null, mbid: null, path: null, format: null, samplerate: null, bitDepth: null, sourceId: 1 });
    [2, 4, 5, 8, 10, 12, 13, 14, 15].forEach((n) => song("h1:q", `q${n}`, `Queen ${n}`, "Queen", n));
    song("h1:q", "rh", "Californication", "Red Hot Chili Peppers", 3);
    song("h1:tp", "tp2", "Breakdown", "Tom Petty", 2);
    song("h1:cs", "cs0", "Peace Train", "Cat Stevens", 0);
    const p = merges.propose().find((x) => x.titleNormalised === "greatest hits")!;
    expect(p.fragments.map((f) => f.albumArtist).sort()).toEqual(["Cat Stevens", "Tom Petty"]);
  });
});

// Spec 2026-10-24: a carefully tagged album is never part of a merge proposal; what a person
// already confirmed still applies.
describe("trusted albums", () => {
  const REL = "6d5e3f1a-0b2c-4d3e-8f9a-1b2c3d4e5f60";
  /** Make an album trusted: a release id, recording ids, and its own folder. */
  function trust(workId: string): void {
    db.prepare("UPDATE albums SET mbid = ? WHERE work_id = ?").run(REL, workId);
    db.prepare("UPDATE tracks SET mbid = '00000000-0000-4000-8000-000000000001', path = '/music/' || album_work_id || '/' || work_id || '.flac' WHERE album_work_id = ?").run(workId);
  }

  it("a trusted album is never part of a merge proposal", () => {
    const queen = fragment("Queen", "Greatest Hits", "Bohemian Rhapsody");
    fragment("ZAYN", "Greatest Hits", "a");
    fragment("Halsey", "Greatest Hits", "b");
    trust(queen);
    const proposals = build().propose();
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.fragments.map((f) => f.albumArtist).sort()).toEqual(["Halsey", "ZAYN"]);
    // one trusted album and one fragment: nothing left to propose
    db.prepare("DELETE FROM tracks WHERE album_work_id IN (SELECT work_id FROM albums WHERE album_artist = 'Halsey')").run();
    db.prepare("DELETE FROM albums WHERE album_artist = 'Halsey'").run();
    expect(build().propose()).toEqual([]);
  });

  it("a confirmed merge still applies to its albums", () => {
    // pieces that would each pass for trusted: a rule already confirmed still files them
    const a = fragment("ZAYN", "Fifty Shades Darker", "a");
    const b = fragment("Halsey", "Fifty Shades Darker", "b");
    trust(a); trust(b);
    const merges = build();
    expect(merges.confirm("Fifty Shades Darker", VARIOUS_ARTISTS).retired).toBe(2);
    expect(merges.rulesMap().get("fifty shades darker")).toBe(VARIOUS_ARTISTS);
  });
});
