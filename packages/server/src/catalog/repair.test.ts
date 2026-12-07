import { describe, expect, it, vi } from "vitest";
import { createRepair } from "./repair.js";

/** A repair wired to counters and a fake clock, so the waiting is testable without real time. */
function build(over: Partial<Parameters<typeof createRepair>[0]> = {}) {
  const runClean = vi.fn(async () => {});
  return {
    runClean,
    repair: createRepair({
      countMissing: () => 0,
      runClean,
      sleep: async () => {},           // no real waiting in tests
      pollMs: 100,
      ...over,
    }),
  };
}

describe("catalog repair", () => {
  it("runs a clean sync and reports what it recovered", async () => {
    // 40 missing before, 3 after: 37 false-missing albums were un-marked by the clean sync.
    let missing = 40;
    const runClean = vi.fn(async () => { missing = 3; });
    const repair = createRepair({ countMissing: () => missing, runClean, sleep: async () => {} });

    const r = await repair();
    expect(runClean).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ recovered: 37, stillMissing: 3 });
  });

  it("never reports negative recovery", async () => {
    // If a genuine deletion happened during the run, after can exceed before. Recovery floors at 0.
    let missing = 2;
    const repair = createRepair({ countMissing: () => missing, runClean: async () => { missing = 5; }, sleep: async () => {} });
    expect((await repair()).recovered).toBe(0);
  });

  it("waits for an in-progress scan before running the clean sync", async () => {
    // The whole point: repairing against a partial index would re-poison. It must not run the
    // sync until the scan has finished.
    let scanning = true;
    const order: string[] = [];
    const runClean = vi.fn(async () => { order.push("sync"); });
    const repair = createRepair({
      countMissing: () => 0,
      scanStatus: async () => { order.push("poll"); return { scanning, count: 1 }; },
      runClean,
      sleep: async () => { scanning = false; },   // scan finishes between polls
      pollMs: 100,
    });

    const r = await repair();
    expect(order[0]).toBe("poll");
    expect(order).toContain("sync");
    // The sync ran only after a poll saw scanning stop.
    expect(order.indexOf("sync")).toBeGreaterThan(order.indexOf("poll"));
    expect(r.waitedForScan).toBe(true);
  });

  it("keeps waiting as long as the scan is making progress, past any fixed time window", async () => {
    // The reason a time cap was wrong: a big library scans for a long time, and cutting it off
    // at N minutes runs the repair against a partial index -- the exact bug. As long as the
    // scanned count keeps climbing, repair keeps waiting, however many polls that takes.
    let count = 0;
    const runClean = vi.fn(async () => {});
    const repair = createRepair({
      countMissing: () => 0,
      scanStatus: async () => ({ scanning: count < 5000, count: (count += 250) }),
      runClean,
      sleep: async () => {},
      pollMs: 100, stallPolls: 3,   // would have given up after 3 polls on a fixed cap
    });
    const r = await repair();
    // Ran only after the scan finished, despite far more than `stallPolls` iterations.
    expect(runClean).toHaveBeenCalledTimes(1);
    expect(r.scanStalled).toBe(false);
  });

  it("does not wait when the provider cannot report scan state", async () => {
    const runClean = vi.fn(async () => {});
    // No scanStatus at all -- run immediately, as today's providers without it must.
    const repair = createRepair({ countMissing: () => 0, runClean, sleep: async () => {} });
    const r = await repair();
    expect(runClean).toHaveBeenCalledTimes(1);
    expect(r.waitedForScan).toBe(false);
  });

  it("gives up only when the scan stalls -- count frozen, no progress -- and runs anyway", async () => {
    // A wedged scan (count stuck) must not hang the request forever. This is progress-based,
    // not a clock: the count never moves, so after `stallPolls` idle polls repair proceeds.
    // runSync's own scan gate is the backstop -- it declines expiry if still scanning.
    let polls = 0;
    const runClean = vi.fn(async () => {});
    const repair = createRepair({
      countMissing: () => 0,
      scanStatus: async () => { polls++; return { scanning: true, count: 1000 }; },  // frozen
      runClean,
      sleep: async () => {},
      pollMs: 100, stallPolls: 4,
    });

    const r = await repair();
    expect(runClean).toHaveBeenCalledTimes(1);   // ran despite the stuck scan
    expect(r.scanStalled).toBe(true);
    // Bounded by the stall window, not an infinite loop.
    expect(polls).toBeLessThanOrEqual(6);
  });

  it("treats an unreadable count as no progress, so it cannot hang when count is unavailable", async () => {
    // If Navidrome cannot report a count, there is no progress signal -- fall back to the
    // stall window rather than waiting forever.
    let polls = 0;
    const repair = createRepair({
      countMissing: () => 0,
      scanStatus: async () => { polls++; return { scanning: true, count: null }; },
      runClean: async () => {},
      sleep: async () => {},
      pollMs: 100, stallPolls: 4,
    });
    const r = await repair();
    expect(r.scanStalled).toBe(true);
    expect(polls).toBeLessThanOrEqual(6);
  });
});
