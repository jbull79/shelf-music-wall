import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { migrate, openDb, type Database } from "./db/index.js";
import { createCatalogStore } from "./catalog/store.js";
import { createStars } from "./collection/stars.js";
import { createDeviceStore, type DeviceStore } from "./auth/deviceStore.js";
import { createPairingStore, type PairingStore } from "./auth/pairingStore.js";
import { buildCompanion } from "./companion.js";
import { createMediaSessions } from "./player/mediaSessions.js";
import type { LibraryProvider } from "./library/types.js";
import { createPlaylists } from "./collection/playlists.js";
import { createStations } from "./radio/stations.js";
import { createWsHub, UNPAIRED_CLOSE } from "./api/ws.js";
import type { DestinationRouter } from "./player/routing.js";
import { createPodcasts } from "./podcasts/store.js";
import { registerControlRoutes } from "./index.js";

let dir: string; let db: Database; let devices: DeviceStore; let pairing: PairingStore;
let store: ReturnType<typeof createCatalogStore>; let stars: ReturnType<typeof createStars>;
let token: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-companion-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("./db/migrations", import.meta.url).pathname });
  store = createCatalogStore(db);
  stars = createStars(db);
  devices = createDeviceStore(db);
  pairing = createPairingStore(db);
  token = devices.add("phone", 1000).token;
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

function app(extra: Partial<Parameters<typeof buildCompanion>[0]> = {}) {
  return buildCompanion({
    devices, pairing, now: () => 1000,
    read: { store, stars, db, playlists: createPlaylists(db), stations: createStations(db) },
    ...extra,
  });
}
const auth = () => ({ authorization: `Bearer ${token}` });

describe("the companion surface", () => {
  it("serves a read to a paired device", async () => {
    const res = await app().inject({ method: "GET", url: "/api/shelf", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("albums");
  });

  it("says whether an album itself is starred, so the phone can star and unstar it", async () => {
    store.upsertAlbum({ workId: "h1:a", albumArtist: "A", title: "T", year: 2000, trackCount: 0, durationS: 0, upstreamId: "a", artHash: null, sourceId: 1, missingSince: null, genre: null });
    stars.set("h1:a", "album", true);
    const res = await app().inject({ method: "GET", url: "/api/album/h1:a", headers: auth() });
    expect(res.json()).toMatchObject({ albumStarred: true });
  });

  it("refuses the same read without a token", async () => {
    const res = await app().inject({ method: "GET", url: "/api/shelf" });
    expect(res.statusCode).toBe(401);
  });

  it("leaves the claim route open (no token needed)", async () => {
    const { nonce } = pairing.start(1000, 60_000);
    const res = await app().inject({ method: "POST", url: "/api/pairing/claim", payload: { nonce } });
    expect(res.statusCode).toBe(200);
  });

  it("does NOT expose admin routes — settings PUT is not registered", async () => {
    const res = await app().inject({
      method: "PUT", url: "/api/settings/spine_theme", headers: auth(), payload: { value: "slice" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("does NOT let a phone change a speaker's loudest level -- the wall sets it, the phone is held to it", async () => {
    const player = { getState: () => ({}), setVolumeMax: vi.fn() } as unknown as NonNullable<Parameters<typeof buildCompanion>[0]["player"]>;
    const res = await app({ player }).inject({ method: "POST", url: "/api/player/volume-max", headers: auth(), payload: { level: 1 } });
    expect(res.statusCode).toBe(404);
  });

  it("does NOT expose storage routes", async () => {
    const res = await app().inject({ method: "GET", url: "/api/storage/sources", headers: auth() });
    expect(res.statusCode).toBe(404);
  });

  it("does NOT expose Bluetooth routes", async () => {
    expect((await app().inject({ method: "GET", url: "/api/bluetooth", headers: auth() })).statusCode).toBe(404);
    expect((await app().inject({ method: "GET", url: "/api/bluetooth/codec?address=AA:AA:AA:AA:AA:AA", headers: auth() })).statusCode).toBe(404);
    expect((await app().inject({ method: "POST", url: "/api/bluetooth/codec", headers: auth(), payload: { address: "AA:AA:AA:AA:AA:AA", codec: "ldac" } })).statusCode).toBe(404);
  });
});

describe("the session media route on the companion (P8 Phase 2)", () => {
  const library: LibraryProvider = {
    async *listAlbums() {}, getAlbum: async () => { throw new Error("unused"); },
    streamUrl: () => "http://nd:4533/rest/stream.view?t=secret&id=u-track", artUrl: () => "",
    fetchArt: async () => Buffer.alloc(0), health: async () => ({ ok: true }),
  };
  const fetchImpl = vi.fn(async () => new Response("AUDIO", {
    status: 200, headers: { "content-type": "audio/mpeg" },
  })) as unknown as typeof fetch;

  beforeEach(() => {
    store.upsertAlbum({
      workId: "h1:alb", albumArtist: "R", title: "A", year: 2007, trackCount: 1,
      durationS: 200, upstreamId: "u1", artHash: null, sourceId: 1, missingSince: null,
    });
    store.upsertTrack({
      workId: "h1:tr0", albumWorkId: "h1:alb", title: "T", artist: "R", disc: 1, track: 1,
      durationS: 200, upstreamId: "u-track", missingSince: null,
    });
  });

  const withMedia = (sessions: ReturnType<typeof createMediaSessions>) => buildCompanion({
    devices, pairing, read: { store, stars, db },
    media: { store, db, library, mediaSessions: sessions, fetchImpl },
    now: () => 1000,
  });

  it("serves a session's track without a device token -- a speaker has none", async () => {
    const sessions = createMediaSessions();
    const t = sessions.open(["h1:tr0"]);
    const res = await withMedia(sessions).inject({ method: "GET", url: `/media/${t}/h1:tr0` });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("AUDIO");
  });

  it("404s a token the session does not hold", async () => {
    const sessions = createMediaSessions();
    sessions.open(["h1:tr0"]);
    const res = await withMedia(sessions).inject({ method: "GET", url: "/media/nope/h1:tr0" });
    expect(res.statusCode).toBe(404);
  });

  it("still 401s a guarded data route without a token", async () => {
    const res = await withMedia(createMediaSessions()).inject({ method: "GET", url: "/api/shelf" });
    expect(res.statusCode).toBe(401);
  });

  it("does NOT expose the unauthenticated catalogue stream -- that stays on the loopback kiosk", async () => {
    const res = await withMedia(createMediaSessions()).inject({ method: "GET", url: "/api/stream/h1:tr0", headers: auth() });
    expect(res.statusCode).toBe(404);
  });
});

describe("what the phone remote reads", () => {
  it.each(["/api/search?q=rain", "/api/playlists", "/api/radio/stations"])("serves %s to a paired device only", async (url) => {
    expect((await app().inject({ url })).statusCode).toBe(401);
    const res = await app().inject({ url, headers: auth() });
    expect(res.statusCode).toBe(200);
  });

  it("returns the rich search shape", async () => {
    const res = await app().inject({ url: "/api/search?q=x", headers: auth() });
    expect(Object.keys(res.json()).sort()).toEqual(["albums", "artists", "songs"]);
  });

  it("404s an unknown playlist", async () => {
    expect((await app().inject({ url: "/api/playlists/999", headers: auth() })).statusCode).toBe(404);
  });

  it.each(["/api/sync", "/api/hidden", "/api/settings", "/api/storage/sources", "/api/pairing/devices"])(
    "still does not expose kiosk-only %s", async (url) => {
      expect((await app().inject({ url, headers: auth() })).statusCode).toBe(404);
    });
});

describe("destinations on the companion", () => {
  const router: DestinationRouter = {
    list: () => [], current: () => "browser",
    select: vi.fn(async () => ({ ok: true })), restore: vi.fn(async () => {}), stop: vi.fn(),
  };

  it("lists destinations to a paired device only", async () => {
    expect((await app({ destinations: router }).inject({ url: "/api/destinations" })).statusCode).toBe(401);
    expect((await app({ destinations: router }).inject({ url: "/api/destinations", headers: auth() })).statusCode).toBe(200);
  });

  it("refuses a destination switch without a token", async () => {
    const res = await app({ destinations: router }).inject({
      method: "POST", url: "/api/player/destination", payload: { id: "sonos-1" },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe("cover art on the companion", () => {
  it("serves a cover without a token (an <img> cannot send one) and 404s the rest", async () => {
    const cover = join(dir, "cover.jpg");
    await writeFile(cover, Buffer.from([0xff, 0xd8, 0xff]));
    const artCache = { coverPath: (w: string) => (w === "h1:alb" ? cover : join(dir, "nope.jpg")) };
    const a = app({ artCache });
    expect((await a.inject({ url: "/api/art/cover/h1:alb/small.jpg" })).statusCode).toBe(200);
    expect((await a.inject({ url: "/api/art/cover/h1:other/small.jpg" })).statusCode).toBe(404);
    expect((await a.inject({ url: "/api/art/cover/h1:alb/huge.jpg" })).statusCode).toBe(404);
  });
});

describe("now-playing art on the companion", () => {
  it("is reachable without a token (a proxied <img>, same as cover art)", async () => {
    const nowPlayingArt = { get: () => null };
    const res = await app({ nowPlayingArt }).inject({ url: "/api/radio/nowplaying-art/1" });
    expect(res.statusCode).not.toBe(401);
    expect(res.statusCode).toBe(404);
  });
});

describe("the remote bundle", () => {
  async function remoteRoot(): Promise<string> {
    const root = join(dir, "remote");
    await mkdir(root);
    await writeFile(join(root, "index.html"), "remote");
    await writeFile(join(root, "remote.webmanifest"), "{}");
    return root;
  }

  it("serves the remote at /, for the pairing QR's /pair#<nonce>, and for deep links", async () => {
    const a = app({ remoteRoot: await remoteRoot() });
    expect((await a.inject({ url: "/" })).body).toBe("remote");
    expect((await a.inject({ url: "/pair" })).body).toBe("remote");
    expect((await a.inject({ url: "/api/nope" })).statusCode).toBe(404);
  });

  it("still opens the remote from a home-screen icon saved on /remote.html", async () => {
    const res = await app({ remoteRoot: await remoteRoot() }).inject({ url: "/remote.html" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("remote");
  });

  it("serves the manifest and icons beside it", async () => {
    const res = await app({ remoteRoot: await remoteRoot() }).inject({ url: "/remote.webmanifest" });
    expect(res.statusCode).toBe(200);
  });
});

describe("the companion socket", () => {
  it("authenticates with a device token and closes 4401 on a bad one", async () => {
    const hub = createWsHub({
      getState: () => ({ status: "stopped", positionS: 0, index: -1, current: null, queue: [],
        sink: "This screen", liveTitle: null, liveArt: null, volume: 1, audioOutput: "ok" }),
    });
    const a = app({ ws: hub });
    await a.listen({ port: 0, host: "127.0.0.1" });
    const addr = a.server.address();
    const url = `ws://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/api/ws`;

    const good = new WebSocket(url);
    const got = new Promise<string>((r) => good.once("message", (m) => r(String(m))));
    await new Promise((r) => good.once("open", r));
    good.send(JSON.stringify({ type: "auth", token }));
    expect(JSON.parse(await got).type).toBe("state");
    good.close();

    const bad = new WebSocket(url);
    const closed = new Promise<number>((r) => bad.once("close", (c) => r(c)));
    await new Promise((r) => bad.once("open", r));
    bad.send(JSON.stringify({ type: "auth", token: "nope" }));
    expect(await closed).toBe(UNPAIRED_CLOSE);
    await a.close();
  });
});

describe("podcasts on the companion", () => {
  it("lists shows to a paired device, and refuses without a token", async () => {
    const podcasts = createPodcasts(db);
    podcasts.setEnabled(true);
    podcasts.subscribe({ feedUrl: "https://f/rss", title: "Show", author: null, description: null, artworkUrl: null });
    const a = app({ read: { store, stars, db, podcasts } });
    const res = await a.inject({ url: "/api/podcasts/shows", headers: auth() });
    expect(res.json()).toMatchObject({ enabled: true, shows: [{ title: "Show" }] });
    expect((await a.inject({ url: "/api/podcasts/shows" })).statusCode).toBe(401);
  });

  it("does not let a phone subscribe or change podcast settings", async () => {
    const podcasts = createPodcasts(db);
    const a = app({ read: { store, stars, db, podcasts } });
    expect((await a.inject({ method: "POST", url: "/api/podcasts/shows", headers: auth(), payload: { feedUrl: "https://f/rss" } })).statusCode).toBe(404);
    expect((await a.inject({ method: "PUT", url: "/api/podcasts/settings", headers: auth(), payload: { enabled: true } })).statusCode).toBe(404);
  });
});

describe("full control from a paired phone (the owner 2026-11-02)", () => {
  function controlled() {
    const playlists = createPlaylists(db); const stations = createStations(db); const podcasts = createPodcasts(db);
    return app({
      read: { store, stars, db, playlists, stations, podcasts },
      control: (scoped) => registerControlRoutes(scoped, { store, stars, db, playlists, stations, podcasts }, { phone: true }),
    });
  }

  it("boots with the now-playing art route and the radio routes both on it (review C1)", async () => {
    const stations = createStations(db);
    const nowPlayingArt = { fetch: vi.fn() } as never;
    const a = app({ nowPlayingArt, read: { store, stars, db, stations }, control: (scoped) => registerControlRoutes(scoped, { store, stars, db, stations, nowPlayingArt }, { phone: true }) });
    await expect(a.ready()).resolves.toBeDefined();
  });

  it("keeps a station from the directory but never a hand-typed address from the phone (review M1)", async () => {
    const a = controlled();
    const res = await a.inject({ method: "POST", url: "/api/radio/stations", headers: auth(), payload: { name: "Router", url: "http://192.168.1.1/admin" } });
    expect(res.statusCode).toBe(403);
  });

  it("keeps the wall's own updates off the phone", async () => {
    const a = controlled();
    expect((await a.inject({ method: "PUT", url: "/api/settings/auto_update", headers: auth(), payload: { value: "on" } })).statusCode).toBe(403);
    expect((await a.inject({ method: "PUT", url: "/api/settings/auto_update_at", headers: auth(), payload: { value: "03:00" } })).statusCode).toBe(403);
  });

  it("stars, changes the wall's settings, edits playlists, keeps stations and podcasts, reaches Bluetooth", async () => {
    const a = controlled();
    const go = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => a.inject({ method, url, headers: auth(), ...(payload ? { payload } : {}) });
    expect((await go("POST", "/api/stars", { workId: "h1:x", kind: "album", starred: true })).statusCode).toBe(200);
    expect(stars.starredAlbumIds().has("h1:x")).toBe(true);
    expect((await go("PUT", "/api/settings/spine_theme", { value: "slice" })).statusCode).toBe(200);
    expect((await go("PUT", "/api/settings/not_a_setting", { value: "x" })).statusCode).toBe(400);
    expect((await go("POST", "/api/playlists", { name: "Mix" })).statusCode).toBe(200);
    expect((await go("GET", "/api/playlists")).json().playlists.map((p: { name: string }) => p.name)).toContain("Mix");
    expect((await go("GET", "/api/radio/stations")).statusCode).toBe(200);
    expect((await go("PUT", "/api/podcasts/settings", { enabled: true })).statusCode).toBe(200);
    expect((await go("GET", "/api/bluetooth")).json()).toMatchObject({ available: false });
  });

  it("tells the walls something changed after a change from the phone, so they fetch their shelves again", async () => {
    const ws = { attach: async () => {}, broadcastState: vi.fn(), broadcastChanged: vi.fn() };
    const playlists = createPlaylists(db);
    const bluetooth = { scan: async () => ({ ok: true as const }) } as never;
    const a = app({ ws, read: { store, stars, db, playlists }, control: (scoped) => registerControlRoutes(scoped, { store, stars, db, playlists, bluetooth }) });
    await a.inject({ method: "GET", url: "/api/playlists", headers: auth() });
    await a.inject({ method: "POST", url: "/api/playlists", headers: auth(), payload: { name: "" } });
    expect(ws.broadcastChanged).not.toHaveBeenCalled();
    await a.inject({ method: "POST", url: "/api/stars", headers: auth(), payload: { workId: "h1:x", kind: "album", starred: true } });
    expect(ws.broadcastChanged).toHaveBeenCalledTimes(1);
    // nothing the wall shows: no refresh (review M6)
    await a.inject({ method: "POST", url: "/api/bluetooth/scan", headers: auth() });
    expect(ws.broadcastChanged).toHaveBeenCalledTimes(1);
  });

  it("still needs the pairing, and still keeps the admin routes off the phone", async () => {
    const a = controlled();
    expect((await a.inject({ method: "POST", url: "/api/stars", payload: { workId: "h1:x", kind: "album", starred: true } })).statusCode).toBe(401);
    expect((await a.inject({ method: "PUT", url: "/api/settings/spine_theme", payload: { value: "slice" } })).statusCode).toBe(401);
    expect((await a.inject({ method: "GET", url: "/api/storage/sources", headers: auth() })).statusCode).toBe(404);
    expect((await a.inject({ method: "POST", url: "/api/system/update", headers: auth() })).statusCode).toBe(404);
  });
});

describe("network settings on the companion", () => {
  const network = {
    status: async () => ({ nm: false, wired: { present: false, connected: false, address: null }, wifi: { present: false, enabled: false, held: false, ssid: null, signal: null, address: null }, offWhenCabled: true, scanning: false, networks: [], tailscale: { state: "unavailable" as const, tailnet: null, address: null, loginUrl: null } }),
    scan: vi.fn(async () => ({ ok: true as const })), setWifi: vi.fn(async () => ({ ok: true as const })),
    join: vi.fn(async () => ({ ok: true as const })), forget: vi.fn(async () => ({ ok: true as const })),
    setOffWhenCabled: vi.fn(async () => ({ ok: true as const })), tailscale: vi.fn(async () => ({ ok: true as const })),
  };

  it("serves the Network screen to a paired phone only", async () => {
    expect((await app({ network }).inject({ url: "/api/network" })).statusCode).toBe(401);
    const res = await app({ network }).inject({ method: "POST", url: "/api/network/join", payload: { ssid: "x", password: "y" } });
    expect(res.statusCode).toBe(401);
    expect(network.join).not.toHaveBeenCalled();
    expect((await app({ network }).inject({ url: "/api/network", headers: auth() })).json()).toMatchObject({ available: true });
  });

  it("answers not available, guarded, when there is no helper", async () => {
    expect((await app().inject({ url: "/api/network", headers: auth() })).json()).toMatchObject({ available: false });
  });
});
