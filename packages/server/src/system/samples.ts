import type { Database } from "better-sqlite3";
import type { NetworkRate, SystemHealth } from "./health.js";

/**
 * The machine's history, so trends can be seen rather than guessed at.
 *
 * The question this exists for is not "how hot is it" but "is it getting hotter" -- and the
 * same for memory creeping up and CPU climbing. None of those are visible in a reading taken
 * whenever somebody happens to look.
 *
 * Kept in the database, not in memory, because the event worth investigating is the one that
 * takes the process down. History held in memory would be wiped by the very reboot it was
 * recording, which is the opposite of useful.
 */

/** Every 30s: fine enough to see a spike, cheap enough to keep a fortnight of. */
export const SAMPLE_INTERVAL_MS = 30_000;

/**
 * Fourteen days. At one row per 30s that is about 40,000 rows -- nothing to SQLite, and long
 * enough to answer "is this worse than last week", which is the question a slow leak or a
 * failing fan actually poses.
 */
export const RETAIN_MS = 14 * 24 * 60 * 60 * 1000;

export interface Sample {
  atMs: number;
  cpuBusy: number | null;
  memUsedBytes: number | null;
  memTotalBytes: number | null;
  temperatureC: number | null;
  uptimeS: number | null;
  throttled: string | null;
  links: { name: string; carrierChanges: number }[];
  underVoltage: boolean | null;
  poeCurrentMa: number | null;
  disks: { path: string; label: string; totalBytes: number; usedBytes: number }[];
  network: NetworkRate[];
}

export function createSamples(db: Database, opts: { now?: () => number } = {}) {
  const now = opts.now ?? (() => Date.now());

  const insert = db.prepare(`
    INSERT INTO system_samples
      (at_ms, cpu_busy, mem_used_bytes, mem_total_bytes, temperature_c, uptime_s,
       throttled, link_flaps, disks_json, under_voltage, poe_current_ma, links_json, net_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(at_ms) DO NOTHING
  `);

  return {
    /** Store one reading. Never throws into the timer that calls it. */
    record(health: SystemHealth): void {
      insert.run(
        health.atMs,
        health.cpu.busy,
        health.memory?.usedBytes ?? null,
        health.memory?.totalBytes ?? null,
        health.temperatureC,
        health.uptimeS,
        health.throttling?.raw ?? null,
        // Kept for the column's sake: the total across interfaces, so a single number still
        // means something to anything reading the table directly.
        health.links.reduce((a, l) => a + l.carrierChanges, 0),
        JSON.stringify(health.disks),
        health.underVoltage === null ? null : Number(health.underVoltage),
        health.poeCurrentMa,
        JSON.stringify(health.links),
        JSON.stringify(health.network),
      );
    },

    /**
     * The last `hours` of samples, oldest first.
     *
     * Gaps are left as gaps. The sampler stops when the machine does, so a hole in the series
     * *is* the record of an outage -- filling it in, or interpolating across it, would erase
     * the single most useful thing in here.
     */
    since(hours: number): Sample[] {
      const from = now() - hours * 60 * 60 * 1000;
      const rows = db.prepare(
        "SELECT * FROM system_samples WHERE at_ms >= ? ORDER BY at_ms ASC",
      ).all(from) as Record<string, unknown>[];

      return rows.map((r) => ({
        atMs: r.at_ms as number,
        cpuBusy: (r.cpu_busy as number | null),
        memUsedBytes: (r.mem_used_bytes as number | null),
        memTotalBytes: (r.mem_total_bytes as number | null),
        temperatureC: (r.temperature_c as number | null),
        uptimeS: (r.uptime_s as number | null),
        throttled: (r.throttled as string | null),
        links: parseJsonArray<{ name: string; carrierChanges: number }>(r.links_json as string | null),
        underVoltage: r.under_voltage === null || r.under_voltage === undefined
          ? null : Boolean(r.under_voltage),
        poeCurrentMa: (r.poe_current_ma as number | null),
        disks: parseJsonArray<Sample["disks"][number]>(r.disks_json as string | null),
        network: parseJsonArray<NetworkRate>(r.net_json as string | null),
      }));
    },

    /** Drop anything older than the retention window. */
    prune(): number {
      const cutoff = now() - RETAIN_MS;
      return db.prepare("DELETE FROM system_samples WHERE at_ms < ?").run(cutoff).changes;
    },

    count(): number {
      return (db.prepare("SELECT COUNT(*) AS n FROM system_samples").get() as { n: number }).n;
    },
  };
}

function parseJsonArray<T>(json: string | null): T[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    // A row written by an older build, or a truncated write. One unreadable field must not
    // cost the sample the rest of its readings.
    return [];
  }
}

/**
 * Where the machine restarted, as indices into a series.
 *
 * Uptime climbs and then resets; that reset is the only in-band evidence of a reboot, and it
 * is what turns "the wall was unreachable at nine o'clock" into "the wall restarted at nine
 * o'clock". Without it a gap could equally be a stopped container or a lost network.
 */
export function reboots(samples: Sample[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const before = samples[i - 1]!.uptimeS;
    const after = samples[i]!.uptimeS;
    if (before === null || after === null) continue;
    if (after < before) out.push(i);
  }
  return out;
}

/**
 * Is a series drifting up, and by how much?
 *
 * Least-squares slope over the window, returned per hour so it reads in the units a person
 * would ask in: "a degree an hour", "sixty megabytes an hour". Null when there is not enough
 * to say -- two points through noise is not a trend, and claiming one would be worse than
 * saying nothing.
 */
export function trendPerHour(points: { atMs: number; value: number | null }[]): number | null {
  const usable = points.filter((p): p is { atMs: number; value: number } => p.value !== null);
  if (usable.length < 6) return null;

  const spanMs = usable[usable.length - 1]!.atMs - usable[0]!.atMs;
  // Less than a quarter hour of data cannot show a drift; it shows the last few minutes.
  if (spanMs < 15 * 60 * 1000) return null;

  const n = usable.length;
  const meanX = usable.reduce((a, p) => a + p.atMs, 0) / n;
  const meanY = usable.reduce((a, p) => a + p.value, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of usable) {
    num += (p.atMs - meanX) * (p.value - meanY);
    den += (p.atMs - meanX) ** 2;
  }
  if (den === 0) return null;
  return (num / den) * 3_600_000;
}
