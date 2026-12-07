-- Every remembered "no lyrics" is forgotten, so those songs are asked about again.
--
-- They were answered by LRCLIB's exact lookup alone, which is pinned to the album: a recording
-- held there as plain text but timed under another release (a deluxe or tour edition) came back
-- as "none" and was not asked again for a month. The lookup now falls back to a search across
-- releases (lyrics/lrclib.ts), so the old "none" answers are no longer to be trusted.
DELETE FROM lyrics WHERE found = 0;
