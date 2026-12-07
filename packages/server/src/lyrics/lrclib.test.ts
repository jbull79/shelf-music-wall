import { describe, expect, it, vi } from "vitest";
import { createLrclib } from "./lrclib.js";

const song = { title: "Superfly", artist: "4 Non Blondes", album: "Bigger, Better, Faster, More!", durationS: 185 };
const answer = (over: Record<string, unknown> = {}, status = 200) => vi.fn(async (_url: string) => new Response(
  JSON.stringify({ trackName: "Superfly", artistName: "4 Non Blondes", duration: 186, instrumental: false,
    syncedLyrics: "[00:05.00] Hey\n[00:09.00] You", plainLyrics: "Hey\nYou", ...over }), { status }));
const build = (fetchImpl: ReturnType<typeof answer>) => createLrclib({ fetchImpl: fetchImpl as unknown as typeof fetch, minIntervalMs: 0 });

describe("LRCLIB", () => {
  it("asks lrclib.net with the song's title, artist, album and length", async () => {
    const f = answer();
    await build(f).find(song);
    const url = new URL(f.mock.calls[0]![0]);
    expect(url.host).toBe("lrclib.net");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ track_name: "Superfly", artist_name: "4 Non Blondes", duration: "185" });
  });

  it("returns timed lyrics for a certain match", async () => {
    expect((await build(answer()).find(song))?.lines).toEqual([{ t: 5, text: "Hey" }, { t: 9, text: "You" }]);
  });

  it("ignores plain text: timed lyrics or nothing", async () => {
    expect(await build(answer({ syncedLyrics: null })).find(song)).toBeNull();
  });

  it("shows nothing unless it is certainly the song", async () => {
    expect(await build(answer({ artistName: "Someone Else" })).find(song)).toBeNull();
    expect(await build(answer({ trackName: "Superfly (Live)" })).find(song)).toBeNull();
    expect(await build(answer({ duration: 190 })).find(song)).toBeNull();     // 5 s longer
    expect(await build(answer({ instrumental: true })).find(song)).toBeNull();
  });

  it("says none on a 404, and throws on a failure (which is not a 'none')", async () => {
    expect(await build(answer({}, 404)).find(song)).toBeNull();
    await expect(build(answer({}, 500)).find(song)).rejects.toThrow(/500/);
  });

  describe("when the exact match has no timings", () => {
    // Found on shelf 2026-10-06: "Cupid Boy" (Aphrodite, 266 s) is on LRCLIB as plain text
    // under that album, but timed under other releases of the same recording -- the Japanese
    // deluxe edition (267 s), the tour edition (266.8 s).
    const cupid = { title: "Cupid Boy", artist: "Kylie Minogue", album: "Aphrodite", durationS: 266 };
    const hit = (over: Record<string, unknown>) => ({
      trackName: "Cupid Boy", artistName: "Kylie Minogue", albumName: "Aphrodite (Japanese Deluxe Edition)",
      duration: 267, instrumental: false, syncedLyrics: "[00:01.00] Cupid boy", ...over,
    });
    const routed = (get: Response, results: unknown[] | Response) => vi.fn(async (url: string) => {
      if (new URL(url).pathname === "/api/get") return get.clone();
      return results instanceof Response ? results.clone() : new Response(JSON.stringify(results), { status: 200 });
    });
    const plainOnly = new Response(JSON.stringify({ trackName: "Cupid Boy", artistName: "Kylie Minogue", duration: 267, syncedLyrics: null, plainLyrics: "Cupid boy" }), { status: 200 });

    it("searches without the album and takes another release of the same recording", async () => {
      const f = routed(plainOnly, [hit({ duration: 335, albumName: "Live in London" }), hit({})]);
      expect((await build(f as never).find(cupid))?.lines).toEqual([{ t: 1, text: "Cupid boy" }]);
      const search = new URL(f.mock.calls[1]![0]);
      expect(search.pathname).toBe("/api/search");
      expect(search.searchParams.get("album_name")).toBeNull();
    });

    it("searches when the exact lookup finds nothing at all", async () => {
      const f = routed(new Response("{}", { status: 404 }), [hit({})]);
      expect(await build(f as never).find(cupid)).not.toBeNull();
    });

    it("holds a search result to the same standard: same song, same length, timed", async () => {
      const f = routed(plainOnly, [
        hit({ duration: 335 }),                         // the live version, a minute longer
        hit({ artistName: "Someone Else" }),
        hit({ trackName: "Cupid Boy (Remix)" }),
        hit({ syncedLyrics: null }),
        hit({ instrumental: true }),
      ]);
      expect(await build(f as never).find(cupid)).toBeNull();
    });

    it("treats a busy search as a failure, not a 'none', so it is asked again", async () => {
      const f = routed(plainOnly, new Response("{}", { status: 503 }));
      await expect(build(f as never).find(cupid)).rejects.toThrow(/503/);
    });
  });
});
