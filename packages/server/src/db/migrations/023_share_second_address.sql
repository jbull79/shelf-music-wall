-- A share reachable two ways: the NAS on the home network, and the same NAS over Tailscale
-- (the owner, 2026-09-28). smb_host stays the first address; smb_host_alt is the second.
-- smb_prefer_alt is the choice made in Settings; smb_on_alt is the address actually mounted,
-- which differs from the choice while the chosen one is not answering and Shelf has fallen back.
-- Same share, same folder, same mount point either way, so the library never notices.
ALTER TABLE sources ADD COLUMN smb_host_alt TEXT;
ALTER TABLE sources ADD COLUMN smb_prefer_alt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN smb_on_alt INTEGER NOT NULL DEFAULT 0;
