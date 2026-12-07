import { describe, expect, it, vi } from "vitest";
import { createRemoteApi, QueueChanged, readToken, RequestFailed, Unpaired } from "./remoteApi.js";

const reply = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

describe("remoteApi", () => {
  it("sends the device token on every call", async () => {
    const f = reply(200, { albums: [] });
    await createRemoteApi("tok", f as unknown as typeof fetch).shelf();
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
  });

  it("sends JSON bodies with a content type", async () => {
    const f = reply(200, {});
    await createRemoteApi("tok", f as unknown as typeof fetch).move(3, 1, "w");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/player/queue/move");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ from: 3, to: 1, workId: "w" });
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
  });

  it("turns 401 into Unpaired", async () => {
    await expect(createRemoteApi("t", reply(401, { error: "unpaired" }) as unknown as typeof fetch).shelf())
      .rejects.toBeInstanceOf(Unpaired);
  });

  it("turns a 409 carrying state into QueueChanged", async () => {
    const state = { queue: [], status: "stopped" };
    const err = await createRemoteApi("t", reply(409, { error: "queue changed", state }) as unknown as typeof fetch)
      .remove(1, "w").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QueueChanged);
    expect((err as QueueChanged).state).toEqual(state);
  });

  it("turns other failures into RequestFailed with the server's words", async () => {
    const err = await createRemoteApi("t", reply(409, { error: "Kitchen is off" }) as unknown as typeof fetch)
      .setDestination("sonos:1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RequestFailed);
    expect((err as RequestFailed).message).toBe("Kitchen is off");
  });

  it("encodes search queries", async () => {
    const f = reply(200, { albums: [], songs: [], artists: [] });
    await createRemoteApi("t", f as unknown as typeof fetch).search("AC/DC & co");
    const [url] = f.mock.calls[0] as unknown as [string];
    expect(url).toBe("/api/search?q=AC%2FDC%20%26%20co");
  });

  it("reads no token when storage throws (private mode)", () => {
    expect(readToken({ getItem: () => { throw new Error("denied"); } })).toBeNull();
  });

  it("plays an episode", async () => {
    const f = reply(200, {});
    await createRemoteApi("tok", f as unknown as typeof fetch).playEpisode(7);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/player/play-episode");
    expect(JSON.parse(String(init.body))).toEqual({ episodeId: 7 });
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
  });

  it("enqueues an episode", async () => {
    const f = reply(200, {});
    await createRemoteApi("tok", f as unknown as typeof fetch).enqueueEpisode(7, "last");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/player/queue");
    expect(JSON.parse(String(init.body))).toEqual({ workId: "episode:7", kind: "episode", where: "last" });
  });

  it("fetches podcast shows", async () => {
    const f = reply(200, { enabled: true, shows: [] });
    await createRemoteApi("tok", f as unknown as typeof fetch).podcastShows();
    const [url] = f.mock.calls[0] as unknown as [string];
    expect(url).toBe("/api/podcasts/shows");
  });

  it("reads the network and sends each change to its route", async () => {
    const f = reply(200, { ok: true });
    const api = createRemoteApi("tok", f as unknown as typeof fetch);
    await api.network();
    await api.networkScan();
    await api.setWifi(false);
    await api.joinWifi("Home Wi-Fi", "pw");
    await api.joinWifi("Cafe");
    await api.forgetWifi("Cafe");
    await api.setOffWhenCabled(true);
    await api.tailscale("logout");
    const calls = (f.mock.calls as unknown as [string, RequestInit][]).map(([u, i]) => [u, i.method ?? "GET", i.body === undefined ? undefined : JSON.parse(String(i.body))]);
    expect(calls).toEqual([
      ["/api/network", "GET", undefined],
      ["/api/network/scan", "POST", undefined],
      ["/api/network/wifi", "POST", { on: false }],
      ["/api/network/join", "POST", { ssid: "Home Wi-Fi", password: "pw" }],
      ["/api/network/join", "POST", { ssid: "Cafe" }],
      ["/api/network/forget", "POST", { ssid: "Cafe" }],
      ["/api/network/off-when-cabled", "POST", { on: true }],
      ["/api/network/tailscale", "POST", { action: "logout" }],
    ]);
  });

  it("reaches the wall's control routes: stars, modes, playlists, stations, podcasts, Bluetooth, settings", async () => {
    const f = reply(200, {});
    const api = createRemoteApi("t", f as unknown as typeof fetch);
    await api.star("h1:a", "album", true);
    await api.setShuffle(true);
    await api.setRepeat("one");
    await api.createPlaylist("Mix");
    await api.addToPlaylist(4, "h1:t", "track");
    await api.renamePlaylist(4, "Mix 2");
    await api.removeFromPlaylist(4, 2, "h1:t");
    await api.deletePlaylist(4);
    await api.searchStations("jazz fm");
    await api.keepStation("rb:1");
    await api.forgetStation(7);
    await api.searchPodcasts("history");
    await api.subscribe("https://f/rss");
    await api.unsubscribe(3);
    await api.setPodcastsEnabled(true);
    await api.bluetooth();
    await api.btScan();
    await api.bt("pair", "AA:BB:CC:DD:EE:FF");
    await api.settings();
    await api.setSetting("gapless", "on");
    const calls = (f.mock.calls as unknown as [string, RequestInit][]).map(([u, i]) => `${i.method ?? "GET"} ${u} ${i.body ?? ""}`.trim());
    expect(calls).toEqual([
      'POST /api/stars {"workId":"h1:a","kind":"album","starred":true}',
      'POST /api/player/shuffle {"on":true}',
      'POST /api/player/repeat {"mode":"one"}',
      'POST /api/playlists {"name":"Mix"}',
      'POST /api/playlists/4/items {"workId":"h1:t","kind":"track"}',
      'PATCH /api/playlists/4 {"name":"Mix 2"}',
      'DELETE /api/playlists/4/items/2 {"workId":"h1:t"}',
      "DELETE /api/playlists/4",
      "GET /api/radio/search?name=jazz%20fm&limit=30",
      'POST /api/radio/stations {"ref":"rb:1"}',
      "DELETE /api/radio/stations/7",
      "GET /api/podcasts/search?q=history",
      'POST /api/podcasts/shows {"feedUrl":"https://f/rss"}',
      "DELETE /api/podcasts/shows/3",
      'PUT /api/podcasts/settings {"enabled":true}',
      "GET /api/bluetooth",
      "POST /api/bluetooth/scan",
      'POST /api/bluetooth/pair {"address":"AA:BB:CC:DD:EE:FF"}',
      "GET /api/settings",
      'PUT /api/settings/gapless {"value":"on"}',
    ]);
  });
});
