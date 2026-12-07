-- The library check's findings: problems the catalogue shows (a file on two albums, a merge
-- whose pieces clash, a cover borrowed from another artist), kept so a tick or a fix survives
-- a restart. A finding stays until it is fixed or no longer true; a fixed one is shown for a
-- day. Nothing here is the catalogue itself.
CREATE TABLE library_findings (
  id        TEXT PRIMARY KEY,
  kind      TEXT NOT NULL,
  subject   TEXT NOT NULL,
  detail    TEXT NOT NULL,
  ticked    INTEGER NOT NULL DEFAULT 1,
  found_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  fixed_at  TEXT NULL,
  error     TEXT NULL
);
