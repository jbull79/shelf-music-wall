import type { Database } from "better-sqlite3";
import { isPlaceholder } from "./libraryKinds.js";

/**
 * A new library's summary (spec 2026-10-24): adding a source leaves `library_new:<id>` pending in
 * settings; the first check after a sync that read it fills in what the library is like, so a
 * tidy one is recognised at once; the Library check shows it until a person has seen it.
 */
export interface LibrarySummary {
  sourceId: number; label: string; songs: number;
  /** Fractions of 0-1: songs with MusicBrainz ids, albums with an album artist, albums trusted. */
  mbidShare: number; albumArtistShare: number; trustedShare: number;
  /** Files sorted as playlists (offered or added). */
  playlistFiles: number;
  /** The wall has opened Settings for it once: it never opens again, across restarts (review M4). */
  opened?: boolean;
}

const KEY = "library_new:";
const PENDING = "pending";

export function markNewLibrary(db: Database, sourceId: number): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(`${KEY}${sourceId}`, PENDING);
}

function entries(db: Database): { sourceId: number; value: string }[] {
  return (db.prepare("SELECT key, value FROM settings WHERE key LIKE 'library\\_new:%' ESCAPE '\\'").all() as { key: string; value: string }[])
    .map((r) => ({ sourceId: Number(r.key.slice(KEY.length)), value: r.value }))
    .filter((r) => Number.isInteger(r.sourceId))
    .sort((a, b) => a.sourceId - b.sourceId);
}

/**
 * Fill in each pending summary for a source this sync read. One with no songs yet stays pending:
 * the index may not have scanned the new share by the first sync after it was added.
 */
export function fillSummaries(db: Database, readSourceIds: readonly number[], trusted: ReadonlySet<string>): void {
  for (const e of entries(db)) {
    if (e.value !== PENDING || !readSourceIds.includes(e.sourceId)) continue;
    const source = db.prepare("SELECT label, path FROM sources WHERE id = ?").get(e.sourceId) as { label: string; path: string } | undefined;
    if (!source) { db.prepare("DELETE FROM settings WHERE key = ?").run(`${KEY}${e.sourceId}`); continue; }
    const songs = db.prepare(`SELECT count(*) n, count(NULLIF(trim(coalesce(t.mbid, '')), '')) withIds FROM tracks t
      JOIN albums a ON a.work_id = t.album_work_id
      WHERE t.source_id = ? AND t.missing_since IS NULL AND a.missing_since IS NULL`).get(e.sourceId) as { n: number; withIds: number };
    if (songs.n === 0) continue;
    const albums = db.prepare("SELECT work_id, album_artist FROM albums WHERE source_id = ? AND missing_since IS NULL")
      .all(e.sourceId) as { work_id: string; album_artist: string }[];
    const root = source.path.replace(/\/+$/, "");
    const playlistFiles = (db.prepare(`SELECT count(*) n FROM playlist_files WHERE state IN ('offered', 'added')
      AND substr(path, 1, ?) = ?`).get(root.length + 1, `${root}/`) as { n: number }).n;
    const share = (n: number, of: number): number => (of === 0 ? 0 : n / of);
    const summary: LibrarySummary = {
      sourceId: e.sourceId, label: source.label, songs: songs.n,
      mbidShare: share(songs.withIds, songs.n),
      albumArtistShare: share(albums.filter((a) => !isPlaceholder(a.album_artist)).length, albums.length),
      trustedShare: share(albums.filter((a) => trusted.has(a.work_id)).length, albums.length),
      playlistFiles,
    };
    db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify(summary), `${KEY}${e.sourceId}`);
  }
}

/** The summary to show: the first one filled in and not yet seen, or null. */
export function currentSummary(db: Database): LibrarySummary | null {
  return filled(db).next().value ?? null;
}

/** The library the wall should open Settings for: filled in, and not opened for before (review M4). */
export function summaryToOpen(db: Database): LibrarySummary | null {
  for (const s of filled(db)) if (s.opened !== true) return s;
  return null;
}

/** The wall opened Settings for it: it stays in the check until seen, but opens no more. */
export function summaryOpened(db: Database, sourceId: number): void {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(`${KEY}${sourceId}`) as { value: string } | undefined;
  if (!row || row.value === PENDING) return;
  try {
    const s = JSON.parse(row.value) as LibrarySummary;
    db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify({ ...s, opened: true }), `${KEY}${sourceId}`);
  } catch { /* a bad row: left as it is */ }
}

function* filled(db: Database): Generator<LibrarySummary> {
  const exists = db.prepare("SELECT 1 FROM sources WHERE id = ?");
  for (const e of entries(db)) {
    if (e.value === PENDING) continue;
    let s: LibrarySummary;
    try { s = JSON.parse(e.value) as LibrarySummary; } catch { continue; /* a bad row: skipped */ }
    // its library removed before the summary was seen: forgotten, never named again (review M3)
    if (exists.get(s.sourceId) === undefined) { summarySeen(db, s.sourceId); continue; }
    yield s;
  }
  return null;
}

/** Seen: the summary goes, for good. */
export function summarySeen(db: Database, sourceId: number): void {
  db.prepare("DELETE FROM settings WHERE key = ?").run(`${KEY}${sourceId}`);
}
