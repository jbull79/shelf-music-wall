-- "Leave it" (2026-11-27): a finding a person has looked at and left as it is. Kept off the
-- list, and out of Fix all, until what it found changes (left_sig: the finding as it was left).
ALTER TABLE library_findings ADD COLUMN left_at TEXT NULL;
ALTER TABLE library_findings ADD COLUMN left_sig TEXT NULL;
