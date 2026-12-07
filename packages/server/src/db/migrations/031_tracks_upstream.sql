-- Finding a file's other rows by the file itself.
--
-- The library check asks "where else is this file?" (tracks.upstream_id) once for every copy a
-- fix removes and every song an undo moves home, and its copies search groups every track by
-- file. With no index each question walked the whole catalogue: one finding of 3,000 copies took
-- 8.5 s on a Mac, longer on the Pi, and the server answered nothing meanwhile -- the wall, the
-- companion, /api/stream. With it, tens of milliseconds.
CREATE INDEX tracks_upstream ON tracks (upstream_id);
