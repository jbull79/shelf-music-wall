-- Each song's bitrate (kbps), from the library (2026-12-09). Chinese Democracy held its 14 songs
-- twice: once at 320 kbps, tagged, and once as an iPod's untitled ~250 kbps copies. The library
-- check's "Extra copies of songs" keeps the better copy, and needs this to tell which it is.
-- NULL until a sync has read the song again, and whenever the library does not say.
ALTER TABLE tracks ADD COLUMN bit_rate INTEGER;
