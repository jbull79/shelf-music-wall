import { albumVariants, artistVariants } from "./naming.js";
import { scoreMatch } from "./score.js";
import { createRateLimiter } from "../net/rateLimit.js";
import type { ArtCandidate, ArtProvider, LookupQuery } from "./types.js";
import { normaliseTitle } from "../catalog/workId.js";

const MB = "https://musicbrainz.org/ws/2";
const CAA = "https://coverartarchive.org";

/**
 * Only these hosts, ever. The wall is LAN-only by design (spec §7.6); these two are the
 * whole of its outbound surface, and a redirect anywhere else is refused rather than followed.
 * archive.org is included because the Cover Art Archive redirects its images there.
 */
const ALLOWED_HOSTS = new Set([
  "musicbrainz.org",
  "coverartarchive.org",
  "ia800000.us.archive.org",
  "archive.org",
]);

const allowed = (url: string): boolean => {
  try {
    const host = new URL(url).hostname;
    return ALLOWED_HOSTS.has(host) || host.endsWith(".archive.org");
  } catch {
    return false;
  }
};

/**
 * Above this we are willing to replace someone's existing artwork. Deliberately high: a
 * cover that is small but right beats one that is large and wrong, and the person cannot
 * easily tell the difference from across a room -- they just end up with the wrong sleeve on
 * their wall and no idea why.
 */
export const CONFIDENT = 0.9;

/**
 * An album holding only some of a release's songs (The owner's Queen "Greatest Hits", 9 of 17,
 * 2026-11-27): no count agrees, but songs that each sit at their own number on one release say
 * which release it is. At least this many songs, so a pair of hits at 1 and 2 proves nothing;
 * and at most this many song lists read, each a request to MusicBrainz.
 */
const PARTIAL_MIN_SONGS = 3;
const PARTIAL_MAX_LISTS = 5;
/** Sure, but below a count that agrees too. */
const PARTIAL_SCORE = 0.95;

const UNITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const UNIT_ORDS = ["zeroth", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
  "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const TEN_ORDS = ["", "", "twentieth", "thirtieth", "fortieth", "fiftieth", "sixtieth", "seventieth", "eightieth", "ninetieth"];
const suffix = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");

/** A whole word that names a number, as digits: "four" → 4, "fourth" → "4th"; else null. */
function wordNumber(w: string): { n: number; ord: boolean } | null {
  let i = UNITS.indexOf(w); if (i >= 0) return { n: i, ord: false };
  i = UNIT_ORDS.indexOf(w); if (i >= 0) return { n: i, ord: true };
  i = TENS.indexOf(w); if (i >= 2) return { n: i * 10, ord: false };
  i = TEN_ORDS.indexOf(w); if (i >= 2) return { n: i * 10, ord: true };
  return null;
}

/** A normalised title with numbers written as words put as digits ("twenty first" → "21st"). */
function numbersAsDigits(title: string): string {
  const out: string[] = [];
  const words = normaliseTitle(title).split(" ");
  for (let k = 0; k < words.length; k++) {
    const a = wordNumber(words[k]!);
    if (!a) { out.push(words[k]!); continue; }
    let { n, ord } = a;
    const b = !ord && n >= 20 && n % 10 === 0 && k + 1 < words.length ? wordNumber(words[k + 1]!) : null;
    if (b && b.n >= 1 && b.n <= 9) { n += b.n; ord = b.ord; k++; }
    out.push(ord ? `${n}${suffix(n)}` : String(n));
  }
  return out.join(" ");
}

/**
 * Whether two song titles are the same song, for matching songs to their numbers on a release:
 * the same once normalised, a number written as a word counting as its digits (Dylan's
 * "Positively Fourth Street" against the release's "4th", 2026-11-29).
 */
export function sameSongTitle(a: string, b: string): boolean {
  return numbersAsDigits(a) === numbersAsDigits(b);
}

interface MbRelease {
  id?: string;
  title?: string;
  "artist-credit"?: { name?: string; artist?: { name?: string } }[];
  "track-count"?: number;
  media?: { "track-count"?: number }[];
}

/** One song of a release as MusicBrainz lists it. */
/** A release's song: its place, its title, and its length in whole seconds when MusicBrainz knows it. */
export interface TrackListEntry { disc: number; position: number; title: string; lengthS?: number }

export function createMusicBrainzProvider(opts: {
  /** Required by MusicBrainz: an application, a version, and a way to reach whoever runs it. */
  contact: string;
  minIntervalMs?: number;
  fetchImpl?: typeof fetch;
}): ArtProvider & { stop(): void; trackList(releaseId: string): Promise<TrackListEntry[]> } {
  const doFetch = opts.fetchImpl ?? fetch;
  const limiter = createRateLimiter({ minIntervalMs: opts.minIntervalMs ?? 2000 });
  const userAgent = `Shelf/0.2 ( ${opts.contact} )`;

  /**
   * Backoff for a service that is busy rather than broken.
   *
   * MusicBrainz answers "The MusicBrainz web server is currently busy" with a 503 under load,
   * routinely and through no fault of the caller. Treating that as a failure would leave most
   * of a library unimproved on a bad afternoon. 429 is the rate-limit answer and is handled
   * the same way -- with our own floor, because their Retry-After is often 0 and taking that
   * literally would hammer a server that has just said it is struggling.
   */
  const RETRY_DELAYS_MS = [3000, 9000, 27000];

  async function get(url: string, accept: string): Promise<Response> {
    if (!allowed(url)) throw new Error(`refusing to fetch a host outside the allowlist: ${url}`);

    for (let attempt = 0; ; attempt++) {
      await limiter.take();
      const res = await doFetch(url, {
        headers: { "user-agent": userAgent, accept },
        // Redirects are followed by fetch, and the Cover Art Archive relies on them -- so the
        // response URL is checked against the allowlist again after the fact.
        redirect: "follow",
      });

      const busy = res.status === 503 || res.status === 429;
      if (!busy || attempt >= RETRY_DELAYS_MS.length) return res;

      const askedFor = Number(res.headers.get("retry-after") ?? 0) * 1000;
      const delay = Math.max(RETRY_DELAYS_MS[attempt]!, askedFor);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  /**
   * When no release is sure by its count: the first whose song list has each of the album's
   * songs at its own disc and number, put first and made sure. Null: none read fits, or there
   * is nothing to read by (too few songs, an unnumbered one, one disc of a set).
   */
  async function partialMatch(q: LookupQuery, found: ArtCandidate[]): Promise<ArtCandidate[] | null> {
    const songs = q.songs ?? [];
    if (q.disc != null || songs.length < PARTIAL_MIN_SONGS || songs.some((s) => !s.track || s.track < 1)) return null;
    if (found.length === 0 || found[0]!.score >= CONFIDENT) return null;
    const bigger = found.filter((c) => c.trackCount === null || c.trackCount > songs.length).slice(0, PARTIAL_MAX_LISTS);
    // every release that fits, not just the first: one may have no sleeve uploaded (Dylan, 2026-11-29)
    const fits = new Set<string>();
    for (const c of bigger) {
      const list = await trackList(c.id);
      const at = new Map(list.map((e) => [`${e.disc}:${e.position}`, e.title]));
      if (songs.every((s) => { const t = at.get(`${s.disc ?? 1}:${s.track}`); return t !== undefined && sameSongTitle(t, s.title); })) fits.add(c.id);
    }
    if (fits.size === 0) return null;
    return [...found.filter((c) => fits.has(c.id)).map((c) => ({ ...c, score: PARTIAL_SCORE })), ...found.filter((c) => !fits.has(c.id))];
  }

  /**
   * A release's songs, disc by disc: what the Library check places unnumbered discs and songs
   * by when the files cannot say (catalog/trackList.ts), and what an album holding only some of
   * a release's songs is matched by. Through the same limiter and allowlist as the artwork lookup.
   */
  async function trackList(releaseId: string): Promise<TrackListEntry[]> {
    const res = await get(`${MB}/release/${encodeURIComponent(releaseId)}?inc=recordings&fmt=json`, "application/json");
    if (!res.ok) throw new Error(`musicbrainz release returned HTTP ${res.status}`);
    const body = (await res.json()) as { media?: { position?: number; tracks?: { position?: number; title?: string; length?: number | null }[] }[] };
    return (body.media ?? []).flatMap((m, i) => (m.tracks ?? [])
      .filter((t) => typeof t.title === "string" && typeof t.position === "number")
      .map((t) => ({ disc: m.position ?? i + 1, position: t.position!, title: t.title!,
        ...(typeof t.length === "number" ? { lengthS: Math.round(t.length / 1000) } : {}) })));
  }

  return {
    name: "musicbrainz",

    async findCandidates(q): Promise<ArtCandidate[]> {
      // An album that already carries a release id needs no searching and no scoring: the
      // tagger already told us which release this is.
      if (q.mbid) {
        return [{
          id: q.mbid, title: q.album, artist: q.artist, trackCount: q.trackCount ?? null, score: 1,
        }];
      }

      // Searched under the form a catalogue is likely to hold, not the one the tags use.
      const artist = artistVariants(q.artist).at(-1) ?? q.artist;
      const album = albumVariants(q.album)[0] ?? q.album;
      const query = `release:"${album.replace(/"/g, "")}" AND artist:"${artist.replace(/"/g, "")}"`;
      const url = `${MB}/release?query=${encodeURIComponent(query)}&fmt=json&limit=8`;
      const res = await get(url, "application/json");
      if (!res.ok) throw new Error(`musicbrainz search returned HTTP ${res.status}`);

      const body = (await res.json()) as { releases?: MbRelease[] };
      const releases = body.releases ?? [];

      const found = releases
        .map((r): ArtCandidate | null => {
          const mbid = r.id;
          const title = r.title;
          const artist = r["artist-credit"]?.[0]?.name ?? r["artist-credit"]?.[0]?.artist?.name;
          if (!mbid || !title || !artist) return null;
          const trackCount = r["track-count"]
            ?? r.media?.reduce((n, m) => n + (m["track-count"] ?? 0), 0)
            ?? null;
          const discTrackCounts = r.media?.map((m) => m["track-count"] ?? 0) ?? null;
          const got = { artist, title, trackCount: trackCount || null, discTrackCounts };
          return { id: mbid, ...got, score: scoreMatch(q, got) };
        })
        .filter((c): c is ArtCandidate => c !== null && c.score > 0)
        .sort((a, b) => b.score - a.score);
      return await partialMatch(q, found) ?? found;
    },

    async fetchArt(id: string): Promise<Buffer | null> {
      const res = await get(`${CAA}/release/${encodeURIComponent(id)}/front`, "image/*");
      // 404 is the ordinary answer for a release nobody has uploaded a sleeve for.
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`cover art archive returned HTTP ${res.status}`);
      // An empty response URL means no redirect was observed, not a redirect somewhere
      // unknown -- and the URL we asked for was checked before the request went out.
      if (res.url !== "" && !allowed(res.url)) {
        throw new Error(`cover art redirected outside the allowlist: ${res.url}`);
      }

      const type = res.headers.get("content-type") ?? "";
      // Remote bytes are untrusted input. The content type is checked here and the pixels are
      // re-encoded through sharp downstream, so a mislabelled or malicious file cannot reach
      // the disk cache as-is.
      if (!type.startsWith("image/")) throw new Error(`cover art returned ${type || "no content type"}`);
      return Buffer.from(await res.arrayBuffer());
    },

    trackList,

    stop(): void { limiter.stop(); },
  };
}
