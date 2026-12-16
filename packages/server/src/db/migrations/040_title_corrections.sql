-- A Shelf-side correction may set a song's title (2026-12-09): an iPod's untitled copies
-- (DBUJ.mp3, titled "DBUJ") named from the release's track list by length. SQLite cannot change
-- a CHECK in place, so the table is rebuilt with every row kept.
CREATE TABLE library_corrections_new (
  upstream_id TEXT NOT NULL,
  field TEXT NOT NULL CHECK (field IN ('artist', 'albumArtist', 'disc', 'track', 'title')),
  value TEXT NOT NULL,
  was TEXT NOT NULL,
  finding_id TEXT NOT NULL,
  made_at TEXT NOT NULL,
  PRIMARY KEY (upstream_id, field)
);
INSERT INTO library_corrections_new (upstream_id, field, value, was, finding_id, made_at)
  SELECT upstream_id, field, value, was, finding_id, made_at FROM library_corrections;
DROP TABLE library_corrections;
ALTER TABLE library_corrections_new RENAME TO library_corrections;
CREATE INDEX library_corrections_finding ON library_corrections (finding_id);
