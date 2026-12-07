-- A show's former feed addresses. Apple's directory keeps listing a feed's old address long after
-- the feed has moved (a subscribe that redirected, or a refresh that followed a 301), so the old
-- one is kept here: subscribing to it finds the existing show, and the charts and search can
-- say "Subscribed" for it.
CREATE TABLE podcast_feed_aliases (
  url     TEXT PRIMARY KEY,
  show_id INTEGER NOT NULL REFERENCES podcast_shows(id) ON DELETE CASCADE
);
