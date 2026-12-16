import { describe, expect, it } from "vitest";
import { discsFromFiles, discsNotNumbered, extraCopies, impossibleNumbers, numbersFromFiles, oneSinger, songsNotNumbered, wrongArtists, type ExtraTrack, type KindTrack } from "./libraryKinds.js";

let n = 0;
const t = (artist: string, track = 1, o: Partial<KindTrack> = {}): KindTrack =>
  ({ upstreamId: `u${++n}`, title: `Song ${n}`, artist, disc: 1, track, path: null, ...o });
const flagged = (albumArtist: string, artist: string): boolean => wrongArtists(albumArtist, [t(artist)]).length === 1;

describe("wrong song artist", () => {
  it("[Unknown Artist] on Chris Rea", () => expect(flagged("Chris Rea", "[Unknown Artist]")).toBe(true));
  it("04 on Coldplay", () => expect(flagged("Coldplay", "04")).toBe(true));
  it("an empty artist", () => expect(flagged("Coldplay", "")).toBe(true));
  it("EWF on Earth, Wind & Fire", () => expect(flagged("Earth, Wind & Fire", "EWF")).toBe(true));
  it("Led Zep on Led Zeppelin", () => expect(flagged("Led Zeppelin", "Led Zep")).toBe(true));
  it("Motorhead on Motörhead", () => expect(flagged("Motörhead", "Motorhead")).toBe(true));
  it("a cut-off name on Hans Zimmer & James Newton Howard", () =>
    expect(flagged("Hans Zimmer & James Newton Howard", "Hans Zimmer & James Newton...")).toBe(true));
  it("Edgar W. Froese on Edgar Froese", () => expect(flagged("Edgar Froese", "Edgar W. Froese")).toBe(true));

  it("not a performer on a composer's album (Albinoni, Tomaso)", () => expect(flagged("Albinoni, Tomaso", "Heinz Holliger")).toBe(false));
  it("not a composer pair (Elgar/Delius)", () => expect(flagged("Elgar/Delius", "Delius")).toBe(false));
  it("not the leader of the band (Stevie Ray Vaughan & Double Trouble)", () =>
    expect(flagged("Stevie Ray Vaughan & Double Trouble", "Stevie Ray Vaughan")).toBe(false));
  it("not another act on a remix album", () => expect(flagged("Ratatat", "Notorious B.I.G.")).toBe(false));
  it("not the band without its The", () => expect(flagged("The Eagles", "Eagles")).toBe(false));
  it("not the album's own artist", () => expect(flagged("Coldplay", "Coldplay")).toBe(false));
  it("never on Various Artists", () => expect(flagged("Various Artists", "[Unknown Artist]")).toBe(false));
  it("not a name in another script (final review M1)", () => {
    expect(flagged("Ryuichi Sakamoto", "坂本龍一")).toBe(false);
    expect(flagged("Би-2", "Би-2")).toBe(false);
    expect(wrongArtists("Би-2", [t("Unknown")]).length).toBe(1);
  });
});

describe("discs not numbered", () => {
  const gh = () => [1, 1, 1, 2, 2, 2].map((k, i) => t("Elton John", k, { title: ["Levon", "Your Song", "Blue Eyes", "Tiny Dancer", "Border Song", "I'm Still Standing"][i]! }));
  it("Elton John's Greatest Hits, three discs all tagged disc 1", () => expect(discsNotNumbered("Greatest Hits", gh(), false)).toBe(true));
  it("not an album a merge rule built from several", () => expect(discsNotNumbered("Greatest Hits", gh(), true)).toBe(false));
  it("not one clash, which may be a typo", () =>
    expect(discsNotNumbered("X", [t("A", 1, { title: "a" }), t("A", 1, { title: "b" }), t("A", 2, { title: "c" })], false)).toBe(false));
  it("not a song held twice (that is a copy)", () =>
    expect(discsNotNumbered("X", [1, 1, 2, 2].map((k) => t("A", k, { title: `same ${k}` })), false)).toBe(false));
});

describe("songs not numbered", () => {
  it("the songs with no number", () => {
    const songs = [t("Avicii", 0), t("Avicii", 0), t("Avicii", 3)];
    expect(songsNotNumbered(songs)).toEqual(songs.slice(0, 2));
  });
  it("not a lone song", () => expect(songsNotNumbered([t("Avicii", 0)])).toEqual([]));
});

describe("one singer, filed as Various Artists", () => {
  it("four songs all by Andrea Bocelli", () => expect(oneSinger("Various Artists", [1, 2, 3, 4].map((k) => t("Andrea Bocelli", k)))).toBe("Andrea Bocelli"));
  it("not three", () => expect(oneSinger("Various Artists", [1, 2, 3].map((k) => t("Andrea Bocelli", k)))).toBeNull());
  it("not a placeholder", () => expect(oneSinger("Various Artists", [1, 2, 3, 4].map((k) => t("[Unknown Artist]", k)))).toBeNull());
  it("not Various Artists itself", () => expect(oneSinger("Various Artists", [1, 2, 3, 4].map((k) => t("Various Artists", k)))).toBeNull());
  it("not an album with an artist", () => expect(oneSinger("Andrea Bocelli", [1, 2, 3, 4].map((k) => t("Andrea Bocelli", k)))).toBeNull());
});

describe("numbers that cannot be right", () => {
  it("nine songs numbered up to 203", () =>
    expect(impossibleNumbers([1, 2, 3, 4, 5, 6, 7, 8, 203].map((k) => t("Sinéad O'Connor", k)))).toBe(true));
  it("not songs 1 to 9 of 12", () => expect(impossibleNumbers([1, 2, 3, 4, 5, 6, 7, 8, 9].map((k) => t("X", k)))).toBe(false));
  it("not a lone song from a compilation (track 12)", () => expect(impossibleNumbers([t("Tom Petty", 12)])).toBe(false));
  it("not three songs, too few to call an album", () => expect(impossibleNumbers([1, 2, 40].map((k) => t("X", k)))).toBe(false));
  it("not part of an album kept (One Night Only: 6 songs numbered up to 17)", () =>
    expect(impossibleNumbers([1, 4, 8, 11, 15, 17].map((k) => t("Elton John", k)))).toBe(false));
  it("not a long album whole (120 songs, 1 to 120)", () =>
    expect(impossibleNumbers(Array.from({ length: 120 }, (_, i) => t("X", i + 1)))).toBe(false));
});

const at = (path: string, track: number, title = path): KindTrack => t("X", track, { path: `/music/nas/2/X/Album/${path}`, title });
const placed = (m: Map<string, number> | null, songs: KindTrack[]) => m && songs.map((s) => m.get(s.upstreamId));

describe("discs from the files", () => {
  it("from Disc1/ and Disc2/ folders", () => {
    const songs = [at("Disc1/01 a.mp3", 1), at("Disc1/02 b.mp3", 2), at("CD 2/01 c.mp3", 1), at("CD 2/02 d.mp3", 2)];
    expect(placed(discsFromFiles(songs), songs)).toEqual([1, 1, 2, 2]);
  });
  it("from 1-01 and 2-01 file names", () => {
    const songs = [at("1-01 a.mp3", 1), at("1-02 b.mp3", 2), at("2-01 c.mp3", 1)];
    expect(placed(discsFromFiles(songs), songs)).toEqual([1, 1, 2]);
  });
  it("from 101 and 201 file names", () => {
    const songs = [at("101 a.mp3", 1), at("201 c.mp3", 1)];
    expect(placed(discsFromFiles(songs), songs)).toEqual([1, 2]);
  });
  it("no answer when one song has neither", () => {
    expect(discsFromFiles([at("1-01 a.mp3", 1), at("2-01 c.mp3", 1), at("Levon.mp3", 1)])).toBeNull();
  });
  it("no answer when two songs would still share a place", () => {
    expect(discsFromFiles([at("1-01 a.mp3", 1), at("1-01 b.mp3", 1)])).toBeNull();
  });
  it("no answer without a path", () => expect(discsFromFiles([t("X", 1), t("X", 1)])).toBeNull());
});

describe("numbers from the files", () => {
  it("from 07 Title and 07 - Title", () => {
    const songs = [at("07 Seven.mp3", 0), at("08 - Eight.mp3", 0), at("03 Three.mp3", 3)];
    expect(placed(numbersFromFiles(songs), songs)).toEqual([7, 8, undefined]);
  });
  it("from 1-07: the number after the disc", () => {
    const songs = [at("1-07 a.mp3", 0), at("1-08 b.mp3", 0)];
    expect(placed(numbersFromFiles(songs), songs)).toEqual([7, 8]);
  });
  it("no answer when a song has no number in its name", () => {
    expect(numbersFromFiles([at("07 Seven.mp3", 0), at("Crocodile Rock.mp3", 0)])).toBeNull();
  });
  it("no answer when two songs would get the same number", () => {
    expect(numbersFromFiles([at("07 Seven.mp3", 0), at("07 Other.mp3", 0)])).toBeNull();
    expect(numbersFromFiles([at("03 Three.mp3", 0), at("x.mp3", 3, "already three")])).toBeNull();
  });
});

describe("extra copies of songs (Chinese Democracy, 2026-12-09)", () => {
  // an iPod's copy: no title tag, so the title is its file name, and a lower bitrate
  const named = (title: string, durationS: number, bitRate: number | null = 320): ExtraTrack =>
    ({ ...t("Guns N' Roses"), title, path: `/music/GNR/CD/01 ${title}.mp3`, durationS, bitRate });
  const unnamed = (name: string, durationS: number, bitRate: number | null = 250): ExtraTrack =>
    ({ ...t("Guns N' Roses", 0), title: name, path: `/music/GNR/CD/${name}.mp3`, durationS, bitRate });

  it("pairs each unnamed file with the named song of its length, and hides the unnamed one", () => {
    const real = [named("Chinese Democracy", 282), named("Shackler's Revenge", 216)];
    const ipod = [unnamed("DKOJ", 283), unnamed("FOMO", 217)];
    const r = extraCopies([...real, ...ipod]);
    expect(r.map((p) => [p.copy.title, p.keep.title])).toEqual([["DKOJ", "Chinese Democracy"], ["FOMO", "Shackler's Revenge"]]);
  });

  it("takes the closest length when two songs are near (ITAO is Prostitute, not Sorry)", () => {
    const r = extraCopies([named("Sorry", 374), named("Prostitute", 375), unnamed("ITAO", 375), unnamed("VDPA", 374)]);
    expect(Object.fromEntries(r.map((p) => [p.copy.title, p.keep.title]))).toEqual({ ITAO: "Prostitute", VDPA: "Sorry" });
  });

  it("finds exact copies (Herzeleid)", () =>
    expect(extraCopies([named("Wollt ihr das Bett in Flammen sehen", 317, 192), unnamed("OBSX", 317, 192)])).toHaveLength(1));

  it("guesses at nothing when any unnamed file has no partner (a mix of 227 songs)", () =>
    expect(extraCopies([named("Hustle", 247), named("Ghetto Superstar", 267), unnamed("ZWTI", 248), unnamed("RRGS", 171)])).toEqual([]));

  it("never hides the better copy", () =>
    expect(extraCopies([named("Better", 298, 128), unnamed("SSVD", 298, 320)])).toEqual([]));

  it("a bitrate not known on either side does not stop it", () =>
    expect(extraCopies([named("Better", 298, null), unnamed("SSVD", 298, 250)])).toHaveLength(1));

  it("more than a second apart is a different song", () =>
    expect(extraCopies([named("Scraped", 210), unnamed("MOOC", 212)])).toEqual([]));

  it("an album of only unnamed files has nothing to keep (Monty Python Sings)", () =>
    expect(extraCopies([unnamed("ABCD", 120), unnamed("EFGH", 121)])).toEqual([]));

  it("a song really called its file name is named, not an extra (\"Sorry.mp3\" titled Sorry, twice)", () => {
    const a = { ...named("Sorry", 374), path: "/music/a/Sorry.mp3" };
    const b = { ...named("Sorry", 374), path: "/music/b/Sorry.flac" };
    // both titled by their file names: neither is a better-named song to keep
    expect(extraCopies([a, b])).toEqual([]);
  });

  it("a file named after its own song is named: Back In The USSR.mp3 is not a copy of Because (Abbey Road, 2026-12-09)", () => {
    const ussr = { ...named("Back In The USSR", 165), path: "/music/Beatles/Abbey Road/Back In The USSR.mp3" };
    expect(extraCopies([named("Because", 165), ussr])).toEqual([]);
  });

  it("an iPod name inside a longer file name is not an iPod file (\"04-15 DJ Ranking - REZF\")", () => {
    const odd = { ...unnamed("04-15 DJ Ranking - REZF", 196), path: "/music/Adeva/04-15 DJ Ranking - REZF.mp3" };
    expect(extraCopies([named("Let's Get Ready To Rumble", 196), odd])).toEqual([]);
  });

  it("nothing unnamed, nothing found", () => expect(extraCopies([named("Madagascar", 337), named("This I Love", 334)])).toEqual([]));
});
