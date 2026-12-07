import { describe, expect, it, vi } from "vitest";
import { BlockedAddressError } from "../net/outbound.js";
import { FeedFetchError, MAX_FEED_BYTES, fetchFeed } from "./fetchFeed.js";

const ok = async (): Promise<void> => {};
const blocked = async (u: string): Promise<void> => { if (u.includes("192.168.")) throw new BlockedAddressError(u); };

function fakeFetch(routes: Record<string, () => Response>) {
  return vi.fn(async (url: string | URL | Request) => {
    const r = routes[String(url)];
    if (!r) throw new TypeError("fetch failed");
    return r();
  }) as unknown as typeof fetch;
}

describe("fetchFeed", () => {
  it("returns the body with its validators", async () => {
    const doFetch = fakeFetch({
      "https://f.example/rss": () => new Response("<rss/>", { headers: { etag: "\"v1\"", "last-modified": "Mon, 21 Sep 2026 06:00:00 GMT" } }),
    });
    await expect(fetchFeed("https://f.example/rss", {}, { doFetch, assertHost: ok })).resolves.toEqual({
      status: "ok", xml: "<rss/>", etag: "\"v1\"", lastModified: "Mon, 21 Sep 2026 06:00:00 GMT", movedTo: null,
    });
  });

  it("sends the validators and reports 304 as unchanged", async () => {
    const doFetch = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("if-none-match")).toBe("\"v1\"");
      return new Response(null, { status: 304 });
    }) as unknown as typeof fetch;
    await expect(fetchFeed("https://f.example/rss", { etag: "\"v1\"" }, { doFetch, assertHost: ok }))
      .resolves.toEqual({ status: "unchanged" });
  });

  it("reports a permanent move, and not a temporary one", async () => {
    const perm = fakeFetch({
      "https://old.example/rss": () => new Response(null, { status: 301, headers: { location: "https://new.example/rss" } }),
      "https://new.example/rss": () => new Response("<rss/>"),
    });
    expect(await fetchFeed("https://old.example/rss", {}, { doFetch: perm, assertHost: ok }))
      .toMatchObject({ movedTo: "https://new.example/rss" });
    const temp = fakeFetch({
      "https://old.example/rss": () => new Response(null, { status: 302, headers: { location: "https://new.example/rss" } }),
      "https://new.example/rss": () => new Response("<rss/>"),
    });
    expect(await fetchFeed("https://old.example/rss", {}, { doFetch: temp, assertHost: ok }))
      .toMatchObject({ movedTo: null });
  });

  it("classifies failures", async () => {
    const doFetch = fakeFetch({
      "https://f.example/500": () => new Response("no", { status: 500 }),
      "https://f.example/big": () => new Response("x".repeat(MAX_FEED_BYTES + 1)),
    });
    await expect(fetchFeed("http://192.168.1.1/rss", {}, { doFetch, assertHost: blocked }))
      .rejects.toMatchObject({ kind: "blocked" });
    await expect(fetchFeed("https://f.example/500", {}, { doFetch, assertHost: ok }))
      .rejects.toMatchObject({ kind: "http" });
    await expect(fetchFeed("https://f.example/big", {}, { doFetch, assertHost: ok }))
      .rejects.toMatchObject({ kind: "too-large" });
    await expect(fetchFeed("https://f.example/nothing", {}, { doFetch, assertHost: ok }))
      .rejects.toBeInstanceOf(FeedFetchError);
  });
});
