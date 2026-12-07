import type { Database } from "better-sqlite3";
import type { createCatalogStore } from "../catalog/store.js";
import type { LibraryProvider } from "../library/types.js";
import { hasWords, type Lyrics } from "./lrc.js";
import type { Lrclib } from "./lrclib.js";

/**
 * Lyrics for a track (optional feature -- SHELF_LYRICS=0 turns it off; docs/lyrics.md says how
 * to remove it). Looked up when a song is played, never in bulk.
 *
 * The owner's rule (2026-09-28): timed lyrics only -- the song's own file if its lyrics are timed,
 * otherwise LRCLIB's timed lyrics, otherwise none (plain text is never shown, and the button does
 * not appear). Every answer is remembered, including "none", so a
 * song is asked about once; "none" is asked again after a month, since LRCLIB grows.
 */
export const ASK_AGAIN_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

interface Row { found: number; synced: number; body: string | null; checked_at: string }

export function createLyrics(deps: {
  db: Database;
  store: Pick<ReturnType<typeof createCatalogStore>, "getTrack" | "getAlbum">;
  library: Pick<LibraryProvider, "lyrics">;
  lrclib: Pick<Lrclib, "find">;
  now?: () => Date;
  log?: (message: string) => void;
}) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((m: string) => console.error(m));
  const inFlight = new Map<string, Promise<Lyrics | null>>();

  const remember = (workId: string, l: Lyrics | null, source: string | null): void => {
    deps.db.prepare(
      `INSERT INTO lyrics (work_id, found, synced, source, body, checked_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (work_id) DO UPDATE SET found = excluded.found, synced = excluded.synced,
         source = excluded.source, body = excluded.body, checked_at = excluded.checked_at`,
    ).run(workId, l ? 1 : 0, l?.synced ? 1 : 0, source, l ? JSON.stringify(l.lines) : null, now().toISOString());
  };

  async function lookUp(workId: string): Promise<Lyrics | null> {
    const track = deps.store.getTrack(workId);
    if (!track) return null;

    let own: Lyrics | null = null;
    if (track.upstreamId && deps.library.lyrics) {
      try { own = await deps.library.lyrics(track.upstreamId); } catch { own = null; }
    }
    if (hasWords(own) && own.synced) { remember(workId, own, "file"); return own; }

    let online: Awaited<ReturnType<Lrclib["find"]>> = null;
    try {
      online = await deps.lrclib.find({
        title: track.title, artist: track.artist,
        album: deps.store.getAlbum(track.albumWorkId)?.title ?? "", durationS: track.durationS,
      });
    } catch (e) {
      // Offline, or LRCLIB is down: not an answer, so nothing is remembered and it is tried
      // again next play.
      log(`lyrics: lrclib lookup failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
    if (hasWords(online)) { remember(workId, online, "lrclib"); return online; }
    remember(workId, null, null);
    return null;
  }

  return {
    /** The lyrics for a track, or null for none. A song is looked up online at most once a month. */
    async forTrack(workId: string): Promise<Lyrics | null> {
      const row = deps.db.prepare("SELECT found, synced, body, checked_at FROM lyrics WHERE work_id = ?")
        .get(workId) as Row | undefined;
      if (row?.found === 1 && row.body) return { synced: row.synced === 1, lines: JSON.parse(row.body) };
      if (row && now().getTime() - Date.parse(row.checked_at) < ASK_AGAIN_AFTER_MS) return null;

      // Two screens asking about the same new song share one lookup.
      const pending = inFlight.get(workId) ?? lookUp(workId).finally(() => inFlight.delete(workId));
      inFlight.set(workId, pending);
      return pending;
    },
  };
}
export type LyricsService = ReturnType<typeof createLyrics>;
