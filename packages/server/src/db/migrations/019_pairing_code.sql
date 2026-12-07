-- A short numeric code shown beside the wall QR, for devices that cannot follow the QR's link --
-- an iPhone home-screen app keeps its own storage apart from Safari, so the token a scan hands to
-- Safari never reaches it. Same row as the nonce: one pairing, redeemable once, by either form.
-- Hashed like the nonce. Nullable only for rows minted before this migration.
ALTER TABLE pairing_nonces ADD COLUMN code_hash TEXT;
CREATE INDEX pairing_nonces_code ON pairing_nonces (code_hash);
