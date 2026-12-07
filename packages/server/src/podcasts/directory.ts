import { createRateLimiter } from "../net/rateLimit.js";
import { USER_AGENT } from "./fetchFeed.js";

const SEARCH = "https://itunes.apple.com/search";
const LOOKUP = "https://itunes.apple.com/lookup";
/** Apple's UK chart for one genre. It names shows and their Apple ids, never their feeds. */
const chartUrl = (genreId: number): string =>
  `https://itunes.apple.com/gb/rss/toppodcasts/limit=10/genre=${genreId}/json`;
/** A chart moves daily at most; asking again within this is only noise to Apple. */
const CHART_TTL_MS = 6 * 60 * 60 * 1000;

export interface DirectoryShow {
  title: string;
  author: string | null;
  /** Shown to nobody by the wall (it draws a glyph); kept for the phone's future use and tests. */
  artworkUrl: string | null;
  feedUrl: string;
  /** Apple's genre for the show ("Comedy"), which the search page groups results by. */
  genre: string | null;
}

interface ITunesPodcast {
  collectionId?: number; collectionName?: string; artistName?: string; feedUrl?: string;
  artworkUrl600?: string; primaryGenreName?: string;
}

interface ChartEntry { id?: { attributes?: { "im:id"?: string } } }

const toShow = (r: ITunesPodcast): DirectoryShow[] => (r.collectionName && r.feedUrl ? [{
  title: r.collectionName,
  author: r.artistName ?? null,
  artworkUrl: r.artworkUrl600 ?? null,
  feedUrl: r.feedUrl,
  genre: r.primaryGenreName ?? null,
}] : []);

/**
 * Apple's free podcast directory. No key, and the widest catalogue there is. The only thing taken
 * from a result is its feed URL: subscribing always reads the feed itself.
 */
export function createPodcastDirectory(opts: { fetchImpl?: typeof fetch; minIntervalMs?: number; now?: () => number } = {}) {
  const doFetch = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const limiter = createRateLimiter({ minIntervalMs: opts.minIntervalMs ?? 1000 });
  /** Genre id -> its chart and when it was read. Failures are not kept, so the next ask retries. */
  const charts = new Map<number, { at: number; shows: Promise<DirectoryShow[]> }>();

  const getJson = async <T>(url: string): Promise<T> => {
    await limiter.take();
    const res = await doFetch(url, {
      headers: { "user-agent": USER_AGENT, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`podcast directory returned HTTP ${res.status}`);
    // Apple answers text/javascript, so parse the text rather than trusting res.json().
    return JSON.parse(await res.text()) as T;
  };

  const readChart = async (genreId: number): Promise<DirectoryShow[]> => {
    const chart = await getJson<{ feed?: { entry?: ChartEntry | ChartEntry[] } }>(chartUrl(genreId));
    const raw = chart.feed?.entry;
    const ids = (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((e) => e.id?.attributes?.["im:id"])
      .filter((id): id is string => typeof id === "string" && /^\d+$/.test(id));
    if (ids.length === 0) return [];
    // One lookup for the whole chart: it is what turns an Apple id into a feed address.
    const found = await getJson<{ results?: ITunesPodcast[] }>(`${LOOKUP}?id=${ids.join(",")}`);
    const byId = new Map((found.results ?? []).map((r) => [String(r.collectionId), r]));
    return ids.flatMap((id) => { const r = byId.get(id); return r ? toShow(r) : []; });
  };

  return {
    async search(term: string): Promise<DirectoryShow[]> {
      const url = `${SEARCH}?media=podcast&entity=podcast&limit=25&term=${encodeURIComponent(term)}`;
      const body = await getJson<{ results?: ITunesPodcast[] }>(url);
      return (body.results ?? []).flatMap(toShow);
    },

    /** The UK top 10 in one genre, in chart order, each with its feed. Kept for six hours. */
    topChart(genreId: number): Promise<DirectoryShow[]> {
      const hit = charts.get(genreId);
      if (hit && now() - hit.at < CHART_TTL_MS) return hit.shows;
      const shows = readChart(genreId);
      charts.set(genreId, { at: now(), shows });
      shows.catch(() => { if (charts.get(genreId)?.shows === shows) charts.delete(genreId); });
      return shows;
    },
  };
}
export type PodcastDirectory = ReturnType<typeof createPodcastDirectory>;
