-- "Every album called X is one album, by Y."
--
-- A real collection shatters albums that the tags describe badly: files carrying an `album`
-- and a different `artist` per track, with no ALBUMARTIST, become one album per artist.
-- Measured on this library: 3996 albums behind 583 distinct titles, with "Dancefloor
-- Sweetest Anthems" alone becoming 84 rows. Neither the index's tag grouping nor its folder
-- grouping fixes it (see P5 Task 39 for both measurements), and nothing automatic can tell
-- that case apart from the three unrelated albums here called "Greatest Hits".
--
-- So a person decides, once, per title -- and the decision is stored as a RULE rather than as
-- its result. A merge applied by rewriting rows would be undone by the very next sync, which
-- recomputes work_ids from the same unchanged tags. Stored as a rule, it is applied where the
-- work_id is computed, and it folds in files that arrive years later without asking again.
CREATE TABLE album_merges (
  title_normalised TEXT PRIMARY KEY,
  -- The artist every album with this title should be filed under; "Various Artists" when the
  -- fragments disagree, which is the usual case. NULL means the opposite decision: these are
  -- genuinely different albums, never propose this title again.
  album_artist     TEXT,
  decided_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
