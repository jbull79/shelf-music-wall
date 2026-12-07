import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createSamples, reboots, trendPerHour, RETAIN_MS, type Sample } from "./samples.js";
import type { SystemHealth } from "./health.js";

let dir: string; let db: Database; let clock = 1_000_000_000_000;

const health = (over: Partial<SystemHealth> = {}): SystemHealth => ({
  cpu: { busy: 0.2, cores: 4, loadAvg: [0.1, 0.1, 0.1] },
  memory: { totalBytes: 8e9, usedBytes: 3e9, availableBytes: 5e9 },
  disks: [{ path: "/", label: "System", totalBytes: 100, usedBytes: 40 }],
  temperatureC: 50, throttling: null, uptimeS: 1000,
  links: [{ name: "eth0", carrierChanges: 2 }], underVoltage: false, poeCurrentMa: 664,
  network: [{ name: "eth0", rxBytesPerS: 1_250, txBytesPerS: 300 }],
  atMs: clock, ...over,
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-sys-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  clock = 1_000_000_000_000;
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const build = () => createSamples(db, { now: () => clock });

describe("the machine's history", () => {
  it("keeps a reading so it can be compared with later ones", () => {
    const s = build();
    s.record(health());
    const [got] = s.since(1);
    expect(got!.temperatureC).toBe(50);
    expect(got!.memUsedBytes).toBe(3e9);
    expect(got!.disks[0]!.label).toBe("System");
  });

  it("returns oldest first, because a trend is read left to right", () => {
    const s = build();
    s.record(health({ atMs: clock - 60_000, temperatureC: 40 }));
    s.record(health({ atMs: clock, temperatureC: 60 }));
    expect(s.since(1).map((x) => x.temperatureC)).toEqual([40, 60]);
  });

  it("keeps recording when a figure is missing rather than dropping the sample", () => {
    // These come from kernel interfaces that may be absent. One unreadable dial must not cost
    // the other five their history.
    const s = build();
    s.record(health({ temperatureC: null, memory: null, cpu: { busy: null, cores: 4, loadAvg: [0, 0, 0] } }));
    const [got] = s.since(1);
    expect(got).toBeDefined();
    expect(got!.temperatureC).toBeNull();
    expect(got!.memUsedBytes).toBeNull();
  });

  it("ignores a duplicate timestamp instead of failing the sampler", () => {
    const s = build();
    s.record(health());
    expect(() => s.record(health())).not.toThrow();
    expect(s.count()).toBe(1);
  });

  it("only returns the window asked for", () => {
    const s = build();
    s.record(health({ atMs: clock - 5 * 3600_000 }));
    s.record(health({ atMs: clock - 30 * 60_000 }));
    expect(s.since(1)).toHaveLength(1);
    expect(s.since(6)).toHaveLength(2);
  });

  it("prunes beyond the retention window and keeps the rest", () => {
    const s = build();
    s.record(health({ atMs: clock - RETAIN_MS - 60_000 }));
    s.record(health({ atMs: clock - 60_000 }));
    expect(s.prune()).toBe(1);
    expect(s.count()).toBe(1);
  });

  /**
   * A gap is the record of an outage: the sampler stops when the machine does. Filling it in,
   * or interpolating across it, would erase the single most useful thing in the series.
   */
  it("leaves a gap as a gap", () => {
    const s = build();
    s.record(health({ atMs: clock - 3600_000 }));
    s.record(health({ atMs: clock }));
    const got = s.since(2);
    expect(got).toHaveLength(2);
    expect(got[1]!.atMs - got[0]!.atMs).toBe(3600_000);
  });
});

describe("spotting a restart", () => {
  const at = (uptimeS: number | null, i: number): Sample => ({
    atMs: i * 30_000, cpuBusy: null, memUsedBytes: null, memTotalBytes: null,
    temperatureC: null, uptimeS, throttled: null, links: [], underVoltage: null,
    poeCurrentMa: null, disks: [], network: [],
  });

  it("finds the point where uptime went backwards", () => {
    // Uptime resetting is the only in-band evidence of a reboot. It is what turns "the wall
    // was unreachable" into "the wall restarted".
    expect(reboots([at(100, 0), at(130, 1), at(12, 2), at(42, 3)])).toEqual([2]);
  });

  it("sees nothing in a machine that has stayed up", () => {
    expect(reboots([at(100, 0), at(130, 1), at(160, 2)])).toEqual([]);
  });

  it("is not fooled by a missing reading", () => {
    expect(reboots([at(100, 0), at(null, 1), at(160, 2)])).toEqual([]);
  });
});

describe("is it getting worse?", () => {
  const series = (values: (number | null)[], stepMs = 5 * 60_000) =>
    values.map((value, i) => ({ atMs: i * stepMs, value }));

  it("reports a rising temperature as degrees per hour", () => {
    // One degree every twelve minutes is five an hour.
    const points = series([40, 41, 42, 43, 44, 45, 46]);
    expect(trendPerHour(points)).toBeCloseTo(12, 0);
  });

  it("reports a flat series as no drift", () => {
    expect(trendPerHour(series([50, 50, 50, 50, 50, 50, 50]))).toBeCloseTo(0, 5);
  });

  it("reports a falling series as negative", () => {
    expect(trendPerHour(series([60, 58, 56, 54, 52, 50, 48]))!).toBeLessThan(0);
  });

  /**
   * Two points through noise is not a trend. Claiming one would be worse than saying nothing:
   * it invites someone to go looking for a fault that a longer window would not show.
   */
  it("says nothing when there is not enough to say", () => {
    expect(trendPerHour(series([40, 60]))).toBeNull();
    expect(trendPerHour(series([40, 45, 50, 55, 60, 65], 30_000))).toBeNull();
  });

  it("ignores gaps rather than treating a missing reading as zero", () => {
    const withHole = series([40, null, 42, 43, null, 45, 46, 47, 48]);
    expect(trendPerHour(withHole)).toBeGreaterThan(0);
  });
});

/**
 * These were added when the real hardware made the first version useless: the container could
 * read neither /dev/kmsg nor vcgencmd, so the two figures that answer "heat or cable?" both
 * came back blank. They are recorded because the alarm is live rather than sticky -- the
 * record of *when* it went high is the only part that survives a reboot.
 */
describe("the supply and the cable, kept over time", () => {
  it("remembers a link that was flapping, per interface", () => {
    const s = build();
    s.record(health({ links: [{ name: "eth0", carrierChanges: 82 }, { name: "wlan0", carrierChanges: 2 }] }));
    const [got] = s.since(1);
    expect(got!.links).toEqual([
      { name: "eth0", carrierChanges: 82 }, { name: "wlan0", carrierChanges: 2 },
    ]);
  });

  it("remembers network throughput, per interface", () => {
    const s = build();
    s.record(health({ network: [
      { name: "eth0", rxBytesPerS: 5_000_000, txBytesPerS: 40_000 },
      { name: "wlan0", rxBytesPerS: null, txBytesPerS: null },
    ] }));
    const [got] = s.since(1);
    expect(got!.network).toEqual([
      { name: "eth0", rxBytesPerS: 5_000_000, txBytesPerS: 40_000 },
      { name: "wlan0", rxBytesPerS: null, txBytesPerS: null },
    ]);
  });

  it("remembers an under-voltage alarm that has since cleared", () => {
    const s = build();
    s.record(health({ atMs: clock - 60_000, underVoltage: true }));
    s.record(health({ atMs: clock, underVoltage: false }));
    expect(s.since(1).map((x) => x.underVoltage)).toEqual([true, false]);
  });

  it("keeps 'could not tell' distinct from 'no problem'", () => {
    // The difference matters: one is evidence, the other is the absence of it.
    const s = build();
    s.record(health({ underVoltage: null }));
    expect(s.since(1)[0]!.underVoltage).toBeNull();
  });

  it("records the PoE draw, where a sagging supply shows first", () => {
    const s = build();
    s.record(health({ poeCurrentMa: 664 }));
    expect(s.since(1)[0]!.poeCurrentMa).toBe(664);
  });
});
