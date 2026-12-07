-- Each song filed under the source whose folder holds its file, the nearest folder winning, and
-- each album under the source most of its songs are on (2026-10-26). Until now the sync filed
-- everything under the local source, whose folder (/music) holds the NAS share's (/music/nas/2):
-- an offline share's albums never showed greyed, and counted as local ones the sync could mark
-- missing while /music answered. The sync files new rows itself (catalog/sync.ts); this files the
-- rows already there, missing ones too. Rows detached from a removed share (NULL) stay detached.
UPDATE tracks SET source_id = COALESCE((
  SELECT s.id FROM sources s
  WHERE tracks.path = rtrim(s.path, '/')
     OR substr(tracks.path, 1, length(rtrim(s.path, '/')) + 1) = rtrim(s.path, '/') || '/'
  ORDER BY length(rtrim(s.path, '/')) DESC
  LIMIT 1
), source_id)
WHERE path IS NOT NULL AND source_id IS NOT NULL;

UPDATE albums SET source_id = COALESCE((
  SELECT t.source_id FROM tracks t
  WHERE t.album_work_id = albums.work_id AND t.source_id IS NOT NULL
  GROUP BY t.source_id
  ORDER BY COUNT(*) DESC, MIN(t.rowid)
  LIMIT 1
), source_id)
WHERE source_id IS NOT NULL;
