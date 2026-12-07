import type { FastifyReply, FastifyRequest } from "fastify";
import type { Device, DeviceStore } from "./deviceStore.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Set by makeDeviceGuard on the companion surface once a Bearer token is verified. */
    device?: Device;
  }
}

/**
 * A Fastify `onRequest` hook that requires a paired-device Bearer token. Apply it to the
 * companion surface's routes (inside an encapsulated plugin), never the kiosk. The claim route
 * must be registered OUTSIDE the guarded scope, because a pairing device has no token yet.
 */
export function makeDeviceGuard(devices: DeviceStore, now: () => number = Date.now) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
    const device = token ? devices.verify(token) : null;
    if (!device) {
      await reply.code(401).send({ error: "unpaired" });
      return;
    }
    devices.touch(device.id, now());
    req.device = device;
  };
}
