import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCatalogStore } from "../catalog/store.js";
import { createStars } from "../collection/stars.js";
import { createPlaylists } from "../collection/playlists.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { buildServer } from "../index.js";
import { createPlayerService } from "../player/service.js";
import { createPodcasts } from "../podcasts/store.js";
import { recordingSink } from "../sinks/testSink.js";

let dir: string; let db: Database; let app: ReturnType<typeof buildServer>;
let podcasts: ReturnType<typeof createPodcasts>;
let episodeId: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-playepisode-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });

  const store = createCatalogStore(db);
  const stars = createStars(db);
  const playlists = createPlaylists(db);
  podcasts = createPodcasts(db);
  const show = podcasts.subscribe({
    feedUrl: "https://f.example/rss", title: "The Show", author: "Host",
    description: null, artworkUrl: null,
  });
  podcasts.upsertEpisodes(show.id, [{
    guid: "1", title: "Ep 1", publishedAt: "2026-09-01T00:00:00.000Z", durationS: 1800,
    audioUrl: "https://cdn.example/1.mp3", description: null,
  }]);
  episodeId = podcasts.episodes(show.id)[0]!.id;

  const player = createPlayerService({
    db, store, stars, playlists, podcasts, sink: recordingSink(() => {}), onChange: () => {},
  });

  app = buildServer({ store, db, stars, player });
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

const post = (url: string, payload: unknown) => app.inject({ method: "POST", url, payload: payload as object });

describe("POST /api/player/play-episode", () => {
  it("plays a known episode", async () => {
    const res = await post("/api/player/play-episode", { episodeId });
    expect(res.statusCode).toBe(200);
    expect(res.json().current.workId).toBe(`episode:${episodeId}`);
  });

  it("404s an unknown episode", async () => {
    const res = await post("/api/player/play-episode", { episodeId: 999 });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "that episode cannot be played" });
  });

  it("400s a malformed body", async () => {
    const res = await post("/api/player/play-episode", { episodeId: "x" });
    expect(res.statusCode).toBe(400);
  });
});

describe("POST /api/player/queue with kind episode", () => {
  it("adds an episode to the queue", async () => {
    const res = await post("/api/player/queue", { workId: `episode:${episodeId}`, kind: "episode", where: "last" });
    expect(res.statusCode).toBe(200);
    expect(res.json().queue.map((q: { workId: string }) => q.workId)).toContain(`episode:${episodeId}`);
  });
});

describe("POST /api/player/forget-episode", () => {
  it("forgets a part-heard episode's place and stops it when it is playing", async () => {
    await post("/api/player/play-episode", { episodeId });
    podcasts.savePosition(episodeId, 420);
    const res = await post("/api/player/forget-episode", { episodeId });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("stopped");
    expect(podcasts.episode(episodeId)!.positionS).toBe(0);
  });

  it("404s an unknown episode and 400s a malformed body", async () => {
    expect((await post("/api/player/forget-episode", { episodeId: 999 })).statusCode).toBe(404);
    expect((await post("/api/player/forget-episode", { episodeId: "x" })).statusCode).toBe(400);
  });
});

describe("a show's cover: play and queue the episode to play next", () => {
  it("plays the show's episode to play next", async () => {
    const showId = podcasts.episode(episodeId)!.showId;
    const res = await post("/api/player/play-show", { id: showId });
    expect(res.statusCode).toBe(200);
    expect(res.json().current.workId).toBe(`episode:${episodeId}`);
  });

  it("queues it last", async () => {
    const showId = podcasts.episode(episodeId)!.showId;
    const res = await post("/api/player/queue-show", { id: showId });
    expect(res.statusCode).toBe(200);
    expect(res.json().queue.map((q: { workId: string }) => q.workId)).toContain(`episode:${episodeId}`);
  });

  it("refuses a show it does not know, or one with no episodes", async () => {
    expect((await post("/api/player/play-show", { id: 9999 })).statusCode).toBe(404);
    expect((await post("/api/player/queue-show", { id: 9999 })).statusCode).toBe(404);
    const empty = podcasts.subscribe({ feedUrl: "https://g.example/rss", title: "Empty", author: null, description: null, artworkUrl: null });
    expect((await post("/api/player/play-show", { id: empty.id })).statusCode).toBe(404);
  });
});

describe("queueing a show's episode that is already on", () => {
  it("queues the one after it instead, or nothing", async () => {
    const show = podcasts.subscribe({ feedUrl: "https://two.example/rss", title: "Two", author: null, description: null, artworkUrl: null });
    podcasts.upsertEpisodes(show.id, [
      { guid: "a", title: "Old", publishedAt: "2026-09-01T00:00:00.000Z", durationS: 1800, audioUrl: "https://cdn.example/a.mp3", description: null },
      { guid: "b", title: "New", publishedAt: "2026-09-08T00:00:00.000Z", durationS: 1800, audioUrl: "https://cdn.example/b.mp3", description: null },
    ]);
    const [newer, older] = podcasts.episodes(show.id);
    podcasts.savePosition(older!.id, 120); // part-played: the show's ▶ resumes it
    expect((await post("/api/player/play-show", { id: show.id })).json().current.workId).toBe(`episode:${older!.id}`);
    const q = (await post("/api/player/queue-show", { id: show.id })).json().queue.map((e: { workId: string }) => e.workId);
    expect(q).toEqual([`episode:${older!.id}`, `episode:${newer!.id}`]);
  });

  it("with nothing after it, queues nothing", async () => {
    const showId = podcasts.episode(episodeId)!.showId;
    await post("/api/player/play-show", { id: showId });
    expect((await post("/api/player/queue-show", { id: showId })).statusCode).toBe(404);
  });
});
