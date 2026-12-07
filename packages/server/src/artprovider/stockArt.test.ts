import { describe, expect, it } from "vitest";
import { hasRealArt, stockArtHashes } from "./stockArt.js";

const a = (albumArtist: string, artHash: string | null) => ({ albumArtist, artHash });

describe("stockArtHashes", () => {
  it("finds an image worn by albums of three or more different artists -- the index's stand-in", () => {
    const albums = [a("Jack Johnson", "nd"), a("Jamiroquai", "nd"), a("Lily Allen", "nd"), a("X", "real")];
    expect([...stockArtHashes(albums)]).toEqual(["nd"]);
  });

  it("leaves one artist's discs sharing their real sleeve alone, however many there are", () => {
    const albums = [a("Queen", "plat"), a("Queen", "plat"), a("queen", "plat"), a("Various Artists", "now")];
    expect(stockArtHashes(albums).size).toBe(0);
  });

  it("leaves an image shared by two artists alone (a split release, a duet album)", () => {
    expect(stockArtHashes([a("A", "h"), a("B", "h")]).size).toBe(0);
  });

  it("ignores albums with no art at all", () => {
    expect(stockArtHashes([a("A", null), a("B", null), a("C", null)]).size).toBe(0);
  });
});

describe("hasRealArt", () => {
  it("is false for no art and for the stand-in, true otherwise", () => {
    const stock = new Set(["nd"]);
    expect(hasRealArt({ artHash: null }, stock)).toBe(false);
    expect(hasRealArt({ artHash: "nd" }, stock)).toBe(false);
    expect(hasRealArt({ artHash: "real" }, stock)).toBe(true);
  });
});
