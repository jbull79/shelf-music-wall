-- Files cut short (2026-11-17: 2-12 Feel The Tide stopped at 3:07 of 3:41 and its album ended).
-- `file_heads`: what each MP3's Xing/Info header promises against what the file holds, kept per
-- size and modified time so a file is read again only once it changes. `promised` is NULL for a
-- file whose header does not say.
CREATE TABLE file_heads (
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  mtime_ms REAL NOT NULL,
  promised INTEGER NULL,
  have INTEGER NULL
);
-- `ended_early`: a song the player heard stop well short of its length while its music answered,
-- any format. Forgotten once it plays to its end, or its length changes (a fresh copy).
CREATE TABLE ended_early (
  work_id TEXT PRIMARY KEY,
  stopped_at_s REAL NOT NULL,
  duration_s REAL NOT NULL,
  at TEXT NOT NULL
);
