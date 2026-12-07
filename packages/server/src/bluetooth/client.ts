import { request } from "node:http";

export interface BtDevice { address: string; name: string; paired: boolean; connected: boolean }
/** `busy`: the speaker is mid-connection already (often connecting itself) -- wait, don't retry. */
export type BtResult = { ok: true } | { ok: false; error: string; busy?: true };
export interface BluetoothClient {
  /** `bus`: the adapter in use, USB dongle or the Pi's own. Absent from an older helper. */
  status(): Promise<{ adapter: { powered: boolean; bus?: "usb" | "onboard" }; scanning: boolean; devices: BtDevice[] }>;
  scan(): Promise<BtResult>;
  pair(address: string): Promise<BtResult>;
  connect(address: string): Promise<BtResult>;
  disconnect(address: string): Promise<BtResult>;
  forget(address: string): Promise<BtResult>;
}

export const UNAVAILABLE = "Bluetooth isn't available on this machine";

export interface BluetoothTimeouts { pair: number; connect: number; quick: number }
const DEFAULT_TIMEOUTS: BluetoothTimeouts = { pair: 60_000, connect: 30_000, quick: 10_000 };

/**
 * Talks to the Bluetooth helper over its Unix socket. The helper is the only process that touches
 * BlueZ; the server sees a small JSON interface and no network surface. A transport failure,
 * timeout, non-2xx reply or reply of the wrong shape rejects (the routes read that as "not
 * available"); a refusal comes back as `{ ok: false, error }`.
 */
export function createBluetoothClient(
  socketPath: string,
  options: { timeouts?: Partial<BluetoothTimeouts> } = {},
): BluetoothClient {
  const t = { ...DEFAULT_TIMEOUTS, ...options.timeouts };

  async function call(path: string, body: unknown, timeoutMs: number): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      const payload = JSON.stringify(body ?? {});
      const req = request(
        { socketPath, path, method: "POST", headers: { "content-type": "application/json" } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("error", (e) => reject(new Error(`bluetooth helper unreachable: ${e.message}`)));
          res.on("aborted", () => reject(new Error("bluetooth helper unreachable: aborted")));
          res.on("end", () => {
            if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
              reject(new Error(`bluetooth helper answered ${res.statusCode}`));
              return;
            }
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString()));
            } catch {
              reject(new Error("bluetooth helper returned something that was not JSON"));
            }
          });
        },
      );
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        reject(new Error("bluetooth helper timed out"));
      });
      req.on("error", (e) => reject(new Error(`bluetooth helper unreachable: ${e.message}`)));
      req.end(payload);
    });
  }

  async function act(path: string, body: unknown, timeoutMs: number): Promise<BtResult> {
    const r = (await call(path, body, timeoutMs)) as { ok?: unknown; error?: unknown; busy?: unknown } | null;
    if (!r || typeof r.ok !== "boolean") throw new Error("bluetooth helper replied with an unexpected shape");
    if (r.ok) return { ok: true };
    if (typeof r.error !== "string") throw new Error("bluetooth helper replied with an unexpected shape");
    return r.busy === true ? { ok: false, error: r.error, busy: true } : { ok: false, error: r.error };
  }

  return {
    status: async () => {
      const r = (await call("/status", {}, t.quick)) as { adapter?: { powered?: unknown }; devices?: unknown } | null;
      if (!r || !Array.isArray(r.devices) || typeof r.adapter?.powered !== "boolean") {
        throw new Error("bluetooth helper replied with an unexpected shape");
      }
      return r as Awaited<ReturnType<BluetoothClient["status"]>>;
    },
    scan: () => act("/scan", {}, t.quick),
    pair: (address) => act("/pair", { address }, t.pair),
    connect: (address) => act("/connect", { address }, t.connect),
    disconnect: (address) => act("/disconnect", { address }, t.quick),
    forget: (address) => act("/forget", { address }, t.quick),
  };
}
