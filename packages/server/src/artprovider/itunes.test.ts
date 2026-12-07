import { describe, expect, it, vi } from "vitest";
import { createITunesProvider, upscaleUrl } from "./itunes.js";

const result = (over: Record<string, unknown> = {}) => ({
  collectionName: "In Rainbows", artistName: "Radiohead", trackCount: 10,
  artworkUrl100: "https://is1-ss10.mzstatic.com/image/thumb/abc/100x100bb.jpg", ...over,
});

const provider = (handler: (url: string) => Response) => {
  const fetchImpl = vi.fn(async (u: string | URL) => handler(String(u))) as unknown as typeof fetch;
  return { p: createITunesProvider({ minIntervalMs: 0, fetchImpl }), fetchImpl };
};

// The endpoint answers with text/javascript, so the body is parsed rather than assumed.
const body = (results: unknown[]): Response =>
  new Response(JSON.stringify({ results }), {
    status: 200, headers: { "content-type": "text/javascript" },
  });

describe("itunes artwork", () => {
  // Apple throttles with a 403 (sometimes 429/503) and publishes no limit. A throttled search
  // used to count as a lookup error; waiting and asking again is what MusicBrainz already gets.
  it("waits and asks again when Apple throttles, then uses the answer", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => (++calls < 3 ? new Response("", { status: 403 }) : body([result()]))) as unknown as typeof fetch;
    const p = createITunesProvider({ minIntervalMs: 0, retryDelaysMs: [0, 0, 0], fetchImpl });
    expect(await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 })).toHaveLength(1);
    expect(calls).toBe(3);
  });

  it("gives up after its retries and says why", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 429 })) as unknown as typeof fetch;
    const p = createITunesProvider({ minIntervalMs: 0, retryDelaysMs: [0, 0], fetchImpl });
    await expect(p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 })).rejects.toThrow(/HTTP 429/);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("asks the CDN for a usable size rather than the 100px thumbnail", () => {
    expect(upscaleUrl("https://is1-ss10.mzstatic.com/image/thumb/abc/100x100bb.jpg"))
      .toBe("https://is1-ss10.mzstatic.com/image/thumb/abc/1200x1200bb.jpg");
  });

  it("finds an exact match and points at the large artwork", async () => {
    const { p } = provider(() => body([result()]));
    const [best] = await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 });
    expect(best!.score).toBe(1);
    expect(best!.id).toContain("1200x1200bb.jpg");
  });

  // Same bar as the MusicBrainz provider: a second source is another chance at a right
  // answer, not a lower bar for a wrong one.
  it("drops a different artist however well it ranked", async () => {
    const { p } = provider(() => body([result({ artistName: "Radiohead Tribute" })]));
    expect(await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 }))
      .toEqual([]);
  });

  it("drops a different title", async () => {
    const { p } = provider(() => body([result({ collectionName: "In Rainbows (Live)" })]));
    expect(await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 }))
      .toEqual([]);
  });

  it("scores a big track-count difference below confidence", async () => {
    const { p } = provider(() => body([result({ trackCount: 2 })]));
    const [best] = await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 });
    expect(best!.score).toBeLessThan(0.9);
  });

  it("ignores case and punctuation", async () => {
    const { p } = provider(() => body([result({ collectionName: "in rainbows!", artistName: "RADIOHEAD" })]));
    const [best] = await p.findCandidates({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 });
    expect(best!.score).toBe(1);
  });

  it("refuses artwork from a host outside the allowlist", async () => {
    const { p } = provider(() => body([]));
    await expect(p.fetchArt("https://elsewhere.example.com/x.jpg"))
      .rejects.toThrow(/outside the allowlist/);
  });

  it("refuses a response that is not an image", async () => {
    const { p } = provider(() => new Response("<html/>", {
      status: 200, headers: { "content-type": "text/html" },
    }));
    await expect(p.fetchArt("https://is1-ss10.mzstatic.com/image/thumb/abc/1200x1200bb.jpg"))
      .rejects.toThrow(/content type|text\/html/);
  });
});
