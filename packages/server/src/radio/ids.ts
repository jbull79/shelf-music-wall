/**
 * Stations live in the same queue as tracks and the same `queue` table, so their work_id has
 * to say what it is. Prefixed rather than numeric because these ids end up alongside catalogue
 * work_ids, and a bare number there would be indistinguishable from a bad one.
 *
 * The art cache keys a station differently (`st:<id>`, see `stationArtId` in ./logo.ts).
 */
export const STATION_PREFIX = "station:";

export const stationWorkId = (id: number): string => `${STATION_PREFIX}${id}`;

export function stationIdOf(workId: string): number | null {
  if (!workId.startsWith(STATION_PREFIX)) return null;
  const n = Number(workId.slice(STATION_PREFIX.length));
  return Number.isInteger(n) && n > 0 ? n : null;
}
