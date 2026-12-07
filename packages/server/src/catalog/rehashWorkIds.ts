import type { Database } from "better-sqlite3";

/**
 * The inputs a work_id algorithm needs to recompute an id from data already sitting
 * in the mirror -- nothing from Navidrome, nothing from disk. Shaped after
 * albumWorkId/trackWorkId's own parameters (see workId.ts) but kept structurally
 * independent of them, so a test can inject a deliberately different algorithm
 * without editing workId.ts to test itself.
 */
export type RecomputeInput =
  | { kind: "album"; mbid: string | null; albumArtist: string; album: string }
  | {
      kind: "track"; mbid: string | null; albumArtist: string; album: string;
      disc: number; track: number; title: string;
    };

export type RecomputeWorkId = (input: RecomputeInput) => string;

export interface UnrecomputableRow {
  table: "tracks" | "stars" | "playlist_items" | "queue" | "play_history";
  workId: string;
  reason: string;
}

export interface RehashReport {
  albumsExamined: number;
  tracksExamined: number;
  starsExamined: number;
  playlistItemsExamined: number;
  queueExamined: number;
  playHistoryExamined: number;
  /** Total rows across every table above whose stored work_id actually changed. */
  idsChanged: number;
  /** Duplicate rows collapsed into one surviving row, because two old ids mapped
   *  to the same new id under the new algorithm. */
  albumsMerged: number;
  tracksMerged: number;
  starsMerged: number;
  /** Rows the migration could not recompute an id for, and therefore left untouched. */
  couldNotRecompute: UnrecomputableRow[];
}

interface AlbumSnapshotRow { work_id: string; mbid: string | null; album_artist: string; title: string }
interface TrackSnapshotRow {
  work_id: string; album_work_id: string; mbid: string | null; title: string;
  disc_no: number; track_no: number;
}
interface StarRow { work_id: string; kind: "album" | "track" }
interface PlaylistItemRow { playlist_id: number; position: number; work_id: string; kind: "album" | "track" }
interface QueueRow { position: number; work_id: string }
interface PlayHistoryRow { id: number; work_id: string }

/** Deterministic, reproducible pick among colliding old ids: plain string ordering.
 *  Documented here because "which row wins" is an actual behavioural decision, not
 *  an implementation accident -- see the collision-handling comment on rehashWorkIds. */
function pickSurvivor(oldIds: readonly string[]): string {
  return [...oldIds].sort()[0]!;
}

function groupByNewId(map: ReadonlyMap<string, string>): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const [oldId, newId] of map) {
    const group = groups.get(newId);
    if (group) group.push(oldId);
    else groups.set(newId, [oldId]);
  }
  return groups;
}

/**
 * Migrates every stored work_id in the mirror from one algorithm generation to
 * another, recomputing each id from the fields already sitting in the row --
 * never from Navidrome, never from disk -- via the caller-supplied `recompute`.
 * Rewrites all six places an id appears: albums.work_id, tracks.work_id,
 * tracks.album_work_id, stars.work_id, playlist_items.work_id, queue.work_id and
 * play_history.work_id.
 *
 * Runs as a single transaction: any error thrown (including one thrown by
 * `recompute` itself) rolls the whole thing back, leaving the database exactly as
 * it was. `defer_foreign_keys` is turned on for the duration of that one
 * transaction -- not `foreign_keys` itself, which stays on throughout -- so
 * tracks.album_work_id can be repointed at an album's new id before that album row
 * has been renamed to it; the real foreign-key check still runs, just at commit
 * rather than after every statement.
 *
 * Collision handling: if two old ids recompute to the same new id (a title
 * dropped from an algorithm, an artist name that now folds the same way, etc.),
 * they are MERGED rather than one being silently discarded. One survivor row is
 * kept -- picked deterministically by plain string ordering of the old ids, see
 * pickSurvivor -- the other row(s) are deleted, and everything that referenced
 * *any* of the colliding old ids (a track's album_work_id, a star, a playlist
 * entry, a queue entry, a play_history row) is repointed at the one surviving new
 * id. A star on a track that got merged away still ends up starring the surviving
 * track; it is never simply dropped. Two stars merging onto the same new id
 * collapse to one star row, because a work can only be starred once.
 *
 * A row this function cannot recompute an id for (in practice: a track whose
 * album_work_id does not resolve to any album currently in the mirror -- normally
 * impossible under the schema's own foreign key, but defensive against
 * pre-existing corrupt data) is left completely untouched and reported in
 * `couldNotRecompute`, rather than crashing the whole migration or being dropped.
 */
/**
 * A note on the project's "nothing is ever hard-deleted from albums or tracks" rule.
 *
 * A collision is the one place this function must delete. If two old ids recompute to the
 * same new id, they are by definition the same work under the new algorithm, and work_id is
 * a primary key — two rows cannot both keep it. So the losers are merged into a survivor and
 * their rows removed, with every dependent (track, star, playlist entry, queue entry,
 * history row) repointed at the survivor first so nothing is stranded.
 *
 * That is consistent with the rule's intent rather than an exception to it: the rule exists
 * so the system never concludes on its own that music has gone away. Here nothing has gone
 * away — two records of one work become one record of that work, and the user's stars follow
 * it. The alternative, leaving a duplicate row that cannot hold its own identity, would be a
 * corrupt database rather than a safer one.
 */
export function rehashWorkIds(db: Database, recompute: RecomputeWorkId): RehashReport {
  // Phase 1: pure computation from a snapshot taken before any writes. Every
  // recompute() call sees the pre-migration data, including an album's own
  // (unrenamed) work_id used to look up its owning tracks' albumArtist/album.
  const albumRows = db.prepare(
    "SELECT work_id, mbid, album_artist, title FROM albums",
  ).all() as AlbumSnapshotRow[];
  const trackRows = db.prepare(
    "SELECT work_id, album_work_id, mbid, title, disc_no, track_no FROM tracks",
  ).all() as TrackSnapshotRow[];
  const starRows = db.prepare("SELECT work_id, kind FROM stars").all() as StarRow[];
  const playlistItemRows = db.prepare(
    "SELECT playlist_id, position, work_id, kind FROM playlist_items",
  ).all() as PlaylistItemRow[];
  const queueRows = db.prepare("SELECT position, work_id FROM queue").all() as QueueRow[];
  const playHistoryRows = db.prepare("SELECT id, work_id FROM play_history").all() as PlayHistoryRow[];

  const albumByWorkId = new Map(albumRows.map((a) => [a.work_id, a]));

  const albumIdMap = new Map<string, string>();
  for (const a of albumRows) {
    albumIdMap.set(a.work_id, recompute({ kind: "album", mbid: a.mbid, albumArtist: a.album_artist, album: a.title }));
  }

  const trackIdMap = new Map<string, string>();
  const couldNotRecompute: UnrecomputableRow[] = [];
  for (const t of trackRows) {
    const album = albumByWorkId.get(t.album_work_id);
    if (!album) {
      couldNotRecompute.push({
        table: "tracks", workId: t.work_id,
        reason: `owning album ${t.album_work_id} is not present in the mirror`,
      });
      continue;
    }
    trackIdMap.set(t.work_id, recompute({
      kind: "track", mbid: t.mbid, albumArtist: album.album_artist, album: album.title,
      disc: t.disc_no, track: t.track_no, title: t.title,
    }));
  }

  const albumOrTrackNewId = (kind: "album" | "track", oldId: string): string | undefined =>
    kind === "album" ? albumIdMap.get(oldId) : trackIdMap.get(oldId);

  // Phase 2: apply, inside one transaction. Any exception here -- including one
  // thrown directly by recompute() above, which runs before this transaction opens
  // and so is naturally outside it, or one raised by a SQL statement below --
  // leaves the database untouched: recompute() throwing happens before any write,
  // and a throw from within the transaction rolls it back via better-sqlite3.
  const apply = db.transaction(() => {
    db.pragma("defer_foreign_keys = ON");

    let idsChanged = 0;

    // --- tracks: rename/merge work_id, and repoint album_work_id at the album's
    // new id -- both in the same UPDATE, before any album row is renamed. ---
    const trackByOldId = new Map(trackRows.map((t) => [t.work_id, t]));
    const updateTrack = db.prepare("UPDATE tracks SET work_id = ?, album_work_id = ? WHERE work_id = ?");
    const deleteTrack = db.prepare("DELETE FROM tracks WHERE work_id = ?");
    let tracksMerged = 0;
    for (const [newId, oldIds] of groupByNewId(trackIdMap)) {
      const survivor = pickSurvivor(oldIds);
      for (const loser of oldIds) {
        if (loser === survivor) continue;
        deleteTrack.run(loser);
        tracksMerged++;
      }
      const survivorRow = trackByOldId.get(survivor)!;
      const newAlbumId = albumIdMap.get(survivorRow.album_work_id)!;
      updateTrack.run(newId, newAlbumId, survivor);
      if (survivor !== newId) idsChanged++;
    }

    // --- albums: rename/merge work_id. Tracks were already repointed above, so no
    // track references an about-to-be-deleted loser album's old id any more. ---
    const updateAlbum = db.prepare("UPDATE albums SET work_id = ? WHERE work_id = ?");
    const deleteAlbum = db.prepare("DELETE FROM albums WHERE work_id = ?");
    let albumsMerged = 0;
    for (const [newId, oldIds] of groupByNewId(albumIdMap)) {
      const survivor = pickSurvivor(oldIds);
      for (const loser of oldIds) {
        if (loser === survivor) continue;
        deleteAlbum.run(loser);
        albumsMerged++;
      }
      updateAlbum.run(newId, survivor);
      if (survivor !== newId) idsChanged++;
    }

    // --- stars: work_id is itself the primary key, so a collision must dedup: keep
    // one star, drop the rest, never end up with two rows for the same new id. ---
    const starGroups = new Map<string, string[]>();
    for (const s of starRows) {
      const newId = albumOrTrackNewId(s.kind, s.work_id);
      if (!newId) {
        // No album or track row resolves this id, so there is nothing to recompute it
        // from. The star is left on its old id rather than guessed at, and reported —
        // an unreported stale id is exactly the silent wrongness the h1:/h2: generation
        // tag exists to prevent.
        couldNotRecompute.push({
          table: "stars", workId: s.work_id,
          reason: `no ${s.kind} row resolves this id, so it cannot be recomputed`,
        });
        continue;
      }
      const group = starGroups.get(newId);
      if (group) group.push(s.work_id);
      else starGroups.set(newId, [s.work_id]);
    }
    const updateStar = db.prepare("UPDATE stars SET work_id = ? WHERE work_id = ?");
    const deleteStar = db.prepare("DELETE FROM stars WHERE work_id = ?");
    let starsMerged = 0;
    for (const [newId, oldIds] of starGroups) {
      const survivor = pickSurvivor(oldIds);
      for (const loser of oldIds) {
        if (loser === survivor) continue;
        deleteStar.run(loser);
        starsMerged++;
      }
      updateStar.run(newId, survivor);
      if (survivor !== newId) idsChanged++;
    }

    // --- playlist_items / queue / play_history: work_id is not part of any primary
    // key here, so multiple rows sharing one new id needs no dedup -- just update. ---
    const updatePlaylistItem = db.prepare(
      "UPDATE playlist_items SET work_id = ? WHERE playlist_id = ? AND position = ?",
    );
    for (const p of playlistItemRows) {
      const newId = albumOrTrackNewId(p.kind, p.work_id);
      if (!newId) {
        couldNotRecompute.push({
          table: "playlist_items", workId: p.work_id,
          reason: `no ${p.kind} row resolves this id, so it cannot be recomputed`,
        });
        continue;
      }
      if (newId !== p.work_id) {
        updatePlaylistItem.run(newId, p.playlist_id, p.position);
        idsChanged++;
      }
    }

    const updateQueueItem = db.prepare("UPDATE queue SET work_id = ? WHERE position = ?");
    for (const q of queueRows) {
      const newId = trackIdMap.get(q.work_id);
      if (!newId) {
        couldNotRecompute.push({
          table: "queue", workId: q.work_id,
          reason: "no track row resolves this id, so it cannot be recomputed",
        });
        continue;
      }
      if (newId !== q.work_id) {
        updateQueueItem.run(newId, q.position);
        idsChanged++;
      }
    }

    const updateHistoryItem = db.prepare("UPDATE play_history SET work_id = ? WHERE id = ?");
    for (const h of playHistoryRows) {
      const newId = trackIdMap.get(h.work_id);
      if (!newId) {
        couldNotRecompute.push({
          table: "play_history", workId: h.work_id,
          reason: "no track row resolves this id, so it cannot be recomputed",
        });
        continue;
      }
      if (newId !== h.work_id) {
        updateHistoryItem.run(newId, h.id);
        idsChanged++;
      }
    }

    return { idsChanged, albumsMerged, tracksMerged, starsMerged };
  });

  const { idsChanged, albumsMerged, tracksMerged, starsMerged } = apply();

  return {
    albumsExamined: albumRows.length,
    tracksExamined: trackRows.length,
    starsExamined: starRows.length,
    playlistItemsExamined: playlistItemRows.length,
    queueExamined: queueRows.length,
    playHistoryExamined: playHistoryRows.length,
    idsChanged,
    albumsMerged,
    tracksMerged,
    starsMerged,
    couldNotRecompute,
  };
}
