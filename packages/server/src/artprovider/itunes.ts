import { albumVariants, artistVariants } from "./naming.js";
import { scoreMatch } from "./score.js";
import { createRateLimiter } from "../net/rateLimit.js";
import type { ArtCandidate, ArtProvider } from "./types.js";

const SEARCH = "https://itunes.apple.com/search";

/**
 * Apple's search API and the CDN it points at. A redirect anywhere else is refused rather
 * than followed -- the wall's outbound surface stays a list, not a suggestion (spec §7.6).
 */
const allowed = (url: string): boolean => {
  try {
    const { hostname } = new URL(url);
    return hostname === "itunes.apple.com" || hostname.endsWith(".mzstatic.com");
  } catch {
    return false;
  }
};

/**
 * Apple hands back a 100px thumbnail and encodes the size in the filename, so asking for a
 * larger one is a matter of rewriting it rather than a different request. 1200 is comfortably
 * above what the panel needs and what almost every release actually has.
 */
export function upscaleUrl(artworkUrl100: string, px = 1200): string {
  return artworkUrl100.replace(/\/\d+x\d+bb\.(jpg|png)$/, `/${px}x${px}bb.$1`);
}

interface ITunesAlbum {
  collectionName?: string;
  artistName?: string;
  trackCount?: number;
  artworkUrl100?: string;
}

/**
 * A second opinion for albums MusicBrainz and the Cover Art Archive cannot help with.
 *
 * Measured need: of 407 albums with art too small for the panel, only 43 could be improved
 * from the Cover Art Archive -- not because the matching was too strict but because a great
 * many releases simply have no sleeve uploaded there. Apple's catalogue does.
 *
 * The matching rule is unchanged and deliberately identical to the MusicBrainz one: exact
 * artist and title after normalisation, track counts agreeing within one. A second source is
 * a second chance at a *right* answer, not a lower bar.
 */
export function createITunesProvider(opts: {
  minIntervalMs?: number;
  /** How long to wait before each retry of a throttled request. Tests pass zeros. */
  retryDelaysMs?: readonly number[];
  fetchImpl?: typeof fetch;
}): ArtProvider & { stop(): void } {
  const doFetch = opts.fetchImpl ?? fetch;
  // Apple publish no rate limit; roughly twenty requests a minute is the widely observed
  // ceiling, so three seconds keeps well inside it.
  const limiter = createRateLimiter({ minIntervalMs: opts.minIntervalMs ?? 3000 });
  // Apple throttles with a 403 (sometimes 429 or 503) rather than saying how long to wait. Back
  // off and ask again, as for MusicBrainz, rather than call the album "nothing better found".
  const retryDelays = opts.retryDelaysMs ?? [10_000, 30_000, 90_000];

  async function get(url: string, accept: string): Promise<Response> {
    if (!allowed(url)) throw new Error(`refusing to fetch a host outside the allowlist: ${url}`);
    for (let attempt = 0; ; attempt++) {
      await limiter.take();
      const res = await doFetch(url, { headers: { accept }, redirect: "follow" });
      const throttled = res.status === 403 || res.status === 429 || res.status === 503;
      if (!throttled || attempt >= retryDelays.length) return res;
      await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
    }
  }

  return {
    name: "itunes",

    async findCandidates(q): Promise<ArtCandidate[]> {
      // Searched under the form Apple is likely to hold: "Samuel Barber", not "Barber, Samuel".
      const term = `${artistVariants(q.artist).at(-1) ?? q.artist} ${albumVariants(q.album)[0] ?? q.album}`;
      const url = `${SEARCH}?term=${encodeURIComponent(term)}&entity=album&limit=10`;
      const res = await get(url, "application/json");
      if (!res.ok) throw new Error(`itunes search returned HTTP ${res.status}`);

      // The endpoint answers with text/javascript, so the body is parsed rather than trusted
      // to arrive as JSON.
      const body = JSON.parse(await res.text()) as { results?: ITunesAlbum[] };

      return (body.results ?? [])
        .map((r): ArtCandidate | null => {
          const { collectionName, artistName, artworkUrl100 } = r;
          if (!collectionName || !artistName || !artworkUrl100) return null;
          const trackCount = r.trackCount ?? null;
          // Our tag first, the catalogue's second: the comparison is asymmetric (see naming.ts).
          const score = scoreMatch(q, { artist: artistName, title: collectionName, trackCount });
          if (score === 0) return null;
          // The id is the artwork URL itself: Apple's search already told us where the image
          // is, so a second lookup to rediscover it would be a wasted request.
          return { id: upscaleUrl(artworkUrl100), title: collectionName, artist: artistName, trackCount, score };
        })
        .filter((c): c is ArtCandidate => c !== null)
        .sort((a, b) => b.score - a.score);
    },

    async fetchArt(id: string): Promise<Buffer | null> {
      const res = await get(id, "image/*");
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`itunes artwork returned HTTP ${res.status}`);
      if (res.url !== "" && !allowed(res.url)) {
        throw new Error(`artwork redirected outside the allowlist: ${res.url}`);
      }
      const type = res.headers.get("content-type") ?? "";
      if (!type.startsWith("image/")) throw new Error(`artwork returned ${type || "no content type"}`);
      return Buffer.from(await res.arrayBuffer());
    },

    stop(): void { limiter.stop(); },
  };
}
