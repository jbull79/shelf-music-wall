-- Podcast groups: the show's category from its feed (Apple's name, e.g. "Comedy"), so the podcasts
-- shelf can stand shows in groups. NULL until the feed is next read; a refresh of a show with no
-- category skips the conditional request once so an unchanged feed (304) still fills it in.
ALTER TABLE podcast_shows ADD COLUMN category TEXT;
