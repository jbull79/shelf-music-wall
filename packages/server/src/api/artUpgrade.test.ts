import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createArtCache } from "../art/cache.js";
import { createCatalogStore } from "../catalog/store.js";
import { migrate, openDb, type Database } from "../db/index.js";
import type { LibraryProvider } from "../library/types.js";
import { trustedAlbums } from "../catalog/trust.js";
import { registerArtUpgradeRoutes } from "./artUpgrade.js";

let dir: string; let db: Database; let app: FastifyInstance;
let store: ReturnType<typeof createCatalogStore>;

const library: LibraryProvider = {
  async *listAlbums() {}, getAlbum: async () => { throw new Error("unused"); },
  streamUrl: () => "", artUrl: () => "", fetchArt: async () => Buffer.alloc(0), health: async () => ({ ok: true }),
};

function seed(workId: string, title: string, artPx: number | null, artHash: string | null = "h"): void {
  store.upsertAlbum({ workId, albumArtist: "Various", title, year: null, trackCount: 21, durationS: 0,
    upstreamId: null, artHash, sourceId: 1, missingSince: null });
  store.setArtPx(workId, artPx);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-artapi-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  store = createCatalogStore(db);
  app = Fastify();
  registerArtUpgradeRoutes(app, {
    store, artCache: createArtCache({ dir: join(dir, "art"), library }),
    provider: { name: "none", findCandidates: async () => [], fetchArt: async () => null },
    trusted: () => trustedAlbums(db),
  });
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

describe("GET /api/art/pending", () => {
  it("lists albums with no art first, then small ones, with the lookup each will use", async () => {
    seed("h1:small", "Now That's What I Call Music 55 - CD 2", 300);
    seed("h1:none", "Early Elvis (Disc 1)", null, null);
    seed("h1:big", "Big", 1200);
    // Keep locks a cover out only once it is 900 px or more (the owner, 2026-10-21): a kept 100 px one
    // is still to find, a kept 1000 px one is not
    // ... and a reverted one (the library's own put back) is never looked up again, any size
    seed("h1:kept-small", "Kept small", 100); store.setArtSource("h1:kept-small", "remote:itunes:x", "2026-10-01"); store.setArtLocked("h1:kept-small", true);
    seed("h1:kept-big", "Kept big", 1000); store.setArtSource("h1:kept-big", "remote:itunes:y", "2026-10-01"); store.setArtLocked("h1:kept-big", true);
    seed("h1:reverted", "Reverted", 100); store.setArtSource("h1:reverted", "library", null); store.setArtLocked("h1:reverted", true);
    const res = await app.inject({ url: "/api/art/pending?wantPx=900" });
    expect(res.statusCode).toBe(200);
    const albums = res.json().albums as { workId: string; lookup: unknown; auto: unknown }[];
    expect(albums.map((a) => a.workId)).toEqual(["h1:none", "h1:kept-small", "h1:small"]);
    expect(albums[2]).toMatchObject({
      lookup: { artist: "Various Artists", title: "Now That's What I Call Music 55", disc: 2 },
      auto: { artist: true, title: true, disc: true },
    });
  });
});

/** Make an album trusted: a release id, recording ids, and its own folder. */
function trust(workId: string): void {
  db.prepare("UPDATE albums SET mbid = '6d5e3f1a-0b2c-4d3e-8f9a-1b2c3d4e5f60' WHERE work_id = ?").run(workId);
  store.upsertTrack({ workId: `${workId}-t`, albumWorkId: workId, title: "Song", artist: "Various", disc: 1, track: 1, durationS: 0,
    upstreamId: `${workId}-f`, missingSince: null, mbid: "00000000-0000-4000-8000-000000000001", path: `/music/${workId}/01.flac` });
}

describe("trusted albums", () => {
  it("pending leaves trusted albums out and the upgrade state counts them", async () => {
    seed("h1:small", "Small", 300);
    seed("h1:tidy", "Tidy", 300);
    trust("h1:tidy");
    const pending = (await app.inject({ url: "/api/art/pending?wantPx=900" })).json().albums as { workId: string }[];
    expect(pending.map((a) => a.workId)).toEqual(["h1:small"]);
    const state = (await app.inject({ url: "/api/art/upgrade" })).json();
    expect(state.library.trusted).toBe(1);
  });
});

describe("PUT /api/art/lookup/:workId", () => {
  it("stores an override and reports it as the person's", async () => {
    seed("h1:a", "2000  -  Live in Philadelphia 2000", 300);
    const res = await app.inject({ method: "PUT", url: "/api/art/lookup/h1:a",
      payload: { artist: null, title: "Live in Philadelphia", disc: null } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ lookup: { title: "Live in Philadelphia" }, auto: { title: false, artist: true } });
    expect(store.getAlbum("h1:a")?.artLookupTitle).toBe("Live in Philadelphia");
  });

  it("treats blank fields as automatic, and all-null as a reset", async () => {
    seed("h1:a", "X", 300);
    store.setArtLookup("h1:a", { artist: "Y", title: "Z", disc: 2 });
    await app.inject({ method: "PUT", url: "/api/art/lookup/h1:a", payload: { artist: "  ", title: null, disc: null } });
    expect(store.getAlbum("h1:a")).toMatchObject({ artLookupArtist: null, artLookupTitle: null, artLookupDisc: null });
  });

  it("400s bad values and 404s an unknown album", async () => {
    seed("h1:a", "X", 300);
    const put = (payload: unknown, id = "h1:a") => app.inject({ method: "PUT", url: `/api/art/lookup/${id}`, payload: payload as object });
    expect((await put({ artist: null, title: null, disc: 0 })).statusCode).toBe(400);
    expect((await put({ artist: null, title: null, disc: 21 })).statusCode).toBe(400);
    expect((await put({ artist: "x".repeat(201), title: null, disc: null })).statusCode).toBe(400);
    expect((await put({ artist: null, title: null, disc: null }, "h1:nope")).statusCode).toBe(404);
  });
});

describe("GET /api/art/upgraded", () => {
  it("says what each replacement was matched as", async () => {
    seed("h1:a", "X", 1200);
    store.setArtSource("h1:a", "remote:musicbrainz:mb", "2026-09-24T00:00:00Z");
    store.setArtMatchedAs("h1:a", "Various Artists — X");
    const res = await app.inject({ url: "/api/art/upgraded" });
    expect(res.json().albums[0].matchedAs).toBe("Various Artists — X");
  });
});

describe("POST /api/art/upgrade", () => {
  // The dry run and the try-a-few limit went with their Settings buttons (2026-09-26): the process
  // is proven, and a run either replaces what it is sure of or leaves it alone.
  it("no longer takes a dry run or a limit", async () => {
    for (const extra of [{ dryRun: true }, { limit: 10 }]) {
      const res = await app.inject({ method: "POST", url: "/api/art/upgrade", payload: { wantPx: 900, ...extra } });
      expect(res.statusCode).toBe(400);
    }
  });
});
