import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createCatalogStore } from "../catalog/store.js";
import { createStars } from "../collection/stars.js";
import { createSources } from "../storage/sources.js";
import { buildServer } from "../index.js";

let dir: string; let db: Database; let app: ReturnType<typeof buildServer>;
beforeEach(async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  dir = await mkdtemp(join(tmpdir(), "shelf-deg-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  const store = createCatalogStore(db);
  createSources(db).addSmb({ label: "NAS", host: "h", share: "m", user: "u" }); // id 2
  store.upsertAlbum({
    workId: "h1:local", albumArtist: "A", title: "Local Album", year: 2020, trackCount: 1,
    durationS: 100, upstreamId: "u1", artHash: null, sourceId: 1, missingSince: null,
  });
  store.upsertAlbum({
    workId: "h1:nas", albumArtist: "B", title: "NAS Album", year: 2020, trackCount: 1,
    durationS: 100, upstreamId: "u2", artHash: null, sourceId: 2, missingSince: null,
  });
});
afterEach(async () => { await app?.close(); db.close(); const { rm } = await import("node:fs/promises"); await rm(dir, { recursive: true, force: true }); });

describe("degraded — an offline source's albums", () => {
  it("marks albums whose source is offline as degraded, and leaves others alone", async () => {
    // Source 2 (the NAS) is offline; source 1 (local) is fine.
    app = buildServer({ store: createCatalogStore(db), stars: createStars(db), db, offlineSourceIds: () => [2] });
    const albums = (await app.inject({ url: "/api/shelf" })).json().albums;
    const nas = albums.find((a: { workId: string }) => a.workId === "h1:nas");
    const local = albums.find((a: { workId: string }) => a.workId === "h1:local");
    expect(nas.degraded).toBe(true);
    expect(local.degraded).toBe(false);
    // Degraded is not "missing" -- the file is not gone, its source is temporarily off.
    expect(nas.missing).toBe(false);

    // And the visible grid greys it: /api/shelves/albums marks it unavailable so the spine dims.
    const gridItems = (await app.inject({ url: "/api/shelves/albums" })).json().items;
    const gridNas = gridItems.find((x: { id: string }) => x.id === "h1:nas");
    const gridLocal = gridItems.find((x: { id: string }) => x.id === "h1:local");
    expect(gridNas.unavailable).toBe(true);
    expect(gridLocal.unavailable).toBe(false);
  });

  it("marks nothing degraded when no source is offline", async () => {
    app = buildServer({ store: createCatalogStore(db), stars: createStars(db), db, offlineSourceIds: () => [] });
    const albums = (await app.inject({ url: "/api/shelf" })).json().albums;
    expect(albums.every((a: { degraded: boolean }) => a.degraded === false)).toBe(true);
  });

  it("defaults to nothing degraded when source state is not wired", async () => {
    app = buildServer({ store: createCatalogStore(db), stars: createStars(db), db });
    const albums = (await app.inject({ url: "/api/shelf" })).json().albums;
    expect(albums.every((a: { degraded: boolean }) => a.degraded === false)).toBe(true);
  });
});
