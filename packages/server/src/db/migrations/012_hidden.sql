-- Removing something from the shelf without deleting the files.
--
-- Until now an album left the shelf only when its files vanished: the sync stamped
-- missing_since, and a person confirmed a purge. That is right for music that has genuinely
-- gone, and useless for music that is still on disk but not wanted on the wall -- a bad rip, a
-- duplicate, a pile of test fixtures. There was no way to say "I know it is there; hide it".
--
-- hidden_at is that. Set when a person hides an album or a track, and -- the important part --
-- never written by upsertAlbum/upsertTrack, so a re-sync that re-reports the file leaves the
-- decision standing. The file being present is exactly the case this exists for; the sync must
-- not treat presence as a reason to un-hide.
--
-- Distinct from missing_since on purpose. Missing is the world's doing and recoverable by the
-- world (the file returns). Hidden is a person's doing and recoverable only by a person.
ALTER TABLE albums ADD COLUMN hidden_at TEXT;
ALTER TABLE tracks ADD COLUMN hidden_at TEXT;

CREATE INDEX albums_hidden ON albums (hidden_at);
