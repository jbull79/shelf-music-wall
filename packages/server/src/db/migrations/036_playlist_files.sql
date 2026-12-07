-- Playlist files found in the library (spec 2026-10-24, "Playlist files become playlists"), read
-- straight from the share and never written. Each is sorted once per version of its contents:
-- 'own' (an album's own track list, ignored), 'stray' (a list in an album's folder naming songs
-- from elsewhere, suggested to move), 'offered' (a playlist, waiting for a yes), 'added' (made
-- into the playlist `playlist_id`, from the contents `added_hash`), 'ignored' (a person said so;
-- remembered). `name` and `entries` (JSON) are what the file said, so an Add needs no second read
-- of the share; `found` is how many of its songs the playlist was built with.
CREATE TABLE playlist_files (
  path TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('own', 'stray', 'offered', 'added', 'ignored')),
  name TEXT NOT NULL,
  entries TEXT NOT NULL,
  playlist_id INTEGER NULL REFERENCES playlists(id) ON DELETE SET NULL,
  added_hash TEXT NULL,
  found INTEGER NOT NULL DEFAULT 0,
  seen_at TEXT NOT NULL
);
