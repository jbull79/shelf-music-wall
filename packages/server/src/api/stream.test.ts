import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCatalogStore } from "../catalog/store.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { buildServer } from "../index.js";
import { registerMediaRoute } from "./player.js";
import type { LibraryProvider } from "../library/types.js";
import { createMediaSessions, type MediaSessions } from "../player/mediaSessions.js";

let dir: string; let db: Database; let app: FastifyInstance;

const SECRET = "http://nd:4533/rest/stream.view?u=admin&t=deadbeef&s=abc123&id=u-track";

// The stub fetch is passed to buildServer separately as `fetchImpl`; the provider only
// has to hand back the credential-bearing upstream URL the route must not leak.
const library: LibraryProvider = {
  async *listAlbums() {}, getAlbum: async () => { throw new Error("unused"); },
  streamUrl: () => SECRET, artUrl: () => "",
  fetchArt: async () => Buffer.alloc(0), health: async () => ({ ok: true }),
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-stream-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  const store = createCatalogStore(db);
  store.upsertAlbum({
    workId: "h1:alb", albumArtist: "R", title: "A", year: 2007, trackCount: 1,
    durationS: 200, upstreamId: "u1", artHash: null, sourceId: 1, missingSince: null,
  });
  store.upsertTrack({
    workId: "h1:tr0", albumWorkId: "h1:alb", title: "T", artist: "R", disc: 1, track: 1,
    durationS: 200, upstreamId: "u-track", missingSince: null,
  });
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

describe("GET /api/stream/:workId", () => {
  it("proxies the audio body without exposing the upstream URL", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(Buffer.from("AUDIODATA"), {
        status: 200, headers: { "content-type": "audio/mpeg", "content-length": "9" },
      })) as unknown as typeof fetch;

    app = buildServer({ store: createCatalogStore(db), db, library, fetchImpl });
    const res = await app.inject({ url: "/api/stream/h1:tr0" });

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("audio/mpeg");
    expect(res.body).toBe("AUDIODATA");
    expect(res.body).not.toContain("deadbeef");
    expect(JSON.stringify(res.headers)).not.toContain("deadbeef");
  });

  it("passes a Range header upstream so seeking works", async () => {
    const seen: (string | undefined)[] = [];
    const fetchImpl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("range") ?? undefined);
      return new Response(Buffer.from("PART"), { status: 206, headers: { "content-type": "audio/mpeg" } });
    }) as unknown as typeof fetch;

    app = buildServer({ store: createCatalogStore(db), db, library, fetchImpl });
    const res = await app.inject({ url: "/api/stream/h1:tr0", headers: { range: "bytes=100-" } });

    expect(res.statusCode).toBe(206);
    expect(seen[0]).toBe("bytes=100-");
  });

  it("404s for an unknown track", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    app = buildServer({ store: createCatalogStore(db), db, library, fetchImpl });
    expect((await app.inject({ url: "/api/stream/h1:nope" })).statusCode).toBe(404);
  });

  it("502s when upstream is unreachable rather than hanging", async () => {
    const fetchImpl = vi.fn(async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
    app = buildServer({ store: createCatalogStore(db), db, library, fetchImpl });
    expect((await app.inject({ url: "/api/stream/h1:tr0" })).statusCode).toBe(502);
  });
});

// The media route is registered on its own (registerMediaRoute) because it lives on the LAN-facing
// companion surface, not the kiosk: the kiosk binds loopback on the Pi (P8 Phase 2, Task 61).
describe("GET /media/:token/:workId — the surface a Sonos can reach (registerMediaRoute)", () => {
  const audio = () => vi.fn(async () => new Response("AUDIO", {
    status: 200, headers: { "content-type": "audio/mpeg" },
  }));

  const start = (sessions: MediaSessions, fetchImpl: typeof fetch) => {
    const f = Fastify({ logger: false });
    registerMediaRoute(f, { store: createCatalogStore(db), db, library, fetchImpl, mediaSessions: sessions });
    app = f;
    return app;
  };

  it("serves a track the session's queue contains", async () => {
    const sessions = createMediaSessions();
    const token = sessions.open(["h1:tr0"]);
    start(sessions, audio() as unknown as typeof fetch);

    const res = await app.inject({ url: `/media/${token}/h1:tr0` });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("AUDIO");
    // The upstream credential must not leak here any more than on the other route.
    expect(res.body).not.toContain("deadbeef");
  });

  it("refuses a track outside the session's queue -- the token is not a library pass", async () => {
    const sessions = createMediaSessions();
    const token = sessions.open(["h1:other"]);
    start(sessions, audio() as unknown as typeof fetch);
    expect((await app.inject({ url: `/media/${token}/h1:tr0` })).statusCode).toBe(404);
  });

  it("refuses a wrong token, and says the same thing either way", async () => {
    const sessions = createMediaSessions();
    sessions.open(["h1:tr0"]);
    start(sessions, audio() as unknown as typeof fetch);
    // Identical answer to the out-of-queue case above: a prober learns nothing from the
    // difference between "bad token" and "not in this session".
    expect((await app.inject({ url: "/media/nope/h1:tr0" })).statusCode).toBe(404);
  });

  it("stops serving the moment the session closes", async () => {
    const sessions = createMediaSessions();
    const token = sessions.open(["h1:tr0"]);
    start(sessions, audio() as unknown as typeof fetch);
    expect((await app.inject({ url: `/media/${token}/h1:tr0` })).statusCode).toBe(200);

    sessions.close();
    expect((await app.inject({ url: `/media/${token}/h1:tr0` })).statusCode).toBe(404);
  });

  it("passes Range upstream, which Sonos needs for seeking", async () => {
    const sessions = createMediaSessions();
    const token = sessions.open(["h1:tr0"]);
    const fetchImpl = vi.fn(async () => new Response("PART", {
      status: 206, headers: { "content-range": "bytes 0-3/100" },
    }));
    start(sessions, fetchImpl as unknown as typeof fetch);

    const res = await app.inject({ url: `/media/${token}/h1:tr0`, headers: { range: "bytes=0-3" } });
    expect(res.statusCode).toBe(206);
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ headers: { range: "bytes=0-3" } });
  });

  it("serves a proxied station the session allows, through the station proxy", async () => {
    const sessions = createMediaSessions();
    const token = sessions.open(["station:3"]);
    const station = vi.fn(async (_id: number, _req: unknown, reply: FastifyReply) =>
      reply.code(200).header("content-type", "audio/aac").send("RADIO"));
    const f = Fastify({ logger: false });
    registerMediaRoute(f, { store: createCatalogStore(db), db, library, mediaSessions: sessions, station });
    app = f;

    const res = await app.inject({ url: `/media/${token}/station%3A3` });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("RADIO");
    expect(station).toHaveBeenCalledWith(3, expect.anything(), expect.anything());
    // Another station is not in this session: same blank 404 as any other refusal.
    expect((await app.inject({ url: `/media/${token}/station%3A4` })).statusCode).toBe(404);
  });

  it("serves a podcast episode the session allows, through the episode proxy", async () => {
    const sessions = createMediaSessions();
    const token = sessions.open(["episode:7"]);
    const episode = vi.fn(async (_id: number, _req: unknown, reply: FastifyReply) =>
      reply.code(200).header("content-type", "audio/mpeg").send("EP"));
    const f = Fastify({ logger: false });
    registerMediaRoute(f, { store: createCatalogStore(db), db, library, mediaSessions: sessions, episode });
    app = f;

    const res = await app.inject({ url: `/media/${token}/episode%3A7` });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("EP");
    expect(episode).toHaveBeenCalledWith(7, expect.anything(), expect.anything());
    // A token without episode:7 in its session gets the same blank refusal.
    expect((await app.inject({ url: `/media/${token}/episode%3A9` })).statusCode).toBe(404);
  });

  it("404s a station work id when no station proxy is wired", async () => {
    const sessions = createMediaSessions();
    const token = sessions.open(["station:3"]);
    start(sessions, audio() as unknown as typeof fetch);
    expect((await app.inject({ url: `/media/${token}/station%3A3` })).statusCode).toBe(404);
  });

  it("is not served by the kiosk at all -- it moved to the companion surface", async () => {
    const sessions = createMediaSessions();
    const token = sessions.open(["h1:tr0"]);
    app = buildServer({ store: createCatalogStore(db), db, library, fetchImpl: audio() as unknown as typeof fetch });
    expect((await app.inject({ url: `/media/${token}/h1:tr0` })).statusCode).toBe(404);
  });
});
