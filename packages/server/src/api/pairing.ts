import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { DeviceStore, Device } from "../auth/deviceStore.js";
import type { PairingStore } from "../auth/pairingStore.js";

/** How long a wall QR is good for. Short: it is a live approval, not a standing invitation. */
export const PAIRING_TTL_MS = 120_000;

export interface PairingDeps {
  devices: DeviceStore;
  pairing: PairingStore;
  /**
   * The URL the phone can reach the companion at, or null when the box has no LAN address. A
   * function where it follows the live link (net/mediaBase.ts): asked as each pairing starts.
   */
  companionUrl: string | null | (() => string | null);
  ttlMs?: number;
  now?: () => number;
  /**
   * DEV ONLY: let the kiosk pairing routes answer the LAN, so the shelf box can be paired
   * from a Mac without a tunnel. This removes the wall-only boundary described below, so a real
   * appliance must never set it. Temporary exception, 2026-09-25: tracked with the kiosk-host
   * exception in docs/superpowers/plans/2026-09-02-shelf-p8-security.md (Phase 2).
   */
  pairingFromLan?: boolean;
}

// A claim carries exactly one of: the nonce from the QR's link, or the 6-digit code typed from
// the wall (a home-screen app cannot receive the link, so it pairs by code).
const claimBody = z.object({
  nonce: z.string().min(1).max(200).optional(),
  code: z.string().regex(/^\d{6}$/).optional(),
  name: z.string().min(1).max(60).optional(),
}).refine((b) => (b.nonce === undefined) !== (b.code === undefined));

/**
 * The kiosk pairing routes must answer only the wall itself.
 *
 * The security of pairing rests on the nonce being visible only in the QR on the physical wall.
 * `start` returns that nonce in its body, so if the route were reachable from the LAN, anyone on
 * the network could mint a nonce, redeem it at the companion's `claim`, and pair themselves
 * without ever standing at the wall. The deploy-time loopback bind (P8 Phase 2) is meant to
 * prevent that, but a security boundary should not depend on a compose file alone: this check
 * enforces it in code, so it holds even on a 0.0.0.0 bind and on the dev box.
 */
function isLoopback(ip: string | undefined): boolean {
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

/** Kiosk (localhost) surface: begin a pairing, and manage paired devices. */
export function registerPairingRoutes(app: FastifyInstance, deps: PairingDeps): void {
  const now = deps.now ?? Date.now;
  const ttl = deps.ttlMs ?? PAIRING_TTL_MS;
  const wallOnly = (req: { ip: string }, reply: { code(n: number): { send(b: unknown): unknown } }): boolean => {
    if (deps.pairingFromLan === true || isLoopback(req.ip)) return true;
    reply.code(403).send({ error: "pairing is available at the wall only" });
    return false;
  };

  app.post("/api/pairing/start", async (req, reply) => {
    if (!wallOnly(req, reply)) return reply;
    const companionUrl = typeof deps.companionUrl === "function" ? deps.companionUrl() : deps.companionUrl;
    if (companionUrl === null) {
      return reply.code(503).send({ error: "no LAN address" });
    }
    const at = now();
    const { nonce, code } = deps.pairing.start(at, ttl);
    // Nonce rides in the fragment, never the path/query: fragments are not sent to servers and
    // do not land in access logs. The phone's SPA reads it client-side and POSTs it to claim.
    return { nonce, code, url: `${companionUrl}/pair#${nonce}`, expiresAt: at + ttl };
  });

  app.get("/api/pairing/devices", async (req, reply) => {
    if (!wallOnly(req, reply)) return reply;
    return { devices: deps.devices.list() };
  });

  app.delete<{ Params: { id: string } }>("/api/pairing/devices/:id", async (req, reply) => {
    if (!wallOnly(req, reply)) return reply;
    return deps.devices.revoke(req.params.id)
      ? { ok: true }
      : reply.code(404).send({ error: "no such device" });
  });
}

/** Companion (LAN) surface: exchange a nonce for a device token. Deliberately unguarded. */
export function registerPairingClaimRoute(
  app: FastifyInstance,
  deps: Pick<PairingDeps, "devices" | "pairing" | "now">,
): void {
  const now = deps.now ?? Date.now;
  app.post("/api/pairing/claim", async (req, reply) => {
    const parsed = claimBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid request" });
    const { nonce, code } = parsed.data;
    const ok = nonce !== undefined ? deps.pairing.redeem(nonce, now()) : deps.pairing.redeemCode(code!, now());
    if (!ok) return reply.code(400).send({ error: "invalid or expired code" });
    const { device, token } = deps.devices.add(parsed.data.name ?? "Paired device", now());
    return { token, device } satisfies { token: string; device: Device };
  });
}
