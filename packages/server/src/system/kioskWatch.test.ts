import { describe, expect, it } from "vitest";
import { createKioskWatch } from "./kioskWatch.js";

describe("the kiosk watch", () => {
  it("knows nothing until the page has said it is alive", () => {
    let t = 0;
    const w = createKioskWatch({ now: () => t });
    t = 30_000;
    // "Never heard from" is measured from when this server started listening, not the kiosk.
    expect(w.status()).toEqual({ aliveAgoMs: null, heapMB: null, frameAgoMs: null, wall: null, watchingMs: 30_000 });
  });

  it("says how long since the last heartbeat, and what it carried", () => {
    let t = 1_000_000;
    const w = createKioskWatch({ now: () => t, log: () => {} });
    w.alive({ heapMB: 123.4, frameAgoMs: 16 });
    t += 9_000;
    expect(w.status()).toMatchObject({ aliveAgoMs: 9_000, heapMB: 123, frameAgoMs: 16 });
  });

  it("ignores what is not a number", () => {
    const w = createKioskWatch({ log: () => {} });
    w.alive({ heapMB: "lots", frameAgoMs: -5 });
    expect(w.status()).toMatchObject({ heapMB: null, frameAgoMs: null });
  });

  it("logs the first heartbeat and then one every so often, not every one", () => {
    let t = 0;
    const lines: string[] = [];
    const w = createKioskWatch({ now: () => t, log: (l) => lines.push(l), logEveryMs: 60_000 });
    w.alive({ heapMB: 100 }); t += 10_000; w.alive({ heapMB: 101 }); t += 55_000; w.alive({ heapMB: 140 });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("140 MB");
  });

  it("says which wall sent the heartbeat, and logs it", () => {
    const lines: string[] = [];
    const w = createKioskWatch({ log: (l) => lines.push(l) });
    w.alive({ heapMB: 90, frameAgoMs: 2, wall: "native" });
    expect(w.status().wall).toBe("native");
    expect(lines[0]).toContain("kiosk (native)");
  });

  it("takes a heartbeat with no wall, or an unknown one, as the web wall's", () => {
    const w = createKioskWatch({ log: () => {} });
    w.alive({});
    expect(w.status().wall).toBe("web");
    w.alive({ wall: "x" });
    expect(w.status().wall).toBe("web");
  });
});
