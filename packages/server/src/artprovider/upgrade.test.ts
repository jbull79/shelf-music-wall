import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createArtCache } from "../art/cache.js";
import { createCatalogStore } from "../catalog/store.js";
import { migrate, openDb, type Database } from "../db/index.js";
import type { LibraryProvider } from "../library/types.js";
import type { ArtProvider } from "./types.js";
import { upgradeArt } from "./upgrade.js";
import { createProviderChain } from "./chain.js";

let dir: string; let db: Database;
let store: ReturnType<typeof createCatalogStore>;
let artCache: ReturnType<typeof createArtCache>;

const square = async (px: number, shade = 90): Promise<Buffer> =>
  sharp({ create: { width: px, height: px, channels: 3, background: { r: shade, g: 60, b: 120 } } })
    .jpeg().toBuffer();

const library = (art: () => Promise<Buffer>): LibraryProvider => ({
  async *listAlbums() {}, getAlbum: async () => { throw new Error("unused"); },
  streamUrl: () => "", artUrl: () => "", fetchArt: art, health: async () => ({ ok: true }),
});

function seed(workId: string, artPx: number | null, over: Record<string, unknown> = {}): void {
  store.upsertAlbum({
    workId, albumArtist: "Radiohead", title: "In Rainbows", year: 2007, trackCount: 10,
    durationS: 600, upstreamId: `u-${workId}`, artHash: "old", sourceId: 1, missingSince: null,
    ...over,
  });
  store.setArtPx(workId, artPx);
}

function provider(over: Partial<ArtProvider> = {}): ArtProvider {
  return {
    name: "test",
    findCandidates: async () => [
      { id: "mb-1", title: "In Rainbows", artist: "Radiohead", trackCount: 10, score: 1 },
    ],
    fetchArt: async () => square(1200),
    ...over,
  };
}

const run = (p: ArtProvider, wantPx = 900) =>
  upgradeArt({ store, artCache, provider: p, options: { wantPx } });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-upgrade-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  store = createCatalogStore(db);
  artCache = createArtCache({ dir: join(dir, "art"), library: library(async () => square(130)) });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

describe("choosing what to upgrade", () => {
  it("takes albums below the threshold, smallest first", async () => {
    seed("h1:a", 130); seed("h1:b", 600); seed("h1:c", 1000);
    const seen: string[] = [];
    await run(provider({
      findCandidates: async (q) => { seen.push(String(q.trackCount)); return []; },
    }));
    // Two considered, not three: the 1000px album is already good enough.
    expect(seen).toHaveLength(2);
  });

  // Unknown is not the same as bad. Acting on it would put the whole library through a
  // rate-limited service for no reason.
  it("leaves an unmeasured album alone", async () => {
    seed("h1:unmeasured", null);
    const find = vi.fn(async () => []);
    await run(provider({ findCandidates: find }));
    expect(find).not.toHaveBeenCalled();
  });

  // 2026-11-27: an album holding some of a release's songs is matched by where they sit on it
  it("asks with the album's live songs, as the files number them", async () => {
    seed("h1:a", 130);
    store.upsertTrack({ workId: "h1:t2", albumWorkId: "h1:a", title: "Bodysnatchers", artist: "Radiohead", disc: 1, track: 2,
      durationS: 200, upstreamId: "t2", mbid: null, path: "/m/02.mp3", format: "mp3", missingSince: null });
    store.upsertTrack({ workId: "h1:t9", albumWorkId: "h1:a", title: "Gone", artist: "Radiohead", disc: 1, track: 9,
      durationS: 200, upstreamId: "t9", mbid: null, path: "/m/09.mp3", format: "mp3", missingSince: "2026-01-01" });
    let songs: unknown;
    await run(provider({ findCandidates: async (q) => { songs = q.songs; return []; } }));
    expect(songs).toEqual([{ disc: 1, track: 2, title: "Bodysnatchers" }]);
  });

  it("leaves a missing album alone", async () => {
    seed("h1:gone", 130, { missingSince: "2026-01-01" });
    const find = vi.fn(async () => []);
    await run(provider({ findCandidates: find }));
    expect(find).not.toHaveBeenCalled();
  });
});

describe("the index's stand-in image", () => {
  // Navidrome serves one stock picture (a blue record) for every album without a cover. Shelf
  // measured it at 1024px and took it for good artwork, so 225 albums were never looked up.
  it("treats an image shared by three different artists as no art: looked up, first, and any cover over 300px wins", async () => {
    for (const [id, artist] of [["h1:a", "Jack Johnson"], ["h1:b", "Jamiroquai"], ["h1:c", "Lily Allen"]] as const) {
      seed(id, 1024, { albumArtist: artist, title: id, artHash: "stock" });
    }
    seed("h1:small", 500, { albumArtist: "Someone", title: "small" });
    const seen: string[] = [];
    const report = await run(provider({
      findCandidates: async (q) => { seen.push(q.album); return [{ id: "x", title: q.album, artist: q.artist, trackCount: 10, score: 1 }]; },
      fetchArt: async () => square(600),
    }));
    expect(seen.slice(0, 3).sort()).toEqual(["h1:a", "h1:b", "h1:c"]);
    // 600px beats a stand-in (no art: anything over 300) and, being bigger, the real 500px sleeve
    // too (any bigger cover wins, the owner 2026-10-24) -- the stand-ins looked up first.
    expect(report.replaced).toBe(4);
  });
});

// The library check's "Find its cover" (catalog/libraryCheck.ts): one album, its borrowed
// picture taken as no art, so a right 600px sleeve is not refused for being under 1.25x a 1000px
// guess.
describe("looking up named albums only", () => {
  it("looks up just those albums, their art taken as none, and says what came of it", async () => {
    seed("h1:inxs", 1000); seed("h1:other", 130);
    const seen: string[] = [];
    const report = await upgradeArt({
      store, artCache, provider: provider({ findCandidates: async (q) => { seen.push(q.album); return [{ id: "mb-1", title: "In Rainbows", artist: "Radiohead", trackCount: 10, score: 1 }]; }, fetchArt: async () => square(600) }),
      options: { wantPx: 900, only: new Set(["h1:inxs"]) },
    });
    expect(seen).toHaveLength(1);
    expect(report.replaced).toBe(1);
    expect(store.getAlbum("h1:inxs")!.artPx).toBe(600);
  });

  it("leaves a named album kept at 900 px or more alone", async () => {
    seed("h1:locked", 1000); store.setArtSource("h1:locked", "remote:musicbrainz:x", "2026-10-01"); store.setArtLocked("h1:locked", true);
    const find = vi.fn(async () => []);
    const report = await upgradeArt({ store, artCache, provider: provider({ findCandidates: find }), options: { wantPx: 900, only: new Set(["h1:locked"]) } });
    expect(find).not.toHaveBeenCalled();
    expect(report.considered).toBe(0);
  });
});

// The owner, 2026-10-21: "we should only lock it out if it is a min of 900 -- even if we click keep, if we
// find a better version we should still be able to replace it."
describe("a kept cover", () => {
  // The owner, 2026-10-24: "forget the quarter bigger -- if the cover is bigger then replace it; that
  // shouldn't stop us looking again and replacing it later if a bigger, better cover is found"
  it("under 900 px is still looked up, and replaced by any bigger one, then by a bigger one again", async () => {
    seed("h1:kept", 600); store.setArtSource("h1:kept", "remote:musicbrainz:x", "2026-10-01"); store.setArtLocked("h1:kept", true);
    const same = await upgradeArt({ store, artCache, provider: provider({ fetchArt: async () => square(600) }), options: { wantPx: 900 } });
    expect(same).toMatchObject({ considered: 1, replaced: 0 });
    const near = await upgradeArt({ store, artCache, provider: provider({ fetchArt: async () => square(700) }), options: { wantPx: 900 } });
    expect(near.replaced).toBe(1);
    expect(store.getAlbum("h1:kept")!.artPx).toBe(700);
    const better = await upgradeArt({ store, artCache, provider: provider({ fetchArt: async () => square(1200) }), options: { wantPx: 900 } });
    expect(better.replaced).toBe(1);
    expect(store.getAlbum("h1:kept")!.artPx).toBe(1200);
    // a new found cover: nobody has ruled on it yet, so it waits for review like any other
    // (Review B: it stayed locked, skipped review, and at 900 px+ was never looked at again)
    expect(store.getAlbum("h1:kept")!.artLocked).toBe(false);
    expect(store.listUpgraded().map((a) => a.workId)).toContain("h1:kept");
  });

  it("of 900 px or more is left alone", async () => {
    seed("h1:kept", 900); store.setArtSource("h1:kept", "remote:musicbrainz:x", "2026-10-01"); store.setArtLocked("h1:kept", true);
    const find = vi.fn(async () => []);
    await upgradeArt({ store, artCache, provider: provider({ findCandidates: find }), options: { wantPx: 1500 } });
    expect(find).not.toHaveBeenCalled();
  });
});

describe("carrying on where the last run stopped", () => {
  const titles = (seen: string[]) => provider({ findCandidates: async (q) => { seen.push(q.album); return []; } });

  it("looks at the albums checked longest ago first, so a stopped run resumes rather than restarts", async () => {
    seed("h1:a", 100, { title: "A" }); seed("h1:b", 200, { title: "B" }); seed("h1:c", 300, { title: "C" });
    const first: string[] = [];
    // Stopped after one album -- as a restart or the Stop button would.
    await upgradeArt({ store, artCache, provider: titles(first), options: { wantPx: 900, shouldStop: () => first.length >= 1 } });
    expect(first).toEqual(["A"]);

    const second: string[] = [];
    await run(titles(second));
    expect(second).toEqual(["B", "C", "A"]);
  });

  it("does not count an album as checked when the lookup could not reach a service", async () => {
    seed("h1:a", 500, { title: "A" }); seed("h1:b", 300, { title: "B" });
    await run(provider({ findCandidates: async (q) => { if (q.album === "A") throw new Error("HTTP 403"); return []; } }));
    // B was really looked at; A was not, so A goes first next time despite being the bigger.
    const next: string[] = [];
    await run(titles(next));
    expect(next).toEqual(["A", "B"]);
  });

  it("marks a replaced album as checked", async () => {
    seed("h1:a", 130);
    await run(provider());
    expect(store.getAlbum("h1:a")?.artCheckedAt).toEqual(expect.any(String));
  });
});

describe("the rule: if we are not sure, leave what is there", () => {
  it("replaces when the match is certain and the art is much bigger", async () => {
    seed("h1:a", 130);
    const report = await run(provider());
    expect(report).toMatchObject({ replaced: 1, leftAlone: 0, failed: 0 });
    expect(store.getAlbum("h1:a")!.artPx).toBe(1200);
    expect(store.getAlbum("h1:a")!.artHash).not.toBe("old");
  });

  it("refuses a match the provider is not confident about", async () => {
    seed("h1:a", 130);
    const fetchArt = vi.fn(async () => square(1200));
    const report = await run(provider({
      findCandidates: async () => [
        { id: "mb-1", title: "In Rainbows", artist: "Radiohead", trackCount: 2, score: 0.6 },
      ],
      fetchArt,
    }));
    expect(report).toMatchObject({ replaced: 0, leftAlone: 1 });
    // And does not even fetch it: an uncertain match is not worth a request.
    expect(fetchArt).not.toHaveBeenCalled();
    expect(store.getAlbum("h1:a")!.artPx).toBe(130);
  });

  it("leaves the album alone when nothing matched at all", async () => {
    seed("h1:a", 130);
    const report = await run(provider({ findCandidates: async () => [] }));
    expect(report).toMatchObject({ replaced: 0, leftAlone: 1 });
    expect(store.getAlbum("h1:a")!.artHash).toBe("old");
  });

  it("leaves the album alone when the release has no sleeve uploaded", async () => {
    seed("h1:a", 130);
    const report = await run(provider({ fetchArt: async () => null }));
    expect(report).toMatchObject({ replaced: 0, leftAlone: 1 });
  });

  // Dylan's Greatest Hits (2026-11-29): the first release it was sure of has no sleeve on the
  // Cover Art Archive; another, the same ten songs, has one
  it("tries the next release it is sure of when the first has no sleeve", async () => {
    seed("h1:a", 130);
    const fetchArt = vi.fn(async (id: string) => (id === "mb-2" ? square(1200) : null));
    const report = await run(provider({
      findCandidates: async () => [
        { id: "mb-1", title: "In Rainbows", artist: "Radiohead", trackCount: 10, score: 0.95 },
        { id: "mb-2", title: "In Rainbows", artist: "Radiohead", trackCount: 10, score: 0.95 },
        { id: "mb-3", title: "In Rainbows", artist: "Radiohead", trackCount: 2, score: 0.6 },
      ],
      fetchArt,
    }));
    expect(report).toMatchObject({ replaced: 1, leftAlone: 0 });
    expect(fetchArt.mock.calls.map((c) => c[0])).toEqual(["mb-1", "mb-2"]);
    expect(store.getAlbum("h1:a")!.artSource).toBe("remote:test:mb-2");
  });

  it("asks for at most three sleeves, and never one it is not sure of", async () => {
    seed("h1:a", 130);
    const fetchArt = vi.fn(async () => null);
    const sure = (id: string) => ({ id, title: "In Rainbows", artist: "Radiohead", trackCount: 10, score: 1 });
    const report = await run(provider({
      findCandidates: async () => [sure("mb-1"), sure("mb-2"), sure("mb-3"), sure("mb-4")],
      fetchArt,
    }));
    expect(report).toMatchObject({ replaced: 0, leftAlone: 1 });
    expect(fetchArt).toHaveBeenCalledTimes(3);
  });

  // Swapping 600px for 620px churns the cache and the art hash for a difference nobody can see.
  it("refuses art no bigger than what we already have, and takes any that is bigger", async () => {
    seed("h1:a", 600);
    const same = await run(provider({ fetchArt: async () => square(600) }));
    expect(same).toMatchObject({ replaced: 0, leftAlone: 1 });
    expect(store.getAlbum("h1:a")!.artPx).toBe(600);
    const bigger = await run(provider({ fetchArt: async () => square(620) }));
    expect(bigger.replaced).toBe(1);
    expect(store.getAlbum("h1:a")!.artPx).toBe(620);
  });

  it("counts a broken image as a failure and changes nothing", async () => {
    seed("h1:a", 130);
    const report = await run(provider({ fetchArt: async () => Buffer.from("not an image") }));
    expect(report.replaced).toBe(0);
    expect(report.failed).toBe(1);
    expect(store.getAlbum("h1:a")!.artHash).toBe("old");
  });

  it("keeps going after one album fails", async () => {
    seed("h1:a", 130); seed("h1:b", 140, { title: "Kid A" });
    let first = true;
    const report = await run(provider({
      fetchArt: async () => {
        if (first) { first = false; throw new Error("network"); }
        return square(1200);
      },
    }));
    expect(report).toMatchObject({ considered: 2, replaced: 1, failed: 1 });
  });
});

describe("running it", () => {
  it("stops when asked, mid-library", async () => {
    for (let i = 0; i < 5; i++) seed(`h1:${i}`, 130 + i, { title: `Album ${i}` });
    let done = 0;
    const report = await upgradeArt({
      store, artCache, provider: provider(),
      options: { wantPx: 900, shouldStop: () => done >= 2, onProgress: () => { done++; } },
    });
    expect(report.considered).toBe(2);
  });

  it("reports progress against the real total", async () => {
    seed("h1:a", 130); seed("h1:b", 140, { title: "Kid A" });
    const seen: [number, number][] = [];
    await upgradeArt({
      store, artCache, provider: provider(),
      options: { wantPx: 900, onProgress: (d, t) => seen.push([d, t]) },
    });
    expect(seen).toEqual([[1, 2], [2, 2]]);
  });
});

describe("falling through the sources", () => {
  const confident = (id: string) => [{ id, title: "In Rainbows", artist: "Radiohead", trackCount: 10, score: 1 }];

  it("asks the next source when the first is confident but its sleeve is too small", async () => {
    seed("h1:a", 300);
    const chain = createProviderChain([
      provider({ name: "musicbrainz", findCandidates: async () => confident("mb"), fetchArt: async () => square(280) }),
      provider({ name: "itunes", findCandidates: async () => confident("it"), fetchArt: async () => square(1200) }),
    ]);
    const report = await run(chain);
    expect(report.replaced).toBe(1);
    expect(store.getAlbum("h1:a")?.artSource).toBe("remote:itunes:it");
  });

  it("asks the next source when the first is not confident", async () => {
    seed("h1:a", 300);
    const chain = createProviderChain([
      provider({ name: "musicbrainz", findCandidates: async () => [{ ...confident("mb")[0]!, score: 0.6 }] }),
      provider({ name: "itunes", findCandidates: async () => confident("it") }),
    ]);
    expect((await run(chain)).replaced).toBe(1);
  });

  it("asks the next source when the first errors", async () => {
    seed("h1:a", 300);
    const chain = createProviderChain([
      provider({ name: "musicbrainz", findCandidates: async () => { throw new Error("HTTP 503"); } }),
      provider({ name: "itunes", findCandidates: async () => confident("it") }),
    ]);
    expect((await run(chain)).replaced).toBe(1);
  });

  it("leaves the album alone when no source is both confident and big enough", async () => {
    seed("h1:a", 800);
    const chain = createProviderChain([
      provider({ name: "musicbrainz", fetchArt: async () => square(800) }),
      provider({ name: "itunes", findCandidates: async () => [] }),
    ]);
    expect((await run(chain)).leftAlone).toBe(1);
    expect(store.getAlbum("h1:a")?.artHash).toBe("old");
  });

  it("counts a failure when every source errored", async () => {
    seed("h1:a", 300);
    const down = async () => { throw new Error("down"); };
    const chain = createProviderChain([provider({ name: "a", findCandidates: down }), provider({ name: "b", findCandidates: down })]);
    expect((await run(chain)).failed).toBe(1);
  });

  // A throttled Apple and an empty MusicBrainz is not "nothing better exists" -- one of the two
  // was never really asked. Calling it left alone made a run look finished when it was not.
  it("counts a failure, not left alone, when a source errored and none helped", async () => {
    seed("h1:a", 300);
    const chain = createProviderChain([
      provider({ name: "musicbrainz", findCandidates: async () => [] }),
      provider({ name: "itunes", findCandidates: async () => { throw new Error("itunes search returned HTTP 403"); } }),
    ]);
    const report = await run(chain);
    expect(report).toMatchObject({ failed: 1, leftAlone: 0 });
  });

  it("records what the cover was matched as", async () => {
    seed("h1:a", 300, { albumArtist: "Various", title: "In Rainbows - CD 1", trackCount: 10 });
    await run(provider({ findCandidates: async () => [{ id: "mb-1", title: "In Rainbows", artist: "Various Artists", trackCount: 10, score: 1 }] }));
    expect(store.getAlbum("h1:a")?.artMatchedAs).toBe("Various Artists — In Rainbows, disc 1");
  });

  it("searches with the cleaned name, and an override beats it", async () => {
    seed("h1:a", 300, { title: "In Rainbows (Disc 1)" });
    store.setArtLookup("h1:a", { artist: null, title: "In Rainbows Special", disc: null });
    const seen: string[] = [];
    await run(provider({ findCandidates: async (q) => { seen.push(`${q.album}|${q.disc}`); return []; } }));
    expect(seen).toEqual(["In Rainbows Special|1"]);
  });
});

describe("albums with no art at all", () => {
  it("are looked up first, and take any confident cover of 300px or more", async () => {
    seed("h1:small", 130);
    seed("h1:none", null, { artHash: null });
    const order: string[] = [];
    await run(provider({
      findCandidates: async (q) => { order.push(q.album); return [{ id: "x", title: q.album, artist: "Radiohead", trackCount: 10, score: 1 }]; },
      fetchArt: async () => square(320),
    }));
    expect(order).toHaveLength(2);
    expect(store.getAlbum("h1:none")?.artSource).toBe("remote:test:x");
  });

  it("refuse a cover under 300px", async () => {
    seed("h1:none", null, { artHash: null });
    expect((await run(provider({ fetchArt: async () => square(250) }))).leftAlone).toBe(1);
  });
});


// Spec 2026-10-24: a carefully tagged album's cover is never replaced, not even by the library
// check's "Find its cover".
describe("trusted albums", () => {
  it("a trusted album's cover is never a candidate, even asked for alone", async () => {
    seed("h1:tidy", 130); seed("h1:messy", 130, { title: "Messy" });
    const seen: string[] = [];
    const p = provider({ findCandidates: async (q) => { seen.push(q.album); return []; } });
    await upgradeArt({ store, artCache, provider: p, trusted: new Set(["h1:tidy"]), options: { wantPx: 900 } });
    expect(seen).toEqual(["Messy"]);
    const alone = await upgradeArt({ store, artCache, provider: p, trusted: new Set(["h1:tidy"]), options: { wantPx: 900, only: new Set(["h1:tidy"]) } });
    expect(alone.considered).toBe(0);
  });
});
