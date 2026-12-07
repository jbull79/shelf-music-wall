import { describe, expect, it, vi } from "vitest";
import { createRadioBrowserProvider } from "./radiobrowser.js";

const rb = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  stationuuid: "uuid-1",
  name: "Radio Test",
  url: "http://stream.example/playlist.pls",
  url_resolved: "https://stream.example/live.mp3",
  homepage: "https://example.com",
  favicon: "https://stream.example/logo.png",
  tags: "talk,news,london",
  countrycode: "GB",
  state: "England",
  language: "english",
  codec: "MP3",
  bitrate: 128,
  lastcheckok: 1,
  ...over,
});

const jsonRes = (body: unknown): Response =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

function provider(opts: {
  fetchImpl?: typeof fetch;
  resolveSrv?: (n: string) => Promise<{ name: string }[]>;
} = {}) {
  return createRadioBrowserProvider({
    contact: "test@example.com",
    minIntervalMs: 0,
    fetchImpl: opts.fetchImpl ?? ((async () => jsonRes([])) as unknown as typeof fetch),
    resolveSrv: opts.resolveSrv ?? (async () => [{ name: "de1.api.radio-browser.info" }]),
  });
}

describe("radio browser provider", () => {
  it("maps a station, preferring the resolved URL", async () => {
    const p = provider({ fetchImpl: (async () => jsonRes([rb()])) as unknown as typeof fetch });
    const [station] = await p.search({ name: "test" });
    expect(station).toEqual({
      ref: "uuid-1",
      name: "Radio Test",
      genre: "talk",
      tags: ["talk", "news", "london"],
      countryCode: "GB",
      region: "England",
      language: "english",
      homepage: "https://example.com",
      logoUrl: "https://stream.example/logo.png",
      bearers: [{
        kind: "ip", url: "https://stream.example/live.mp3", codec: "MP3", bitrate: 128000,
      }],
      available: true,
    });
    p.stop();
  });

  // url_resolved is the reason to use this directory at all: it has already followed the
  // playlist. Falling back to the raw .pls would mean parsing one ourselves.
  it("falls back to the raw URL only when there is no resolved one", async () => {
    const p = provider({
      fetchImpl: (async () => jsonRes([rb({ url_resolved: "" })])) as unknown as typeof fetch,
    });
    const [station] = await p.search({});
    expect(station!.bearers[0]!.url).toBe("http://stream.example/playlist.pls");
    p.stop();
  });

  it("drops a station whose URL is not one we would play", async () => {
    const p = provider({
      fetchImpl: (async () => jsonRes([
        rb({ url: "file:///etc/passwd", url_resolved: "file:///etc/passwd" }),
        rb({ stationuuid: "uuid-2" }),
      ])) as unknown as typeof fetch,
    });
    const found = await p.search({});
    expect(found.map((s) => s.ref)).toEqual(["uuid-2"]);
    p.stop();
  });

  it.each([
    ["no uuid", { stationuuid: "" }],
    ["no name", { name: "  " }],
    ["no url at all", { url: "", url_resolved: "" }],
  ])("drops a station with %s rather than half-building one", async (_label, over) => {
    const p = provider({
      fetchImpl: (async () => jsonRes([rb(over)])) as unknown as typeof fetch,
    });
    expect(await p.search({})).toEqual([]);
    p.stop();
  });

  it("refuses a favicon that is not http, without dropping the station", async () => {
    const p = provider({
      fetchImpl: (async () => jsonRes([rb({ favicon: "javascript:alert(1)" })])) as unknown as typeof fetch,
    });
    const [station] = await p.search({});
    expect(station!.logoUrl).toBeNull();
    expect(station!.name).toBe("Radio Test");
    p.stop();
  });

  // Everything here is written by strangers. A name long enough to wreck a shelf is not an
  // attack, just a directory entry someone pasted a wall of text into.
  it("caps text a stranger wrote", async () => {
    const p = provider({
      fetchImpl: (async () => jsonRes([rb({ name: "x".repeat(5000) })])) as unknown as typeof fetch,
    });
    const [station] = await p.search({});
    expect(station!.name).toHaveLength(200);
    p.stop();
  });

  describe("the rest of what the directory says", () => {
    it("keeps the whole tag list, not just the first", async () => {
      const p = provider({ fetchImpl: (async () => jsonRes([rb()])) as unknown as typeof fetch });
      const [station] = await p.search({});
      expect(station!.tags).toEqual(["talk", "news", "london"]);
      expect(station!.genre).toBe("talk");
      p.stop();
    });

    it("drops duplicate and empty tags", async () => {
      const p = provider({
        fetchImpl: (async () => jsonRes([rb({ tags: "jazz, ,jazz,  blues " })])) as unknown as typeof fetch,
      });
      expect((await p.search({}))[0]!.tags).toEqual(["jazz", "blues"]);
      p.stop();
    });

    // Written by strangers, so a station that pasted a thesaurus in does not get a fold-out
    // taller than the wall.
    it("caps how many tags it will take", async () => {
      const p = provider({
        fetchImpl: (async () => jsonRes([
          rb({ tags: Array.from({ length: 50 }, (_, i) => `t${i}`).join(",") }),
        ])) as unknown as typeof fetch,
      });
      expect((await p.search({}))[0]!.tags).toHaveLength(12);
      p.stop();
    });

    it("refuses a homepage that is not http, without dropping the station", async () => {
      const p = provider({
        fetchImpl: (async () => jsonRes([rb({ homepage: "javascript:alert(1)" })])) as unknown as typeof fetch,
      });
      const [station] = await p.search({});
      expect(station!.homepage).toBeNull();
      expect(station!.name).toBe("Radio Test");
      p.stop();
    });

    it("has no tags at all rather than a list of nothing", async () => {
      const p = provider({
        fetchImpl: (async () => jsonRes([rb({ tags: "" })])) as unknown as typeof fetch,
      });
      const [station] = await p.search({});
      expect(station!.tags).toEqual([]);
      expect(station!.genre).toBeNull();
      p.stop();
    });
  });

  it("reports a station the directory says is down as unavailable", async () => {
    const p = provider({
      fetchImpl: (async () => jsonRes([rb({ lastcheckok: 0 })])) as unknown as typeof fetch,
    });
    expect((await p.search({}))[0]!.available).toBe(false);
    p.stop();
  });

  it("asks for the search terms it was given, and hides broken stations", async () => {
    const fetchImpl = vi.fn(async () => jsonRes([]));
    const p = provider({ fetchImpl: fetchImpl as unknown as typeof fetch });
    await p.search({ name: "jazz fm", countryCode: "GB", tag: "jazz", limit: 5 });
    const url = new URL(fetchImpl.mock.calls[0]![0] as string);
    expect(url.pathname).toBe("/json/stations/search");
    expect(url.searchParams.get("name")).toBe("jazz fm");
    expect(url.searchParams.get("countrycode")).toBe("GB");
    expect(url.searchParams.get("tag")).toBe("jazz");
    expect(url.searchParams.get("limit")).toBe("5");
    expect(url.searchParams.get("hidebroken")).toBe("true");
    p.stop();
  });

  it("clamps an absurd limit rather than asking the directory for everything", async () => {
    const fetchImpl = vi.fn(async () => jsonRes([]));
    const p = provider({ fetchImpl: fetchImpl as unknown as typeof fetch });
    await p.search({ limit: 100_000 });
    expect(new URL(fetchImpl.mock.calls[0]![0] as string).searchParams.get("limit")).toBe("100");
    p.stop();
  });

  describe("finding a server", () => {
    it("uses the SRV record when there is one", async () => {
      const p = provider({
        resolveSrv: async () => [
          { name: "de1.api.radio-browser.info" }, { name: "nl1.api.radio-browser.info" },
        ],
      });
      expect((await p.servers()).sort()).toEqual([
        "de1.api.radio-browser.info", "nl1.api.radio-browser.info",
      ]);
      p.stop();
    });

    // A Pi on a network with awkward DNS should still find radio.
    it("falls back to known mirrors when the lookup fails", async () => {
      const p = provider({ resolveSrv: async () => { throw new Error("ENOTFOUND"); } });
      const found = await p.servers();
      expect(found).toHaveLength(3);
      expect(found).toContain("de1.api.radio-browser.info");
      p.stop();
    });

    // A poisoned or misconfigured SRV record should not be able to point us at any host it
    // likes -- the directory is the whole of this provider's outbound surface.
    it("ignores an SRV answer pointing off the allowlist", async () => {
      const p = provider({
        resolveSrv: async () => [
          { name: "evil.example.com" }, { name: "de1.api.radio-browser.info" },
        ],
      });
      expect(await p.servers()).toEqual(["de1.api.radio-browser.info"]);
      p.stop();
    });

    it("moves on to the next mirror when one is down", async () => {
      const fetchImpl = vi.fn(async (url: string) =>
        url.includes("de1")
          ? Promise.reject(new Error("ECONNREFUSED"))
          : jsonRes([rb()]));
      const p = provider({
        fetchImpl: fetchImpl as unknown as typeof fetch,
        resolveSrv: async () => [
          { name: "de1.api.radio-browser.info" }, { name: "nl1.api.radio-browser.info" },
        ],
      });
      // Order is randomised, so assert the outcome rather than which one was tried first.
      const found = await p.search({});
      expect(found).toHaveLength(1);
      p.stop();
    });

    it("gives up with the last error when no mirror answers", async () => {
      const p = provider({
        fetchImpl: (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch,
      });
      await expect(p.search({})).rejects.toThrow(/ECONNREFUSED/);
      p.stop();
    });
  });

  it("has no out-of-band now playing, which is not the same as nothing playing", async () => {
    const p = provider();
    expect(await p.nowPlaying("uuid-1")).toBeNull();
    p.stop();
  });
});
