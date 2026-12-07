import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNowPlayingPoller, rmsTarget } from "./nowPlayingPoll.js";

const bbcStation = { id: 1, bearers: [{ kind: "ip", url: "http://x/live/ww/bbc_radio_two/x.m3u8" }], homepage: null };
const nonBbc = { id: 2, bearers: [{ kind: "ip", url: "http://ice/ClassicFM" }], homepage: null };
const stations = { get: (id: number) => (id === 1 ? bbcStation : id === 2 ? nonBbc : null) };

const playing = (workId: string) => ({ status: "playing", current: { workId } } as never);

describe("rmsTarget — which station, if any, to poll", () => {
  it("targets a playing BBC station, with its service id", () => {
    expect(rmsTarget(playing("station:1"), stations)).toEqual({ stationId: 1, serviceId: "bbc_radio_two" });
  });

  it("ignores a non-BBC station (it has ICY of its own)", () => {
    expect(rmsTarget(playing("station:2"), stations)).toBeNull();
  });

  it("ignores a library track", () => {
    expect(rmsTarget(playing("h1:abc"), stations)).toBeNull();
  });

  it("ignores anything not actively playing", () => {
    expect(rmsTarget({ status: "paused", current: { workId: "station:1" } } as never, stations)).toBeNull();
    expect(rmsTarget({ status: "stopped", current: null } as never, stations)).toBeNull();
  });
});

describe("the poller", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const build = (np: (id: string) => Promise<{ title: string; artist: string | null } | null>) => {
    const titles: { id: number; text: string }[] = [];
    const recorded: { id: number; title: string; artist: string | null }[] = [];
    const rms = { nowPlaying: vi.fn(np) };
    const history = { recordTrack: vi.fn((id: number, title: string, artist: string | null) => { recorded.push({ id, title, artist }); return null; }) };
    const poller = createNowPlayingPoller({
      rms: rms as never, stations: stations as never, history: history as never,
      onTitle: (id, text) => titles.push({ id, text }), intervalMs: 20_000,
    });
    return { poller, titles, recorded, rms };
  };

  it("fires immediately when a BBC station starts, then on the interval", async () => {
    const { poller, titles, rms } = build(async () => ({ title: "Song", artist: "Artist" }));
    poller.onPlayerState(playing("station:1"));
    await vi.advanceTimersByTimeAsync(0);          // the immediate poll
    expect(rms.nowPlaying).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(rms.nowPlaying).toHaveBeenCalledTimes(2);
    poller.stop();
  });

  it("feeds the live title in the same 'track — artist' shape as ICY, and records history", async () => {
    const { poller, titles, recorded } = build(async () => ({ title: "Everybody", artist: "Backstreet Boys" }));
    poller.onPlayerState(playing("station:1"));
    await vi.advanceTimersByTimeAsync(0);
    expect(titles[0]).toEqual({ id: 1, text: "Everybody — Backstreet Boys" });
    expect(recorded[0]).toEqual({ id: 1, title: "Everybody", artist: "Backstreet Boys" });
    poller.stop();
  });

  it("stops polling when playback moves off the BBC station", async () => {
    const { poller, rms } = build(async () => ({ title: "S", artist: "A" }));
    poller.onPlayerState(playing("station:1"));
    await vi.advanceTimersByTimeAsync(0);
    const at = rms.nowPlaying.mock.calls.length;
    poller.onPlayerState(playing("h1:track"));      // a library track now
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rms.nowPlaying.mock.calls.length).toBe(at);  // no further polls
    poller.stop();
  });

  it("restarts polling for a different BBC station", async () => {
    const three = { id: 3, bearers: [{ kind: "ip", url: "http://x/ww/bbc_6music/x.m3u8" }], homepage: null };
    const s = { get: (id: number) => (id === 1 ? bbcStation : id === 3 ? three : null) };
    const rms = { nowPlaying: vi.fn(async () => ({ title: "S", artist: "A" })) };
    const poller = createNowPlayingPoller({
      rms: rms as never, stations: s as never,
      history: { recordTrack: vi.fn(() => null) } as never,
      onTitle: () => {}, intervalMs: 20_000,
    });
    poller.onPlayerState(playing("station:1"));
    await vi.advanceTimersByTimeAsync(0);
    poller.onPlayerState(playing("station:3"));
    await vi.advanceTimersByTimeAsync(0);
    expect(rms.nowPlaying).toHaveBeenLastCalledWith("bbc_6music");
    poller.stop();
  });

  it("survives a failing poll without killing the timer", async () => {
    let fail = true;
    const { poller, rms } = build(async () => { if (fail) throw new Error("RMS down"); return { title: "S", artist: "A" }; });
    poller.onPlayerState(playing("station:1"));
    await vi.advanceTimersByTimeAsync(0);           // throws, swallowed
    fail = false;
    await vi.advanceTimersByTimeAsync(20_000);      // must still fire
    expect(rms.nowPlaying.mock.calls.length).toBeGreaterThanOrEqual(2);
    poller.stop();
  });

  it("does nothing on a null now-playing (talk on air)", async () => {
    const { poller, titles, recorded } = build(async () => null);
    poller.onPlayerState(playing("station:1"));
    await vi.advanceTimersByTimeAsync(0);
    expect(titles).toEqual([]);
    expect(recorded).toEqual([]);
    poller.stop();
  });

  it("refreshes the art store and reports the proxy path", async () => {
    const arts: { id: number; path: string | null }[] = [];
    const art = { refresh: vi.fn(async () => "/api/radio/nowplaying-art/1?v=abc"), clear: vi.fn() };
    const poller = createNowPlayingPoller({
      rms: { nowPlaying: vi.fn(async () => ({ title: "S", artist: "A", imageUrl: "https://ichef.bbci.co.uk/x.jpg" })) } as never,
      stations: stations as never, history: { recordTrack: vi.fn(() => null) } as never,
      onTitle: () => {}, art, onArt: (id, path) => arts.push({ id, path }), intervalMs: 20_000,
    });
    poller.onPlayerState(playing("station:1"));
    await vi.advanceTimersByTimeAsync(0);
    expect(art.refresh).toHaveBeenCalledWith(1, "https://ichef.bbci.co.uk/x.jpg");
    expect(arts[0]).toEqual({ id: 1, path: "/api/radio/nowplaying-art/1?v=abc" });
    poller.stop();
  });

  it("clears the held art when playback moves off the station", async () => {
    const art = { refresh: vi.fn(async () => "/api/radio/nowplaying-art/1?v=abc"), clear: vi.fn() };
    const poller = createNowPlayingPoller({
      rms: { nowPlaying: vi.fn(async () => ({ title: "S", artist: "A", imageUrl: "https://ichef.bbci.co.uk/x.jpg" })) } as never,
      stations: stations as never, history: { recordTrack: vi.fn(() => null) } as never,
      onTitle: () => {}, art, onArt: () => {}, intervalMs: 20_000,
    });
    poller.onPlayerState(playing("station:1"));
    await vi.advanceTimersByTimeAsync(0);
    poller.onPlayerState(playing("h1:track"));
    expect(art.clear).toHaveBeenCalledWith(1);
    poller.stop();
  });
});
