import { describe, expect, it } from "vitest";
import { albumWorkId, normaliseTitle, trackWorkId } from "./workId.js";

describe("normaliseTitle", () => {
  it("lowercases, strips punctuation and collapses whitespace", () => {
    expect(normaliseTitle("  The  Queen Is Dead!! ")).toBe("queen is dead");
  });
  it("strips a leading article", () => {
    expect(normaliseTitle("The Beatles")).toBe("beatles");
    expect(normaliseTitle("A Love Supreme")).toBe("love supreme");
    expect(normaliseTitle("An Awesome Wave")).toBe("awesome wave");
  });
  it("does not strip an article that is the entire title", () => {
    expect(normaliseTitle("The The")).toBe("the");
  });
  it("folds accents so a re-tag does not change identity", () => {
    expect(normaliseTitle("Björk")).toBe("bjork");
  });
  it("never returns empty for non-empty input, including non-Latin and symbol-only titles", () => {
    const inputs = ["宇多田ヒカル", "初恋", "浜崎あゆみ", "☆☆☆", "!!!", "Björk", "Møller"];
    for (const input of inputs) {
      expect(normaliseTitle(input)).not.toBe("");
    }
  });
  it("does not collapse different symbol-only titles to the same value", () => {
    expect(normaliseTitle("!!!")).not.toBe(normaliseTitle("☆☆☆"));
  });
  it("folds non-decomposable Latin letters to an ASCII equivalent", () => {
    expect(normaliseTitle("Møller")).toBe(normaliseTitle("Moller"));
    expect(normaliseTitle("Sigurður")).toBe(normaliseTitle("Sigurdur"));
    expect(normaliseTitle("Þórunn")).toBe(normaliseTitle("Thorunn"));
    expect(normaliseTitle("Café Æther")).toBe(normaliseTitle("Cafe Aether"));
  });

  it("folds a precomposed letter whose NFD base is itself in the fold table", () => {
    // "Ǿ" (U+01FE) is O-with-stroke-and-acute; NFD decomposes it to "Ø" + a combining
    // acute, and "Ø" is itself a fold-table entry, not an accented form NFD alone
    // resolves. Folding before NFD misses this: the fold pass never sees "Ǿ" (it only
    // matches the bare "Ø"), so NFD-then-strip-marks leaves an unfolded "ø" behind.
    expect(normaliseTitle("Ǿ")).toBe("o");
    expect(normaliseTitle("Ǿstergård")).toBe(normaliseTitle("Ostergard"));
    expect(normaliseTitle("ǽ")).toBe("ae");
  });
});

  it("keeps vowel marks in abugida scripts, which carry vowels as marks not letters", () => {
    // Devanagari: the two differ only in a vowel sign. Dropping marks would collide them.
    const a = normaliseTitle("\u0915\u093F");  // ki
    const b = normaliseTitle("\u0915\u0941");  // ku
    expect(a).not.toBe(b);
    expect(a).not.toBe("");
    expect(b).not.toBe("");
    // Thai, same principle.
    expect(normaliseTitle("\u0E01\u0E34")).not.toBe(normaliseTitle("\u0E01\u0E38"));
  });

  it("never returns an empty string for a non-empty input, including whitespace only", () => {
    for (const input of ["   ", "\t", "!!!", "\u2606\u2606", "\u5B87\u591A\u7530"]) {
      expect(normaliseTitle(input)).not.toBe("");
    }
  });

describe("albumWorkId", () => {
  it("prefers a musicbrainz id when present", () => {
    const id = albumWorkId({ mbid: "abc-123", albumArtist: "X", album: "Y" });
    expect(id).toBe("mb:abc-123");
  });
  it("hashes artist and album when there is no mbid", () => {
    const id = albumWorkId({ albumArtist: "Radiohead", album: "Kid A" });
    expect(id).toMatch(/^h1:[0-9a-f]{16}$/);
  });
  it("is stable across punctuation, case and article differences", () => {
    const a = albumWorkId({ albumArtist: "The Smiths", album: "The Queen Is Dead" });
    const b = albumWorkId({ albumArtist: "smiths", album: "queen is dead!" });
    expect(a).toBe(b);
  });
  it("distinguishes different albums by the same artist", () => {
    const a = albumWorkId({ albumArtist: "Radiohead", album: "Kid A" });
    const b = albumWorkId({ albumArtist: "Radiohead", album: "Amnesiac" });
    expect(a).not.toBe(b);
  });
  it("distinguishes different Japanese artist/album pairs", () => {
    const a = albumWorkId({ albumArtist: "宇多田ヒカル", album: "初恋" });
    const b = albumWorkId({ albumArtist: "浜崎あゆみ", album: "☆☆☆" });
    expect(a).not.toBe(b);
  });
  it("falls back to the hash branch when the mbid contains a path separator", () => {
    const withSlash = albumWorkId({ mbid: "abc/123", albumArtist: "X", album: "Y" });
    expect(withSlash).not.toMatch(/[/\\]/);
    expect(withSlash).toMatch(/^h1:[0-9a-f]{16}$/);

    const withBackslash = albumWorkId({ mbid: "abc\\123", albumArtist: "X", album: "Y" });
    expect(withBackslash).not.toMatch(/[/\\]/);
    expect(withBackslash).toMatch(/^h1:[0-9a-f]{16}$/);
  });
  it("never contains a path on the mbid branch", () => {
    const id = albumWorkId({ mbid: "abc-123", albumArtist: "X", album: "Y" });
    expect(id).not.toMatch(/[/\\]/);
  });
});

describe("trackWorkId", () => {
  const base = { albumArtist: "Radiohead", album: "In Rainbows", disc: 1, track: 4 };
  it("includes disc, track and title", () => {
    const a = trackWorkId({ ...base, title: "Weird Fishes / Arpeggi" });
    const b = trackWorkId({ ...base, track: 5, title: "Weird Fishes / Arpeggi" });
    expect(a).not.toBe(b);
  });
  it("is stable across a re-rip that changes the file path", () => {
    const a = trackWorkId({ ...base, title: "Weird Fishes / Arpeggi" });
    const b = trackWorkId({ ...base, title: "Weird Fishes / Arpeggi " });
    expect(a).toBe(b);
  });
  it("never contains a path", () => {
    const id = trackWorkId({ ...base, title: "Nude" });
    expect(id).not.toMatch(/[/\\]/);
  });
});
