import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The pure token/nonce lifecycle behind companion-device pairing (P8 Task 56).
 *
 * How pairing works (decided 2026-09-22, see the P8 plan): the kiosk shows a QR holding the
 * companion URL and a single-use nonce; the phone POSTs the nonce back; the server mints a device
 * token, hands the raw token to the phone and stores only its hash. Thereafter the phone presents
 * the token and the server looks it up by hash.
 *
 * This module is deliberately storage- and transport-agnostic and is not wired into any route or
 * port yet: it enforces nothing on its own, so it cannot give false security. It only holds the
 * rules that are easy to get subtly wrong -- single use, expiry, hash-at-rest, constant-time verify.
 */

const hex = (bytes: number): string => randomBytes(bytes).toString("hex");

/** A pairing nonce shown on the wall: single-use (enforced by the caller deleting it), valid briefly. */
export interface Nonce {
  value: string;
  expiresAt: number;
}

/** Mint a nonce valid for `ttlMs` from `now`. */
export function mintNonce(now: number, ttlMs: number, rand: () => string = () => hex(16)): Nonce {
  return { value: rand(), expiresAt: now + ttlMs };
}

/**
 * True when `presented` equals an unexpired nonce.
 *
 * Single use is NOT enforced here -- a true result obliges the caller to delete the nonce, so a
 * replay finds nothing. Kept out of this function so there is one obvious place (the store) that
 * owns "used".
 */
export function nonceValid(nonce: Nonce | undefined, presented: string, now: number): boolean {
  if (nonce === undefined) return false;
  if (now >= nonce.expiresAt) return false;
  return safeEqual(nonce.value, presented);
}

/** A freshly minted device token: the raw secret goes to the phone once; only the hash is stored. */
export interface MintedToken {
  token: string;
  tokenHash: string;
}

/** Mint a device token. The raw `token` is returned to the device exactly once; persist `tokenHash`. */
export function mintDeviceToken(rand: () => string = () => hex(32)): MintedToken {
  const token = rand();
  return { token, tokenHash: hashToken(token) };
}

/** The at-rest form of a token. Never store or log the raw token; store this. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * The device holding `presented`, or null.
 *
 * Scans every device without an early return so the time taken does not reveal which device matched,
 * or whether one did. Revocation is simply the device no longer being in `devices`.
 */
export function verifyToken<T extends { tokenHash: string }>(devices: readonly T[], presented: string): T | null {
  const presentedHash = hashToken(presented);
  let match: T | null = null;
  for (const device of devices) {
    if (safeEqual(device.tokenHash, presentedHash)) match = device;
  }
  return match;
}

/** Length-checked, timing-safe string comparison. The inputs here are fixed-length hex, so a length
 *  mismatch only happens on malformed input, never on a near-miss of a real value. */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
