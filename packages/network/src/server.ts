import { createServer, type Server } from "node:http";
import { chmodSync, chownSync } from "node:fs";
import type { NetworkApi } from "./api.js";

class BadRequest extends Error {}

const TS_ACTIONS = ["up", "down", "login", "logout"] as const;
type TsAction = typeof TS_ACTIONS[number];

const flag = (b: Record<string, unknown>): boolean => {
  if (typeof b.on !== "boolean") throw new BadRequest("on must be true or false");
  return b.on;
};
const ssid = (b: Record<string, unknown>): string => {
  // 32 bytes is the most an SSID can be
  if (typeof b.ssid !== "string" || b.ssid === "" || Buffer.byteLength(b.ssid) > 32) throw new BadRequest("not a network name");
  return b.ssid;
};
const password = (b: Record<string, unknown>): string | undefined => {
  if (b.password === undefined || b.password === null || b.password === "") return undefined;
  if (typeof b.password !== "string" || b.password.length > 128) throw new BadRequest("not a password");
  return b.password;
};
const tsAction = (b: Record<string, unknown>): TsAction => {
  if (!TS_ACTIONS.includes(b.action as TsAction)) throw new BadRequest("not a Tailscale action");
  return b.action as TsAction;
};

/**
 * The helper's only interface: JSON over a Unix socket, owned by the server's uid and mode 0600,
 * so the server can reach it and nothing else on the machine can. No port, no network surface.
 * A request body may hold a Wi-Fi password: nothing here logs a body, or echoes one back.
 */
export function listen(api: NetworkApi, socketPath: string, opts: { clientUid?: number } = {}): Server {
  const uid = opts.clientUid ?? Number(process.env.SHELF_NETWORK_CLIENT_UID ?? 1000);
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (async () => {
        const send = (code: number, body: unknown): void => {
          res.writeHead(code, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        };
        try {
          const parsed: unknown = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : {};
          const body = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
          switch (req.url) {
            case "/status": return send(200, await api.status());
            case "/scan": return send(200, await api.scan());
            case "/wifi": return send(200, await api.setWifi(flag(body)));
            case "/join": return send(200, await api.join(ssid(body), password(body)));
            case "/forget": return send(200, await api.forget(ssid(body)));
            case "/off-when-cabled": return send(200, await api.setOffWhenCabled(flag(body)));
            case "/tailscale": return send(200, await api.tailscale(tsAction(body)));
            default: return send(404, { error: "unknown route" });
          }
        } catch (e) {
          return send(400, { error: e instanceof BadRequest ? e.message : "bad request" });
        }
      })();
    });
  });
  server.once("listening", () => {
    try { chownSync(socketPath, uid, uid); chmodSync(socketPath, 0o600); } catch (e) {
      console.error(`could not set permissions on ${socketPath}:`, e);
    }
  });
  server.listen(socketPath);
  return server;
}
