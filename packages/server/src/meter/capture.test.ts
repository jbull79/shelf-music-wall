import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BLUETOOTH_METER_DELAY_MS, createMeterSource, meterDelayMs } from "./capture.js";

const pcmSeconds = (s: number, amp = 0.5) => {
  const frames = Math.round(48_000 * s); const a = new Float32Array(frames * 2).fill(amp);
  return Buffer.from(a.buffer);
};

afterEach(() => { vi.useRealTimers(); });

describe("meter source", () => {
  it("reads the output's monitor and emits about 30 frames a second", async () => {
    const out = new PassThrough(); const kill = vi.fn();
    const spawnParec = vi.fn(() => ({ stdout: out, kill }));
    const m = createMeterSource({ spawnParec, latencyMs: async () => 0 });
    const frames: unknown[] = []; m.onFrame((f) => frames.push(f));
    m.start("bluez_output.AA_AA_AA_AA_AA_AA.1");
    await new Promise((r) => setTimeout(r, 10));
    expect(spawnParec).toHaveBeenCalledWith("bluez_output.AA_AA_AA_AA_AA_AA.1.monitor");
    out.write(pcmSeconds(1));
    // Paced: a second of audio arriving at once still comes out as ~30 frames, not all at once.
    await new Promise((r) => setTimeout(r, 400));
    expect(frames.length).toBeGreaterThanOrEqual(29); expect(frames.length).toBeLessThanOrEqual(31);
    m.stop(); expect(kill).toHaveBeenCalled();
  });

  it("holds frames back by the output's latency so needles match what is heard", async () => {
    vi.useFakeTimers();
    const out = new PassThrough();
    const m = createMeterSource({ spawnParec: () => ({ stdout: out, kill: () => {} }), latencyMs: async () => 200 });
    const frames: unknown[] = []; m.onFrame((f) => frames.push(f));
    m.start("x"); await vi.advanceTimersByTimeAsync(1);
    out.write(pcmSeconds(1 / 30)); await vi.advanceTimersByTimeAsync(1);
    expect(frames).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(frames).toHaveLength(1);
  });

  it("stop() drops frames still waiting out their latency", async () => {
    vi.useFakeTimers();
    const out = new PassThrough();
    const m = createMeterSource({ spawnParec: () => ({ stdout: out, kill: () => {} }), latencyMs: async () => 200 });
    const frames: unknown[] = []; m.onFrame((f) => frames.push(f));
    m.start("x"); await vi.advanceTimersByTimeAsync(1);
    out.write(pcmSeconds(1 / 30)); await vi.advanceTimersByTimeAsync(1);
    m.stop();
    await vi.advanceTimersByTimeAsync(300);
    expect(frames).toHaveLength(0);
  });

  it("starting the same output again does not spawn a second parec; a new output replaces it", async () => {
    const kills: string[] = [];
    const spawnParec = vi.fn((mon: string) => ({ stdout: new PassThrough(), kill: () => { kills.push(mon); } }));
    const m = createMeterSource({ spawnParec, latencyMs: async () => 0 });
    m.start("a"); m.start("a");
    expect(spawnParec).toHaveBeenCalledTimes(1);
    m.start("b");
    expect(spawnParec).toHaveBeenCalledTimes(2);
    expect(kills).toEqual(["a.monitor"]);
  });

  it("a parec that cannot be spawned leaves the source stopped instead of throwing", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const m = createMeterSource({ spawnParec: () => { throw new Error("ENOENT"); }, latencyMs: async () => 0 });
    expect(() => m.start("a")).not.toThrow();
    expect(() => m.stop()).not.toThrow();
    warn.mockRestore();
  });

  it("a parec that exits on its own can be started again", async () => {
    const outs: PassThrough[] = [];
    const spawnParec = vi.fn(() => { const o = new PassThrough(); outs.push(o); return { stdout: o, kill: () => {} }; });
    const m = createMeterSource({ spawnParec, latencyMs: async () => 0 });
    m.start("a");
    outs[0]!.end();
    await new Promise((r) => setTimeout(r, 10));
    m.start("a");
    expect(spawnParec).toHaveBeenCalledTimes(2);
  });
});

// shelf, 2026-10-08: PipeWire reported the WH-1000XM2 (LDAC) at "Latency: 0 usec", so the
// needles ran ahead of the sound. A Bluetooth output that reports nothing gets a typical A2DP delay.
describe("meter delay", () => {
  it("uses the reported latency when there is one", () => {
    expect(meterDelayMs("bluez_output.AA_BB_CC_DD_EE_FF.1", 150)).toBe(150);
    expect(meterDelayMs("alsa_output.platform-soc_sound.stereo-fallback", 20)).toBe(20);
  });
  it("assumes a typical Bluetooth delay when a Bluetooth output reports none", () => {
    expect(meterDelayMs("bluez_output.AA_BB_CC_DD_EE_FF.1", 0)).toBe(BLUETOOTH_METER_DELAY_MS);
  });
  it("leaves a wired output that reports none at zero", () => {
    expect(meterDelayMs("alsa_output.platform-soc_sound.stereo-fallback", 0)).toBe(0);
  });
});

// shelf, 2026-10-08: parec handed over ~100 ms at a time, so frames reached the wall three or
// four together and the needles stalled and jumped about twice a second.
describe("meter pacing", () => {
  it("spreads a burst of frames out at the frame rate", async () => {
    vi.useFakeTimers();
    const out = new PassThrough();
    const m = createMeterSource({ spawnParec: () => ({ stdout: out, kill: () => {} }), latencyMs: async () => 0 });
    const frames: unknown[] = []; m.onFrame((f) => frames.push(f));
    m.start("x"); await vi.advanceTimersByTimeAsync(1);
    out.write(pcmSeconds(4 / 30)); await vi.advanceTimersByTimeAsync(1);
    expect(frames).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(34);
    expect(frames).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(70);
    expect(frames).toHaveLength(4);
    m.stop();
  });
});
