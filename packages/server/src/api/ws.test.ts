import Fastify, { type FastifyInstance } from "fastify";
import { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PublicPlayerState } from "../player/service.js";
import type { MeterSource } from "../meter/capture.js";
import type { MeterFrame } from "../meter/levels.js";
import { registerWs, UNPAIRED_CLOSE, type WsHub, type WsHubHandle } from "./ws.js";

const STATE: PublicPlayerState = {
  status: "stopped", positionS: 0, index: -1, current: null, queue: [],
  sink: "This screen", liveTitle: null, liveArt: null, volume: 1, audioOutput: "ok",
};

let app: FastifyInstance; let hub: WsHub; let url: string;

/** Opens a client and resolves once it is connected, collecting every message it receives. */
async function connect(): Promise<{ sock: WebSocket; messages: Record<string, unknown>[] }> {
  const sock = new WebSocket(url);
  const messages: Record<string, unknown>[] = [];
  sock.on("message", (raw) => messages.push(JSON.parse(String(raw)) as Record<string, unknown>));
  await new Promise((resolve) => sock.once("open", resolve));
  return { sock, messages };
}

/**
 * Waits for a message satisfying `want` that arrives *after* `from`.
 *
 * Matching from the start of the log is a trap here: a client already has a `state` in its
 * history, so waiting for "a state" returns instantly and the test races ahead of the server.
 */
async function untilAfter(
  messages: Record<string, unknown>[],
  from: number,
  want: (m: Record<string, unknown>) => boolean,
  timeoutMs = 1500,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = messages.slice(from).find(want);
    if (found) return found;
    if (Date.now() > deadline) {
      throw new Error(`nothing matched after index ${from} in ${JSON.stringify(messages)}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Waits for a message satisfying `want`, rather than for a fixed sleep. */
async function until(
  messages: Record<string, unknown>[],
  want: (m: Record<string, unknown>) => boolean,
  timeoutMs = 1500,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = messages.find(want);
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`no matching message in ${JSON.stringify(messages)}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(async () => {
  app = Fastify();
  hub = await registerWs(app, { getState: () => STATE });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  url = `ws://127.0.0.1:${port}/api/ws`;
});
afterEach(async () => { await app.close(); });

describe("who may open the socket at all", () => {
  it("refuses a connection from a foreign Origin", async () => {
    const sock = new WebSocket(url, { headers: { origin: "http://evil.example" } });
    const result = await new Promise<string>((resolve) => {
      sock.on("message", () => resolve("got-state"));   // should never happen
      sock.on("close", (code) => resolve(`close:${code}`));
      sock.on("error", () => resolve("error"));
    });
    expect(result).toBe("close:1008");
  });

  it("accepts the app's own Origin", async () => {
    const origin = url.replace("ws://", "http://").replace("/api/ws", "");
    const sock = new WebSocket(url, { headers: { origin } });
    const messages: Record<string, unknown>[] = [];
    sock.on("message", (raw) => messages.push(JSON.parse(String(raw)) as Record<string, unknown>));
    await new Promise((res) => sock.once("open", res));
    await until(messages, (m) => m.type === "state");
    sock.close();
  });

  it("allows an absent Origin — a native player, not a browser making a cross-site request", async () => {
    const sock = new WebSocket(url);   // the ws client sends no Origin header
    const messages: Record<string, unknown>[] = [];
    sock.on("message", (raw) => messages.push(JSON.parse(String(raw)) as Record<string, unknown>));
    await new Promise((res) => sock.once("open", res));
    await until(messages, (m) => m.type === "state");
    sock.close();
  });
});

describe("the wall's socket", () => {
  it("sends the state to a client the moment it connects", async () => {
    const a = await connect();
    expect(await until(a.messages, (m) => m.type === "state")).toMatchObject({ state: STATE });
    a.sock.close();
  });

  // `null` and `5` are valid JSON; reading `.type` off null threw inside the handler.
  it("ignores JSON that is not an object, and stays usable", async () => {
    const a = await connect();
    a.sock.send("null"); a.sock.send("5");
    await new Promise((r) => setTimeout(r, 50));
    expect(a.sock.readyState).toBe(WebSocket.OPEN);
    const from = a.messages.length;
    hub.broadcastState({ ...STATE, status: "playing" });
    await untilAfter(a.messages, from, (m) => m.type === "state");
    a.sock.close();
  });

  /**
   * A wall from before 2026-10-27 claims the "audio role" on every open, and a page could report
   * playback. Nothing decodes in a page any more ("This screen" is the Pi's own output), so all of
   * it is ignored: no reply, and the socket carries on as before.
   */
  it("ignores an old wall's claim and a page's playback reports", async () => {
    const wall = await connect();
    await until(wall.messages, (m) => m.type === "state");
    wall.sock.send(JSON.stringify({ type: "claim-audio", takeover: true, native: true }));
    wall.sock.send(JSON.stringify({ type: "position", positionS: 5 }));
    wall.sock.send(JSON.stringify({ type: "ended" }));
    wall.sock.send(JSON.stringify({ type: "error" }));
    await new Promise((r) => setTimeout(r, 80));
    expect(wall.messages.map((m) => m.type)).toEqual(["state"]);
    expect(wall.sock.readyState).toBe(WebSocket.OPEN);
    const from = wall.messages.length;
    hub.broadcastState({ ...STATE, status: "playing" });
    await untilAfter(wall.messages, from, (m) => m.type === "state");
    wall.sock.close();
  });
});

describe("a controller surface (the phone's companion socket)", () => {
  let app2: FastifyInstance; let url2: string;

  beforeEach(async () => {
    app2 = Fastify();
    await (hub as unknown as WsHubHandle).attach(app2, {
      role: "controller", verify: (t) => t === "good", authTimeoutMs: 150,
    });
    await app2.listen({ port: 0, host: "127.0.0.1" });
    const a = app2.server.address();
    url2 = `ws://127.0.0.1:${typeof a === "object" && a !== null ? a.port : 0}/api/ws`;
  });
  afterEach(async () => { await app2.close(); });

  async function open(): Promise<{ sock: WebSocket; messages: Record<string, unknown>[]; closed: Promise<number> }> {
    const sock = new WebSocket(url2);
    const messages: Record<string, unknown>[] = [];
    sock.on("message", (raw) => messages.push(JSON.parse(String(raw)) as Record<string, unknown>));
    const closed = new Promise<number>((r) => sock.once("close", (code) => r(code)));
    await new Promise((r) => sock.once("open", r));
    return { sock, messages, closed };
  }

  it("says nothing until the phone authenticates, then sends state", async () => {
    const c = await open();
    await new Promise((r) => setTimeout(r, 50));
    expect(c.messages).toEqual([]);
    c.sock.send(JSON.stringify({ type: "auth", token: "good" }));
    await until(c.messages, (m) => m.type === "state");
    c.sock.close();
  });

  it("ignores JSON that is not an object before auth, and stays usable", async () => {
    const c = await open();
    c.sock.send("null"); c.sock.send("5");
    await new Promise((r) => setTimeout(r, 50));
    expect(c.sock.readyState).toBe(WebSocket.OPEN);
    c.sock.send(JSON.stringify({ type: "auth", token: "good" }));
    await until(c.messages, (m) => m.type === "state");
    c.sock.close();
  });

  it("closes with 4401 on a bad token", async () => {
    const c = await open();
    c.sock.send(JSON.stringify({ type: "auth", token: "bad" }));
    expect(await c.closed).toBe(UNPAIRED_CLOSE);
  });

  it("closes with 4401 when the phone never authenticates", async () => {
    const c = await open();
    expect(await c.closed).toBe(UNPAIRED_CLOSE);
  });

  // Ruling C1: messages before auth are ignored, not treated as a bad handshake -- only a bad
  // or missing token on an `auth` message, or the timeout, closes the socket.
  it("ignores non-auth messages before authenticating, then accepts a good auth", async () => {
    const c = await open();
    c.sock.send(JSON.stringify({ type: "claim-audio" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(c.sock.readyState).toBe(WebSocket.OPEN);
    c.sock.send(JSON.stringify({ type: "auth", token: "good" }));
    await until(c.messages, (m) => m.type === "state");
    c.sock.close();
  });

  it("gets the same broadcasts as the wall's socket", async () => {
    const wall = await connect();
    const phone = await open();
    phone.sock.send(JSON.stringify({ type: "auth", token: "good" }));
    await until(phone.messages, (m) => m.type === "state");
    const wallFrom = wall.messages.length; const phoneFrom = phone.messages.length;
    hub.broadcastState({ ...STATE, status: "playing" });
    await untilAfter(wall.messages, wallFrom, (m) => m.type === "state");
    const got = await untilAfter(phone.messages, phoneFrom, (m) => m.type === "state");
    expect((got.state as { status: string }).status).toBe("playing");
    wall.sock.close(); phone.sock.close();
  });
});


describe("meter frames", () => {
  async function withMeter() {
    await app.close();
    app = Fastify();
    let push: (f: MeterFrame) => void = () => {};
    const meter: MeterSource = { start: () => {}, stop: () => {}, onFrame: (cb) => { push = cb; } };
    const demand: boolean[] = [];
    hub = await registerWs(app, {
      getState: () => STATE, meter, onMeterDemand: (w) => demand.push(w),
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    url = `ws://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}/api/ws`;
    return { push: (f: MeterFrame) => push(f), demand };
  }
  const poll = async <T>(f: () => T | undefined | false): Promise<T> => {
    const deadline = Date.now() + 1500;
    for (;;) {
      const v = f(); if (v) return v;
      if (Date.now() > deadline) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const frame: MeterFrame = { left: 0.5, right: 0.25, bands: [0.1, 0.2] };

  it("goes only to clients that asked, and demand follows the first subscriber and the last close", async () => {
    const { push, demand } = await withMeter();
    const a = await connect(); const b = await connect();
    a.sock.send(JSON.stringify({ type: "meter", on: true }));
    await poll(() => demand.length === 1);
    expect(demand).toEqual([true]);
    push(frame);
    const got = await poll(() => a.messages.find((m) => m.type === "meter"));
    expect(got).toMatchObject({ type: "meter", frame });
    await new Promise((r) => setTimeout(r, 50));
    expect(b.messages.some((m) => m.type === "meter")).toBe(false);
    b.sock.send(JSON.stringify({ type: "meter", on: true }));
    await new Promise((r) => setTimeout(r, 50));
    expect(demand).toEqual([true]); // 1 -> 2 is not a crossing
    a.sock.close(); b.sock.send(JSON.stringify({ type: "meter", on: false }));
    await poll(() => demand.length === 2);
    expect(demand).toEqual([true, false]);
  });

  it("turning it off, or closing, stops the frames", async () => {
    const { push, demand } = await withMeter();
    const a = await connect();
    a.sock.send(JSON.stringify({ type: "meter", on: true }));
    await poll(() => demand.length === 1);
    a.sock.send(JSON.stringify({ type: "meter", on: false }));
    await poll(() => demand.length === 2);
    const n = a.messages.length;
    push(frame);
    await new Promise((r) => setTimeout(r, 50));
    expect(a.messages.length).toBe(n);
  });
});

describe("the wall's heartbeat", () => {
  it("passes what the wall says, including which wall it is, to the watch", async () => {
    const beats: unknown[] = [];
    const a = Fastify();
    await registerWs(a, { getState: () => STATE, onKioskAlive: (b) => beats.push(b) });
    await a.listen({ port: 0, host: "127.0.0.1" });
    const addr = a.server.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    const sock = new WebSocket(`ws://127.0.0.1:${port}/api/ws`);
    await new Promise((r) => sock.once("open", r));
    sock.send(JSON.stringify({ type: "kiosk-alive", wall: "native", heapMB: 90, frameAgoMs: 3 }));
    sock.send(JSON.stringify({ type: "kiosk-alive", heapMB: 400, frameAgoMs: 16 }));
    const deadline = Date.now() + 1500;
    while (beats.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(beats).toEqual([{ heapMB: 90, frameAgoMs: 3, wall: "native" }, { heapMB: 400, frameAgoMs: 16, wall: undefined }]);
    sock.close();
    await a.close();
  });
});
