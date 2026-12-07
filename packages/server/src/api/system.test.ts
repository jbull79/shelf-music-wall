import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerSystemRoutes } from "./system.js";

const build = (onPowerOff?: () => Promise<void> | void) => {
  const app = Fastify();
  registerSystemRoutes(app, onPowerOff ? { onPowerOff } : {});
  return app;
};

describe("POST /api/system/reboot", () => {
  it("asks the host to restart, and says so", async () => {
    const onReboot = vi.fn();
    const app = Fastify(); registerSystemRoutes(app, { onReboot });
    const res = await app.inject({ method: "POST", url: "/api/system/reboot" });
    expect(res.statusCode).toBe(202);
    expect(onReboot).toHaveBeenCalledOnce();
  });

  it("404s where the wall has no way to restart its host, so the button hides", async () => {
    const app = Fastify(); registerSystemRoutes(app, {});
    expect((await app.inject({ method: "POST", url: "/api/system/reboot" })).statusCode).toBe(404);
  });
});

describe("POST /api/system/poweroff", () => {
  it("invokes the power-off handler and reports ok", async () => {
    const onPowerOff = vi.fn(async () => {});
    const app = build(onPowerOff);
    const res = await app.inject({ method: "POST", url: "/api/system/poweroff" });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ ok: true });
    expect(onPowerOff).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("404s when no power-off handler is wired (deployment cannot power off)", async () => {
    const app = build();
    const res = await app.inject({ method: "POST", url: "/api/system/poweroff" });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("reports a failure rather than a silent success", async () => {
    const app = build(async () => { throw new Error("no sentinel"); });
    const res = await app.inject({ method: "POST", url: "/api/system/poweroff" });
    expect(res.statusCode).toBe(500);
    await app.close();
  });
});

describe("/api/system/update", () => {
  const withUpdates = (status: Awaited<ReturnType<NonNullable<Parameters<typeof registerSystemRoutes>[1]["updates"]>["status"]>> = null) => {
    const app = Fastify();
    const updates = { request: vi.fn(async () => {}), status: vi.fn(async () => status), auto: vi.fn(async () => null) };
    registerSystemRoutes(app, { updates, build: "9c679b9" });
    return { app, updates };
  };

  it("404s where the host has no update watcher, so the button hides", async () => {
    const app = build();
    expect((await app.inject({ url: "/api/system/update" })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/system/update" })).statusCode).toBe(404);
  });

  it("says which build is running and the latest word on an update", async () => {
    const { app } = withUpdates({ state: "current", at: "2026-09-27T20:00:00Z", detail: "" });
    expect((await app.inject({ url: "/api/system/update" })).json()).toEqual({
      build: "9c679b9", status: { state: "current", at: "2026-09-27T20:00:00Z", detail: "" }, auto: null,
    });
  });

  it("asks the host once, and a second tap while it is running changes nothing", async () => {
    const idle = withUpdates(null);
    expect((await idle.app.inject({ method: "POST", url: "/api/system/update" })).statusCode).toBe(202);
    expect(idle.updates.request).toHaveBeenCalledTimes(1);
    const busy = withUpdates({ state: "running", at: "2026-09-27T20:00:00Z", detail: "" });
    expect((await busy.app.inject({ method: "POST", url: "/api/system/update" })).statusCode).toBe(202);
    expect(busy.updates.request).not.toHaveBeenCalled();
  });
});

describe("GET /api/system/kiosk", () => {
  it("says how long since the wall's page last said it was alive", async () => {
    const app = Fastify();
    registerSystemRoutes(app, { kiosk: { status: () => ({ aliveAgoMs: 4000, heapMB: 120, frameAgoMs: 16, watchingMs: 60000 }) } });
    expect((await app.inject({ url: "/api/system/kiosk" })).json()).toEqual({ aliveAgoMs: 4000, heapMB: 120, frameAgoMs: 16, watchingMs: 60000 });
  });
  it("404s with no watch", async () => {
    expect((await build().inject({ url: "/api/system/kiosk" })).statusCode).toBe(404);
  });
});
