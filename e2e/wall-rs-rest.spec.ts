import { expect, test } from "@playwright/test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectWallRs, type WallElement, type WallRs } from "./wallRs.js";

/**
 * The native wall at rest (stage 6): the clock, resting from idle, the night's screen off, an open
 * album holding it awake, and the meters fed through the test port.
 *
 * Silent: nothing is played. The rest settings are server-wide (The owner's walls rest by them too), so
 * they are read first and put back in afterAll, and the wall is woken before it ends. They are
 * also written to $TMPDIR/shelf-wall-rs-rest-saved.json before anything changes, and a run that
 * finds that file (an interrupted run) puts those back first. The idle and
 * night cases need the kiosk (the wall rests only full screen, ruling 2): they run only with
 * SHELF_WALL_RS_KIOSK=1 (shelf). Skipped unless SHELF_WALL_RS_PORT is set; SHELF_SERVER
 * (default http://127.0.0.1:18080, the tunnel to shelf) is the server the wall is showing.
 */
const PORT = Number(process.env.SHELF_WALL_RS_PORT ?? 0);
const SERVER = process.env.SHELF_SERVER ?? "http://127.0.0.1:18080";
const KIOSK = process.env.SHELF_WALL_RS_KIOSK === "1";
test.skip(!PORT, "only with SHELF_WALL_RS_PORT (a running native wall with --automation-port)");
test.describe.configure({ timeout: 150_000, mode: "serial" });

type Json = Record<string, unknown>;
let wall: WallRs;
let player0 = "";
/** The rest settings as they were, by key: put back in afterAll. */
const KEYS: Record<string, string> = {
  rest_mode: "restMode", rest_after: "restAfter", rest_meter: "restMeter", rest_clock: "restClock", weather: "weather",
  screen_off: "screenOff", screen_off_method: "screenOffMethod", screen_off_after: "screenOffAfter", night_from: "nightFrom", night_to: "nightTo",
};
const saved: Record<string, string> = {};
const SAVED = join(tmpdir(), "shelf-wall-rs-rest-saved.json");

const api = async (method: string, path: string, body?: unknown): Promise<Json> => {
  const r = await fetch(`${SERVER}${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  expect(r.ok, `${method} ${path}: ${r.status}`).toBe(true);
  const t = await r.text();
  return t ? (JSON.parse(t) as Json) : {};
};
const player = async (): Promise<string> => {
  const p = await api("GET", "/api/player");
  const c = (p.current ?? {}) as Json;
  return JSON.stringify([p.status, c.workId ?? null, c.stationId ?? null, c.episodeId ?? null]);
};
/** Rest settings changed on the server, then fetched again by the wall. */
const set = async (values: Record<string, string>): Promise<void> => {
  for (const [k, v] of Object.entries(values)) await api("PUT", `/api/settings/${k}`, { value: v });
  await wall.refresh();
};
const all = async (id: string): Promise<WallElement[]> => wall.byTestId(id);
const one = async (id: string, timeout = 15_000): Promise<WallElement> => {
  await expect.poll(async () => (await all(id)).length, { message: id, timeout }).toBeGreaterThan(0);
  return (await all(id))[0]!;
};
const restState = async (): Promise<string> => String((await all("rest-view"))[0]?.state.rest ?? "awake");
/** A spine fully on screen. */
const aSpine = async (): Promise<WallElement> => {
  const w = (await one("shelves")).rect[2];
  const s = (await all("spine")).filter((x) => x.rect[0] >= 0 && x.rect[0] + x.rect[2] <= w);
  expect(s.length).toBeGreaterThan(0);
  return s[Math.floor(s.length / 2)]!;
};
const tapOn = async (e: WallElement): Promise<void> => wall.tap(e.rect[0] + e.rect[2] / 2, e.rect[1] + e.rect[3] / 2);
/** Someone there: a key wakes a resting wall and does nothing else (and restarts the idle time). */
const touch = async (): Promise<void> => wall.key("Escape");
/** The wall woken, if it rests. */
const wake = async (): Promise<void> => {
  if ((await restState()) !== "awake") await touch();
  await expect.poll(restState, { timeout: 5_000 }).toBe("awake");
};
const isOpen = async (): Promise<boolean> => (await all("gl-open")).length > 0;
/** Before any tap on a spine: nothing open, so the tap cannot land on a row that plays. */
const nothingOpen = async (): Promise<void> => {
  await wall.settled(300, 0);
  expect(await isOpen(), "nothing open before a spine is tapped").toBe(false);
};
/** Every saved setting put back, each tried whatever the others do; true if all went back. */
const restore = async (values: Record<string, string>): Promise<boolean> => {
  let ok = true;
  for (const [k, v] of Object.entries(values)) {
    try { await api("PUT", `/api/settings/${k}`, { value: v }); } catch { ok = false; }
  }
  return ok;
};

test.beforeAll(async () => {
  wall = await connectWallRs(PORT);
  player0 = await player();
  // an interrupted run left its settings: The owner's are the ones it saved
  if (existsSync(SAVED)) {
    expect(await restore(JSON.parse(readFileSync(SAVED, "utf8")) as Record<string, string>), "the last run's settings put back").toBe(true);
    rmSync(SAVED);
  }
  const shelf = await api("GET", "/api/shelf");
  for (const [k, f] of Object.entries(KEYS)) saved[k] = String(shelf[f]);
  writeFileSync(SAVED, JSON.stringify(saved));
});

test.afterAll(async () => {
  try {
    const back = await restore(saved);
    if (back) rmSync(SAVED, { force: true });
    await wall.refresh().catch(() => undefined);
    await wake().catch(() => undefined);
    expect(back, "every rest setting put back").toBe(true);
    expect(await player(), "nothing played").toBe(player0);
  } finally {
    wall.close();
  }
});

test("rest-now shows the clock, and a tap on a spine wakes the wall without opening it", async () => {
  // awake first, and the owner's own rest settings out of the way (rest-now always rests, never goes off)
  await wake();
  await set({ rest_mode: "off", screen_off: "off", weather: "on", rest_clock: "on" });
  await nothingOpen();
  const spine = await aSpine();
  // the server's weather asked first, so the wall's own ask finds it ready
  const w = await api("GET", "/api/weather").catch(() => ({}) as Json);
  await wall.restNow();
  await expect.poll(restState).toBe("rest");
  // either clock the person chose (Settings: 24 hour "14:05", 12 hour "2:05 pm")
  expect((await one("rest-time")).text).toMatch(/^(\d\d:\d\d|\d{1,2}:\d\d [ap]m)$/);
  await one("rest-date");
  if ((w as Json).reading) expect((await one("rest-weather")).text.length).toBeGreaterThan(0);
  await tapOn(spine);
  await expect.poll(restState).toBe("awake");
  await wall.settled(300, 0);
  expect(await isOpen(), "the waking tap opens nothing").toBe(false);
});

test("the meter, fed as if playing, draws from the server's feed in both kinds", async () => {
  test.skip(!JSON.parse(player0)[1] && !JSON.parse(player0)[2], "needs a track on the player (paused)");
  await wake();
  for (const kind of ["vu", "spectrum"]) {
    await set({ rest_mode: "off", screen_off: "off", rest_meter: kind });
    await wall.restNow(true);
    const m = await one("rest-meter");
    // since 2026-10-28 a Sonos moves too (its frames come from the song's file); only no output is still
    const none = (await api("GET", "/api/player")).sinkKind === "none";
    expect(m.state).toMatchObject({ kind, source: none ? "still" : "server" });
    await one("rest-cover");
    await one("rest-title");
    if (!none) {
      // the frames it is fed move it (each answered once drawn)
      const bands = Array.from({ length: 48 }, (_, b) => (b % 7) / 7);
      await expect.poll(async () => {
        await wall.meter(0.6, 0.4, bands);
        return Number((await one("rest-meter")).state.level ?? 0);
      }, { message: `${kind} moves with its feed`, timeout: 5_000 }).toBeGreaterThan(0.05);
    }
    await wake();
  }
});

test("idle a minute: the wall rests", async () => {
  test.skip(!KIOSK, "rests only full screen (the kiosk)");
  await wake();
  await set({ rest_mode: "on", rest_after: "1", rest_clock: "on", screen_off: "off" });
  await touch(); // the idle clock starts now
  await expect.poll(restState, { timeout: 75_000, intervals: [2_000] }).toBe("rest");
  await wake();
});

test("at night it goes straight to off, and a tap wakes it", async () => {
  test.skip(!KIOSK, "rests only full screen (the kiosk)");
  test.skip(JSON.parse(await player())[0] === "playing", "off needs nothing playing");
  await wake();
  // the night from an hour ago to two hours on: the hour turning mid-case, or the Mac's clock an
  // hour off the Pi's, still leaves the wall's hour inside it
  const hour = new Date().getHours();
  const hh = (h: number): string => String(h % 24).padStart(2, "0");
  await set({ rest_mode: "on", rest_after: "1", rest_clock: "on", screen_off: "on", screen_off_method: "black", night_from: hh(hour + 23), night_to: hh(hour + 2) });
  await nothingOpen();
  const spine = await aSpine();
  await touch();
  await expect.poll(restState, { timeout: 75_000, intervals: [2_000] }).toBe("off");
  await tapOn(spine);
  await expect.poll(restState, { timeout: 5_000 }).toBe("awake");
  await wall.settled(300, 0);
  expect(await isOpen(), "the waking tap opens nothing").toBe(false);
});

test("an open album holds the wall awake", async () => {
  test.skip(!KIOSK, "rests only full screen (the kiosk)");
  await wake();
  await set({ rest_mode: "on", rest_after: "1", rest_clock: "on", screen_off: "off" });
  await nothingOpen();
  await tapOn(await aSpine());
  await expect.poll(isOpen, { timeout: 8_000 }).toBe(true);
  await new Promise((r) => setTimeout(r, 65_000));
  expect(await restState()).toBe("awake");
  await wall.key("Escape");
  await expect.poll(isOpen, { timeout: 8_000 }).toBe(false);
});
