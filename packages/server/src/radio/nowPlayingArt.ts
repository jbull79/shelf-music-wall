import { createHash } from "node:crypto";
import { fetchStationLogo, type FetchedLogo } from "./logo.js";

/**
 * In-memory now-playing artwork -- one image per playing station.
 *
 * BBC RMS gives a per-track image URL on ichef.bbci.co.uk. Pointing an `<img>` at it would
 * beacon the house IP to the BBC on every song -- the exact tracking that `logo.ts` exists to
 * prevent. So the server fetches the bytes and serves them from its own route; the browser only
 * ever sees `/api/radio/nowplaying-art/<id>`.
 *
 * Not the disk art cache and not persisted: this changes every few minutes and is meaningless
 * once the station stops. One buffer per station, replaced when the track's image changes, and
 * dropped when it stops playing.
 */
export interface NowPlayingArt {
  /**
   * Refresh a station's art from a resolved (already host-validated) image URL. Returns the
   * proxy path to broadcast as `liveArt`, or null when there is no usable image. The same URL
   * coming round again keeps the held buffer and path -- no refetch.
   */
  refresh(stationId: number, imageUrl: string | null): Promise<string | null>;
  /** The held bytes for a station, for the proxy route to serve. */
  get(stationId: number): FetchedLogo | null;
  /** Drop a station's art -- when it stops playing, or when its image goes away. */
  clear(stationId: number): void;
}

/** Versioned so a browser cache-busts at a track boundary; the token changes with the image. */
const artPath = (stationId: number, token: string): string =>
  `/api/radio/nowplaying-art/${stationId}?v=${token}`;

export function createNowPlayingArt(
  opts: { fetchLogo?: typeof fetchStationLogo } = {},
): NowPlayingArt {
  // Reuses the logo fetcher: the same host-assert, content-type check and size cap that guard
  // every other stranger's image on this side.
  const fetchLogo = opts.fetchLogo ?? fetchStationLogo;
  const held = new Map<number, { url: string; token: string; logo: FetchedLogo }>();

  return {
    async refresh(stationId, imageUrl) {
      if (imageUrl === null) {
        held.delete(stationId);
        return null;
      }
      const existing = held.get(stationId);
      if (existing && existing.url === imageUrl) return artPath(stationId, existing.token);

      const logo = await fetchLogo(imageUrl);
      if (logo === null) {
        // A failed fetch drops any stale image rather than leaving the previous track's art up.
        held.delete(stationId);
        return null;
      }
      const token = createHash("sha1").update(imageUrl).digest("hex").slice(0, 12);
      held.set(stationId, { url: imageUrl, token, logo });
      return artPath(stationId, token);
    },

    get(stationId) {
      return held.get(stationId)?.logo ?? null;
    },

    clear(stationId) {
      held.delete(stationId);
    },
  };
}
