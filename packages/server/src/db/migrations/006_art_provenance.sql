-- Where an album's artwork came from, and whether a person has ruled on it.
--
-- P4a replaces artwork that is too small, and it only does so when it is confident the release
-- matches. Confident is not certain. Until now nothing recorded which albums had been changed
-- or offered any way back, which left the promise half-kept: "if we are not sure we leave your
-- art alone" is only trustworthy if being wrong is also recoverable.
--
--   art_source      NULL or 'library' -- whatever the music index served.
--                   'remote:<provider>:<id>' -- fetched, with enough to identify the match.
--   art_upgraded_at when that happened, so the newest changes can be reviewed first.
--   art_locked      a person has ruled on this album; the upgrade job must never touch it
--                   again. Set by reverting, and deliberately not cleared by anything
--                   automatic -- the whole point is that their decision outlives the next run.
ALTER TABLE albums ADD COLUMN art_source TEXT;
ALTER TABLE albums ADD COLUMN art_upgraded_at TEXT;
ALTER TABLE albums ADD COLUMN art_locked INTEGER NOT NULL DEFAULT 0;
