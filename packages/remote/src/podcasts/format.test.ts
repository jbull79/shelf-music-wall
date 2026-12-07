import { describe, expect, it } from "vitest";
import { checkedLine, episodeDate, episodeNote, episodeState, lengthLabel, minutesLeft, playLabel, groupByGenre } from "./format.js";

const ep = (over: Partial<{ positionS: number; played: boolean; isNew: boolean; unavailable: boolean; durationS: number | null }> = {}) => ({
  positionS: 0, played: false, isNew: false, unavailable: false, durationS: 1800, ...over,
});
const now = new Date(2026, 8, 26, 12, 0);

describe("episode labels", () => {
  it("says how long an episode is", () => {
    expect(lengthLabel(null)).toBe("");
    expect(lengthLabel(20)).toBe("1 min");
    expect(lengthLabel(2710)).toBe("45 min");
    expect(lengthLabel(3600)).toBe("1 h");
    expect(lengthLabel(3723)).toBe("1 h 2 min");
  });

  it("says how much is left, rounding up", () => {
    expect(minutesLeft(1080, 1800)).toBe("12 min left");
    expect(minutesLeft(1790, 1800)).toBe("1 min left");
    expect(minutesLeft(100, null)).toBeNull();
  });

  it("picks one state, most important first", () => {
    expect(episodeState(ep({ unavailable: true, played: true }))).toBe("unavailable");
    expect(episodeState(ep({ played: true, isNew: true }))).toBe("played");
    expect(episodeState(ep({ positionS: 30, isNew: true }))).toBe("progress");
    expect(episodeState(ep({ isNew: true }))).toBe("new");
    expect(episodeState(ep())).toBe("plain");
  });

  it("notes each state in words", () => {
    expect(episodeNote(ep({ unavailable: true }))).toBe("Unavailable");
    expect(episodeNote(ep({ played: true }))).toBe("Played");
    expect(episodeNote(ep({ positionS: 1080 }))).toBe("12 min left");
    expect(episodeNote(ep({ positionS: 30, durationS: null }))).toBe("In progress");
    expect(episodeNote(ep({ isNew: true }))).toBe("New");
    expect(episodeNote(ep())).toBe("");
  });

  it("offers Resume only part way through", () => {
    expect(playLabel(ep({ positionS: 30 }))).toBe("Resume");
    expect(playLabel(ep())).toBe("Play");
    expect(playLabel(ep({ played: true, positionS: 0 }))).toBe("Play");
  });

  it("dates an episode, with the year only when it is not this year's", () => {
    expect(episodeDate(new Date(2026, 8, 22, 7).toISOString(), now)).toBe("22 Sep");
    expect(episodeDate(new Date(2024, 0, 3, 7).toISOString(), now)).toBe("3 Jan 2024");
    expect(episodeDate(null, now)).toBe("");
  });

  it("says when the feed was last checked, and whether it failed", () => {
    const at = new Date(2026, 8, 26, 9, 5).toISOString();
    expect(checkedLine({ lastRefreshedAt: at, lastError: null }, now)).toBe("Checked 26 Sep, 09:05");
    expect(checkedLine({ lastRefreshedAt: at, lastError: "HTTP 500" }, now)).toBe("Couldn't update · last checked 26 Sep, 09:05");
    expect(checkedLine({ lastRefreshedAt: null, lastError: null }, now)).toBe("");
  });
});

describe("groupByGenre", () => {
  it("files results under their group, groups in the order of their best result, unknown as Other", () => {
    const r = (title: string, genre: string | null) => ({ title, genre });
    const grouped = groupByGenre([r("A", "History"), r("B", "Comedy"), r("C", "History"), r("D", null)]);
    expect(grouped.map((g) => [g.name, g.items.map((i) => i.title)])).toEqual(
      [["History", ["A", "C"]], ["Comedy", ["B"]], ["Other", ["D"]]]);
  });
});
