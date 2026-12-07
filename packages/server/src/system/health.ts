import { execFile } from "node:child_process";
import { readdir, readFile, statfs } from "node:fs/promises";
import { cpus, loadavg } from "node:os";
import { promisify } from "node:util";
import {
  byteRate, cpuBusy, parseAlarm, parseCarrierChanges, parseCpuSample, parseMemory, parseMilliamps,
  parseTemperature, parseThrottled, parseUptime, type CpuSample, type Throttling,
} from "./readings.js";

const run = promisify(execFile);

/**
 * How the wall is bearing up.
 *
 * Built to answer one question that could not be answered from the outside: the Pi kept
 * disappearing, and there was no way to tell overheating from a failing PoE cable without
 * SSH-ing in. Every field here is something that distinguishes one cause from another, which
 * is why temperature and the throttling flags sit alongside the usual three dials.
 *
 * Everything is optional. This runs in a container, on hardware that may not be a Pi at all,
 * reading kernel interfaces that come and go -- a panel that reports five figures and one
 * "unavailable" is useful, and one that fails entirely because a sysfs file moved is not.
 */
export interface SystemHealth {
  cpu: { busy: number | null; cores: number; loadAvg: [number, number, number] };
  memory: { totalBytes: number; usedBytes: number; availableBytes: number } | null;
  disks: { path: string; label: string; totalBytes: number; usedBytes: number }[];
  temperatureC: number | null;
  throttling: Throttling | null;
  uptimeS: number | null;
  /**
   * How many times each network interface has changed carrier since boot.
   *
   * Per interface rather than a single figure, because that is the distinction that solves the
   * problem: on shelf eth0 read 82 and wlan0 read 2, which says the cable is failing and
   * the wireless is fine. One combined number would have said only "something is flapping".
   */
  links: { name: string; carrierChanges: number }[];
  /**
   * The under-voltage alarm, live. True while the supply is below critical.
   *
   * Null means it could not be read, which must not be shown as "fine" -- see the panel.
   */
  underVoltage: boolean | null;
  /** PoE supply current in milliamps, where a HAT reports one. */
  poeCurrentMa: number | null;
  /**
   * Throughput per physical interface, in bytes per second since the previous reading.
   *
   * Null rates on the first reading after startup, for the same reason as CPU: a counter on its
   * own is a total since boot, and only the difference between two is a rate.
   */
  network: NetworkRate[];
  atMs: number;
}

export interface NetworkRate { name: string; rxBytesPerS: number | null; txBytesPerS: number | null }

const read = async (path: string): Promise<string | null> => {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
};

/**
 * A hwmon device by name, since the hwmonN indices are assignment order and not stable.
 *
 * This is how the container gets at facts that otherwise need `vcgencmd` and /dev/vcio, which
 * it has neither of: `rpi_volt` carries the under-voltage alarm and `rpi_poe` the supply
 * current. Both are plain sysfs files the container can already read.
 */
async function hwmon(name: string): Promise<string | null> {
  try {
    for (const dir of await readdir("/sys/class/hwmon")) {
      const found = await read(`/sys/class/hwmon/${dir}/name`);
      if (found?.trim() === name) return `/sys/class/hwmon/${dir}`;
    }
  } catch { /* no hwmon at all, which is every machine that is not a Pi */ }
  return null;
}

/**
 * Carrier changes per interface -- the flap counter that actually works in a container.
 *
 * Real network cards only. Docker's bridges and veth pairs also report carrier changes, and
 * plenty of them: docker0 read 49 on shelf simply from containers starting and stopping.
 * Left in, they are noise at best, and at worst the panel says "docker0 has dropped 49 times,
 * check the cable" -- advice about a cable that does not exist.
 *
 * The test is `/sys/class/net/<iface>/device`, which is a link to the underlying hardware and
 * exists only for a physical NIC. On shelf that leaves exactly eth0 and wlan0, which are
 * the two things anyone could go and look at.
 */
async function links(): Promise<{ name: string; carrierChanges: number }[]> {
  try {
    const names = await readdir("/sys/class/net");
    const out = await Promise.all(names.filter((n) => n !== "lo").map(async (name) => {
      const physical = await read(`/sys/class/net/${name}/device/uevent`);
      if (physical === null) return null;
      const raw = await read(`/sys/class/net/${name}/carrier_changes`);
      const carrierChanges = raw === null ? null : parseCarrierChanges(raw);
      return carrierChanges === null ? null : { name, carrierChanges };
    }));
    return out.filter((x): x is { name: string; carrierChanges: number } => x !== null)
      // Busiest first: a failing cable should be the first thing read, not buried under docker
      // bridges that have never changed state.
      .sort((a, b) => b.carrierChanges - a.carrierChanges);
  } catch {
    return [];
  }
}

/**
 * The physical interfaces' cumulative byte counters, same filter as `links()`: Docker's bridges
 * and veth pairs carry the containers' own traffic twice over and are not anything anyone could
 * go and look at.
 */
async function byteCounters(): Promise<{ name: string; rx: number; tx: number }[]> {
  try {
    const names = await readdir("/sys/class/net");
    const out = await Promise.all(names.filter((n) => n !== "lo").map(async (name) => {
      if (await read(`/sys/class/net/${name}/device/uevent`) === null) return null;
      const [rx, tx] = await Promise.all([
        read(`/sys/class/net/${name}/statistics/rx_bytes`),
        read(`/sys/class/net/${name}/statistics/tx_bytes`),
      ]);
      const rxN = rx === null ? NaN : Number(rx.trim());
      const txN = tx === null ? NaN : Number(tx.trim());
      return Number.isFinite(rxN) && Number.isFinite(txN) ? { name, rx: rxN, tx: txN } : null;
    }));
    return out.filter((x): x is { name: string; rx: number; tx: number } => x !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** Where a Pi keeps its SoC temperature. The first that exists wins. */
const TEMP_PATHS = [
  "/sys/class/thermal/thermal_zone0/temp",
  "/sys/devices/virtual/thermal/thermal_zone0/temp",
];

/**
 * The throttling word, from whichever source this machine offers.
 *
 * `vcgencmd` is the usual answer and is absent inside a container, so sysfs is tried first --
 * it is readable through the read-only /sys every container gets, and needs no privilege.
 */
async function throttling(): Promise<Throttling | null> {
  const sysfs = await read("/sys/devices/platform/soc/soc:firmware/get_throttled");
  if (sysfs !== null) {
    const parsed = parseThrottled(sysfs);
    if (parsed) return parsed;
  }
  try {
    const { stdout } = await run("vcgencmd", ["get_throttled"], { timeout: 2000 });
    return parseThrottled(stdout);
  } catch {
    return null;
  }
}

async function diskFor(path: string, label: string): Promise<SystemHealth["disks"][number] | null> {
  try {
    const s = await statfs(path);
    const totalBytes = s.blocks * s.bsize;
    // `bavail` not `bfree`: the difference is the root reserve, which this process cannot use
    // and should not be shown as free space.
    const usedBytes = (s.blocks - s.bavail) * s.bsize;
    if (totalBytes <= 0) return null;
    return { path, label, totalBytes, usedBytes };
  } catch {
    return null;
  }
}

export function createHealth(deps: {
  /** The paths worth showing, in the order they should be drawn. */
  disks?: { path: string; label: string }[];
  now?: () => number;
} = {}) {
  const now = deps.now ?? (() => Date.now());
  const disks = deps.disks ?? [{ path: "/", label: "System" }];

  /**
   * The previous CPU sample, so a reading is a difference rather than an average since boot.
   *
   * The first call after startup therefore has nothing to compare against and reports null.
   * That is honest: the alternative is showing the machine's average load since it booted,
   * which on a wall that has been up for days is always about two percent and always wrong.
   */
  let previous: CpuSample | null = null;
  /** The previous byte counters per interface, for the same reason as `previous`. */
  const previousNet = new Map<string, { rx: number; tx: number; atMs: number }>();
  /**
   * The hwmon directories, found once. Which hwmonN a driver got is fixed for the life of a
   * boot, so rescanning /sys/class/hwmon on every reading only repeats the same answer.
   */
  let hwmonDirs: Promise<[string | null, string | null]> | null = null;
  const sensorDirs = () => (hwmonDirs ??= Promise.all([hwmon("rpi_volt"), hwmon("rpi_poe")]));

  return {
    async read(): Promise<SystemHealth> {
      const [stat, meminfo, uptime, throttle, [voltRaw, poeRaw], interfaces, counters, temps, measured] =
        await Promise.all([
          read("/proc/stat"), read("/proc/meminfo"), read("/proc/uptime"),
          throttling(),
          sensorDirs().then(([voltDir, poeDir]) => Promise.all([
            voltDir ? read(`${voltDir}/in0_lcrit_alarm`) : null,
            poeDir ? read(`${poeDir}/curr1_input`) : null,
          ])),
          links(), byteCounters(),
          Promise.all(TEMP_PATHS.map(read)),
          Promise.all(disks.map((d) => diskFor(d.path, d.label))),
        ]);
      const atMs = now();

      const network: NetworkRate[] = counters.map((c) => {
        const before = previousNet.get(c.name);
        previousNet.set(c.name, { rx: c.rx, tx: c.tx, atMs });
        if (!before) return { name: c.name, rxBytesPerS: null, txBytesPerS: null };
        return {
          name: c.name,
          rxBytesPerS: byteRate({ bytes: before.rx, atMs: before.atMs }, { bytes: c.rx, atMs }),
          txBytesPerS: byteRate({ bytes: before.tx, atMs: before.atMs }, { bytes: c.tx, atMs }),
        };
      });

      let busy: number | null = null;
      const sample = stat ? parseCpuSample(stat) : null;
      if (sample) {
        if (previous) busy = cpuBusy(previous, sample);
        previous = sample;
      }

      const rawTemp = temps.find((t) => t !== null) ?? null;
      const voltAlarm = voltRaw === null ? null : parseAlarm(voltRaw);
      const poe = poeRaw === null ? null : parseMilliamps(poeRaw);

      return {
        cpu: {
          busy,
          cores: cpus().length,
          loadAvg: loadavg() as [number, number, number],
        },
        memory: meminfo ? parseMemory(meminfo) : null,
        // Deduplicated, because on the Pi /, /data and /music are all one card and drawing
        // the same figure three times is noise pretending to be information. The first
        // configured label wins, so the most meaningful name is the one shown.
        disks: dedupe(measured.filter((d): d is NonNullable<typeof d> => d !== null)),
        temperatureC: rawTemp ? parseTemperature(rawTemp) : null,
        throttling: throttle,
        uptimeS: uptime ? parseUptime(uptime) : null,
        links: interfaces,
        underVoltage: voltAlarm,
        poeCurrentMa: poe,
        network,
        atMs,
      };
    },
  };
}

/** One entry per distinct filesystem, keyed on its size and usage rather than its path. */
function dedupe(disks: SystemHealth["disks"]): SystemHealth["disks"] {
  const seen = new Map<string, SystemHealth["disks"][number]>();
  for (const d of disks) {
    const key = `${d.totalBytes}:${d.usedBytes}`;
    if (!seen.has(key)) seen.set(key, d);
  }
  return [...seen.values()];
}

export type Health = ReturnType<typeof createHealth>;
