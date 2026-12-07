/**
 * What may enter the library, and what may not.
 *
 * This is the acceptance criterion for the whole of P9, in the owner's words:
 *
 *   > maybe edit song names if for example the album is imported as New_album and songs as
 *   > song_1, song_2 …  **this is no go to us.**
 *
 * A rip that lands as `New_album / song_1` is a failure, not a partial success. So the rule is
 * here, in code, with tests — not left to the review screen having been used properly. The UI
 * can be bypassed, reloaded, or simply wrong; this cannot.
 *
 * **It governs publishing only.** A disc MusicBrainz cannot identify must still *play*
 * immediately, listed as `Track 1, Track 2 …` — you are holding the sleeve, and refusing to
 * play until twelve titles have been typed would be absurd. The obvious mistake is to reuse one
 * validation path for both and end up either refusing to play unknown discs or publishing
 * unnamed ones. Two paths, deliberately: `playable()` and `publishable()`.
 */

export interface RipTrack {
  number: number;
  title: string;
}

export interface RipAlbum {
  title: string;
  albumArtist: string;
  year: number | null;
  tracks: RipTrack[];
  /** Various Artists. Files differently, and relink treats it differently. */
  compilation: boolean;
}

/**
 * Names a ripper or a disc gives when it knows nothing.
 *
 * Matched as whole values rather than substrings: a real album called "Unknown Pleasures" or a
 * track called "Track of Time" must not be caught by a rule aimed at "Unknown Album" and
 * "Track 1". This is why the patterns are anchored.
 */
const PLACEHOLDERS: RegExp[] = [
  /^new[ _-]?album$/i,
  /^song[ _-]?\d+$/i,
  /^track[ _-]?\d+$/i,
  /^audio[ _-]?track[ _-]?\d+$/i,
  /^cd[ _-]?track[ _-]?\d+$/i,
  /^unknown([ _-](album|artist|title))?$/i,
  /^untitled([ _-]?\d+)?$/i,
  /^no[ _-]?title$/i,
  /^disc[ _-]?\d+[ _-]?track[ _-]?\d+$/i,
  // What a bare TOC gives with no lookup at all.
  /^\d{1,2}$/,
];

/** True for a name that is a stand-in rather than a name. */
export function isPlaceholder(value: string): boolean {
  const t = value.trim();
  if (t === "") return true;
  return PLACEHOLDERS.some((p) => p.test(t));
}

export interface Problem {
  field: string;
  message: string;
}

/**
 * Why this rip may not be published yet, or an empty list.
 *
 * Returns every problem rather than the first: a person fixing names on a wall should see all
 * of them at once, not discover a new one after each correction.
 */
export function publishProblems(album: RipAlbum): Problem[] {
  const problems: Problem[] = [];

  if (isPlaceholder(album.title)) {
    problems.push({ field: "title", message: "The album needs a title" });
  }
  // A compilation is Various Artists by definition, so the album artist is already answered
  // and must not be demanded again.
  if (!album.compilation && isPlaceholder(album.albumArtist)) {
    problems.push({ field: "albumArtist", message: "The album needs an artist" });
  }
  if (album.tracks.length === 0) {
    problems.push({ field: "tracks", message: "The disc has no tracks" });
  }

  for (const track of album.tracks) {
    if (isPlaceholder(track.title)) {
      problems.push({
        field: `track:${track.number}`,
        message: `Track ${track.number} needs a title`,
      });
    }
  }

  // Two tracks with the same name would land in one file, silently losing one of them.
  const seen = new Map<string, number>();
  for (const track of album.tracks) {
    const key = track.title.trim().toLowerCase();
    if (key === "") continue;
    const first = seen.get(key);
    if (first !== undefined) {
      problems.push({
        field: `track:${track.number}`,
        message: `Track ${track.number} has the same title as track ${first}`,
      });
    } else {
      seen.set(key, track.number);
    }
  }

  return problems;
}

/** The gate. Nothing reaches the library while this is false. */
export function publishable(album: RipAlbum): boolean {
  return publishProblems(album).length === 0;
}

/**
 * Playing is a different question, and a deliberately easier one.
 *
 * A disc with no names still plays: you are holding the sleeve. All that is needed is audio to
 * point at.
 */
export function playable(album: RipAlbum): boolean {
  return album.tracks.length > 0;
}

/**
 * A display name for a track that has none, for playback only.
 *
 * Never written to a file and never published — `publishProblems` rejects exactly this string,
 * which is the point: the placeholder shown while playing is the same one the publish gate
 * refuses, so it cannot leak into the library by being copied through the review screen.
 */
export function displayTitle(track: RipTrack): string {
  return isPlaceholder(track.title) ? `Track ${track.number}` : track.title.trim();
}
