import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createDeviceStore, type DeviceStore } from "../auth/deviceStore.js";
import { createPairingStore, type PairingStore } from "../auth/pairingStore.js";
import { registerPairingRoutes, registerPairingClaimRoute } from "./pairing.js";

let dir: string; let db: Database;
let devices: DeviceStore; let pairing: PairingStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-pairapi-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  devices = createDeviceStore(db);
  pairing = createPairingStore(db);
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

function kiosk(companionUrl: string | null | (() => string | null)): FastifyInstance {
  const app = Fastify({ logger: false });
  registerPairingRoutes(app, { devices, pairing, companionUrl, now: () => 1000 });
  return app;
}
function companion(): FastifyInstance {
  const app = Fastify({ logger: false });
  registerPairingClaimRoute(app, { devices, pairing, now: () => 1000 });
  return app;
}

describe("pairing routes", () => {
  it("start returns a nonce and a companion /pair url carrying it in the fragment", async () => {
    const res = await kiosk("http://192.168.1.50:8081").inject({ method: "POST", url: "/api/pairing/start" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { nonce: string; url: string; expiresAt: number };
    expect(body.url).toBe(`http://192.168.1.50:8081/pair#${body.nonce}`);
    expect(body.expiresAt).toBeGreaterThan(1000);
  });

  it("start names the live link's address as it is when the pairing starts", async () => {
    let url: string | null = "http://192.168.1.217:8081";
    const app = kiosk(() => url);
    expect((await app.inject({ method: "POST", url: "/api/pairing/start" })).json().url).toMatch(/^http:\/\/192\.168\.1\.217:8081\/pair#/);
    url = "http://192.168.1.218:8081"; // the cable pulled: Wi-Fi's address now
    expect((await app.inject({ method: "POST", url: "/api/pairing/start" })).json().url).toMatch(/^http:\/\/192\.168\.1\.218:8081\/pair#/);
    url = null;
    expect((await app.inject({ method: "POST", url: "/api/pairing/start" })).statusCode).toBe(503);
  });

  it("start also returns the pairing's 6-digit code, for a device that cannot follow the link", async () => {
    const res = await kiosk("http://192.168.1.50:8081").inject({ method: "POST", url: "/api/pairing/start" });
    expect((res.json() as { code: string }).code).toMatch(/^\d{6}$/);
  });

  it("claim takes the typed code instead of the nonce, once", async () => {
    const started = (await kiosk("http://h:8081").inject({ method: "POST", url: "/api/pairing/start" })).json() as { code: string };
    const claim = await companion().inject({
      method: "POST", url: "/api/pairing/claim", payload: { code: started.code, name: "iPhone" },
    });
    expect(claim.statusCode).toBe(200);
    expect(devices.verify((claim.json() as { token: string }).token)).not.toBeNull();
    const again = await companion().inject({
      method: "POST", url: "/api/pairing/claim", payload: { code: started.code, name: "iPhone" },
    });
    expect(again.statusCode).toBe(400);
  });

  it("claim refuses a body with neither or both of nonce and code, or a malformed code", async () => {
    for (const payload of [{}, { nonce: "ab", code: "123456" }, { code: "12345" }, { code: "12a456" }]) {
      const res = await companion().inject({ method: "POST", url: "/api/pairing/claim", payload });
      expect(res.statusCode).toBe(400);
    }
  });

  it("start refuses when there is no LAN address to reach the companion", async () => {
    const res = await kiosk(null).inject({ method: "POST", url: "/api/pairing/start" });
    expect(res.statusCode).toBe(503);
  });

  it("claim exchanges a live nonce for a token, once", async () => {
    const started = (await kiosk("http://h:8081").inject({ method: "POST", url: "/api/pairing/start" })).json() as { nonce: string };
    const claim = await companion().inject({
      method: "POST", url: "/api/pairing/claim",
      payload: { nonce: started.nonce, name: "the owner's phone" },
    });
    expect(claim.statusCode).toBe(200);
    const body = claim.json() as { token: string; device: { name: string } };
    expect(body.token).toMatch(/^[0-9a-f]{64}$/);
    expect(body.device.name).toBe("the owner's phone");
    expect(devices.verify(body.token)).not.toBeNull();

    // Replay of the same nonce is refused.
    const replay = await companion().inject({
      method: "POST", url: "/api/pairing/claim", payload: { nonce: started.nonce },
    });
    expect(replay.statusCode).toBe(400);
  });

  it("claim refuses an unknown nonce", async () => {
    const res = await companion().inject({
      method: "POST", url: "/api/pairing/claim", payload: { nonce: "nope" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("refuses start from a non-loopback (LAN) address — pairing is wall-only", async () => {
    const res = await kiosk("http://h:8081").inject({
      method: "POST", url: "/api/pairing/start", remoteAddress: "192.168.1.99",
    });
    expect(res.statusCode).toBe(403);
  });

  it("refuses the device list and revoke from the LAN", async () => {
    const list = await kiosk("http://h:8081").inject({
      method: "GET", url: "/api/pairing/devices", remoteAddress: "192.168.1.99",
    });
    expect(list.statusCode).toBe(403);
    const del = await kiosk("http://h:8081").inject({
      method: "DELETE", url: "/api/pairing/devices/whatever", remoteAddress: "192.168.1.99",
    });
    expect(del.statusCode).toBe(403);
  });

  it("answers the LAN too when the dev-only pairingFromLan switch is on", async () => {
    const app = Fastify({ logger: false });
    registerPairingRoutes(app, {
      devices, pairing, companionUrl: "http://h:8081", now: () => 1000, pairingFromLan: true,
    });
    const start = await app.inject({ method: "POST", url: "/api/pairing/start", remoteAddress: "192.168.1.99" });
    expect(start.statusCode).toBe(200);
    const list = await app.inject({ method: "GET", url: "/api/pairing/devices", remoteAddress: "192.168.1.99" });
    expect(list.statusCode).toBe(200);
  });

  it("lists and revokes paired devices", async () => {
    const started = (await kiosk("http://h:8081").inject({ method: "POST", url: "/api/pairing/start" })).json() as { nonce: string };
    await companion().inject({ method: "POST", url: "/api/pairing/claim", payload: { nonce: started.nonce } });

    const listed = (await kiosk("http://h:8081").inject({ method: "GET", url: "/api/pairing/devices" })).json() as { devices: { id: string }[] };
    expect(listed.devices).toHaveLength(1);

    const del = await kiosk("http://h:8081").inject({ method: "DELETE", url: `/api/pairing/devices/${listed.devices[0].id}` });
    expect(del.statusCode).toBe(200);
    expect((await kiosk("http://h:8081").inject({ method: "GET", url: "/api/pairing/devices" })).json()).toEqual({ devices: [] });
  });
});
