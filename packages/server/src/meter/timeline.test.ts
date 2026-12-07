import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { decodeTimeline } from "./timeline.js";

const RATE = 48_000;
/** `seconds` of stereo float32 at 48 kHz: a 1 kHz sine of `amp`, or silence. */
function audio(seconds: number, amp: number): Buffer {
  const n = Math.round(seconds * RATE);
  const f = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { const v = amp * Math.sin((2 * Math.PI * 1000 * i) / RATE); f[i * 2] = v; f[i * 2 + 1] = v / 2; }
  return Buffer.from(f.buffer);
}

function fake() {
  const stdout = new PassThrough();
  const kill = vi.fn();
  const spawnDecoder = vi.fn(() => ({ stdout, kill }));
  return { stdout, kill, spawnDecoder };
}

describe("a song's meter frames, worked out ahead from its file", () => {
  it("asks the decoder for the song it was given", () => {
    const f = fake();
    decodeTimeline("http://127.0.0.1:8080/api/stream/x", { spawnDecoder: f.spawnDecoder });
    expect(f.spawnDecoder).toHaveBeenCalledWith("http://127.0.0.1:8080/api/stream/x");
  });

  it("gives the frame for a moment in the song: loud where the song is loud, quiet where it is quiet", async () => {
    const f = fake();
    const t = decodeTimeline("u", { spawnDecoder: f.spawnDecoder });
    f.stdout.write(audio(1, 0.5));
    f.stdout.end(audio(1, 0));
    await new Promise((r) => setImmediate(r));
    expect(t.frameAt(0.5)!.left).toBeCloseTo(0.5 / Math.SQRT2, 2);
    expect(t.frameAt(0.5)!.right).toBeCloseTo(0.25 / Math.SQRT2, 2);
    expect(t.frameAt(0.5)!.bands).toHaveLength(48);
    expect(t.frameAt(1.5)!.left).toBe(0);
    expect(Math.max(...t.frameAt(1.5)!.bands)).toBe(0);
    expect(t.done).toBe(true);
  });

  it("has nothing for a moment not decoded yet, or before the start", async () => {
    const f = fake();
    const t = decodeTimeline("u", { spawnDecoder: f.spawnDecoder });
    f.stdout.write(audio(0.5, 0.5));
    await new Promise((r) => setImmediate(r));
    expect(t.frameAt(0.2)).not.toBeNull();
    expect(t.frameAt(3)).toBeNull();
    expect(t.frameAt(-0.1)).toBeNull();
    expect(t.done).toBe(false);
  });

  it("joins audio that arrives in pieces that are not whole frames", async () => {
    const f = fake();
    const t = decodeTimeline("u", { spawnDecoder: f.spawnDecoder });
    const all = audio(1, 0.5);
    for (let i = 0; i < all.length; i += 1003) f.stdout.write(all.subarray(i, i + 1003));
    f.stdout.end();
    await new Promise((r) => setImmediate(r));
    expect(t.frameAt(0.99)!.left).toBeCloseTo(0.5 / Math.SQRT2, 2);
  });

  // A web address that turns out to be an endless stream must not grow without end.
  it("stops the decoder at its limit, keeping what it has", async () => {
    const f = fake();
    const t = decodeTimeline("u", { spawnDecoder: f.spawnDecoder, maxSeconds: 1 });
    f.stdout.write(audio(1.5, 0.5));
    await new Promise((r) => setImmediate(r));
    expect(f.kill).toHaveBeenCalled();
    expect(t.done).toBe(true);
    expect(t.frameAt(0.9)).not.toBeNull();
    expect(t.frameAt(1.2)).toBeNull();
  });

  it("stops the decoder when let go", () => {
    const f = fake();
    decodeTimeline("u", { spawnDecoder: f.spawnDecoder }).stop();
    expect(f.kill).toHaveBeenCalled();
  });

  it("a decoder that cannot start leaves an empty timeline, not a crash", () => {
    const t = decodeTimeline("u", { spawnDecoder: () => { throw new Error("ENOENT"); } });
    expect(t.frameAt(0)).toBeNull();
    expect(t.done).toBe(true);
  });
});
