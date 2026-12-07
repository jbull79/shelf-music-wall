import { normaliseTitle } from "../catalog/workId.js";

/**
 * The forms an artist's name might legitimately take, all of which mean the same person.
 *
 * Found by running the upgrade against a real library and looking at what was left behind:
 * the matching was not too strict, the *queries* were unanswerable. "Barber, Samuel" and
 * "Bach, Johann Sebastian (1685-1750)" are how a tagger files classical music; no catalogue
 * lists them that way, so an exact match could never succeed however many sources we asked.
 *
 * This is not a relaxation of the certainty rule. Every variant here is a form of the *same*
 * name, so requiring an exact match against one of them is as strict as before -- it just
 * stops us insisting on a spelling that only exists in the user's own tags.
 */
export function artistVariants(name: string): string[] {
  const forms = new Set<string>([name]);

  // "Bach, Johann Sebastian (1685-1750)" -> drop the dates and any other bracketed aside.
  const withoutBrackets = name.replace(/\s*[([][^)\]]*[)\]]/g, "").trim();
  if (withoutBrackets) forms.add(withoutBrackets);

  // "Barber, Samuel" -> "Samuel Barber". Only for a single comma with words either side:
  // "Earth, Wind & Fire" has to survive untouched, and does, because the tail contains an
  // ampersand and the head is not a lone surname.
  for (const form of [...forms]) {
    const parts = form.split(",");
    if (parts.length === 2) {
      const [surname, rest] = [parts[0]!.trim(), parts[1]!.trim()];
      if (surname && rest && !/[&+]/.test(rest) && rest.split(/\s+/).length <= 3) {
        forms.add(`${rest} ${surname}`);
      }
    }
  }

  return [...forms];
}

/** What a search is made with: the artist and title to ask for, and which disc this is. */
export interface LookupKey { artist: string; title: string; disc: number | null }

/** Bracketed asides: catalogue numbers, labels, (EP), (Single), (Deluxe Edition). */
const BRACKETS = /\s*[([][^)\]]*[)\]]/g;

/**
 * A disc marker at the end of a title: "- CD 2", "CD2", "Disc 1", "(Disc 1)", "[Disc 3]".
 * Anchored to the end so a title that merely contains "CD" is left alone.
 */
const DISC = /\s*(?:[-–—:]\s*)?[([]?\s*(?:cd|disc|disk)\s*(\d{1,2})\s*[)\]]?\s*$/i;

/**
 * The lookup name worked out from the tags. Only ever used to search and match: the album's
 * own name in the library is never changed.
 *
 * Each disc of a multi-disc set is its own album here ("Now 55 - CD 2"), but a catalogue lists
 * the release once, so the disc marker comes off the title and is kept as a number for the
 * track-count check (see score.ts).
 */
export function autoLookup(a: { albumArtist: string; title: string }): LookupKey {
  const m = DISC.exec(a.title);
  const disc = m ? Number(m[1]) : null;
  const withoutDisc = m ? a.title.slice(0, m.index).trim() : a.title;
  const bare = withoutDisc.replace(BRACKETS, "").replace(/\s*[-–—:]\s*$/, "").trim();
  // Never search for nothing: a title that was all marker or all brackets is searched as tagged.
  const title = bare !== "" ? bare : a.title;
  const artist = /^\s*various\s*$/i.test(a.albumArtist) ? "Various Artists" : a.albumArtist;
  return { artist, title, disc };
}

const PACKAGING = "remaster(?:ed)?|deluxe|expanded|anniversary|edition|bonus tracks?";
const PACKAGING_BRACKETS = new RegExp(`\\s*[([][^)\\]]*\\b(?:${PACKAGING})\\b[^)\\]]*[)\\]]`, "gi");
const PACKAGING_DASH = new RegExp(`\\s+[-–—]\\s+[^-–—]*\\b(?:${PACKAGING})\\b.*$`, "i");

/**
 * A catalogue's title with packaging notes removed: "Desperado (2013 Remaster)" is the same
 * record as our "Desperado". Only packaging words are stripped. "(Live)" or "(Acoustic)" is a
 * different record with a different sleeve, so it stays (see sameAlbum).
 */
export function stripPackaging(theirs: string): string {
  const stripped = theirs.replace(PACKAGING_BRACKETS, "").replace(PACKAGING_DASH, "").trim();
  return stripped !== "" ? stripped : theirs;
}

/**
 * True when a catalogue's name is one of the forms our own tag could mean.
 *
 * Deliberately asymmetric: variants are generated from *our* tag, and the catalogue's name
 * must match one of them exactly. Expanding both sides would be a quiet loosening -- see
 * `sameAlbum`, where it equates a live album with the studio one.
 */
export function sameArtist(ours: string, theirs: string): boolean {
  const forms = new Set(artistVariants(ours).map(normaliseTitle));
  return forms.has(normaliseTitle(theirs));
}

/**
 * Album titles carry the same kind of noise: a disc suffix, a bracketed edition note. The
 * bare title is tried as well as the tagged one.
 */
export function albumVariants(title: string): string[] {
  const forms = new Set<string>([title]);
  const withoutBrackets = title.replace(BRACKETS, "").trim();
  if (withoutBrackets) forms.add(withoutBrackets);
  forms.add(autoLookup({ albumArtist: "", title }).title);
  return [...forms];
}

/**
 * Asymmetric, and this is the case that proves why it has to be.
 *
 * Our "In Rainbows (Deluxe Edition)" should match a catalogue's "In Rainbows" -- the brackets
 * are packaging noise in our tags. But our "In Rainbows" must NOT match a catalogue's "In
 * Rainbows (Live)": that is a different record with different artwork. Stripping brackets
 * from both sides accepts both, which a test caught within minutes of it being written.
 * Their side only loses packaging notes, never other brackets.
 */
export function sameAlbum(ours: string, theirs: string): boolean {
  const forms = new Set(albumVariants(ours).map(normaliseTitle));
  return forms.has(normaliseTitle(theirs)) || forms.has(normaliseTitle(stripPackaging(theirs)));
}
