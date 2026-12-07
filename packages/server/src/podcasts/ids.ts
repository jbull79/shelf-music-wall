/**
 * The three names an episode or show goes by. Prefixed like `station:<n>`, because these ids sit
 * alongside catalogue work ids (`h1:tr0`) in the queue table and the player state.
 *
 * `pc:` is the art key, not `podcast:`: the art cache allows a work-id prefix of at most four
 * characters (see migration 011 for stations' `st:`).
 */
const EPISODE_PREFIX = "episode:";

export const episodeWorkId = (id: number): string => `${EPISODE_PREFIX}${id}`;

export function episodeIdOf(workId: string): number | null {
  if (!workId.startsWith(EPISODE_PREFIX)) return null;
  const n = Number(workId.slice(EPISODE_PREFIX.length));
  return Number.isInteger(n) && n > 0 ? n : null;
}

export const podcastShelfId = (showId: number): string => `podcast:${showId}`;
export const podcastArtId = (showId: number): string => `pc:${showId}`;
