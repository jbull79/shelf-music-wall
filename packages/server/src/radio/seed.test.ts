import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createStations } from "./stations.js";
import { DEFAULT_STATIONS, seedDefaultStations } from "./seed.js";
import { bbcRmsServiceId } from "../radioprovider/bbcrms.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-seed-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

describe("seedDefaultStations", () => {
  it("seeds the BBC defaults onto an empty shelf", () => {
    const stations = createStations(db);
    expect(seedDefaultStations(stations)).toBe(DEFAULT_STATIONS.length);
    expect(stations.list().map((s) => s.name)).toEqual([
      // Sorted by name (COLLATE NOCASE) in list().
      "BBC Radio 1", "BBC Radio 2", "BBC Radio 3", "BBC Radio 4 Extra", "BBC Radio 6 Music",
    ]);
  });

  it("does nothing when the shelf already has stations", () => {
    const stations = createStations(db);
    stations.keep("manual", {
      ref: null, name: "Mine", genre: null, tags: [], countryCode: null, region: null,
      language: null, homepage: null, logoUrl: null, available: true,
      bearers: [{ kind: "ip", url: "https://ice.example/mine", codec: null, bitrate: null }],
    });
    expect(seedDefaultStations(stations)).toBe(0);
    expect(stations.list()).toHaveLength(1);
  });

  it("is idempotent — a second run never doubles a spine", () => {
    const stations = createStations(db);
    seedDefaultStations(stations);
    // A contrived re-run against the now-non-empty shelf is a no-op; and even keeping the same
    // refs again dedupes on (provider, ref).
    for (const s of DEFAULT_STATIONS) stations.keep("radiobrowser", s, { ref: s.ref });
    expect(stations.list()).toHaveLength(DEFAULT_STATIONS.length);
  });

  it("every default resolves to a known BBC RMS service, so metadata will work", () => {
    for (const s of DEFAULT_STATIONS) {
      expect(bbcRmsServiceId(s)).not.toBeNull();
    }
  });
});
