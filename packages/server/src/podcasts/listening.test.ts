import { describe, expect, it } from "vitest";
import { episodeIdOf, episodeWorkId, podcastArtId, podcastShelfId } from "./ids.js";
import { playedThreshold, reachedPlayed, resumeFrom, shouldSave } from "./listening.js";

describe("podcast ids", () => {
  it("round-trips an episode work id and refuses anything else", () => {
    expect(episodeWorkId(7)).toBe("episode:7");
    expect(episodeIdOf("episode:7")).toBe(7);
    expect(episodeIdOf("station:7")).toBeNull();
    expect(episodeIdOf("episode:0")).toBeNull();
    expect(episodeIdOf("episode:x")).toBeNull();
  });
  it("names a show on the shelf and in the art cache", () => {
    expect(podcastShelfId(3)).toBe("podcast:3");
    expect(podcastArtId(3)).toBe("pc:3");
  });
});

describe("listening rules", () => {
  it("takes the earlier of last-30s and 95%", () => {
    expect(playedThreshold(3600)).toBe(3420);   // 95% (3420) is before 3570
    expect(playedThreshold(300)).toBe(270);     // 270 is before 95% (285)
    expect(playedThreshold(10)).toBe(0);
  });
  it("never marks an episode of unknown length played by position", () => {
    expect(reachedPlayed(99999, null)).toBe(false);
    expect(reachedPlayed(3419, 3600)).toBe(false);
    expect(reachedPlayed(3420, 3600)).toBe(true);
  });
  it("saves the first report, then every 5 seconds of movement either way", () => {
    expect(shouldSave(0, null)).toBe(true);
    expect(shouldSave(104, 100)).toBe(false);
    expect(shouldSave(105, 100)).toBe(true);
    expect(shouldSave(40, 100)).toBe(true);
  });
  it("resumes from the saved position unless played", () => {
    expect(resumeFrom({ positionS: 120, playedAt: null })).toBe(120);
    expect(resumeFrom({ positionS: 120, playedAt: "2026-09-26T10:00:00.000Z" })).toBe(0);
  });
});
