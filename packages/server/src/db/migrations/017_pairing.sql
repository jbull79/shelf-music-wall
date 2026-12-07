-- P8 Task 56: companion device pairing.
-- Devices hold a long-lived token; only its SHA-256 hash is stored. Revocation = deleting the row.
CREATE TABLE devices (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  paired_at  INTEGER NOT NULL,
  last_seen  INTEGER
);

-- A pending pairing nonce shown in the wall QR. Persisted (not in-memory) so a restart
-- mid-pairing does not kill a live QR. Stored hashed, single-use (deleted on redeem), short TTL.
CREATE TABLE pairing_nonces (
  nonce_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
