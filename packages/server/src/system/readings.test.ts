import { describe, expect, it } from "vitest";
import {
  byteRate, countLinkFlaps, cpuBusy, parseAlarm, parseCarrierChanges, parseCpuSample, parseMemory,
  parseMilliamps, parseThrottled, parseTemperature, parseUptime,
} from "./readings.js";

describe("what the machine says about itself", () => {
  describe("temperature", () => {
    it("reads millidegrees, because that is what the kernel gives", () => {
      expect(parseTemperature("48312\n")).toBe(48.3);
    });

    it("refuses a reading from a broken sensor rather than drawing it", () => {
      // 0C and 300C are both what a dead sensor reports. Neither is a temperature, and a
      // gauge showing either would send someone looking for a fault that is not there.
      expect(parseTemperature("0")).toBeNull();
      expect(parseTemperature("300000")).toBeNull();
      expect(parseTemperature("")).toBeNull();
      expect(parseTemperature("warm")).toBeNull();
    });
  });

  describe("throttling -- the answer to 'was it the heat?'", () => {
    it("reads a clean machine as clean", () => {
      const t = parseThrottled("throttled=0x0")!;
      expect(t.underVoltageSinceBoot).toBe(false);
      expect(t.throttledSinceBoot).toBe(false);
      expect(t.softTempLimitSinceBoot).toBe(false);
    });

    /**
     * The since-boot bits are the ones worth showing. A Pi that browns out and reboots will
     * not be sitting in a throttled state when you next ask it -- but it still carries the
     * flag, which is the only evidence left that it happened at all.
     */
    it("remembers under-voltage that has already passed", () => {
      const t = parseThrottled("0x50000")!;
      expect(t.underVoltageSinceBoot).toBe(true);
      expect(t.throttledSinceBoot).toBe(true);
      expect(t.underVoltageNow).toBe(false);
    });

    it("reports what is happening right now separately from what has happened", () => {
      const t = parseThrottled("0x5")!;
      expect(t.underVoltageNow).toBe(true);
      expect(t.throttledNow).toBe(true);
      expect(t.underVoltageSinceBoot).toBe(false);
    });

    it("says nothing rather than guessing when the tool is missing", () => {
      expect(parseThrottled("")).toBeNull();
      expect(parseThrottled("command not found")).toBeNull();
    });
  });

  describe("cpu", () => {
    const stat = (idle: number, busy: number) =>
      `cpu  ${busy} 0 0 ${idle} 0 0 0 0 0 0\ncpu0 1 2 3 4\nintr 12345\n`;

    it("is a difference between two samples, never one reading", () => {
      // /proc/stat is cumulative since boot. A single sample says what the machine has done
      // all week, which on a wall that has been up for days is always about 2%.
      const before = parseCpuSample(stat(1000, 1000))!;
      const after = parseCpuSample(stat(1050, 1150))!;
      expect(cpuBusy(before, after)).toBeCloseTo(0.75, 2);
    });

    it("counts iowait as idle, because a stalled disk is not a busy processor", () => {
      const s = parseCpuSample("cpu  10 0 0 100 40 0 0 0\n")!;
      expect(s.idle).toBe(140);
    });

    it("refuses a comparison across a reboot", () => {
      const before = parseCpuSample(stat(9000, 9000))!;
      const after = parseCpuSample(stat(10, 10))!;
      expect(cpuBusy(before, after)).toBeNull();
    });

    it("refuses two identical samples rather than dividing by zero", () => {
      const s = parseCpuSample(stat(100, 100))!;
      expect(cpuBusy(s, s)).toBeNull();
    });

    it("survives a file that is not /proc/stat at all", () => {
      expect(parseCpuSample("nothing useful")).toBeNull();
      expect(parseCpuSample("cpu  a b c d")).toBeNull();
    });
  });

  describe("memory", () => {
    const meminfo = "MemTotal:        8000000 kB\nMemFree:          200000 kB\nMemAvailable:    5000000 kB\n";

    it("uses MemAvailable, not MemFree", () => {
      // Linux spends free memory on cache, so MemFree on a healthy machine looks alarming and
      // means nothing. MemAvailable is the kernel's own estimate of what is actually gettable.
      const m = parseMemory(meminfo)!;
      expect(m.availableBytes).toBe(5_000_000 * 1024);
      expect(m.usedBytes).toBe(3_000_000 * 1024);
    });

    it("falls back to MemFree on a kernel too old to offer MemAvailable", () => {
      const m = parseMemory("MemTotal: 8000000 kB\nMemFree: 200000 kB\n")!;
      expect(m.availableBytes).toBe(200_000 * 1024);
    });

    it("says nothing rather than dividing by a total of zero", () => {
      expect(parseMemory("MemTotal: 0 kB\nMemFree: 0 kB\n")).toBeNull();
      expect(parseMemory("")).toBeNull();
    });
  });

  it("reads uptime as whole seconds", () => {
    expect(parseUptime("104913.62 830674.63\n")).toBe(104913);
    expect(parseUptime("nonsense")).toBeNull();
  });

  /**
   * Counted because of a real fault: shelf's PoE cable flapped 351 times in one boot,
   * which took the wall off the network again and again and looked, from outside, exactly
   * like overheating.
   */
  it("counts link flaps, which is what a bad cable looks like from inside", () => {
    const dmesg = ["eth0: Link is Down", "eth0: Link is Up - 100Mbps/Full", "eth0: Link is Down"].join("\n");
    expect(countLinkFlaps(dmesg)).toBe(2);
    expect(countLinkFlaps("")).toBe(0);
  });
});

/**
 * All three of these were added because the first deploy to real hardware reported null for
 * the two figures that mattered most. The container could not read /dev/kmsg or run vcgencmd,
 * so "was it the heat, or the cable?" came back blank -- which is precisely the question the
 * panel was built to answer.
 */
describe("what a container can actually read", () => {
  it("counts carrier changes, which is a cable failing", () => {
    // Measured on shelf: eth0 82, wlan0 2. Two is a cable being plugged in; eighty-two
    // is a cable that is on its way out.
    expect(parseCarrierChanges("82\n")).toBe(82);
    expect(parseCarrierChanges("0")).toBe(0);
    expect(parseCarrierChanges("")).toBeNull();
  });

  it("reads the under-voltage alarm, since vcgencmd is not reachable in a container", () => {
    expect(parseAlarm("0")).toBe(false);
    expect(parseAlarm("1\n")).toBe(true);
    // Anything else is "we could not tell", which must not read as "no problem".
    expect(parseAlarm("")).toBeNull();
    expect(parseAlarm("maybe")).toBeNull();
  });

  it("reads the PoE supply current where a HAT reports one", () => {
    expect(parseMilliamps("664")).toBe(664);
    expect(parseMilliamps("-1")).toBeNull();
    expect(parseMilliamps("n/a")).toBeNull();
  });
});

/**
 * `Number("")` is 0. Without a blank check every one of these would turn an unreadable file
 * into a plausible-looking zero -- "no link flaps", "no current", "up since just now" -- and a
 * missing reading would read as good news. That is the one failure mode a health panel must
 * not have.
 */
describe("a missing reading never reads as a healthy one", () => {
  it("returns nothing, not zero, from an empty file", () => {
    expect(parseCarrierChanges("")).toBeNull();
    expect(parseCarrierChanges("   \n")).toBeNull();
    expect(parseMilliamps("")).toBeNull();
    expect(parseUptime("")).toBeNull();
    expect(parseTemperature("")).toBeNull();
  });
});

describe("network throughput", () => {
  it("turns two byte counters into a rate per second", () => {
    expect(byteRate({ bytes: 1_000, atMs: 0 }, { bytes: 61_000, atMs: 30_000 })).toBe(2_000);
  });

  it("says nothing when the counter went backwards, which is a reboot or a reset link", () => {
    // Drawn as a gap rather than a negative rate or one enormous spike from the wrapped value.
    expect(byteRate({ bytes: 5_000, atMs: 0 }, { bytes: 100, atMs: 30_000 })).toBeNull();
  });

  it("says nothing when no time has passed between the two readings", () => {
    expect(byteRate({ bytes: 1, atMs: 10 }, { bytes: 2, atMs: 10 })).toBeNull();
  });
});
