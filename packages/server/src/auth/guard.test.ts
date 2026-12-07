import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createDeviceStore, type DeviceStore } from "./deviceStore.js";
import { makeDeviceGuard } from "./guard.js";

let dir: string; let db: Database; let devices: DeviceStore; let token: string; let deviceId: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-guard-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  devices = createDeviceStore(db);
  const added = devices.add("phone", 1000);
  token = added.token; deviceId = added.device.id;
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

function guardedApp(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.addHook("onRequest", makeDeviceGuard(devices, () => 2000));
  app.get("/secret", async (req) => ({ device: req.device?.name ?? null }));
  return app;
}

describe("the device guard", () => {
  it("401s a request with no token", async () => {
    const res = await guardedApp().inject({ method: "GET", url: "/secret" });
    expect(res.statusCode).toBe(401);
  });

  it("401s a bad token", async () => {
    const res = await guardedApp().inject({ method: "GET", url: "/secret", headers: { authorization: "Bearer deadbeef" } });
    expect(res.statusCode).toBe(401);
  });

  it("passes a valid token, exposes req.device, and touches last_seen", async () => {
    const res = await guardedApp().inject({ method: "GET", url: "/secret", headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ device: "phone" });
    expect(devices.list().find((d) => d.id === deviceId)?.lastSeen).toBe(2000);
  });

  it("401s a revoked token immediately", async () => {
    devices.revoke(deviceId);
    const res = await guardedApp().inject({ method: "GET", url: "/secret", headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(401);
  });
});
