-- When the artwork upgrade last really looked this album up (all its sources answered). The job
-- checks the longest-unchecked albums first, so a run that is stopped -- the Stop button, a
-- restart, an update -- carries on where it left off next time instead of starting again.
ALTER TABLE albums ADD COLUMN art_checked_at TEXT;
