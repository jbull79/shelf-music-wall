import { describe, expect, it } from "vitest";
import { coverUrl, nowPlayingArt } from "./art.js";

const t = { workId: "h1:tr0", title: "", artist: "", album: "", durationS: 1, streamPath: "" };

describe("remote artwork", () => {
  it("builds a cache-busted cover URL", () => {
    expect(coverUrl("h1:alb", "small", "abc")).toBe("/api/art/cover/h1%3Aalb/small.jpg?v=abc");
  });
  it("uses the album cover for a library track", () => {
    expect(nowPlayingArt({ current: { ...t, albumWorkId: "h1:alb" }, liveArt: null }))
      .toBe("/api/art/cover/h1%3Aalb/large.jpg?v=0");
  });
  it("prefers the station's per-song art, then its logo", () => {
    const st = { ...t, workId: "station:4" };
    expect(nowPlayingArt({ current: st, liveArt: "/api/radio/nowplaying-art/4?v=9" })).toBe("/api/radio/nowplaying-art/4?v=9");
    expect(nowPlayingArt({ current: st, liveArt: null })).toBe("/api/art/cover/st%3A4/large.jpg?v=0");
  });
  it("has nothing to show when nothing is loaded", () => {
    expect(nowPlayingArt({ current: null, liveArt: null })).toBeNull();
  });
});
