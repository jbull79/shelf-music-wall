import { describe, expect, it } from "vitest";
import { scoreMatch } from "./score.js";

const now55 = { artist: "Various Artists", title: "Now That's What I Call Music! 55", trackCount: 42 };

describe("scoreMatch", () => {
  it("is certain on exact artist, title and track count", () => {
    expect(scoreMatch({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 },
      { artist: "Radiohead", title: "In Rainbows", trackCount: 10 })).toBe(1);
  });

  it("zero on a different artist or title, whatever the count", () => {
    expect(scoreMatch({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 },
      { artist: "Coldplay", title: "In Rainbows", trackCount: 10 })).toBe(0);
    expect(scoreMatch({ artist: "Radiohead", album: "In Rainbows", trackCount: 10 },
      { artist: "Radiohead", title: "Kid A", trackCount: 10 })).toBe(0);
  });

  it("checks a disc against that disc's own count when the source gives per-disc counts", () => {
    const want = { artist: "Various Artists", album: "Now That's What I Call Music 55", trackCount: 21, disc: 2 };
    expect(scoreMatch(want, { ...now55, discTrackCounts: [21, 21] })).toBe(1);
    expect(scoreMatch(want, { ...now55, discTrackCounts: [21, 15] })).toBe(0.6);
  });

  it("checks a disc against the library total when the source has no per-disc counts", () => {
    const want = { artist: "Various Artists", album: "Now That's What I Call Music 55", trackCount: 21, disc: 2, releaseTrackCount: 42 };
    expect(scoreMatch(want, now55)).toBe(1);
  });

  it("falls back to the library total when the source has fewer discs than ours", () => {
    const want = { artist: "Various Artists", album: "Now That's What I Call Music 55", trackCount: 21, disc: 2, releaseTrackCount: 42 };
    expect(scoreMatch(want, { ...now55, discTrackCounts: [42] })).toBe(1);
  });

  it("stays unsure when nothing agrees", () => {
    const want = { artist: "Various Artists", album: "Now That's What I Call Music 55", trackCount: 1, disc: 1, releaseTrackCount: 22 };
    expect(scoreMatch(want, now55)).toBe(0.6);
  });

  it("keeps the old tolerance: one track either way is 0.9, unknown counts 0.9", () => {
    expect(scoreMatch({ artist: "A", album: "B", trackCount: 10 }, { artist: "A", title: "B", trackCount: 11 })).toBe(0.9);
    expect(scoreMatch({ artist: "A", album: "B" }, { artist: "A", title: "B", trackCount: 11 })).toBe(0.9);
  });
});
