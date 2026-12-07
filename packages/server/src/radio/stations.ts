import type { Database } from "better-sqlite3";
import { readSetting } from "../db/settings.js";
import { isHttpUrl } from "../net/url.js";
import type { Bearer, Station } from "../radioprovider/types.js";

/** A station the listener has kept, with the id we gave it. */
export interface KeptStation extends Station {
  id: number;
  provider: string;
  /** Null when the station has no usable logo, which is common. The shelf draws one instead. */
  artHash: string | null;
  logoPx: number | null;
  labelColours: string | null;
  /** Null for one typed by hand: there is no directory entry to go back to. */
  providerRef: string | null;
  addedAt: string;
  lastPlayedAt: string | null;
}

interface StationRow {
  id: number; provider: string; provider_ref: string | null; name: string;
  genre: string | null; country_code: string | null; logo_url: string | null;
  homepage: string | null; language: string | null; region: string | null; tags: string;
  bearers: string; available: number; added_at: string; last_played_at: string | null;
  art_hash: string | null; logo_px: number | null; label_colours: string | null;
}

/**
 * Only http(s). A station URL is the one place Shelf connects somewhere a person chose rather
 * than somewhere we wrote down (spec §7.6), and that exception is for listening to a stream --
 * not for `file:///etc/passwd` typed into a text box, and not for whatever a stranger put in a
 * community-editable directory either. Checked here, at the point bearers enter the database,
 * so it holds however the station was found.
 */
export { isHttpUrl as isPlayableUrl };

/**
 * A manifest rather than a continuous stream: HLS (`.m3u8`) or DASH (`.mpd`).
 *
 * It matters because a manifest names its segments *relative to its own URL*. Serving one
 * through our proxy silently repoints every segment at this server, where nothing answers --
 * the manifest loads, each segment 404s, and the station goes quiet. So these are handed to
 * the browser exactly as the directory gave them.
 *
 * Nothing is lost by not proxying them: the proxy exists to lift ICY metadata out of a stream,
 * and neither format carries any. DASH is here because it fails identically and the BBC
 * publishes it -- finding that out the same way twice would be careless.
 */
export { isManifest } from "./playlist.js";

/** Drops bearers we would refuse to play. A station with none left is not worth keeping. */
export function playableBearers(bearers: readonly Bearer[]): Bearer[] {
  return bearers.filter((b) => b.kind !== "ip" || isHttpUrl(b.url));
}

/** Our own column, but a half-written row should not take a station off the shelf. */
function parseTags(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function parseBearers(json: string): Bearer[] {
  // Our own column, but a half-written row should grey out one spine rather than take the
  // whole shelf down with it.
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? playableBearers(parsed as Bearer[]) : [];
  } catch {
    return [];
  }
}

const toStation = (r: StationRow): KeptStation => ({
  id: r.id,
  provider: r.provider,
  providerRef: r.provider_ref,
  ref: r.provider_ref ?? String(r.id),
  name: r.name,
  genre: r.genre,
  countryCode: r.country_code,
  region: r.region,
  language: r.language,
  homepage: r.homepage,
  logoUrl: r.logo_url,
  tags: parseTags(r.tags),
  bearers: parseBearers(r.bearers),
  available: r.available !== 0,
  addedAt: r.added_at,
  lastPlayedAt: r.last_played_at,
  artHash: r.art_hash,
  logoPx: r.logo_px,
  labelColours: r.label_colours,
});

export function createStations(db: Database) {
  const selectAll = db.prepare("SELECT * FROM stations ORDER BY name COLLATE NOCASE");
  const selectOne = db.prepare("SELECT * FROM stations WHERE id = ?");
  const selectByRef = db.prepare("SELECT * FROM stations WHERE provider = ? AND provider_ref = ?");

  return {
    list(): KeptStation[] {
      return (selectAll.all() as StationRow[]).map(toStation);
    },

    get(id: number): KeptStation | null {
      const row = selectOne.get(id) as StationRow | undefined;
      return row ? toStation(row) : null;
    },

    /**
     * Keeps a station, or returns the one already kept.
     *
     * Idempotent on purpose: tapping keep twice on the same directory entry is a thing people
     * do, and it should not put two identical spines on the shelf. A station typed by hand has
     * no ref to match on, so those are never deduplicated -- there is nothing to compare.
     */
    keep(provider: string, station: Station, opts: { ref?: string | null } = {}): KeptStation {
      const ref = opts.ref === undefined ? station.ref : opts.ref;
      if (ref !== null) {
        const existing = selectByRef.get(provider, ref) as StationRow | undefined;
        if (existing) return toStation(existing);
      }

      const bearers = playableBearers(station.bearers);
      if (bearers.length === 0) {
        throw new Error(`station "${station.name}" has no playable bearer`);
      }

      const info = db.prepare(`
        INSERT INTO stations (provider, provider_ref, name, genre, country_code, region,
                              language, homepage, logo_url, tags, bearers, available)
        VALUES (@provider, @ref, @name, @genre, @countryCode, @region, @language, @homepage,
                @logoUrl, @tags, @bearers, @available)
      `).run({
        provider,
        ref,
        name: station.name,
        genre: station.genre,
        countryCode: station.countryCode,
        region: station.region,
        language: station.language,
        // Recorded so a person can see where a station came from. Never fetched from here.
        homepage: station.homepage,
        logoUrl: station.logoUrl,
        tags: JSON.stringify(station.tags ?? []),
        bearers: JSON.stringify(bearers),
        available: station.available ? 1 : 0,
      });

      return this.get(Number(info.lastInsertRowid))!;
    },

    /** Taking a station off the shelf. Nothing else references it, so this really does delete. */
    forget(id: number): boolean {
      return db.prepare("DELETE FROM stations WHERE id = ?").run(id).changes > 0;
    },

    /** Records the cached logo, or the fact that there was not a usable one. */
    setArt(id: number, art: { artHash: string | null; logoPx: number | null; labelColours: string | null }): void {
      db.prepare("UPDATE stations SET art_hash = ?, logo_px = ?, label_colours = ? WHERE id = ?")
        .run(art.artHash, art.logoPx, art.labelColours, id);
    },

    markPlayed(id: number): void {
      db.prepare("UPDATE stations SET last_played_at = datetime('now') WHERE id = ?").run(id);
    },

    /**
     * Replaces a station's bearers with a freshly-resolved set -- what the startup health check
     * does when the stored URL has rotted or begun redirecting. The station keeps its id, spine,
     * art and history; only the way to reach it changes. Filtered through `playableBearers` so a
     * refreshed row can never hold a URL we would refuse to play.
     */
    setBearers(id: number, bearers: readonly Bearer[]): void {
      db.prepare("UPDATE stations SET bearers = ?, available = 1 WHERE id = ?")
        .run(JSON.stringify(playableBearers(bearers)), id);
    },

    /** Whether the listener has agreed to tell the directory what they listen to. */
    reportsPlays(): boolean {
      return readSetting(db, "radio_report_plays") === "1";
    },
  };
}
