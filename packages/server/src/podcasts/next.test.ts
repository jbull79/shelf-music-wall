import { describe, expect, it } from "vitest";
import { episodeToPlay } from "./next.js";
import type { PodcastEpisode } from "./store.js";

// Episodes as the store lists them: newest first, undated last.
const ep = (id: number, publishedAt: string | null, o: Partial<PodcastEpisode> = {}): PodcastEpisode => ({
  id, showId: 1, guid: String(id), title: `Ep ${id}`, publishedAt, durationS: 1800, audioUrl: "", description: null,
  positionS: 0, playedAt: null, lastPlayedAt: null, ...o,
} as PodcastEpisode);
const day = (d: number) => `2026-09-${String(d).padStart(2, "0")}T00:00:00.000Z`;

describe("episodeToPlay (the owner 2026-10-27)", () => {
  it("resumes an episode part-played, the one listened to last", () => {
    const eps = [ep(3, day(3)), ep(2, day(2), { positionS: 600, lastPlayedAt: day(20) }), ep(1, day(1), { positionS: 60, lastPlayedAt: day(10) })];
    expect(episodeToPlay(eps)?.id).toBe(2);
  });

  it("else plays the episode after the newest one finished", () => {
    const eps = [ep(4, day(4)), ep(3, day(3)), ep(2, day(2), { playedAt: day(12) }), ep(1, day(1), { playedAt: day(11) })];
    expect(episodeToPlay(eps)?.id).toBe(3);
  });

  it("with none finished, plays the most recent", () => {
    expect(episodeToPlay([ep(3, day(3)), ep(2, day(2)), ep(1, day(1))])?.id).toBe(3);
  });

  it("caught up, plays the most recent again", () => {
    expect(episodeToPlay([ep(2, day(2), { playedAt: day(12) }), ep(1, day(1), { playedAt: day(11) })])?.id).toBe(2);
  });

  it("an undated episode is never the most recent over a dated one", () => {
    expect(episodeToPlay([ep(2, day(2)), ep(9, null)])?.id).toBe(2);
  });

  it("no episodes: nothing", () => {
    expect(episodeToPlay([])).toBeNull();
  });
});
