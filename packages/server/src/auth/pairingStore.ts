import { randomInt } from "node:crypto";
import type { Database } from "../db/index.js";
import { hashToken, mintNonce } from "./pairing.js";

/** Wrong codes allowed before every live code is burned. A code is 1 in a million to guess. */
export const CODE_GUESSES = 5;

/**
 * The persistent, single-use pairing-nonce store.
 *
 * A nonce shown in the wall QR is held here as a hash + expiry, so a server restart during a
 * pairing does not invalidate a QR that is still on screen and within its TTL. Redemption deletes
 * the row, which is what makes it single-use.
 *
 * Each pairing also carries a 6-digit code, the same pairing in a form a person can type (for a
 * home-screen app, which cannot receive the QR's link). A code is short enough to guess, so wrong
 * codes are counted: after CODE_GUESSES of them every live pairing is burned, and only a new one
 * started at the wall works. The count resets when the wall starts a pairing.
 */
export interface PairingStore {
  /** Mint a pairing, persist its hashes with an expiry, and return the RAW nonce (QR) and code. */
  start(now: number, ttlMs: number): { nonce: string; code: string };
  /** Redeem a nonce: true exactly once if live and unused, and deletes it. */
  redeem(presented: string, now: number): boolean;
  /** Redeem the typed code: as `redeem`, but a wrong code counts toward burning every pairing. */
  redeemCode(presented: string, now: number): boolean;
  /** Drop expired nonces. Cheap housekeeping. */
  prune(now: number): void;
}

export function createPairingStore(db: Database): PairingStore {
  const ins = db.prepare("INSERT INTO pairing_nonces (nonce_hash, code_hash, expires_at) VALUES (?, ?, ?)");
  const findCode = db.prepare("SELECT nonce_hash, expires_at FROM pairing_nonces WHERE code_hash = ? AND expires_at > ?");
  const burnAll = db.prepare("DELETE FROM pairing_nonces");
  const find = db.prepare("SELECT expires_at FROM pairing_nonces WHERE nonce_hash = ?");
  const del = db.prepare("DELETE FROM pairing_nonces WHERE nonce_hash = ?");
  const pruneStmt = db.prepare("DELETE FROM pairing_nonces WHERE expires_at <= ?");

  let wrongCodes = 0;
  const mintCode = (now: number): string => {
    // Unique among live codes, so a typed code names exactly one pairing.
    for (;;) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      if (findCode.get(hashToken(code), now) === undefined) return code;
    }
  };

  return {
    start(now, ttlMs) {
      const nonce = mintNonce(now, ttlMs);
      const code = mintCode(now);
      ins.run(hashToken(nonce.value), hashToken(code), nonce.expiresAt);
      wrongCodes = 0;
      return { nonce: nonce.value, code };
    },
    redeemCode(presented, now) {
      const row = findCode.get(hashToken(presented), now) as { nonce_hash: string; expires_at: number } | undefined;
      if (row === undefined) {
        wrongCodes += 1;
        if (wrongCodes >= CODE_GUESSES) { burnAll.run(); wrongCodes = 0; }
        return false;
      }
      del.run(row.nonce_hash);
      return true;
    },
    redeem(presented, now) {
      const h = hashToken(presented);
      const row = find.get(h) as { expires_at: number } | undefined;
      if (row === undefined) return false;
      // Single-use regardless of outcome: consume it, then honour expiry.
      del.run(h);
      return now < row.expires_at;
    },
    prune(now) { pruneStmt.run(now); },
  };
}
