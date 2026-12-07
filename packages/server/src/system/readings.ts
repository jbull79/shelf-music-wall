/**
 * Parsing what the machine says about itself.
 *
 * Kept separate from the reading of files so it can be tested against real fixtures: every
 * one of these formats is a Linux kernel interface that will one day be absent, truncated or
 * differently shaped, and a health panel that throws is worse than no health panel.
 *
 * Every function here returns null rather than throwing. A missing figure is drawn as
 * "unavailable"; a panel that dies because one sysfs file moved tells you nothing about the
 * other five.
 */

/**
 * A number from a sysfs file, or null.
 *
 * The blank check is not pedantry. `Number("")` is 0, so without it an unreadable file reports
 * a perfectly plausible zero -- "no link flaps", "no current draw" -- and a missing reading
 * becomes false reassurance, which is worse than an obvious gap.
 */
function numeric(raw: string): number | null {
  const t = raw.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** `/sys/class/thermal/thermal_zone0/temp` — millidegrees C. */
export function parseTemperature(raw: string): number | null {
  const n = numeric(raw);
  if (n === null) return null;
  const celsius = n / 1000;
  // A Pi that reads 0 or 300C is reporting a broken sensor, not a temperature.
  if (celsius <= 0 || celsius > 150) return null;
  return Math.round(celsius * 10) / 10;
}

/**
 * The Pi's throttling word, as hex — the answer to "was it the heat?".
 *
 * Bits 0-3 are happening now, bits 16-19 are "has happened since boot". The since-boot bits
 * are the ones that matter here: a Pi that browns out and reboots is not going to be sitting
 * in a throttled state when you next ask it, but it will still be carrying the flag.
 */
export interface Throttling {
  raw: string;
  underVoltageNow: boolean;
  throttledNow: boolean;
  underVoltageSinceBoot: boolean;
  throttledSinceBoot: boolean;
  softTempLimitSinceBoot: boolean;
}

export function parseThrottled(raw: string): Throttling | null {
  const cleaned = raw.trim().replace(/^throttled=/, "");
  if (!/^0x[0-9a-f]+$/i.test(cleaned)) return null;
  const bits = Number.parseInt(cleaned, 16);
  if (!Number.isFinite(bits)) return null;
  const bit = (n: number): boolean => (bits & (1 << n)) !== 0;
  return {
    raw: cleaned,
    underVoltageNow: bit(0),
    throttledNow: bit(2),
    underVoltageSinceBoot: bit(16),
    throttledSinceBoot: bit(18),
    softTempLimitSinceBoot: bit(19),
  };
}

/**
 * `/proc/stat`'s first line, which is cumulative jiffies since boot.
 *
 * Cumulative, so a single reading says nothing about current load -- it is the *difference*
 * between two readings that is a percentage. Hence the pair of functions: one to take a
 * sample, one to compare two.
 */
export interface CpuSample {
  idle: number;
  total: number;
}

export function parseCpuSample(procStat: string): CpuSample | null {
  const line = procStat.split("\n").find((l) => l.startsWith("cpu "));
  if (!line) return null;
  const fields = line.trim().split(/\s+/).slice(1).map(Number);
  if (fields.length < 4 || fields.some((n) => !Number.isFinite(n))) return null;
  // user nice system idle iowait irq softirq steal ...
  const idle = (fields[3] ?? 0) + (fields[4] ?? 0);
  const total = fields.reduce((a, b) => a + b, 0);
  return { idle, total };
}

/** Busy fraction 0..1 between two samples, or null when they cannot be compared. */
export function cpuBusy(before: CpuSample, after: CpuSample): number | null {
  const total = after.total - before.total;
  const idle = after.idle - before.idle;
  // A counter that went backwards means a reboot between samples; no elapsed time means the
  // two readings are the same sample.
  if (total <= 0 || idle < 0) return null;
  return Math.min(1, Math.max(0, 1 - idle / total));
}

/**
 * `/proc/meminfo`, in kB.
 *
 * MemAvailable rather than MemFree, deliberately: Linux spends free memory on cache, so
 * MemFree on a healthy machine looks alarmingly small and means nothing. MemAvailable is the
 * kernel's own estimate of what a new process could actually get.
 */
export interface Memory {
  totalBytes: number;
  availableBytes: number;
  usedBytes: number;
}

export function parseMemory(meminfo: string): Memory | null {
  const field = (name: string): number | null => {
    const m = new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(meminfo);
    return m ? Number(m[1]) * 1024 : null;
  };
  const totalBytes = field("MemTotal");
  const availableBytes = field("MemAvailable") ?? field("MemFree");
  if (totalBytes === null || availableBytes === null || totalBytes <= 0) return null;
  return { totalBytes, availableBytes, usedBytes: Math.max(0, totalBytes - availableBytes) };
}

/** `/proc/uptime` — seconds since boot, as a float. */
export function parseUptime(raw: string): number | null {
  const n = numeric(raw.trim().split(/\s+/)[0] ?? "");
  return n !== null && n >= 0 ? Math.floor(n) : null;
}

/**
 * Link flaps, counted from the kernel ring buffer.
 *
 * Here because of a real fault rather than for completeness: shelf's PoE cable flapped
 * 351 times in one boot, which took the wall off the network repeatedly and looked from the
 * outside exactly like overheating. A number on a panel would have said which it was in
 * seconds.
 */
export function countLinkFlaps(dmesg: string): number {
  return (dmesg.match(/Link is Down/g) ?? []).length;
}


/**
 * Carrier changes, from `/sys/class/net/<iface>/carrier_changes`.
 *
 * This replaced counting "Link is Down" out of the kernel log, and it is better in every way:
 * a plain counter maintained by the kernel, readable without privilege, and visible inside the
 * container because the server shares the host's network namespace. The log route needed
 * /dev/kmsg, which a container does not get, so it silently reported nothing.
 *
 * Counts *changes*, so an up-down pair is two. What matters is the shape, not the parity: two
 * is a cable being plugged in, eighty-two is a cable that is failing.
 */
export function parseCarrierChanges(raw: string): number | null {
  const n = numeric(raw);
  return n !== null && n >= 0 ? n : null;
}

/**
 * The Pi's under-voltage alarm, from the `rpi_volt` hwmon device.
 *
 * `vcgencmd get_throttled` is the usual answer and is unavailable inside a container -- it
 * needs both the binary and /dev/vcio. This is the same fact by another route: a sysfs file
 * the container can already read, which is 1 while the supply is below critical.
 *
 * It is a live alarm rather than a since-boot flag, so it is sampled into history: the record
 * of when it went high is what survives, which is the same evidence the vcgencmd flag gives.
 */
export function parseAlarm(raw: string): boolean | null {
  const t = raw.trim();
  if (t === "0") return false;
  if (t === "1") return true;
  return null;
}

/** `rpi_poe`'s `curr1_input`, in milliamps. Present only where a PoE HAT is fitted. */
export function parseMilliamps(raw: string): number | null {
  const n = numeric(raw);
  return n !== null && n >= 0 ? n : null;
}

/**
 * Bytes per second between two readings of a cumulative counter
 * (`/sys/class/net/<iface>/statistics/rx_bytes` and `tx_bytes`).
 *
 * Null when the two cannot be compared: a counter that went backwards is a reboot or a reset
 * interface, and the honest drawing of that is a gap, not a negative rate or a spike.
 */
export function byteRate(
  before: { bytes: number; atMs: number }, after: { bytes: number; atMs: number },
): number | null {
  const elapsedMs = after.atMs - before.atMs;
  const delta = after.bytes - before.bytes;
  if (elapsedMs <= 0 || delta < 0) return null;
  return delta / (elapsedMs / 1000);
}
