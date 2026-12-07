import type { PlayerState } from "./api.js";
import { api } from "./api.js";

export function coverUrl(workId: string, size: "small" | "large", artHash: string | null = null): string {
  return api.coverUrl(workId, size, artHash);
}

const STATION = "station:";

/** What to show for the playing thing: a station's per-song art, its logo, or the album cover. */
export function nowPlayingArt(p: Pick<PlayerState, "current" | "liveArt">): string | null {
  const c = p.current;
  if (!c) return null;
  if (c.workId.startsWith(STATION)) return p.liveArt ?? coverUrl(`st:${c.workId.slice(STATION.length)}`, "large");
  return c.albumWorkId ? coverUrl(c.albumWorkId, "large") : null;
}
