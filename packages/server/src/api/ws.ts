import type { FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import type { MeterSource } from "../meter/capture.js";
import type { PublicPlayerState } from "../player/service.js";

export interface WsHub {
  broadcastState(state: PublicPlayerState): void;
  /** Something other than the player changed (a phone starred, edited, subscribed): fetch again. */
  broadcastChanged(): void;
}

type Socket = { send(data: string): void; readyState: number; close(code?: number, reason?: string): void };

/**
 * Which Origins may open the socket.
 *
 * WebSockets are not subject to the same-origin policy, so without this any page on the LAN could
 * open `ws://shelf/api/ws` and read the player, or ask for meter frames. A present Origin must match
 * the server's own host. An absent Origin — a native player, curl, and *not* a browser making a
 * cross-site request, which always sends one — is allowed: the drive-by threat this closes is a
 * browser on another origin, and that browser always announces itself.
 */
export function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (origin === undefined || origin === "") return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export const UNPAIRED_CLOSE = 4401;
const AUTH_TIMEOUT_MS = 5000;

/**
 * A wall's socket only listens, asks for meter frames, and says it is alive. Nothing decodes in a
 * page any more ("This screen" is the Pi's own output, spec 2026-10-27-this-screen-pi-output), so
 * an old wall's `claim-audio` and a page's `position` / `ended` / `error` are ignored.
 */
export interface WsDeps {
  getState(): PublicPlayerState;
  /** Where meter frames come from. Absent: a client asking for meters is simply never sent any. */
  meter?: Pick<MeterSource, "onFrame">;
  /** True while at least one client wants meter frames, false when the last stops. */
  onMeterDemand?: (wanted: boolean) => void;
  /** The wall's own page says it is alive (system/kioskWatch.ts). Only the kiosk surface hears it. */
  onKioskAlive?: (info: { heapMB?: unknown; frameAgoMs?: unknown; wall?: unknown }) => void;
}

export type WsSurface =
  | { role: "any" }
  | { role: "controller"; verify(token: string): boolean; authTimeoutMs?: number };

export interface WsHubHandle extends WsHub {
  /** Serves /api/ws on `app`. Every surface shares one client set, so a broadcast reaches all. */
  attach(app: FastifyInstance, surface: WsSurface): Promise<void>;
}

type Conn = { on(ev: string, cb: (raw?: unknown) => void): void };

export function createWsHub(deps: WsDeps): WsHubHandle {
  const clients = new Set<Socket>();
  /** Sockets that asked for meter frames; frames go to these and to nobody else. */
  const meterClients = new Set<Socket>();

  const setMeter = (sock: Socket, on: boolean): void => {
    const before = meterClients.size;
    if (on) meterClients.add(sock); else meterClients.delete(sock);
    if ((before === 0) !== (meterClients.size === 0)) deps.onMeterDemand?.(meterClients.size > 0);
  };

  deps.meter?.onFrame((frame) => {
    if (meterClients.size === 0) return;
    const data = JSON.stringify({ type: "meter", frame });
    for (const c of meterClients) if (c.readyState === 1) c.send(data);
  });

  const send = (sock: Socket, msg: unknown): void => {
    if (sock.readyState === 1) sock.send(JSON.stringify(msg));
  };

  /** One serialisation per broadcast: every client gets the identical frame. */
  const broadcast = (msg: unknown): void => {
    const data = JSON.stringify(msg);
    for (const c of clients) if (c.readyState === 1) c.send(data);
  };

  function attachAny(app: FastifyInstance): void {
    app.get("/api/ws", { websocket: true }, (conn, req) => {
      const sock = conn as unknown as Socket;
      if (!isAllowedOrigin(req.headers.origin, req.headers.host)) {
        sock.close(1008, "origin not allowed");
        return;
      }
      clients.add(sock);
      send(sock, { type: "state", state: deps.getState() });

      (conn as unknown as { on(ev: string, cb: (raw: unknown) => void): void }).on("message", (raw) => {
        let msg: { type?: string; on?: unknown };
        try {
          msg = JSON.parse(String(raw)) as typeof msg;
        } catch {
          return;
        }
        // Valid JSON is not always an object: `null` or `5` would throw on `.type` below.
        if (typeof msg !== "object" || msg === null) return;
        if (msg.type === "meter") {
          setMeter(sock, msg.on === true);
        } else if (msg.type === "kiosk-alive") {
          const m = msg as { heapMB?: unknown; frameAgoMs?: unknown; wall?: unknown };
          deps.onKioskAlive?.({ heapMB: m.heapMB, frameAgoMs: m.frameAgoMs, wall: m.wall });
        }
      });

      (conn as unknown as { on(ev: string, cb: () => void): void }).on("close", () => {
        clients.delete(sock);
        setMeter(sock, false);
      });
    });
  }

  /**
   * The phone's socket. Browsers cannot set headers on a WebSocket, so the device token rides
   * in the first message. Until it verifies, the socket is not a client: it receives nothing
   * and is not counted. Once verified it only listens.
   */
  function attachController(app: FastifyInstance, verify: (token: string) => boolean, timeoutMs: number): void {
    app.get("/api/ws", { websocket: true }, (conn, req) => {
      const sock = conn as unknown as Socket;
      if (!isAllowedOrigin(req.headers.origin, req.headers.host)) {
        sock.close(1008, "origin not allowed");
        return;
      }
      let authed = false;
      const timer = setTimeout(() => sock.close(UNPAIRED_CLOSE, "unpaired"), timeoutMs);

      (conn as unknown as Conn).on("message", (raw) => {
        if (authed) return;
        let msg: { type?: string; token?: unknown };
        try { msg = JSON.parse(String(raw)) as typeof msg; } catch { msg = {}; }
        if (typeof msg !== "object" || msg === null) return; // `null` and `5` parse too
        // Ruling C1: anything before auth that isn't an `auth` message is simply ignored, not
        // treated as a bad handshake -- only a bad/missing token on an `auth` message, or the
        // timeout, closes the socket.
        if (msg.type !== "auth") return;
        if (typeof msg.token === "string" && verify(msg.token)) {
          authed = true;
          clearTimeout(timer);
          clients.add(sock);
          send(sock, { type: "state", state: deps.getState() });
          return;
        }
        clearTimeout(timer);
        sock.close(UNPAIRED_CLOSE, "unpaired");
      });

      (conn as unknown as Conn).on("close", () => {
        clearTimeout(timer);
        clients.delete(sock);
      });
    });
  }

  return {
    async attach(app, surface) {
      await app.register(websocket);
      if (surface.role === "any") attachAny(app);
      else attachController(app, surface.verify, surface.authTimeoutMs ?? AUTH_TIMEOUT_MS);
    },
    broadcastState(state) {
      broadcast({ type: "state", state });
    },
    broadcastChanged() {
      broadcast({ type: "changed" });
    },
  };
}

export async function registerWs(app: FastifyInstance, deps: WsDeps): Promise<WsHubHandle> {
  const hub = createWsHub(deps);
  await hub.attach(app, { role: "any" });
  return hub;
}
