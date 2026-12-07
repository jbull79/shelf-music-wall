import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCatalogStore } from "../catalog/store.js";
import { createStars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { buildServer, type ServerDeps } from "../index.js";
import type { LibraryProvider } from "../library/types.js";

let dir: string; let db: Database; let app: ReturnType<typeof buildServer>;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-scan-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { await app?.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

/** The scan route lives with the core routes, which need a real catalog underneath. */
const serve = (deps: ServerDeps) => buildServer({ store: createCatalogStore(db), stars: createStars(db), db, ...deps });

/** An index that says "not yet" for `idleBeforeStart` polls after being asked, then scans. */
function scanningLibrary(idleBeforeStart: number) {
  const events: string[] = [];
  let polls = 0;
  let asked = false;
  const library = {
    async startScan() { asked = true; events.push("startScan"); },
    async scanStatus() {
      if (!asked) return { scanning: false, count: null };
      polls++;
      const scanning = polls > idleBeforeStart;
      events.push(scanning ? "scanning" : "not yet");
      return { scanning, count: 10 };
    },
  } as unknown as LibraryProvider;
  return { library, events };
}

describe("POST /api/sync/scan", () => {
  // The owner, 2026-09-30: fixed tags did not show until the next scheduled sync. The sync ran the
  // moment the scan was asked for, before the index had read a single changed file.
  it("syncs only once the scan it asked for has started, through repair (which waits for it to finish)", async () => {
    const { library, events } = scanningLibrary(2);
    const repair = vi.fn(async () => { events.push("repair"); return { recovered: 0, stillMissing: 0, waitedForScan: true, scanStalled: false }; });
    const requestSync = vi.fn(() => { events.push("requestSync"); });
    app = serve({ library, repair, requestSync, scanStartPollMs: 1 });

    const res = await app.inject({ method: "POST", url: "/api/sync/scan" });
    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => expect(repair).toHaveBeenCalledTimes(1));

    expect(requestSync).not.toHaveBeenCalled();
    expect(events.indexOf("scanning")).toBeGreaterThan(-1);
    expect(events.indexOf("repair")).toBeGreaterThan(events.indexOf("scanning"));
  });

  it("still syncs when the index never reports a scan (a tiny library finishes before the first look)", async () => {
    const { library } = scanningLibrary(Number.MAX_SAFE_INTEGER);
    const repair = vi.fn(async () => ({ recovered: 0, stillMissing: 0, waitedForScan: false, scanStalled: false }));
    app = serve({ library, repair, scanStartPollMs: 1, scanStartPolls: 3 });

    await app.inject({ method: "POST", url: "/api/sync/scan" });
    await vi.waitFor(() => expect(repair).toHaveBeenCalledTimes(1));
  });
});
