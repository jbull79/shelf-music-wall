import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReadiness } from "../readiness.js";
import { warmup } from "./warmup.js";

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, "log").mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const never = (): Promise<never> => new Promise(() => {});

function deps(over: Partial<Parameters<typeof warmup>[0]> = {}) {
  const readiness = createReadiness();
  return {
    readiness,
    args: {
      minMs: 0, maxMs: 45_000, readiness,
      library: { health: async () => ({ ok: true }) } as never,
      reconnectShares: async () => {},
      maybeScan: async () => {},
      sync: async () => {},
      firstCatalogSettled: Promise.resolve(),
      startSpeakers: async () => {},
      ...over,
    },
  };
}

describe("warm-up", () => {
  it("reveals as soon as everything has answered, no sooner than the floor", async () => {
    const { readiness, args } = deps({ minMs: 20_000 });
    const done = warmup(args);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(readiness.snapshot().ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(readiness.snapshot().ready).toBe(true);
  });

  // shelf, 2026-09-27: a dropped NAS held the startup screen for three minutes against 45s.
  it("never holds the wall past the ceiling, whichever step hangs", async () => {
    for (const hang of ["reconnectShares", "maybeScan", "health", "sync"] as const) {
      const { readiness, args } = deps({
        ...(hang === "reconnectShares" ? { reconnectShares: never } : {}),
        ...(hang === "maybeScan" ? { maybeScan: never } : {}),
        ...(hang === "health" ? { library: { health: never } as never } : {}),
        ...(hang === "sync" ? { firstCatalogSettled: never() } : {}),
      });
      const done = warmup(args);
      await vi.advanceTimersByTimeAsync(45_000 + 5_000 + 100);
      await done;
      expect(readiness.snapshot().ready, `hung in ${hang}`).toBe(true);
    }
  });

  it("gives speakers a short grace even after a late boot, then goes on without them", async () => {
    const { readiness, args } = deps({ maybeScan: never, startSpeakers: never });
    const done = warmup(args);
    await vi.advanceTimersByTimeAsync(45_000 + 4_000);
    expect(readiness.snapshot().ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(readiness.snapshot().ready).toBe(true);
  });
});
