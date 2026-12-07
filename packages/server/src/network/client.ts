import { request } from "node:http";

export type TsState = "on" | "off" | "signed-out" | "starting" | "unavailable";
export type TsAction = "up" | "down" | "login" | "logout";
export interface WifiNetwork { ssid: string; signal: number; bars: number; secure: boolean; connected: boolean; saved: boolean }
/** What the helper reports (packages/network NetStatus). */
export interface NetStatus {
  nm: boolean;
  wired: { present: boolean; connected: boolean; address: string | null };
  wifi: { present: boolean; enabled: boolean; held: boolean; ssid: string | null; signal: number | null; address: string | null };
  offWhenCabled: boolean;
  scanning: boolean;
  networks: WifiNetwork[];
  tailscale: { state: TsState; tailnet: string | null; address: string | null; loginUrl: string | null };
}
export type NetResult = { ok: true; url?: string } | { ok: false; error: string };

export interface NetworkClient {
  status(): Promise<NetStatus>;
  scan(): Promise<NetResult>;
  setWifi(on: boolean): Promise<NetResult>;
  join(ssid: string, password?: string): Promise<NetResult>;
  forget(ssid: string): Promise<NetResult>;
  setOffWhenCabled(on: boolean): Promise<NetResult>;
  tailscale(action: TsAction): Promise<NetResult>;
}

export const UNAVAILABLE = "Not available on this machine";

/** A join waits for association, the key exchange and DHCP (the helper gives up at 45 s). */
export interface NetworkTimeouts { join: number; quick: number }
const DEFAULT_TIMEOUTS: NetworkTimeouts = { join: 60_000, quick: 20_000 };

/**
 * Talks to the network helper over its Unix socket, as the Bluetooth client does to its helper:
 * a transport failure, timeout, non-2xx or wrong-shaped reply rejects (the routes read that as
 * "not available"); a refusal comes back as `{ ok: false, error }`. A join's body holds the
 * password: it goes to the socket and nowhere else.
 */
export function createNetworkClient(socketPath: string, options: { timeouts?: Partial<NetworkTimeouts> } = {}): NetworkClient {
  const t = { ...DEFAULT_TIMEOUTS, ...options.timeouts };

  function call(path: string, body: unknown, timeoutMs: number): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      const req = request(
        { socketPath, path, method: "POST", headers: { "content-type": "application/json" } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("error", (e) => reject(new Error(`network helper unreachable: ${e.message}`)));
          res.on("aborted", () => reject(new Error("network helper unreachable: aborted")));
          res.on("end", () => {
            if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
              reject(new Error(`network helper answered ${res.statusCode}`));
              return;
            }
            try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch {
              reject(new Error("network helper returned something that was not JSON"));
            }
          });
        },
      );
      req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error("network helper timed out")); });
      req.on("error", (e) => reject(new Error(`network helper unreachable: ${e.message}`)));
      req.end(JSON.stringify(body ?? {}));
    });
  }

  async function act(path: string, body: unknown, timeoutMs = t.quick): Promise<NetResult> {
    const r = (await call(path, body, timeoutMs)) as { ok?: unknown; error?: unknown; url?: unknown } | null;
    if (!r || typeof r.ok !== "boolean") throw new Error("network helper replied with an unexpected shape");
    if (r.ok) return typeof r.url === "string" ? { ok: true, url: r.url } : { ok: true };
    if (typeof r.error !== "string") throw new Error("network helper replied with an unexpected shape");
    return { ok: false, error: r.error };
  }

  return {
    status: async () => {
      const r = (await call("/status", {}, t.quick)) as Partial<NetStatus> | null;
      if (!r || typeof r.nm !== "boolean" || !r.wifi || !r.wired || !r.tailscale || !Array.isArray(r.networks)) {
        throw new Error("network helper replied with an unexpected shape");
      }
      return r as NetStatus;
    },
    scan: () => act("/scan", {}),
    setWifi: (on) => act("/wifi", { on }),
    join: (ssid, password) => act("/join", password === undefined ? { ssid } : { ssid, password }, t.join),
    forget: (ssid) => act("/forget", { ssid }),
    setOffWhenCabled: (on) => act("/off-when-cabled", { on }),
    // sign in waits for tailscaled to hand over its link
    tailscale: (action) => act("/tailscale", { action }, action === "login" ? t.join : t.quick),
  };
}
