import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { listen } from "./server.js";
import type { BluetoothApi } from "./api.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "shelf-bt-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const call = (socketPath: string, path: string, body: unknown = {}) => new Promise<{ code: number; json: unknown }>((resolve) => {
  const req = request({ socketPath, path, method: "POST", headers: { "content-type": "application/json" } }, (res) => {
    const c: Buffer[] = []; res.on("data", (d: Buffer) => c.push(d));
    res.on("end", () => resolve({ code: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(c).toString()) }));
  });
  req.end(JSON.stringify(body));
});

it("routes each request to the api and answers JSON", async () => {
  const seen: string[] = [];
  const api: BluetoothApi = {
    status: async () => ({ adapter: { powered: true }, scanning: false, devices: [] }),
    scan: async () => { seen.push("scan"); return { ok: true }; },
    pair: async (a) => { seen.push(`pair ${a}`); return { ok: true }; },
    connect: async (a) => { seen.push(`connect ${a}`); return { ok: true }; },
    disconnect: async (a) => { seen.push(`disconnect ${a}`); return { ok: true }; },
    forget: async (a) => { seen.push(`forget ${a}`); return { ok: true }; },
  };
  const sock = join(dir, "bt.sock");
  const server = listen(api, sock, { clientUid: process.getuid!() });
  await new Promise((r) => server.once("listening", r));
  expect((await call(sock, "/status")).json).toEqual({ adapter: { powered: true }, scanning: false, devices: [] });
  expect((await call(sock, "/pair", { address: "AA:AA:AA:AA:AA:AA" })).json).toEqual({ ok: true });
  expect((await call(sock, "/nope")).code).toBe(404);
  expect(seen).toEqual(["pair AA:AA:AA:AA:AA:AA"]);
  server.close();
});
