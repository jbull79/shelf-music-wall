import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createProber } from "./prober.js";
import { createSources, type Source } from "./sources.js";

let dir: string; let db: Database;
let sources: ReturnType<typeof createSources>;
let clock = 0;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-probe-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  sources = createSources(db);
  clock = 1_000_000;
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const build = (probe: (s: Source) => Promise<{ ok: boolean; error?: string }>, grace = 120_000) =>
  createProber({ sources, probe, now: () => clock, offlineGraceMs: grace });

const stateOf = (id: number) => sources.get(id)!.state;

describe("the prober", () => {
  it("calls a source that answers connected", async () => {
    const nas = sources.addSmb({ label: "NAS", host: "h", share: "s", user: "u" });
    await build(async () => ({ ok: true })).tick();
    expect(stateOf(nas.id)).toBe("connected");
  });

  // One failed probe is almost always a blip. Calling it offline would make the wall cry wolf.
  it("calls a single failure degraded, not offline", async () => {
    const nas = sources.addSmb({ label: "NAS", host: "h", share: "s", user: "u" });
    await build(async () => ({ ok: false, error: "timed out" })).tick();
    expect(stateOf(nas.id)).toBe("degraded");
    expect(sources.get(nas.id)!.lastError).toBe("timed out");
  });

  it("moves to reconnecting once it is clearly not a blip", async () => {
    const nas = sources.addSmb({ label: "NAS", host: "h", share: "s", user: "u" });
    const prober = build(async () => ({ ok: false }));
    await prober.tick();
    await prober.tick();
    expect(stateOf(nas.id)).toBe("reconnecting");
  });

  it("calls it offline once it has been failing long enough to tell someone", async () => {
    const nas = sources.addSmb({ label: "NAS", host: "h", share: "s", user: "u" });
    const prober = build(async () => ({ ok: false }));
    await prober.tick();
    clock += 130_000;
    await prober.tick();
    expect(stateOf(nas.id)).toBe("offline");
  });

  it("recovers straight to connected, without walking back through the states", async () => {
    const nas = sources.addSmb({ label: "NAS", host: "h", share: "s", user: "u" });
    let up = false;
    const prober = build(async () => ({ ok: up }));
    await prober.tick();
    await prober.tick();
    expect(stateOf(nas.id)).toBe("reconnecting");

    up = true;
    await prober.tick();
    expect(stateOf(nas.id)).toBe("connected");
    expect(sources.get(nas.id)!.lastOkAt).not.toBeNull();
  });

  // This is the whole point. When the share dropped, the library looked exactly like a
  // library whose music had been deleted.
  it("stops a failing source licensing the sync to mark anything missing", async () => {
    const nas = sources.addSmb({ label: "NAS", host: "h", share: "s", user: "u" });
    const prober = build(async () => ({ ok: true }));
    await prober.tick();
    expect(sources.connectedIds()).toContain(nas.id);

    const failing = build(async () => ({ ok: false, error: "host unreachable" }));
    await failing.tick();
    expect(sources.connectedIds()).not.toContain(nas.id);
  });

  it("treats a probe that throws as a failure rather than falling over", async () => {
    const nas = sources.addSmb({ label: "NAS", host: "h", share: "s", user: "u" });
    await build(async () => { throw new Error("ENOENT"); }).tick();
    expect(stateOf(nas.id)).toBe("degraded");
    expect(sources.get(nas.id)!.lastError).toBe("ENOENT");
  });

  it("leaves a disabled source alone", async () => {
    const nas = sources.addSmb({ label: "NAS", host: "h", share: "s", user: "u" });
    sources.setEnabled(nas.id, false);
    const probe = vi.fn(async () => ({ ok: true }));

    await build(probe).tick();

    // The local source is still probed; the disabled share is not.
    const probed = probe.mock.calls.map(([s]) => (s as Source).id);
    expect(probed).toContain(1);
    expect(probed).not.toContain(nas.id);
  });

  // A NAS switched off for the night should not be hammered every few seconds all night.
  it("backs off further the longer a source keeps failing", async () => {
    const nas = sources.addSmb({ label: "NAS", host: "h", share: "s", user: "u" });
    const prober = build(async () => ({ ok: false }));

    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      await prober.tick();
      delays.push(prober.nextDelayMs(nas.id));
    }

    expect(delays[0]!).toBeLessThan(delays[1]!);
    expect(delays[1]!).toBeLessThan(delays[2]!);
    // And it stops widening rather than growing without limit.
    expect(delays[4]).toBe(delays[3]);
  });

  it("goes back to the short interval as soon as it recovers", async () => {
    const nas = sources.addSmb({ label: "NAS", host: "h", share: "s", user: "u" });
    let up = false;
    const prober = build(async () => ({ ok: up }));
    await prober.tick();
    await prober.tick();
    const whileFailing = prober.nextDelayMs(nas.id);

    up = true;
    await prober.tick();
    expect(prober.nextDelayMs(nas.id)).toBeLessThan(whileFailing);
  });
});
