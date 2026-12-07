import type { FastifyInstance } from "fastify";
import type { KioskWatch } from "../system/kioskWatch.js";
import type { Updates } from "../system/updates.js";

export interface SystemDeps {
  /**
   * Powers the machine off. Absent where the deployment has no way to -- a dev box, a
   * container with no host bridge -- and the route 404s so the button can hide itself.
   *
   * The server cannot halt its host from inside a container, so this does not call `poweroff`:
   * it drops a sentinel the host is watching (see scripts/install.sh's shelf-poweroff.path),
   * which keeps the container unprivileged. Irreversible, so the UI confirms before calling.
   */
  onPowerOff?: () => Promise<void> | void;
  /** Restarts the machine, by the same kind of host sentinel (scripts/shelf-reboot.path). Absent: 404. */
  onReboot?: () => Promise<void> | void;
  /** "Update now" (system/updates.ts). Absent where the host has no watcher: the routes 404. */
  updates?: Pick<Updates, "request" | "status" | "auto">;
  /** The running build, so Settings can say which one this is. */
  build?: string;
  /** The wall page's heartbeat, read by the host's kiosk watchdog (scripts/shelf.sh). */
  kiosk?: Pick<KioskWatch, "status">;
}

export function registerSystemRoutes(app: FastifyInstance, deps: SystemDeps): void {
  app.post("/api/system/poweroff", async (_req, reply) => {
    if (!deps.onPowerOff) return reply.code(404).send({ error: "this wall cannot power itself off" });
    try {
      await deps.onPowerOff();
    } catch {
      return reply.code(500).send({ error: "could not request power off" });
    }
    // 202: the request to shut down is accepted; the machine goes down a moment later, out of band.
    return reply.code(202).send({ ok: true });
  });

  app.post("/api/system/reboot", async (_req, reply) => {
    if (!deps.onReboot) return reply.code(404).send({ error: "this wall cannot restart itself" });
    try {
      await deps.onReboot();
    } catch {
      return reply.code(500).send({ error: "could not request a restart" });
    }
    return reply.code(202).send({ ok: true });
  });

  // The wall's Settings -> Updates. Loopback-only like everything on the kiosk surface: the phone
  // cannot restart the wall.
  app.get("/api/system/update", async (_req, reply) => {
    if (!deps.updates) return reply.code(404).send({ error: "this wall cannot update itself" });
    return { build: deps.build ?? "dev", status: await deps.updates.status(), auto: await deps.updates.auto() };
  });

  // The host's watchdog asks this every minute: how long since the wall's page last said it was
  // alive. Kiosk surface only, like the rest of /api/system.
  app.get("/api/system/kiosk", async (_req, reply) => {
    if (!deps.kiosk) return reply.code(404).send({ error: "no kiosk watch" });
    return deps.kiosk.status();
  });

  app.post("/api/system/update", async (_req, reply) => {
    if (!deps.updates) return reply.code(404).send({ error: "this wall cannot update itself" });
    const s = await deps.updates.status();
    // One at a time: a second tap while the host is already pulling changes nothing.
    if (s?.state === "requested" || s?.state === "running") return reply.code(202).send({ ok: true });
    try {
      await deps.updates.request();
    } catch {
      return reply.code(500).send({ error: "could not request an update" });
    }
    // 202: accepted; the host does the work, and an update restarts this server.
    return reply.code(202).send({ ok: true });
  });
}
