-- An album's genre, as the index reports it (the first of its GENRE tags), for the albums shelf's
-- genre sort. added_at already exists; sync now fills it from the index's own "created" date.
ALTER TABLE albums ADD COLUMN genre TEXT;
