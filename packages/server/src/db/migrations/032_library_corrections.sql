-- The Shelf's own corrections to what the music index says about a file (library check
-- overhaul, 2026-10-23). The Shelf cannot write the NAS, so a fix for a wrong song artist, an
-- unnumbered disc or song, or one singer filed as Various Artists is kept here, keyed by the
-- index's id for the file, and applied at every sync before ids are worked out. `was` is the
-- tag the fix replaced: once the file's own tag differs, someone fixed it at the source and the
-- correction is dropped.
CREATE TABLE library_corrections (
  upstream_id TEXT NOT NULL,
  field TEXT NOT NULL CHECK (field IN ('artist', 'albumArtist', 'disc', 'track')),
  value TEXT NOT NULL,
  was TEXT NOT NULL,
  finding_id TEXT NOT NULL,
  made_at TEXT NOT NULL,
  PRIMARY KEY (upstream_id, field)
);
CREATE INDEX library_corrections_finding ON library_corrections (finding_id);

-- A fix that could not be sure says why, and is not tried again by Fix all until a sync
-- changes its album (unsure_sig: the album's songs as the fix saw them).
ALTER TABLE library_findings ADD COLUMN unsure TEXT NULL;
ALTER TABLE library_findings ADD COLUMN unsure_sig TEXT NULL;

-- Files a fix (or an undo) changed, waiting for the sync that gives them their new ids: that
-- sync's check moves what a person attached to each file's leftover rows onto the row it
-- produced, then forgets the file. Kept here, not in memory, so a restart between a fix and its
-- sync loses nothing (final review I2).
CREATE TABLE library_moves (
  upstream_id TEXT PRIMARY KEY,
  marked_at TEXT NOT NULL
);
