import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerBluetoothRoutes } from "./bluetooth.js";
import { UNAVAILABLE, type BluetoothClient } from "../bluetooth/client.js";
import type { Codecs } from "../bluetooth/codecs.js";

const client = (over: Partial<BluetoothClient> = {}): BluetoothClient => ({
  status: async () => ({ adapter: { powered: true }, scanning: false, devices: [{ address: "AA:AA:AA:AA:AA:AA", name: "Echo", paired: true, connected: false }] }),
  scan: async () => ({ ok: true }), pair: async () => ({ ok: true }), connect: async () => ({ ok: true }),
  disconnect: async () => ({ ok: true }), forget: async () => ({ ok: true }), ...over,
});

describe("bluetooth routes", () => {
  it("lists speakers with available: true", async () => {
    const app = Fastify(); registerBluetoothRoutes(app, { bluetooth: client() });
    const res = await app.inject({ url: "/api/bluetooth" });
    expect(res.json()).toMatchObject({ available: true, devices: [{ name: "Echo" }] });
  });

  it("says Bluetooth is unavailable when there is no helper, without failing", async () => {
    const app = Fastify(); registerBluetoothRoutes(app, {});
    expect((await app.inject({ url: "/api/bluetooth" })).json()).toEqual({ available: false, error: UNAVAILABLE, devices: [] });
    const r = await app.inject({ method: "POST", url: "/api/bluetooth/scan" });
    expect(r.statusCode).toBe(503);
  });

  it("says Bluetooth is unavailable when the helper's socket is refused", async () => {
    const app = Fastify();
    registerBluetoothRoutes(app, { bluetooth: client({ status: async () => { throw new Error("ECONNREFUSED"); } }) });
    expect((await app.inject({ url: "/api/bluetooth" })).json()).toMatchObject({ available: false, error: UNAVAILABLE });
  });

  it("passes a pairing refusal through as 409 with its words", async () => {
    const app = Fastify();
    registerBluetoothRoutes(app, { bluetooth: client({ pair: async () => ({ ok: false, error: "The speaker didn't answer — is it still in pairing mode?" }) }) });
    const r = await app.inject({ method: "POST", url: "/api/bluetooth/pair", payload: { address: "AA:AA:AA:AA:AA:AA" } });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: "The speaker didn't answer — is it still in pairing mode?" });
  });

  it("rejects a body with no address", async () => {
    const pair = vi.fn(async () => ({ ok: true as const }));
    const app = Fastify(); registerBluetoothRoutes(app, { bluetooth: client({ pair }) });
    expect((await app.inject({ method: "POST", url: "/api/bluetooth/pair", payload: {} })).statusCode).toBe(400);
    expect(pair).not.toHaveBeenCalled();
  });

  it("sends a lowercase address to the client uppercased", async () => {
    const pair = vi.fn(async () => ({ ok: true as const }));
    const app = Fastify(); registerBluetoothRoutes(app, { bluetooth: client({ pair }) });
    await app.inject({ method: "POST", url: "/api/bluetooth/pair", payload: { address: "aa:bb:cc:dd:ee:ff" } });
    expect(pair).toHaveBeenCalledWith("AA:BB:CC:DD:EE:FF");
  });

  it("rejects a malformed address with 400", async () => {
    const app = Fastify(); registerBluetoothRoutes(app, { bluetooth: client() });
    expect((await app.inject({ method: "POST", url: "/api/bluetooth/pair", payload: { address: "nope" } })).statusCode).toBe(400);
  });

  it("answers 503 when a client call throws", async () => {
    const app = Fastify(); registerBluetoothRoutes(app, { bluetooth: client({ pair: async () => { throw new Error("timed out"); } }) });
    const r = await app.inject({ method: "POST", url: "/api/bluetooth/pair", payload: { address: "AA:AA:AA:AA:AA:AA" } });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ error: UNAVAILABLE });
  });

  for (const action of ["connect", "disconnect", "forget"] as const) {
    it(`${action} calls the client with the address`, async () => {
      const fn = vi.fn(async () => ({ ok: true as const }));
      const app = Fastify(); registerBluetoothRoutes(app, { bluetooth: client({ [action]: fn }) });
      const r = await app.inject({ method: "POST", url: `/api/bluetooth/${action}`, payload: { address: "AA:AA:AA:AA:AA:AA" } });
      expect(r.json()).toEqual({ ok: true });
      expect(fn).toHaveBeenCalledWith("AA:AA:AA:AA:AA:AA");
    });
  }

  it("tells the destinations after every successful action, and not after a refusal", async () => {
    const onChanged = vi.fn(async () => {});
    const app = Fastify();
    registerBluetoothRoutes(app, { bluetooth: client({ pair: async () => ({ ok: false, error: "no" }) }), onChanged });
    await app.inject({ method: "POST", url: "/api/bluetooth/scan" });
    await app.inject({ method: "POST", url: "/api/bluetooth/connect", payload: { address: "AA:AA:AA:AA:AA:AA" } });
    expect(onChanged).toHaveBeenCalledTimes(2);
    await app.inject({ method: "POST", url: "/api/bluetooth/pair", payload: { address: "AA:AA:AA:AA:AA:AA" } });
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("moves the output to this screen when the chosen speaker is forgotten", async () => {
    const select = vi.fn(async () => ({ ok: true }));
    const app = Fastify();
    registerBluetoothRoutes(app, { bluetooth: client(), destinations: { current: () => "bluetooth:AA:AA:AA:AA:AA:AA", select } });
    const r = await app.inject({ method: "POST", url: "/api/bluetooth/forget", payload: { address: "aa:aa:aa:aa:aa:aa" } });
    expect(r.json()).toEqual({ ok: true });
    expect(select).toHaveBeenCalledWith("browser");
  });

  it("leaves the output alone when a speaker that is not chosen is forgotten, or forgetting fails", async () => {
    const select = vi.fn(async () => ({ ok: true }));
    const app = Fastify();
    registerBluetoothRoutes(app, { bluetooth: client(), destinations: { current: () => "bluetooth:BB:BB:BB:BB:BB:BB", select } });
    await app.inject({ method: "POST", url: "/api/bluetooth/forget", payload: { address: "AA:AA:AA:AA:AA:AA" } });
    const refused = Fastify();
    registerBluetoothRoutes(refused, {
      bluetooth: client({ forget: async () => ({ ok: false, error: "no" }) }),
      destinations: { current: () => "bluetooth:AA:AA:AA:AA:AA:AA", select },
    });
    await refused.inject({ method: "POST", url: "/api/bluetooth/forget", payload: { address: "AA:AA:AA:AA:AA:AA" } });
    expect(select).not.toHaveBeenCalled();
  });
});

const codecsFake = (over: Partial<Codecs> = {}): Codecs => ({
  list: async () => ({ active: "aptx", available: ["ldac", "aptx"] }),
  set: async () => ({ ok: true }),
  chosen: () => null,
  remember: vi.fn(),
  defaultFor: async () => "aptx",
  apply: vi.fn(async () => {}),
  ...over,
});
const ADDR = "AA:AA:AA:AA:AA:AA";

describe("bluetooth codec routes", () => {
  it("passes the adapter's bus through with the status", async () => {
    const app = Fastify();
    registerBluetoothRoutes(app, { bluetooth: client({ status: async () => ({ adapter: { powered: true, bus: "usb" }, scanning: false, devices: [] }) }) });
    expect((await app.inject({ url: "/api/bluetooth" })).json()).toMatchObject({ adapter: { bus: "usb" } });
  });

  it("answers a speaker's codecs: available, active, chosen and default", async () => {
    const app = Fastify();
    registerBluetoothRoutes(app, { bluetooth: client(), codecs: codecsFake({ chosen: () => "ldac" }) });
    const r = await app.inject({ url: `/api/bluetooth/codec?address=${ADDR.toLowerCase()}` });
    expect(r.json()).toEqual({ available: ["ldac", "aptx"], active: "aptx", chosen: "ldac", default: "aptx" });
  });

  it("answers nothing to choose for a speaker that isn't connected, or with no codec support", async () => {
    const app = Fastify();
    registerBluetoothRoutes(app, { bluetooth: client(), codecs: codecsFake({ list: async () => null }) });
    expect((await app.inject({ url: `/api/bluetooth/codec?address=${ADDR}` })).json())
      .toEqual({ available: [], active: null, chosen: null, default: null });
    const none = Fastify(); registerBluetoothRoutes(none, { bluetooth: client() });
    expect((await none.inject({ url: `/api/bluetooth/codec?address=${ADDR}` })).json())
      .toEqual({ available: [], active: null, chosen: null, default: null });
  });

  it("rejects a bad address or codec with 400", async () => {
    const app = Fastify(); registerBluetoothRoutes(app, { bluetooth: client(), codecs: codecsFake() });
    expect((await app.inject({ url: "/api/bluetooth/codec?address=nope" })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/bluetooth/codec", payload: { address: ADDR, codec: "aptx_hd" } })).statusCode).toBe(400);
  });

  it("switches and remembers a choice", async () => {
    const set = vi.fn(async () => ({ ok: true as const }));
    const remember = vi.fn();
    const app = Fastify(); registerBluetoothRoutes(app, { bluetooth: client(), codecs: codecsFake({ set, remember }) });
    const r = await app.inject({ method: "POST", url: "/api/bluetooth/codec", payload: { address: ADDR.toLowerCase(), codec: "ldac" } });
    expect(r.json()).toEqual({ ok: true });
    expect(set).toHaveBeenCalledWith(ADDR, "ldac"); expect(remember).toHaveBeenCalledWith(ADDR, "ldac");
  });

  it("refuses with 409 and words, and remembers nothing", async () => {
    const remember = vi.fn();
    const app = Fastify();
    registerBluetoothRoutes(app, { bluetooth: client(), codecs: codecsFake({ set: async () => ({ ok: false, error: "Connect the speaker first" }), remember }) });
    const r = await app.inject({ method: "POST", url: "/api/bluetooth/codec", payload: { address: ADDR, codec: "aptx" } });
    expect(r.statusCode).toBe(409); expect(r.json()).toEqual({ error: "Connect the speaker first" });
    expect(remember).not.toHaveBeenCalled();
  });

  it("applies the wanted codec after a Settings connect", async () => {
    const apply = vi.fn(async () => {});
    const app = Fastify(); registerBluetoothRoutes(app, { bluetooth: client(), codecs: codecsFake({ apply }) });
    await app.inject({ method: "POST", url: "/api/bluetooth/connect", payload: { address: ADDR } });
    expect(apply).toHaveBeenCalledWith(ADDR, { waitMs: expect.any(Number) });
  });
});
