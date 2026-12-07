import { describe, expect, it } from "vitest";
import { frameFrom } from "./levels.js";

const RATE = 48_000;
const stereo = (n: number, l: (i: number) => number, r: (i: number) => number) => {
  const a = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { a[i * 2] = l(i); a[i * 2 + 1] = r(i); }
  return a;
};
const sine = (hz: number, amp: number) => (i: number) => amp * Math.sin((2 * Math.PI * hz * i) / RATE);

describe("frameFrom", () => {
  it("silence is zero everywhere", () => {
    const f = frameFrom(new Float32Array(4096));
    expect(f.left).toBe(0); expect(f.right).toBe(0); expect(Math.max(...f.bands)).toBe(0);
  });
  it("a full-scale sine has RMS 1/√2 on its own channel only", () => {
    const f = frameFrom(stereo(2048, sine(1000, 1), () => 0));
    expect(f.left).toBeCloseTo(Math.SQRT1_2, 2); expect(f.right).toBe(0);
  });
  it("a 1 kHz tone lights the band containing 1 kHz most", () => {
    const f = frameFrom(stereo(2048, sine(1000, 0.5), sine(1000, 0.5)));
    const peak = f.bands.indexOf(Math.max(...f.bands));
    const edges = (k: number) => 40 * Math.pow(16_000 / 40, k / 48);
    expect(edges(peak) <= 1000 && 1000 < edges(peak + 1)).toBe(true);
  });
  it("returns the requested number of bands", () => expect(frameFrom(new Float32Array(4096), 24).bands).toHaveLength(24));
  it("odd-length input never yields NaN", () => {
    for (const len of [4097, 1]) {
      const f = frameFrom(new Float32Array(len).fill(0.5));
      expect(Number.isFinite(f.left)).toBe(true);
      expect(Number.isFinite(f.right)).toBe(true);
      for (const b of f.bands) expect(Number.isFinite(b)).toBe(true);
    }
  });
  it("a full-scale sine at a bin centre reaches the top of the scale", () => {
    const hz = (40 * 48_000) / 2048;
    const f = frameFrom(stereo(2048, sine(hz, 1), sine(hz, 1)));
    expect(Math.max(...f.bands)).toBeGreaterThan(0.9);
  });
});
