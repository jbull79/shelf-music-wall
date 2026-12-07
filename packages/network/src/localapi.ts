import { request } from "node:http";
import type { Tailscaled, TsStatus } from "./types.js";

/**
 * tailscaled's LocalAPI, over its Unix socket (mounted in from the host). The same calls
 * `tailscale up`, `down`, `login` and `logout` make. tailscaled checks the caller's uid on the
 * socket: uid 1000 may change things because install.sh makes it the operator
 * (`tailscale set --operator=<user>`); without that, a change comes back "access denied" and
 * Settings shows those words.
 */
export function createLocalApi(socketPath: string, timeoutMs = 10_000): Tailscaled {
  function call(method: string, path: string, body?: unknown): Promise<string> {
    return new Promise((resolve, reject) => {
      const req = request({
        socketPath, method, path: `/localapi/v0/${path}`,
        // The Host and Sec-Tailscale headers are what tailscale's own client sends; the LocalAPI
        // refuses requests without them (its guard against browsers reaching it).
        headers: { host: "local-tailscaled.sock", "sec-tailscale": "localapi", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", reject);
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString();
          if (!res.statusCode || res.statusCode >= 300) reject(new Error(text.trim() || `tailscaled answered ${res.statusCode}`));
          else resolve(text);
        });
      });
      req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error("tailscaled timed out")); });
      req.on("error", reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  return {
    status: async () => JSON.parse(await call("GET", "status")) as TsStatus,
    setRunning: async (on) => { await call("PATCH", "prefs", { WantRunning: on, WantRunningSet: true }); },
    loginInteractive: async () => { await call("POST", "login-interactive"); },
    logout: async () => { await call("POST", "logout"); },
  };
}
