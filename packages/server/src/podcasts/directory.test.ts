import { describe, expect, it, vi } from "vitest";
import { createPodcastDirectory } from "./directory.js";

describe("podcast directory", () => {
  it("searches Apple's podcast directory and keeps only results with a feed", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const u = new URL(String(url));
      expect(u.origin + u.pathname).toBe("https://itunes.apple.com/search");
      expect(u.searchParams.get("media")).toBe("podcast");
      expect(u.searchParams.get("term")).toBe("in our time");
      return new Response(JSON.stringify({ results: [
        { collectionName: "In Our Time", artistName: "BBC Radio 4", feedUrl: "https://feeds.example/iot", artworkUrl600: "https://is1.mzstatic.com/a/600x600bb.jpg", primaryGenreName: "History" },
        { collectionName: "No feed", artistName: "x" },
      ] }), { headers: { "content-type": "text/javascript" } });
    }) as unknown as typeof fetch;
    const dir = createPodcastDirectory({ fetchImpl, minIntervalMs: 0 });
    await expect(dir.search("in our time")).resolves.toEqual([
      { title: "In Our Time", author: "BBC Radio 4", feedUrl: "https://feeds.example/iot", artworkUrl: "https://is1.mzstatic.com/a/600x600bb.jpg", genre: "History" },
    ]);
  });

  it("throws when the directory fails, so the route can say so", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    await expect(createPodcastDirectory({ fetchImpl, minIntervalMs: 0 }).search("x")).rejects.toThrow();
  });

  describe("topChart", () => {
    const chart = { feed: { entry: [
      { id: { attributes: { "im:id": "222" } } },
      { id: { attributes: { "im:id": "111" } } },
      { id: { attributes: { "im:id": "333" } } },   // Apple no longer knows it: dropped, not a hole
    ] } };
    const lookup = { results: [
      { collectionId: 111, collectionName: "Second", artistName: "B", feedUrl: "https://f.example/2", primaryGenreName: "Comedy" },
      { collectionId: 222, collectionName: "First", artistName: "A", feedUrl: "https://f.example/1", primaryGenreName: "Comedy" },
    ] };
    const stub = () => vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u === "https://itunes.apple.com/gb/rss/toppodcasts/limit=10/genre=1303/json") return new Response(JSON.stringify(chart));
      if (u === "https://itunes.apple.com/lookup?id=222,111,333") return new Response(JSON.stringify(lookup));
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

    it("reads the UK chart and looks up every show's feed in one request, keeping chart order", async () => {
      const fetchImpl = stub();
      const dir = createPodcastDirectory({ fetchImpl, minIntervalMs: 0 });
      await expect(dir.topChart(1303)).resolves.toEqual([
        { title: "First", author: "A", artworkUrl: null, feedUrl: "https://f.example/1", genre: "Comedy" },
        { title: "Second", author: "B", artworkUrl: null, feedUrl: "https://f.example/2", genre: "Comedy" },
      ]);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it("keeps a chart for six hours, then reads it again", async () => {
      let t = 0;
      const fetchImpl = stub();
      const dir = createPodcastDirectory({ fetchImpl, minIntervalMs: 0, now: () => t });
      await dir.topChart(1303);
      t = 6 * 60 * 60 * 1000 - 1;
      await dir.topChart(1303);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      t = 6 * 60 * 60 * 1000;
      await dir.topChart(1303);
      expect(fetchImpl).toHaveBeenCalledTimes(4);
    });

    it("does not keep a failure, so the next ask tries again", async () => {
      const fetchImpl = vi.fn(async () => new Response("", { status: 503 })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
      const dir = createPodcastDirectory({ fetchImpl, minIntervalMs: 0 });
      await expect(dir.topChart(1303)).rejects.toThrow();
      await expect(dir.topChart(1303)).rejects.toThrow();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
  });
});
