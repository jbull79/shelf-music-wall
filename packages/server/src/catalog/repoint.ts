import type { Database } from "better-sqlite3";

/**
 * Moves everything attached to one work_id onto another.
 *
 * Extracted so guided relink (`collection/relink.ts`) and album merges
 * (`catalog/albumMerges.ts`) cannot drift apart: both move a person's stars, playlist
 * entries, queue position, play history and lyrics from an id the catalog will no longer produce
 * onto the one it will.
 *
 * **A new table holding work_ids has to be added here.** The same is true of
 * `catalog/rehashWorkIds.ts`, which does this in bulk over a snapshot of every row and does
 * not decompose into a single-id move; the two are separate on purpose but must stay in step.
 */
export function repointWorkId(db: Database, from: string, to: string): void {
  if (from === to) return;
  // stars.work_id is the primary key, so a collision has to dedup rather than fail: keep the
  // star that is already on the destination and drop the one arriving.
  db.prepare("DELETE FROM stars WHERE work_id = ? AND EXISTS (SELECT 1 FROM stars WHERE work_id = ?)")
    .run(from, to);
  db.prepare("UPDATE stars SET work_id = ? WHERE work_id = ?").run(to, from);
  db.prepare("UPDATE playlist_items SET work_id = ? WHERE work_id = ?").run(to, from);
  db.prepare("UPDATE queue SET work_id = ? WHERE work_id = ?").run(to, from);
  db.prepare("UPDATE play_history SET work_id = ? WHERE work_id = ?").run(to, from);
  // A song's lyrics are looked up once and kept by its id; like stars, the destination's own
  // win, since they were fetched for the song as it is now.
  db.prepare("DELETE FROM lyrics WHERE work_id = ? AND EXISTS (SELECT 1 FROM lyrics WHERE work_id = ?)").run(from, to);
  db.prepare("UPDATE lyrics SET work_id = ? WHERE work_id = ?").run(to, from);
}
