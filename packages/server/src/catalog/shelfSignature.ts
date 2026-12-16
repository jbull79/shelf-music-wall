import { createHash } from "node:crypto";
import type { Database } from "../db/index.js";

/**
 * What the shelves show, as one value: each album on them with its title, artist, cover and
 * song count. A sync that changes it tells the walls, which fetch their shelves again; one that
 * changes nothing tells nobody, so a wall does not reload a thousand albums every few minutes.
 *
 * Born of 2026-12-11: a sync gave The Greatest Showman a new id and the wall, told nothing, kept
 * the old one. Search asks the server, so it found the album, and tapping it went nowhere: the
 * wall had no spine with that id. Only a phone's change, a server restart or the wall's own
 * Settings made it fetch again.
 */
export function shelfSignature(db: Database): string {
  const rows = db.prepare(`SELECT work_id, title, album_artist, coalesce(art_hash, ''), track_count, coalesce(year, '')
    FROM albums WHERE hidden_at IS NULL AND missing_since IS NULL ORDER BY work_id`).raw().all() as unknown[][];
  const h = createHash("sha1");
  for (const r of rows) h.update(r.join("\u0000")).update("\u0001");
  return h.digest("hex");
}

/** A check to run after each sync: `notify` is called when the shelves differ from the last check
 *  (or, the first time, from when the watch began). */
export function watchShelves(db: Database, notify: () => void): () => void {
  let seen = shelfSignature(db);
  return () => {
    const now = shelfSignature(db);
    if (now === seen) return;
    seen = now;
    notify();
  };
}
