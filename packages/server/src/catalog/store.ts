import type { Database } from "better-sqlite3";
import { foldWords, registerSearchSql } from "./searchText.js";

/** A song hit carries its album's title and art so the results row has context without a lookup. */
export type SearchSong = CatalogTrack & { albumTitle: string; albumArtHash: string | null };
/** A most-played song: a search song plus how many times it has been played. */
export type TopPlayedTrack = SearchSong & { playCount: number };
export interface SearchResults {
  albums: CatalogAlbum[];
  songs: SearchSong[];
  artists: { name: string; albumCount: number }[];
}

export interface CatalogAlbum {
  workId: string; albumArtist: string; title: string; year: number | null;
  trackCount: number; durationS: number; upstreamId: string | null;
  artHash: string | null; sourceId: number | null; missingSince: string | null;
  hiddenAt: string | null;
  /**
   * Which colour the spine label needs, per theme, as stored JSON. Null until an art pass
   * has decided; callers treat null as "light". Not written by upsertAlbum -- art decides
   * it, and a resync must not wipe the answer.
   */
  labelColours?: string | null;
  /** Shorter side of the album's real artwork, before resizing. Null until measured. */
  artPx?: number | null;
  /** 'library', or 'remote:<provider>:<id>' when P4a replaced it. Null before either. */
  artSource?: string | null;
  artUpgradedAt?: string | null;
  /** A person has ruled on this album's artwork. The upgrade job must not touch it again. */
  artLocked?: boolean;
  /** The person's override for what the artwork upgrade searches as. Null = automatic. */
  artLookupArtist?: string | null;
  artLookupTitle?: string | null;
  artLookupDisc?: number | null;
  /** What a replacement was matched as, e.g. "Various Artists — Now 55, disc 2". */
  artMatchedAs?: string | null;
  /** When the artwork upgrade last really looked this album up. Null: never. */
  artCheckedAt?: string | null;
  /** MusicBrainz release id, when the provider has one. Optional: defaults to null. */
  mbid?: string | null;
  /** Optional: defaults to 1 (the schema's own default for a single-disc album). */
  discCount?: number;
  /** The album's first genre, from the index. Optional: defaults to null. */
  genre?: string | null;
  /**
   * When the album arrived: the index's own date when it has one, else when the catalog first
   * saw it. Optional on upsert: null keeps the date already held.
   */
  addedAt?: string | null;
}

/** What sync provides. hiddenAt is omitted on purpose: upsert never sets it, so a
 * re-sync of a present file cannot undo a person's decision to hide it. */
export type UpsertAlbum = Omit<CatalogAlbum, "hiddenAt">;
export type UpsertTrack = Omit<CatalogTrack, "hiddenAt">;

export interface CatalogTrack {
  workId: string; albumWorkId: string; title: string; artist: string;
  disc: number; track: number; durationS: number; upstreamId: string | null;
  missingSince: string | null;
  hiddenAt: string | null;
  /** The following all come straight from the provider. Optional: default to null. */
  mbid?: string | null;
  path?: string | null;
  format?: string | null;
  samplerate?: number | null;
  bitDepth?: number | null;
  /** kbps, from the library: which of two copies of a song is the better. */
  bitRate?: number | null;
  sourceId?: number | null;
}

interface AlbumRow {
  work_id: string; album_artist: string; title: string; year: number | null;
  track_count: number; duration_s: number; upstream_id: string | null;
  art_hash: string | null; source_id: number | null; missing_since: string | null;
  hidden_at: string | null;
  mbid: string | null; disc_count: number; label_colours: string | null; art_px: number | null;
  art_source: string | null; art_upgraded_at: string | null; art_locked: number;
  art_lookup_artist: string | null; art_lookup_title: string | null; art_lookup_disc: number | null;
  art_matched_as: string | null;
  genre: string | null; added_at: string | null; art_checked_at: string | null;
}
interface TrackRow {
  work_id: string; album_work_id: string; title: string; artist: string;
  disc_no: number; track_no: number; duration_s: number; upstream_id: string | null;
  missing_since: string | null; hidden_at: string | null;
  mbid: string | null; path: string | null; format: string | null;
  samplerate: number | null; bit_depth: number | null; bit_rate: number | null; source_id: number | null;
}

const toAlbum = (r: AlbumRow): CatalogAlbum => ({
  workId: r.work_id, albumArtist: r.album_artist, title: r.title, year: r.year,
  trackCount: r.track_count, durationS: r.duration_s, upstreamId: r.upstream_id,
  artHash: r.art_hash, sourceId: r.source_id, missingSince: r.missing_since,
  hiddenAt: r.hidden_at,
  mbid: r.mbid, discCount: r.disc_count, labelColours: r.label_colours, artPx: r.art_px,
  artSource: r.art_source, artUpgradedAt: r.art_upgraded_at, artLocked: r.art_locked === 1,
  artLookupArtist: r.art_lookup_artist, artLookupTitle: r.art_lookup_title,
  artLookupDisc: r.art_lookup_disc, artMatchedAs: r.art_matched_as,
  genre: r.genre, addedAt: r.added_at, artCheckedAt: r.art_checked_at,
});

const toTrack = (r: TrackRow): CatalogTrack => ({
  workId: r.work_id, albumWorkId: r.album_work_id, title: r.title, artist: r.artist,
  disc: r.disc_no, track: r.track_no, durationS: r.duration_s,
  upstreamId: r.upstream_id, missingSince: r.missing_since, hiddenAt: r.hidden_at,
  mbid: r.mbid, path: r.path, format: r.format,
  samplerate: r.samplerate, bitDepth: r.bit_depth, bitRate: r.bit_rate, sourceId: r.source_id,
});

/** A track row joined to its album's title and art hash -- the shape every song list selects. */
type SongRow = TrackRow & { album_title: string; album_art_hash: string | null };

const toSearchSong = (r: SongRow): SearchSong => ({
  ...toTrack(r), albumTitle: r.album_title, albumArtHash: r.album_art_hash,
});

export function createCatalogStore(db: Database) {
  // `search` matches `fold(col) LIKE ?`, so the folding function must exist on this connection.
  // Registered here in the catalog layer -- the db module stays a bare connection.
  registerSearchSql(db);

  const insAlbum = db.prepare(`
    INSERT INTO albums (work_id, album_artist, title, year, track_count, duration_s,
                        upstream_id, art_hash, source_id, missing_since, mbid, disc_count,
                        genre, added_at)
    VALUES (@workId, @albumArtist, @title, @year, @trackCount, @durationS,
            @upstreamId, @artHash, @sourceId, @missingSince, @mbid, @discCount,
            @genre, COALESCE(@addedAt, datetime('now')))
    ON CONFLICT(work_id) DO UPDATE SET
      album_artist = excluded.album_artist, title = excluded.title, year = excluded.year,
      track_count = excluded.track_count, duration_s = excluded.duration_s,
      upstream_id = excluded.upstream_id, source_id = excluded.source_id,
      art_hash = COALESCE(excluded.art_hash, albums.art_hash),
      missing_since = excluded.missing_since,
      mbid = excluded.mbid, disc_count = excluded.disc_count,
      genre = excluded.genre,
      added_at = COALESCE(@addedAt, albums.added_at),
      updated_at = datetime('now')`);

  const insTrack = db.prepare(`
    INSERT INTO tracks (work_id, album_work_id, title, artist, disc_no, track_no,
                        duration_s, upstream_id, missing_since,
                        mbid, path, format, samplerate, bit_depth, bit_rate, source_id)
    VALUES (@workId, @albumWorkId, @title, @artist, @disc, @track,
            @durationS, @upstreamId, @missingSince,
            @mbid, @path, @format, @samplerate, @bitDepth, @bitRate, @sourceId)
    ON CONFLICT(work_id) DO UPDATE SET
      album_work_id = excluded.album_work_id, title = excluded.title,
      artist = excluded.artist, disc_no = excluded.disc_no, track_no = excluded.track_no,
      duration_s = excluded.duration_s, upstream_id = excluded.upstream_id,
      missing_since = excluded.missing_since,
      mbid = excluded.mbid, path = excluded.path, format = excluded.format,
      samplerate = excluded.samplerate, bit_depth = excluded.bit_depth, bit_rate = excluded.bit_rate,
      source_id = excluded.source_id`);

  // Static SQL, prepared once per store rather than on every call.
  const selAlbums = db.prepare("SELECT * FROM albums WHERE hidden_at IS NULL ORDER BY album_artist, year, title");
  const selAlbum = db.prepare("SELECT * FROM albums WHERE work_id = ?");
  const selTrack = db.prepare("SELECT * FROM tracks WHERE work_id = ?");
  const selTracks = db.prepare(
    "SELECT * FROM tracks WHERE album_work_id = ? AND hidden_at IS NULL ORDER BY disc_no, track_no",
  );
  const selTracksAll = db.prepare("SELECT * FROM tracks WHERE album_work_id = ? ORDER BY disc_no, track_no");
  const insPlay = db.prepare("INSERT INTO play_history (work_id, sink) VALUES (?, ?)");
  const markAlbumMissing = db.prepare("UPDATE albums SET missing_since = ? WHERE work_id = ?");
  const markTracksMissing = db.prepare("UPDATE tracks SET missing_since = ? WHERE album_work_id = ?");
  const recount = db.prepare(`
    UPDATE albums SET
      track_count = (SELECT count(*) FROM tracks t WHERE t.album_work_id = albums.work_id AND t.missing_since IS NULL),
      duration_s = (SELECT coalesce(sum(duration_s), 0) FROM tracks t WHERE t.album_work_id = albums.work_id AND t.missing_since IS NULL),
      disc_count = (SELECT coalesce(max(disc_no), 1) FROM tracks t WHERE t.album_work_id = albums.work_id AND t.missing_since IS NULL)
    WHERE work_id = ?
      AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_work_id = albums.work_id AND t.missing_since IS NULL)`);
  const updLabelColours = db.prepare("UPDATE albums SET label_colours = ? WHERE work_id = ?");
  const updArtHash = db.prepare("UPDATE albums SET art_hash = ? WHERE work_id = ?");
  const updArtPx = db.prepare("UPDATE albums SET art_px = ? WHERE work_id = ?");

  /** Fills in the optional upstream-metadata fields so every named SQL parameter is bound. */
  const albumParams = (a: UpsertAlbum) => ({
    ...a, mbid: a.mbid ?? null, discCount: a.discCount ?? 1,
    genre: a.genre ?? null, addedAt: a.addedAt ?? null,
  });
  const trackParams = (t: UpsertTrack) => ({
    ...t, mbid: t.mbid ?? null, path: t.path ?? null, format: t.format ?? null,
    samplerate: t.samplerate ?? null, bitDepth: t.bitDepth ?? null, bitRate: t.bitRate ?? null, sourceId: t.sourceId ?? null,
  });

  const upsertAlbumWithTracksTx = db.transaction((a: UpsertAlbum, tracks: readonly UpsertTrack[]) => {
    insAlbum.run(albumParams(a));
    for (const t of tracks) insTrack.run(trackParams(t));
  });

  return {
    upsertAlbum(a: UpsertAlbum): void { insAlbum.run(albumParams(a)); },
    upsertTrack(t: UpsertTrack): void { insTrack.run(trackParams(t)); },

    /**
     * Upserts an album row and every one of its tracks in a single transaction, so a
     * sync cycle commits once per album rather than once per row (~900 commits per
     * cycle today, ~110k at 10k albums, with a separate implicit transaction each).
     * Deliberately scoped to one album, not the whole run: the existing guarantee
     * that a mid-sync failure leaves already-synced albums committed depends on each
     * album committing independently.
     */
    upsertAlbumWithTracks(a: UpsertAlbum, tracks: readonly UpsertTrack[]): void {
      upsertAlbumWithTracksTx(a, tracks);
    },

    /** The shelf. Hidden albums are not on it -- that is the whole point of hiding one. */
    listAlbums(): CatalogAlbum[] {
      return (selAlbums.all() as AlbumRow[]).map(toAlbum);
    },

    /**
     * The albums played most recently, one row each however many of their tracks were played,
     * newest first. Hidden albums are excluded like everywhere else; a missing one still
     * appears (it was really played) and is flagged unavailable by the caller.
     */
    recentAlbums(limit: number): CatalogAlbum[] {
      return (db.prepare(`
        SELECT a.* FROM albums a
        JOIN tracks t ON t.album_work_id = a.work_id
        JOIN play_history ph ON ph.work_id = t.work_id
        WHERE a.hidden_at IS NULL
        GROUP BY a.work_id
        ORDER BY MAX(ph.played_at) DESC
        LIMIT ?
      `).all(limit) as AlbumRow[]).map(toAlbum);
    },

    /** How many times each album's tracks have been played, by album work id. Unplayed: absent. */
    albumPlayCounts(): Map<string, number> {
      const rows = db.prepare(`
        SELECT t.album_work_id AS id, COUNT(*) AS n FROM play_history ph
        JOIN tracks t ON t.work_id = ph.work_id
        GROUP BY t.album_work_id
      `).all() as { id: string; n: number }[];
      return new Map(rows.map((r) => [r.id, r.n]));
    },

    /** Notes that a track was played, for the recently-played shelf and play counts. */
    recordPlay(workId: string, sink: string): void {
      insPlay.run(workId, sink);
    },

    /** One playable album at random -- present, not hidden -- or null on an empty shelf. */
    randomAlbum(): CatalogAlbum | null {
      const row = db.prepare(
        "SELECT * FROM albums WHERE hidden_at IS NULL AND missing_since IS NULL ORDER BY RANDOM() LIMIT 1",
      ).get() as AlbumRow | undefined;
      return row ? toAlbum(row) : null;
    },

    /** What a person has hidden, so they can put it back. Newest first: last hidden, first shown. */
    listHiddenAlbums(): CatalogAlbum[] {
      return (db.prepare(
        "SELECT * FROM albums WHERE hidden_at IS NOT NULL ORDER BY hidden_at DESC",
      ).all() as AlbumRow[]).map(toAlbum);
    },

    /**
     * Hides or restores an album, and its tracks with it.
     *
     * Deliberately not a delete: the row stays, the files stay, and unhiding brings it back
     * exactly as it was. A re-sync cannot undo it, because upsert never touches hidden_at.
     */
    setAlbumHidden(workId: string, hidden: boolean): boolean {
      const at = hidden ? new Date().toISOString() : null;
      const tx = db.transaction(() => {
        const r = db.prepare("UPDATE albums SET hidden_at = ? WHERE work_id = ?").run(at, workId);
        db.prepare("UPDATE tracks SET hidden_at = ? WHERE album_work_id = ?").run(at, workId);
        return r.changes > 0;
      });
      return tx();
    },

    /** Hides or restores a single track, without touching its album. */
    setTrackHidden(workId: string, hidden: boolean): boolean {
      const at = hidden ? new Date().toISOString() : null;
      return db.prepare("UPDATE tracks SET hidden_at = ? WHERE work_id = ?").run(at, workId).changes > 0;
    },

    getAlbum(workId: string): CatalogAlbum | undefined {
      const r = selAlbum.get(workId) as AlbumRow | undefined;
      return r ? toAlbum(r) : undefined;
    },

    getTrack(workId: string): CatalogTrack | undefined {
      const r = selTrack.get(workId) as TrackRow | undefined;
      return r ? toTrack(r) : undefined;
    },

    listTracks(albumWorkId: string, opts: { includeHidden?: boolean } = {}): CatalogTrack[] {
      const stmt = opts.includeHidden ? selTracksAll : selTracks;
      return (stmt.all(albumWorkId) as TrackRow[]).map(toTrack);
    },

    /**
     * Full-catalogue search across albums, songs and artists. Every folded word must appear
     * (AND, order-free) in the folded field(s) -- the same rule and normalisation as the web
     * client's album filter, but reaching songs and artists the client never loads. Hidden
     * rows are excluded; missing rows are kept (they still exist, just unreachable). An empty
     * query returns nothing rather than everything -- this is a search, not a listing.
     */
    search(query: string, opts: { limit?: number } = {}): SearchResults {
      const words = foldWords(query);
      if (words.length === 0) return { albums: [], songs: [], artists: [] };
      const limit = opts.limit ?? 60;
      const params = words.map((w) => `%${w}%`);
      const clause = (expr: string) => words.map(() => `fold(${expr}) LIKE ?`).join(" AND ");

      const albums = (db.prepare(
        `SELECT * FROM albums WHERE hidden_at IS NULL
           AND ${clause("album_artist || ' ' || title")}
         ORDER BY album_artist, year, title LIMIT ?`,
      ).all(...params, limit) as AlbumRow[]).map(toAlbum);

      const songRows = db.prepare(
        `SELECT t.*, a.title AS album_title, a.art_hash AS album_art_hash
           FROM tracks t JOIN albums a ON a.work_id = t.album_work_id
          WHERE t.hidden_at IS NULL AND a.hidden_at IS NULL
            AND ${clause("t.artist || ' ' || t.title")}
          ORDER BY t.artist, a.title, t.disc_no, t.track_no LIMIT ?`,
      ).all(...params, limit) as SongRow[];
      const songs = songRows.map(toSearchSong);

      const artists = db.prepare(
        `SELECT album_artist AS name, COUNT(*) AS album_count
           FROM albums WHERE hidden_at IS NULL AND ${clause("album_artist")}
          GROUP BY album_artist ORDER BY album_artist LIMIT ?`,
      ).all(...params, limit) as { name: string; album_count: number }[];

      return {
        albums,
        songs,
        artists: artists.map((a) => ({ name: a.name, albumCount: a.album_count })),
      };
    },

    /**
     * Every album by exactly this album artist, for the wall's artist view: not search's
     * contains-match, and no limit, so "Various Artists" lists all of its albums. Hidden
     * albums are left out, missing ones kept, as search does. A blank name is nothing.
     */
    albumsByArtist(name: string): CatalogAlbum[] {
      if (name.trim() === "") return [];
      return (db.prepare(
        `SELECT * FROM albums WHERE hidden_at IS NULL AND album_artist = ?
         ORDER BY year, title`,
      ).all(name) as AlbumRow[]).map(toAlbum);
    },

    /**
     * The most-played songs, most first, with how many times each was played.
     *
     * Tracks only, and that falls out for free: `play_history` is written only for library
     * tracks (a station skips it, see player/service.ts), and the join to `tracks` drops
     * anything that is not a real song anyway -- so a radio station, and a podcast episode when
     * those arrive, can never appear here. Hidden and missing tracks are left off, the same as
     * everywhere else. Ties break by most-recently-played, so a fresh favourite edges ahead of a
     * stale one on the same count.
     */
    topPlayed(limit: number): TopPlayedTrack[] {
      const rows = db.prepare(
        `SELECT t.*, a.title AS album_title, a.art_hash AS album_art_hash, COUNT(*) AS play_count
           FROM play_history ph
           JOIN tracks t ON t.work_id = ph.work_id
           JOIN albums a ON a.work_id = t.album_work_id
          WHERE t.hidden_at IS NULL AND a.hidden_at IS NULL AND t.missing_since IS NULL
            AND ph.id > COALESCE((SELECT CAST(value AS INTEGER) FROM sync_state WHERE key = 'top_played_after'), 0)
          GROUP BY t.work_id
          ORDER BY play_count DESC, MAX(ph.played_at) DESC
          LIMIT ?`,
      ).all(limit) as (SongRow & { play_count: number })[];
      return rows.map((r) => ({ ...toSearchSong(r), playCount: r.play_count }));
    },

    /**
     * Top 20's Clear list (the owner, 2026-10-27): it counts again from now. Nothing is deleted -- the
     * Recent shelf and the play counts elsewhere read the same history -- the list only counts plays
     * after the last one there now (by id: plays are timed to the second).
     */
    clearTopPlayed(): void {
      db.prepare(`INSERT INTO sync_state (key, value) VALUES ('top_played_after', (SELECT COALESCE(MAX(id), 0) FROM play_history))
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
    },

    /**
     * Every starred song, for the "Starred songs" spine's list: album artist, album title, disc,
     * track. A missing file stays listed (the list greys it); hidden songs and songs of hidden
     * albums do not appear, as nowhere else on the wall shows them either.
     */
    starredTracks(): SearchSong[] {
      const rows = db.prepare(
        `SELECT t.*, a.title AS album_title, a.art_hash AS album_art_hash
           FROM stars s
           JOIN tracks t ON t.work_id = s.work_id
           JOIN albums a ON a.work_id = t.album_work_id
          WHERE s.kind = 'track' AND t.hidden_at IS NULL AND a.hidden_at IS NULL
          ORDER BY a.album_artist COLLATE NOCASE, a.title COLLATE NOCASE, t.disc_no, t.track_no`,
      ).all() as SongRow[];
      return rows.map(toSearchSong);
    },

    /**
     * Stamps missing_since on rows that were not seen this sync — but only for sources
     * we were told are currently connected. An unreachable NAS must never be mistaken
     * for deleted files.
     */
    markMissing(seen: Set<string>, sourceIds: number[], now = new Date().toISOString()): number {
      if (sourceIds.length === 0) return 0;
      const placeholders = sourceIds.map(() => "?").join(",");
      const rows = db.prepare(
        `SELECT work_id FROM albums WHERE missing_since IS NULL AND source_id IN (${placeholders})`,
      ).all(...sourceIds) as { work_id: string }[];

      const stale = rows.filter((r) => !seen.has(r.work_id));
      const tx = db.transaction(() => {
        for (const r of stale) { markAlbumMissing.run(now, r.work_id); markTracksMissing.run(now, r.work_id); }
      });
      tx();
      return stale.length;
    },

    /**
     * Songs of an album this sync read whose file is no longer produced anywhere: gone from the
     * library, though their album is still there (2026-10-24: worse copies set aside from RHCP's
     * Californication stayed listed, as sync retired whole albums only). Removed when nothing
     * points at them, kept missing when something does. A file produced elsewhere this sync is a
     * copy, left for the library check to remove on a yes.
     */
    retireGoneTracks(seenAlbums: Set<string>, seenTracks: Set<string>, seenFiles: Set<string>, sourceIds: number[],
      now = new Date().toISOString()): number {
      if (sourceIds.length === 0) return 0;
      const placeholders = sourceIds.map(() => "?").join(",");
      const rows = db.prepare(`SELECT work_id, album_work_id, upstream_id FROM tracks
        WHERE missing_since IS NULL AND source_id IN (${placeholders})`).all(...sourceIds) as { work_id: string; album_work_id: string; upstream_id: string | null }[];
      const gone = rows.filter((r) => seenAlbums.has(r.album_work_id) && !seenTracks.has(r.work_id)
        && r.upstream_id !== null && !seenFiles.has(r.upstream_id));
      const pointedAt = db.prepare(`SELECT 1 FROM (
        SELECT work_id FROM stars UNION ALL SELECT work_id FROM playlist_items UNION ALL SELECT work_id FROM queue
        UNION ALL SELECT work_id FROM play_history UNION ALL SELECT missing_work_id FROM relink_candidates
        UNION ALL SELECT candidate_work_id FROM relink_candidates) WHERE work_id = ? LIMIT 1`);
      db.transaction(() => {
        for (const r of gone) {
          if (pointedAt.get(r.work_id) !== undefined) db.prepare("UPDATE tracks SET missing_since = ? WHERE work_id = ?").run(now, r.work_id);
          else { db.prepare("DELETE FROM lyrics WHERE work_id = ?").run(r.work_id); db.prepare("DELETE FROM tracks WHERE work_id = ?").run(r.work_id); }
        }
      })();
      return gone.length;
    },

    /**
     * Sets each album's track count, length and disc count from the tracks it actually holds.
     *
     * The library can report one album in fragments: a compilation filed under each track's
     * artist folder comes back as one "album" per folder, all sharing an artist and title and
     * so one work_id. Each fragment's upsert overwrote the album row with that fragment's own
     * figures, leaving "Now 55 - CD 2" at 1 track and 188 seconds while it held 19 tracks.
     * Only albums with at least one present track are touched, so an album whose tracks were
     * never listed keeps what the library said.
     */
    recountAlbums(workIds: Iterable<string>): void {
      const tx = db.transaction((ids: string[]) => { for (const id of ids) recount.run(id); });
      tx([...workIds]);
    },

    /** Recorded alongside the art hash: the same pass that renders a spine decides this. */
    setLabelColours(workId: string, labelColours: string | null): void {
      updLabelColours.run(labelColours, workId);
    },

    /** Recorded after art generation so the UI can cache-bust its art URLs. */
    setArtHash(workId: string, artHash: string | null): void {
      updArtHash.run(artHash, workId);
    },

    /** How good the source artwork actually is: the thing P4a exists to improve. */
    setArtPx(workId: string, artPx: number | null): void {
      updArtPx.run(artPx, workId);
    },

    /** Provenance, so a replacement can be reviewed and, if it was wrong, undone. */
    setArtSource(workId: string, source: string | null, upgradedAt: string | null): void {
      db.prepare("UPDATE albums SET art_source = ?, art_upgraded_at = ? WHERE work_id = ?")
        .run(source, upgradedAt, workId);
    },

    /**
     * Records that a person has ruled on this album's artwork. Never cleared automatically:
     * the point is that their decision outlives the next run of the job.
     */
    setArtLocked(workId: string, locked: boolean): void {
      db.prepare("UPDATE albums SET art_locked = ? WHERE work_id = ?").run(locked ? 1 : 0, workId);
    },

    /** A person's override for the artwork lookup; null clears all three back to automatic. */
    setArtLookup(workId: string, key: { artist: string | null; title: string | null; disc: number | null } | null): void {
      db.prepare("UPDATE albums SET art_lookup_artist = ?, art_lookup_title = ?, art_lookup_disc = ? WHERE work_id = ?")
        .run(key?.artist ?? null, key?.title ?? null, key?.disc ?? null, workId);
    },

    /** The artwork upgrade really looked this album up (every source answered) at this time. */
    setArtCheckedAt(workId: string, at: string): void {
      db.prepare("UPDATE albums SET art_checked_at = ? WHERE work_id = ?").run(at, workId);
    },

    /** What an upgrade matched this album as, for the review list. */
    setArtMatchedAs(workId: string, text: string | null): void {
      db.prepare("UPDATE albums SET art_matched_as = ? WHERE work_id = ?").run(text, workId);
    },

    /**
     * True when this album's artwork was deliberately replaced rather than mirrored.
     *
     * The routine art pass must leave those alone: it rebuilds from whatever the library
     * serves, which is the small original, and would quietly undo the upgrade while leaving
     * the provenance behind -- an album recorded as replaced but showing its old sleeve.
     */
    hasReplacedArt(workId: string): boolean {
      const row = db.prepare("SELECT art_source FROM albums WHERE work_id = ?").get(workId) as
        | { art_source: string | null } | undefined;
      return row?.art_source?.startsWith("remote:") === true;
    },

    /** Albums whose art was replaced, newest first -- the review list. */
    listUpgraded(limit = 100): CatalogAlbum[] {
      return (db.prepare(
        // art_locked = 0: once a person has ruled on a sleeve -- kept it or put their own back
        // -- it leaves the review list. Only art still awaiting a verdict is shown.
        "SELECT * FROM albums WHERE art_source LIKE 'remote:%' AND art_locked = 0 "
        + "AND missing_since IS NULL ORDER BY art_upgraded_at DESC LIMIT ?",
      ).all(limit) as AlbumRow[]).map(toAlbum);
    },

    clearMissing(workId: string): void {
      db.prepare("UPDATE albums SET missing_since = NULL WHERE work_id = ?").run(workId);
      db.prepare("UPDATE tracks SET missing_since = NULL WHERE album_work_id = ?").run(workId);
    },

    setSyncState(key: string, value: string): void {
      db.prepare(
        "INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(key, value);
    },

    getSyncState(key: string): string | undefined {
      const r = db.prepare("SELECT value FROM sync_state WHERE key = ?").get(key) as { value: string } | undefined;
      return r?.value;
    },
  };
}
