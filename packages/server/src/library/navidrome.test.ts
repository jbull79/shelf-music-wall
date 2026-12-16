import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createNavidromeProvider } from "./navidrome.js";

const albumList = readFileSync(new URL("./fixtures/albumList2.json", import.meta.url), "utf8");
const album = readFileSync(new URL("./fixtures/album.json", import.meta.url), "utf8");

function stubFetch(bodies: string[]): typeof fetch {
  let i = 0;
  return vi.fn(async () => {
    const body = bodies[Math.min(i++, bodies.length - 1)]!;
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}

const opts = { baseUrl: "http://nd:4533", user: "spine", password: "hunter2" };

describe("navidrome provider", () => {
  it("authenticates with a salted token, never the raw password", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL) => {
      calls.push(String(url));
      return new Response(albumList, { status: 200 });
    }) as unknown as typeof fetch;

    const p = createNavidromeProvider({ ...opts, fetchImpl });
    for await (const _ of p.listAlbums()) break;

    expect(calls[0]).toMatch(/[?&]t=[0-9a-f]{32}/);
    expect(calls[0]).toMatch(/[?&]s=[0-9a-f]{8,}/);
    expect(calls[0]).not.toContain("hunter2");
    expect(calls[0]).not.toMatch(/[?&]p=/);
  });

  // Navidrome keeps "report real path" per player, and a player is made the first time a client
  // name is heard. "spine" was heard long before real paths were wanted, so its player reports
  // paths made up from the tags; "shelf" is new, and gets ND_SUBSONIC_DEFAULTREPORTREALPATH.
  it("introduces itself as shelf, the player that reports real paths", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL) => {
      calls.push(String(url));
      return new Response(albumList, { status: 200 });
    }) as unknown as typeof fetch;

    const p = createNavidromeProvider({ ...opts, fetchImpl });
    for await (const _ of p.listAlbums()) break;

    expect(new URL(calls[0]!).searchParams.get("c")).toBe("shelf");
  });

  it("maps upstream albums onto our shape", async () => {
    const p = createNavidromeProvider({ ...opts, fetchImpl: stubFetch([albumList, "{}"]) });
    const out = [];
    for await (const a of p.listAlbums()) out.push(a);
    expect(out.length).toBeGreaterThan(0);
    const first = out[0]!;
    expect(typeof first.upstreamId).toBe("string");
    expect(typeof first.albumArtist).toBe("string");
    expect(typeof first.title).toBe("string");
    expect(first).toHaveProperty("coverArtId");
  });

  it("maps an album's first genre and the date it was added", async () => {
    const body = JSON.stringify({ "subsonic-response": { status: "ok", albumList2: { album: [
      { id: "a1", name: "Frank", artist: "Amy Winehouse", genre: "soul; jazz",
        genres: [{ name: "soul" }, { name: "jazz" }], created: "2026-09-30T10:00:00Z" },
      { id: "a2", name: "Plain", artist: "X", genre: "rock", created: "2026-01-01T00:00:00Z" },
      { id: "a3", name: "Bare", artist: "Y", genre: "", genres: [] },
    ] } } });
    const p = createNavidromeProvider({ ...opts, fetchImpl: stubFetch([body, "{}"]) });
    const out = [];
    for await (const a of p.listAlbums()) out.push(a);
    expect(out.map((a) => [a.genre, a.addedAt])).toEqual([
      ["soul", "2026-09-30T10:00:00Z"],
      ["rock", "2026-01-01T00:00:00Z"],
      [null, null],
    ]);
  });

  it("maps tracks with disc and track numbers defaulted", async () => {
    const p = createNavidromeProvider({ ...opts, fetchImpl: stubFetch([album]) });
    const { tracks } = await p.getAlbum("whatever");
    expect(tracks.length).toBeGreaterThan(0);
    for (const t of tracks) {
      expect(t.disc).toBeGreaterThanOrEqual(1);
      expect(t.track).toBeGreaterThanOrEqual(0);
      expect(typeof t.title).toBe("string");
    }
  });

  it("keeps each song's bitrate, so the better of two copies can be told (2026-12-09)", async () => {
    const p = createNavidromeProvider({ ...opts, fetchImpl: stubFetch([album]) });
    const { tracks } = await p.getAlbum("whatever");
    expect(tracks[0]!.bitRate).toBe(130);
  });

  it("surfaces a subsonic error as a thrown error, not a silent empty list", async () => {
    const err = JSON.stringify({
      "subsonic-response": { status: "failed", error: { code: 40, message: "Wrong username or password" } },
    });
    const p = createNavidromeProvider({ ...opts, fetchImpl: stubFetch([err]) });
    await expect(p.getAlbum("x")).rejects.toThrow(/Wrong username or password/);
  });

  it("reports unhealthy when the server is unreachable", async () => {
    const fetchImpl = vi.fn(async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
    const p = createNavidromeProvider({ ...opts, fetchImpl });
    await expect(p.health()).resolves.toMatchObject({ ok: false });
  });

  describe("fetchArt", () => {
    it("returns the image bytes unchanged on a successful binary fetch", async () => {
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
      const fetchImpl = vi.fn(async () =>
        new Response(bytes, { status: 200, headers: { "content-type": "image/jpeg" } }),
      ) as unknown as typeof fetch;
      const p = createNavidromeProvider({ ...opts, fetchImpl });
      const buf = await p.fetchArt("al-123", 600);
      expect(Buffer.isBuffer(buf)).toBe(true);
      expect(buf).toEqual(Buffer.from(bytes));
    });

    it("throws with the upstream message when a status:failed envelope arrives as HTTP 200", async () => {
      const err = JSON.stringify({
        "subsonic-response": { status: "failed", error: { code: 70, message: "Data not found" } },
      });
      const fetchImpl = vi.fn(async () =>
        new Response(err, { status: 200, headers: { "content-type": "application/json" } }),
      ) as unknown as typeof fetch;
      const p = createNavidromeProvider({ ...opts, fetchImpl });
      await expect(p.fetchArt("missing-id", 600)).rejects.toThrow(/Data not found/);
    });

    it("throws on a non-200 response instead of returning it as image bytes", async () => {
      const fetchImpl = vi.fn(async () =>
        new Response("boom", { status: 500 }),
      ) as unknown as typeof fetch;
      const p = createNavidromeProvider({ ...opts, fetchImpl });
      await expect(p.fetchArt("al-123", 600)).rejects.toThrow(/HTTP 500/);
    });
  });

  describe("mbid normalisation", () => {
    it("normalises an empty-string musicBrainzId to null on albums", async () => {
      const body = JSON.stringify({
        "subsonic-response": {
          status: "ok",
          album: { id: "a1", name: "Fathom 4", artist: "Ash Vale", musicBrainzId: "", song: [] },
        },
      });
      const p = createNavidromeProvider({ ...opts, fetchImpl: stubFetch([body]) });
      const { album: mapped } = await p.getAlbum("a1");
      expect(mapped.mbid).toBeNull();
    });

    it("normalises a whitespace-only musicBrainzId to null on tracks, and keeps a real one", async () => {
      const body = JSON.stringify({
        "subsonic-response": {
          status: "ok",
          album: {
            id: "a1", name: "Fathom 4", artist: "Ash Vale",
            song: [
              { id: "t1", title: "Vermilion", musicBrainzId: "   " },
              { id: "t2", title: "Signal", musicBrainzId: "abc-123-def" },
            ],
          },
        },
      });
      const p = createNavidromeProvider({ ...opts, fetchImpl: stubFetch([body]) });
      const { tracks } = await p.getAlbum("a1");
      expect(tracks[0]!.mbid).toBeNull();
      expect(tracks[1]!.mbid).toBe("abc-123-def");
    });
  });

  describe("listAlbums pagination boundaries", () => {
    it("yields nothing for an empty library", async () => {
      const empty = JSON.stringify({ "subsonic-response": { status: "ok", albumList2: { album: [] } } });
      const p = createNavidromeProvider({ ...opts, fetchImpl: stubFetch([empty]) });
      const out = [];
      for await (const a of p.listAlbums()) out.push(a);
      expect(out).toEqual([]);
    });

    it("pages past a library that is an exact multiple of the page size", async () => {
      const pageSize = 3;
      const makeAlbum = (n: number) => ({
        id: `id-${n}`, name: `Album ${n}`, artist: "Artist", musicBrainzId: "",
      });
      const fullPage = JSON.stringify({
        "subsonic-response": {
          status: "ok",
          albumList2: { album: [makeAlbum(1), makeAlbum(2), makeAlbum(3)] },
        },
      });
      const emptyPage = JSON.stringify({
        "subsonic-response": { status: "ok", albumList2: { album: [] } },
      });
      const fetchImpl = stubFetch([fullPage, emptyPage]);
      const p = createNavidromeProvider({ ...opts, fetchImpl, pageSize });
      const out = [];
      for await (const a of p.listAlbums()) out.push(a);
      expect(out.length).toBe(3);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
  });
});
