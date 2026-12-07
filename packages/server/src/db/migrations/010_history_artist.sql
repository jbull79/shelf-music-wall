-- The artist, kept apart from the title.
--
-- 009 stored whatever the station put in StreamTitle, whole. Against a real station that
-- turned out to be wrong twice over: Virgin Radio sends a tilde-delimited record whose
-- elapsed-seconds and timestamp fields tick every thirty seconds, so one play of one song
-- became three rows -- the de-duplication compared strings that were never equal for long.
--
-- Splitting title from artist fixes the duplication as a side effect of doing the right thing
-- anyway: a fold-out that reads like a tracklist wants the two apart.
ALTER TABLE station_history ADD COLUMN artist TEXT;
