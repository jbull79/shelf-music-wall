import { chooseAdapter, type Bus } from "./adapters.js";
import { isAudioDevice } from "./filter.js";
import type { Bluez, BtDevice, Result } from "./types.js";

const UNREACHABLE = "Can't reach the speaker";
const ADDRESS = /^[0-9A-F]{2}(?::[0-9A-F]{2}){5}$/i;
const PAIR_CONNECT_TRIES = 3;
const NO_ANSWER = "The speaker didn't answer — is it still in pairing mode?";
const TRY_AGAIN = "Bluetooth couldn't do that — try again";
const ADAPTER_OFF = "Bluetooth is switched off on this Pi";

export interface BluetoothApi {
  status(): Promise<{ adapter: { powered: boolean; bus: Bus }; scanning: boolean; devices: BtDevice[] }>;
  scan(): Promise<Result>;
  pair(address: string): Promise<Result>;
  connect(address: string): Promise<Result>;
  disconnect(address: string): Promise<Result>;
  forget(address: string): Promise<Result>;
}

/**
 * Everything Settings can ask of Bluetooth, over whatever BlueZ the helper was given.
 *
 * Holds no state of its own beyond "a scan is running" and the operations in flight: BlueZ
 * remembers what is paired. A second request for something already happening joins it rather
 * than starting it again -- two taps on Pair are one pairing.
 */
export function createBluetoothApi(bluez: Bluez, opts: { scanMs?: number; pairConnectRetryMs?: number } = {}): BluetoothApi {
  const scanMs = opts.scanMs ?? 15_000;
  const pairConnectRetryMs = opts.pairConnectRetryMs ?? 3_000;
  let scanning = false;
  const inFlight = new Map<string, Promise<Result>>();

  async function ensureOn(): Promise<Result> {
    try {
      if (!(await bluez.powered())) await bluez.powerOn();
      return { ok: true };
    } catch {
      return { ok: false, error: ADAPTER_OFF };
    }
  }

  function once(key: string, fn: () => Promise<Result>): Promise<Result> {
    const running = inFlight.get(key);
    if (running) return running;
    const p = fn().finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
  }

  /** BlueZ's answer to a Connect that clashes with one already under way, or a needless one. */
  const errorType = (e: unknown): string => String((e as { type?: unknown })?.type ?? "");
  const connectFailure = (e: unknown): Result => {
    if (errorType(e) === "org.bluez.Error.AlreadyConnected") return { ok: true };
    const busy = errorType(e) === "org.bluez.Error.InProgress" || /in progress/i.test(String((e as Error)?.message ?? ""));
    return busy ? { ok: false, error: UNREACHABLE, busy: true } : { ok: false, error: UNREACHABLE };
  };

  /**
   * A pairing leaves a bare link with no audio on it, which BlueZ soon drops (WH-1000XM2, the owner
   * 2026-10-29: connected, then gone until Connect was tapped). So connect now, a few times, since
   * a speaker just paired may refuse for a moment. Never fails the pairing: Connect is still there.
   */
  async function connectAfterPairing(a: string): Promise<void> {
    for (let tries = 1; ; tries++) {
      try { await bluez.connect(a); return; } catch (e) {
        const r = connectFailure(e);
        if (r.ok || r.busy || tries >= PAIR_CONNECT_TRIES) return;
      }
      await new Promise((res) => setTimeout(res, pairConnectRetryMs));
    }
  }

  function onDevice(address: string, what: string, fn: () => Promise<void>, failure: string | ((e: unknown) => Result), powerOn = true): Promise<Result> {
    if (!ADDRESS.test(address)) return Promise.resolve({ ok: false, error: "not a Bluetooth address" });
    return once(`${what} ${address.toUpperCase()}`, async () => {
      if (powerOn) {
        const on = await ensureOn();
        if (!on.ok) return on;
      }
      try { await fn(); return { ok: true }; } catch (e) {
        return typeof failure === "function" ? failure(e) : { ok: false, error: failure };
      }
    });
  }

  return {
    async status() {
      const [powered, adapter, raw, all] = await Promise.all([
        bluez.powered(), bluez.adapterAddress(), bluez.devices(), bluez.adapters(),
      ]);
      const bus = chooseAdapter(all).active?.bus ?? "onboard";
      const devices = raw
        .filter((d) => isAudioDevice(d, adapter))
        .map((d) => ({ address: d.address.toUpperCase(), name: d.alias ?? d.name ?? d.address.toUpperCase(), paired: d.paired, connected: d.connected }))
        .sort((a, b) => Number(b.paired) - Number(a.paired) || a.name.localeCompare(b.name));
      return { adapter: { powered, bus }, scanning, devices };
    },

    scan: () => once("scan", async () => {
      if (scanning) return { ok: true };
      const on = await ensureOn();
      if (!on.ok) return on;
      try { await bluez.startDiscovery(); } catch { return { ok: false, error: ADAPTER_OFF }; }
      scanning = true;
      const t = setTimeout(() => { scanning = false; void bluez.stopDiscovery().catch(() => undefined); }, scanMs);
      t.unref?.();
      return { ok: true };
    }),

    pair: (a) => onDevice(a, "pair", async () => {
      bluez.allowPairing(a);
      try {
        const known = (await bluez.devices()).find((d) => d.address.toUpperCase() === a.toUpperCase());
        if (!known?.paired) await bluez.pair(a);
        await bluez.trust(a);
        await connectAfterPairing(a);
      } finally {
        bluez.endPairing(a);
      }
    }, NO_ANSWER),
    connect: (a) => onDevice(a, "connect", () => bluez.connect(a), connectFailure),
    disconnect: (a) => onDevice(a, "disconnect", () => bluez.disconnect(a), TRY_AGAIN, false),
    forget: (a) => onDevice(a, "forget", () => bluez.remove(a), TRY_AGAIN, false),
  };
}
