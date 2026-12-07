-- Radio stations the listener has kept.
--
-- The radio shelf is not the directory. Radio Browser lists tens of thousands of stations and
-- putting them on a wall would be a search results page, not a shelf; what belongs here is what
-- someone chose to keep, exactly as the album shelf is the collection rather than everything
-- the music index can see. Browsing happens in a sheet and writes a row here when it lands.
--
-- A station is ours once kept. `provider` and `provider_ref` record where it was found so a
-- later look-up can refresh it, but the row survives the directory going away, changing its
-- ids, or dropping the station -- the same rule the catalogue follows for albums.
--
--   provider      'radiobrowser', 'manual' for a typed URL, 'wrapi' if a licence ever arrives.
--   provider_ref  the directory's own id (Radio Browser's stationuuid). NULL when typed by hand.
--   bearers       JSON array of {kind, url, codec, bitrate}. A list because a station can be
--                 reachable more than one way -- IP now, DAB or FM if a tuner is ever fitted --
--                 and it is never queried piecewise, only read whole with its station.
--   available     the directory's own verdict where it has one (Radio Browser votes across
--                 test servers in several countries), so the shelf can grey out a dead station
--                 without us having probed anything.
CREATE TABLE stations (
  id             INTEGER PRIMARY KEY,
  provider       TEXT NOT NULL,
  provider_ref   TEXT,
  name           TEXT NOT NULL,
  genre          TEXT,
  country_code   TEXT,
  logo_url       TEXT,
  bearers        TEXT NOT NULL DEFAULT '[]',
  available      INTEGER NOT NULL DEFAULT 1,
  added_at       TEXT NOT NULL DEFAULT (datetime('now')),
  last_played_at TEXT
);

-- Keeping the same station twice is a no-op, not a second spine. Partial, because a typed
-- station has no ref and any number of those may exist.
CREATE UNIQUE INDEX stations_provider_ref
  ON stations (provider, provider_ref) WHERE provider_ref IS NOT NULL;

CREATE INDEX stations_name ON stations (name);

-- Radio Browser asks clients to POST every play to /json/url/<uuid> so it can rank stations by
-- popularity. That is a record of what someone listens to, leaving the house, so it is off
-- until asked for rather than on because the directory would prefer it.
INSERT INTO settings (key, value) VALUES ('radio_report_plays', '0');
