import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBluetoothClient } from "./client.js";

let server: Server | undefined;
let dir: string | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r(null)));
  if (dir) rmSync(dir, { recursive: true, force: true });
  server = undefined; dir = undefined;
});

async function helper(handler: (path: string, reply: (code: number, body: unknown) => void) => void) {
  dir = mkdtempSync(join(tmpdir(), "bt-"));
  const sock = join(dir, "bt.sock");
  server = createServer((req, res) => {
    req.resume();
    handler(req.url ?? "", (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); });
  });
  await new Promise<void>((r) => server!.listen(sock, r));
  return createBluetoothClient(sock, { timeouts: { pair: 50, connect: 50, quick: 50 } });
}

describe("bluetooth client", () => {
  it("returns the helper's answers", async () => {
    const c = await helper((p, reply) => p === "/status"
      ? reply(200, { adapter: { powered: true }, scanning: false, devices: [] })
      : reply(200, { ok: false, error: "Can't reach the speaker" }));
    expect((await c.status()).devices).toEqual([]);
    expect(await c.connect("AA:AA:AA:AA:AA:AA")).toEqual({ ok: false, error: "Can't reach the speaker" });
  });

  it("rejects a non-2xx reply", async () => {
    const c = await helper((_p, reply) => reply(404, { error: "no such route" }));
    await expect(c.scan()).rejects.toThrow(/404/);
  });

  it("rejects a reply of the wrong shape", async () => {
    const c = await helper((_p, reply) => reply(200, { hello: 1 }));
    await expect(c.scan()).rejects.toThrow(/unexpected shape/);
    await expect(c.status()).rejects.toThrow(/unexpected shape/);
  });

  it("rejects when the helper never answers", async () => {
    const c = await helper(() => {});
    await expect(c.pair("AA:AA:AA:AA:AA:AA")).rejects.toThrow("bluetooth helper timed out");
  });
});
