import * as nodeFs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryProvider } from "../library/types.js";
import { buildServer } from "../index.js";
import { createArtCache } from "./cache.js";

// Wraps the real implementation so every route still serves real files; only the
// specific test below overrides statSync's behaviour for one call, to simulate a
// file vanishing between the route's existsSync check and etagFor's stat.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, statSync: vi.fn(actual.statSync) };
});

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "shelf-artr-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const library: LibraryProvider = {
  async *listAlbums() {},
  getAlbum: async () => { throw new Error("unused"); },
  streamUrl: () => "", artUrl: () => "",
  fetchArt: async () =>
    sharp({ create: { width: 600, height: 600, channels: 3, background: { r: 20, g: 90, b: 60 } } })
      .jpeg().toBuffer(),
  health: async () => ({ ok: true }),
};

describe("art routes", () => {
  it("serves a generated spine as a png", async () => {
    const cache = createArtCache({ dir, library });
    await cache.ensure("h1:abc", "cover-1");
    const app = buildServer({ artCache: cache });
    const res = await app.inject({ url: "/api/art/spine/h1:abc/slice/small.png" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.rawPayload.byteLength).toBeGreaterThan(200);
    await app.close();
  });

  it("404s for an unknown theme rather than guessing", async () => {
    const cache = createArtCache({ dir, library });
    await cache.ensure("h1:abc", "cover-1");
    const app = buildServer({ artCache: cache });
    const res = await app.inject({ url: "/api/art/spine/h1:abc/sparkles/small.png" });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("refuses a traversal attempt in the work id", async () => {
    const cache = createArtCache({ dir, library });
    const app = buildServer({ artCache: cache });
    const res = await app.inject({ url: "/api/art/spine/..%2f..%2fetc%2fpasswd/slice/small.png" });
    expect([400, 404]).toContain(res.statusCode);
    await app.close();
  });

  it("honours the weak, list and wildcard forms of if-none-match", async () => {
    const cache = createArtCache({ dir, library });
    await cache.ensure("h1:abc", "cover-1");
    const app = buildServer({ artCache: cache });
    const url = "/api/art/spine/h1:abc/slice/small.png";

    const first = await app.inject({ url });
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();

    // A client may echo the tag weakened, among others, or send a wildcard.
    for (const header of [etag, `W/${etag}`, `"nomatch", ${etag}`, "*"]) {
      const res = await app.inject({ url, headers: { "if-none-match": header } });
      expect(res.statusCode, `if-none-match: ${header}`).toBe(304);
    }

    // A genuinely different tag still gets the body.
    const miss = await app.inject({ url, headers: { "if-none-match": '"something-else"' } });
    expect(miss.statusCode).toBe(200);
    await app.close();
  });

  it("serves the cover jpeg", async () => {
    const cache = createArtCache({ dir, library });
    await cache.ensure("h1:abc", "cover-1");
    const app = buildServer({ artCache: cache });
    const res = await app.inject({ url: "/api/art/cover/h1:abc/small.jpg" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/jpeg");
    await app.close();
  });

  it("sends the long immutable header when the request carries a cache-busting ?v=", async () => {
    const cache = createArtCache({ dir, library });
    await cache.ensure("h1:abc", "cover-1");
    const app = buildServer({ artCache: cache });
    const res = await app.inject({ url: "/api/art/spine/h1:abc/slice/small.png?v=deadbeef" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    await app.close();
  });

  it("sends a short revalidatable cache-control and an etag without a ?v=", async () => {
    const cache = createArtCache({ dir, library });
    await cache.ensure("h1:abc", "cover-1");
    const app = buildServer({ artCache: cache });
    const res = await app.inject({ url: "/api/art/spine/h1:abc/slice/small.png" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).not.toMatch(/immutable/);
    expect(res.headers["cache-control"]).toMatch(/max-age=\d+/);
    expect(res.headers["etag"]).toBeTruthy();
    await app.close();
  });

  it("answers a matching if-none-match with a 304 instead of resending the file", async () => {
    const cache = createArtCache({ dir, library });
    await cache.ensure("h1:abc", "cover-1");
    const app = buildServer({ artCache: cache });
    const first = await app.inject({ url: "/api/art/spine/h1:abc/slice/small.png" });
    const etag = first.headers["etag"] as string;
    expect(etag).toBeTruthy();

    const second = await app.inject({
      url: "/api/art/spine/h1:abc/slice/small.png",
      headers: { "if-none-match": etag },
    });
    expect(second.statusCode).toBe(304);
    expect(second.rawPayload.byteLength).toBe(0);
    await app.close();
  });

  it("returns 404, not 500, when the file vanishes between the existence check and the stat", async () => {
    // art/cache.ts can rm() and regenerate a file mid-request. If that race lands
    // between the route's existsSync check and etagFor's statSync, the old code let
    // statSync throw unhandled, producing a 500. It must degrade to a 404 instead.
    const cache = createArtCache({ dir, library });
    await cache.ensure("h1:abc", "cover-1");
    const app = buildServer({ artCache: cache });

    const statSyncMock = vi.mocked(nodeFs.statSync);
    statSyncMock.mockImplementationOnce(() => {
      throw Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
    });

    const res = await app.inject({ url: "/api/art/spine/h1:abc/slice/small.png" });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("applies the same cache-header rules to the cover route", async () => {
    const cache = createArtCache({ dir, library });
    await cache.ensure("h1:abc", "cover-1");
    const app = buildServer({ artCache: cache });

    const versioned = await app.inject({ url: "/api/art/cover/h1:abc/small.jpg?v=deadbeef" });
    expect(versioned.headers["cache-control"]).toBe("public, max-age=31536000, immutable");

    const bare = await app.inject({ url: "/api/art/cover/h1:abc/small.jpg" });
    expect(bare.headers["cache-control"]).not.toMatch(/immutable/);
    const etag = bare.headers["etag"] as string;
    expect(etag).toBeTruthy();

    const revalidated = await app.inject({
      url: "/api/art/cover/h1:abc/small.jpg",
      headers: { "if-none-match": etag },
    });
    expect(revalidated.statusCode).toBe(304);
    await app.close();
  });
});
