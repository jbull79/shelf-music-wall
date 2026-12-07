import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { FeedFetchError, type FeedFetch } from "./fetchFeed.js";
import { NotAFeedError } from "./feed.js";
import { createPodcasts, type Podcasts } from "./store.js";
import { refreshShow, subscribeToFeed } from "./subscribe.js";

const typical = readFileSync(new URL("./fixtures/typical.xml", import.meta.url), "utf8");
let dir: string; let db: Database; let podcasts: Podcasts;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-podsub-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  podcasts = createPodcasts(db, { now: () => new Date("2026-09-20T00:00:00.000Z") });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const okFeed = (over: Partial<Extract<FeedFetch, { status: "ok" }>> = {}) =>
  vi.fn(async (): Promise<FeedFetch> => ({ status: "ok", xml: typical, etag: "\"v1\"", lastModified: null, movedTo: null, ...over }));

describe("subscribeToFeed", () => {
  it("reads the feed, stores the show and its episodes, and caches the art", async () => {
    const artCache = { replaceCover: vi.fn(async () => ({ artHash: "h1", sourcePx: 3000, labelColours: { slice: "dark" } })), forget: vi.fn(async () => ({})) };
    const fetchImage = vi.fn(async () => ({ image: Buffer.from("img"), contentType: "image/jpeg" }));
    const show = await subscribeToFeed({ podcasts, fetchFeed: okFeed(), artCache, fetchImage }, "https://f.example/rss");
    expect(show).toMatchObject({ title: "Typical & Proper", feedUrl: "https://f.example/rss", artHash: "h1", etag: "\"v1\"", newCount: 2 });
    expect(podcasts.episodes(show.id)).toHaveLength(2);
    expect(artCache.replaceCover).toHaveBeenCalledWith(`pc:${show.id}`, Buffer.from("img"));
  });

  it("subscribes under the moved-to URL after a permanent redirect", async () => {
    const show = await subscribeToFeed({ podcasts, fetchFeed: okFeed({ movedTo: "https://new.example/rss" }) }, "https://old.example/rss");
    expect(show.feedUrl).toBe("https://new.example/rss");
  });

  it("remembers the address it was reached by, so the directory's old address still finds the show", async () => {
    const fetchFeed = okFeed({ movedTo: "https://new.example/rss" });
    const show = await subscribeToFeed({ podcasts, fetchFeed }, "https://old.example/rss");
    expect(show.formerFeedUrls).toEqual(["https://old.example/rss"]);
    await expect(subscribeToFeed({ podcasts, fetchFeed }, "https://old.example/rss")).resolves.toMatchObject({ id: show.id });
    expect(fetchFeed).toHaveBeenCalledTimes(1);
    expect(podcasts.listShows()).toHaveLength(1);
  });

  it("keeps the old address when a refresh follows a permanent move", async () => {
    const show = await subscribeToFeed({ podcasts, fetchFeed: okFeed() }, "https://f.example/rss");
    await refreshShow({ podcasts, fetchFeed: okFeed({ movedTo: "https://g.example/rss" }) }, show.id);
    expect(podcasts.show(show.id)).toMatchObject({ feedUrl: "https://g.example/rss", formerFeedUrls: ["https://f.example/rss"] });
    expect(podcasts.showByFeed("https://f.example/rss")?.id).toBe(show.id);
    // Unsubscribing takes the old addresses with it.
    podcasts.unsubscribe(show.id);
    expect(podcasts.showByFeed("https://f.example/rss")).toBeNull();
  });

  it("does not fetch again for a feed already subscribed", async () => {
    const fetchFeed = okFeed();
    await subscribeToFeed({ podcasts, fetchFeed }, "https://f.example/rss");
    await subscribeToFeed({ podcasts, fetchFeed }, "https://f.example/rss");
    expect(fetchFeed).toHaveBeenCalledTimes(1);
  });

  it("passes NotAFeedError through and stores nothing", async () => {
    await expect(subscribeToFeed({ podcasts, fetchFeed: okFeed({ xml: "<html/>" }) }, "https://f.example/x"))
      .rejects.toBeInstanceOf(NotAFeedError);
    expect(podcasts.listShows()).toEqual([]);
  });
});

describe("refreshShow", () => {
  it("adds new episodes and records success", async () => {
    const show = await subscribeToFeed({ podcasts, fetchFeed: okFeed() }, "https://f.example/rss");
    const moreXml = typical.replace("<item>", `<item><title>Three</title><guid>ep-3</guid><pubDate>Wed, 23 Sep 2026 06:00:00 GMT</pubDate><enclosure url="https://cdn.example/ep3.mp3" type="audio/mpeg"/></item><item>`);
    const fetchFeed = vi.fn(async (): Promise<FeedFetch> => ({ status: "ok", xml: moreXml, etag: "\"v2\"", lastModified: null, movedTo: null }));
    await expect(refreshShow({ podcasts, fetchFeed }, show.id)).resolves.toBe("updated");
    expect(fetchFeed).toHaveBeenCalledWith("https://f.example/rss", { etag: "\"v1\"", lastModified: null });
    expect(podcasts.episodes(show.id)).toHaveLength(3);
    expect(podcasts.show(show.id)).toMatchObject({ etag: "\"v2\"", lastError: null });
  });

  it("stores the feed's category, and reads a show with none in full once so a 304 cannot leave it ungrouped", async () => {
    const show = await subscribeToFeed({ podcasts, fetchFeed: okFeed() }, "https://f.example/rss");
    expect(show.category).toBe("Comedy");
    // A show subscribed before groups existed: no category, but an etag from its last read.
    podcasts.recordRefresh(show.id, { error: null, meta: { title: show.title, author: show.author, description: show.description, artworkUrl: show.artworkUrl, category: null } });
    const fetchFeed = okFeed();
    await refreshShow({ podcasts, fetchFeed }, show.id);
    expect(fetchFeed).toHaveBeenCalledWith("https://f.example/rss", {});
    expect(podcasts.show(show.id)!.category).toBe("Comedy");
  });

  it("keeps everything and records the error when the feed fails", async () => {
    const show = await subscribeToFeed({ podcasts, fetchFeed: okFeed() }, "https://f.example/rss");
    const fetchFeed = vi.fn(async (): Promise<FeedFetch> => { throw new FeedFetchError("the feed answered HTTP 500", "http"); });
    await expect(refreshShow({ podcasts, fetchFeed }, show.id)).resolves.toBe("failed");
    expect(podcasts.show(show.id)!.lastError).toBe("the feed answered HTTP 500");
    expect(podcasts.episodes(show.id)).toHaveLength(2);
  });

  it("treats 304 as a successful check", async () => {
    const show = await subscribeToFeed({ podcasts, fetchFeed: okFeed() }, "https://f.example/rss");
    await expect(refreshShow({ podcasts, fetchFeed: vi.fn(async (): Promise<FeedFetch> => ({ status: "unchanged" })) }, show.id)).resolves.toBe("unchanged");
    expect(podcasts.show(show.id)!.lastError).toBeNull();
  });
});
