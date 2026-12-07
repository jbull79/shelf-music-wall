import { expect, test } from "@playwright/test";
import { connectWallRs, holdPlayer, onlyLooping, type WallElement, type WallRs, pinContentsShown } from "./wallRs.js";

/**
 * The native wall's player bar (stage 3): the handle and its tuck, transport, the scrub, volume
 * and mute, the destination picker, lyrics, and a live station. Driven through the wall's
 * dev-only test port and the server's API.
 *
 * THIS SPEC MAKES SOUND: it plays a track and a station on the shelf wall's destination.
 * Announce it before running it. Playback is paused the moment each check is done, and the
 * destination, the volume and the track the player was on are put back at the end (the queue is
 * the track's own album afterwards). Every case plays (the bar's too, to have a track on it), so
 * the whole spec is skipped unless SHELF_AUDIBLE=1, the announced audible run, as well as
 * SHELF_WALL_RS_PORT; SHELF_SERVER (default http://127.0.0.1:18080, the tunnel to shelf) is
 * the server the wall is showing.
 */
const PORT = Number(process.env.SHELF_WALL_RS_PORT ?? 0);
const SERVER = process.env.SHELF_SERVER ?? "http://127.0.0.1:18080";
test.skip(!PORT, "only with SHELF_WALL_RS_PORT (a running native wall with --automation-port)");
test.skip(process.env.SHELF_AUDIBLE !== "1", "plays: only in the announced audible run (SHELF_AUDIBLE=1)");
test.describe.configure({ timeout: 60_000, mode: "serial" });

type Json = Record<string, unknown>;
let wall: WallRs;
let saved: { workId: string | null; album: string | null; positionS: number; volume: number; destination: string | null };
/** The player as the spec found it, put back in afterAll. */
let held: { restore: () => Promise<void> } | undefined;

const api = async (method: string, path: string, body?: unknown): Promise<Json> => {
  const r = await fetch(`${SERVER}${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  expect(r.ok, `${method} ${path}: ${r.status}`).toBe(true);
  const t = await r.text();
  return t ? (JSON.parse(t) as Json) : {};
};
const player = async (): Promise<Json> => api("GET", "/api/player");
const status = async (): Promise<string> => String((await player()).status);
const centre = (e: WallElement): { x: number; y: number } => ({ x: e.rect[0] + e.rect[2] / 2, y: e.rect[1] + e.rect[3] / 2 });
const tapOn = async (e: WallElement): Promise<void> => { const c = centre(e); await wall.tap(c.x, c.y); };
const all = async (id: string): Promise<WallElement[]> => wall.byTestId(id);
const one = async (id: string): Promise<WallElement> => {
  await expect.poll(async () => (await all(id)).length, { message: id, timeout: 8_000 }).toBeGreaterThan(0);
  return (await all(id))[0]!;
};
/** Whether the bar is up (tucked, it is still there, marked tucked, as the web's page keeps it). */
const barUp = async (): Promise<boolean> => (await all("now-playing"))[0]?.state.tucked === false;
/** The bar up (a tap on its handle when it is tucked). */
const showBar = async (): Promise<WallElement> => {
  if (!(await barUp())) await tapOn(await one("bar-handle"));
  const bar = await one("now-playing");
  await wall.settled(200, 0);
  return bar;
};
/** Play the saved track's album from its start, paused straight away: the bar's checks need a
 *  track (and a next one), not sound. */
const loadPaused = async (): Promise<void> => {
  await api("POST", "/api/player/play", saved.album ? { workId: saved.album, mode: "all" } : { workId: saved.workId, mode: "track" });
  await api("POST", "/api/player/pause");
  await expect.poll(status, { timeout: 5_000 }).toBe("paused");
};

let restoreOpen: () => Promise<void> = async () => {};
test.beforeAll(async () => {
  wall = await connectWallRs(PORT);
  const p = await player();
  const d = await api("GET", "/api/destinations");
  const current = p.current as Json | null;
  saved = { workId: current ? String(current.workId) : null, album: current?.albumWorkId ? String(current.albumWorkId) : null, positionS: Number(p.positionS ?? 0), volume: Number(p.volume ?? 1), destination: (d.selected as string | null) ?? null };
  test.skip(!saved.workId || !saved.workId.startsWith("h1:"), "needs a library track on the player to start from");
  held = await holdPlayer(SERVER);
  restoreOpen = await pinContentsShown(SERVER);
  await wall.refresh();
});

test.afterAll(async () => {
  await restoreOpen();
  try {
    // silence first, then everything back as it was; a put-back that failed fails the run
    await held?.restore();
  } finally {
    if ((await all("np-destination-menu").catch(() => [])).length) await wall.key("Escape");
    wall?.close();
  }
});

test("the handle shows the bar and it tucks after 5 s", async () => {
  await loadPaused();
  await wall.settled(300, 6_000); // any earlier bar has tucked
  expect(await barUp()).toBe(false);
  await tapOn(await one("bar-handle"));
  await expect.poll(barUp, { timeout: 2_000 }).toBe(true);
  await expect.poll(barUp, { timeout: 9_000, intervals: [500] }).toBe(false);
});

test("pause and resume, next and previous", async () => {
  await loadPaused();
  await showBar();
  await tapOn(await one("transport-pause"));
  await expect.poll(status, { timeout: 5_000 }).toBe("playing");
  await tapOn(await one("transport-pause"));
  await expect.poll(status, { timeout: 5_000 }).toBe("paused");
  const first = String(((await player()).current as Json).workId);
  await tapOn(await one("transport-next"));
  await expect.poll(async () => String(((await player()).current as Json | null)?.workId), { timeout: 5_000 }).not.toBe(first);
  await api("POST", "/api/player/pause");
  await showBar();
  await tapOn(await one("transport-previous"));
  await expect.poll(async () => String(((await player()).current as Json | null)?.workId), { timeout: 5_000 }).toBe(first);
  await api("POST", "/api/player/pause");
});

test("a scrub seeks where the finger lifts", async () => {
  await loadPaused();
  await showBar();
  const s = await one("scrub");
  const y = s.rect[1] + s.rect[3] / 2;
  const x0 = s.rect[0] + s.rect[2] * 0.1, x1 = s.rect[0] + s.rect[2] * 0.5;
  await wall.touchPath(Array.from({ length: 10 }, (_, i) => ({ x: x0 + ((x1 - x0) * (i + 1)) / 10, y })));
  const dur = Number(s.state.valueMax);
  await expect.poll(async () => Number((await player()).positionS), { timeout: 5_000 }).toBeGreaterThan(dur * 0.4);
  expect(Number((await player()).positionS)).toBeLessThan(dur * 0.6);
});

test("a scrub that sets off upward still follows the finger", async () => {
  // stage 3 minors: the drag locked to vertical, stopped following and seeked where it landed
  await loadPaused();
  await showBar();
  const s = await one("scrub");
  const y = s.rect[1] + s.rect[3] / 2;
  const x0 = s.rect[0] + s.rect[2] * 0.1, x1 = s.rect[0] + s.rect[2] * 0.7;
  const path = [{ x: x0, y }, { x: x0, y: y - 4 }, { x: x0, y: y - 12 }, ...Array.from({ length: 10 }, (_, i) => ({ x: x0 + ((x1 - x0) * (i + 1)) / 10, y: y - 12 }))];
  await wall.touchPath(path);
  const dur = Number(s.state.valueMax);
  await expect.poll(async () => Number((await player()).positionS), { timeout: 5_000 }).toBeGreaterThan(dur * 0.6);
});

test("the volume drag sets the level; mute and unmute", async () => {
  await loadPaused();
  await showBar();
  const v = await one("np-volume-bar");
  // an output with no volume of Shelf's (none today: an Echo is turned down in Shelf) says so, and
  // a drag changes nothing
  if ((await player()).volumeFixed === true) {
    await one("np-volume-note");
    const before = Number((await player()).volume);
    await wall.touchPath([0.6, 0.3].map((f) => ({ x: v.rect[0] + v.rect[2] * f, y: v.rect[1] + v.rect[3] / 2 })));
    expect(Number((await player()).volume)).toBe(before);
    return;
  }
  const y = v.rect[1] + v.rect[3] / 2;
  const at = (f: number): number => v.rect[0] + v.rect[2] * f;
  await wall.touchPath([at(0.6), at(0.45), at(0.3)].map((x) => ({ x, y })));
  await expect.poll(async () => Number((await player()).volume), { timeout: 5_000 }).toBeCloseTo(0.3, 1);
  await showBar();
  await tapOn(await one("np-mute"));
  await expect.poll(async () => Number((await player()).volume), { timeout: 5_000 }).toBe(0);
  await showBar();
  await tapOn(await one("np-mute"));
  await expect.poll(async () => Number((await player()).volume), { timeout: 5_000 }).toBeCloseTo(0.3, 1);
  await api("POST", "/api/player/volume", { level: saved.volume });
});

test("the destination menu lists This screen once; Sonos and back", async () => {
  await loadPaused();
  await showBar();
  const d = await api("GET", "/api/destinations");
  const rows = d.destinations as Json[];
  test.skip(rows.length < 2, "one destination: no picker");
  await tapOn(await one("np-destination-button"));
  await one("np-destination-menu");
  const shown = await all("np-destination-row");
  expect(shown.map((r) => r.key)).toEqual(rows.map((r) => r.id));
  expect(shown.filter((r) => r.key === "browser")).toHaveLength(1);
  const sonos = rows.find((r) => String(r.id).startsWith("sonos:") && r.available);
  if (sonos) {
    await tapOn(shown.find((r) => r.key === sonos.id)!);
    await expect.poll(async () => (await api("GET", "/api/destinations")).selected, { timeout: 30_000 }).toBe(sonos.id);
    await expect.poll(async () => (await all("np-destination-menu")).length, { timeout: 5_000 }).toBe(0);
    await showBar();
    expect((await one("np-destination-button")).text).toContain(String(sonos.name));
    await tapOn(await one("np-destination-button"));
    await tapOn((await all("np-destination-row")).find((r) => r.key === "browser")!);
    await expect.poll(async () => (await api("GET", "/api/destinations")).selected, { timeout: 30_000 }).toBe("browser");
  } else {
    // a tap outside closes it, and goes no further
    await wall.tap(10, 10);
    await expect.poll(async () => (await all("np-destination-menu")).length, { timeout: 5_000 }).toBe(0);
  }
  await api("POST", "/api/player/pause");
});

test("lyrics show for a track with timed lyrics", async () => {
  const l = await api("GET", `/api/lyrics/${encodeURIComponent(saved.workId!)}`).catch(() => ({} as Json));
  test.skip(!(l.lyrics as Json | null)?.synced, "the starting track has no timed lyrics");
  await loadPaused();
  test.skip(String(((await player()).current as Json).workId) !== saved.workId, "the album does not start with the starting track");
  const lines = (l.lyrics as Json).lines as { t: number | null; text: string }[];
  await api("POST", "/api/player/seek", { positionS: Number(lines[1]!.t) + 0.5 });
  // the line being sung where the player says it is (a speaker may land a little off the seek)
  const expected = async (): Promise<string> => {
    const pos = Number((await player()).positionS);
    let at = -1;
    for (let i = 0; i < lines.length && lines[i]!.t !== null && lines[i]!.t! <= pos + 0.3; i++) at = i;
    return at < 0 ? "" : lines[at]!.text;
  };
  await showBar();
  const button = await one("np-lyrics");
  const wasOn = button.state.pressed === true;
  if (!wasOn) await tapOn(button);
  await expect.poll(async () => (await all("lyrics-now"))[0]?.text === (await expected()), { timeout: 5_000 }).toBe(true);
  await showBar();
  await tapOn(await one("np-lyrics"));
  await expect.poll(async () => (await all("lyrics-panel")).length, { timeout: 5_000 }).toBe(0);
  if (wasOn) { await showBar(); await tapOn(await one("np-lyrics")); }
});

test("a live station shows Live and no scrub", async () => {
  const radio = await api("GET", "/api/shelves/radio");
  const station = (radio.items as Json[]).find((i) => String(i.id).startsWith("station:") && !i.unavailable);
  test.skip(!station, "no station");
  await api("POST", "/api/player/play-station", { stationId: Number(String(station!.id).split(":")[1]) });
  await api("POST", "/api/player/pause");
  await showBar();
  await one("np-live");
  expect(await all("scrub")).toHaveLength(0);
  expect(await all("np-time")).toHaveLength(0);
});

test("the bar at rest draws nothing", async () => {
  await loadPaused();
  await wall.settled(300, 6_000);
  expect(await barUp()).toBe(false);
  const a = await wall.stats();
  await new Promise((r) => setTimeout(r, 2_000));
  const b = await wall.stats();
  // a marquee or the EQ in view draws for itself, not for the bar
  if (!onlyLooping(b)) expect(b.frames - a.frames, "no frames while still").toBeLessThanOrEqual(1);
});

// Ported from playback.spec (stage 8): the web wall's cases with no native counterpart, under the
// web's titles. They play, as the whole spec does (SHELF_AUDIBLE=1); the spec's afterAll puts the
// player, destination and volume back.
test.describe("playback (the web's cases)", () => {
  test.afterEach(async () => {
    await api("POST", "/api/player/stop");
    await wall.key("Escape");
    await expect.poll(async () => (await all("gl-open")).length, { timeout: 8_000 }).toBe(0);
  });
  /** The second album spine on screen opened, its rows up. */
  const openAlbum = async (): Promise<void> => {
    if (String((await all("shelves"))[0]?.state.shelf) !== "albums") {
      await tapOn(await one("shelf-tab-albums"));
      await expect.poll(async () => String((await all("shelves"))[0]?.state.shelf), { timeout: 5_000 }).toBe("albums");
    }
    await wall.settled(300, 0);
    const s = (await all("spine")).filter((x) => x.key.startsWith("h1:") && x.rect[0] >= 0).sort((a, b) => a.rect[0] - b.rect[0])[1]!;
    await tapOn(s);
    await one("track-row");
    await wall.settled(400, 0);
  };
  /** The first row is the live one (its number drawn as ■, the control that stops it). */
  const firstLive = async (): Promise<boolean> => (await all("track-row"))[0]?.state.playing === true;
  const playSomething = async (): Promise<void> => {
    await openAlbum();
    await tapOn(await one("play-all"));
    await expect.poll(async () => Number((await player()).positionS), { timeout: 15_000 }).toBeGreaterThan(0.5);
    await showBar();
  };

  // The control that starts a track is the control that stops it, in the same place.
  test("a track's play control becomes a stop control while it is playing", async () => {
    await api("POST", "/api/player/stop");
    await openAlbum();
    expect(await firstLive()).toBe(false);
    await tapOn(await one("track-play"));
    await expect.poll(status, { timeout: 10_000 }).toBe("playing");
    await expect.poll(firstLive, { timeout: 10_000 }).toBe(true);
  });

  test("clicking the stop control stops playback and offers play again", async () => {
    await api("POST", "/api/player/stop");
    await openAlbum();
    await tapOn(await one("track-play"));
    await expect.poll(firstLive, { timeout: 10_000 }).toBe(true);
    await tapOn(await one("track-play"));
    // Server-authoritative: the state the wall shows came back over the socket.
    await expect.poll(firstLive, { timeout: 10_000 }).toBe(false);
    await expect.poll(async () => { const p = await player(); return [p.status, p.positionS]; }).toEqual(["stopped", 0]);
  });

  test("stopping keeps the queue, so the same album can start again", async () => {
    await openAlbum();
    await tapOn(await one("play-all"));
    await expect.poll(status, { timeout: 10_000 }).toBe("playing");
    // the first row live, its control the one that stops it (final review C29: the case tapped
    // before it was, and never looked for the stop)
    await expect.poll(firstLive, { timeout: 10_000 }).toBe(true);
    const queued = ((await player()).queue as Json[]).map((q) => String(q.workId));
    expect(queued.length).toBeGreaterThan(0);
    await tapOn(await one("track-play"));
    await expect.poll(status, { timeout: 10_000 }).toBe("stopped");
    await expect.poll(firstLive, { timeout: 10_000 }).toBe(false);
    // the album's whole queue still there, to start again
    expect(((await player()).queue as Json[]).map((q) => String(q.workId))).toEqual(queued);
  });

  test("shows elapsed and total time", async () => {
    await playSomething();
    await expect.poll(async () => (await all("np-time"))[0]?.text ?? "").toMatch(/^\d+:\d\d \/ \d+:\d\d$/);
  });

  // A 3px line is right to look at and impossible to hit with a fingertip.
  test("the touch target is far taller than the line it draws", async () => {
    await playSomething();
    expect((await one("scrub")).rect[3]).toBeGreaterThanOrEqual(28);
  });
});
