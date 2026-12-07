import { describe, expect, it } from "vitest";
import { ALWAYS_READY, createReadiness } from "./readiness.js";

describe("readiness", () => {
  it("starts not ready and reports the phase it is told", () => {
    let t = 1000;
    const r = createReadiness(() => t);
    expect(r.snapshot()).toMatchObject({ ready: false, phase: "starting", elapsedMs: 0 });

    r.set("syncing your collection");
    t = 1500;
    expect(r.snapshot()).toMatchObject({ ready: false, phase: "syncing your collection", elapsedMs: 500 });
  });

  it("reports 'ready' once ready, whatever the last phase was", () => {
    const r = createReadiness(() => 0);
    r.set("almost ready");
    r.markReady();
    expect(r.snapshot().ready).toBe(true);
    expect(r.snapshot().phase).toBe("ready");
  });

  it("ignores a phase set after ready, so a late signal cannot un-ready a wall in use", () => {
    const r = createReadiness(() => 0);
    r.markReady();
    r.set("waiting for the library index");
    expect(r.snapshot()).toMatchObject({ ready: true, phase: "ready" });
  });

  it("markReady is idempotent", () => {
    const r = createReadiness(() => 0);
    r.markReady();
    r.markReady();
    expect(r.snapshot().ready).toBe(true);
  });

  it("ALWAYS_READY is ready with no warm-up", () => {
    expect(ALWAYS_READY.snapshot()).toEqual({ ready: true, phase: "ready", elapsedMs: 0 });
  });
});
