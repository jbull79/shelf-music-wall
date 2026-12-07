import { afterEach, describe, expect, it, vi } from "vitest";
import { createBluetoothApi } from "./api.js";
import type { AdapterInfo } from "./adapters.js";
import type { Bluez, RawDevice } from "./types.js";

const A2DP = "0000110b-0000-1000-8000-00805f9b34fb";
const echo: RawDevice = { address: "AA:AA:AA:AA:AA:AA", name: "Echo", alias: null, paired: false, connected: false, cls: null, uuids: [A2DP] };
const phone: RawDevice = { address: "BB:BB:BB:BB:BB:BB", name: "Phone", alias: null, paired: true, connected: false, cls: 0x5a020c, uuids: [] };

const ONBOARD: AdapterInfo = { path: "/org/bluez/hci0", address: "E4:5F:01:0F:52:67", powered: true, bus: "onboard" };

function fakeBluez(devs: RawDevice[] = [echo, phone], adapters: AdapterInfo[] = [ONBOARD]): Bluez & { calls: string[] } {
  const calls: string[] = [];
  let on = false;
  const rec = (n: string) => async (a?: string) => { calls.push(a ? `${n} ${a}` : n); };
  return {
    calls,
    adapterAddress: async () => "E4:5F:01:0F:52:67",
    adapters: async () => adapters,
    powered: async () => on,
    powerOn: async () => { on = true; calls.push("powerOn"); },
    startDiscovery: rec("startDiscovery"), stopDiscovery: rec("stopDiscovery"),
    devices: async () => devs,
    allowPairing: (a: string) => { calls.push(`allowPairing ${a}`); },
    endPairing: (a: string) => { calls.push(`endPairing ${a}`); },
    pair: rec("pair"), trust: rec("trust"), connect: rec("connect"), disconnect: rec("disconnect"), remove: rec("remove"),
  };
}

describe("bluetooth api", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("lists audio devices only, paired first, alias over name, uppercase addresses", async () => {
    const mk = (o: Partial<RawDevice>): RawDevice => ({ ...echo, ...o });
    const devs = [
      mk({ address: "cc:cc:cc:cc:cc:cc", name: "Zed", alias: null, paired: false }),
      mk({ address: "dd:dd:dd:dd:dd:dd", name: "Plain", alias: "Kitchen", paired: true }),
      mk({ address: "ee:ee:ee:ee:ee:ee", name: null, alias: null, paired: true }),
      phone,
    ];
    const s = await createBluetoothApi(fakeBluez(devs)).status();
    expect(s.devices).toEqual([
      { address: "EE:EE:EE:EE:EE:EE", name: "EE:EE:EE:EE:EE:EE", paired: true, connected: false },
      { address: "DD:DD:DD:DD:DD:DD", name: "Kitchen", paired: true, connected: false },
      { address: "CC:CC:CC:CC:CC:CC", name: "Zed", paired: false, connected: false },
    ]);
  });

  it("says which bus the adapter in use is on", async () => {
    expect((await createBluetoothApi(fakeBluez()).status()).adapter).toEqual({ powered: false, bus: "onboard" });
    const usb: AdapterInfo = { path: "/org/bluez/hci1", address: "00:1A:7D:00:00:02", powered: true, bus: "usb" };
    expect((await createBluetoothApi(fakeBluez([echo], [ONBOARD, usb])).status()).adapter.bus).toBe("usb");
  });

  it("powers the adapter on before scanning, and stops discovery after the window", async () => {
    vi.useFakeTimers();
    const b = fakeBluez();
    const api = createBluetoothApi(b, { scanMs: 15_000 });
    expect(await api.scan()).toEqual({ ok: true });
    expect(b.calls).toEqual(["powerOn", "startDiscovery"]);
    expect((await api.status()).scanning).toBe(true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(b.calls).toContain("stopDiscovery");
    expect((await api.status()).scanning).toBe(false);
  });

  it("a second scan while one runs does not start another", async () => {
    vi.useFakeTimers();
    const b = fakeBluez();
    const api = createBluetoothApi(b);
    await api.scan(); await api.scan();
    expect(b.calls.filter((c) => c === "startDiscovery")).toHaveLength(1);
  });

  it("pairing also trusts, so the speaker may reconnect when chosen, then connects it", async () => {
    const b = fakeBluez();
    expect(await createBluetoothApi(b).pair(echo.address)).toEqual({ ok: true });
    expect(b.calls).toEqual(["powerOn", `allowPairing ${echo.address}`, `pair ${echo.address}`,
      `trust ${echo.address}`, `connect ${echo.address}`, `endPairing ${echo.address}`]);
  });

  // The owner 2026-10-29: WH-1000XM2 forgotten and paired again, then dropped until Connect was
  // tapped. A pairing leaves a bare link with no audio on it, which BlueZ soon drops.
  describe("connecting straight after pairing", () => {
    const refused = Object.assign(new Error("br-connection-refused"), { type: "org.bluez.Error.Failed" });

    it("tries again when the speaker refuses at first", async () => {
      const b = fakeBluez(); let n = 0;
      b.connect = async (a) => { b.calls.push(`connect ${a}`); if (++n < 3) throw refused; };
      expect(await createBluetoothApi(b, { pairConnectRetryMs: 0 }).pair(echo.address)).toEqual({ ok: true });
      expect(b.calls.filter((c) => c.startsWith("connect"))).toHaveLength(3);
    });

    it("gives up after three tries, and the pairing still stands", async () => {
      const b = fakeBluez();
      b.connect = async (a) => { b.calls.push(`connect ${a}`); throw refused; };
      expect(await createBluetoothApi(b, { pairConnectRetryMs: 0 }).pair(echo.address)).toEqual({ ok: true });
      expect(b.calls.filter((c) => c.startsWith("connect"))).toHaveLength(3);
      expect(b.calls.at(-1)).toBe(`endPairing ${echo.address}`);
    });

    it("leaves a speaker already connecting itself to it", async () => {
      const b = fakeBluez();
      b.connect = async (a) => { b.calls.push(`connect ${a}`); throw Object.assign(new Error("In Progress"), { type: "org.bluez.Error.InProgress" }); };
      expect(await createBluetoothApi(b, { pairConnectRetryMs: 0 }).pair(echo.address)).toEqual({ ok: true });
      expect(b.calls.filter((c) => c.startsWith("connect"))).toHaveLength(1);
    });

    it("waits between tries", async () => {
      vi.useFakeTimers();
      const b = fakeBluez(); let n = 0;
      b.connect = async (a) => { b.calls.push(`connect ${a}`); if (++n < 2) throw refused; };
      const done = createBluetoothApi(b).pair(echo.address);
      await vi.advanceTimersByTimeAsync(2_900);
      expect(b.calls.filter((c) => c.startsWith("connect"))).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(await done).toEqual({ ok: true });
      expect(b.calls.filter((c) => c.startsWith("connect"))).toHaveLength(2);
    });
  });

  // The agent may be asked to authorise the speaker's services after Pair returns, while it is
  // being trusted: the address stays approvable until trust is done, and no longer.
  it("keeps the speaker approvable from before pairing until trust completes, even on failure", async () => {
    const b = fakeBluez();
    b.trust = async (a) => { b.calls.push(`trust ${a}`); throw new Error("org.bluez.Error.Failed"); };
    expect(await createBluetoothApi(b).pair(echo.address)).toMatchObject({ ok: false });
    expect(b.calls).toEqual(["powerOn", `allowPairing ${echo.address}`, `pair ${echo.address}`,
      `trust ${echo.address}`, `endPairing ${echo.address}`]);
  });

  it("a second pair of the same speaker while the first runs waits for it", async () => {
    let release!: () => void;
    const b = fakeBluez();
    b.pair = vi.fn(() => new Promise<void>((r) => { release = r; }));
    const api = createBluetoothApi(b);
    const one = api.pair(echo.address); const two = api.pair(echo.address);
    await vi.waitFor(() => expect(b.pair).toHaveBeenCalled());
    release();
    expect(await one).toEqual({ ok: true }); expect(await two).toEqual({ ok: true });
    expect(b.pair).toHaveBeenCalledTimes(1);
  });

  it("a speaker that will not pair is told in words", async () => {
    const b = fakeBluez();
    b.pair = async () => { throw new Error("org.bluez.Error.AuthenticationFailed"); };
    expect(await createBluetoothApi(b).pair(echo.address))
      .toEqual({ ok: false, error: "The speaker didn't answer — is it still in pairing mode?" });
  });

  it("refuses an address that is not a Bluetooth address, without asking BlueZ", async () => {
    const b = fakeBluez();
    expect(await createBluetoothApi(b).connect("../../etc")).toEqual({ ok: false, error: "not a Bluetooth address" });
    expect(b.calls).toEqual([]);
  });

  it("an adapter that cannot be powered on says so", async () => {
    const b = fakeBluez();
    b.powerOn = async () => { throw new Error("org.bluez.Error.Failed"); };
    expect(await createBluetoothApi(b).scan()).toEqual({ ok: false, error: "Bluetooth is switched off on this Pi" });
  });

  it("a failed connect says it can't reach the speaker", async () => {
    const b = fakeBluez();
    b.connect = async () => { throw new Error("x"); };
    expect(await createBluetoothApi(b).connect(echo.address)).toEqual({ ok: false, error: "Can't reach the speaker" });
  });

  // shelf, 2026-10-09: headphones switched on reconnect by themselves; a Connect at the same
  // moment is refused "in progress". That is busy, not unreachable -- the caller should wait.
  it("a connect refused as already in progress says busy", async () => {
    const b = fakeBluez();
    b.connect = async () => { throw Object.assign(new Error("Operation already in progress"), { type: "org.bluez.Error.InProgress" }); };
    expect(await createBluetoothApi(b).connect(echo.address)).toEqual({ ok: false, error: "Can't reach the speaker", busy: true });
  });

  it("a connect to a speaker that is already connected is fine", async () => {
    const b = fakeBluez();
    b.connect = async () => { throw Object.assign(new Error("Already Connected"), { type: "org.bluez.Error.AlreadyConnected" }); };
    expect(await createBluetoothApi(b).connect(echo.address)).toEqual({ ok: true });
  });

  it("a failed forget says to try again", async () => {
    const b = fakeBluez();
    b.remove = async () => { throw new Error("x"); };
    expect(await createBluetoothApi(b).forget(echo.address)).toEqual({ ok: false, error: "Bluetooth couldn't do that \u2014 try again" });
  });

  it("pairing an already-paired speaker only trusts it", async () => {
    const b = fakeBluez([{ ...echo, paired: true }]);
    b.pair = vi.fn(async () => undefined);
    expect(await createBluetoothApi(b).pair(echo.address.toLowerCase())).toEqual({ ok: true });
    expect(b.pair).not.toHaveBeenCalled();
    expect(b.calls).toContain(`trust ${echo.address.toLowerCase()}`);
  });

  it("forget and disconnect never power the adapter on", async () => {
    const b = fakeBluez();
    b.powerOn = vi.fn(async () => { throw new Error("off"); });
    const api = createBluetoothApi(b);
    expect(await api.forget(echo.address)).toEqual({ ok: true });
    expect(await api.disconnect(echo.address)).toEqual({ ok: true });
    expect(b.calls).toEqual([`remove ${echo.address}`, `disconnect ${echo.address}`]);
    expect(b.powerOn).not.toHaveBeenCalled();
  });
});
