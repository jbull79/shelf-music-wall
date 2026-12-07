import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createDeviceStore, type DeviceStore } from "./deviceStore.js";

let dir: string; let db: Database; let store: DeviceStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelfices-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  store = createDeviceStore(db);
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

describe("the device store", () => {
  it("has no devices to begin with", () => {
    expect(store.list()).toEqual([]);
  });

  it("mints a token and finds the device that holds it", () => {
    const { device, token } = store.add("the owner's phone", 1000);
    expect(device.name).toBe("the owner's phone");
    expect(device.pairedAt).toBe(1000);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(store.verify(token)?.id).toBe(device.id);
  });

  it("never stores the raw token", () => {
    const { token } = store.add("phone", 1000);
    const rows = db.prepare("SELECT token_hash FROM devices").all() as { token_hash: string }[];
    expect(rows.some((r) => r.token_hash.includes(token))).toBe(false);
  });

  it("rejects an unknown token", () => {
    store.add("phone", 1000);
    expect(store.verify("deadbeef")).toBeNull();
  });

  it("lists paired devices without exposing any token material", () => {
    store.add("phone", 1000);
    const listed = store.list();
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toMatch(/token/i);
  });

  it("revokes a device so its token stops working immediately", () => {
    const { device, token } = store.add("phone", 1000);
    expect(store.revoke(device.id)).toBe(true);
    expect(store.verify(token)).toBeNull();
    expect(store.list()).toEqual([]);
  });

  it("reports revoke of an unknown id as no-op", () => {
    expect(store.revoke("nope")).toBe(false);
  });

  it("touches last_seen", () => {
    const { device } = store.add("phone", 1000);
    store.touch(device.id, 2000);
    expect(store.list()[0].lastSeen).toBe(2000);
  });
});
