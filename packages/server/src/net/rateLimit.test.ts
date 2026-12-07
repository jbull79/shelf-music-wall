import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRateLimiter } from "./rateLimit.js";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** Drives the fake clock and its timers together, the way real time moves. */
const advance = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

const limiter = () => createRateLimiter({ minIntervalMs: 2000, now: () => Date.now() });

describe("rate limiter", () => {
  it("lets the first caller straight through", async () => {
    const r = limiter();
    let done = false;
    void r.take().then(() => { done = true; });
    await advance(0);
    expect(done).toBe(true);
  });

  it("holds the second caller for the full interval", async () => {
    const r = limiter();
    await r.take();

    let done = false;
    void r.take().then(() => { done = true; });

    await advance(1999);
    expect(done).toBe(false);
    await advance(1);
    expect(done).toBe(true);
  });

  // The point of the whole thing: a burst must come out spaced, not all at once.
  it("serialises a burst in the order it was asked for", async () => {
    const r = limiter();
    const order: number[] = [];
    for (let i = 0; i < 4; i++) void r.take().then(() => order.push(i));

    await advance(0);
    expect(order).toEqual([0]);
    await advance(2000);
    expect(order).toEqual([0, 1]);
    await advance(4000);
    expect(order).toEqual([0, 1, 2, 3]);
  });

  it("reports how many are still waiting", async () => {
    const r = limiter();
    for (let i = 0; i < 3; i++) void r.take();
    await advance(0);
    expect(r.pending()).toBe(2);
    await advance(4000);
    expect(r.pending()).toBe(0);
  });

  it("does not make a caller wait when the interval has already passed", async () => {
    const r = limiter();
    await r.take();
    await advance(5000);

    let done = false;
    void r.take().then(() => { done = true; });
    await advance(0);
    expect(done).toBe(true);
  });

  // 400 albums queued behind a job someone has just cancelled must not go on ticking.
  it("abandons what is queued when stopped, and leaves no timer behind", async () => {
    const r = limiter();
    await r.take();
    const rejected: string[] = [];
    void r.take().catch((e: Error) => rejected.push(e.message));

    r.stop();
    await advance(10_000);

    expect(rejected).toEqual(["rate limiter stopped"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refuses a new caller once stopped", async () => {
    const r = limiter();
    r.stop();
    await expect(r.take()).rejects.toThrow("rate limiter stopped");
  });
});
