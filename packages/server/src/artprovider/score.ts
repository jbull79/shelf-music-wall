import { sameAlbum, sameArtist } from "./naming.js";
import type { LookupQuery } from "./types.js";

const agreement = (ours: number | null | undefined, theirs: number | null | undefined): number => {
  if (ours == null || theirs == null) return 0.9;
  if (ours === theirs) return 1;
  return Math.abs(ours - theirs) <= 1 ? 0.9 : 0.6;
};

/**
 * Whether a catalogue release is the record we hold. The one rule every source uses.
 *
 * Exact artist and title after normalisation, or nothing: fuzzy title matching is how wrong
 * covers happen. Then the track count separates a single, an album and a deluxe reissue that
 * share a name. A disc of a set is checked against that disc's own count when the source
 * reports one, else against the library's total across the set's discs. Our "CD 2" with 21
 * tracks is the 42-track release, not a mismatch.
 */
export function scoreMatch(
  want: LookupQuery,
  got: { artist: string; title: string; trackCount: number | null; discTrackCounts?: number[] | null },
): number {
  if (!sameArtist(want.artist, got.artist)) return 0;
  if (!sameAlbum(want.album, got.title)) return 0;

  if (want.disc != null) {
    const perDisc = got.discTrackCounts?.[want.disc - 1];
    if (perDisc != null) return agreement(want.trackCount, perDisc);
    if (want.releaseTrackCount != null) return agreement(want.releaseTrackCount, got.trackCount);
  }
  return agreement(want.trackCount, got.trackCount);
}
