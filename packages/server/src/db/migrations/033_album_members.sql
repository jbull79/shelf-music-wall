-- Songs the library check looked up because they are tagged onto an artist's album but sung by
-- another act (2026-10-24). 'member': the release has it -- a guest track the credit does not
-- show -- and the sync keeps it on its album. 'not': the release does not, and it is listed for
-- fixing in the files.
CREATE TABLE album_members (
  upstream_id TEXT PRIMARY KEY,
  verdict TEXT NOT NULL CHECK (verdict IN ('member', 'not')),
  checked_at TEXT NOT NULL
);
