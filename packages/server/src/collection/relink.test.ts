import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCatalogStore, type CatalogAlbum, type CatalogTrack } from "../catalog/store.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { createPlaylists } from "./playlists.js";
import { createRelink, MATCH_THRESHOLD, scoreMatch } from "./relink.js";
import { createStars } from "./stars.js";

let dir: string; let db: Database;
let store: ReturnType<typeof createCatalogStore>;

const album = (over: Partial<CatalogAlbum> & { workId: string }): CatalogAlbum => ({
  albumArtist: "Radiohead", title: "In Rainbows", year: 2007, trackCount: 3, durationS: 600,
  upstreamId: "u", artHash: null, sourceId: 1, missingSince: null, ...over,
});
const track = (
  workId: string, albumWorkId: string, no: number, over: Partial<CatalogTrack> = {},
): CatalogTrack => ({
  workId, albumWorkId, title: `T${no}`, artist: "Radiohead", disc: 1, track: no,
  durationS: 200 + no, upstreamId: `s${no}`, missingSince: null, ...over,
});

/** An album and its tracks, as the catalog would hold them. */
function seedAlbum(workId: string, over: Partial<CatalogAlbum> = {}, durations = [201, 202, 203]): void {
  store.upsertAlbum(album({ workId, ...over }));
  durations.forEach((d, i) => store.upsertTrack(
    track(`${workId}-t${i}`, workId, i + 1, { durationS: d, ...(over.missingSince !== undefined ? { missingSince: over.missingSince } : {}) }),
  ));
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-relink-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  store = createCatalogStore(db);
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const build = () => createRelink({ db, store });

describe("scoreMatch", () => {
  const a = album({ workId: "h1:a" });
  const at = [track("h1:a-1", "h1:a", 1), track("h1:a-2", "h1:a", 2)];

  it("scores a spelling fix as the same album", () => {
    const b = album({ workId: "h1:b", title: "In Rainbows " });
    const bt = [track("h1:b-1", "h1:b", 1), track("h1:b-2", "h1:b", 2)];
    expect(scoreMatch(a, at, b, bt)).toBeGreaterThan(0.9);
  });

  it("refuses to compare albums with different track counts", () => {
    const b = album({ workId: "h1:b" });
    expect(scoreMatch(a, at, b, [track("h1:b-1", "h1:b", 1)])).toBe(0);
  });

  it("scores a different record low even when the titles are similar", () => {
    const b = album({ workId: "h1:b", albumArtist: "Portishead", title: "In Rainbows Live" });
    const bt = [
      track("h1:b-1", "h1:b", 1, { durationS: 95 }),
      track("h1:b-2", "h1:b", 2, { durationS: 410 }),
    ];
    expect(scoreMatch(a, at, b, bt)).toBeLessThan(0.72);
  });

  it("treats matching MusicBrainz ids as decisive and mismatched ones as fatal", () => {
    const withMbid = (workId: string, mbid: string) => album({ workId, mbid });
    expect(scoreMatch(withMbid("h1:a", "mb-1"), at, withMbid("h1:b", "mb-1"), at)).toBe(1);
    expect(scoreMatch(withMbid("h1:a", "mb-1"), at, withMbid("h1:b", "mb-2"), at)).toBe(0);
  });

  it("does not match two different compilations on 'Various Artists' + duration alone", () => {
    // The real false positive: same track count, near-identical durations (pop songs), same
    // artist string, wildly different title. This used to clear 0.72; it must not now.
    const now = album({ workId: "h1:c1", albumArtist: "Various Artists", title: "Now 74" });
    const nowT = [track("h1:c1-1", "h1:c1", 1, { durationS: 200 }), track("h1:c1-2", "h1:c1", 2, { durationS: 210 })];
    const cafe = album({ workId: "h1:c2", albumArtist: "Various Artists", title: "French Cafe Songs" });
    const cafeT = [track("h1:c2-1", "h1:c2", 1, { durationS: 201 }), track("h1:c2-2", "h1:c2", 2, { durationS: 209 })];
    expect(scoreMatch(now, nowT, cafe, cafeT)).toBeLessThan(MATCH_THRESHOLD);
  });

  it("still matches a re-tagged compilation when the title agrees too", () => {
    const a = album({ workId: "h1:c3", albumArtist: "Various Artists", title: "Now That's What I Call Music 74" });
    const aT = [track("h1:c3-1", "h1:c3", 1, { durationS: 200 }), track("h1:c3-2", "h1:c3", 2, { durationS: 210 })];
    const b = album({ workId: "h1:c4", albumArtist: "Various", title: "Now That's What I Call Music 74 (Disc 1)" });
    const bT = [track("h1:c4-1", "h1:c4", 1, { durationS: 200 }), track("h1:c4-2", "h1:c4", 2, { durationS: 210 })];
    expect(scoreMatch(a, aT, b, bT)).toBeGreaterThanOrEqual(MATCH_THRESHOLD);
  });
});

describe("relink", () => {
  it("proposes the re-tagged album and nothing else", () => {
    seedAlbum("h1:old", { missingSince: "2026-01-01" });
    seedAlbum("h1:new", { title: "In Rainbows (Remastered)" });
    seedAlbum("h1:other", { albumArtist: "Portishead", title: "Dummy" }, [300, 301, 302]);

    const found = build().detect();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ missingWorkId: "h1:old", candidateWorkId: "h1:new" });
  });

  it("does not stack up duplicates when it runs again", () => {
    seedAlbum("h1:old", { missingSince: "2026-01-01" });
    seedAlbum("h1:new");
    const relink = build();
    relink.detect();
    relink.detect();
    expect(relink.list()).toHaveLength(1);
  });

  it("drops a pending proposal once the missing album comes back", () => {
    const relink = build();
    seedAlbum("h1:old", { missingSince: "2026-01-01" });
    seedAlbum("h1:new");
    expect(relink.detect()).toHaveLength(1);
    expect(relink.list()).toHaveLength(1);

    // The share reconnected: the album is present again. The stale "missing -> lookalike" pair
    // must not keep haunting the panel.
    store.upsertAlbum(album({ workId: "h1:old", missingSince: null }));
    relink.detect();
    expect(relink.list()).toHaveLength(0);
  });

  it("does not list a proposal whose missing album has returned, even before the next prune", () => {
    const relink = build();
    seedAlbum("h1:old", { missingSince: "2026-01-01" });
    seedAlbum("h1:new");
    relink.detect();
    expect(relink.list()).toHaveLength(1);

    // Album back, but detect() has NOT run again -- list() must still not show it. This is the
    // guard that fixes a reconnect between sync cycles.
    store.upsertAlbum(album({ workId: "h1:old", missingSince: null }));
    expect(relink.list()).toHaveLength(0);
  });

  it("never proposes a pair the user already rejected", () => {
    seedAlbum("h1:old", { missingSince: "2026-01-01" });
    seedAlbum("h1:new");
    const relink = build();
    const id = relink.detect()[0]!.id;
    relink.reject(id);
    relink.detect();
    expect(relink.list()).toHaveLength(0);
  });

  it("moves every dependent when a proposal is confirmed", () => {
    seedAlbum("h1:old", { missingSince: "2026-01-01" });
    seedAlbum("h1:new");
    const stars = createStars(db);
    stars.set("h1:old", "album", true);
    stars.set("h1:old-t1", "track", true);
    const playlists = createPlaylists(db);
    const pl = playlists.create("Mix");
    playlists.addItems(pl.id, [{ workId: "h1:old-t1", kind: "track" }]);
    db.prepare("INSERT INTO queue (position, work_id, source) VALUES (0, 'h1:old-t1', 'player')").run();
    db.prepare("INSERT INTO play_history (work_id, played_at, sink) VALUES ('h1:old-t1', datetime('now'), 'browser')").run();

    const relink = build();
    relink.confirm(relink.detect()[0]!.id);

    expect(stars.isStarred("h1:new")).toBe(true);
    expect(stars.isStarred("h1:new-t1")).toBe(true);
    expect(stars.isStarred("h1:old")).toBe(false);
    expect(playlists.items(pl.id)[0]!.workId).toBe("h1:new-t1");
    expect((db.prepare("SELECT work_id FROM queue").get() as { work_id: string }).work_id).toBe("h1:new-t1");
    expect((db.prepare("SELECT work_id FROM play_history").get() as { work_id: string }).work_id)
      .toBe("h1:new-t1");
  });

  it("keeps one star rather than failing when both sides were starred", () => {
    seedAlbum("h1:old", { missingSince: "2026-01-01" });
    seedAlbum("h1:new");
    const stars = createStars(db);
    stars.set("h1:old", "album", true);
    stars.set("h1:new", "album", true);

    const relink = build();
    relink.confirm(relink.detect()[0]!.id);

    expect(stars.isStarred("h1:new")).toBe(true);
    expect(db.prepare("SELECT COUNT(*) AS n FROM stars").get()).toEqual({ n: 1 });
  });

  it("strands nothing when a proposal is rejected", () => {
    seedAlbum("h1:old", { missingSince: "2026-01-01" });
    seedAlbum("h1:new");
    const stars = createStars(db);
    stars.set("h1:old", "album", true);

    const relink = build();
    relink.reject(relink.detect()[0]!.id);

    expect(stars.isStarred("h1:old")).toBe(true);
    expect(stars.isStarred("h1:new")).toBe(false);
    expect(store.getAlbum("h1:old")).toBeDefined();
  });

  it("offers cleanup only for missing albums with no proposal outstanding", () => {
    seedAlbum("h1:matched", { missingSince: "2026-01-01" });
    seedAlbum("h1:new");
    seedAlbum("h1:orphan", { albumArtist: "Nobody", title: "Nothing", missingSince: "2026-01-01" }, [11, 12, 13]);

    const relink = build();
    relink.detect();
    expect(relink.cleanupList().map((a) => a.workId)).toEqual(["h1:orphan"]);
  });

  // Everything automatic stamps missing_since and stops. This is the one exception, and it
  // must stay the only one.
  it("purges only on request, and only an album already marked missing", () => {
    seedAlbum("h1:gone", { missingSince: "2026-01-01" });
    seedAlbum("h1:here");
    const stars = createStars(db);
    stars.set("h1:gone-t1", "track", true);

    const relink = build();
    expect(relink.purge("h1:here").deleted).toBe(false);
    expect(store.getAlbum("h1:here")).toBeDefined();

    expect(relink.purge("h1:gone").deleted).toBe(true);
    expect(store.getAlbum("h1:gone")).toBeUndefined();
    expect(store.listTracks("h1:gone")).toEqual([]);
    expect(stars.isStarred("h1:gone-t1")).toBe(false);
  });
});
