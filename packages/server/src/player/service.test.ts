import { endedEarly } from "../library/cutShort.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCatalogStore } from "../catalog/store.js";
import { createPlaylists } from "../collection/playlists.js";
import { createStars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { createStations } from "../radio/stations.js";
import { createPodcasts } from "../podcasts/store.js";
import { recordingSink } from "../sinks/testSink.js";
import type { SinkCommand } from "../sinks/types.js";
import { createNoOutputSink } from "../sinks/none.js";
import { createPlayerService, PLAY_FAILED, WAITING_FOR_MUSIC } from "./service.js";
import type { MusicConnection, NotAnswering } from "./musicConnection.js";

let dir: string; let db: Database;

function seed(db: Database): void {
  const store = createCatalogStore(db);
  store.upsertAlbum({
    workId: "h1:alb", albumArtist: "Radiohead", title: "In Rainbows", year: 2007,
    trackCount: 3, durationS: 600, upstreamId: "u1", artHash: null, sourceId: 1, missingSince: null,
  });
  ["Nude", "Reckoner", "Videotape"].forEach((t, i) => {
    store.upsertTrack({
      workId: `h1:tr${i}`, albumWorkId: "h1:alb", title: t, artist: "Radiohead",
      disc: 1, track: i + 1, durationS: 200, upstreamId: `s${i}`, missingSince: null,
    });
  });
}

function build(onChange = vi.fn(), opts: { healStation?: (id: number) => Promise<boolean>; podcasts?: ReturnType<typeof createPodcasts>; connection?: MusicConnection; log?: (m: string) => void; rand?: () => number } = {}) {
  const commands: unknown[] = [];
  const sink = recordingSink((cmd) => commands.push(cmd));
  const stations = createStations(db);
  const svc = createPlayerService({
    db, store: createCatalogStore(db), stars: createStars(db),
    playlists: createPlaylists(db), stations, sink, onChange,
    ...(opts.healStation ? { healStation: opts.healStation } : {}),
    ...(opts.podcasts ? { podcasts: opts.podcasts } : {}),
    ...(opts.connection ? { connection: opts.connection } : {}),
    ...(opts.log ? { log: opts.log } : {}),
    ...(opts.rand ? { rand: opts.rand } : {}),
  });
  return { svc, commands, onChange, stations };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-psvc-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  seed(db);
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

describe("player service", () => {
  it("plays a whole album in track order", () => {
    const { svc } = build();
    svc.playAlbum("h1:alb", "all");
    const s = svc.getState();
    expect(s.status).toBe("playing");
    expect(s.queue.map((q) => q.title)).toEqual(["Nude", "Reckoner", "Videotape"]);
    expect(s.current!.title).toBe("Nude");
  });

  it("exposes a stream path, never an upstream URL", () => {
    const { svc } = build();
    svc.playAlbum("h1:alb", "all");
    expect(svc.getState().current!.streamPath).toBe("/api/stream/h1:tr0");
  });

  it("plays only starred tracks in favourites mode", () => {
    const { svc } = build();
    createStars(db).set("h1:tr2", "track", true);
    createStars(db).set("h1:tr0", "track", true);
    svc.playAlbum("h1:alb", "favourites");
    expect(svc.getState().queue.map((q) => q.title)).toEqual(["Nude", "Videotape"]);
  });

  it("does nothing in favourites mode when nothing is starred", () => {
    const { svc } = build();
    svc.playAlbum("h1:alb", "favourites");
    expect(svc.getState().status).toBe("stopped");
  });

  it("skips tracks marked missing", () => {
    const { svc } = build();
    db.prepare("UPDATE tracks SET missing_since = '2026-01-01' WHERE work_id = 'h1:tr1'").run();
    svc.playAlbum("h1:alb", "all");
    expect(svc.getState().queue.map((q) => q.title)).toEqual(["Nude", "Videotape"]);
  });

  it("sends a load command to the sink when playback starts", () => {
    const { svc, commands } = build();
    svc.playAlbum("h1:alb", "all");
    expect(commands[0]).toMatchObject({ type: "load", streamUrl: "/api/stream/h1:tr0" });
  });

  it("enqueues an album next without interrupting the current track", () => {
    const { svc } = build();
    svc.playTrack("h1:tr0");
    svc.enqueue("h1:alb", "album", "next");
    const s = svc.getState();
    expect(s.current!.title).toBe("Nude");
    expect(s.queue).toHaveLength(4);
  });

  it("notifies on every state change", () => {
    const onChange = vi.fn();
    const { svc } = build(onChange);
    svc.playAlbum("h1:alb", "all");
    svc.pause();
    svc.resume();
    expect(onChange.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("advances when the client reports the track ended", () => {
    const { svc } = build();
    svc.playAlbum("h1:alb", "all");
    svc.trackEnded();
    expect(svc.getState().current!.title).toBe("Reckoner");
  });

  it("records position reports without emitting a load command", () => {
    const { svc, commands } = build();
    svc.playAlbum("h1:alb", "all");
    const before = commands.length;
    svc.reportPosition(42);
    expect(svc.getState().positionS).toBe(42);
    expect(commands.length).toBe(before);
  });

  it("persists the queue and restores it after a restart", () => {
    const { svc } = build();
    svc.playAlbum("h1:alb", "all");
    svc.next();

    const fresh = build().svc;
    fresh.restore();
    const s = fresh.getState();
    expect(s.queue.map((q) => q.title)).toEqual(["Nude", "Reckoner", "Videotape"]);
    expect(s.current!.title).toBe("Reckoner");
    // A restored player waits rather than blasting music at whoever walks past.
    expect(s.status).toBe("paused");
  });

  it("plays on into the next discs of a set stored as one album per disc", () => {
    const store = createCatalogStore(db);
    const album = (workId: string, title: string, artist = "Various") => {
      store.upsertAlbum({ workId, albumArtist: artist, title, year: 2003, trackCount: 1, durationS: 200, upstreamId: workId, artHash: null, sourceId: 1, missingSince: null });
      store.upsertTrack({ workId: `${workId}:t`, albumWorkId: workId, title: `${title} song`, artist, disc: 1, track: 1, durationS: 200, upstreamId: `${workId}:t`, missingSince: null });
    };
    album("h1:n2", "Now 55 - CD 2");
    album("h1:n1", "Now 55 - CD 1");
    album("h1:n3", "Now 55 (Disc 3)");
    album("h1:o2", "Now 56 - CD 2");
    album("h1:x2", "Now 55 - CD 2", "Someone Else");
    const { svc } = build();
    svc.playAlbum("h1:n1", "all");
    expect(svc.getState().queue.map((q) => q.workId)).toEqual(["h1:n1:t", "h1:n2:t", "h1:n3:t"]);
    svc.playAlbum("h1:n2", "all");
    expect(svc.getState().queue.map((q) => q.workId)).toEqual(["h1:n2:t", "h1:n3:t"], "from disc 2 on, never back");
    svc.playAlbum("h1:alb", "all");
    expect(svc.getState().queue).toHaveLength(3, "an ordinary album is just itself");
  });

  describe("gapless and volume levelling", () => {
    const setSetting = (key: string, value: string) =>
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
    function gaplessBuild() {
      const commands: SinkCommand[] = [];
      const sink = recordingSink((cmd) => commands.push(cmd), "test", { gapless: true });
      const svc = createPlayerService({
        db, store: createCatalogStore(db), stars: createStars(db), playlists: createPlaylists(db),
        stations: createStations(db), sink, onChange: vi.fn(),
      });
      return { svc, commands };
    }
    const types = (c: SinkCommand[]) => c.map((x) => x.type);

    it("with gapless on, the next song is handed over ahead and plays on without a reload", () => {
      setSetting("gapless", "on");
      const { svc, commands } = gaplessBuild();
      svc.playAlbum("h1:alb", "all");
      expect(commands.map((c) => [c.type, c.track?.workId])).toEqual([["load", "h1:tr0"], ["preload", "h1:tr1"]]);
      commands.length = 0;
      svc.reportPosition(199);
      svc.trackEnded();
      expect(svc.getState().current!.workId).toBe("h1:tr1");
      expect(commands.map((c) => [c.type, c.track?.workId])).toEqual([["preload", "h1:tr2"]], "no load: the sink is already playing it");
      commands.length = 0;
      svc.reportPosition(199);
      svc.trackEnded();
      expect(commands, "the last song: nothing more to hand over").toEqual([]);
    });

    it("a skip still loads, and the hand-over follows the new song", () => {
      setSetting("gapless", "on");
      const { svc, commands } = gaplessBuild();
      svc.playAlbum("h1:alb", "all");
      commands.length = 0;
      svc.next();
      expect(commands.map((c) => [c.type, c.track?.workId])).toEqual([["load", "h1:tr1"], ["preload", "h1:tr2"]]);
    });

    it("with gapless off, or a sink that cannot, nothing is handed over", () => {
      const { svc, commands } = gaplessBuild();
      svc.playAlbum("h1:alb", "all");
      expect(types(commands)).toEqual(["load"]);
      setSetting("gapless", "on");
      const plain = build();
      plain.svc.playAlbum("h1:alb", "all");
      expect(plain.commands.map((c) => (c as SinkCommand).type)).toEqual(["load"]);
    });

    it("levels by album for an album, by song otherwise, as the setting says", () => {
      const { svc, commands } = gaplessBuild();
      svc.playAlbum("h1:alb", "all");
      expect(commands.at(-1)!.levelling).toBe("album");
      svc.playTrack("h1:tr2");
      expect(commands.at(-1)!.levelling).toBe("track");
      setSetting("volume_levelling", "off");
      svc.playAlbum("h1:alb", "all");
      expect(commands.at(-1)!.levelling).toBe("no");
      setSetting("volume_levelling", "track");
      svc.stop(); // the same song again is not a new load
      svc.playAlbum("h1:alb", "all");
      expect(commands.at(-1)!.levelling).toBe("track");
    });
  });

  it("each speaker keeps its own volume, and a new one starts no louder than 40 %", async () => {
    const { svc } = build();
    const a = recordingSink(() => {}, "Headphones");
    const b = recordingSink(() => {}, "Kitchen");
    await svc.setSink(a);
    svc.setVolume(0.8);
    await svc.setSink(b);
    expect(svc.getState().volume).toBe(0.4);
    svc.setVolume(0.25);
    await svc.setSink(a);
    expect(svc.getState().volume).toBe(0.8);
    await svc.setSink(b);
    expect(svc.getState().volume).toBe(0.25);
    const fresh = build().svc; // the restart comes back on its own sink's level
    expect(fresh.getState().volume).toBe(0.25);
  });

  it("a speaker's loudest level caps its volume, and is kept for that speaker only", async () => {
    const { svc } = build();
    const a = recordingSink(() => {}, "Headphones");
    const b = recordingSink(() => {}, "Kitchen");
    await svc.setSink(a);
    expect(svc.getState().volumeMax).toBe(1);
    svc.setVolume(0.9);
    svc.setVolumeMax(0.6);
    expect(svc.getState()).toMatchObject({ volume: 0.6, volumeMax: 0.6 }); // turned down to it
    svc.setVolume(1);
    expect(svc.getState().volume).toBe(0.6);
    await svc.setSink(b);
    expect(svc.getState().volumeMax).toBe(1);
    svc.setVolume(0.8);
    expect(svc.getState().volume).toBe(0.8);
    await svc.setSink(a);
    expect(svc.getState()).toMatchObject({ volume: 0.6, volumeMax: 0.6 });
    svc.setVolumeMax(0.01);
    expect(svc.getState().volumeMax).toBe(0.1); // never so low it seems broken
    build().svc.setVolumeMax(0.7);
    expect(build().svc.getState()).toMatchObject({ volumeMax: 0.7 }); // a restart keeps it
  });

  describe("shuffle and repeat", () => {
    const ids = (svc: ReturnType<typeof build>["svc"]) => svc.getState().queue.map((q) => q.workId);

    it("shuffle mixes what is to come, and off puts it back", () => {
      const { svc } = build(vi.fn(), { rand: () => 0 });
      svc.playAlbum("h1:alb", "all");
      svc.setShuffle(true);
      expect(svc.getState()).toMatchObject({ shuffle: true });
      expect(ids(svc)).toEqual(["h1:tr0", "h1:tr2", "h1:tr1"]);
      svc.setShuffle(false);
      expect(ids(svc)).toEqual(["h1:tr0", "h1:tr1", "h1:tr2"]);
      expect(svc.getState().shuffle).toBe(false);
    });

    it("an album played with shuffle on starts anywhere and plays all of it", () => {
      const { svc } = build(vi.fn(), { rand: () => 0 });
      svc.setShuffle(true);
      svc.playAlbum("h1:alb", "all");
      expect(ids(svc).slice().sort()).toEqual(["h1:tr0", "h1:tr1", "h1:tr2"]);
      expect(svc.getState()).toMatchObject({ index: 0, status: "playing" });
      expect(ids(svc)[0]).not.toBe("h1:tr0");
    });

    it("repeat all goes round again; repeat one plays the song again", () => {
      const { svc, commands } = build();
      svc.playAlbum("h1:alb", "all");
      svc.setRepeat("all");
      svc.next(); svc.next();
      svc.reportPosition(199); svc.trackEnded();
      expect(svc.getState()).toMatchObject({ index: 0, status: "playing", repeat: "all" });
      svc.setRepeat("one");
      const before = commands.length;
      svc.reportPosition(199); svc.trackEnded();
      expect(svc.getState()).toMatchObject({ index: 0, status: "playing", positionS: 0 });
      expect((commands.slice(before) as SinkCommand[]).map((c) => c.type)).toContain("load");
    });

    it("both are kept over a restart", () => {
      const { svc } = build();
      svc.setShuffle(true);
      svc.setRepeat("one");
      expect(build().svc.getState()).toMatchObject({ shuffle: true, repeat: "one" });
    });
  });

  it("restores a song paused where it was, after a power cut", () => {
    const { svc } = build();
    svc.playAlbum("h1:alb", "all");
    svc.next();
    svc.reportPosition(5);
    svc.reportPosition(62);
    const fresh = build().svc; // no shutdown: the power went
    fresh.restore();
    expect(fresh.getState()).toMatchObject({ status: "paused", positionS: 62 });
    expect(fresh.getState().current!.title).toBe("Reckoner");
  });

  it("restores a song where it was after a clean shutdown", async () => {
    const { svc } = build();
    svc.playAlbum("h1:alb", "all");
    svc.reportPosition(73);
    await svc.shutdown();
    const fresh = build().svc;
    fresh.restore();
    expect(fresh.getState()).toMatchObject({ status: "paused", positionS: 73 });
  });

  it("restores a song from its start when the queue moved on or was stopped", () => {
    const { svc } = build();
    svc.playAlbum("h1:alb", "all");
    svc.reportPosition(80);
    svc.next();
    let fresh = build().svc;
    fresh.restore();
    expect(fresh.getState().positionS).toBe(0);
    svc.reportPosition(90);
    svc.stop();
    fresh = build().svc;
    fresh.restore();
    expect(fresh.getState().positionS).toBe(0);
  });

  // A library check fix moved the queue's rows onto the real copies and removed the old ones
  // (catalog/libraryCheck.ts): the queue in memory follows, or its next commit writes them back.
  it("follows track ids the catalogue moved, keeping the song playing and saying nothing new", async () => {
    const { svc, commands } = build();
    createCatalogStore(db).upsertAlbum({
      workId: "h1:real", albumArtist: "Radiohead", title: "In Rainbows (Remaster)", year: 2007,
      trackCount: 1, durationS: 200, upstreamId: "u2", artHash: null, sourceId: 1, missingSince: null,
    });
    ["Nude", "Reckoner"].forEach((title, i) => createCatalogStore(db).upsertTrack({
      workId: `h1:real${i}`, albumWorkId: "h1:real", title, artist: "Radiohead",
      disc: 1, track: i + 1, durationS: 200, upstreamId: `s${i}`, missingSince: null,
    }));
    const queued = () => (db.prepare("SELECT work_id FROM queue ORDER BY position").all() as { work_id: string }[]).map((r) => r.work_id);
    svc.playAlbum("h1:alb", "all");
    const before = commands.length;
    svc.followRepoint(new Map([["h1:tr0", "h1:real0"]]));
    expect(svc.getState().queue.map((q) => q.workId)).toEqual(["h1:real0", "h1:tr1", "h1:tr2"]);
    expect(svc.getState().current).toMatchObject({ workId: "h1:real0", album: "In Rainbows (Remaster)", albumWorkId: "h1:real" });
    expect(queued()).toEqual(["h1:real0", "h1:tr1", "h1:tr2"]);
    // the same file goes on playing: a pause and a resume reload nothing
    svc.pause(); svc.resume();
    expect(commands.slice(before).map((c) => (c as { type: string }).type)).toEqual(["pause", "resume"]);
    // and a reason the bar shows stays until someone does something
    await svc.reportStreamError();
    svc.followRepoint(new Map([["h1:tr1", "h1:real1"]]));
    expect(svc.getState().lastError).toBe(PLAY_FAILED.track);
    expect(queued()).toEqual(["h1:real0", "h1:real1", "h1:tr2"]);
  });

  /** A sink that records what it was told and how long letting go takes. */
  function tracked() {
    const commands: unknown[] = [];
    let closed = false;
    let releaseClose: () => void = () => {};
    const closing = new Promise<void>((r) => { releaseClose = r; });
    const sink = {
      name: "tracked",
      send(cmd: unknown) { commands.push(cmd); },
      async close() { await closing; closed = true; },
    };
    return { sink, commands, releaseClose, wasClosed: () => closed };
  }

  it("tells the sink to stop before the process goes", async () => {
    const { sink, commands, releaseClose } = tracked();
    const stations = createStations(db);
    const svc = createPlayerService({
      db, store: createCatalogStore(db), stars: createStars(db),
      playlists: createPlaylists(db), stations, sink, onChange: vi.fn(),
    });
    svc.playAlbum("h1:alb", "all");
    const before = commands.length;

    releaseClose();
    await svc.shutdown();

    expect(commands.slice(before)).toContainEqual({ type: "stop" });
    expect(svc.getState().status).toBe("stopped");
  });

  it("waits for the sink to actually let go, so an exit cannot cut it off", async () => {
    const { sink, releaseClose, wasClosed } = tracked();
    const stations = createStations(db);
    const svc = createPlayerService({
      db, store: createCatalogStore(db), stars: createStars(db),
      playlists: createPlaylists(db), stations, sink, onChange: vi.fn(),
    });
    svc.playAlbum("h1:alb", "all");

    let settled = false;
    const done = svc.shutdown().then(() => { settled = true; });
    await Promise.resolve();
    // The speaker has not finished being told yet, so shutdown must still be pending.
    expect(settled).toBe(false);

    releaseClose();
    await done;
    expect(wasClosed()).toBe(true);
  });

  it("keeps the queue, so the wall comes back to what it was on", async () => {
    const { sink, releaseClose } = tracked();
    const stations = createStations(db);
    const svc = createPlayerService({
      db, store: createCatalogStore(db), stars: createStars(db),
      playlists: createPlaylists(db), stations, sink, onChange: vi.fn(),
    });
    svc.playAlbum("h1:alb", "all");
    releaseClose();
    await svc.shutdown();

    expect(svc.getState().queue).toHaveLength(3);
  });

  describe("whether anything is making sound", () => {
    it("says none, as this screen, while there is no output to play to", async () => {
      // the Mac stack: "This screen" has nothing behind it, and the wall and phone must say so
      const { svc } = build();
      await svc.setSink(createNoOutputSink());
      expect(svc.getState()).toMatchObject({ audioOutput: "none", sinkKind: "none", sink: "This screen" });
    });

    it("says ok on a real output", () => {
      const { svc } = build();
      expect(svc.getState()).toMatchObject({ audioOutput: "ok", sinkKind: "local" });
    });
  });
});

describe("podcast episodes", () => {
  function podcastSetup(durationS: number | null = 1800) {
    const podcasts = createPodcasts(db, { now: () => new Date("2026-09-20T00:00:00.000Z") });
    const show = podcasts.subscribe({ feedUrl: "https://f.example/rss", title: "The Show", author: "Host", description: null, artworkUrl: null });
    podcasts.upsertEpisodes(show.id, ["1", "2", "3"].map((n) => ({
      guid: n, title: `Ep ${n}`, publishedAt: `2026-09-0${n}T00:00:00.000Z`, durationS,
      audioUrl: `https://cdn.example/${n}.mp3`, description: null,
    })));
    const ep = (guid: string) => podcasts.episodes(show.id).find((e) => e.guid === guid)!;
    return { podcasts, show, ep };
  }

  it("forgetting the place of the playing episode stops it, and it starts over next time", () => {
    const { podcasts, ep } = podcastSetup();
    const { svc, commands } = build(vi.fn(), { podcasts });
    const id = ep("1").id;
    svc.playEpisode(id);
    svc.reportPosition(300);
    expect(podcasts.episode(id)!.positionS).toBe(300);
    expect(svc.forgetEpisodePlace(id)).toBe(true);
    expect(svc.getState().status).toBe("stopped");
    expect(commands.at(-1)).toMatchObject({ type: "stop" });
    expect(podcasts.episode(id)).toMatchObject({ positionS: 0, playedAt: null });
    svc.reportPosition(305);                   // a late report from the sink must not save it back
    expect(podcasts.episode(id)!.positionS).toBe(0);
    svc.playEpisode(id);
    expect(svc.getState().positionS).toBe(0);
  });

  it("forgetting another episode's place leaves what is playing alone", () => {
    const { podcasts, ep } = podcastSetup();
    podcasts.savePosition(ep("2").id, 900);
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    expect(svc.forgetEpisodePlace(ep("2").id)).toBe(true);
    expect(svc.getState().status).toBe("playing");
    expect(podcasts.episode(ep("2").id)!.positionS).toBe(0);
    expect(svc.forgetEpisodePlace(9999)).toBe(false);
  });

  it("plays an episode through the shelf's own audio route, never the host's URL", () => {
    const { podcasts, show, ep } = podcastSetup();
    const { svc, commands } = build(vi.fn(), { podcasts });
    expect(svc.playEpisode(ep("1").id)).toBe(true);
    const s = svc.getState();
    expect(s.current).toMatchObject({
      workId: `episode:${ep("1").id}`, title: "Ep 1", artist: "The Show", showId: show.id,
      durationS: 1800, streamPath: `/api/podcasts/episodes/${ep("1").id}/audio`,
    });
    expect(commands.at(-1)).toMatchObject({ type: "load", streamUrl: `/api/podcasts/episodes/${ep("1").id}/audio`, positionS: 0 });
    expect(podcasts.episode(ep("1").id)!.lastPlayedAt).not.toBeNull();
  });

  it("resumes where it was left", () => {
    const { podcasts, ep } = podcastSetup();
    podcasts.savePosition(ep("1").id, 612);
    const { svc, commands } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    expect(svc.getState().positionS).toBe(612);
    expect(commands.at(-1)).toMatchObject({ type: "load", positionS: 612 });
  });

  it("saves every five seconds of progress, and on pause", () => {
    const { podcasts, ep } = podcastSetup();
    const { svc } = build(vi.fn(), { podcasts });
    const id = ep("1").id;
    svc.playEpisode(id);
    svc.reportPosition(3);
    expect(podcasts.episode(id)!.positionS).toBe(3);    // first report saves
    svc.reportPosition(6);
    expect(podcasts.episode(id)!.positionS).toBe(3);    // under 5 s since the last save
    svc.reportPosition(8.5);
    expect(podcasts.episode(id)!.positionS).toBe(8.5);
    svc.reportPosition(10);
    svc.pause();
    expect(podcasts.episode(id)!.positionS).toBe(10);
  });

  it("saves on stop before the position returns to zero", () => {
    const { podcasts, ep } = podcastSetup();
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    svc.reportPosition(40); svc.reportPosition(42);
    svc.stop();
    expect(podcasts.episode(ep("1").id)!.positionS).toBe(42);
  });

  it("marks played at the threshold and stops saving for that load", () => {
    const { podcasts, ep } = podcastSetup(1800);
    const { svc } = build(vi.fn(), { podcasts });
    const id = ep("1").id;
    svc.playEpisode(id);
    svc.reportPosition(1710);                  // 95% of 1800
    expect(podcasts.episode(id)).toMatchObject({ positionS: 0 });
    expect(podcasts.episode(id)!.playedAt).not.toBeNull();
    svc.reportPosition(1760);
    svc.pause();
    expect(podcasts.episode(id)!.positionS).toBe(0);
  });

  it("a played episode starts again from the top", () => {
    const { podcasts, ep } = podcastSetup();
    podcasts.setPlayed(ep("1").id, true);
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    expect(svc.getState().positionS).toBe(0);
  });

  it("on end, 'stop' stops and marks played", () => {
    const { podcasts, ep } = podcastSetup(null);
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    svc.trackEnded();
    expect(svc.getState().status).toBe("stopped");
    expect(podcasts.episode(ep("1").id)!.playedAt).not.toBeNull();
  });

  it("ended at 40% keeps its position, is not played, and stops -- even in 'next' and 'queue' modes", () => {
    // routing.ts fires trackEnded on any PLAYING/TRANSITIONING -> STOPPED change on a Sonos,
    // including a dropped stream or an unreachable host, not only a real finish. An episode
    // whose audio died partway through must not be treated as heard.
    for (const mode of ["stop", "next", "queue"] as const) {
      const { podcasts, ep } = podcastSetup(1800);
      podcasts.setOnEnd(mode);
      const { svc } = build(vi.fn(), { podcasts });
      const id = ep("1").id;
      svc.playEpisode(id);
      svc.reportPosition(720);   // 40% of 1800 -- nowhere near the played threshold
      svc.trackEnded();
      const s = svc.getState();
      expect(s.status).toBe("stopped");
      expect(s.current!.workId).toBe(`episode:${id}`);
      expect(podcasts.episode(id)!.positionS).toBe(720);
      expect(podcasts.episode(id)!.playedAt).toBeNull();
    }
  });

  it("on end, 'next' plays the show's next unplayed episode, oldest first", () => {
    const { podcasts, ep } = podcastSetup();
    podcasts.setOnEnd("next");
    podcasts.setPlayed(ep("2").id, true);
    podcasts.savePosition(ep("3").id, 90);
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    svc.reportPosition(1710);   // 95% of 1800 -- actually reached the end
    svc.trackEnded();
    const s = svc.getState();
    expect(s.status).toBe("playing");
    expect(s.current!.workId).toBe(`episode:${ep("3").id}`);
    expect(s.positionS).toBe(90);
  });

  it("on end, 'next' stops when there is nothing newer", () => {
    const { podcasts, ep } = podcastSetup();
    podcasts.setOnEnd("next");
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("3").id);
    svc.reportPosition(1710);
    svc.trackEnded();
    expect(svc.getState().status).toBe("stopped");
  });

  it("on end, 'queue' carries on with the queue", () => {
    const { podcasts, ep } = podcastSetup();
    podcasts.setOnEnd("queue");
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    svc.enqueue("h1:tr0", "track", "last");
    svc.reportPosition(1710);
    svc.trackEnded();
    expect(svc.getState().current!.workId).toBe("h1:tr0");
  });

  it("queues an episode by its work id", () => {
    const { podcasts, ep } = podcastSetup();
    const { svc } = build(vi.fn(), { podcasts });
    svc.playTrack("h1:tr0");
    svc.enqueue(`episode:${ep("2").id}`, "episode", "last");
    expect(svc.getState().queue.map((q) => q.workId)).toEqual(["h1:tr0", `episode:${ep("2").id}`]);
  });

  it("never records an episode as a play (Recent and Top 20 stay music)", () => {
    const { podcasts, ep } = podcastSetup();
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    expect((db.prepare("SELECT COUNT(*) AS n FROM play_history").get() as { n: number }).n).toBe(0);
  });

  it("restores a queued episode, paused at its saved position", () => {
    const { podcasts, ep } = podcastSetup();
    const first = build(vi.fn(), { podcasts });
    first.svc.playEpisode(ep("1").id);
    first.svc.reportPosition(200);
    const { svc } = build(vi.fn(), { podcasts });
    svc.restore();
    expect(svc.getState()).toMatchObject({ status: "paused", positionS: 200 });
    expect(svc.getState().current!.workId).toBe(`episode:${ep("1").id}`);
  });

  it("stopIfShow empties the queue when that show is playing", () => {
    const { podcasts, show, ep } = podcastSetup();
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    svc.stopIfShow(show.id + 1);
    expect(svc.getState().status).toBe("playing");
    svc.stopIfShow(show.id);
    expect(svc.getState()).toMatchObject({ status: "stopped", queue: [] });
  });

  it("stopIfShow drops the show's queued episodes even when something else is playing", () => {
    // A dead episode left further down the queue must never be reached once its show is gone,
    // even though what is playing right now is untouched.
    const { podcasts, show, ep } = podcastSetup();
    const { svc } = build(vi.fn(), { podcasts });
    svc.playTrack("h1:tr0");
    svc.enqueue(`episode:${ep("1").id}`, "episode", "last");
    svc.enqueue("h1:tr1", "track", "last");
    svc.enqueue(`episode:${ep("2").id}`, "episode", "last");
    svc.stopIfShow(show.id);
    const s = svc.getState();
    expect(s.status).toBe("playing");
    expect(s.current!.workId).toBe("h1:tr0");
    expect(s.queue.map((q) => q.workId)).toEqual(["h1:tr0", "h1:tr1"]);
  });

  it("refuses an unknown episode", () => {
    const { podcasts } = podcastSetup();
    const { svc } = build(vi.fn(), { podcasts });
    expect(svc.playEpisode(9999)).toBe(false);
  });

  // A second Stop (or a Sonos poll landing after the first) must not save the zero a stopped
  // state now reports right over the position the first Stop just wrote.
  it("stopping twice keeps the saved position", () => {
    const { podcasts, ep } = podcastSetup();
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    svc.reportPosition(42);
    svc.stop();
    expect(podcasts.episode(ep("1").id)!.positionS).toBe(42);
    svc.stop();
    expect(podcasts.episode(ep("1").id)!.positionS).toBe(42);
  });

  // The Sonos poller reports position on every tick regardless of transport state, so a report
  // that lands after Stop (the speaker now reads RelTime 0) must not undo what Stop just saved.
  it("ignores a position report once stopped, so the saved point survives", () => {
    const { podcasts, ep } = podcastSetup();
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    svc.reportPosition(42);
    svc.stop();
    svc.reportPosition(0);
    expect(podcasts.episode(ep("1").id)!.positionS).toBe(42);
  });

  // The Sonos load path is setURI -> play -> seek: a poll can land between "play" and the seek
  // reaching the resume point, reporting something near zero. That stray report must not
  // overwrite the resume point it was in the middle of restoring.
  it("resumes at its saved position when the queue advances onto it, and ignores a stray low report", () => {
    const { podcasts, ep } = podcastSetup();
    podcasts.savePosition(ep("2").id, 612);
    const { svc, commands } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    svc.enqueue(`episode:${ep("2").id}`, "episode", "last");
    svc.next();

    expect(svc.getState().positionS).toBe(612);
    expect(commands.at(-1)).toMatchObject({ type: "load", positionS: 612 });

    svc.reportPosition(0);
    expect(podcasts.episode(ep("2").id)!.positionS).toBe(612);

    svc.reportPosition(612);
    svc.reportPosition(620);
    expect(podcasts.episode(ep("2").id)!.positionS).toBe(620);
  });

  // A seek is a deliberate scrub, not a stray report, and must be honoured even back to zero.
  it("a seek clears the resume guard, so a genuine scrub to zero is honoured", () => {
    const { podcasts, ep } = podcastSetup();
    podcasts.savePosition(ep("1").id, 612);
    const { svc } = build(vi.fn(), { podcasts });
    svc.playEpisode(ep("1").id);
    svc.seek(0);
    svc.reportPosition(0);
    svc.pause();
    expect(podcasts.episode(ep("1").id)!.positionS).toBe(0);
  });
});

describe("lost outputs", () => {
  const lost = "The speaker disconnected";
  const loads = (commands: unknown[]) => commands.filter((c) => (c as { type: string }).type === "load");

  it("pauses, keeps the queue and position, and says why", () => {
    const { svc } = build();
    svc.playAlbum("h1:alb", "all");
    svc.reportPosition(42);
    svc.reportOutputLost(lost);
    const s = svc.getState();
    expect(s.status).toBe("paused");
    expect(s.lastError).toBe(lost);
    expect(s.positionS).toBe(42);
    expect(s.queue).toHaveLength(3);
  });

  it("play after a lost output reloads the track at the paused position", () => {
    const { svc, commands } = build();
    svc.playAlbum("h1:alb", "all");
    svc.reportPosition(42);
    svc.reportOutputLost(lost);
    commands.length = 0;
    svc.resume();
    expect(commands).toContainEqual(expect.objectContaining({ type: "load", positionS: 42 }));
    expect(loads(commands)).toHaveLength(1);
  });

  it("a speaker lost while already paused still reloads on play", () => {
    const { svc, commands } = build();
    svc.playAlbum("h1:alb", "all");
    svc.pause();
    svc.reportOutputLost(lost);
    commands.length = 0;
    svc.resume();
    expect(commands).toContainEqual(expect.objectContaining({ type: "load" }));
  });

  it("public state says what kind of output is playing", () => {
    const { svc } = build();
    expect(svc.getState().sinkKind).toBe("local");
  });

  it("public state says when the output's volume is fixed, and refresh re-broadcasts it", async () => {
    const onChange = vi.fn();
    const { svc } = build(onChange);
    expect(svc.getState().volumeFixed).toBe(false);
    let fixed = false;
    await svc.setSink({ name: "Echo", kind: "local", send: () => {},
                        volumeFixed: () => fixed });
    onChange.mockClear();
    fixed = true;
    svc.refresh();
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ volumeFixed: true }));
  });
});


describe("onSinkChanged", () => {
  it("is told about the new sink once a swap has settled, and not when nothing changed", async () => {
    const seen: string[] = [];
    const first = recordingSink(() => {});
    const svc = createPlayerService({
      db, store: createCatalogStore(db), stars: createStars(db),
      playlists: createPlaylists(db), stations: createStations(db), sink: first, onChange: vi.fn(),
      onSinkChanged: (s) => seen.push(s.name),
    });
    const second = recordingSink(() => {}, "Other");
    await svc.setSink(first);
    expect(seen).toEqual([]);
    await svc.setSink(second);
    expect(seen).toEqual(["Other"]);
  });
});

describe("waiting for the music connection", () => {
  // shelf 2026-10-26: the NAS stopped answering and the player ran through four songs it could
  // not read. A song that will not play because its source is away is held, not skipped.
  const AWAY: NotAnswering = { source: "Nas", error: "no answer in 3 s" };
  function connection(): MusicConnection & { down: NotAnswering | null; known: NotAnswering | null } {
    const c = {
      down: AWAY as NotAnswering | null,
      known: null as NotAnswering | null,
      check: async () => c.down,
      knownDown: () => c.known,
    };
    return c;
  }
  afterEach(() => { vi.useRealTimers(); });

  it("a song that ends at once while its source does not answer is held at its start, and the log says why", async () => {
    const lines: string[] = [];
    const { svc } = build(vi.fn(), { connection: connection(), log: (m) => lines.push(m) });
    svc.playAlbum("h1:alb", "all");
    await svc.trackEnded();
    const s = svc.getState();
    expect(s.current!.title).toBe("Nude");
    expect([s.status, s.positionS, s.waiting]).toEqual(["paused", 0, WAITING_FOR_MUSIC]);
    expect(lines).toEqual(['player: "Nude" (Radiohead) could not be read — Nas is not answering (no answer in 3 s); waiting for it']);
  });

  it("plays the held song from its start as soon as its source answers again", async () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    const c = connection();
    const { svc, commands } = build(vi.fn(), { connection: c, log: (m) => lines.push(m) });
    svc.playAlbum("h1:alb", "all");
    await svc.trackEnded();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(svc.getState().status).toBe("paused"); // still away: still waiting
    c.down = null;
    const before = commands.length;
    await vi.advanceTimersByTimeAsync(5_000);
    const s = svc.getState();
    expect([s.status, s.current!.title, s.positionS, s.waiting]).toEqual(["playing", "Nude", 0, null]);
    expect(commands.slice(before)).toContainEqual(expect.objectContaining({ type: "load", streamUrl: "/api/stream/h1:tr0" }));
    expect(lines.at(-1)).toBe('player: Nas answered again — playing "Nude"');
  });

  it("a song that ends early with its source answering moves on as before, and the log says so", async () => {
    const lines: string[] = [];
    const c = connection();
    c.down = null;
    const { svc } = build(vi.fn(), { connection: c, log: (m) => lines.push(m) });
    svc.playAlbum("h1:alb", "all");
    svc.reportPosition(15);
    await svc.trackEnded();
    expect(svc.getState().current!.title).toBe("Reckoner");
    expect(lines).toEqual(['player: "Nude" (Radiohead) stopped at 15 s of 200 s; its music answers, so on to the next']);
  });

  it("a song that ends early with its source answering is remembered as cut short, until it plays to its end", async () => {
    const c = connection();
    c.down = null;
    const { svc } = build(vi.fn(), { connection: c });
    svc.playAlbum("h1:alb", "all");
    svc.reportPosition(150);
    await svc.trackEnded();
    expect(endedEarly(db)).toEqual([expect.objectContaining({ workId: "h1:tr0", stoppedAtS: 150, durationS: 200 })]);
    svc.playAlbum("h1:alb", "all");
    svc.reportPosition(199);
    await svc.trackEnded();
    expect(endedEarly(db)).toEqual([]);
  });

  it("a song that stops in its first seconds is not taken for a cut-short file", async () => {
    const c = connection();
    c.down = null;
    const { svc } = build(vi.fn(), { connection: c });
    svc.playAlbum("h1:alb", "all");
    svc.reportPosition(3);
    await svc.trackEnded();
    expect(endedEarly(db)).toEqual([]);
  });

  it("a song that fails to play with its music answering is logged as well as shown", async () => {
    const lines: string[] = [];
    const c = connection();
    c.down = null;
    const { svc } = build(vi.fn(), { connection: c, log: (m) => lines.push(m) });
    svc.playAlbum("h1:alb", "all");
    await svc.reportStreamError();
    expect(svc.getState().lastError).toBe(PLAY_FAILED.track);
    expect(lines).toEqual(['player: "Nude" (Radiohead) could not be played; its music answers, so paused']);
  });

  it("a song heard to its end moves on without asking the source", async () => {
    const c = connection();
    let asked = 0;
    c.check = async () => { asked++; return AWAY; };
    const { svc } = build(vi.fn(), { connection: c });
    svc.playAlbum("h1:alb", "all");
    svc.reportPosition(199);
    await svc.trackEnded();
    expect(svc.getState().current!.title).toBe("Reckoner");
    expect(asked).toBe(0);
  });

  it("a song that fails to play while its source does not answer is held, not called unplayable", async () => {
    const { svc } = build(vi.fn(), { connection: connection() });
    svc.playAlbum("h1:alb", "all");
    await svc.reportStreamError();
    const s = svc.getState();
    expect([s.status, s.waiting, s.lastError]).toEqual(["paused", WAITING_FOR_MUSIC, null]);
  });

  it("pressing play while the source is known down loads nothing until it answers", async () => {
    vi.useFakeTimers();
    const c = connection();
    c.known = { source: "Nas", error: "offline" };
    const { svc, commands } = build(vi.fn(), { connection: c });
    svc.playAlbum("h1:alb", "all");
    expect(commands.some((x) => (x as { type: string }).type === "load")).toBe(false);
    expect([svc.getState().status, svc.getState().waiting]).toEqual(["paused", WAITING_FOR_MUSIC]);
    c.known = null;
    c.down = null;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(svc.getState().status).toBe("playing");
    expect(commands).toContainEqual(expect.objectContaining({ type: "load", streamUrl: "/api/stream/h1:tr0" }));
  });

  it("choosing something else stops the wait", async () => {
    vi.useFakeTimers();
    const c = connection();
    const { svc } = build(vi.fn(), { connection: c });
    svc.playAlbum("h1:alb", "all");
    await svc.trackEnded();
    c.down = null;
    svc.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect([svc.getState().status, svc.getState().waiting]).toEqual(["stopped", null]);
  });
});

describe("where the playing queue came from", () => {
  // The owner 2026-10-27: a Top 20 or Starred cover shows ⏸ only for its own play, not for one of its songs
  // playing from its album
  it("an album, a track from a list, or nowhere said", () => {
    const { svc } = build();
    svc.playAlbum("h1:alb", "all");
    expect(svc.getState().source).toBe("album:h1:alb");
    svc.playTrack("h1:tr1", "top20");
    expect(svc.getState().source).toBe("top20");
    svc.playTrack("h1:tr1");
    expect(svc.getState().source).toBeNull();
  });

  it("a queued song does not change it", () => {
    const { svc } = build();
    svc.playTrack("h1:tr0", "favourites");
    svc.enqueue("h1:tr1", "track", "last");
    expect(svc.getState().source).toBe("favourites");
  });
});

// The owner, 2026-12-16: in Sunday music (20 albums) tapping the fourth row, Crossroads, played the
// fourth song of the first album: the row's number was used as a song's.
describe("playing a playlist from one of its rows", () => {
  /** [In Rainbows (3 songs), Solo, Other (2 songs)], started from row `at`. */
  function mixed(opts: { rand?: () => number } = {}) {
    const store = createCatalogStore(db);
    for (const [id, titles] of [["solo", ["Solo"]], ["other", ["Other 1", "Other 2"]]] as const) {
      store.upsertAlbum({ workId: `h1:${id}`, albumArtist: "X", title: id, year: 2000, trackCount: titles.length, durationS: 100,
        upstreamId: `u-${id}`, artHash: null, sourceId: 1, missingSince: null });
      titles.forEach((title, i) => store.upsertTrack({ workId: `h1:${id}${i}`, albumWorkId: `h1:${id}`, title, artist: "X",
        disc: 1, track: i + 1, durationS: 50, upstreamId: `s-${id}${i}`, missingSince: null }));
    }
    const playlists = createPlaylists(db);
    const id = playlists.create("Mixed").id;
    playlists.addItems(id, [
      { workId: "h1:alb", kind: "album" }, { workId: "h1:solo0", kind: "track" }, { workId: "h1:other", kind: "album" },
    ]);
    return { id, ...build(vi.fn(), opts) };
  }

  it("an album's row starts that album's first song, with the whole list around it", () => {
    const { svc, id } = mixed();
    svc.playPlaylist(id, 2);
    expect(svc.getState().current!.title).toBe("Other 1");
    expect(svc.getState().queue.map((q) => q.title)).toEqual(["Nude", "Reckoner", "Videotape", "Solo", "Other 1", "Other 2"]);
  });

  it("a song's row after an album starts that song; the first row the first", () => {
    const { svc, id } = mixed();
    svc.playPlaylist(id, 1);
    expect(svc.getState().current!.title).toBe("Solo");
    svc.playPlaylist(id, 0);
    expect(svc.getState().current!.title).toBe("Nude");
  });

  it("with shuffle on, the row asked for still plays first", () => {
    const { svc, id } = mixed({ rand: () => 0 });
    svc.setShuffle(true);
    svc.playPlaylist(id, 2);
    expect(svc.getState().current!.title).toBe("Other 1");
    expect(svc.getState().queue).toHaveLength(6);
  });

  it("a row past the end plays the last song, shuffled or not", () => {
    const { svc, id } = mixed({ rand: () => 0 });
    svc.playPlaylist(id, 99);
    expect(svc.getState().current!.title).toBe("Other 2");
    svc.setShuffle(true);
    svc.playPlaylist(id, 99);
    expect(svc.getState().current!.title).toBe("Other 2");
  });

  it("a song inside an album's row starts that song, the album and list carrying on", () => {
    const { svc, id } = mixed();
    svc.playPlaylist(id, 2, "h1:other1");
    expect(svc.getState().current!.title).toBe("Other 2");
    svc.playPlaylist(id, 0, "h1:tr1");
    expect(svc.getState().current!.title).toBe("Reckoner");
    expect(svc.getState().queue.slice(svc.getState().index).map((q) => q.title)).toEqual(["Reckoner", "Videotape", "Solo", "Other 1", "Other 2"]);
  });

  it("a song no longer on that album starts the album's first", () => {
    const { svc, id } = mixed();
    svc.playPlaylist(id, 2, "h1:gone");
    expect(svc.getState().current!.title).toBe("Other 1");
  });

  it("with shuffle on, the very first song asked for plays first; Play all starts anywhere", () => {
    const { svc, id } = mixed({ rand: () => 0 });
    svc.setShuffle(true);
    svc.playPlaylist(id, 0, "h1:tr0");
    expect(svc.getState().current!.title).toBe("Nude");
    svc.playPlaylist(id);
    expect(svc.getState().current!.title).not.toBe("Nude");
  });

  it("the song already playing, tapped, starts again", () => {
    const { svc, id, commands } = mixed();
    svc.playPlaylist(id, 0, "h1:tr1");
    svc.reportPosition(40);
    commands.length = 0;
    svc.playPlaylist(id, 0, "h1:tr1");
    expect(commands[0]).toMatchObject({ type: "load", positionS: 0 });
  });
});
