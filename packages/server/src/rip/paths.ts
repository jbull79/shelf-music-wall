/**
 * Where a finished rip goes, and what it is called when it gets there.
 *
 * Two rules from the plan shape all of this, and both are correctness rather than tidiness:
 *
 * **Staging is a sibling of the library, never a child.** Anything under `music/` gets scanned,
 * and a half-written FLAC must never be. `/srv/shelf/rip` beside `/srv/shelf/music`, on one
 * filesystem, so publishing a finished rip is an atomic `rename()` rather than a copy that can
 * be interrupted half way and leave a broken album on the shelf.
 *
 * **An unnamed rip is never published.** Staging being invisible to Shelf is what makes
 * "unfinished" a safe resting state instead of a mess on the wall -- a rip can sit in `rip/`
 * for a week waiting to be named and nothing on the shelf changes.
 */

import { isPlaceholder, type RipAlbum } from "./naming.js";

/**
 * A path segment that is safe on any filesystem and still readable.
 *
 * Not a slug: an album called "Cafe Bleu" with an accent should file with its accent, not as
 * "cafe-bleu". Only what actually breaks a path is removed.
 */
export function safeSegment(value: string): string {
  const cleaned = value
    .trim()
    // Path separators and the characters Windows refuses -- a library often ends up on a share.
    .replace(/[/\\:*?"<>|]/g, " ")
    // Control characters, which some filesystems accept and every tool mishandles.
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    // A leading dot hides the directory; a trailing dot or space is silently dropped by some
    // filesystems, which turns two different albums into one path.
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim();

  // Never empty: an empty segment collapses the path and would publish an album into its
  // parent. The gate should have caught this long before here, which is why it is "Unknown"
  // rather than a throw -- belt and braces, not the first line of defence.
  return cleaned === "" ? "Unknown" : cleaned.slice(0, 120);
}

/** `Various Artists` for a compilation, whatever the tags happen to say. */
export function filingArtist(album: RipAlbum): string {
  if (album.compilation) return "Various Artists";
  return isPlaceholder(album.albumArtist) ? "Unknown" : album.albumArtist.trim();
}

/** `<Album Artist>/<Album>` -- the shape the library already uses. */
export function albumDirectory(album: RipAlbum): string {
  return `${safeSegment(filingArtist(album))}/${safeSegment(album.title)}`;
}

/**
 * `01 Nude.flac`, zero-padded to the width of the disc.
 *
 * Padded so the files sort in play order in any file manager, and to the disc's own width so a
 * 9-track album is not padded to three digits for no reason.
 */
export function trackFilename(
  track: { number: number; title: string }, totalTracks: number,
): string {
  const width = Math.max(2, String(totalTracks).length);
  const n = String(track.number).padStart(width, "0");
  return `${n} ${safeSegment(track.title)}.flac`;
}

/**
 * Every file a publish will write, relative to the library root.
 *
 * Computed up front so the destination can be checked for collisions *before* anything moves.
 * A rename that discovers a clash half way through has already moved some of the album.
 */
export function publishPlan(album: RipAlbum): { directory: string; files: string[] } {
  const directory = albumDirectory(album);
  return {
    directory,
    files: album.tracks.map((t) => `${directory}/${trackFilename(t, album.tracks.length)}`),
  };
}

/**
 * Is staging safely outside the library?
 *
 * Checked rather than assumed, because getting it wrong is silent: a `rip/` inside `music/`
 * works perfectly until the first scan catches a half-written file, and then produces an album
 * that is broken in a way nobody connects back to the layout.
 */
export function stagingIsSafe(ripRoot: string, musicRoot: string): boolean {
  const rip = normalise(ripRoot);
  const music = normalise(musicRoot);
  if (rip === music) return false;
  return !rip.startsWith(`${music}/`);
}

function normalise(p: string): string {
  return p.replace(/\/+$/, "");
}
