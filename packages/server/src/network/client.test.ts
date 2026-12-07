import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createNetworkClient } from "./client.js";

let server: Server | undefined;
let dir: string | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r(null)));
  if (dir) rmSync(dir, { recursive: true, force: true });
  server = undefined; dir = undefined;
});

async function helper(handler: (path: string, body: unknown, reply: (code: number, body: unknown) => void) => void) {
  dir = mkdtempSync(join(tmpdir(), "net-"));
  const sock = join(dir, "net.sock");
  server = createServer((req, res) => {
    const c: Buffer[] = [];
    req.on("data", (d: Buffer) => c.push(d));
    req.on("end", () => handler(req.url ?? "", JSON.parse(Buffer.concat(c).toString() || "{}"), (code, body) => {
      res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body));
    }));
  });
  await new Promise<void>((r) => server!.listen(sock, r));
  return createNetworkClient(sock, { timeouts: { join: 50, quick: 50 } });
}

const STATUS = {
  nm: true, wired: { present: true, connected: true, address: "192.168.1.217" },
  wifi: { present: true, enabled: false, held: true, ssid: null, signal: null, address: null },
  offWhenCabled: true, scanning: false, networks: [],
  tailscale: { state: "on", tailnet: "t", address: "100.1.2.3", loginUrl: null },
};

describe("network client", () => {
  it("returns the helper's status and passes each action's body through", async () => {
    const seen: [string, unknown][] = [];
    const c = await helper((p, body, reply) => {
      seen.push([p, body]);
      reply(200, p === "/status" ? STATUS : p === "/tailscale" ? { ok: true, url: "https://login" } : { ok: false, error: "Wrong password" });
    });
    expect(await c.status()).toEqual(STATUS);
    expect(await c.join("Home Wi-Fi", "pw")).toEqual({ ok: false, error: "Wrong password" });
    expect(await c.tailscale("login")).toEqual({ ok: true, url: "https://login" });
    await c.setWifi(false); await c.forget("Cafe"); await c.setOffWhenCabled(true); await c.scan();
    expect(seen.slice(1)).toEqual([
      ["/join", { ssid: "Home Wi-Fi", password: "pw" }], ["/tailscale", { action: "login" }],
      ["/wifi", { on: false }], ["/forget", { ssid: "Cafe" }], ["/off-when-cabled", { on: true }], ["/scan", {}],
    ]);
  });

  it("rejects a non-2xx reply, a wrong shape, and a helper that never answers", async () => {
    let c = await helper((_p, _b, reply) => reply(400, { error: "bad" }));
    await expect(c.scan()).rejects.toThrow(/400/);
    await new Promise((r) => server!.close(r)); rmSync(dir!, { recursive: true, force: true });
    c = await helper((_p, _b, reply) => reply(200, { hello: 1 }));
    await expect(c.scan()).rejects.toThrow(/unexpected shape/);
    await expect(c.status()).rejects.toThrow(/unexpected shape/);
    await new Promise((r) => server!.close(r)); rmSync(dir!, { recursive: true, force: true });
    c = await helper(() => {});
    await expect(c.join("x", "y")).rejects.toThrow("network helper timed out");
  });
});
