import type { Database } from "better-sqlite3";

export interface Stars {
  set(workId: string, kind: "album" | "track", starred: boolean): void;
  isStarred(workId: string): boolean;
  starredIn(albumWorkId: string): Set<string>;
  starredAlbumIds(): Set<string>;
  /** Albums starred as albums -- not albums that merely hold a starred song. */
  albumsStarredAsAlbums(): Set<string>;
}

export function createStars(db: Database): Stars {
  const ins = db.prepare(
    "INSERT INTO stars (work_id, kind) VALUES (?, ?) ON CONFLICT(work_id) DO NOTHING",
  );
  const del = db.prepare("DELETE FROM stars WHERE work_id = ?");
  const one = db.prepare("SELECT 1 AS x FROM stars WHERE work_id = ?");

  return {
    set(workId, kind, starred) {
      if (starred) ins.run(workId, kind);
      else del.run(workId);
    },

    isStarred(workId) {
      return one.get(workId) !== undefined;
    },

    /** Starred tracks belonging to one album, so "Play favourites" can be scoped. */
    starredIn(albumWorkId) {
      const rows = db.prepare(`
        SELECT t.work_id FROM tracks t
        JOIN stars s ON s.work_id = t.work_id AND s.kind = 'track'
        WHERE t.album_work_id = ?
        ORDER BY t.disc_no, t.track_no`).all(albumWorkId) as { work_id: string }[];
      return new Set(rows.map((r) => r.work_id));
    },

    starredAlbumIds() {
      const rows = db.prepare(`
        SELECT DISTINCT t.album_work_id AS id FROM tracks t
        JOIN stars s ON s.work_id = t.work_id AND s.kind = 'track'
        UNION
        SELECT work_id AS id FROM stars WHERE kind = 'album'`).all() as { id: string }[];
      return new Set(rows.map((r) => r.id));
    },

    albumsStarredAsAlbums() {
      const rows = db.prepare("SELECT work_id AS id FROM stars WHERE kind = 'album'").all() as { id: string }[];
      return new Set(rows.map((r) => r.id));
    },
  };
}
