import type { Database } from "better-sqlite3";

/** `auto`: which of Shelf's own playlists this is (collection/moods.ts); null for a person's. */
export interface Playlist { id: number; name: string; itemCount: number; auto: string | null }
export interface PlaylistItem { workId: string; kind: "album" | "track"; position: number }
export interface PlaylistCover { workId: string; artHash: string | null }

export function createPlaylists(db: Database) {
  const listStmt = db.prepare(`
    SELECT p.id, p.name, COUNT(i.position) AS itemCount, p.auto
    FROM playlists p LEFT JOIN playlist_items i ON i.playlist_id = p.id
    GROUP BY p.id ORDER BY p.auto IS NULL, CASE WHEN p.auto IS NULL THEN p.name END, p.id`);

  // The first few distinct album sleeves a playlist draws on, in its own order, for a spine
  // mosaic. An album item is its own cover; a track item borrows its album's. Hidden albums and
  // ones with no art are skipped -- a mosaic of blank tiles is worse than the seeded colour.
  const coversStmt = db.prepare(`
    SELECT a.work_id AS workId, a.art_hash AS artHash
    FROM playlist_items pi
    LEFT JOIN tracks t ON pi.kind = 'track' AND t.work_id = pi.work_id
    JOIN albums a ON a.work_id = CASE WHEN pi.kind = 'album' THEN pi.work_id ELSE t.album_work_id END
    WHERE pi.playlist_id = ? AND a.hidden_at IS NULL AND a.art_hash IS NOT NULL
    GROUP BY a.work_id
    ORDER BY MIN(pi.position)
    LIMIT ?`);

  return {
    list(): Playlist[] {
      return listStmt.all() as Playlist[];
    },

    covers(id: number, limit: number): PlaylistCover[] {
      return coversStmt.all(id, limit) as PlaylistCover[];
    },

    create(name: string): Playlist {
      const trimmed = name.trim();
      if (trimmed === "") throw new Error("playlist name cannot be empty");
      const existing = db.prepare("SELECT 1 AS x FROM playlists WHERE name = ?").get(trimmed);
      if (existing) throw new Error(`playlist "${trimmed}" already exists`);
      const info = db.prepare("INSERT INTO playlists (name) VALUES (?)").run(trimmed);
      return { id: Number(info.lastInsertRowid), name: trimmed, itemCount: 0, auto: null };
    },

    /** False when no playlist has that id. Throws when the name is taken by another one. */
    rename(id: number, name: string): boolean {
      const trimmed = name.trim();
      if (trimmed === "") throw new Error("playlist name cannot be empty");
      const clash = db.prepare("SELECT id FROM playlists WHERE name = ? AND id != ?")
        .get(trimmed, id) as { id: number } | undefined;
      if (clash) throw new Error(`playlist "${trimmed}" already exists`);
      const info = db.prepare("UPDATE playlists SET name = ?, updated_at = datetime('now') WHERE id = ?")
        .run(trimmed, id);
      return info.changes > 0;
    },

    get(id: number): Playlist | undefined {
      return (listStmt.all() as Playlist[]).find((p) => p.id === id);
    },

    remove(id: number): void {
      // playlist_items has ON DELETE CASCADE, and foreign_keys is ON.
      db.prepare("DELETE FROM playlists WHERE id = ?").run(id);
    },

    /** Appends. A playlist is an ordered sequence, so duplicates are allowed. */
    addItems(id: number, items: { workId: string; kind: "album" | "track" }[]): number {
      const next = db.prepare(
        "SELECT COALESCE(MAX(position) + 1, 0) AS n FROM playlist_items WHERE playlist_id = ?",
      );
      const ins = db.prepare(
        "INSERT INTO playlist_items (playlist_id, position, work_id, kind) VALUES (?, ?, ?, ?)",
      );
      const touch = db.prepare("UPDATE playlists SET updated_at = datetime('now') WHERE id = ?");

      const tx = db.transaction(() => {
        let pos = (next.get(id) as { n: number }).n;
        for (const it of items) ins.run(id, pos++, it.workId, it.kind);
        touch.run(id);
      });
      tx();
      return items.length;
    },

    /** Shelf's own playlist `auto`, made with `name` if it is not there yet. */
    ensureAuto(auto: string, name: string): number {
      const had = db.prepare("SELECT id FROM playlists WHERE auto = ?").get(auto) as { id: number } | undefined;
      if (had) return had.id;
      const taken = db.prepare("SELECT 1 AS x FROM playlists WHERE name = ?").get(name);
      const info = db.prepare("INSERT INTO playlists (name, auto) VALUES (?, ?)").run(taken ? `${name} (Shelf)` : name, auto);
      return Number(info.lastInsertRowid);
    },

    /** Shelf's own playlist `auto` gone, if it is there. */
    removeAuto(auto: string): void {
      db.prepare("DELETE FROM playlists WHERE auto = ?").run(auto);
    },

    /** Every item replaced by `items`, in order; nothing written when they are already that. */
    replaceItems(id: number, items: { workId: string; kind: "album" | "track" }[]): boolean {
      const now = this.items(id);
      if (now.length === items.length && now.every((it, i) => it.workId === items[i]!.workId && it.kind === items[i]!.kind)) return false;
      db.transaction(() => {
        db.prepare("DELETE FROM playlist_items WHERE playlist_id = ?").run(id);
        const ins = db.prepare("INSERT INTO playlist_items (playlist_id, position, work_id, kind) VALUES (?, ?, ?, ?)");
        items.forEach((it, i) => ins.run(id, i, it.workId, it.kind));
        db.prepare("UPDATE playlists SET updated_at = datetime('now') WHERE id = ?").run(id);
      })();
      return true;
    },

    items(id: number): PlaylistItem[] {
      return (db.prepare(
        "SELECT work_id AS workId, kind, position FROM playlist_items WHERE playlist_id = ? ORDER BY position",
      ).all(id) as PlaylistItem[]);
    },

    /**
     * Removes the item at `position`, but only if it is the one the caller thinks it is.
     *
     * Positions are renumbered on every removal, so a caller holding a stale list would
     * otherwise delete a row it never saw. `expectedWorkId` makes that a refusal rather than
     * a silent wrong deletion; false means "the list moved under you, refetch".
     */
    removeItem(id: number, position: number, expectedWorkId: string): boolean {
      let removed = false;
      const tx = db.transaction(() => {
        const at = db.prepare(
          "SELECT work_id AS workId FROM playlist_items WHERE playlist_id = ? AND position = ?",
        ).get(id, position) as { workId: string } | undefined;
        if (!at || at.workId !== expectedWorkId) return;
        removed = true;
        db.prepare("DELETE FROM playlist_items WHERE playlist_id = ? AND position = ?").run(id, position);
        const rows = db.prepare(
          "SELECT position FROM playlist_items WHERE playlist_id = ? ORDER BY position",
        ).all(id) as { position: number }[];
        const set = db.prepare(
          "UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND position = ?",
        );
        // Renumber upward-in-place is safe because we always move positions down.
        rows.forEach((r, i) => { if (r.position !== i) set.run(i, id, r.position); });
      });
      tx();
      return removed;
    },
  };
}
