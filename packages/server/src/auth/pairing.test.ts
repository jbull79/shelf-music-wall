import { describe, expect, it } from "vitest";
import { hashToken, mintDeviceToken, mintNonce, nonceValid, verifyToken } from "./pairing.js";

// The pure token/nonce lifecycle behind companion-device pairing (P8 Task 56). No routes, no port,
// no DB -- just the security-critical rules: a pairing nonce is single-use and expires, and a device
// token is only ever stored as a hash and verified without leaking which device (or whether one)
// matched. Wiring these into the two-surface split is a separate, later task.

describe("mintNonce", () => {
  it("stamps an expiry ttl from now and carries the minted value", () => {
    const n = mintNonce(1000, 60_000, () => "abc");
    expect(n).toEqual({ value: "abc", expiresAt: 61_000 });
  });
});

describe("nonceValid", () => {
  const nonce = { value: "secret-nonce", expiresAt: 5000 };
  it("accepts the exact value before it expires", () => {
    expect(nonceValid(nonce, "secret-nonce", 4999)).toBe(true);
  });
  it("refuses the value once expired", () => {
    expect(nonceValid(nonce, "secret-nonce", 5000)).toBe(false);
  });
  it("refuses a wrong value", () => {
    expect(nonceValid(nonce, "guess", 100)).toBe(false);
  });
  it("refuses when there is no pending nonce", () => {
    expect(nonceValid(undefined, "secret-nonce", 100)).toBe(false);
  });
});

describe("mintDeviceToken", () => {
  it("hands back a raw token and stores only its hash", () => {
    const { token, tokenHash } = mintDeviceToken(() => "raw-token-value");
    expect(token).toBe("raw-token-value");
    expect(tokenHash).toBe(hashToken("raw-token-value"));
    expect(tokenHash).not.toBe(token);   // the plaintext is never what gets stored
  });
});

describe("verifyToken", () => {
  const phone = { id: "phone", tokenHash: hashToken("phone-token") };
  const tablet = { id: "tablet", tokenHash: hashToken("tablet-token") };
  const devices = [phone, tablet];

  it("returns the device whose token matches", () => {
    expect(verifyToken(devices, "tablet-token")).toBe(tablet);
  });
  it("returns null for a token no device holds", () => {
    expect(verifyToken(devices, "stranger-token")).toBeNull();
  });
  it("returns null against an empty list", () => {
    expect(verifyToken([], "phone-token")).toBeNull();
  });
  it("stops accepting a revoked device's token once it leaves the list", () => {
    expect(verifyToken(devices.filter((d) => d !== phone), "phone-token")).toBeNull();
  });
});
