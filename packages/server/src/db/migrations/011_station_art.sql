-- A station's own logo, once we have fetched and cached it.
--
-- Radio Browser reports a `favicon` for many stations. Rendering that URL from the page would
-- have meant every station's operator seeing this house's IP address every time the shelf drew
-- -- a tracking beacon per spine, on a device that sits on a wall all day. So the server
-- fetches it once, runs it through the same pipeline as album art, and serves it from here.
--
-- The cached art is keyed `st:<id>` rather than `station:<id>`: the art cache's work-id rule
-- allows a prefix of at most four characters, and relaxing a path-safety regex for the sake of
-- a nicer-looking key is a poor trade.
--
--   art_hash       null when there is no usable logo, which is the common case -- plenty of
--                  stations list a 32px favicon or a dead link. The shelf draws its seeded
--                  spine then, exactly as it does for a playlist.
--   logo_px        the shorter side of what was fetched, so a later pass can reconsider.
--   label_colours  per-theme, decided from the rendered spine, same as an album's.
ALTER TABLE stations ADD COLUMN art_hash TEXT;
ALTER TABLE stations ADD COLUMN logo_px INTEGER;
ALTER TABLE stations ADD COLUMN label_colours TEXT;
