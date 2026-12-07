import { describe, expect, it } from "vitest";
import { sortAlbums, type AlbumGroup, type SortableAlbum } from "./albumSort.js";

const a = (workId: string, over: Partial<SortableAlbum> = {}): SortableAlbum => ({
  workId, albumArtist: "X", title: workId, year: null, genre: null, addedAt: null, ...over,
});
const isGroup = (x: SortableAlbum | AlbumGroup): x is AlbumGroup => "group" in x;
/** The shelf as a list of names: albums by id, groups as "[title]". */
const names = (list: (SortableAlbum | AlbumGroup)[]): string[] =>
  list.map((x) => (isGroup(x) ? `[${x.title}]` : x.workId));
const none = new Map<string, number>();

describe("sortAlbums", () => {
  it("artist: album artist, then year, then title, ignoring a leading The and case", () => {
    const list = [
      a("help", { albumArtist: "The Beatles", year: 1965 }),
      a("abbey", { albumArtist: "the beatles", year: 1969 }),
      a("blur", { albumArtist: "Blur", year: 1994 }),
      a("abba", { albumArtist: "ABBA", year: 1976 }),
    ];
    expect(names(sortAlbums(list, "artist", none))).toEqual(["abba", "help", "abbey", "blur"]);
  });

  it("title: album title, then artist; no bookends", () => {
    const list = [
      a("x", { title: "The Wall", albumArtist: "Pink Floyd" }),
      a("y", { title: "Abbey Road", albumArtist: "The Beatles" }),
      a("z", { title: "Abbey Road", albumArtist: "Anon" }),
    ];
    expect(names(sortAlbums(list, "title", none))).toEqual(["z", "y", "x"]);
  });

  it("year-new: decades newest first, a bookend before each, unknown year last", () => {
    const list = [
      a("a70", { year: 1975 }), a("b70", { year: 1979 }), a("c90", { year: 1991 }),
      a("dnone"), a("e20", { year: 2021 }),
    ];
    expect(names(sortAlbums(list, "year-new", none)))
      .toEqual(["[2020s]", "e20", "[1990s]", "c90", "[1970s]", "b70", "a70", "[Unknown year]", "dnone"]);
  });

  it("year-old: decades oldest first, unknown year still last", () => {
    const list = [a("c90", { year: 1991 }), a("dnone"), a("a70", { year: 1975 }), a("b70", { year: 1979 })];
    expect(names(sortAlbums(list, "year-old", none)))
      .toEqual(["[1970s]", "a70", "b70", "[1990s]", "c90", "[Unknown year]", "dnone"]);
  });

  it("added: newest first, unknown dates last in artist order", () => {
    const list = [
      a("old", { addedAt: "2020-01-01T00:00:00Z" }), a("new", { addedAt: "2026-09-30T00:00:00Z" }),
      a("z", { albumArtist: "Zed" }), a("m", { albumArtist: "Mid" }),
    ];
    expect(names(sortAlbums(list, "added", none))).toEqual(["new", "old", "m", "z"]);
  });

  it("played: most played first, the unplayed after in artist order", () => {
    const list = [
      a("once", { albumArtist: "A" }), a("never2", { albumArtist: "Z" }), a("never1", { albumArtist: "B" }),
      a("lots", { albumArtist: "C" }),
    ];
    const plays = new Map([["once", 1], ["lots", 9]]);
    expect(names(sortAlbums(list, "played", plays))).toEqual(["lots", "once", "never1", "never2"]);
  });

  describe("genre", () => {
    const g = (prefix: string, genre: string | null, n: number): SortableAlbum[] =>
      Array.from({ length: n }, (_, i) => a(`${prefix}${i}`, { genre, albumArtist: `${prefix}${i}` }));

    it("groups A-Z by genre with a named bookend before each, unknown genre last", () => {
      const list = [...g("s", "soul", 3), ...g("r", "rock", 3), ...g("u", null, 1)];
      expect(names(sortAlbums(list, "genre", none)))
        .toEqual(["[Rock]", "r0", "r1", "r2", "[Soul]", "s0", "s1", "s2", "[Unknown genre]", "u0"]);
    });

    it("folds a small genre into the broader one it ends with", () => {
      const list = [...g("r", "rock", 3), ...g("st", "stoner rock", 1), ...g("p", "progressive rock", 2)];
      const out = names(sortAlbums(list, "genre", none));
      expect(out[0]).toBe("[Rock]");
      expect(out.filter((x) => x.startsWith("["))).toEqual(["[Rock]"]);
      expect(out).toHaveLength(7);
    });

    it("prefers the longest broader genre that is big enough", () => {
      const list = [...g("r", "rock", 3), ...g("ar", "alternative rock", 3), ...g("x", "indie alternative rock", 1)];
      const out = sortAlbums(list, "genre", none);
      const groupOf = new Map<string, string>();
      let cur = "";
      for (const x of out) { if (isGroup(x)) cur = x.title; else groupOf.set(x.workId, cur); }
      expect(groupOf.get("x0")).toBe("Alternative Rock");
    });

    it("keeps a genre with three albums as its own group", () => {
      const list = [...g("r", "rock", 3), ...g("st", "stoner rock", 3)];
      expect(names(sortAlbums(list, "genre", none)).filter((x) => x.startsWith("[")))
        .toEqual(["[Rock]", "[Stoner Rock]"]);
    });

    it("sends what cannot fold to Other, just before Unknown genre", () => {
      const list = [...g("r", "rock", 3), ...g("p", "polka", 1), ...g("k", "k-pop", 2), ...g("u", null, 1)];
      expect(names(sortAlbums(list, "genre", none)).filter((x) => x.startsWith("[")))
        .toEqual(["[Rock]", "[Other]", "[Unknown genre]"]);
    });

    it("matches genres case-insensitively and gives each group a stable id", () => {
      const list = [a("1", { genre: "Soul" }), a("2", { genre: "soul" }), a("3", { genre: "SOUL" })];
      const out = sortAlbums(list, "genre", none);
      expect(out[0]).toEqual({ group: true, id: "genre:soul", title: "Soul" });
      expect(out.filter(isGroup)).toHaveLength(1);
    });
  });

  it("returns no groups for the ungrouped sorts", () => {
    const list = [a("1", { year: 1970, genre: "rock" }), a("2", { year: 1990, genre: "soul" })];
    for (const s of ["artist", "title", "added", "played"] as const) {
      expect(sortAlbums(list, s, none).some(isGroup)).toBe(false);
    }
  });
});
