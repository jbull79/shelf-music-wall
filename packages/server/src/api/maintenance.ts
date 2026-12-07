import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Health } from "../system/health.js";
import type { DriveProbe } from "../rip/drive.js";
import { reboots, type createSamples } from "../system/samples.js";

// Maintenance routes: catalog repair, ripping, and the health panel. Split out of routes.ts.

type Samples = ReturnType<typeof createSamples>;

export interface RepairDeps {
  repair: () => Promise<{ recovered: number; stillMissing: number; waitedForScan: boolean; scanStalled: boolean }>;
}

/**
 * Repair the catalog: drain false-missing marks left by a partial-scan sync.
 *
 * A single route with no body -- it waits for any scan, runs one clean sync, and reports what
 * came back. The work and the concurrency guard live behind `repair`; this only exposes it.
 */
export function registerRepairRoutes(app: FastifyInstance, deps: RepairDeps): void {
  app.post("/api/catalog/repair", async () => deps.repair());
}

export interface RipDeps { drive: DriveProbe }

/**
 * Whether ripping exists at all on this machine.
 *
 * One route, and it answers one question: is there a drive. The wall renders no rip UI
 * whatsoever when the answer is no -- not a disabled panel, not an explanation. Same shape as
 * `canAddShares` when the mount sidecar is absent.
 *
 * Polled rather than read once at boot: a drive plugged in later should appear without a
 * restart, and the bench drive drops off the bus mid-session, so "was there a drive when the
 * server started" is not a useful question.
 */
export function registerRipRoutes(app: FastifyInstance, deps: RipDeps): void {
  app.get("/api/rip/status", async () => deps.drive.status());
}

export interface HealthDeps {
  health: Health;
  /** The recorded series. Absent leaves /api/system/history a 404. */
  samples?: Samples;
}

const historyQuery = z.object({
  hours: z.coerce.number().min(0.25).max(24 * 14).default(6),
});

/**
 * How the machine is bearing up.
 *
 * Read-only and cheap, but polled by an open panel, so it is deliberately a single call
 * returning everything rather than a dial per route.
 */
export function registerHealthRoutes(app: FastifyInstance, deps: HealthDeps): void {
  app.get("/api/system", async () => deps.health.read());

  if (!deps.samples) return;

  /**
   * The series, which is the part that answers "is it getting worse".
   *
   * Reboots are computed here rather than left to the client: uptime going backwards is the
   * only in-band evidence of a restart, and working that out is not something each consumer
   * should reinvent.
   */
  app.get("/api/system/history", async (req, reply) => {
    const parsed = historyQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid history request" });
    const series = deps.samples!.since(parsed.data.hours);
    return { samples: series, reboots: reboots(series), hours: parsed.data.hours };
  });
}
