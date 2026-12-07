/**
 * The music index's stand-in picture, told apart from real artwork.
 *
 * Navidrome serves one stock image (a blue record) for every album it has no cover for. Shelf
 * fetched it like any cover, measured it at 1024px, and took it for good artwork -- so the
 * artwork upgrade never looked those albums up (2026-10-04: 225 of them, Brushfire Fairytales
 * among them). Matching the picture itself would break the day Navidrome changes it; what gives
 * it away is that albums by many different artists wear the very same image. One artist's discs
 * sharing their real sleeve, or a split release between two artists, stay real art.
 */
export const STOCK_ART_MIN_ARTISTS = 3;

export function stockArtHashes(albums: readonly { albumArtist: string; artHash: string | null }[]): Set<string> {
  const artists = new Map<string, Set<string>>();
  for (const a of albums) {
    if (a.artHash === null) continue;
    let s = artists.get(a.artHash);
    if (!s) artists.set(a.artHash, (s = new Set()));
    s.add(a.albumArtist.trim().toLowerCase());
  }
  return new Set([...artists].filter(([, s]) => s.size >= STOCK_ART_MIN_ARTISTS).map(([h]) => h));
}

/** An album wearing a cover of its own: neither none nor the index's stand-in. */
export function hasRealArt(a: { artHash: string | null }, stock: ReadonlySet<string>): boolean {
  return a.artHash !== null && !stock.has(a.artHash);
}
