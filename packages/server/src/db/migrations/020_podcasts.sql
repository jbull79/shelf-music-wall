-- Podcasts (P7 Task 53, spec 2026-09-26-podcasts-design.md).
--
-- Kept apart from the music catalogue on purpose: an episode is not an album track, and pouring
-- episodes into `tracks` would drag them through library sync, missing-album detection, hiding and
-- Top 20. A show is ours once subscribed, like a kept station.
--
-- AUTOINCREMENT on both, unlike most tables here: the queue table and the player refer to episodes
-- as `episode:<id>`, and SQLite would otherwise hand an unsubscribed show's ids to the next show --
-- a restored queue would then quietly play a stranger's episode.
--
--   subscribed_at   ISO-8601 from the server clock. "New" is unplayed AND published_at > this,
--                   so a back catalogue is playable but never a wall of "new". Derived, never stored.
--   etag, last_modified   for conditional re-reads: a feed that has not changed costs a 304.
--   last_error      the last refresh failure in words, cleared by the next success.
CREATE TABLE podcast_shows (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  feed_url          TEXT NOT NULL UNIQUE,
  title             TEXT NOT NULL,
  author            TEXT,
  description       TEXT,
  artwork_url       TEXT,
  art_hash          TEXT,
  label_colours     TEXT,
  subscribed_at     TEXT NOT NULL,
  last_refreshed_at TEXT,
  last_error        TEXT,
  etag              TEXT,
  last_modified     TEXT
);

-- One row per episode the feed has ever listed. (show_id, guid) is unique, so re-reading a feed
-- updates rather than duplicates. Listening state lives on the row:
--   position_s       where to resume; 0 once played.
--   played_at        set at the played threshold (last 30 s or 95%) or on "Mark played".
--   audio_failed_at  the host refused or could not be reached last time; greys the row. Cleared by
--                    the next successful fetch, or when the feed gives the episode a new audio URL.
CREATE TABLE podcast_episodes (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  show_id         INTEGER NOT NULL REFERENCES podcast_shows(id) ON DELETE CASCADE,
  guid            TEXT NOT NULL,
  title           TEXT NOT NULL,
  published_at    TEXT,
  duration_s      INTEGER,
  audio_url       TEXT NOT NULL,
  description     TEXT,
  position_s      REAL NOT NULL DEFAULT 0,
  played_at       TEXT,
  last_played_at  TEXT,
  audio_failed_at TEXT,
  UNIQUE (show_id, guid)
);
CREATE INDEX podcast_episodes_show ON podcast_episodes (show_id, published_at);

-- Off by default: not everyone wants podcasts. Switching off keeps every row above.
INSERT INTO settings (key, value) VALUES ('podcasts_enabled', 'off');
INSERT INTO settings (key, value) VALUES ('podcast_on_end', 'stop');
