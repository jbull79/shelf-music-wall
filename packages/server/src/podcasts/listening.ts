/** What "When an episode ends" can be set to. One global setting (spec). */
export const ON_END_VALUES = ["stop", "next", "queue"] as const;
export type OnEnd = typeof ON_END_VALUES[number];

/** Resume is saved once the position has moved this far since the last save. */
export const SAVE_EVERY_S = 5;

/**
 * Where an episode counts as played: the last 30 seconds or 95%, whichever comes first -- the
 * earlier of the two. Never negative, so a clip under 30 s counts as played from the start.
 */
export function playedThreshold(durationS: number): number {
  return Math.max(0, Math.min(durationS - 30, durationS * 0.95));
}

/** An episode whose length the feed never gave is only played when it actually ends. */
export function reachedPlayed(positionS: number, durationS: number | null): boolean {
  if (durationS === null || durationS <= 0) return false;
  return positionS >= playedThreshold(durationS);
}

export function shouldSave(positionS: number, lastSavedS: number | null): boolean {
  return lastSavedS === null || Math.abs(positionS - lastSavedS) >= SAVE_EVERY_S;
}

/** Where playing an episode starts: its saved position, or the top once it has been played. */
export function resumeFrom(ep: { positionS: number; playedAt: string | null }): number {
  return ep.playedAt !== null ? 0 : ep.positionS;
}
