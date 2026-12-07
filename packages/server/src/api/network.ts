import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { UNAVAILABLE, type NetResult, type NetworkClient } from "../network/client.js";

/** Turning Wi-Fi off, or forgetting the network in use, with no cable: refused (spec goal 7). */
export const CUT_OFF = "This would cut Shelf off the network. Connect the cable first.";

/**
 * The most networks sent to a screen. The names are whatever is broadcast nearby, so the list is
 * bounded (the helper sorts strongest first): the wall and the phone keep no more than this.
 */
export const MAX_NETWORKS = 30;

const on = z.object({ on: z.boolean() });
// An SSID is at most 32 bytes; a WPA passphrase at most 63 characters (64 hex).
const ssid = z.string().min(1).refine((s) => Buffer.byteLength(s) <= 32);
const join = z.object({ ssid, password: z.string().max(64).optional() });
const forget = z.object({ ssid });
const tailscale = z.object({ action: z.enum(["up", "down", "login", "logout"]) });

/**
 * Settings -> Network: Wi-Fi and Tailscale, through the network helper. Registered on the kiosk
 * for the wall and inside the companion's device guard for paired phones (spec: on both). No
 * helper -- a dev Mac, an older install -- is an answer ("not available"), not a fault.
 *
 * The guards live here, not in the helper: they need the cable's state, read fresh before each
 * guarded change. A status that cannot be read refuses the change -- a guard that guessed would
 * be no guard. One log line per change, never with a password in it.
 */
export function registerNetworkRoutes(app: FastifyInstance, deps: {
  network?: NetworkClient | undefined;
  log?: (line: string) => void;
}): void {
  const net = deps.network;
  const log = deps.log ?? ((line: string) => console.log(line));

  app.get("/api/network", async () => {
    if (!net) return { available: false, error: UNAVAILABLE };
    let s;
    try { s = await net.status(); } catch { return { available: false, error: UNAVAILABLE }; }
    return { available: true, ...s, networks: s.networks.slice(0, MAX_NETWORKS) };
  });

  /** Runs a helper call; its refusal is a 409 with the helper's words, its absence a 503. */
  const answer = async (reply: FastifyReply, run: () => Promise<NetResult | string>, said?: (r: NetResult & { ok: true }) => string) => {
    if (!net) return reply.code(503).send({ error: UNAVAILABLE });
    let r: NetResult | string;
    try { r = await run(); } catch { return reply.code(503).send({ error: UNAVAILABLE }); }
    if (typeof r === "string") return reply.code(409).send({ error: r }); // a guard said no
    if (!r.ok) return reply.code(409).send({ error: r.error });
    if (said) log(said(r));
    return r.url ? { ok: true, url: r.url } : { ok: true };
  };
  const cabled = async (): Promise<boolean> => (await net!.status()).wired.connected;

  app.post("/api/network/scan", async (_req, reply) => answer(reply, () => net!.scan()));

  app.post("/api/network/wifi", async (req, reply) => {
    const p = on.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "invalid network request" });
    let withCable = false;
    return answer(reply, async () => {
      if (!p.data.on) {
        withCable = await cabled();
        if (!withCable) return CUT_OFF;
      }
      return net!.setWifi(p.data.on);
    }, () => (p.data.on ? "network: Wi-Fi on" : `network: Wi-Fi off${withCable ? " (cable connected)" : ""}`));
  });

  app.post("/api/network/join", async (req, reply) => {
    const p = join.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "invalid network request" });
    return answer(reply, () => net!.join(p.data.ssid, p.data.password || undefined), () => `network: joined ${JSON.stringify(p.data.ssid)}`);
  });

  app.post("/api/network/forget", async (req, reply) => {
    const p = forget.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "invalid network request" });
    return answer(reply, async () => {
      const s = await net!.status();
      if (s.wifi.ssid === p.data.ssid && !s.wired.connected) return CUT_OFF;
      return net!.forget(p.data.ssid);
    }, () => `network: forgot ${JSON.stringify(p.data.ssid)}`);
  });

  app.post("/api/network/off-when-cabled", async (req, reply) => {
    const p = on.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "invalid network request" });
    return answer(reply, () => net!.setOffWhenCabled(p.data.on),
      () => (p.data.on ? "network: Wi-Fi off while the cable is connected" : "network: Wi-Fi stays on while the cable is connected"));
  });

  const TS_SAID = { up: "tailscale: on", down: "tailscale: off", login: "tailscale: sign-in started", logout: "tailscale: signed out" } as const;
  app.post("/api/network/tailscale", async (req, reply) => {
    const p = tailscale.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "invalid network request" });
    return answer(reply, () => net!.tailscale(p.data.action), () => TS_SAID[p.data.action]);
  });
}
