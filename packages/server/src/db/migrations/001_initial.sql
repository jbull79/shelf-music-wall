CREATE TABLE sources (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('local','smb')),
  label        TEXT NOT NULL,
  path         TEXT NOT NULL,
  smb_host     TEXT,
  smb_share    TEXT,
  smb_user     TEXT,
  smb_domain   TEXT,
  smb_subpath  TEXT,
  cred_ref     TEXT,
  state        TEXT NOT NULL DEFAULT 'connected'
               CHECK (state IN ('connected','degraded','reconnecting','offline')),
  last_ok_at   TEXT,
  last_error   TEXT,
  enabled      INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE albums (
  work_id       TEXT PRIMARY KEY,
  mbid          TEXT,
  album_artist  TEXT NOT NULL,
  title         TEXT NOT NULL,
  year          INTEGER,
  disc_count    INTEGER NOT NULL DEFAULT 1,
  track_count   INTEGER NOT NULL DEFAULT 0,
  duration_s    INTEGER NOT NULL DEFAULT 0,
  upstream_id   TEXT,
  art_hash      TEXT,
  source_id     INTEGER REFERENCES sources(id),
  added_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  missing_since TEXT
);
CREATE INDEX albums_sort ON albums (album_artist, year, title);
CREATE INDEX albums_missing ON albums (missing_since);

CREATE TABLE tracks (
  work_id       TEXT PRIMARY KEY,
  album_work_id TEXT NOT NULL REFERENCES albums(work_id),
  mbid          TEXT,
  title         TEXT NOT NULL,
  artist        TEXT NOT NULL,
  disc_no       INTEGER NOT NULL DEFAULT 1,
  track_no      INTEGER NOT NULL DEFAULT 0,
  duration_s    INTEGER NOT NULL DEFAULT 0,
  path          TEXT,
  format        TEXT,
  samplerate    INTEGER,
  bit_depth     INTEGER,
  upstream_id   TEXT,
  source_id     INTEGER REFERENCES sources(id),
  missing_since TEXT
);
CREATE INDEX tracks_album ON tracks (album_work_id, disc_no, track_no);

CREATE TABLE stars (
  work_id    TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('album','track')),
  starred_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE playlists (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE playlist_items (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  work_id     TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('album','track')),
  added_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (playlist_id, position)
);

CREATE TABLE queue (
  position INTEGER PRIMARY KEY,
  work_id  TEXT NOT NULL,
  source   TEXT NOT NULL
);

CREATE TABLE play_history (
  id        INTEGER PRIMARY KEY,
  work_id   TEXT NOT NULL,
  played_at TEXT NOT NULL DEFAULT (datetime('now')),
  sink      TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX play_history_work ON play_history (work_id, played_at);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);

INSERT INTO settings (key, value) VALUES ('spine_theme', 'slice');
INSERT INTO sources (kind, label, path, state) VALUES ('local', 'Local library', '/music', 'connected');
