-- Lyrics (optional feature, removable: see docs/lyrics.md). One row per track looked up, found or
-- not, so each song is asked about once; "not found" is asked again after 30 days.
-- body is JSON: [{"t": seconds or null, "text": "..."}].
CREATE TABLE lyrics (
  work_id    TEXT PRIMARY KEY,
  found      INTEGER NOT NULL,
  synced     INTEGER NOT NULL DEFAULT 0,
  source     TEXT,
  body       TEXT,
  checked_at TEXT NOT NULL
);
