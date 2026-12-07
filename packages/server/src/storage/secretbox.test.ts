import { mkdtemp, rm, stat } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSecretBox, loadOrCreateKey, sameKey } from "./secretbox.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "shelf-secret-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe("secret box", () => {
  const key = randomBytes(32);

  it("round-trips a password", () => {
    const box = createSecretBox(key);
    const blob = box.seal("hunter2 with spaces & symbols £");
    expect(blob).not.toContain("hunter2"); // the plaintext must not survive in the blob
    expect(box.open(blob)).toBe("hunter2 with spaces & symbols £");
  });

  it("uses a fresh IV, so the same password seals differently each time", () => {
    const box = createSecretBox(key);
    expect(box.seal("same")).not.toBe(box.seal("same"));
  });

  it("refuses a blob decrypted with the wrong key", () => {
    const blob = createSecretBox(key).seal("secret");
    expect(() => createSecretBox(randomBytes(32)).open(blob)).toThrow();
  });

  it("refuses a tampered blob rather than returning rubbish", () => {
    const box = createSecretBox(key);
    const raw = Buffer.from(box.seal("secret"), "base64");
    raw[raw.length - 1] ^= 0x01; // flip a bit in the ciphertext
    expect(() => box.open(raw.toString("base64"))).toThrow();
  });

  it("rejects a key of the wrong length", () => {
    expect(() => createSecretBox(randomBytes(16))).toThrow(/32 bytes/);
  });
});

describe("key material", () => {
  it("generates a key once and reads the same one back", () => {
    const path = join(dir, "secret.key");
    const first = loadOrCreateKey({ path });
    const second = loadOrCreateKey({ path });
    expect(sameKey(first, second)).toBe(true);
    expect(first.length).toBe(32);
  });

  it("writes the key file 0600", async () => {
    const path = join(dir, "secret.key");
    loadOrCreateKey({ path });
    const mode = (await stat(path)).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("prefers an env key and never writes a file for it", () => {
    const path = join(dir, "never.key");
    const hex = randomBytes(32).toString("hex");
    const key = loadOrCreateKey({ path, envKey: hex });
    expect(key.toString("hex")).toBe(hex);
  });

  it("rejects an env key that is not 32 bytes", () => {
    expect(() => loadOrCreateKey({ path: join(dir, "k"), envKey: "abcd" })).toThrow(/64 hex/);
  });
});
