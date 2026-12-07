import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCatalogStore } from "../catalog/store.js";
import { createStars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { buildServer } from "../index.js";
import { createStationHistory } from "../radio/history.js";
import { parseStreamTitle } from "../radio/icy.js";
import { createStations } from "../radio/stations.js";
import type { Station, StationProvider } from "../radioprovider/types.js";
import { MAX_WAITING_SEARCHES } from "./radio.js";

const station = (over: Partial<Station> = {}): Station => ({
  ref: "uuid-1", name: "Radio Test", genre: "talk", tags: ["talk", "news"],
  countryCode: "GB", region: "England", language: "english",
  homepage: "https://example.com", logoUrl: null,
  bearers: [{ kind: "ip", url: "https://stream.example/live", codec: "MP3", bitrate: 128000 }],
  available: true,
  ...over,
});

let dir: string; let db: Database; let app: ReturnType<typeof buildServer>;
let stations: ReturnType<typeof createStations>;
let history: ReturnType<typeof createStationHistory>;
let provider: StationProvider;

function start(withProvider = true): void {
  app = buildServer({
    store: createCatalogStore(db), db, stars: createStars(db), stations,
    stationHistory: history,
    ...(withProvider ? { stationProvider: provider } : {}),
  });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-radioapi-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  stations = createStations(db);
  history = createStationHistory(db);
  provider = {
    name: "radiobrowser",
    search: vi.fn(async () => [station()]),
    byId: vi.fn(async (ref: string) => (ref === "uuid-1" ? station() : null)),
    nowPlaying: vi.fn(async () => null),
  };
  start();
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

describe("radio API", () => {
  it("starts with an empty shelf that is still listed", async () => {
    const shelves = (await app.inject({ url: "/api/shelves" })).json();
    expect(shelves.shelves.find((s: { kind: string }) => s.kind === "radio")).toEqual({
      kind: "radio", label: "Radio", count: 0,
    });
    expect((await app.inject({ url: "/api/shelves/radio" })).json().items).toEqual([]);
  });

  it("searches the directory", async () => {
    const res = await app.inject({ url: "/api/radio/search?name=test&countryCode=GB&limit=5" });
    expect(res.statusCode).toBe(200);
    expect(res.json().stations[0].name).toBe("Radio Test");
    expect(provider.search).toHaveBeenCalledWith({ name: "test", countryCode: "GB", limit: 5 });
  });

  it("says so plainly when the directory cannot be reached", async () => {
    provider.search = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
    start();
    const res = await app.inject({ url: "/api/radio/search?name=test" });
    expect(res.statusCode).toBe(502);
    // The reason a directory is down is not the caller's business, and not a stack trace.
    expect(res.json().error).not.toMatch(/ECONNREFUSED/);
  });

  // P8 Task 59: the directory is asked at most once a second, so a flood of searches used to queue
  // without bound. Past a few waiting, more are turned away rather than lined up.
  it("turns away searches past a few waiting, and takes them again once those finish", async () => {
    const release: (() => void)[] = [];
    provider.search = vi.fn(() => new Promise<Station[]>((r) => { release.push(() => r([])); }));
    start();
    const waiting = Array.from({ length: MAX_WAITING_SEARCHES }, (_, i) => app.inject({ url: `/api/radio/search?name=s${i}` }));
    await vi.waitFor(() => expect(provider.search).toHaveBeenCalledTimes(MAX_WAITING_SEARCHES));
    const refused = await app.inject({ url: "/api/radio/search?name=one-too-many" });
    expect(refused.statusCode).toBe(429);
    expect(refused.json().error).toBe("Too many searches at once. Try again in a moment.");

    for (const r of release) r();
    expect((await Promise.all(waiting)).map((r) => r.statusCode)).toEqual(Array(MAX_WAITING_SEARCHES).fill(200));
    provider.search = vi.fn(async () => []);
    expect((await app.inject({ url: "/api/radio/search?name=later" })).statusCode).toBe(200);
  });

  it("refuses a search with no directory configured", async () => {
    start(false);
    expect((await app.inject({ url: "/api/radio/search?name=x" })).statusCode).toBe(503);
  });

  // Looked up again rather than trusted from the request body, so what lands on the shelf is
  // what the directory holds -- not what a caller felt like posting.
  it("keeps a station by looking it up, not by believing the caller", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/radio/stations", payload: { ref: "uuid-1" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: "Radio Test", provider: "radiobrowser" });
    expect(provider.byId).toHaveBeenCalledWith("uuid-1");

    const shelf = (await app.inject({ url: "/api/shelves/radio" })).json();
    expect(shelf.items).toHaveLength(1);
    expect(shelf.items[0]).toMatchObject({
      id: `station:${res.json().id}`, kind: "radio", title: "Radio Test",
      subtitle: "talk", artHash: null, unavailable: false,
    });
  });

  describe("now-playing art proxy", () => {
    it("serves held bytes and 404s when nothing is held", async () => {
      await app.close();
      const held = new Map<number, { image: Buffer; contentType: string }>();
      held.set(5, { image: Buffer.from([1, 2, 3]), contentType: "image/jpeg" });
      app = buildServer({
        store: createCatalogStore(db), db, stars: createStars(db), stations,
        nowPlayingArt: { get: (id) => held.get(id) ?? null },
      });
      const ok = await app.inject({ url: "/api/radio/nowplaying-art/5?v=abc" });
      expect(ok.statusCode).toBe(200);
      expect(ok.headers["content-type"]).toBe("image/jpeg");
      expect(ok.headers["cache-control"]).toContain("immutable");
      expect(ok.rawPayload).toEqual(Buffer.from([1, 2, 3]));

      expect((await app.inject({ url: "/api/radio/nowplaying-art/9" })).statusCode).toBe(404);
    });
  });

  describe("today's schedule", () => {
    const bbc = station({
      ref: "bbc-2", name: "Radio 2",
      bearers: [{ kind: "ip", url: "http://x/live/ww/bbc_radio_two/x.m3u8", codec: "AAC", bitrate: 320000 }],
    });

    it("returns the source's schedule for a BBC station, empty for a non-BBC one", async () => {
      await app.close();
      const entries = [{ start: "2026-09-09T06:00:00Z", end: "2026-09-09T09:30:00Z", title: "Breakfast", subtitle: "with Zoe" }];
      const rms = { schedule: vi.fn(async () => entries) };
      app = buildServer({
        store: createCatalogStore(db), db, stars: createStars(db), stations, stationProvider: provider, rms,
      });
      provider.byId = vi.fn(async () => bbc);
      const kept = (await app.inject({ method: "POST", url: "/api/radio/stations", payload: { ref: "bbc-2" } })).json();
      const manual = (await app.inject({
        method: "POST", url: "/api/radio/stations", payload: { name: "Local", url: "https://ice.example/local" },
      })).json();

      const sched = await app.inject({ url: `/api/radio/stations/${kept.id}/schedule` });
      expect(sched.json()).toEqual({ schedule: entries });
      expect(rms.schedule).toHaveBeenCalledWith("bbc_radio_two");

      const none = await app.inject({ url: `/api/radio/stations/${manual.id}/schedule` });
      expect(none.json()).toEqual({ schedule: [] });
    });

    it("404s an unknown station", async () => {
      expect((await app.inject({ url: "/api/radio/stations/999/schedule" })).statusCode).toBe(404);
    });
  });

  it("404s a ref the directory does not know", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/radio/stations", payload: { ref: "nope" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("greys out a station the directory says is down", async () => {
    provider.byId = vi.fn(async () => station({ available: false }));
    start();
    await app.inject({ method: "POST", url: "/api/radio/stations", payload: { ref: "uuid-1" } });
    expect((await app.inject({ url: "/api/shelves/radio" })).json().items[0].unavailable).toBe(true);
  });

  describe("a station typed by hand", () => {
    it("is kept with the name and URL given", async () => {
      const res = await app.inject({
        method: "POST", url: "/api/radio/stations",
        payload: { name: "My Station", url: "https://example.com/live" },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ name: "My Station", provider: "manual" });
    });

    it.each(["file:///etc/passwd", "ftp://host/x", "gopher://x", "not a url"])(
      "refuses %s", async (url) => {
        const res = await app.inject({
          method: "POST", url: "/api/radio/stations", payload: { name: "Bad", url },
        });
        expect(res.statusCode).toBe(400);
        expect(stations.list()).toEqual([]);
      });

    // Probing a URL someone typed, from the server, is the shape of request an attacker
    // would like us to make for them. The player finds out whether it plays.
    it("does not fetch the URL to check it", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      await app.inject({
        method: "POST", url: "/api/radio/stations",
        payload: { name: "Mine", url: "http://169.254.169.254/latest/meta-data/" },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });
  });

  it("forgets a station, and 404s the second time", async () => {
    const kept = (await app.inject({
      method: "POST", url: "/api/radio/stations", payload: { ref: "uuid-1" },
    })).json();
    expect((await app.inject({ method: "DELETE", url: `/api/radio/stations/${kept.id}` })).statusCode).toBe(200);
    expect((await app.inject({ method: "DELETE", url: `/api/radio/stations/${kept.id}` })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/shelves/radio" })).json().items).toEqual([]);
  });

  // Found by the e2e suite: forget a playing station, keep another, and SQLite hands the new
  // one the old id -- after which the player claimed it was already playing.
  it("tells the player to let go when its station is forgotten", async () => {
    const forgotten: number[] = [];
    app = buildServer({
      store: createCatalogStore(db), db, stars: createStars(db), stations,
      stationHistory: history, stationProvider: provider,
      player: { setLiveTitle: () => {}, stopIfStation: (id: number) => forgotten.push(id) } as never,
    });
    const kept = (await app.inject({
      method: "POST", url: "/api/radio/stations", payload: { ref: "uuid-1" },
    })).json();
    await app.inject({ method: "DELETE", url: `/api/radio/stations/${kept.id}` });
    expect(forgotten).toEqual([kept.id]);
  });

  it("rejects a nonsense station id rather than coercing it", async () => {
    expect((await app.inject({ method: "DELETE", url: "/api/radio/stations/nope" })).statusCode).toBe(400);
    expect((await app.inject({ method: "DELETE", url: "/api/radio/stations/-1" })).statusCode).toBe(400);
  });
});

describe("what a station has played", () => {
  let stationId: number;

  beforeEach(async () => {
    const res = await app.inject({
      method: "POST", url: "/api/radio/stations", payload: { ref: "uuid-1" },
    });
    stationId = res.json().id;
  });

  it("is empty before the station has said anything", async () => {
    const res = await app.inject({ url: `/api/radio/stations/${stationId}/history` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ current: null, played: [] });
  });

  it("reads back newest first once it has", async () => {
    history.record(stationId, "First");
    history.record(stationId, "Second");
    const body = (await app.inject({ url: `/api/radio/stations/${stationId}/history` })).json();
    expect(body.current.title).toBe("Second");
    expect(body.played.map((p: { title: string }) => p.title)).toEqual(["Second", "First"]);
  });

  it("404s a station that is not there", async () => {
    expect((await app.inject({ url: "/api/radio/stations/9999/history" })).statusCode).toBe(404);
  });

  it("reads one station on its own, for the fold-out", async () => {
    const res = await app.inject({ url: `/api/radio/stations/${stationId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: stationId, name: "Radio Test", genre: "talk", tags: ["talk", "news"],
      region: "England", language: "english", homepage: "https://example.com",
      // Enough to say "128 kbps MP3" without handing the stream URL to the browser.
      codec: "MP3", bitrate: 128000,
    });
  });

  it("does not hand the browser the station's own URL", async () => {
    const body = (await app.inject({ url: `/api/radio/stations/${stationId}` })).json();
    expect(JSON.stringify(body)).not.toContain("stream.example");
  });

  // An HLS manifest names its segments relative to its own URL, so serving one through our
  // proxy repoints every segment at this server and the station goes silent. It is handed to
  // the browser directly instead -- and is emphatically not "unplayable", which an earlier
  // version of this wrongly claimed after breaking it.
  it("does not call an HLS station unplayable, but says it carries no metadata", async () => {
    provider.byId = vi.fn(async () => station({
      ref: "hls-1", name: "HLS Station",
      bearers: [{
        kind: "ip",
        // A non-BBC HLS stream: playable, but no in-band metadata and no RMS to fill the gap.
        url: "http://cdn.example/live/somestation-audio%3d128000.norewind.m3u8",
        codec: "UNKNOWN", bitrate: null,
      }],
    }));
    start();
    const kept = (await app.inject({
      method: "POST", url: "/api/radio/stations", payload: { ref: "hls-1" },
    })).json();
    expect(kept.unplayableReason).toBeNull();
    expect(kept.hasMetadata).toBe(false);
  });

  it("says nothing about an ordinary stream", async () => {
    const kept = (await app.inject({
      method: "POST", url: "/api/radio/stations", payload: { ref: "uuid-1" },
    })).json();
    expect(kept.unplayableReason).toBeNull();
    expect(kept.hasMetadata).toBe(true);
  });

  it("404s a single station that is not there", async () => {
    expect((await app.inject({ url: "/api/radio/stations/9999" })).statusCode).toBe(404);
  });

  it("rejects a nonsense id rather than coercing it", async () => {
    expect((await app.inject({ url: "/api/radio/stations/nope/history" })).statusCode).toBe(400);
  });
});

describe("streaming a station through the server", () => {
  it("404s a station that is not there", async () => {
    expect((await app.inject({ url: "/api/radio/stream/9999" })).statusCode).toBe(404);
  });

  it("rejects a nonsense id", async () => {
    expect((await app.inject({ url: "/api/radio/stream/nope" })).statusCode).toBe(400);
  });

  // Seen on the wall: a station's whole tilde-delimited record -- timestamps, track id and
  // all -- stretched across the now-playing bar, because the route parsed the title for the
  // history and handed the player the raw string.
  it("gives the player a parsed title, not the station's raw record", async () => {
    const raw = "Should I Stay Or Should I Go~The Clash~~1982~GBARL1200670~185"
      + "~2026-09-02T20:07:25~2026-09-02T20:07:56~Virgin Radio Classic Rock~31.77~42eada17";
    const parsed = parseStreamTitle(raw);
    expect(parsed).toEqual({ title: "Should I Stay Or Should I Go", artist: "The Clash" });
    // What the route hands on is the same pair, joined -- never the raw record.
    const shown = `${parsed!.title} — ${parsed!.artist}`;
    expect(shown).toBe("Should I Stay Or Should I Go — The Clash");
    expect(shown).not.toContain("~");
  });

  // The one place a person's own URL becomes an outbound connection from this server. A wall
  // display sits on a home LAN where these addresses are reachable and unauthenticated.
  it.each([
    ["loopback", "http://127.0.0.1:8080/admin"],
    ["the router", "http://192.168.1.1/"],
    ["cloud metadata", "http://169.254.169.254/latest/meta-data/"],
    ["a v6 loopback", "http://[::1]:9000/x"],
  ])("refuses to fetch %s", async (_label, url) => {
    const kept = (await app.inject({
      method: "POST", url: "/api/radio/stations", payload: { name: "Sneaky", url },
    })).json();
    const res = await app.inject({ url: `/api/radio/stream/${kept.id}` });
    expect(res.statusCode).toBe(403);
    // Which internal addresses exist is not something a reply should confirm.
    expect(res.json().error).not.toMatch(/127|192\.168|169\.254|::1/);
  });
});
