import { promises as dnsPromises } from "node:dns";
import { createRateLimiter } from "../net/rateLimit.js";
import { isHttpUrl } from "../net/url.js";
import { text } from "./text.js";
import type { NowPlaying, Station, StationProvider, StationQuery } from "./types.js";

/**
 * Radio Browser: a free, community-maintained directory of internet radio stations. No key,
 * no account. It is where nearly every terminal radio client gets its stations, and it saves
 * us three jobs we would otherwise have done badly:
 *
 *  - `url_resolved` has already followed M3U/PLS/ASX playlists and 301/302 redirects, so we
 *    need no playlist parser.
 *  - `lastcheckok` is a majority vote across test servers in several countries -- a better
 *    answer on whether a station is up than we would get by probing once from one house.
 *  - `favicon` means some stations have artwork after all.
 *
 * Everything it returns is written by strangers. Names and tags are capped and treated as
 * text; URLs are checked for scheme before they reach the database (see radio/stations.ts).
 */

/** Only the directory. Stream URLs are never fetched here -- they are handed to the player. */
const API_SUFFIX = ".api.radio-browser.info";

/**
 * Used when the SRV lookup fails -- a Pi on a network with awkward DNS should still find
 * radio. Deliberately short: these are the long-standing mirrors, and the SRV record is the
 * real answer whenever it can be had.
 */
const FALLBACK_SERVERS = [
  "de1.api.radio-browser.info",
  "nl1.api.radio-browser.info",
  "at1.api.radio-browser.info",
];

const SRV_NAME = "_api._tcp.radio-browser.info";

const allowedHost = (host: string): boolean =>
  host === "api.radio-browser.info" || host.endsWith(API_SUFFIX);

const httpUrl = (v: unknown): string | null =>
  typeof v === "string" && isHttpUrl(v) ? v : null;

interface RbStation {
  stationuuid?: string;
  name?: string;
  url?: string;
  url_resolved?: string;
  homepage?: string;
  favicon?: string;
  tags?: string;
  countrycode?: string;
  state?: string;
  language?: string;
  codec?: string;
  bitrate?: number;
  lastcheckok?: number;
}

/** Enough to describe any station; a cap, because the list is written by strangers. */
const MAX_TAGS = 12;

const tagList = (raw: unknown): string[] => {
  const all = text(raw);
  if (all === null) return [];
  const seen = new Set<string>();
  for (const part of all.split(",")) {
    const tag = text(part);
    if (tag !== null) seen.add(tag);
    if (seen.size >= MAX_TAGS) break;
  }
  return [...seen];
};

function toStation(r: RbStation): Station | null {
  const ref = text(r.stationuuid);
  const name = text(r.name);
  // url_resolved is the point of using this directory: playlists and redirects already
  // followed. Falling back to the raw url means we would have to follow them ourselves.
  const url = httpUrl(r.url_resolved) ?? httpUrl(r.url);
  if (ref === null || name === null || url === null) return null;

  const tags = tagList(r.tags);
  return {
    ref,
    name,
    // The first tag is the spine's subtitle; the rest are kept for the fold-out.
    genre: tags[0] ?? null,
    tags,
    countryCode: text(r.countrycode),
    region: text(r.state),
    language: text(r.language),
    homepage: httpUrl(r.homepage),
    logoUrl: httpUrl(r.favicon),
    bearers: [{
      kind: "ip",
      url,
      codec: text(r.codec),
      bitrate: typeof r.bitrate === "number" && r.bitrate > 0 ? r.bitrate * 1000 : null,
    }],
    available: r.lastcheckok !== 0,
  };
}

export function createRadioBrowserProvider(opts: {
  /** Radio Browser asks for a "speaking" agent string: an application and a way to reach us. */
  contact: string;
  minIntervalMs?: number;
  fetchImpl?: typeof fetch;
  resolveSrv?: (name: string) => Promise<{ name: string }[]>;
}): StationProvider & { stop(): void; servers(): Promise<string[]> } {
  const doFetch = opts.fetchImpl ?? fetch;
  const resolveSrv = opts.resolveSrv ?? ((n: string) => dnsPromises.resolveSrv(n));
  // Searching is interactive -- someone is waiting -- so this is looser than the two seconds
  // we give MusicBrainz. Radio Browser publishes no hard limit and expects interactive
  // clients; one request a second is still slower than a person can type.
  const limiter = createRateLimiter({ minIntervalMs: opts.minIntervalMs ?? 1000 });
  const userAgent = `Shelf/0.2 ( ${opts.contact} )`;

  let cached: string[] | null = null;

  /**
   * The directory is a pool of mirrors, and their own guidance is to randomise and fail over.
   * Picking the first every time would lean the whole of Shelf's traffic on one volunteer's
   * server.
   */
  async function servers(): Promise<string[]> {
    if (cached !== null) return cached;
    let found: string[] = [];
    try {
      found = (await resolveSrv(SRV_NAME)).map((r) => r.name).filter(allowedHost);
    } catch {
      found = [];
    }
    const list = found.length > 0 ? found : [...FALLBACK_SERVERS];
    // Fisher-Yates, so no mirror is systematically preferred.
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j]!, list[i]!];
    }
    cached = list;
    return list;
  }

  /** Tries each mirror in turn; a mirror that is down is a mirror that is silent. */
  async function get(path: string): Promise<unknown> {
    const pool = await servers();
    let lastError: Error | null = null;

    for (const host of pool) {
      if (!allowedHost(host)) continue;
      await limiter.take();
      try {
        const res = await doFetch(`https://${host}${path}`, {
          headers: { "user-agent": userAgent, accept: "application/json" },
          // Nothing here should redirect. One that does is a mirror behaving oddly, and
          // following it would take us off the allowlist without noticing.
          redirect: "error",
        });
        if (!res.ok) {
          lastError = new Error(`${host} returned HTTP ${res.status}`);
          continue;
        }
        return await res.json();
      } catch (e) {
        lastError = e instanceof Error ? e : new Error(String(e));
      }
    }
    throw lastError ?? new Error("no radio-browser server answered");
  }

  const parseList = (body: unknown): Station[] =>
    (Array.isArray(body) ? (body as RbStation[]) : [])
      .map(toStation)
      .filter((s): s is Station => s !== null);

  return {
    name: "radiobrowser",

    async search(q: StationQuery): Promise<Station[]> {
      const params = new URLSearchParams();
      if (q.name) params.set("name", q.name);
      if (q.countryCode) params.set("countrycode", q.countryCode);
      if (q.tag) params.set("tag", q.tag);
      if (q.language) params.set("language", q.language);
      params.set("limit", String(Math.min(Math.max(q.limit ?? 30, 1), 100)));
      // Their own filter for stations that failed their last check. Better to show fewer
      // stations than to fill a shelf with ones that will not play.
      params.set("hidebroken", "true");
      params.set("order", "votes");
      params.set("reverse", "true");
      return parseList(await get(`/json/stations/search?${params.toString()}`));
    },

    async byId(ref: string): Promise<Station | null> {
      const found = parseList(await get(`/json/stations/byuuid/${encodeURIComponent(ref)}`));
      return found[0] ?? null;
    },

    /**
     * Radio Browser has no out-of-band metadata: what a station is playing arrives in-band as
     * ICY text on the stream itself. Null means "ask the stream", not "nothing is playing".
     */
    async nowPlaying(): Promise<NowPlaying | null> {
      return null;
    },

    /**
     * Counts a play towards the directory's popularity ranking, which is how it stays useful
     * to everyone else. Only ever called when `radio_report_plays` is on -- it says what
     * someone in this house listened to, out loud, to a third party.
     *
     * Not exercised against a live server: doing so would mean turning that setting on and
     * sending a real listening record, which is not a decision to make on someone's behalf
     * to satisfy a test.
     */
    async reportPlay(ref: string): Promise<void> {
      await get(`/json/url/${encodeURIComponent(ref)}`);
    },

    servers,
    stop(): void { limiter.stop(); },
  };
}
