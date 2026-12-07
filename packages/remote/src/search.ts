export const SEARCH_MIN_CHARS = 2;
export const SEARCH_DEBOUNCE_MS = 250;

/** Hands out tickets; only the newest one's answer is used, so a slow early reply cannot win. */
export function latestOnly() {
  let seq = 0;
  return { begin: (): number => ++seq, isLatest: (ticket: number): boolean => ticket === seq };
}

const fold = (s: string): string => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

export function matchStations<T extends { name: string }>(stations: T[], q: string): T[] {
  const needle = fold(q);
  if (needle.length < SEARCH_MIN_CHARS) return [];
  return stations.filter((s) => fold(s.name).includes(needle));
}

export function albumsBy<T extends { albumArtist: string }>(albums: T[], artist: string): T[] {
  const want = fold(artist);
  return albums.filter((a) => fold(a.albumArtist) === want);
}
