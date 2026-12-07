import { createServer, type Server } from "node:http";
import { chmodSync, chownSync } from "node:fs";
import type { BluetoothApi } from "./api.js";

/**
 * The helper's only interface: JSON over a Unix socket, owned by the server's uid and mode 0600,
 * so the server can reach it and nothing else on the machine can. No port, no network surface.
 */
export function listen(api: BluetoothApi, socketPath: string, opts: { clientUid?: number } = {}): Server {
  const uid = opts.clientUid ?? Number(process.env.SHELF_BLUETOOTH_CLIENT_UID ?? 1000);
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
          const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString()) as { address?: unknown }) : {};
          const address = String(body.address ?? "");
          switch (req.url) {
            case "/status": return send(200, await api.status());
            case "/scan": return send(200, await api.scan());
            case "/pair": return send(200, await api.pair(address));
            case "/connect": return send(200, await api.connect(address));
            case "/disconnect": return send(200, await api.disconnect(address));
            case "/forget": return send(200, await api.forget(address));
            default: return send(404, { error: "unknown route" });
          }
        } catch (e) {
          return send(400, { error: e instanceof Error ? e.message : "bad request" });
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
