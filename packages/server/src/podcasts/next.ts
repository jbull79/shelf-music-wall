import type { PodcastEpisode } from "./store.js";

/**
 * The episode a show's cover plays (the owner, 2026-10-27), from the show's episodes as the store lists
 * them (newest first, undated last):
 *   1. one part-played: resume it -- the one listened to last, if several;
 *   2. else the episode after the newest one finished;
 *   3. else (none finished) the most recent;
 *   4. caught up (the newest is finished): the most recent again.
 */
export function episodeToPlay(episodes: readonly PodcastEpisode[]): PodcastEpisode | null {
  const partway = episodes
    .filter((e) => e.playedAt === null && e.positionS > 0)
    .sort((a, b) => (b.lastPlayedAt ?? "").localeCompare(a.lastPlayedAt ?? ""))[0];
  if (partway) return partway;
  const newest = episodes[0] ?? null;
  const finished = episodes.findIndex((e) => e.playedAt !== null);
  // the list is newest first: the one after the newest finished sits just before it
  return finished > 0 ? episodes[finished - 1]! : newest;
}
