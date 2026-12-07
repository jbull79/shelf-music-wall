import { describe, expect, it } from "vitest";
import { albumVariants, artistVariants, autoLookup, sameAlbum, sameArtist, stripPackaging } from "./naming.js";

describe("artist name forms", () => {
  // How a tagger files classical music. No catalogue lists it this way, so an exact match
  // could never succeed however many sources we asked.
  it("treats surname-first as the same person", () => {
    expect(sameArtist("Barber, Samuel", "Samuel Barber")).toBe(true);
    expect(artistVariants("Barber, Samuel")).toContain("Samuel Barber");
  });

  it("drops the dates a tagger appends", () => {
    expect(sameArtist("Bach, Johann Sebastian (1685-1750)", "Johann Sebastian Bach")).toBe(true);
  });

  // The dangerous case: a band whose name simply contains a comma must not be reordered.
  it("leaves a band name with a comma alone", () => {
    expect(artistVariants("Earth, Wind & Fire")).toEqual(["Earth, Wind & Fire"]);
    expect(sameArtist("Earth, Wind & Fire", "Fire Earth, Wind")).toBe(false);
  });

  it("does not reorder a long tail that is clearly not a forename", () => {
    expect(artistVariants("Crosby, Stills, Nash & Young"))
      .toEqual(["Crosby, Stills, Nash & Young"]);
  });

  // The rule it must not break: different people stay different.
  it("still refuses two genuinely different artists", () => {
    expect(sameArtist("Radiohead", "Radiohead Tribute Band")).toBe(false);
    expect(sameArtist("Bach, Johann Sebastian", "Bach, Carl Philipp Emanuel")).toBe(false);
  });

  it("ignores case and punctuation, as before", () => {
    expect(sameArtist("RADIOHEAD", "Radiohead")).toBe(true);
  });
});

describe("album title forms", () => {
  it("accepts a catalogue's plain title for our bracketed one", () => {
    expect(sameAlbum("In Rainbows (Deluxe Edition)", "In Rainbows")).toBe(true);
    expect(albumVariants("In Rainbows [Remastered]")).toContain("In Rainbows");
  });

  // The asymmetry, and why it exists: a live album is a different record with different art.
  it("refuses a catalogue's live album for our plain title", () => {
    expect(sameAlbum("In Rainbows", "In Rainbows (Live)")).toBe(false);
  });

  it("is asymmetric for artists too", () => {
    expect(sameArtist("Barber, Samuel", "Samuel Barber")).toBe(true);
    expect(sameArtist("Samuel Barber", "Barber, Samuel")).toBe(false);
  });

  it("still refuses genuinely different records", () => {
    expect(sameAlbum("In Rainbows", "In Rainbows Live")).toBe(false);
    expect(sameAlbum("Now 64 - CD 1", "Now 64 - CD 2")).toBe(false);
  });
});

describe("the automatic lookup name (golden, from real titles on the Pi)", () => {
  const cases: [string, string, { artist: string; title: string; disc: number | null }][] = [
    ["Various Artists", "Now That's What I Call Music 55 - CD 2",
      { artist: "Various Artists", title: "Now That's What I Call Music 55", disc: 2 }],
    ["Various", "Now That's What I Call Music 19 - CD 2",
      { artist: "Various Artists", title: "Now That's What I Call Music 19", disc: 2 }],
    ["Elvis Presley", "Early Elvis (Disc 1)", { artist: "Elvis Presley", title: "Early Elvis", disc: 1 }],
    ["Various Artists", "A Night At The Opera (Disc 2)",
      { artist: "Various Artists", title: "A Night At The Opera", disc: 2 }],
    ["Clutch", "A Shogun Named Marcus (EP) [EastWest Rec., PRCD 5714]",
      { artist: "Clutch", title: "A Shogun Named Marcus", disc: null }],
    ["Clutch", "Live In Flint, Michigan [River Road Rec., RR006]",
      { artist: "Clutch", title: "Live In Flint, Michigan", disc: null }],
    ["Avicii", "Malo (VG12149)", { artist: "Avicii", title: "Malo", disc: null }],
    ["Avicii", "Silhouettes (Single)", { artist: "Avicii", title: "Silhouettes", disc: null }],
    ["Adele", "21", { artist: "Adele", title: "21", disc: null }],
    ["Foo", "Greatest Hits CD2", { artist: "Foo", title: "Greatest Hits", disc: 2 }],
    ["Foo", "Greatest Hits [Disc 3]", { artist: "Foo", title: "Greatest Hits", disc: 3 }],
  ];
  it.each(cases)("%s — %s", (albumArtist, title, want) => {
    expect(autoLookup({ albumArtist, title })).toEqual(want);
  });

  it("falls back to the raw title rather than searching for nothing", () => {
    expect(autoLookup({ albumArtist: "X", title: "(Disc 1)" })).toEqual({ artist: "X", title: "(Disc 1)", disc: 1 });
    expect(autoLookup({ albumArtist: "X", title: "[Live]" })).toEqual({ artist: "X", title: "[Live]", disc: null });
  });
});

describe("catalogue packaging notes", () => {
  it("strips remaster and edition notes", () => {
    expect(stripPackaging("Desperado (2013 Remaster)")).toBe("Desperado");
    expect(stripPackaging("Back To Black (Deluxe Edition)")).toBe("Back To Black");
    expect(stripPackaging("Rumours [Expanded]")).toBe("Rumours");
    expect(stripPackaging("Tapestry - Remastered 1999")).toBe("Tapestry");
    expect(stripPackaging("Born on a Pirate Ship (Bonus Tracks)")).toBe("Born on a Pirate Ship");
  });

  it("keeps notes that make a different record", () => {
    expect(stripPackaging("In Rainbows (Live)")).toBe("In Rainbows (Live)");
    expect(stripPackaging("Unplugged (Acoustic)")).toBe("Unplugged (Acoustic)");
  });

  it("lets a remastered catalogue title match our plain one", () => {
    expect(sameAlbum("Desperado", "Desperado (2013 Remaster)")).toBe(true);
  });

  it("matches our disc title to the whole release", () => {
    expect(sameAlbum("Now That's What I Call Music 55 - CD 2", "Now That's What I Call Music! 55")).toBe(true);
  });

  it("still refuses a live album for our plain title", () => {
    expect(sameAlbum("In Rainbows", "In Rainbows (Live)")).toBe(false);
  });
});
