import { createHash } from "node:crypto";

const LEADING_ARTICLE = /^(the|a|an)\s+(?=\S)/;

/**
 * Latin letters that NFD decomposition does not touch, because they are not
 * an accented form of some base letter -- they are their own codepoint. Left
 * alone, the \u0300-\u036f combining-mark strip below silently deletes them.
 * This list is deliberately partial: it covers common Latin-alphabet
 * languages (Scandinavian, Icelandic, Polish, French, German, Turkish,
 * Romanian), not every letter in Unicode.
 */
const LATIN_FOLD: Record<string, string> = {
  "\u00f8": "o",
  "\u00d8": "O",
  "\u00f0": "d",
  "\u00d0": "D",
  "\u00fe": "th",
  "\u00de": "Th",
  "\u0142": "l",
  "\u0141": "L",
  "\u0153": "oe",
  "\u0152": "OE",
  "\u00e6": "ae",
  "\u00c6": "AE",
  "\u00df": "ss",
  "\u0111": "d",
  "\u0110": "D",
  "\u0131": "i",
  "\u0130": "I",
};
const LATIN_FOLD_RE = new RegExp(Object.keys(LATIN_FOLD).join("|"), "g");

/** MusicBrainz IDs are opaque identifiers made of letters, digits and hyphens. */
const VALID_MBID = /^[A-Za-z0-9-]+$/;

/**
 * Canonical form used for identity. Deliberately lossy: a re-tag, a re-rip or a
 * punctuation fix must not change a work_id, because stars and playlists hang off it.
 *
 * CHANGING THIS FUNCTION CHANGES EVERY HASHED work_id. Once a library has real stars
 * and playlists, any edit here silently detaches them from their music and needs a
 * migration that rewrites stored ids, not just a code change.
 *
 * Order matters: NFD-decompose and strip combining marks *before* applying the Latin
 * fold, not after. A precomposed letter whose NFD base is itself a fold-table entry \u2014
 * e.g. "\u01fe" (O-with-stroke-and-acute) decomposes to "\u00d8" + a combining acute \u2014 only
 * exposes that base letter once NFD has run. Folding first means the fold regex never
 * sees "\u01fe" at all (it only matches the bare "\u00d8"), so the mark-strip below would leave
 * an unfolded "\u00f8" behind instead of "o".
 */
export function normaliseTitle(s: string): string {
  const folded = s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(LATIN_FOLD_RE, (ch) => LATIN_FOLD[ch] ?? ch)
    .toLowerCase()
    // Unicode-aware: keep letters, digits and combining marks from any script,
    // stripping punctuation and symbols only. A plain [a-z0-9] class would delete
    // entire scripts (CJK, Cyrillic, etc.) and reduce every symbol-only title to "".
    // \p{M} matters for abugidas: Devanagari, Thai, Tamil and friends carry their
    // vowels as marks, not letters, so dropping marks would collide words that
    // differ only in their vowels. Latin accents never reach here — NFD has already
    // decomposed them and the line above removed them.
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const withoutArticle = folded.replace(LEADING_ARTICLE, "");
  const result = withoutArticle === "" ? folded : withoutArticle;
  // A title with no letters or digits in any script (symbol-only, e.g. "!!!"
  // or a run of stars) would otherwise normalise to "", colliding every such
  // title into one id. Fall back to a trimmed, lowercased form of the raw
  // input so distinct symbol-only titles stay distinct, and to the raw input
  // itself if even that is empty, so a non-empty input never normalises to "".
  if (result !== "") return result;
  const rawFallback = s.trim().toLowerCase();
  return rawFallback === "" ? s.toLowerCase() : rawFallback;
}

/**
 * "h1" names the algorithm generation, not a version of any individual id: every
 * id this build produces carries the same "h1" prefix. It exists so a future change
 * to normaliseTitle (or to this hashing scheme) can bump it to "h2", making a
 * database that mixes ids from two generations detectable -- two prefixes present
 * -- instead of silently wrong: identical-looking ids that were actually computed
 * two different ways. packages/server/src/catalog/rehashWorkIds.ts carries a
 * database's stored ids from one generation to the next.
 */
function hashId(parts: string[]): string {
  const h = createHash("sha1").update(parts.join("\u0000")).digest("hex");
  return `h1:${h.slice(0, 16)}`;
}

function validMbid(mbid: string): string | null {
  return VALID_MBID.test(mbid) ? mbid : null;
}

export function albumWorkId(input: {
  mbid?: string | null; albumArtist: string; album: string;
}): string {
  const mbid = input.mbid ? validMbid(input.mbid) : null;
  if (mbid) return `mb:${mbid}`;
  return hashId(["album", normaliseTitle(input.albumArtist), normaliseTitle(input.album)]);
}

export function trackWorkId(input: {
  mbid?: string | null; albumArtist: string; album: string;
  disc: number; track: number; title: string;
}): string {
  const mbid = input.mbid ? validMbid(input.mbid) : null;
  if (mbid) return `mb:${mbid}`;
  return hashId([
    "track",
    normaliseTitle(input.albumArtist),
    normaliseTitle(input.album),
    String(input.disc),
    String(input.track),
    normaliseTitle(input.title),
  ]);
}
