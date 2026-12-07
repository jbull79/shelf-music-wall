import { createRateLimiter } from "../net/rateLimit.js";
import { text } from "./text.js";
import type { NowPlaying, ScheduleEntry } from "./types.js";

/**
 * BBC now-playing from the BBC RMS API.
 *
 * BBC stations stream as HLS manifests, which Shelf hands to the browser without proxying, so
 * they carry no ICY metadata and show no "now playing". RMS (rms.api.bbc.co.uk) is the BBC's
 * own **public, unauthenticated** metadata surface -- the same endpoints its website uses. It
 * is a metadata source, not a directory: it does not implement the full `StationProvider`
 * (no search/byId), only the out-of-band now-playing the interface's `nowPlaying(ref)` was
 * always meant for.
 *
 * This is a deliberate, narrow, metadata-only step. It lifts no stream and circumvents no
 * access control -- distinct from the direct BBC stream access the P7 plan fences off. Only the
 * known BBC service ids below are ever contacted, and only the one host.
 */

const RMS_HOST = "rms.api.bbc.co.uk";

/**
 * The BBC national radio services, by their RMS id.
 *
 * A station only maps to one of these -- an id derived from a bearer URL or homepage is used
 * only when it is in this set, so an odd `bbc_*` token in a URL can never send Shelf off to
 * contact an arbitrary service.
 */
export const BBC_RMS_SERVICE_IDS: ReadonlySet<string> = new Set([
  "bbc_radio_one", "bbc_1xtra", "bbc_radio_two", "bbc_radio_three",
  "bbc_radio_fourfm", "bbc_radio_four_extra", "bbc_radio_five_live",
  "bbc_6music", "bbc_asian_network", "bbc_world_service",
]);

/** Homepage path fragment -> RMS id, for stations whose bearer URL hides the id. */
const HOMEPAGE_MAP: ReadonlyArray<[RegExp, string]> = [
  [/radio1(?![0-9])/, "bbc_radio_one"],
  [/1xtra/, "bbc_1xtra"],
  [/radio2/, "bbc_radio_two"],
  [/radio3/, "bbc_radio_three"],
  [/radio4extra/, "bbc_radio_four_extra"],
  [/radio4/, "bbc_radio_fourfm"],
  [/5live|fivelive/, "bbc_radio_five_live"],
  [/6music/, "bbc_6music"],
  [/asiannetwork/, "bbc_asian_network"],
  [/worldservice/, "bbc_world_service"],
];

/** The station shape this needs -- decoupled from KeptStation so it stays pure and testable. */
export interface IdentifiableStation {
  bearers: { kind: string; url: string }[];
  homepage?: string | null;
}

/**
 * The BBC RMS service id for a station, or null for anything that is not a known BBC service.
 *
 * Resolved from a *stable* identity rather than assuming a particular URL shape: the `bbc_*`
 * token wherever it appears in an ip-bearer URL, then the homepage as a fallback. Null unless
 * the result is a known service (BBC_RMS_SERVICE_IDS), so only BBC stations are ever polled.
 */
export function bbcRmsServiceId(station: IdentifiableStation): string | null {
  for (const b of station.bearers) {
    if (b.kind !== "ip") continue;
    const m = /\b(bbc_[a-z0-9]+(?:_[a-z0-9]+)*)\b/.exec(b.url);
    if (m && BBC_RMS_SERVICE_IDS.has(m[1]!)) return m[1]!;
  }
  const home = (station.homepage ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const [re, id] of HOMEPAGE_MAP) if (re.test(home)) return id;
  return null;
}

interface RmsSegment {
  segment_type?: string;
  titles?: { primary?: unknown; secondary?: unknown };
  image_url?: unknown;
}

interface RmsBroadcast {
  start?: unknown;
  end?: unknown;
  titles?: { primary?: unknown; secondary?: unknown };
}

/** How long a day's schedule is held before RMS is asked again. It changes slowly. */
const SCHEDULE_TTL_MS = 30 * 60_000;

/** BBC image recipe: the templated URL carries a `{recipe}` placeholder for the size. */
const ART_RECIPE = "320x320";
const ICHEF_HOST = "ichef.bbci.co.uk";

function resolveImage(v: unknown): string | null {
  if (typeof v !== "string" || v === "") return null;
  const url = v.replace("{recipe}", ART_RECIPE);
  try {
    const u = new URL(url);
    // Only the BBC image CDN, https only -- the same host discipline as everything else here.
    if (u.protocol !== "https:" || u.host !== ICHEF_HOST) return null;
    return url;
  } catch {
    return null;
  }
}

export function createBbcRms(opts: {
  contact: string;
  minIntervalMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): {
  readonly name: string;
  nowPlaying(serviceId: string): Promise<NowPlaying | null>;
  schedule(serviceId: string): Promise<ScheduleEntry[]>;
  stop(): void;
} {
  const doFetch = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  // One request per station poll; RMS publishes no hard limit, and the poll interval is already
  // ~20s, so this only serialises the rare burst.
  const limiter = createRateLimiter({ minIntervalMs: opts.minIntervalMs ?? 1000 });
  const userAgent = `Shelf/0.2 ( ${opts.contact} )`;
  const headers = { "user-agent": userAgent, accept: "application/json" };
  // A day's schedule per service, so the fold-out does not refetch on every open.
  const scheduleCache = new Map<string, { at: number; entries: ScheduleEntry[] }>();

  return {
    name: "bbc-rms",

    async nowPlaying(serviceId: string): Promise<NowPlaying | null> {
      // Belt and braces: never build a URL from an id that is not a known service.
      if (!BBC_RMS_SERVICE_IDS.has(serviceId)) return null;
      await limiter.take();

      let body: unknown;
      try {
        const res = await doFetch(
          `https://${RMS_HOST}/v2/services/${serviceId}/segments/latest`,
          { headers, redirect: "error" },
        );
        // A 404 (unknown id) or any non-200 is "ask the stream", not an error to throw.
        if (!res.ok) return null;
        body = await res.json();
      } catch {
        return null;
      }

      const data = (body as { data?: RmsSegment[] } | null)?.data;
      if (!Array.isArray(data)) return null;
      // Newest first. Take the most recent *music* segment; speech ("The News") has no track.
      const seg = data.find((s) => s?.segment_type === "music");
      if (!seg) return null;

      // RMS puts the artist in `primary` and the track in `secondary`.
      const artist = text(seg.titles?.primary);
      const title = text(seg.titles?.secondary);
      if (title === null) return null;
      return { title, artist, imageUrl: resolveImage(seg.image_url) };
    },

    async schedule(serviceId: string): Promise<ScheduleEntry[]> {
      // Same allowlist discipline as nowPlaying: only known BBC services are ever requested.
      if (!BBC_RMS_SERVICE_IDS.has(serviceId)) return [];
      const cached = scheduleCache.get(serviceId);
      if (cached && now() - cached.at < SCHEDULE_TTL_MS) return cached.entries;

      await limiter.take();
      let body: unknown;
      try {
        const res = await doFetch(
          `https://${RMS_HOST}/v2/experience/inline/schedules/${serviceId}`,
          { headers, redirect: "error" },
        );
        // A schedule that cannot be fetched is an empty fold-out, never an error to throw. Keep
        // any still-valid cache rather than replacing it with nothing.
        if (!res.ok) return cached?.entries ?? [];
        body = await res.json();
      } catch {
        return cached?.entries ?? [];
      }

      // The inline experience wraps the broadcasts in a single display module: data[0].data.
      const module = (body as { data?: { data?: RmsBroadcast[] }[] } | null)?.data?.[0];
      const items = Array.isArray(module?.data) ? module.data : [];
      const entries: ScheduleEntry[] = [];
      for (const b of items) {
        const start = text(b?.start);
        const end = text(b?.end);
        const title = text(b?.titles?.primary);
        // A programme with no time or no name is not something the fold-out can place; skip it.
        if (start === null || end === null || title === null) continue;
        entries.push({ start, end, title, subtitle: text(b?.titles?.secondary) });
      }
      scheduleCache.set(serviceId, { at: now(), entries });
      return entries;
    },

    stop() { limiter.stop(); },
  };
}
