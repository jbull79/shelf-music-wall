import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createLocalApi } from "./localapi.js";

let dir: string;
let server: Server | undefined;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "shelf-ts-")); });
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r(null)));
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function fakeTailscaled(answer: (req: IncomingMessage, body: string) => [number, string]) {
  const seen: { method: string; url: string; host: string; sec: string; body: string }[] = [];
  const sock = join(dir, "tailscaled.sock");
  server = createServer((req, res) => {
    const c: Buffer[] = [];
    req.on("data", (d: Buffer) => c.push(d));
    req.on("end", () => {
      const body = Buffer.concat(c).toString();
      seen.push({ method: req.method ?? "", url: req.url ?? "", host: String(req.headers.host), sec: String(req.headers["sec-tailscale"]), body });
      const [code, out] = answer(req, body);
      res.writeHead(code); res.end(out);
    });
  });
  await new Promise<void>((r) => server!.listen(sock, r));
  return { api: createLocalApi(sock), seen };
}

it("reads the status and drives up, down, login and logout through the LocalAPI", async () => {
  const { api, seen } = await fakeTailscaled((req) => [200, req.url === "/localapi/v0/status" ? JSON.stringify({ BackendState: "Running" }) : "{}"]);
  expect((await api.status()).BackendState).toBe("Running");
  await api.setRunning(false);
  await api.setRunning(true);
  await api.loginInteractive();
  await api.logout();
  expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
    "GET /localapi/v0/status", "PATCH /localapi/v0/prefs", "PATCH /localapi/v0/prefs",
    "POST /localapi/v0/login-interactive", "POST /localapi/v0/logout",
  ]);
  expect(JSON.parse(seen[1]!.body)).toEqual({ WantRunning: false, WantRunningSet: true });
  expect(JSON.parse(seen[2]!.body)).toEqual({ WantRunning: true, WantRunningSet: true });
  // what tailscale's own client sends, and the LocalAPI checks
  for (const s of seen) {
    expect(s.host).toBe("local-tailscaled.sock");
    expect(s.sec).toBe("localapi");
  }
});

it("turns a refusal into an error carrying tailscaled's words", async () => {
  const { api } = await fakeTailscaled(() => [403, "Access denied: prefs write access denied\n"]);
  await expect(api.setRunning(false)).rejects.toThrow("Access denied: prefs write access denied");
});

it("rejects when tailscaled is not there", async () => {
  await expect(createLocalApi(join(dir, "none.sock")).status()).rejects.toThrow();
});
