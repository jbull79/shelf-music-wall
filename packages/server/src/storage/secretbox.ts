import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * Authenticated encryption for the one secret this app keeps at rest: a share's password, so a
 * mounted NAS can be brought back on boot without a person re-typing it.
 *
 * AES-256-GCM. The blob is iv ‖ tag ‖ ciphertext, base64. GCM authenticates, so a tampered or
 * truncated blob fails to open rather than decrypting to rubbish -- which matters, because the
 * thing that comes out is handed to a mounter.
 *
 * What this does and does not buy, stated plainly so nobody is misled:
 *  - It protects a *copied* database -- a VACUUM snapshot, a backup, a lifted SD card read on
 *    another machine -- because the key lives in a separate 0600 file, not in the database.
 *  - It does NOT protect against someone who already has the key. On the Pi the keyfile sits on
 *    the same disk as the database, so root on the running box gets both. Encryption at rest is
 *    defence in depth here, not a wall.
 *  - The real "even if the password leaks, only read" guarantee comes from the NAS account being
 *    read-only, and from our mount being ro (cifs.ts). Neither depends on this module.
 */
const ALGO = "aes-256-gcm";
const IV_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;

export interface SecretBox {
  /** Encrypt a UTF-8 string to a base64 blob. A fresh random IV each time. */
  seal(plaintext: string): string;
  /** Decrypt a blob from `seal`. Throws if the key is wrong or the blob was altered. */
  open(blob: string): string;
}

export function createSecretBox(key: Buffer): SecretBox {
  if (key.length !== KEY_LEN) throw new Error(`secret key must be ${KEY_LEN} bytes, got ${key.length}`);
  return {
    seal(plaintext) {
      const iv = randomBytes(IV_LEN);
      const cipher = createCipheriv(ALGO, key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
    },
    open(blob) {
      const raw = Buffer.from(blob, "base64");
      if (raw.length < IV_LEN + TAG_LEN) throw new Error("secret blob is too short to be valid");
      const iv = raw.subarray(0, IV_LEN);
      const tag = raw.subarray(IV_LEN, IV_LEN + TAG_LEN);
      const ciphertext = raw.subarray(IV_LEN + TAG_LEN);
      const decipher = createDecipheriv(ALGO, key, iv);
      decipher.setAuthTag(tag);
      // final() throws if the tag does not verify -- a wrong key or a tampered blob.
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    },
  };
}

/**
 * The key for the box, from the environment if given, else a 0600 file, generated once.
 *
 * The env form (SHELF_SECRET_KEY, 64 hex) is for a deployment that keeps its key in a secret
 * store or systemd credential rather than on the data disk. The file form is the default: a
 * random key written once, readable only by the owner. Either way the key never touches the
 * database, so the database alone -- copied, snapshotted -- cannot be decrypted.
 */
export function loadOrCreateKey(opts: { path: string; envKey?: string | undefined }): Buffer {
  const env = opts.envKey?.trim();
  if (env) {
    const key = Buffer.from(env, "hex");
    if (key.length !== KEY_LEN) throw new Error("SHELF_SECRET_KEY must be 64 hex characters (32 bytes)");
    return key;
  }
  if (existsSync(opts.path)) {
    const key = Buffer.from(readFileSync(opts.path, "utf8").trim(), "hex");
    if (key.length !== KEY_LEN) throw new Error(`secret key file ${opts.path} is not 64 hex characters`);
    return key;
  }
  const key = randomBytes(KEY_LEN);
  // Written 0600 from the first byte -- the key must never exist group- or world-readable, not
  // even for the instant between create and chmod.
  writeFileSync(opts.path, key.toString("hex"), { mode: 0o600 });
  chmodSync(opts.path, 0o600);
  return key;
}

/** Constant-time equality, exported for tests that assert the key round-trips unchanged. */
export function sameKey(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}
