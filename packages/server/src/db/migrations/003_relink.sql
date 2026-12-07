-- A re-tagged album gets a new work_id: the old row is stamped missing and its stars,
-- playlist entries, queue position and play history are stranded on an id nothing points
-- at any more. The correspondence cannot be derived -- Navidrome's album id and its
-- reported path are both tag-derived, confirmed empirically -- so the system proposes and
-- a person confirms. See spec §5.2.
--
-- Rows are proposals, not facts. Nothing here changes the catalog until someone confirms.
CREATE TABLE relink_candidates (
  id                INTEGER PRIMARY KEY,
  missing_work_id   TEXT NOT NULL,
  candidate_work_id TEXT NOT NULL,
  score             REAL NOT NULL,
  detected_at       TEXT NOT NULL DEFAULT (datetime('now')),
  state             TEXT NOT NULL DEFAULT 'pending'
                      CHECK (state IN ('pending', 'confirmed', 'rejected')),
  -- Re-detecting the same pair must not stack up duplicates, and a pair the user has
  -- already rejected must stay rejected rather than being proposed again next sync.
  UNIQUE (missing_work_id, candidate_work_id)
);

-- No foreign keys to albums on purpose: purge() hard-deletes an album row, and these
-- proposals must survive long enough to record that the decision was made.
CREATE INDEX relink_candidates_state ON relink_candidates (state);
