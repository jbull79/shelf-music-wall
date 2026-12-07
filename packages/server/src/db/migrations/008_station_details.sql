-- The rest of what the directory already told us about a station.
--
-- 007 kept the first tag and threw the rest away, along with the homepage, the language and
-- the region. That was enough to draw a spine and nothing else, and it made the station
-- fold-out a spec sheet -- there was simply no material to show. All of this arrives in the
-- same search response we were already making, so keeping it costs nothing.
--
--   homepage  the station's own site. Not opened from the wall, and not fetched by us; it is
--             the only thread to pull on if a per-station integration is ever worth writing.
--   language  comma-separated, as the directory gives it.
--   region    Radio Browser calls this `state` (England, Bavaria). Named region here because
--             `state` already means a connection state everywhere else in this schema.
--   tags      JSON array, the whole list. `genre` stays as the first one, which is all a
--             spine subtitle has room for.
ALTER TABLE stations ADD COLUMN homepage TEXT;
ALTER TABLE stations ADD COLUMN language TEXT;
ALTER TABLE stations ADD COLUMN region TEXT;
ALTER TABLE stations ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
