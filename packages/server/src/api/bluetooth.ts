import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { UNAVAILABLE, type BluetoothClient, type BtResult } from "../bluetooth/client.js";
import { CODECS, type Codecs } from "../bluetooth/codecs.js";
import { BROWSER_DESTINATION, bluetoothId } from "../player/destinations.js";
import type { DestinationRouter } from "../player/routing.js";

const address = z.string().regex(/^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/);
const addressBody = z.object({ address });
const codecBody = z.object({ address, codec: z.enum(CODECS) });
/** How long a Settings connect waits for the speaker's card before giving up on its codec. */
const CARD_WAIT_MS = 5000;

/**
 * Settings > Bluetooth speakers. Kiosk surface only: pairing changes the Pi, and the phone is a
 * remote. No helper -- a dev Mac, an older install -- is an answer ("not available"), not a fault.
 */
export function registerBluetoothRoutes(app: FastifyInstance, deps: {
  bluetooth?: BluetoothClient | undefined;
  /** A pairing changed: re-read the speaker list so the picker does not lag it. */
  onChanged?: (() => void | Promise<void>) | undefined;
  /** The output choice, so forgetting the chosen speaker moves the music back to this screen. */
  destinations?: Pick<DestinationRouter, "current" | "select"> | undefined;
  /** Codec choice per speaker; absent where there is no PipeWire to ask. */
  codecs?: Codecs | undefined;
}): void {
  const bt = deps.bluetooth;

  app.get("/api/bluetooth", async () => {
    if (!bt) return { available: false, error: UNAVAILABLE, devices: [] };
    try { return { available: true, ...(await bt.status()) }; } catch { return { available: false, error: UNAVAILABLE, devices: [] }; }
  });

  const answer = async (reply: FastifyReply, run: () => Promise<BtResult>, after?: () => Promise<void>) => {
    if (!bt) return reply.code(503).send({ error: UNAVAILABLE });
    let r: BtResult;
    try { r = await run(); } catch { return reply.code(503).send({ error: UNAVAILABLE }); }
    if (!r.ok) return reply.code(409).send({ error: r.error });
    await after?.().catch(() => {});
    await Promise.resolve(deps.onChanged?.()).catch(() => {});
    return { ok: true };
  };

  app.post("/api/bluetooth/scan", async (_req, reply) => answer(reply, () => bt!.scan()));
  for (const action of ["pair", "connect", "disconnect", "forget"] as const) {
    app.post(`/api/bluetooth/${action}`, async (req, reply) => {
      const parsed = addressBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: "invalid Bluetooth request" });
      const address = parsed.data.address.toUpperCase();
      // A forgotten speaker cannot stay the output: it would never connect again.
      const after = action === "forget" && deps.destinations
        ? async () => {
          if (deps.destinations!.current() === bluetoothId(address)) await deps.destinations!.select(BROWSER_DESTINATION);
        }
        // Connected from Settings: its codec, once its card is up. Not awaited -- the tap answers now.
        : action === "connect" && deps.codecs
          ? async () => { void deps.codecs!.apply(address, { waitMs: CARD_WAIT_MS }); }
          : undefined;
      return answer(reply, () => bt![action](address), after);
    });
  }

  // The codec tick boxes. Nothing to choose -- not connected, or no PipeWire -- is an empty answer.
  app.get("/api/bluetooth/codec", async (req, reply) => {
    const parsed = addressBody.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid Bluetooth request" });
    const a = parsed.data.address.toUpperCase();
    const info = await deps.codecs?.list(a);
    if (!deps.codecs || !info) return { available: [], active: null, chosen: null, default: null };
    return {
      available: info.available, active: info.active,
      chosen: deps.codecs.chosen(a), default: await deps.codecs.defaultFor(info.available),
    };
  });

  app.post("/api/bluetooth/codec", async (req, reply) => {
    const parsed = codecBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid Bluetooth request" });
    if (!deps.codecs) return reply.code(503).send({ error: UNAVAILABLE });
    const a = parsed.data.address.toUpperCase();
    const r = await deps.codecs.set(a, parsed.data.codec);
    if (!r.ok) return reply.code(409).send({ error: r.error });
    deps.codecs.remember(a, parsed.data.codec);
    return { ok: true };
  });
}
