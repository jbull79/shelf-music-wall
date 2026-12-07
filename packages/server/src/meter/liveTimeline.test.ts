import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createLiveTimeline, createRadioTaps } from "./liveTimeline.js";

const RATE = 48_000;
/** `seconds` of stereo float32 at 48 kHz: a 1 kHz sine of `amp`, or silence. */
function audio(seconds: number, amp: number): Buffer {
  const n = Math.round(seconds * RATE);
  const f = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { const v = amp * Math.sin((2 * Math.PI * 1000 * i) / RATE); f[i * 2] = v; f[i * 2 + 1] = v; }
  return Buffer.from(f.buffer);
}

/** A decoder that hands back as audio whatever it is fed, and records what it was fed. */
function fake() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const fed: Buffer[] = [];
  stdin.on("data", (d: Buffer) => { fed.push(d); });
  const kill = vi.fn();
  return { stdin, stdout, fed, kill, spawnDecoder: vi.fn(() => ({ stdin, stdout, kill })) };
}
const tick = () => new Promise((r) => setImmediate(r));

describe("a station's meter frames, decoded from the bytes as they go to the Sonos", () => {
  it("feeds the decoder the station's bytes and gives frames by seconds since the stream began", async () => {
    const f = fake();
    const t = createLiveTimeline({ spawnDecoder: f.spawnDecoder });
    t.write(Buffer.from("mp3 bytes"));
    await tick();
    expect(Buffer.concat(f.fed).toString()).toBe("mp3 bytes");
    f.stdout.write(audio(1, 0.5));
    f.stdout.write(audio(1, 0));
    await tick();
    expect(t.frameAt(0.5)!.left).toBeGreaterThan(0.3);
    expect(t.frameAt(1.5)!.left).toBe(0);
    expect(t.frameAt(2.5)).toBeNull();
  });

  it("keeps only the last stretch, so a day of radio holds no more than a few minutes", async () => {
    const f = fake();
    const t = createLiveTimeline({ spawnDecoder: f.spawnDecoder, keepS: 2 });
    f.stdout.write(audio(1, 0.5));
    f.stdout.write(audio(3, 0));
    await tick();
    expect(t.frameAt(0.5), "dropped").toBeNull();
    expect(t.frameAt(1.5)).toBeNull();
    expect(t.frameAt(2.5)!.left).toBe(0);
    expect(t.frameAt(3.9)).not.toBeNull();
  });

  it("stopping ends the decoder", () => {
    const f = fake();
    createLiveTimeline({ spawnDecoder: f.spawnDecoder }).stop();
    expect(f.kill).toHaveBeenCalled();
  });

  it("no decoder: no frames, and writes are harmless", () => {
    const t = createLiveTimeline({ spawnDecoder: () => { throw new Error("no mpv"); } });
    t.write(Buffer.from("x"));
    expect(t.frameAt(0)).toBeNull();
  });
});

describe("the stations being sent to a Sonos", () => {
  it("a tap opened for a station gives that station's frames; closing it lets them go", async () => {
    const f = fake();
    const taps = createRadioTaps({ spawnDecoder: f.spawnDecoder });
    const tap = taps.open(8);
    f.stdout.write(audio(1, 0.5));
    await tick();
    expect(taps.frameAt(8, 0.5)).not.toBeNull();
    expect(taps.frameAt(9, 0.5)).toBeNull();
    tap.close();
    expect(f.kill).toHaveBeenCalled();
    expect(taps.frameAt(8, 0.5)).toBeNull();
  });

  it("the Sonos fetching the station again starts its frames again, and the old tap closing then is harmless", async () => {
    const a = fake(); const b = fake();
    const spawn = vi.fn().mockReturnValueOnce({ stdin: a.stdin, stdout: a.stdout, kill: a.kill }).mockReturnValueOnce({ stdin: b.stdin, stdout: b.stdout, kill: b.kill });
    const taps = createRadioTaps({ spawnDecoder: spawn });
    const first = taps.open(8);
    a.stdout.write(audio(1, 0.5));
    const second = taps.open(8);
    expect(a.kill).toHaveBeenCalled();
    b.stdout.write(audio(1, 0));
    await tick();
    first.close();
    expect(taps.frameAt(8, 0.5)!.left).toBe(0);
    second.close();
    expect(taps.frameAt(8, 0.5)).toBeNull();
  });
});
