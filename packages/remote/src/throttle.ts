export interface Clock { now(): number; set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

const realClock: Clock = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * A slider drag produces dozens of values a second. This sends the first at once, then at most
 * one per interval, always the newest, and `flush` sends the final value on release.
 */
export function throttleLatest<T>(send: (v: T) => void, intervalMs: number, clock: Clock = realClock) {
  let last = -Infinity;
  let pending: { v: T } | null = null;
  let timer: unknown = null;

  const fire = (): void => {
    timer = null;
    if (!pending) return;
    last = clock.now();
    const { v } = pending; pending = null;
    send(v);
  };

  return {
    push(v: T): void {
      const t = clock.now();
      if (t - last >= intervalMs && timer === null) { last = t; send(v); return; }
      pending = { v };
      if (timer === null) timer = clock.set(fire, Math.max(0, intervalMs - (t - last)));
    },
    flush(v: T): void {
      if (timer !== null) { clock.clear(timer); timer = null; }
      pending = null;
      last = clock.now();
      send(v);
    },
  };
}
