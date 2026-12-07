import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { CUT_OFF, MAX_NETWORKS, registerNetworkRoutes } from "./network.js";
import { UNAVAILABLE, type NetStatus, type NetworkClient } from "../network/client.js";

const status = (over: { cable?: boolean; ssid?: string | null } = {}): NetStatus => ({
  nm: true,
  wired: { present: true, connected: over.cable ?? true, address: over.cable === false ? null : "192.168.1.217" },
  wifi: { present: true, enabled: true, held: false, ssid: over.ssid === undefined ? "Home Wi-Fi" : over.ssid, signal: 70, address: "192.168.1.218" },
  offWhenCabled: false, scanning: false,
  networks: [{ ssid: "Home Wi-Fi", signal: 70, bars: 3, secure: true, connected: true, saved: true }],
  tailscale: { state: "on", tailnet: "t", address: "100.1.2.3", loginUrl: null },
});

const ok = async () => ({ ok: true as const });
const client = (over: Partial<NetworkClient> = {}, s: NetStatus = status()): NetworkClient => ({
  status: async () => s, scan: vi.fn(ok), setWifi: vi.fn(ok), join: vi.fn(ok), forget: vi.fn(ok),
  setOffWhenCabled: vi.fn(ok), tailscale: vi.fn(ok), ...over,
});

const app = (network?: NetworkClient, log = vi.fn()) => {
  const a = Fastify();
  registerNetworkRoutes(a, { network, log });
  return { a, log };
};
const post = (a: ReturnType<typeof Fastify>, url: string, payload: unknown = {}) => a.inject({ method: "POST", url, payload: payload as object });

describe("network routes", () => {
  it("reports the status with available: true", async () => {
    const { a } = app(client());
    expect((await a.inject({ url: "/api/network" })).json()).toMatchObject({ available: true, wired: { connected: true }, wifi: { ssid: "Home Wi-Fi" } });
  });

  it("sends at most 30 networks, the strongest, whatever is broadcast nearby", async () => {
    const s = status();
    s.networks = Array.from({ length: 500 }, (_, i) => ({ ssid: `n${i}`, signal: 100 - (i % 100), bars: 1, secure: true, connected: false, saved: false }));
    const { a } = app(client({}, s));
    const got = (await a.inject({ url: "/api/network" })).json() as { networks: { ssid: string }[] };
    expect(got.networks).toHaveLength(MAX_NETWORKS);
    expect(MAX_NETWORKS).toBe(30);
    expect(got.networks[0]!.ssid).toBe("n0");
  });

  it("is not available without a helper, or when the helper does not answer, without failing", async () => {
    const { a } = app();
    expect((await a.inject({ url: "/api/network" })).json()).toEqual({ available: false, error: UNAVAILABLE });
    expect((await post(a, "/api/network/scan")).statusCode).toBe(503);
    const { a: b } = app(client({ status: async () => { throw new Error("ECONNREFUSED"); } }));
    expect((await b.inject({ url: "/api/network" })).json()).toEqual({ available: false, error: UNAVAILABLE });
  });

  it("refuses Wi-Fi off without the cable, and does not ask the helper", async () => {
    const c = client({}, status({ cable: false }));
    const { a } = app(c);
    const r = await post(a, "/api/network/wifi", { on: false });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: CUT_OFF });
    expect(c.setWifi).not.toHaveBeenCalled();
    expect(CUT_OFF).toBe("This would cut Shelf off the network. Connect the cable first.");
  });

  it("allows Wi-Fi off with the cable in, and on at any time, logging each", async () => {
    const c = client();
    const { a, log } = app(c);
    expect((await post(a, "/api/network/wifi", { on: false })).json()).toEqual({ ok: true });
    expect(c.setWifi).toHaveBeenCalledWith(false);
    const { a: b } = app(client({}, status({ cable: false })));
    expect((await post(b, "/api/network/wifi", { on: true })).json()).toEqual({ ok: true });
    expect(log).toHaveBeenCalledWith("network: Wi-Fi off (cable connected)");
  });

  it("a status that fails refuses the guarded actions rather than guessing (Review Focus 2)", async () => {
    const c = client({ status: async () => { throw new Error("timed out"); } });
    const { a } = app(c);
    expect((await post(a, "/api/network/wifi", { on: false })).statusCode).toBe(503);
    expect((await post(a, "/api/network/forget", { ssid: "Home Wi-Fi" })).statusCode).toBe(503);
    expect(c.setWifi).not.toHaveBeenCalled();
    expect(c.forget).not.toHaveBeenCalled();
  });

  it("refuses forgetting the network in use without the cable, allows any other", async () => {
    const c = client({}, status({ cable: false }));
    const { a } = app(c);
    expect((await post(a, "/api/network/forget", { ssid: "Home Wi-Fi" })).json()).toEqual({ error: CUT_OFF });
    expect((await post(a, "/api/network/forget", { ssid: "Cafe" })).json()).toEqual({ ok: true });
    expect(c.forget).toHaveBeenCalledWith("Cafe");
    expect(c.forget).toHaveBeenCalledTimes(1);
  });

  it("joins, logs the name and never the password", async () => {
    const c = client();
    const { a, log } = app(c);
    expect((await post(a, "/api/network/join", { ssid: "Home Wi-Fi", password: "hunter22" })).json()).toEqual({ ok: true });
    expect(c.join).toHaveBeenCalledWith("Home Wi-Fi", "hunter22");
    expect(log).toHaveBeenCalledWith('network: joined "Home Wi-Fi"');
    expect(JSON.stringify(log.mock.calls)).not.toContain("hunter22");
  });

  it("passes a refusal's words through as 409, and logs nothing for it", async () => {
    const { a, log } = app(client({ join: async () => ({ ok: false, error: "Wrong password" }) }));
    const r = await post(a, "/api/network/join", { ssid: "Home Wi-Fi", password: "nope" });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: "Wrong password" });
    expect(log).not.toHaveBeenCalled();
  });

  it("rejects malformed bodies", async () => {
    const { a } = app(client());
    expect((await post(a, "/api/network/wifi", { on: "yes" })).statusCode).toBe(400);
    expect((await post(a, "/api/network/join", {})).statusCode).toBe(400);
    expect((await post(a, "/api/network/join", { ssid: "x".repeat(33) })).statusCode).toBe(400);
    expect((await post(a, "/api/network/tailscale", { action: "exit-node" })).statusCode).toBe(400);
  });

  it("answers 503 when a helper call throws", async () => {
    const { a } = app(client({ scan: async () => { throw new Error("timed out"); } }));
    const r = await post(a, "/api/network/scan");
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ error: UNAVAILABLE });
  });

  it("drives Tailscale, sign in returning its link, and logs each", async () => {
    const tailscale = vi.fn(async (x: string) => (x === "login" ? { ok: true as const, url: "https://login.tailscale.com/a/1" } : { ok: true as const }));
    const { a, log } = app(client({ tailscale }));
    expect((await post(a, "/api/network/tailscale", { action: "login" })).json()).toEqual({ ok: true, url: "https://login.tailscale.com/a/1" });
    await post(a, "/api/network/tailscale", { action: "logout" });
    await post(a, "/api/network/tailscale", { action: "down" });
    await post(a, "/api/network/tailscale", { action: "up" });
    expect(log.mock.calls.map((c) => c[0])).toEqual(["tailscale: sign-in started", "tailscale: signed out", "tailscale: off", "tailscale: on"]);
  });

  it("the cable setting is logged too", async () => {
    const c = client();
    const { a, log } = app(c);
    await post(a, "/api/network/off-when-cabled", { on: false });
    expect(c.setOffWhenCabled).toHaveBeenCalledWith(false);
    expect(log).toHaveBeenCalledWith("network: Wi-Fi stays on while the cable is connected");
  });
});
