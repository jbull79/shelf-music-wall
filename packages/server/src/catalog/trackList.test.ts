import { describe, expect, it, vi } from "vitest";
import type { KindTrack } from "./libraryKinds.js";
import { findPlacement, placeByTrackList, type ListEntry } from "./trackList.js";

let n = 0;
const s = (title: string, track = 1): KindTrack => ({ upstreamId: `u${++n}`, title, artist: "Elton John", disc: 1, track, path: null });
const gh: ListEntry[] = [
  { disc: 1, position: 1, title: "Levon" }, { disc: 2, position: 1, title: "Your Song" }, { disc: 3, position: 1, title: "Blue Eyes" },
  { disc: 1, position: 2, title: "Tiny Dancer" },
];

describe("placing songs by a track list", () => {
  it("places three discs of Greatest Hits", () => {
    const songs = [s("Levon"), s("Your Song"), s("Blue Eyes"), s("Tiny Dancer", 2)];
    const out = placeByTrackList(songs, gh)!;
    expect(songs.map((x) => out.get(x.upstreamId))).toEqual([
      { disc: 1, track: 1 }, { disc: 2, track: 1 }, { disc: 3, track: 1 }, { disc: 1, track: 2 },
    ]);
  });
  it("matches titles as the catalogue does (case, punctuation)", () => {
    expect(placeByTrackList([s("levon!")], gh)?.get(`u${n}`)).toEqual({ disc: 1, track: 1 });
  });
  it("a song missing from the list means no placement", () => {
    expect(placeByTrackList([s("Levon"), s("Crocodile Rock")], gh)).toBeNull();
  });
  it("two songs on one entry means no placement", () => {
    expect(placeByTrackList([s("Levon"), s("Levon")], gh)).toBeNull();
  });
  it("a title the list holds twice means no placement", () => {
    expect(placeByTrackList([s("Levon")], [...gh, { disc: 4, position: 9, title: "Levon" }])).toBeNull();
  });
});

describe("finding a placement", () => {
  const album = { albumArtist: "Elton John", title: "Greatest Hits", trackCount: 4 };
  const songs = () => [s("Levon"), s("Your Song"), s("Blue Eyes"), s("Tiny Dancer", 2)];

  it("places by the sure release's list", async () => {
    const mb = { findCandidates: vi.fn(async () => [{ id: "r1", title: "Greatest Hits", artist: "Elton John", trackCount: 4, score: 0.95 }]), trackList: vi.fn(async () => gh) };
    const r = await findPlacement(mb, album, songs());
    expect("placed" in r && r.placed.size).toBe(4);
    expect(mb.trackList).toHaveBeenCalledWith("r1");
  });
  it("says why when no candidate is sure", async () => {
    const mb = { findCandidates: vi.fn(async () => [{ id: "r1", title: "x", artist: "y", trackCount: 4, score: 0.5 }]), trackList: vi.fn(async () => gh) };
    expect(await findPlacement(mb, album, songs())).toEqual({ unsure: "no release it was sure of" });
    expect(mb.trackList).not.toHaveBeenCalled();
  });
  it("says why when the release's songs don't match ours", async () => {
    const mb = { findCandidates: vi.fn(async () => [{ id: "r1", title: "Greatest Hits", artist: "Elton John", trackCount: 4, score: 0.95 }]), trackList: vi.fn(async () => gh.slice(0, 2)) };
    expect(await findPlacement(mb, album, songs())).toEqual({ unsure: "the release's songs don't match ours" });
  });
  it("tries each sure release in turn: another edition may match where the first does not (Autobahn, 2026-12-09)", async () => {
    const cand = (id: string) => ({ id, title: "Greatest Hits", artist: "Elton John", trackCount: 4, score: 0.9 });
    const mb = { findCandidates: vi.fn(async () => [cand("r1"), cand("r2"), { ...cand("r3"), score: 0.4 }]),
      trackList: vi.fn(async (id: string) => (id === "r1" ? gh.slice(0, 2) : gh)) };
    const r = await findPlacement(mb, album, songs());
    expect("placed" in r && r.placed.size).toBe(4);
    expect(mb.trackList.mock.calls.map((c) => c[0])).toEqual(["r1", "r2"]);
  });
  it("says the network error", async () => {
    const mb = { findCandidates: vi.fn(async () => { throw new Error("musicbrainz search returned HTTP 503"); }), trackList: vi.fn() };
    expect(await findPlacement(mb, album, songs())).toEqual({ unsure: "couldn't reach MusicBrainz (musicbrainz search returned HTTP 503)" });
  });
});

// An iPod's untitled copies (2026-12-09): DBUJ.mp3 titled "DBUJ", no number, only a length to go by.
describe("naming an iPod's untitled songs by length", () => {
  const ipod = (name: string, durationS: number): KindTrack =>
    ({ upstreamId: `u${++n}`, title: name, artist: "Jethro Tull", disc: 1, track: 0, path: `/m/Jethro Tull/Aqualung/${name}.mp3`, durationS });
  const aqualung: ListEntry[] = [
    { disc: 1, position: 1, title: "Aqualung", lengthS: 394 }, { disc: 1, position: 2, title: "Cross-Eyed Mary", lengthS: 246 },
    { disc: 1, position: 3, title: "Cheap Day Return", lengthS: 81 }, { disc: 1, position: 4, title: "Mother Goose", lengthS: 231 },
  ];

  it("names and places each by the release song of its length", () => {
    const a = ipod("GZQZ", 395), b = ipod("ABCD", 245), c = ipod("EFGH", 82), d = ipod("IJKL", 231);
    const out = placeByTrackList([a, b, c, d], aqualung)!;
    expect([a, b, c, d].map((x) => out.get(x.upstreamId))).toEqual([
      { disc: 1, track: 1, title: "Aqualung" }, { disc: 1, track: 2, title: "Cross-Eyed Mary" },
      { disc: 1, track: 3, title: "Cheap Day Return" }, { disc: 1, track: 4, title: "Mother Goose" },
    ]);
  });

  it("a named song takes its own entry by title; the iPod's song takes another by length", () => {
    const named = { ...s("Aqualung", 1), durationS: 394 };
    const out = placeByTrackList([named, ipod("ABCD", 246)], aqualung)!;
    expect(out.get(named.upstreamId)).toEqual({ disc: 1, track: 1 });
    expect([...out.values()][1]).toEqual({ disc: 1, track: 2, title: "Cross-Eyed Mary" });
  });

  it("more than 3 s from every song: nothing", () =>
    expect(placeByTrackList([ipod("ABCD", 300)], aqualung)).toBeNull());

  it("two release songs about as close: nothing (a guess could swap them)", () => {
    const close: ListEntry[] = [{ disc: 1, position: 1, title: "One", lengthS: 200 }, { disc: 1, position: 2, title: "Two", lengthS: 201 }];
    expect(placeByTrackList([ipod("ABCD", 200)], close)).toBeNull();
  });

  it("songs a second apart are told apart when the release keeps them apart (Heavy Horses: 205 and 206 to 205 and 207)", () => {
    const hh: ListEntry[] = [{ disc: 1, position: 1, title: "A", lengthS: 203 }, { disc: 1, position: 2, title: "B", lengthS: 205 },
      { disc: 1, position: 3, title: "C", lengthS: 207 }];
    const x = ipod("AAAA", 203), y = ipod("BBBB", 205), z = ipod("CCCC", 206);
    const out = placeByTrackList([z, x, y], hh)!;
    expect([x, y, z].map((t) => out.get(t.upstreamId)?.title)).toEqual(["A", "B", "C"]);
  });

  it("two songs of one length that could swap: nothing (Have A Nice Day: 228 and 228 to 229 and 229)", () => {
    const twin: ListEntry[] = [{ disc: 1, position: 1, title: "A", lengthS: 229 }, { disc: 1, position: 2, title: "B", lengthS: 229 }];
    expect(placeByTrackList([ipod("AAAA", 228), ipod("BBBB", 228)], twin)).toBeNull();
  });

  it("a release that gives no lengths names nothing", () =>
    expect(placeByTrackList([ipod("ABCD", 394)], aqualung.map(({ lengthS: _l, ...e }) => e))).toBeNull());
});
