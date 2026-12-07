import { describe, expect, it } from "vitest";
import { hasWords, parseLrc } from "./lrc.js";

describe("parseLrc", () => {
  it("reads timed lines, in order, with the tags left out", () => {
    const l = parseLrc("[ar:Someone]\n[00:12.50] Second\n[00:01.00]First\n[00:20.00]\n");
    expect(l).toEqual({ synced: true, lines: [
      { t: 1, text: "First" }, { t: 12.5, text: "Second" }, { t: 20, text: "" },
    ] });
  });

  it("gives a repeated chorus one line per stamp, and applies [offset]", () => {
    const l = parseLrc("[offset:+500]\n[00:10.00][01:10.00] La la");
    expect(l.lines).toEqual([{ t: 9.5, text: "La la" }, { t: 69.5, text: "La la" }]);
  });

  it("treats words with no stamps as plain text, keeping the gaps between verses", () => {
    const l = parseLrc("\nOne\n\nTwo\n\n");
    expect(l).toEqual({ synced: false, lines: [{ t: null, text: "One" }, { t: null, text: "" }, { t: null, text: "Two" }] });
  });

  it("knows when there are no actual words", () => {
    expect(hasWords(parseLrc("[00:01.00]\n[00:02.00]"))).toBe(false);
    expect(hasWords(null)).toBe(false);
  });
});
