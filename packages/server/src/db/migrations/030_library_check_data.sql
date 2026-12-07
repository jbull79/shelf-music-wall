-- What a finding is made of, as JSON: a copies finding's exact leftover rows (a fix removes
-- those and nothing else -- never "every track with that file", which on a retagged album is
-- the real ones too), or an undo of a merge still to be finished (survives a restart).
ALTER TABLE library_findings ADD COLUMN data TEXT NULL;
