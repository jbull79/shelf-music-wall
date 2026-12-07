import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCatalogStore } from "../catalog/store.js";
import { createStars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { buildServer } from "../index.js";
import { FeedFetchError, type FeedFetch } from "../podcasts/fetchFeed.js";
import { createPodcasts, type Podcasts } from "../podcasts/store.js";

const typical = readFileSync(new URL("../podcasts/fixtures/typical.xml", import.meta.url), "utf8");
let dir: string; let db: Database; let podcasts: Podcasts; let app: ReturnType<typeof buildServer>;
let fetchFeed: ReturnType<typeof vi.fn>;
const onUnsubscribed = vi.fn(); const onEnabled = vi.fn();
const search = vi.fn(async () => [{ title: "Found", author: "A", artworkUrl: null, feedUrl: "https://f.example/rss", genre: "Comedy" }]);
const topChart = vi.fn(async () => [{ title: "Top", author: "A", artworkUrl: null, feedUrl: "https://f.example/top", genre: "Comedy" }]);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-podapi-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  podcasts = createPodcasts(db, { now: () => new Date("2026-09-20T00:00:00.000Z") });
  fetchFeed = vi.fn(async (): Promise<FeedFetch> => ({ status: "ok", xml: typical, etag: null, lastModified: null, movedTo: null }));
  onUnsubscribed.mockClear(); onEnabled.mockClear();
  app = buildServer({
    store: createCatalogStore(db), db, stars: createStars(db),
    podcasts, podcastDirectory: { search, topChart }, podcastFetchFeed: fetchFeed as never,
    onPodcastUnsubscribed: onUnsubscribed, onPodcastsEnabled: onEnabled,
  });
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

const subscribe = async () => (await app.inject({ method: "POST", url: "/api/podcasts/shows", payload: { feedUrl: "https://f.example/rss" } }));

describe("podcasts API", () => {
  it("is off by default: no shelf, no shelf items, and the flag says so", async () => {
    const shelves = (await app.inject({ url: "/api/shelves" })).json().shelves as { kind: string }[];
    expect(shelves.map((s) => s.kind)).not.toContain("podcasts");
    expect((await app.inject({ url: "/api/shelves/podcasts" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/shelf" })).json()).toMatchObject({ podcasts: false, podcastOnEnd: "stop" });
    expect((await app.inject({ url: "/api/podcasts/shows" })).json()).toEqual({ enabled: false, shows: [] });
  });

  it("switching on lists the shelf and tells the refresher; switching off keeps the data", async () => {
    const on = await app.inject({ method: "PUT", url: "/api/podcasts/settings", payload: { enabled: true } });
    expect(on.json()).toEqual({ enabled: true, onEnd: "stop" });
    expect(onEnabled).toHaveBeenCalledTimes(1);
    expect((await subscribe()).statusCode).toBe(201);
    const shelves = (await app.inject({ url: "/api/shelves" })).json().shelves as { kind: string; count: number }[];
    expect(shelves.find((s) => s.kind === "podcasts")).toEqual({ kind: "podcasts", label: "Podcasts", count: 1 });
    await app.inject({ method: "PUT", url: "/api/podcasts/settings", payload: { enabled: false } });
    expect(podcasts.listShows()).toHaveLength(1);
    expect((await app.inject({ url: "/api/shelves/podcasts" })).statusCode).toBe(404);
  });

  it("sets 'when an episode ends' and refuses anything else", async () => {
    expect((await app.inject({ method: "PUT", url: "/api/podcasts/settings", payload: { onEnd: "next" } })).json().onEnd).toBe("next");
    expect((await app.inject({ method: "PUT", url: "/api/podcasts/settings", payload: { onEnd: "shuffle" } })).statusCode).toBe(400);
  });

  it("puts each show on the shelf in its group, behind a bookend naming it, with its art key and 'N new'", async () => {
    podcasts.setEnabled(true);
    const show = (await subscribe()).json() as { id: number };
    const items = (await app.inject({ url: "/api/shelves/podcasts" })).json().items;
    expect(items).toEqual([{
      id: "bookend:podcasts:Comedy", kind: "podcasts", title: "Comedy", subtitle: "", artHash: null,
      labelColour: "light", unavailable: false, starred: false, bookend: true,
    }, {
      id: `podcast:${show.id}`, kind: "podcasts", title: "Typical & Proper", subtitle: "A. Host",
      artId: `pc:${show.id}`, artHash: null, labelColour: "light", unavailable: false, starred: false, badge: "2 new",
    }]);
  });

  it("lists a show's episodes newest first in their public shape", async () => {
    podcasts.setEnabled(true);
    const show = (await subscribe()).json() as { id: number };
    const body = (await app.inject({ url: `/api/podcasts/shows/${show.id}` })).json();
    expect(body.show).toMatchObject({ id: show.id, title: "Typical & Proper", newCount: 2, lastError: null });
    expect(body.episodes[0]).toEqual({
      id: expect.any(Number), title: "Episode Two", publishedAt: "2026-09-22T06:00:00.000Z",
      durationS: 3723, positionS: 0, played: false, isNew: true, unavailable: false,
    });
    expect(JSON.stringify(body)).not.toContain("cdn.example");   // the audio URL never leaves the server
  });

  it("marks an episode played and unplayed", async () => {
    podcasts.setEnabled(true);
    const show = (await subscribe()).json() as { id: number };
    const epId = podcasts.episodes(show.id)[0]!.id;
    const res = await app.inject({ method: "POST", url: `/api/podcasts/episodes/${epId}/played`, payload: { played: true } });
    expect(res.json()).toMatchObject({ id: epId, played: true, isNew: false });
    await app.inject({ method: "POST", url: `/api/podcasts/episodes/${epId}/played`, payload: { played: false } });
    expect(podcasts.episode(epId)!.playedAt).toBeNull();
  });

  it("unsubscribes, and lets the player let go", async () => {
    podcasts.setEnabled(true);
    const show = (await subscribe()).json() as { id: number };
    expect((await app.inject({ method: "DELETE", url: `/api/podcasts/shows/${show.id}` })).json()).toEqual({ ok: true });
    expect(onUnsubscribed).toHaveBeenCalledWith(show.id);
    expect((await app.inject({ method: "DELETE", url: `/api/podcasts/shows/${show.id}` })).statusCode).toBe(404);
  });

  it("lists the groups, and each listed group's top 10; nothing else goes to Apple", async () => {
    const cats = (await app.inject({ url: "/api/podcasts/categories" })).json().categories as { id: number; name: string }[];
    expect(cats[0]).toEqual({ id: 1303, name: "Comedy" });
    expect(cats).toHaveLength(17);
    const top = await app.inject({ url: "/api/podcasts/categories/1303/top" });
    expect(top.json()).toEqual({ category: { id: 1303, name: "Comedy" }, results: [expect.objectContaining({ title: "Top" })] });
    expect(topChart).toHaveBeenCalledWith(1303);
    expect((await app.inject({ url: "/api/podcasts/categories/9999/top" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/podcasts/categories/abc/top" })).statusCode).toBe(404);
    topChart.mockRejectedValueOnce(new Error("down"));
    expect((await app.inject({ url: "/api/podcasts/categories/1303/top" })).statusCode).toBe(502);
  });

  it("searches the directory", async () => {
    expect((await app.inject({ url: "/api/podcasts/search?q=found" })).json()).toEqual({ results: [expect.objectContaining({ title: "Found" })] });
    expect((await app.inject({ url: "/api/podcasts/search?q=" })).statusCode).toBe(400);
    search.mockRejectedValueOnce(new Error("down"));
    expect((await app.inject({ url: "/api/podcasts/search?q=x" })).statusCode).toBe(502);
  });

  it.each([
    [{ feedUrl: "ftp://x/y" }, 400, "A feed address starts with http:// or https://."],
    [new FeedFetchError("no", "blocked"), 403, "That address isn't one the shelf will connect to."],
    [{ xml: "<html/>" }, 422, "That address isn't a podcast feed."],
    [new FeedFetchError("big", "too-large"), 422, "That feed is too large to read."],
    [new FeedFetchError("down", "unreachable"), 502, "The feed couldn't be reached. Check the address, or try again later."],
  ])("explains a failed subscribe (%#)", async (cause, status, message) => {
    let payload: { feedUrl: string } = { feedUrl: "https://f.example/rss" };
    if (cause instanceof Error) fetchFeed.mockRejectedValueOnce(cause);
    else if ("xml" in cause) fetchFeed.mockResolvedValueOnce({ status: "ok", xml: cause.xml, etag: null, lastModified: null, movedTo: null });
    else payload = cause;
    const res = await app.inject({ method: "POST", url: "/api/podcasts/shows", payload });
    expect(res.statusCode).toBe(status);
    expect(res.json().error).toBe(message);
  });
});
