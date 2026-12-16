import type { Lyrics } from "../lyrics/lrc.js";
import { createHash, randomBytes } from "node:crypto";
import type { LibraryHealth, LibraryProvider, UpstreamAlbum, UpstreamTrack } from "./types.js";

const API_VERSION = "1.16.1";
// Navidrome makes a player per client name the first time it hears one, and keeps "report real
// path" on the player. "spine" was heard before real paths mattered and reports paths made up
// from the tags; "shelf" is a new player, made with ND_SUBSONIC_DEFAULTREPORTREALPATH, so the
// Library check sees the real folders and file names (2026-10-23).
const CLIENT = "shelf";
const DEFAULT_PAGE = 500;

interface SubsonicEnvelope {
  "subsonic-response": {
    status: "ok" | "failed";
    error?: { code: number; message: string };
    albumList2?: { album?: RawAlbum[] };
    album?: RawAlbum & { song?: RawSong[] };
  };
}
interface RawAlbum {
  id: string; name: string; artist?: string; year?: number;
  songCount?: number; duration?: number; coverArt?: string; musicBrainzId?: string;
  genre?: string; genres?: { name: string }[]; created?: string;
}
interface RawSong {
  id: string; title: string; artist?: string; discNumber?: number; track?: number;
  duration?: number; path?: string; suffix?: string; samplingRate?: number;
  bitDepth?: number; bitRate?: number; musicBrainzId?: string;
}

// Real Navidrome libraries return "musicBrainzId": "" for untagged content, not an
// absent field. The declared type is `string | null`, where null means "no mbid" —
// an empty (or whitespace-only) string is a lie a caller checking `!== null` would
// act on, so normalise it here, at the boundary, once.
function normalizeMbid(mbid: string | undefined): string | null {
  const trimmed = mbid?.trim();
  return trimmed ? trimmed : null;
}

function mapAlbum(a: RawAlbum): UpstreamAlbum {
  return {
    upstreamId: a.id,
    mbid: normalizeMbid(a.musicBrainzId),
    albumArtist: a.artist ?? "Unknown Artist",
    title: a.name,
    year: a.year ?? null,
    trackCount: a.songCount ?? 0,
    durationS: a.duration ?? 0,
    coverArtId: a.coverArt ?? null,
    // OpenSubsonic lists every genre in `genres`; `genre` alone may join several into one string.
    genre: a.genres?.[0]?.name?.trim() || a.genre?.trim() || null,
    addedAt: a.created ?? null,
  };
}

function mapSong(s: RawSong): UpstreamTrack {
  return {
    upstreamId: s.id,
    mbid: normalizeMbid(s.musicBrainzId),
    title: s.title,
    artist: s.artist ?? "Unknown Artist",
    disc: s.discNumber ?? 1,
    track: s.track ?? 0,
    durationS: s.duration ?? 0,
    path: s.path ?? null,
    format: s.suffix ?? null,
    samplerate: s.samplingRate ?? null,
    bitDepth: s.bitDepth ?? null,
    bitRate: s.bitRate ?? null,
  };
}

export function createNavidromeProvider(opts: {
  baseUrl: string; user: string; password: string; fetchImpl?: typeof fetch;
  /** Internal: override the getAlbumList2 page size. Defaults to DEFAULT_PAGE; exists so
   * pagination-boundary behaviour is reachable in tests without a 500-album fixture. */
  pageSize?: number;
}): LibraryProvider {
  const doFetch = opts.fetchImpl ?? fetch;
  const base = opts.baseUrl.replace(/\/+$/, "");
  const PAGE = opts.pageSize ?? DEFAULT_PAGE;

  /**
   * Subsonic auth: t = md5(password + salt), salt sent alongside. Dictated by the
   * protocol Navidrome implements, and only ever used container-to-container on the LAN.
   * The raw password is never placed in a URL.
   */
  function authParams(): URLSearchParams {
    const salt = randomBytes(8).toString("hex");
    const token = createHash("md5").update(opts.password + salt).digest("hex");
    return new URLSearchParams({ u: opts.user, t: token, s: salt, v: API_VERSION, c: CLIENT, f: "json" });
  }

  function url(view: string, params: Record<string, string | number> = {}): string {
    const q = authParams();
    for (const [k, v] of Object.entries(params)) q.set(k, String(v));
    return `${base}/rest/${view}.view?${q.toString()}`;
  }

  async function call(view: string, params: Record<string, string | number> = {}) {
    const res = await doFetch(url(view, params));
    if (!res.ok) throw new Error(`navidrome ${view} returned HTTP ${res.status}`);
    const body = (await res.json()) as SubsonicEnvelope;
    const env = body["subsonic-response"];
    if (!env) throw new Error(`navidrome ${view} returned an unrecognised body`);
    if (env.status === "failed") {
      throw new Error(`navidrome ${view} failed: ${env.error?.message ?? "unknown error"}`);
    }
    return env;
  }

  return {
    async *listAlbums(): AsyncIterable<UpstreamAlbum> {
      for (let offset = 0; ; offset += PAGE) {
        const env = await call("getAlbumList2", {
          type: "alphabeticalByArtist", size: PAGE, offset,
        });
        const page = env.albumList2?.album ?? [];
        for (const a of page) yield mapAlbum(a);
        if (page.length < PAGE) return;
      }
    },

    async getAlbum(upstreamId: string) {
      const env = await call("getAlbum", { id: upstreamId });
      const raw = env.album;
      if (!raw) throw new Error(`navidrome getAlbum returned no album for ${upstreamId}`);
      return { album: mapAlbum(raw), tracks: (raw.song ?? []).map(mapSong) };
    },

    streamUrl(upstreamId: string): string {
      return url("stream", { id: upstreamId });
    },

    artUrl(coverArtId: string, size: number): string {
      return url("getCoverArt", { id: coverArtId, size });
    },

    async fetchArt(coverArtId: string, size: number): Promise<Buffer> {
      const res = await doFetch(url("getCoverArt", { id: coverArtId, size }));
      if (!res.ok) throw new Error(`navidrome getCoverArt returned HTTP ${res.status}`);
      // getCoverArt returns binary on success but, unlike every other endpoint, HTTP 200
      // with a JSON failure envelope on failure (e.g. a bad coverArtId) — the normal
      // failure mode here. Content-type is the discriminator: only a JSON response body
      // is parsed as an envelope; anything else (including a missing/unrecognised
      // content-type) is treated as the image bytes it's supposed to be, so a successful
      // image body is never parsed as JSON.
      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.toLowerCase().includes("json")) {
        const body = (await res.json()) as SubsonicEnvelope;
        const message = body["subsonic-response"]?.error?.message ?? "unknown error";
        throw new Error(`navidrome getCoverArt failed: ${message}`);
      }
      return Buffer.from(await res.arrayBuffer());
    },

    /**
     * Subsonic's getScanStatus. Reports the count of items indexed so far, which is the only
     * honest progress available: the index does not know its own total until it finishes, so
     * this is a counter, never a percentage.
     */
    /** Subsonic's own rescan trigger. Fire and forget: progress comes from scanStatus. */
    /** OpenSubsonic songLyrics: timed lyrics preferred over plain. Used by the lyrics feature. */
    async lyrics(upstreamId: string): Promise<Lyrics | null> {
      const env = await call("getLyricsBySongId", { id: upstreamId });
      const list = ((env as { lyricsList?: { structuredLyrics?: {
        synced?: boolean; offset?: number; line?: { start?: number; value?: string }[];
      }[] } }).lyricsList?.structuredLyrics ?? []).filter((l) => (l.line ?? []).some((x) => (x.value ?? "").trim() !== ""));
      const best = list.find((l) => l.synced) ?? list[0];
      if (!best) return null;
      const offsetS = (best.offset ?? 0) / 1000;
      return {
        synced: best.synced === true,
        lines: (best.line ?? []).map((x) => ({
          t: best.synced && typeof x.start === "number" ? Math.max(0, x.start / 1000 + offsetS) : null,
          text: (x.value ?? "").trim(),
        })),
      };
    },

    async startScan(): Promise<void> {
      await call("startScan", {});
    },

    async scanStatus(): Promise<{ scanning: boolean; count: number | null }> {
      try {
        const body = await call("getScanStatus", {});
        const status = (body as { scanStatus?: { scanning?: boolean; count?: number } }).scanStatus;
        return {
          scanning: status?.scanning === true,
          count: typeof status?.count === "number" ? status.count : null,
        };
      } catch {
        // An index that cannot be reached is not an index that is scanning.
        return { scanning: false, count: null };
      }
    },

    async health(): Promise<LibraryHealth> {
      try {
        await call("ping");
        return { ok: true };
      } catch (e) {
        return { ok: false, detail: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
