import type { Database } from "better-sqlite3";
import { createPlaylists } from "../collection/playlists.js";
import { albumFolderOf } from "../catalog/trust.js";
import { parsePlaylist, type ParsedPlaylist, type PlaylistEntry, type PlaylistFile } from "./playlistFiles.js";

/**
 * What the Shelf does with the playlist files it finds (spec 2026-10-24): each is sorted one of
 * three ways -- an album's own track list (ignored), a stray list in an album's folder (suggested
 * to move), or a playlist (offered). Nothing reaches the playlist shelf without a yes (`addPlaylist`).
 * The file is the playlist's source: changed, it is offered again, and a yes replaces the playlist.
 */

export type FileState = "own" | "stray" | "offered" | "added" | "ignored";
export interface PlaylistFileRow {
  path: string; hash: string; state: FileState; name: string; entries: PlaylistEntry[];
  playlistId: number | null; addedHash: string | null; found: number;
}
interface Row {
  path: string; hash: string; state: FileState; name: string; entries: string;
  playlist_id: number | null; added_hash: string | null; found: number;
}
const toRow = (r: Row): PlaylistFileRow => ({
  path: r.path, hash: r.hash, state: r.state, name: r.name, entries: JSON.parse(r.entries) as PlaylistEntry[],
  playlistId: r.playlist_id, addedHash: r.added_hash, found: r.found,
});

export function playlistFileRows(db: Database): PlaylistFileRow[] {
  return (db.prepare("SELECT * FROM playlist_files ORDER BY path").all() as Row[]).map(toRow);
}
const rowOf = (db: Database, path: string): PlaylistFileRow | undefined => {
  const r = db.prepare("SELECT * FROM playlist_files WHERE path = ?").get(path) as Row | undefined;
  return r ? toRow(r) : undefined;
};

/** The last folder and the file's name, folded: what a path written on another machine keeps. */
const tail = (p: string): string => p.replace(/\\/g, "/").split("/").slice(-2).join("/").toLowerCase();
const fold = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * A matcher over the live songs, built once: an entry is the song whose path it is; else the one
 * song whose last folder and file name it ends with (a Windows or another machine's path); else
 * the one song whose "artist - title", or title, its `#EXTINF` title is.
 */
export function createMatcher(db: Database): (e: PlaylistEntry) => string | null {
  const rows = db.prepare(`SELECT t.work_id w, t.path, t.title, t.artist FROM tracks t JOIN albums a ON a.work_id = t.album_work_id
    WHERE t.missing_since IS NULL AND a.missing_since IS NULL AND t.hidden_at IS NULL AND a.hidden_at IS NULL
    ORDER BY t.rowid`).all() as { w: string; path: string | null; title: string; artist: string }[];
  const byPath = new Map<string, string>();
  const byTail = new Map<string, Set<string>>();
  const byName = new Map<string, Set<string>>();
  const byTitle = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, v: string) => { const s = m.get(k) ?? new Set<string>(); s.add(v); m.set(k, s); };
  for (const r of rows) {
    if (r.path) {
      if (!byPath.has(r.path)) byPath.set(r.path, r.w);
      add(byTail, tail(r.path), r.path);
    }
    add(byName, fold(`${r.artist} - ${r.title}`), r.w);
    add(byTitle, fold(r.title), r.w);
  }
  const only = (s: Set<string> | undefined): string | null => (s?.size === 1 ? [...s][0]! : null);
  return (e) => {
    if (e.path !== null) {
      const exact = byPath.get(e.path);
      if (exact) return exact;
      const p = only(byTail.get(tail(e.path)));
      if (p !== null) return byPath.get(p)!;
    }
    if (e.title !== null) return only(byName.get(fold(e.title))) ?? only(byTitle.get(fold(e.title)));
    return null;
  };
}

export function matchEntries(db: Database, entries: readonly PlaylistEntry[]): { workId: string | null }[] {
  const match = createMatcher(db);
  return entries.map((e) => ({ workId: match(e) }));
}

/**
 * Which of the three a file is. Its folder (a disc sub-folder counting as its album's) holding no
 * album's songs: a playlist. Holding some, and every song it names that the Shelf has is one of
 * them: that album's own list, however few of its songs it names (a ripper's list of disc 1). A
 * song from elsewhere: a stray.
 */
export function sortFile(db: Database, file: { path: string }, parsed: ParsedPlaylist,
  match: (e: PlaylistEntry) => string | null = createMatcher(db),
  folders: Map<string, Set<string>> = folderIndex(db)): "own" | "stray" | "playlist" {
  const folder = albumFolderOf(file.path);
  const here = folders.get(folder) ?? new Set<string>();
  if (here.size === 0) return "playlist";
  let mine = 0;
  for (const e of parsed.entries) {
    const w = match(e);
    if (w !== null) {
      if (!here.has(w)) return "stray";
      mine++;
    } else if (e.path !== null && albumFolderOf(e.path) === folder) {
      mine++;
    }
  }
  return mine > 0 ? "own" : "stray";
}

/**
 * Every live song by its album folder (a disc sub-folder counting as its album's), read once per
 * refresh: sorting each file with a query of its own scanned every track per file, which on the
 * Pi held the event loop for many seconds on a first sync of a tidy library (review I2).
 */
export function folderIndex(db: Database): Map<string, Set<string>> {
  const rows = db.prepare(`SELECT t.work_id w, t.path FROM tracks t JOIN albums a ON a.work_id = t.album_work_id
    WHERE t.missing_since IS NULL AND a.missing_since IS NULL AND t.path IS NOT NULL`).all() as { w: string; path: string }[];
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const f = albumFolderOf(r.path);
    const set = out.get(f) ?? new Set<string>();
    set.add(r.w);
    out.set(f, set);
  }
  return out;
}

/** The songs a file's playlist holds now: those found, in the file's order. */
const itemsOf = (entries: readonly PlaylistEntry[], match: (e: PlaylistEntry) => string | null) =>
  entries.map(match).filter((w): w is string => w !== null).map((workId) => ({ workId, kind: "track" as const }));

/** A playlist name not yet taken: the file's, else with " (2)", " (3)"... */
function freeName(db: Database, name: string): string {
  const base = name.trim() === "" ? "Playlist" : name.trim();
  const taken = (n: string) => db.prepare("SELECT 1 FROM playlists WHERE name = ?").get(n) !== undefined;
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base} (${i})`)) return `${base} (${i})`;
}

/**
 * The yes: make the file's playlist, or -- the file having changed since -- replace its songs with
 * the file's, even if the person has edited it (the owner: "if it's edited, it replaces the original").
 * Its name and id stay. A second Add of an unchanged file does nothing. Returns the playlist's id.
 */
export function addPlaylist(db: Database, path: string): number {
  const row = rowOf(db, path);
  if (!row || (row.state !== "offered" && row.state !== "added")) throw new Error(`no playlist file offered at ${path}`);
  const playlists = createPlaylists(db);
  const existing = row.playlistId !== null && playlists.get(row.playlistId) !== undefined ? row.playlistId : null;
  if (existing !== null && row.state === "added" && row.addedHash === row.hash) return existing;
  const items = itemsOf(row.entries, createMatcher(db));
  return db.transaction(() => {
    let id = existing;
    if (id === null) {
      id = playlists.create(freeName(db, row.name)).id;
      playlists.addItems(id, items);
    } else {
      playlists.replaceItems(id, items);
    }
    db.prepare("UPDATE playlist_files SET state = 'added', playlist_id = ?, added_hash = hash, found = ? WHERE path = ?")
      .run(id, items.length, path);
    return id;
  })();
}

/** "Ignore": remembered, so the file is not suggested again. False when no such file is listed. */
export function ignoreFile(db: Database, path: string): boolean {
  return db.prepare("UPDATE playlist_files SET state = 'ignored' WHERE path = ? AND state IN ('stray', 'offered')").run(path).changes > 0;
}

/** How many of each file's songs the Shelf has now, by path. */
export function foundCounts(db: Database, rows: readonly PlaylistFileRow[]): Map<string, number> {
  const match = createMatcher(db);
  return new Map(rows.map((r) => [r.path, r.entries.filter((e) => match(e) !== null).length]));
}

/** Whether `a` is `b` with some items left out, in the same order. */
function isSubsequence(a: readonly string[], b: readonly string[]): boolean {
  let i = 0;
  for (const x of b) if (i < a.length && a[i] === x) i++;
  return i === a.length;
}

/** The source root a path is under, the nearest winning. */
function rootOf(path: string, roots: readonly string[]): string | null {
  let best: string | null = null;
  for (const r of roots) {
    const root = r.replace(/\/+$/, "");
    if ((path === root || path.startsWith(`${root}/`)) && (best === null || root.length > best.length)) best = root;
  }
  return best;
}

/**
 * After a sync: what the walk found, recorded. A file new or changed since it was sorted is read
 * and sorted again; an added file that changed is offered again (its playlist kept until the yes);
 * an added, unchanged one has a song it was missing filled in once the library has it. A file gone
 * from a share this sync read is forgotten, its playlist left as the person's own; one on a share
 * not read (`unreadRoots`, or under no root read) is kept as it was.
 */
export function refreshPlaylistFiles(db: Database, files: readonly PlaylistFile[], opts: {
  read: (path: string) => string; readRoots: readonly string[]; unreadRoots?: readonly string[];
}): void {
  const now = new Date().toISOString();
  const before = new Map(playlistFileRows(db).map((r) => [r.path, r]));
  const match = createMatcher(db);
  const folders = folderIndex(db);
  const playlists = createPlaylists(db);
  const roots = [...opts.readRoots, ...(opts.unreadRoots ?? [])];
  const readRoots = new Set(opts.readRoots.map((r) => r.replace(/\/+$/, "")));
  // A share the index has no songs from yet (just added, not scanned): its files wait, or every
  // album's own list would be sorted as a playlist and offered for good (review I1).
  const folderKeys = [...folders.keys()];
  const indexed = new Set(roots.map((r) => r.replace(/\/+$/, ""))
    .filter((r) => folderKeys.some((k) => k === r || k.startsWith(`${r}/`))));
  const waiting = (path: string): boolean => { const r = rootOf(path, roots); return r === null || !indexed.has(r); };
  const parsed = new Map<string, ParsedPlaylist>();
  for (const f of files) {
    const had = before.get(f.path);
    if (had && had.hash === f.hash) continue;
    try { parsed.set(f.path, parsePlaylist(f.path, opts.read(f.path))); } catch { /* gone since the walk: next time */ }
  }
  db.transaction(() => {
    for (const f of files) {
      const had = before.get(f.path);
      const p = parsed.get(f.path);
      if (had && had.hash === f.hash) {
        db.prepare("UPDATE playlist_files SET seen_at = ? WHERE path = ?").run(now, f.path);
        // a song the file listed all along, now in the library, is filled in in its place
        // -- unless the person has edited the playlist since: then it is theirs (review M2)
        if (had.state === "added" && had.playlistId !== null && playlists.get(had.playlistId)) {
          const items = itemsOf(had.entries, match);
          const current = playlists.items(had.playlistId).map((i) => i.workId);
          if (items.length > had.found && current.length === had.found && isSubsequence(current, items.map((i) => i.workId))) {
            playlists.replaceItems(had.playlistId, items);
            db.prepare("UPDATE playlist_files SET found = ? WHERE path = ?").run(items.length, f.path);
          }
        }
        continue;
      }
      if (!p) continue;
      const entries = JSON.stringify(p.entries);
      if (!had) {
        if (waiting(f.path)) continue;
        const sorted = sortFile(db, f, p, match, folders);
        db.prepare(`INSERT INTO playlist_files (path, hash, state, name, entries, seen_at) VALUES (?, ?, ?, ?, ?, ?)`)
          .run(f.path, f.hash, sorted === "playlist" ? "offered" : sorted, p.name, entries, now);
        continue;
      }
      // changed: an ignored file stays ignored; an added one is asked about again; the rest re-sorted
      const state: FileState = had.state === "ignored" ? "ignored"
        : had.state === "added" || (had.state === "offered" && had.addedHash !== null) ? "offered"
        : (() => { const s = sortFile(db, f, p, match, folders); return s === "playlist" ? "offered" : s; })();
      db.prepare("UPDATE playlist_files SET hash = ?, state = ?, name = ?, entries = ?, seen_at = ? WHERE path = ?")
        .run(f.hash, state, p.name, entries, now, f.path);
    }
    const found = new Set(files.map((f) => f.path));
    for (const path of before.keys()) {
      if (found.has(path)) continue;
      const root = rootOf(path, roots);
      if (root !== null && readRoots.has(root)) db.prepare("DELETE FROM playlist_files WHERE path = ?").run(path);
    }
  })();
}

