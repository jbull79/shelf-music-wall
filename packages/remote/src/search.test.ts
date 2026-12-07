import { describe, expect, it } from "vitest";
import { albumsBy, latestOnly, matchStations } from "./search.js";

describe("search helpers", () => {
  it("only the latest query's answer is kept", () => {
    const l = latestOnly();
    const first = l.begin(); const second = l.begin();
    expect(l.isLatest(first)).toBe(false);
    expect(l.isLatest(second)).toBe(true);
  });

  it("matches saved stations by name, ignoring case and accents", () => {
    const s = [{ name: "BBC Radio 6 Music" }, { name: "Radio Nova" }, { name: "Café del Mar" }];
    expect(matchStations(s, "6 mus")).toEqual([s[0]]);
    expect(matchStations(s, "cafe")).toEqual([s[2]]);
    expect(matchStations(s, "r")).toEqual([]);
  });

  it("finds an artist's albums regardless of case", () => {
    const a = [{ albumArtist: "Radiohead" }, { albumArtist: "Portishead" }];
    expect(albumsBy(a, "radiohead")).toEqual([a[0]]);
  });
});
