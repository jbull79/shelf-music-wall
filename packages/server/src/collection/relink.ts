import type { Database } from "better-sqlite3";
import { repointWorkId } from "../catalog/repoint.js";
import type { CatalogAlbum, CatalogTrack, createCatalogStore } from "../catalog/store.js";

export interface RelinkCandidate {
  id: number;
  missingWorkId: string;
  candidateWorkId: string;
  score: number;
  detectedAt: string;
  state: "pending" | "confirmed" | "rejected";
}

/**
 * Above this, a pair is worth showing to a person. Deliberately high: an unresolved
 * missing album keeps rendering as offline, which is already correct and costs nothing,
 * whereas a wrong suggestion someone accepts moves their stars onto the wrong record and
 * is not obviously undoable.
 */
export const MATCH_THRESHOLD = 0.72;

/** Same normalisation family as workId's, but only ever used for comparison. */
const norm = (s: string): string =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

/** Character-level similarity, 0..1. Cheap Levenshtein — titles are short. */
function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const cur = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev.splice(0, prev.length, ...cur);
  }
  return 1 - prev[b.length]! / Math.max(a.length, b.length);
}

/**
 * How strongly `b` looks like a re-tagged `a`, 0..1.
 *
 * Scored on what survives a tag edit. Durations are the strongest signal by far -- someone
 * fixing a spelling does not change how long the music is -- so they carry the most weight,
 * and a matching MusicBrainz id settles it outright.
 */
export function scoreMatch(
  a: CatalogAlbum, aTracks: readonly CatalogTrack[],
  b: CatalogAlbum, bTracks: readonly CatalogTrack[],
): number {
  if (a.mbid && b.mbid) return a.mbid === b.mbid ? 1 : 0;

  // A different number of tracks is a different release far more often than it is a
  // re-tag, and comparing durations position-by-position stops meaning anything.
  if (aTracks.length === 0 || aTracks.length !== bTracks.length) return 0;

  const durA = [...aTracks].sort((x, y) => x.disc - y.disc || x.track - y.track).map((t) => t.durationS);
  const durB = [...bTracks].sort((x, y) => x.disc - y.disc || x.track - y.track).map((t) => t.durationS);
  const perTrack = durA.map((d, i) => {
    const other = durB[i]!;
    if (d === 0 && other === 0) return 1;
    return 1 - Math.min(1, Math.abs(d - other) / Math.max(d, other, 1));
  });
  const durationScore = perTrack.reduce((s, v) => s + v, 0) / perTrack.length;

  const artistScore = similarity(norm(a.albumArtist), norm(b.albumArtist));
  const titleScore = similarity(norm(a.title), norm(b.title));

  if (isCompilation(a.albumArtist) && isCompilation(b.albumArtist)) {
    // "Various Artists" carries no information -- every compilation shares it, so its artist
    // score is a free 0.15 -- and unrelated compilations of three-minute pop songs have
    // coincidentally similar durations. Either signal alone waves junk through ("Now 74"
    // matched "French Cafe Songs" at 78%). So the artist score is dropped and the title, the
    // one thing that actually separates two compilations, is made to carry equal weight with
    // duration: a match now needs both the songs and the name to agree.
    return durationScore * 0.5 + titleScore * 0.5;
  }

  return durationScore * 0.7 + artistScore * 0.15 + titleScore * 0.15;
}

/** "Various Artists" and its usual spellings -- the marker that an album's artist says nothing. */
const COMPILATION = /^\s*(various(\s+artists?)?|v\.?\s*a\.?|v\s*\/\s*a)\s*$/i;
function isCompilation(albumArtist: string): boolean {
  return COMPILATION.test(albumArtist);
}

export function createRelink(deps: {
  db: Database;
  store: ReturnType<typeof createCatalogStore>;
}) {
  const { db, store } = deps;

  const toCandidate = (r: {
    id: number; missing_work_id: string; candidate_work_id: string;
    score: number; detected_at: string; state: RelinkCandidate["state"];
  }): RelinkCandidate => ({
    id: r.id, missingWorkId: r.missing_work_id, candidateWorkId: r.candidate_work_id,
    score: r.score, detectedAt: r.detected_at, state: r.state,
  });

  const repoint = (from: string, to: string): void => repointWorkId(db, from, to);

  return {
    /**
     * Scores every missing album against every present one and records the pairs worth
     * proposing.
     *
     * Reads both sides out of the catalog rather than being handed this sync's missing and
     * added lists: a candidate that appears one cycle and is confirmed three days later has
     * to survive restarts, and re-running this must not stack up duplicates. Idempotent by
     * way of the UNIQUE pair, which also means a rejected pair is never proposed again.
     */
    detect(): RelinkCandidate[] {
      // A pending relink is only meaningful while its missing side is still missing. Prune the
      // ones whose album has come back (a reconnected share) or been purged -- otherwise a NAS
      // that drops and returns leaves phantom "missing -> lookalike" pairs in the panel forever,
      // which is exactly what "albums still appear as missing" was.
      db.prepare(
        "DELETE FROM relink_candidates WHERE state = 'pending' AND missing_work_id NOT IN "
        + "(SELECT work_id FROM albums WHERE missing_since IS NOT NULL)",
      ).run();

      const all = store.listAlbums();
      const missing = all.filter((a) => a.missingSince !== null);
      const present = all.filter((a) => a.missingSince === null);
      if (missing.length === 0 || present.length === 0) return [];

      const tracksOf = new Map<string, CatalogTrack[]>();
      const load = (workId: string): CatalogTrack[] => {
        let t = tracksOf.get(workId);
        if (!t) { t = store.listTracks(workId); tracksOf.set(workId, t); }
        return t;
      };

      const insert = db.prepare(
        "INSERT INTO relink_candidates (missing_work_id, candidate_work_id, score) VALUES (?, ?, ?) "
        + "ON CONFLICT (missing_work_id, candidate_work_id) DO NOTHING",
      );

      const made: RelinkCandidate[] = [];
      const tx = db.transaction(() => {
        for (const gone of missing) {
          let best: { album: CatalogAlbum; score: number } | null = null;
          for (const here of present) {
            const score = scoreMatch(gone, load(gone.workId), here, load(here.workId));
            if (score >= MATCH_THRESHOLD && (best === null || score > best.score)) {
              best = { album: here, score };
            }
          }
          // Only the best match is proposed. Offering a list invites picking the wrong one,
          // and the whole point of the threshold is that a bad suggestion costs more than
          // no suggestion.
          if (best) insert.run(gone.workId, best.album.workId, best.score);
        }
      });
      tx();

      for (const row of db.prepare(
        "SELECT * FROM relink_candidates WHERE state = 'pending' ORDER BY score DESC",
      ).all() as Parameters<typeof toCandidate>[0][]) {
        made.push(toCandidate(row));
      }
      return made;
    },

    /** Pending proposals, with both albums resolved so the UI can show what it is asking. */
    list(): (RelinkCandidate & { missing: CatalogAlbum; candidate: CatalogAlbum })[] {
      const rows = db.prepare(
        "SELECT * FROM relink_candidates WHERE state = 'pending' ORDER BY score DESC",
      ).all() as Parameters<typeof toCandidate>[0][];
      return rows
        .map((r) => {
          const c = toCandidate(r);
          return {
            ...c,
            missing: store.getAlbum(c.missingWorkId),
            candidate: store.getAlbum(c.candidateWorkId),
          };
        })
        // A proposal is only worth showing while its missing side is *still* missing and its
        // candidate still exists. This is the guarantee the panel needs regardless of when the
        // detect() prune last ran: a share that reconnects between cycles must not flash stale
        // "missing" pairs at anyone. Both sides are non-null past this filter.
        .filter(
          (c): c is typeof c & { missing: CatalogAlbum; candidate: CatalogAlbum } =>
            c.missing != null && c.missing.missingSince !== null && c.candidate != null,
        );
    },

    /**
     * Accepts a proposal: everything attached to the old album and its tracks moves to the
     * new ones. Tracks are paired by disc and track number, which is what a tag edit leaves
     * alone; a track with no counterpart keeps its star on the old id rather than having it
     * guessed onto the wrong song.
     */
    confirm(id: number): { moved: number } {
      const row = db.prepare("SELECT * FROM relink_candidates WHERE id = ? AND state = 'pending'")
        .get(id) as Parameters<typeof toCandidate>[0] | undefined;
      if (!row) return { moved: 0 };

      const from = store.getAlbum(row.missing_work_id);
      const to = store.getAlbum(row.candidate_work_id);
      if (!from || !to) return { moved: 0 };

      const oldTracks = store.listTracks(from.workId);
      const newTracks = store.listTracks(to.workId);
      const key = (t: CatalogTrack): string => `${t.disc}/${t.track}`;
      const newByKey = new Map(newTracks.map((t) => [key(t), t]));

      let moved = 0;
      const tx = db.transaction(() => {
        repoint(from.workId, to.workId);
        moved++;
        for (const t of oldTracks) {
          const match = newByKey.get(key(t));
          if (!match) continue;
          repoint(t.workId, match.workId);
          moved++;
        }
        db.prepare("UPDATE relink_candidates SET state = 'confirmed' WHERE id = ?").run(id);
        // Any other proposal touching either side is now answered. Both directions matter:
        // one missing album cannot be two present ones, and two missing albums cannot both
        // be the re-tag of the same present one -- confirming both would merge the stars of
        // two different records onto one.
        db.prepare(
          "UPDATE relink_candidates SET state = 'rejected' "
          + "WHERE state = 'pending' AND (missing_work_id = ? OR candidate_work_id = ?)",
        ).run(from.workId, to.workId);
      });
      tx();
      return { moved };
    },

    /** Declines a proposal. Nothing moves; the missing album keeps rendering as offline. */
    reject(id: number): void {
      db.prepare("UPDATE relink_candidates SET state = 'rejected' WHERE id = ? AND state = 'pending'")
        .run(id);
    },

    /** Missing albums with no proposal outstanding — the ones a person may want gone. */
    cleanupList(): CatalogAlbum[] {
      const pending = new Set(
        (db.prepare("SELECT missing_work_id FROM relink_candidates WHERE state = 'pending'")
          .all() as { missing_work_id: string }[]).map((r) => r.missing_work_id),
      );
      return store.listAlbums()
        .filter((a) => a.missingSince !== null && !pending.has(a.workId));
    },

    /**
     * One of two hard deletes in the system -- confirming an album merge
     * (`catalog/albumMerges.ts`) is the other -- and both happen only in response to an
     * explicit human confirmation. Everything automatic stamps missing_since and stops there — the wall
     * must never decide on its own that someone's music is gone.
     */
    purge(workId: string): { deleted: boolean } {
      const album = store.getAlbum(workId);
      if (!album || album.missingSince === null) return { deleted: false };

      const tx = db.transaction(() => {
        const trackIds = store.listTracks(workId).map((t) => t.workId);
        const del = (table: string, ids: string[]): void => {
          if (ids.length === 0) return;
          const q = ids.map(() => "?").join(",");
          db.prepare(`DELETE FROM ${table} WHERE work_id IN (${q})`).run(...ids);
        };
        const every = [workId, ...trackIds];
        for (const table of ["stars", "playlist_items", "queue", "play_history"]) del(table, every);
        db.prepare("DELETE FROM tracks WHERE album_work_id = ?").run(workId);
        db.prepare("DELETE FROM albums WHERE work_id = ?").run(workId);
        db.prepare("DELETE FROM relink_candidates WHERE missing_work_id = ? OR candidate_work_id = ?")
          .run(workId, workId);
      });
      tx();
      return { deleted: true };
    },
  };
}
