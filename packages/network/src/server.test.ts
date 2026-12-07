import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listen } from "./server.js";
import type { NetworkApi } from "./api.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "shelf-net-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const call = (socketPath: string, path: string, body: unknown = {}) => new Promise<{ code: number; json: unknown }>((resolve) => {
  const req = request({ socketPath, path, method: "POST", headers: { "content-type": "application/json" } }, (res) => {
    const c: Buffer[] = []; res.on("data", (d: Buffer) => c.push(d));
    res.on("end", () => resolve({ code: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(c).toString()) }));
  });
  req.end(JSON.stringify(body));
});

it("routes each request to the api and answers JSON, and never logs a password", async () => {
  const seen: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  const ok = { ok: true as const };
  const api: NetworkApi = {
    status: async () => ({ nm: false } as never),
    scan: async () => { seen.push("scan"); return ok; },
    setWifi: async (on) => { seen.push(`wifi ${on}`); return ok; },
    join: async (s, p) => { seen.push(`join ${s} ${p ?? "-"}`); return ok; },
    forget: async (s) => { seen.push(`forget ${s}`); return ok; },
    setOffWhenCabled: async (on) => { seen.push(`hold ${on}`); return ok; },
    tailscale: async (a) => { seen.push(`ts ${a}`); return a === "login" ? { ok: true, url: "https://x" } : ok; },
  };
  const sock = join(dir, "net.sock");
  const server = listen(api, sock, { clientUid: process.getuid!() });
  await new Promise((r) => server.once("listening", r));
  expect((await call(sock, "/status")).json).toEqual({ nm: false });
  expect((await call(sock, "/join", { ssid: "Home Wi-Fi", password: "hunter22" })).json).toEqual(ok);
  await call(sock, "/join", { ssid: "Cafe" });
  await call(sock, "/wifi", { on: false });
  await call(sock, "/forget", { ssid: "Cafe" });
  await call(sock, "/off-when-cabled", { on: true });
  expect((await call(sock, "/tailscale", { action: "login" })).json).toEqual({ ok: true, url: "https://x" });
  expect((await call(sock, "/tailscale", { action: "rm -rf" })).code).toBe(400);
  expect((await call(sock, "/wifi", { on: "yes" })).code).toBe(400);
  expect((await call(sock, "/join", { ssid: "" })).code).toBe(400);
  expect((await call(sock, "/nope")).code).toBe(404);
  expect(seen).toEqual(["join Home Wi-Fi hunter22", "join Cafe -", "wifi false", "forget Cafe", "hold true", "ts login"]);
  const logged = [...log.mock.calls, ...err.mock.calls].flat().join(" ");
  expect(logged).not.toContain("hunter22");
  server.close();
  log.mockRestore(); err.mockRestore();
});
