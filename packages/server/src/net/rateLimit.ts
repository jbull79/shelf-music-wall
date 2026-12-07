/**
 * Serialises calls so no two start closer together than `minIntervalMs`.
 *
 * MusicBrainz asks for at most one request per second and blocks clients that ignore it. We
 * go slower than asked -- one every two seconds -- because nothing here is urgent: a library
 * of 400 albums is a quarter of an hour either way, and being a nuisance to a free service
 * that thousands of people depend on to save ourselves seven minutes is a bad trade.
 *
 * The clock is injectable so tests can drive it without sleeping. A test that really waits
 * two seconds per request is a test nobody will run.
 */
export function createRateLimiter(opts: {
  minIntervalMs: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}) {
  const now = opts.now ?? (() => Date.now());
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));

  let lastStart = Number.NEGATIVE_INFINITY;
  let queued = 0;
  // The tail of the queue: each waiter chains off the one before it, so slots are handed out
  // strictly in the order they were asked for. A pool of independent timers would not.
  let chain: Promise<void> = Promise.resolve();
  let stopped = false;
  const timers = new Set<unknown>();

  const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (ms <= 0) { resolve(); return; }
      const handle = setTimer(() => { timers.delete(handle); resolve(); }, ms);
      timers.add(handle);
    });

  return {
    /** Resolves when it is this caller's turn. Rejects if the limiter has been stopped. */
    async take(): Promise<void> {
      if (stopped) throw new Error("rate limiter stopped");
      queued++;
      const mine = chain.then(async () => {
        const due = lastStart + opts.minIntervalMs;
        await wait(due - now());
        lastStart = now();
      });
      // Every later caller waits behind this one whether it succeeded or not, so one failure
      // cannot let the whole queue through at once.
      chain = mine.catch(() => {});
      try {
        await mine;
      } finally {
        queued--;
      }
      if (stopped) throw new Error("rate limiter stopped");
    },

    pending(): number { return queued; },

    /**
     * Abandons anything still waiting and clears its timers. Called when the job is
     * cancelled, so a queue of 400 albums does not go on ticking after someone stops it.
     */
    stop(): void {
      stopped = true;
      for (const handle of timers) clearTimer(handle);
      timers.clear();
    },
  };
}
