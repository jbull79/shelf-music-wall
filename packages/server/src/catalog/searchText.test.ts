import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fold } from "./searchText.js";

/**
 * Golden lock: the server and web `fold` must agree, because search parity depends on it (the
 * client filters albums, the server searches songs/artists, and a user expects one behaviour).
 * Both packages assert the SAME shared vectors -- if either implementation drifts, one suite
 * goes red. The vectors live outside both packages so neither owns them. See the twin test in
 * web/src/shelf/search.golden.test.ts and the note atop searchText.ts.
 */
const vectors = JSON.parse(
  readFileSync(new URL("../../../../test-vectors/fold.json", import.meta.url), "utf8"),
) as { in: string; out: string }[];

describe("fold — shared golden vectors", () => {
  it.each(vectors)("folds $in", ({ in: input, out }) => {
    expect(fold(input)).toBe(out);
  });
});
