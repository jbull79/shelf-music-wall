import type { createCatalogStore } from "../catalog/store.js";
import type { createPlaylists } from "./playlists.js";

/**
 * Shelf's own playlists, at the front of the Playlists shelf (the owner, 2026-11-02: "recently played
 * … and a few albums like sunday music, mood related ones"; Sunday music = "chilled albums by
 * genre"). Each is an ordinary playlist of albums that Shelf refills: Recently played from the
 * play history, the moods from the albums' genre tags, a fresh pick each day. A mood with nothing
 * to pick from is not on the shelf at all.
 */
export interface Mood {
  /** playlists.auto */
  auto: string;
  name: string;
  /** Words looked for in an album's genre; none: Recently played. */
  genres: readonly string[];
  /** Words that keep an album out even when a genre word matches ("Blues Rock" is not chilled). */
  avoid?: readonly string[];
}

/** The quiet moods stay quiet. */
const LOUD = ["rock", "metal", "punk", "rap", "hip hop", "hip-hop"];

export const MOODS: readonly Mood[] = [
  { auto: "recent", name: "Recently played", genres: [] },
  {
    auto: "sunday", name: "Sunday music",
    genres: ["chill", "ambient", "acoustic", "folk", "jazz", "soul", "classical", "easy listening", "lounge", "downtempo", "singer", "songwriter", "bossa", "new age", "country", "blues", "ballad", "americana", "big band"],
    avoid: LOUD,
  },
  {
    auto: "late-night", name: "Late night",
    genres: ["jazz", "blues", "soul", "r&b", "rnb", "trip hop", "trip-hop", "downtempo", "ambient", "lounge", "electronica"],
    avoid: LOUD,
  },
  {
    auto: "upbeat", name: "Get up and go",
    genres: ["pop", "dance", "disco", "funk", "rock", "electronic", "house", "indie", "britpop", "punk", "ska", "motown"],
  },
];

/** Albums on a mood's playlist, and on Recently played. */
const PICK = 20;

export function moodMatches(mood: Mood, genre: string | null | undefined): boolean {
  if (!genre) return false;
  const g = genre.toLowerCase();
  return mood.genres.some((w) => g.includes(w)) && !(mood.avoid ?? []).some((w) => g.includes(w));
}

/** Up to `n` of `ids`, the same all day `day` and another pick the next (a seeded shuffle). */
export function pickForDay(ids: readonly string[], salt: string, day: string, n: number): string[] {
  let h = 2166136261;
  for (const c of `${salt}:${day}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const rand = (): number => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
  const out = [...ids];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out.slice(0, n);
}

/** Refill Shelf's playlists for `day` ("YYYY-MM-DD"). Writes only what changed. */
export function refreshMoods(
  store: ReturnType<typeof createCatalogStore>,
  playlists: ReturnType<typeof createPlaylists>,
  day: string,
): void {
  const shown = store.listAlbums().filter((a) => a.missingSince === null);
  for (const mood of MOODS) {
    const ids = mood.genres.length === 0
      ? store.recentAlbums(PICK).filter((a) => a.missingSince === null).map((a) => a.workId)
      : pickForDay(shown.filter((a) => moodMatches(mood, a.genre)).map((a) => a.workId), mood.auto, day, PICK);
    if (ids.length === 0) { playlists.removeAuto(mood.auto); continue; }
    const id = playlists.ensureAuto(mood.auto, mood.name);
    playlists.replaceItems(id, ids.map((workId) => ({ workId, kind: "album" as const })));
  }
}
