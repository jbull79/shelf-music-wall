import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createPairingStore, type PairingStore } from "./pairingStore.js";

let dir: string; let db: Database; let store: PairingStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-nonce-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  store = createPairingStore(db);
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

describe("the pairing-nonce store", () => {
  it("mints a redeemable nonce", () => {
    const { nonce } = store.start(1000, 60_000);
    expect(nonce).toMatch(/^[0-9a-f]+$/);
    expect(store.redeem(nonce, 1500)).toBe(true);
  });

  it("is single-use: a redeemed nonce cannot be redeemed again", () => {
    const { nonce } = store.start(1000, 60_000);
    expect(store.redeem(nonce, 1500)).toBe(true);
    expect(store.redeem(nonce, 1600)).toBe(false);
  });

  it("refuses an expired nonce", () => {
    const { nonce } = store.start(1000, 60_000);
    expect(store.redeem(nonce, 61_001)).toBe(false);
  });

  it("refuses an unknown nonce", () => {
    store.start(1000, 60_000);
    expect(store.redeem("not-a-real-nonce", 1500)).toBe(false);
  });

  it("never stores the raw nonce", () => {
    const { nonce } = store.start(1000, 60_000);
    const rows = db.prepare("SELECT nonce_hash FROM pairing_nonces").all() as { nonce_hash: string }[];
    expect(rows.some((r) => r.nonce_hash.includes(nonce))).toBe(false);
  });

  it("persists across a fresh store on the same db (survives a restart)", () => {
    const { nonce } = store.start(1000, 60_000);
    const reopened = createPairingStore(db);
    expect(reopened.redeem(nonce, 1500)).toBe(true);
  });

  it("prunes expired nonces", () => {
    store.start(1000, 60_000);
    store.prune(61_001);
    expect(db.prepare("SELECT COUNT(*) AS n FROM pairing_nonces").get()).toEqual({ n: 0 });
  });

  describe("the short code shown beside the QR", () => {
    it("mints a 6-digit code that redeems like the nonce", () => {
      const { code } = store.start(1000, 60_000);
      expect(code).toMatch(/^\d{6}$/);
      expect(store.redeemCode(code, 1500)).toBe(true);
    });

    it("is single-use across both forms: the code and its nonce are one pairing", () => {
      const { nonce, code } = store.start(1000, 60_000);
      expect(store.redeemCode(code, 1500)).toBe(true);
      expect(store.redeem(nonce, 1500)).toBe(false);
      expect(store.redeemCode(code, 1500)).toBe(false);
    });

    it("refuses an expired code", () => {
      const { code } = store.start(1000, 60_000);
      expect(store.redeemCode(code, 61_001)).toBe(false);
    });

    it("never stores the raw code", () => {
      const { code } = store.start(1000, 60_000);
      const rows = db.prepare("SELECT code_hash FROM pairing_nonces").all() as { code_hash: string }[];
      expect(rows.every((r) => r.code_hash !== code)).toBe(true);
    });

    it("burns every live code after five wrong guesses, so a code cannot be guessed", () => {
      const { nonce, code } = store.start(1000, 60_000);
      const wrong = code === "000000" ? "000001" : "000000";
      for (let i = 0; i < 5; i++) expect(store.redeemCode(wrong, 1500)).toBe(false);
      expect(store.redeemCode(code, 1500)).toBe(false);
      expect(store.redeem(nonce, 1500)).toBe(false);
    });

    it("a fresh pairing from the wall gets a fresh guess budget", () => {
      const first = store.start(1000, 60_000);
      const wrong = first.code === "000000" ? "000001" : "000000";
      for (let i = 0; i < 4; i++) store.redeemCode(wrong, 1500);
      const second = store.start(2000, 60_000);
      const wrong2 = second.code === "000000" ? "000001" : "000000";
      for (let i = 0; i < 4; i++) store.redeemCode(wrong2, 2500);
      expect(store.redeemCode(second.code, 2500)).toBe(true);
    });
  });
});
