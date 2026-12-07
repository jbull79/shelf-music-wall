import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createStations } from "./stations.js";
import { checkStations, createBearerProbe, healStation, type BearerProbe } from "./healthcheck.js";
import type { Station, StationProvider } from "../radioprovider/types.js";

let dir: string;
let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-health-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const station = (over: Partial<Station> & { url: string; ref: string | null }): Station => ({
  ref: over.ref ?? "x", name: "S", genre: null, tags: [], countryCode: null, region: null,
  language: null, homepage: null, logoUrl: null, available: true,
  bearers: [{ kind: "ip", url: over.url, codec: null, bitrate: null }],
});

/** A provider whose byId hands back a fixed fresh station, and records the refs it was asked for. */
const fakeProvider = (fresh: Station | null): StationProvider & { asked: string[] } => {
  const asked: string[] = [];
  return {
    name: "radiobrowser",
    asked,
    async search() { return []; },
    async byId(ref) { asked.push(ref); return fresh; },
    async nowPlaying() { return null; },
  };
};

describe("checkStations", () => {
  it("leaves a healthy station untouched and never asks the directory", async () => {
    const stations = createStations(db);
    stations.keep("radiobrowser", station({ url: "https://ok.example/s", ref: "r1" }), { ref: "r1" });
    const provider = fakeProvider(null);
    const probe: BearerProbe = async () => true;

    const res = await checkStations({ stations, providers: { radiobrowser: provider }, probe });

    expect(res).toEqual({ checked: 1, repaired: 0, failed: 0 });
    expect(provider.asked).toEqual([]);
  });

  it("re-resolves a broken station from the directory and stores the fresh bearer", async () => {
    const stations = createStations(db);
    const kept = stations.keep("radiobrowser", station({ url: "http://dead.example/old", ref: "r2" }), { ref: "r2" });
    const provider = fakeProvider(station({ url: "https://live.example/new", ref: "r2" }));
    // The old URL is broken; the freshly-resolved one is fine.
    const probe: BearerProbe = async (url) => url.startsWith("https://live");

    const res = await checkStations({ stations, providers: { radiobrowser: provider }, probe });

    expect(res).toEqual({ checked: 1, repaired: 1, failed: 0 });
    expect(provider.asked).toEqual(["r2"]);
    expect(stations.get(kept.id)!.bearers[0]!.url).toBe("https://live.example/new");
  });

  it("reports failure and keeps the old bearer when even the fresh URL is dead", async () => {
    const stations = createStations(db);
    const kept = stations.keep("radiobrowser", station({ url: "http://dead.example/old", ref: "r3" }), { ref: "r3" });
    const provider = fakeProvider(station({ url: "http://also-dead.example/new", ref: "r3" }));
    const probe: BearerProbe = async () => false;

    const res = await checkStations({ stations, providers: { radiobrowser: provider }, probe });

    expect(res).toEqual({ checked: 1, repaired: 0, failed: 1 });
    expect(stations.get(kept.id)!.bearers[0]!.url).toBe("http://dead.example/old");
  });

  it("cannot repair a hand-typed station with no directory ref", async () => {
    const stations = createStations(db);
    stations.keep("manual", station({ url: "http://dead.example/old", ref: null }), { ref: null });
    const provider = fakeProvider(station({ url: "https://live.example/new", ref: "x" }));
    const probe: BearerProbe = async () => false;

    const res = await checkStations({ stations, providers: { manual: provider }, probe });

    expect(res).toEqual({ checked: 1, repaired: 0, failed: 1 });
    expect(provider.asked).toEqual([]);
  });
});

describe("healStation", () => {
  it("re-resolves and returns true when the station's bearer is dead", async () => {
    const stations = createStations(db);
    const kept = stations.keep("radiobrowser", station({ url: "http://dead.example/old", ref: "h1" }), { ref: "h1" });
    const provider = fakeProvider(station({ url: "https://live.example/new", ref: "h1" }));
    const probe: BearerProbe = async (url) => url.startsWith("https://live");

    const healed = await healStation({ stations, providers: { radiobrowser: provider }, probe, id: kept.id });

    expect(healed).toBe(true);
    expect(stations.get(kept.id)!.bearers[0]!.url).toBe("https://live.example/new");
  });

  it("returns false and touches nothing when the station still plays (a transient error)", async () => {
    const stations = createStations(db);
    const kept = stations.keep("radiobrowser", station({ url: "https://ok.example/s", ref: "h2" }), { ref: "h2" });
    const provider = fakeProvider(station({ url: "https://other.example/x", ref: "h2" }));
    const probe: BearerProbe = async () => true;

    expect(await healStation({ stations, providers: { radiobrowser: provider }, probe, id: kept.id })).toBe(false);
    expect(provider.asked).toEqual([]);
    expect(stations.get(kept.id)!.bearers[0]!.url).toBe("https://ok.example/s");
  });

  it("returns false for an unknown id", async () => {
    const stations = createStations(db);
    const provider = fakeProvider(null);
    expect(await healStation({ stations, providers: { radiobrowser: provider }, probe: async () => false, id: 999 })).toBe(false);
  });
});

describe("createBearerProbe", () => {
  it("passes a 2xx and fails a redirect as if it were dead", async () => {
    const fetchImpl = vi.fn(async (_url, init?: RequestInit) => {
      const url = String(_url);
      const status = url.includes("moved") ? 301 : url.includes("gone") ? 404 : 200;
      return new Response(null, { status }) as Response;
    }) as unknown as typeof fetch;
    const probe = createBearerProbe(fetchImpl);

    expect(await probe("https://ok.example/s")).toBe(true);
    expect(await probe("https://moved.example/s")).toBe(false);
    expect(await probe("https://gone.example/s")).toBe(false);
  });

  it("treats a network error or timeout as broken", async () => {
    const fetchImpl = (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
    expect(await createBearerProbe(fetchImpl)("https://nope.example/s")).toBe(false);
  });
});
