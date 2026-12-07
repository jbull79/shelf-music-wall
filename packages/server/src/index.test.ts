import { describe, expect, it } from "vitest";
import { buildServer } from "./index.js";
import type { LibraryHealth, LibraryProvider } from "./library/types.js";

describe("health", () => {
  it("reports ok", async () => {
    const app = buildServer();
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
    await app.close();
  });

  function fakeLibrary(health: () => Promise<LibraryHealth>): LibraryProvider {
    return {
      async *listAlbums() {}, getAlbum: async () => { throw new Error("unused"); },
      streamUrl: () => "", artUrl: () => "", fetchArt: async () => Buffer.alloc(0),
      health,
    };
  }

  it("reports the library reachable when it is", async () => {
    const app = buildServer({ library: fakeLibrary(async () => ({ ok: true })) });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ library: { ok: true } });
    await app.close();
  });

  it("still answers 200 when the library is down, but says so in the body", async () => {
    // The wall serves cached content while Navidrome is down -- the container must not
    // be killed for it, so this can never become a non-200 that trips the Docker
    // HEALTHCHECK. The body is where the real status lives.
    const app = buildServer({
      library: fakeLibrary(async () => ({ ok: false, detail: "navidrome ping failed: HTTP 503" })),
    });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.library).toMatchObject({ ok: false });
    expect(body.library.detail).toMatch(/navidrome/i);
    await app.close();
  });

  it("reports when the last sync succeeded", async () => {
    const app = buildServer({
      store: { getSyncState: (key: string) => (key === "last_full_sync" ? "2026-08-30T12:00:00.000Z" : undefined) },
    });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ lastSyncAt: "2026-08-30T12:00:00.000Z" });
    await app.close();
  });

  it("reports lastSyncAt as null before any sync has ever completed", async () => {
    const app = buildServer({ store: { getSyncState: () => undefined } });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.json()).toMatchObject({ lastSyncAt: null });
    await app.close();
  });
});
describe("core route wiring", () => {
  it("does not register catalog routes for a store that cannot serve them", async () => {
    // A health-only store passed alongside stars and db used to satisfy the union and be
    // cast, compiling cleanly and then crashing on the first shelf request. The guard must
    // decline to register the routes instead.
    const healthOnly = { getSyncState: () => undefined };
    const app = buildServer({
      store: healthOnly,
      stars: { set() {}, isStarred: () => false, starredIn: () => new Set<string>(),
               starredAlbumIds: () => new Set<string>() },
      db: {} as never,
    });
    const res = await app.inject({ url: "/api/shelf" });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

