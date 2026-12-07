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
  it("says the network error", async () => {
    const mb = { findCandidates: vi.fn(async () => { throw new Error("musicbrainz search returned HTTP 503"); }), trackList: vi.fn() };
    expect(await findPlacement(mb, album, songs())).toEqual({ unsure: "couldn't reach MusicBrainz (musicbrainz search returned HTTP 503)" });
  });
});
