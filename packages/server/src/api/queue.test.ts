import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCatalogStore } from "../catalog/store.js";
import { createPlaylists } from "../collection/playlists.js";
import { createStars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { recordingSink } from "../sinks/testSink.js";
import { createPlayerService } from "../player/service.js";
import { registerPlayerRoutes, registerVolumeLimitRoute } from "./player.js";

let dir: string; let db: Database; let app: FastifyInstance;
let player: ReturnType<typeof createPlayerService>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-queue-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  const store = createCatalogStore(db);
  store.upsertAlbum({
    workId: "h1:alb", albumArtist: "Radiohead", title: "In Rainbows", year: 2007,
    trackCount: 3, durationS: 600, upstreamId: "u1", artHash: null, sourceId: 1, missingSince: null,
  });
  ["Nude", "Reckoner", "Videotape"].forEach((t, i) => {
    store.upsertTrack({
      workId: `h1:tr${i}`, albumWorkId: "h1:alb", title: t, artist: "Radiohead",
      disc: 1, track: i + 1, durationS: 200, upstreamId: `s${i}`, missingSince: null,
    });
  });
  player = createPlayerService({
    db, store, stars: createStars(db), playlists: createPlaylists(db),
    sink: recordingSink(() => {}), onChange: () => {},
  });
  player.playAlbum("h1:alb", "all");
  app = Fastify();
  registerPlayerRoutes(app, { player });
  registerVolumeLimitRoute(app, { player });
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

const post = (url: string, payload: unknown) => app.inject({ method: "POST", url, payload: payload as object });

describe("POST /api/player/queue/move", () => {
  it("moves and returns the new state", async () => {
    const res = await post("/api/player/queue/move", { from: 2, to: 1, workId: "h1:tr2" });
    expect(res.statusCode).toBe(200);
    expect(res.json().queue.map((q: { title: string }) => q.title)).toEqual(["Nude", "Videotape", "Reckoner"]);
  });

  it("409s with the current state when the queue changed underneath", async () => {
    const res = await post("/api/player/queue/move", { from: 2, to: 1, workId: "h1:tr0" });
    expect(res.statusCode).toBe(409);
    expect(res.json().state.queue).toHaveLength(3);
  });

  it("400s a malformed body", async () => {
    expect((await post("/api/player/queue/move", { from: -1, to: 1 })).statusCode).toBe(400);
    expect((await post("/api/player/queue/move", { from: 1 })).statusCode).toBe(400);
  });

  it("400s a move of the current track", async () => {
    expect((await post("/api/player/queue/move", { from: 0, to: 2 })).statusCode).toBe(400);
  });
});

describe("POST /api/player/queue/remove", () => {
  it("409s when the workId no longer matches", async () => {
    const res = await post("/api/player/queue/remove", { position: 2, workId: "h1:tr1" });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toHaveProperty("state");
  });

  it("removes with a matching workId", async () => {
    const res = await post("/api/player/queue/remove", { position: 2, workId: "h1:tr2" });
    expect(res.statusCode).toBe(200);
    expect(res.json().queue).toHaveLength(2);
  });

  it("still removes without a workId", async () => {
    expect((await post("/api/player/queue/remove", { position: 1 })).statusCode).toBe(200);
  });

  it("400s a workId that is not a string", async () => {
    expect((await post("/api/player/queue/remove", { position: 1, workId: 7 })).statusCode).toBe(400);
  });
});

describe("POST /api/player/volume-max", () => {
  it("sets the speaker's loudest level and answers with the state", async () => {
    await post("/api/player/volume", { level: 0.9 });
    const r = await post("/api/player/volume-max", { level: 0.5 });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ volumeMax: 0.5, volume: 0.5 });
    expect((await post("/api/player/volume-max", { level: 2 })).statusCode).toBe(400);
  });
});

describe("POST /api/player/shuffle and /api/player/repeat", () => {
  it("switch them and answer with the state", async () => {
    const s = await post("/api/player/shuffle", { on: true });
    expect(s.statusCode).toBe(200);
    expect(s.json().shuffle).toBe(true);
    const r = await post("/api/player/repeat", { mode: "one" });
    expect(r.json().repeat).toBe("one");
  });

  it("400 anything else", async () => {
    expect((await post("/api/player/shuffle", { on: "yes" })).statusCode).toBe(400);
    expect((await post("/api/player/repeat", { mode: "twice" })).statusCode).toBe(400);
  });
});
