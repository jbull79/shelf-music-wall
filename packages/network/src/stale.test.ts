import { expect, it, vi } from "vitest";
import { watchStale } from "./stale.js";
import type { Tailscaled, TsStatus } from "./types.js";

const fake = (answers: (TsStatus | Error)[]): Tailscaled => ({
  status: async () => { const a = answers.shift() ?? new Error("ENOENT"); if (a instanceof Error) throw a; return a; },
  setRunning: async () => {}, loginInteractive: async () => {}, logout: async () => {},
});

it("says the socket went stale after it had answered and then failed N times in a row (review 3)", async () => {
  const onStale = vi.fn();
  const ok: TsStatus = { BackendState: "Running" };
  const ts = watchStale(fake([ok, new Error("ENOENT"), new Error("ENOENT"), ok, new Error("ENOENT"), new Error("ENOENT"), new Error("ENOENT")]), { after: 3, onStale });
  for (let i = 0; i < 7; i++) await ts.status().catch(() => undefined);
  expect(onStale).toHaveBeenCalledTimes(1);
});

it("never says so for a tailscaled that was never there (not installed: no restart loop)", async () => {
  const onStale = vi.fn();
  const ts = watchStale(fake([]), { after: 3, onStale });
  for (let i = 0; i < 20; i++) await ts.status().catch(() => undefined);
  expect(onStale).not.toHaveBeenCalled();
});

it("passes answers and errors through unchanged", async () => {
  const ts = watchStale(fake([{ BackendState: "Stopped" }, new Error("boom")]), { after: 3, onStale: () => {} });
  expect((await ts.status()).BackendState).toBe("Stopped");
  await expect(ts.status()).rejects.toThrow("boom");
});
