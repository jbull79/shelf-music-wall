import { describe, expect, it, vi } from "vitest";
import { CONFIDENT, createMusicBrainzProvider, sameSongTitle } from "./musicbrainz.js";

const release = (over: Record<string, unknown> = {}) => ({
  id: "mb-1", title: "In Rainbows", "artist-credit": [{ name: "Radiohead" }],
  "track-count": 10, ...over,
});

function provider(handler: (url: string) => Response | Promise<Response>) {
  const fetchImpl = vi.fn(async (url: string | URL) => handler(String(url))) as unknown as typeof fetch;
  return {
    p: createMusicBrainzProvider({ contact: "test@example.com", minIntervalMs: 0, fetchImpl }),
    fetchImpl: fetchImpl as unknown as ReturnType<typeof vi.fn>,
  };
}

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

describe("finding a release", () => {
  it("takes the album's own release id without searching", async () => {
    const { p, fetchImpl } = provider(() => json({ releases: [] }));
    const found = await p.findCandidates({
      artist: "Radiohead", album: "In Rainbows", mbid: "mb-known", trackCount: 10,
    });
    expect(found).toEqual([expect.objectContaining({ id: "mb-known", score: 1 })]);
    // The tagger already answered the question; asking again would be a wasted request.
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("scores an exact artist, title and track count as certain", async () => {
    const { p } = provider(() => json({ releases: [release()] }));
    const [best] = await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 });
    expect(best!.score).toBe(1);
    expect(best!.score).toBeGreaterThanOrEqual(CONFIDENT);
  });

  // The rule the whole feature turns on: unsure means leave the existing art alone.
  it("drops a release whose artist is different, however well it ranked upstream", async () => {
    const { p } = provider(() => json({
      releases: [release({ "artist-credit": [{ name: "Radiohead Tribute Band" }] })],
    }));
    expect(await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 }))
      .toEqual([]);
  });

  it("drops a release whose title is different", async () => {
    const { p } = provider(() => json({ releases: [release({ title: "In Rainbows Disk 2" })] }));
    expect(await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 }))
      .toEqual([]);
  });

  // A single, an album and a deluxe reissue share a name and have different sleeves.
  it("scores a big track-count difference below the confident threshold", async () => {
    const { p } = provider(() => json({ releases: [release({ "track-count": 2 })] }));
    const [best] = await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 });
    expect(best!.score).toBeLessThan(CONFIDENT);
  });

  it("tolerates a bonus track", async () => {
    const { p } = provider(() => json({ releases: [release({ "track-count": 11 })] }));
    const [best] = await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 });
    expect(best!.score).toBeGreaterThanOrEqual(CONFIDENT);
  });

  it("ignores case and punctuation, which are tagging noise rather than difference", async () => {
    const { p } = provider(() => json({
      releases: [release({ title: "in rainbows!", "artist-credit": [{ name: "RADIOHEAD" }] })],
    }));
    const [best] = await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 });
    expect(best!.score).toBe(1);
  });

  it("sums track counts across the discs of a multi-disc release", async () => {
    const { p } = provider(() => json({
      releases: [release({ "track-count": undefined, media: [{ "track-count": 12 }, { "track-count": 10 }] })],
    }));
    const [best] = await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 22 });
    expect(best!.trackCount).toBe(22);
    expect(best!.score).toBe(1);
  });

  it("sends a contactable user agent, as MusicBrainz requires", async () => {
    let seen: Headers | undefined;
    const fetchImpl = vi.fn(async (_u: string | URL, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      return json({ releases: [] });
    }) as unknown as typeof fetch;
    const p = createMusicBrainzProvider({ contact: "someone@example.com", minIntervalMs: 0, fetchImpl });
    await p.findCandidates({ artist: "A", album: "B" });
    expect(seen!.get("user-agent")).toContain("someone@example.com");
    expect(seen!.get("user-agent")).toContain("Shelf");
  });
});

describe("a service that is busy rather than broken", () => {
  // MusicBrainz answers 503 "currently busy" under load, through no fault of the caller.
  // Treating that as a failure leaves most of a library unimproved on a bad afternoon.
  it("retries a 503 and succeeds when the service recovers", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      return calls < 3
        ? new Response(JSON.stringify({ error: "busy" }), { status: 503 })
        : json({ releases: [release()] });
    }) as unknown as typeof fetch;
    const p = createMusicBrainzProvider({ contact: "t@example.com", minIntervalMs: 0, fetchImpl });

    const found = await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 });
    expect(found[0]!.score).toBe(1);
    expect(calls).toBe(3);
  }, 60_000);

  it("gives up rather than retrying forever", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    const p = createMusicBrainzProvider({ contact: "t@example.com", minIntervalMs: 0, fetchImpl });
    await expect(p.findCandidates({ artist: "A", album: "B" })).rejects.toThrow(/503/);
    // Four attempts: the first, then three backoffs.
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  }, 120_000);

  it("does not retry an ordinary error", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 400 })) as unknown as typeof fetch;
    const p = createMusicBrainzProvider({ contact: "t@example.com", minIntervalMs: 0, fetchImpl });
    await expect(p.findCandidates({ artist: "A", album: "B" })).rejects.toThrow(/400/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("fetching the sleeve", () => {
  const image = (type = "image/jpeg", url = "https://coverartarchive.org/x.jpg"): Response =>
    new Response(Buffer.from("JPEGBYTES"), { status: 200, headers: { "content-type": type } });

  it("returns the bytes for a release that has one", async () => {
    const { p } = provider(() => image());
    expect((await p.fetchArt("mb-1"))!.toString()).toBe("JPEGBYTES");
  });

  it("returns null for a release nobody has uploaded a sleeve for", async () => {
    const { p } = provider(() => new Response("", { status: 404 }));
    expect(await p.fetchArt("mb-1")).toBeNull();
  });

  // Remote bytes are untrusted. A file that is not an image must not reach the disk cache.
  it("refuses a response that is not an image", async () => {
    const { p } = provider(() => new Response("<html>nope</html>", {
      status: 200, headers: { "content-type": "text/html" },
    }));
    await expect(p.fetchArt("mb-1")).rejects.toThrow(/content type|text\/html/);
  });

  // The wall is LAN-only by design; these two services are the whole of its outbound
  // surface, and a redirect off them is refused rather than followed to wherever it points.
  it("refuses bytes that arrived from a host outside the allowlist", async () => {
    const { p } = provider(() => {
      const res = new Response(Buffer.from("JPEGBYTES"), {
        status: 200, headers: { "content-type": "image/jpeg" },
      });
      Object.defineProperty(res, "url", { value: "https://elsewhere.example.com/x.jpg" });
      return res;
    });
    await expect(p.fetchArt("mb-1")).rejects.toThrow(/outside the allowlist/);
  });

  it("accepts the archive.org host the Cover Art Archive redirects to", async () => {
    const { p } = provider(() => {
      const res = new Response(Buffer.from("JPEGBYTES"), {
        status: 200, headers: { "content-type": "image/jpeg" },
      });
      Object.defineProperty(res, "url", { value: "https://ia903108.us.archive.org/x.jpg" });
      return res;
    });
    expect((await p.fetchArt("mb-1"))!.toString()).toBe("JPEGBYTES");
  });
});

describe("multi-disc releases", () => {
  it("reads per-disc track counts from media", async () => {
    const { p } = provider(() => json({ releases: [release({
      title: "Now That's What I Call Music! 55", "artist-credit": [{ name: "Various Artists" }],
      "track-count": 42, media: [{ "track-count": 21 }, { "track-count": 21 }],
    })] }));
    const [best] = await p.findCandidates({
      artist: "Various Artists", album: "Now That's What I Call Music 55", trackCount: 21, disc: 2,
    });
    expect(best!.discTrackCounts).toEqual([21, 21]);
    expect(best!.score).toBe(1);
  });
});

describe("a release's track list", () => {
  it("reads media and tracks", async () => {
    const urls: string[] = [];
    const { p } = provider((url) => {
      urls.push(url);
      return json({ id: "mb-gh", media: [
        { position: 1, tracks: [{ position: 1, title: "Your Song" }, { position: 2, title: "Daniel" }] },
        { position: 2, tracks: [{ position: 1, title: "Levon" }] },
      ] });
    });
    expect(await p.trackList("mb-gh")).toEqual([
      { disc: 1, position: 1, title: "Your Song" }, { disc: 1, position: 2, title: "Daniel" }, { disc: 2, position: 1, title: "Levon" },
    ]);
    expect(urls[0]).toBe("https://musicbrainz.org/ws/2/release/mb-gh?inc=recordings&fmt=json");
  });

  it("keeps each song's length, in whole seconds, when MusicBrainz knows it (2026-12-09)", async () => {
    const { p } = provider(() => json({ id: "mb-cd", media: [
      { position: 1, tracks: [{ position: 1, title: "Chinese Democracy", length: 282946 }, { position: 2, title: "Shackler's Revenge" }] },
    ] }));
    expect(await p.trackList("mb-cd")).toEqual([
      { disc: 1, position: 1, title: "Chinese Democracy", lengthS: 283 }, { disc: 1, position: 2, title: "Shackler's Revenge" },
    ]);
  });

  it("says why when MusicBrainz will not answer", async () => {
    const { p } = provider(() => new Response("", { status: 404 }));
    await expect(p.trackList("nope")).rejects.toThrow(/HTTP 404/);
  });
});

// 2026-11-27: The owner's Queen "Greatest Hits" folder holds 9 of the US Hollywood release's 17 songs,
// each at its own number on it. 9 against 17 is no count match, and every Queen "Greatest Hits"
// has 17 songs, so it was never sure -- though the songs themselves said which release it is.
describe("an album holding some of a release's songs", () => {
  const QUEEN = ["We Will Rock You", "We Are the Champions", "Another One Bites the Dust", "Killer Queen", "Somebody to Love",
    "Fat Bottomed Girls", "Bicycle Race", "You’re My Best Friend", "Crazy Little Thing Called Love", "Now I’m Here", "Play the Game",
    "Seven Seas of Rhye", "Body Language", "Save Me", "Don’t Stop Me Now", "Good Old Fashioned Lover Boy", "I Want to Break Free"];
  const UK = ["Bohemian Rhapsody", "Another One Bites the Dust", "Killer Queen", "Fat Bottomed Girls", "Bicycle Race", "You’re My Best Friend",
    "Don’t Stop Me Now", "Save Me", "Crazy Little Thing Called Love", "Somebody to Love", "Now I’m Here", "Good Old-Fashioned Lover Boy",
    "Play the Game", "Flash", "Seven Seas of Rhye", "We Will Rock You", "We Are the Champions"];
  // what the folder holds: numbers 2 to 15, with gaps
  const HELD = [2, 4, 5, 8, 10, 12, 13, 14, 15].map((n) => ({ disc: 1, track: n, title: QUEEN[n - 1]!.replace(/’/g, "'") }));
  const gh = (id: string) => ({ id, title: "Greatest Hits", "artist-credit": [{ name: "Queen" }], "track-count": 17 });
  const media = (titles: string[]) => json({ media: [{ position: 1, tracks: titles.map((title, i) => ({ position: i + 1, title })) }] });
  function queen(lists: Record<string, string[]>, releases = ["uk", "us", "ca"]) {
    const asked: string[] = [];
    const { p } = provider((url) => {
      const m = /\/release\/([^?]+)\?inc=recordings/.exec(url);
      if (m) { asked.push(m[1]!); return media(lists[m[1]!] ?? []); }
      return json({ releases: releases.map(gh) });
    });
    return { p, asked };
  }
  const q = { artist: "Queen", album: "Greatest Hits", trackCount: 9, songs: HELD };

  it("is sure of the release whose songs sit at each of its numbers", async () => {
    const { p, asked } = queen({ uk: UK, us: QUEEN, ca: QUEEN });
    const found = await p.findCandidates(q);
    expect(found[0]).toEqual(expect.objectContaining({ id: "us" }));
    expect(found[0]!.score).toBeGreaterThanOrEqual(CONFIDENT);
    // the UK one read and ruled out
    expect(asked).toEqual(["uk", "us", "ca"]);
    expect(found.find((c) => c.id === "uk")!.score).toBeLessThan(CONFIDENT);
  });

  // Dylan's Greatest Hits (2026-11-29): the first that fits had no sleeve, the second one did
  it("is sure of every release that fits, in the order found", async () => {
    const { p } = queen({ uk: UK, us: QUEEN, ca: QUEEN }, ["us", "uk", "ca"]);
    const found = await p.findCandidates(q);
    expect(found.slice(0, 2).map((c) => [c.id, c.score >= CONFIDENT])).toEqual([["us", true], ["ca", true]]);
    expect(found[2]).toEqual(expect.objectContaining({ id: "uk" }));
  });

  it("is not sure when one song sits at another number", async () => {
    const moved = [...QUEEN]; [moved[12], moved[13]] = [moved[13]!, moved[12]!];
    const { p } = queen({ uk: UK, us: moved, ca: UK });
    expect((await p.findCandidates(q)).every((c) => c.score < CONFIDENT)).toBe(true);
  });

  it("reads no song lists for fewer than three songs, or songs with no number", async () => {
    const { p, asked } = queen({ us: QUEEN });
    await p.findCandidates({ ...q, trackCount: 2, songs: HELD.slice(0, 2) });
    await p.findCandidates({ ...q, songs: HELD.map((s, i) => (i === 3 ? { ...s, track: null } : s)) });
    expect(asked).toEqual([]);
  });

  it("reads none when a release's count already makes it sure", async () => {
    const { p, asked } = queen({ us: QUEEN });
    await p.findCandidates({ ...q, trackCount: 17 });
    expect(asked).toEqual([]);
  });

  it("reads at most five song lists", async () => {
    const { p, asked } = queen({}, ["a", "b", "c", "d", "e", "f", "g"]);
    await p.findCandidates(q);
    expect(asked).toHaveLength(5);
  });

  // Dylan's Greatest Hits (2026-11-29): the file says "Positively Fourth Street", the release "4th"
  it("counts a number written as a word the same as its digits", async () => {
    const DYLAN = ["Rainy Day Women #12 & 35", "Blowin' in the Wind", "The Times They Are A-Changin'", "It Ain't Me, Babe",
      "Like a Rolling Stone", "Mr. Tambourine Man", "Subterranean Homesick Blues", "I Want You", "Positively 4th Street", "Just Like a Woman"];
    const held = [1, 2, 3, 4, 5, 7, 9, 10].map((n) => ({ disc: 1, track: n, title: DYLAN[n - 1]!.replace("4th", "Fourth") }));
    const { p } = queen({ us: DYLAN }, ["us"]);
    const [best] = await p.findCandidates({ ...q, trackCount: 8, songs: held });
    expect(best!.score).toBeGreaterThanOrEqual(CONFIDENT);
  });

  it("matches words to digits both ways, and still tells different numbers apart", () => {
    expect(sameSongTitle("Two Hearts", "2 Hearts")).toBe(true);
    expect(sameSongTitle("Positively 4th Street", "Positively Fourth Street")).toBe(true);
    expect(sameSongTitle("Twenty One Pilots", "21 Pilots")).toBe(true);
    expect(sameSongTitle("One Of Us", "1 of Us")).toBe(true);
    expect(sameSongTitle("Third Stone", "4th Stone")).toBe(false);
    expect(sameSongTitle("Someone", "Some1")).toBe(false); // whole words only
  });

  it("reads none for one disc of a set", async () => {
    const { p, asked } = queen({ us: QUEEN });
    await p.findCandidates({ ...q, disc: 2 });
    expect(asked).toEqual([]);
  });
});
