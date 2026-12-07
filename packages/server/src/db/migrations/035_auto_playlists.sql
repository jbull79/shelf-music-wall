-- Playlists Shelf makes and refills itself (collection/moods.ts): Recently played, Sunday
-- music and the other moods. `auto` names which; NULL for a person's own playlist.
ALTER TABLE playlists ADD COLUMN auto TEXT;
CREATE UNIQUE INDEX playlists_auto ON playlists(auto) WHERE auto IS NOT NULL;
