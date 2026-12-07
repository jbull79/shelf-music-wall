import { normaliseTitle } from "../catalog/workId.js";
import { createRateLimiter } from "../net/rateLimit.js";
import { parseLrc, type Lyrics } from "./lrc.js";

const API = "https://lrclib.net/api/get";
const SEARCH = "https://lrclib.net/api/search";

interface Entry {
  trackName?: string; artistName?: string; duration?: number;
  instrumental?: boolean; syncedLyrics?: string | null;
}

/**
 * LRCLIB: free, no account, community-contributed, often timed. Only lrclib.net is ever
 * contacted, and a redirect elsewhere is refused.
 *
 * **Show nothing unless it is certainly the song.** Wrong words scrolling in time with the music
 * are far worse than none, so a result must agree on title and artist (after the same folding
 * the catalogue uses) and on length within two seconds.
 */

export const MAX_LENGTH_DIFF_S = 2;

export function createLrclib(opts: { fetchImpl?: typeof fetch; minIntervalMs?: number; timeoutMs?: number } = {}) {
  const doFetch = opts.fetchImpl ?? fetch;
  const limiter = createRateLimiter({ minIntervalMs: opts.minIntervalMs ?? 1000 });

  /** One LRCLIB request: the parsed body, null on a 404, and a throw on any other failure. */
  async function ask(url: string): Promise<unknown> {
    await limiter.take();
    const res = await doFetch(url, {
      headers: { accept: "application/json", "user-agent": "Shelf (personal music wall)" },
      redirect: "error", signal: AbortSignal.timeout(opts.timeoutMs ?? 5000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`lrclib returned HTTP ${res.status}`);
    return res.json();
  }

  /** Timed lyrics from an entry, only if it is certainly this song. */
  function timedIfSame(body: Entry, q: { title: string; artist: string; durationS: number }): Lyrics | null {
    const same = normaliseTitle(body.trackName ?? "") === normaliseTitle(q.title)
      && normaliseTitle(body.artistName ?? "") === normaliseTitle(q.artist)
      && typeof body.duration === "number" && Math.abs(body.duration - q.durationS) <= MAX_LENGTH_DIFF_S;
    if (!same || body.instrumental) return null;
    const synced = body.syncedLyrics ? parseLrc(body.syncedLyrics) : null;
    return synced?.synced ? synced : null;
  }

  return {
    /**
     * Timed lyrics for a certain match, or null (no match, or LRCLIB has only plain text, which
     * Shelf does not show). Throws on a network failure, which is not a "no".
     */
    async find(q: { title: string; artist: string; album: string; durationS: number }): Promise<Lyrics | null> {
      const exact = await ask(`${API}?${new URLSearchParams({
        track_name: q.title, artist_name: q.artist, album_name: q.album, duration: String(Math.round(q.durationS)),
      }).toString()}`);
      const found = exact === null ? null : timedIfSame(exact as Entry, q);
      if (found) return found;

      // The exact lookup is pinned to the album, and LRCLIB often holds a recording under one
      // release as plain text and under another (a deluxe or tour edition, a single) with
      // timings. So search without the album and hold each result to the same standard: same
      // title and artist, same length within two seconds, timed.
      const results = await ask(`${SEARCH}?${new URLSearchParams({ track_name: q.title, artist_name: q.artist }).toString()}`);
      if (!Array.isArray(results)) return null;
      for (const r of results as Entry[]) {
        const lyrics = timedIfSame(r, q);
        if (lyrics) return lyrics;
      }
      return null;
    },
  };
}
export type Lrclib = ReturnType<typeof createLrclib>;
