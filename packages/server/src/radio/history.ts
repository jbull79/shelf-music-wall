import type { Database } from "better-sqlite3";
import { cleanText, parseStreamTitle } from "./icy.js";

/**
 * What a station has played, as far as it has told us.
 *
 * This is the station fold-out's contents -- the nearest a live stream has to a tracklist.
 * It is deliberately a history rather than a schedule: what a station *will* play needs
 * RadioDNS or a Radioplayer licence, neither of which is reachable from a stream URL.
 */

/**
 * How many titles a station keeps.
 *
 * Enough to scroll through an evening, and no more: this is a wall display, not an archive,
 * and the database lives on an SD card that a runaway table would fill up in a week.
 */
export const HISTORY_PER_STATION = 60;

export interface HistoryEntry {
  id: number;
  title: string;
  artist: string | null;
  streamUrl: string | null;
  firstHeard: string;
  lastHeard: string;
}

interface HistoryRow {
  id: number; title: string; artist: string | null; stream_url: string | null;
  first_heard: string; last_heard: string;
}

const toEntry = (r: HistoryRow): HistoryEntry => ({
  id: r.id,
  title: r.title,
  artist: r.artist,
  streamUrl: r.stream_url,
  firstHeard: r.first_heard,
  lastHeard: r.last_heard,
});

export function createStationHistory(db: Database) {
  const newest = db.prepare(
    "SELECT * FROM station_history WHERE station_id = ? ORDER BY id DESC LIMIT 1",
  );

  return {
    /**
     * Records a title a station announced.
     *
     * Stations re-announce the same title constantly -- some on every metadata block, several
     * times a minute. A repeat of what is already playing bumps `last_heard` rather than
     * adding a row, so the panel shows what was played rather than how chatty the encoder is.
     * The same track coming round again later is a new row, which is correct: it was played
     * twice.
     *
     * Returns the entry when it is new, null when it was a repeat -- so a caller knows
     * whether anything actually changed without re-reading.
     */
    record(stationId: number, rawTitle: string, rawStreamUrl?: string | null): HistoryEntry | null {
      // Parsed and cleaned here rather than trusted from the caller. This is the last point
      // before a stranger's text reaches the database, and it is cheap to be sure.
      //
      // Parsing is what makes the comparison below work at all: some stations put an elapsed
      // counter inside StreamTitle, so the raw string differs every thirty seconds while the
      // song does not change.
      const parsed = parseStreamTitle(rawTitle);
      if (parsed === null) return null;
      return this.store(stationId, parsed.title, parsed.artist, cleanText(rawStreamUrl));
    },

    /**
     * Record already-clean fields, for an out-of-band source (BBC RMS) that hands over a split
     * title and artist rather than an ICY string. Same dedupe and trim as `record`; it just
     * skips the ICY parsing there is nothing here to do.
     */
    recordTrack(stationId: number, title: string, artist: string | null): HistoryEntry | null {
      const t = cleanText(title);
      if (t === null) return null;
      return this.store(stationId, t, artist === null ? null : cleanText(artist), null);
    },

    /** The shared write: dedupe against the newest row, insert, trim to the cap. */
    store(stationId: number, title: string, artist: string | null, streamUrl: string | null): HistoryEntry | null {
      const latest = newest.get(stationId) as HistoryRow | undefined;
      if (latest && latest.title === title && latest.artist === artist) {
        db.prepare("UPDATE station_history SET last_heard = datetime('now') WHERE id = ?")
          .run(latest.id);
        return null;
      }

      const info = db.prepare(
        "INSERT INTO station_history (station_id, title, artist, stream_url) VALUES (?, ?, ?, ?)",
      ).run(stationId, title, artist, streamUrl);

      // Trimmed on write. A background sweep would be another thing to schedule and get
      // wrong, and the only moment the table can grow is this one.
      db.prepare(`
        DELETE FROM station_history
        WHERE station_id = ?
          AND id NOT IN (
            SELECT id FROM station_history WHERE station_id = ? ORDER BY id DESC LIMIT ?
          )
      `).run(stationId, stationId, HISTORY_PER_STATION);

      return this.get(Number(info.lastInsertRowid));
    },

    get(id: number): HistoryEntry | null {
      const row = db.prepare("SELECT * FROM station_history WHERE id = ?").get(id) as
        HistoryRow | undefined;
      return row ? toEntry(row) : null;
    },

    /** Newest first, which is the order the fold-out reads in. */
    list(stationId: number, limit = HISTORY_PER_STATION): HistoryEntry[] {
      return (db.prepare(
        "SELECT * FROM station_history WHERE station_id = ? ORDER BY id DESC LIMIT ?",
      ).all(stationId, Math.min(Math.max(limit, 1), HISTORY_PER_STATION)) as HistoryRow[])
        .map(toEntry);
    },

    /** What the station is playing now, as far as it last said. */
    current(stationId: number): HistoryEntry | null {
      const row = newest.get(stationId) as HistoryRow | undefined;
      return row ? toEntry(row) : null;
    },

    clear(stationId: number): number {
      return db.prepare("DELETE FROM station_history WHERE station_id = ?").run(stationId).changes;
    },
  };
}
