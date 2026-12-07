import type { Database } from "../db/index.js";
import { repointWorkId } from "./repoint.js";

const REFS = ["stars", "playlist_items", "queue", "play_history", "lyrics"] as const;

/** Files a fix or an undo changed: their ids change at the next sync, and its check moves them. */
export function markForMove(db: Database, upstreamIds: Iterable<string>): void {
  const put = db.prepare("INSERT OR IGNORE INTO library_moves (upstream_id, marked_at) VALUES (?, ?)");
  const now = new Date().toISOString();
  for (const u of upstreamIds) put.run(u, now);
}

/**
 * After a sync, for each file a fix marked: move everything a person attached to its leftover
 * rows (any row of the file the sync did not produce) onto the row it did produce, then clear
 * what is left. Run by the sync's own check, before it judges anything: until then a song's old
 * row and its new one are both live, and would read as copies and clashing numbers.
 *
 * Only marked files, and never a row the sync produced: a file no fix touched may hold an
 * ordinary leftover copy, which is the copies kind's to find and a person's to remove (final
 * review C1). A marked file the sync did not read (its source offline) waits for the next one.
 *
 * An old album goes once it holds nothing and nothing points at it; an album a person attached
 * something to follows its songs, to the album holding most of them. Relink proposals naming
 * what goes go with it: a fix leaves no clean-up for a person (spec 2026-10-23).
 */
export function moveByFile(db: Database, seen: ReadonlySet<string>): { moved: number; tracksDropped: number; albumsDropped: number; moves: Map<string, string> } {
  const refs = (id: string): number =>
    REFS.reduce((n, t) => n + (db.prepare(`SELECT count(*) n FROM ${t} WHERE work_id = ?`).get(id) as { n: number }).n, 0);
  const rowsOf = db.prepare("SELECT work_id w, album_work_id a FROM tracks WHERE upstream_id = ?");

  let moved = 0, tracksDropped = 0, albumsDropped = 0;
  const moves = new Map<string, string>();
  db.transaction(() => {
    const songs = new Map<string, string>();
    const albums = new Map<string, Map<string, number>>();
    const done: string[] = [];
    for (const { upstream_id: u } of db.prepare("SELECT upstream_id FROM library_moves").all() as { upstream_id: string }[]) {
      const rows = rowsOf.all(u) as { w: string; a: string }[];
      const produced = rows.filter((r) => seen.has(r.w));
      if (produced.length !== 1) continue; // not read this time (or ambiguous): wait
      const now = produced[0]!;
      done.push(u);
      for (const r of rows) {
        if (r.w === now.w) continue;
        songs.set(r.w, now.w);
        if (r.a !== now.a) {
          const to = albums.get(r.a) ?? new Map<string, number>();
          to.set(now.a, (to.get(now.a) ?? 0) + 1);
          albums.set(r.a, to);
        }
      }
    }
    const albumMoves = new Map([...albums].map(([from, to]) => [from, [...to].sort((x, y) => y[1] - x[1])[0]![0]]));
    for (const [from, to] of [...songs, ...albumMoves]) {
      if (seen.has(from)) continue;
      moved += refs(from); repointWorkId(db, from, to); moves.set(from, to);
    }
    // a song a person hid stays hidden on its new row
    const keepHidden = db.prepare(`UPDATE tracks SET hidden_at = (SELECT hidden_at FROM tracks WHERE work_id = ?)
      WHERE work_id = ? AND hidden_at IS NULL AND (SELECT hidden_at FROM tracks WHERE work_id = ?) IS NOT NULL`);
    for (const [from, to] of songs) if (!seen.has(from)) keepHidden.run(from, to, from);

    const forget = (id: string): void => {
      db.prepare("DELETE FROM relink_candidates WHERE missing_work_id = ? OR candidate_work_id = ?").run(id, id);
    };
    for (const from of songs.keys()) {
      if (seen.has(from) || refs(from) > 0) continue;
      forget(from);
      tracksDropped += db.prepare("DELETE FROM tracks WHERE work_id = ?").run(from).changes;
    }
    for (const from of albumMoves.keys()) {
      const a = db.prepare("SELECT missing_since m FROM albums WHERE work_id = ?").get(from) as { m: string | null } | undefined;
      const held = (db.prepare("SELECT count(*) n FROM tracks WHERE album_work_id = ?").get(from) as { n: number }).n;
      if (!a || a.m === null || held > 0 || refs(from) > 0) continue;
      forget(from);
      albumsDropped += db.prepare("DELETE FROM albums WHERE work_id = ?").run(from).changes;
    }
    const clear = db.prepare("DELETE FROM library_moves WHERE upstream_id = ?");
    for (const u of done) clear.run(u);
  })();
  return { moved, tracksDropped, albumsDropped, moves };
}
