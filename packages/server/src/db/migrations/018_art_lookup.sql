-- What the artwork upgrade searches for, and what it matched.
--
-- The upgrade cleans an album's name before searching ("Now 55 - CD 2" -> "Now 55", disc 2).
-- These columns let a person override that per album without touching the album's own name,
-- which the library owns. NULL means automatic: worked out from the tags on every run, so
-- better cleaning rules later reach every album nobody has overridden.
--
--   art_lookup_artist  search as this artist instead of the automatic one
--   art_lookup_title   search as this title instead of the automatic one
--   art_lookup_disc    this album is disc N of a set (for the track-count check)
--   art_matched_as     what a replacement was found as, shown in the review list
ALTER TABLE albums ADD COLUMN art_lookup_artist TEXT;
ALTER TABLE albums ADD COLUMN art_lookup_title TEXT;
ALTER TABLE albums ADD COLUMN art_lookup_disc INTEGER;
ALTER TABLE albums ADD COLUMN art_matched_as TEXT;
