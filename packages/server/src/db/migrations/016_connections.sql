-- A connected streaming account (Tidal first, Apple Music later). The OAuth tokens are the most
-- valuable secret here, so they are never stored plaintext: token_blob is an AES-256-GCM blob from
-- storage/secretbox.ts -- the same key, the same 0600 file off the database, and the same caveats
-- as 013's smb_secret (encryption at rest guards a *copied* database, not root on the running Pi).
--
-- `account` is a display name only ("pi@example.com"), never a secret, so the UI can say which
-- account is connected without opening the box. A service is "connected" iff it has a row here --
-- which is what gates its shelf from appearing at all.
CREATE TABLE connections (
  service      TEXT PRIMARY KEY,   -- "tidal", later "apple"
  token_blob   TEXT NOT NULL,      -- encrypted JSON: { accessToken, refreshToken, expiresAt }
  account      TEXT,               -- display name, nullable, never a secret
  connected_at INTEGER NOT NULL    -- epoch ms
);
