import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeterFrame } from "./levels.js";
import { createSonosMeter } from "./sonosMeter.js";

const frame = (left: number): MeterFrame => ({ left, right: left, bands: [] });

function setup(opts: { delayMs?: number } = {}) {
  const pos = { s: 10 as number | null, playing: true };
  const clock = { positionS: () => pos.s, playing: () => pos.playing };
  const stop = vi.fn();
  // the timeline's frame at s is the frame whose left is s, so a test reads back where it looked
  const decode = vi.fn((_url: string) => ({ frameAt: (s: number) => frame(s), done: false, stop }));
  const m = createSonosMeter({ clock, decode, ...(opts.delayMs === undefined ? {} : { delayMs: opts.delayMs }) });
  const got: MeterFrame[] = [];
  m.onFrame((f) => got.push(f));
  return { m, pos, decode, stop, got };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("a Sonos's meters, from its song's file at where the Sonos is", () => {
  it("decodes the song it is started on, and sends the frame for the clock's position 30 times a second", () => {
    const s = setup();
    s.m.start("http://127.0.0.1:8080/api/stream/a");
    expect(s.decode).toHaveBeenCalledWith("http://127.0.0.1:8080/api/stream/a");
    vi.advanceTimersByTime(1000);
    expect(s.got.length).toBeGreaterThanOrEqual(29);
    expect(s.got.length).toBeLessThanOrEqual(31);
    expect(s.got[0]!.left).toBe(10);
  });

  it("looks a little behind the clock by the Sonos's delay", () => {
    const s = setup({ delayMs: 250 });
    s.m.start("u");
    vi.advanceTimersByTime(40);
    expect(s.got[0]!.left).toBeCloseTo(9.75);
  });

  it("sends nothing while paused or stopped, so the needles fall", () => {
    const s = setup();
    s.m.start("u");
    s.pos.playing = false;
    vi.advanceTimersByTime(500);
    expect(s.got).toHaveLength(0);
    s.pos.playing = true; s.pos.s = null;
    vi.advanceTimersByTime(500);
    expect(s.got).toHaveLength(0);
  });

  it("keeps one decode for the same song, and lets it go for a new one", () => {
    const s = setup();
    s.m.start("a"); s.m.start("a");
    expect(s.decode).toHaveBeenCalledTimes(1);
    s.m.start("b");
    expect(s.stop).toHaveBeenCalledTimes(1);
    expect(s.decode).toHaveBeenLastCalledWith("b");
  });

  it("stops decoding and sending when stopped", () => {
    const s = setup();
    s.m.start("a");
    s.m.stop();
    expect(s.stop).toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(s.got).toHaveLength(0);
    s.m.start("a"); // and a start after a stop decodes again
    expect(s.decode).toHaveBeenCalledTimes(2);
  });
});
