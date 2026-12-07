import { normaliseTitle } from "./workId.js";

/**
 * The Library check's newer kinds of problem (spec 2026-10-23), each a pure judgement over one
 * album's songs. Every rule here is tuned on the owner's library, which is the test bed: it has to find
 * his faults and leave alone what is right (classical albums naming the composer, compilations a
 * merge rule built, a band's leader on the band's album).
 */
export interface KindTrack { upstreamId: string; title: string; artist: string; disc: number; track: number; path: string | null }

export const VARIOUS = "Various Artists";

/** Accents, case and punctuation do not make a different name; "the" does (The Eagles, Eagles). */
const fold = (s: string): string =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, "");
const words = (s: string): string[] => s.split(/\s+/).filter((w) => w !== "");

export function isPlaceholder(artist: string): boolean {
  const a = artist.trim();
  // no letter in any script ("04", "13"): \W alone is ASCII-only and would take 坂本龍一 for one
  return a === "" || /^\[?unknown( artist)?\]?$/i.test(a) || /^[^\p{L}]+$/u.test(a);
}

/** "Surname, Forename" or "Composer/Composer": a classical album, its performers on the songs. */
function composerForm(albumArtist: string): boolean {
  if (albumArtist.includes("/")) return true;
  const m = /^[^,]+, ([^,]+)$/.exec(albumArtist);
  return m !== null && !/&| and /i.test(m[1]!);
}

function garbled(albumArtist: string, artist: string): boolean {
  if (artist === albumArtist) return false;
  if (fold(artist) === fold(albumArtist)) return true;
  // its initials: EWF for Earth, Wind & Fire
  const initials = words(albumArtist.replace(/[^\p{L}\p{N}&\s]/gu, " ")).filter((w) => w !== "&" && w.toLowerCase() !== "and").map((w) => w[0]!.toUpperCase()).join("");
  if (/^\p{Lu}{2,}$/u.test(artist) && artist === initials) return true;
  // cut off: "Hans Zimmer & James Newton..."
  const cut = /(\.\.\.|…)$/.exec(artist);
  if (cut && fold(artist).length >= 3 && fold(albumArtist).startsWith(fold(artist))) return true;
  // shortened: "Led Zep" -- every word the same but the last, which starts the album artist's word
  const ws = words(artist), as = words(albumArtist);
  if (ws.length >= 1 && ws.length <= as.length) {
    const last = ws.length - 1;
    const same = ws.slice(0, last).every((w, i) => w.toLowerCase() === as[i]!.toLowerCase());
    const lw = ws[last]!.toLowerCase(), aw = as[last]!.toLowerCase();
    if (same && lw.length >= 2 && aw.startsWith(lw) && lw !== aw) return true;
  }
  // a middle initial added or dropped: "Edgar W. Froese"
  const noInitials = (s: string): string => fold(words(s).filter((w) => !/^\p{L}\.?$/u.test(w)).join(" "));
  return noInitials(artist) === noInitials(albumArtist);
}

/** Songs whose artist is a placeholder or a garbled form of the album's own artist. */
export function wrongArtists(albumArtist: string, tracks: readonly KindTrack[]): KindTrack[] {
  if (albumArtist === VARIOUS || composerForm(albumArtist) || isPlaceholder(albumArtist)) return [];
  return tracks.filter((t) => isPlaceholder(t.artist) || garbled(albumArtist, t.artist));
}

/**
 * Several discs tagged as one: at least two places (disc, number) each held by songs with
 * different titles. One clash may be a typo; a song held twice is a copy, not this. An album a
 * merge rule built from several has numbers that clash rightly (Billboard, a Now of its weeks).
 */
export function discsNotNumbered(_title: string, tracks: readonly KindTrack[], ruled: boolean): boolean {
  if (ruled) return false;
  const at = new Map<string, Set<string>>();
  for (const t of tracks) {
    if (t.track <= 0) continue;
    const k = `${t.disc}:${t.track}`;
    at.set(k, (at.get(k) ?? new Set()).add(normaliseTitle(t.title)));
  }
  return [...at.values()].filter((titles) => titles.size >= 2).length >= 2;
}

/** The songs with no number, on an album of more than one song. */
export function songsNotNumbered(tracks: readonly KindTrack[]): KindTrack[] {
  return tracks.length < 2 ? [] : tracks.filter((t) => t.track === 0);
}

/** The one real performer of a Various Artists album of four songs or more, if there is one. */
export function oneSinger(albumArtist: string, tracks: readonly KindTrack[]): string | null {
  if (albumArtist !== VARIOUS || tracks.length < 4) return null;
  const artists = new Set(tracks.map((t) => t.artist));
  const [only] = artists;
  return artists.size === 1 && !isPlaceholder(only!) && only !== VARIOUS ? only! : null;
}

/**
 * Numbers no album has: a song numbered above 99, on an album of four songs or more whose highest
 * number is over twice the songs held (Sinéad O'Connor's 9 songs numbered up to 203). Part of an
 * album kept (6 songs numbered up to 17) is a person's choice, not a fault (the owner, 2026-10-24);
 * fewer than four is a compilation's loose songs keeping their places, which is right.
 */
export function impossibleNumbers(tracks: readonly KindTrack[]): boolean {
  if (tracks.length < 4) return false;
  const high = tracks.reduce((m, t) => Math.max(m, t.track), 0);
  return high > 99 && high > 2 * tracks.length;
}

const parts = (path: string): { folder: string; file: string } => {
  const ps = path.split("/");
  return { folder: ps[ps.length - 2] ?? "", file: ps[ps.length - 1] ?? "" };
};

/**
 * Each song's disc, read from its folder (Disc1/, CD 2/) or the start of its file name (1-01,
 * 101), or nothing unless every song has one and no two songs are left on one (disc, number).
 * Needs the files' real paths (Navidrome's real-path report, 2026-10-23).
 */
export function discsFromFiles(tracks: readonly KindTrack[]): Map<string, number> | null {
  const out = new Map<string, number>();
  for (const t of tracks) {
    if (!t.path) return null;
    const { folder, file } = parts(t.path);
    const f = /^(?:disc|disk|cd)\s*(\d+)$/i.exec(folder.trim());
    const n = f ? f[1] : (/^(\d)-\d{2}(?=[\s._-])/.exec(file) ?? /^(\d)\d{2}(?=[\s._-])/.exec(file))?.[1];
    if (!n) return null;
    out.set(t.upstreamId, Number(n));
  }
  const places = new Set(tracks.map((t) => `${out.get(t.upstreamId)}:${t.track}`));
  return places.size === tracks.length ? out : null;
}

/**
 * A number for each unnumbered song, from the start of its file name ("07 Title", "07 - Title",
 * or the number after the disc in "1-07"), or nothing unless every one has one and none lands on
 * a number already held on its disc.
 */
export function numbersFromFiles(tracks: readonly KindTrack[]): Map<string, number> | null {
  const out = new Map<string, number>();
  const held = new Set(tracks.filter((t) => t.track > 0).map((t) => `${t.disc}:${t.track}`));
  for (const t of tracks) {
    if (t.track !== 0) continue;
    if (!t.path) return null;
    const { file } = parts(t.path);
    const m = /^\d-(\d{2})(?=[\s._-])/.exec(file) ?? /^(\d{1,3})(?=[\s._-])/.exec(file);
    if (!m) return null;
    const n = Number(m[1]);
    const k = `${t.disc}:${n}`;
    if (n === 0 || held.has(k)) return null;
    held.add(k);
    out.set(t.upstreamId, n);
  }
  return out;
}
