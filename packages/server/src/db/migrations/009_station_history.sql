-- What a station has played, as it says so.
--
-- A station's spine has nothing behind it: no tracklist, no sleeve, nothing to fold out to.
-- This is what gives it contents. Every ICY title the stream announces is kept, newest first,
-- so a station's panel reads like an album's tracklist -- except it is a history rather than
-- a running order, and it is the only such thing a live stream can have.
--
-- Bounded per station rather than forever. This is a wall display, not an archive, and a
-- station left playing for a week would otherwise put a hundred thousand rows in a database
-- that lives on an SD card.
--
--   title        the cleaned StreamTitle. Untrusted text from a stranger's server: capped and
--                stripped before it ever reaches this column (see radio/icy.ts).
--   first_heard  when this title was first announced in the current run of it.
--   last_heard   bumped when the same title is re-announced, which stations do constantly.
--                Two separate plays of a track are two rows; one play re-announced is one.
CREATE TABLE station_history (
  station_id  INTEGER NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  stream_url  TEXT,
  first_heard TEXT NOT NULL DEFAULT (datetime('now')),
  last_heard  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The only query this table serves: newest first, for one station.
CREATE INDEX station_history_recent ON station_history (station_id, id DESC);
