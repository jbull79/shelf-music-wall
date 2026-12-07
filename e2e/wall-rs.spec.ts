import { expect, test } from "@playwright/test";
import { connectWallRs, onlyLooping, type WallRs } from "./wallRs.js";
import { holdPlayer } from "./wallRs.js";

/**
 * The native wall (packages/wall-rs), driven through its dev-only test port. Skipped unless
 * SHELF_WALL_RS_PORT says where that port is: `pnpm exec playwright test -c playwright.wall-rs.config.ts`.
 */
const PORT = Number(process.env.SHELF_WALL_RS_PORT ?? 0);
test.skip(!PORT, "only with SHELF_WALL_RS_PORT (a running native wall with --automation-port)");

let wall: WallRs;
test.beforeAll(async () => { wall = await connectWallRs(PORT); });
test.afterAll(() => wall?.close());

const firstSpine = async () => (await wall.byTestId("spine"))[0]!;

test("the shelf's spines are on screen", async () => {
  await expect.poll(async () => (await wall.byTestId("spine")).length, { timeout: 15_000 }).toBeGreaterThan(10);
  const s = await firstSpine();
  expect(s.key).toMatch(/\S/);
  expect(s.rect[2]).toBeGreaterThanOrEqual(32);
});

test("a finger drags the shelf one to one", async () => {
  // follow a spine from the middle of the screen, so it stays on screen after the drag
  const spines = await wall.byTestId("spine");
  const before = spines[Math.floor(spines.length / 2)]!;
  const [x0, y0, w, h] = before.rect;
  const points = Array.from({ length: 21 }, (_, i) => ({ x: x0 + w / 2 - i * 20, y: y0 + h / 2 }));
  await wall.touchPath(points);
  const after = (await wall.byTestId("spine")).find((e) => e.key === before.key);
  expect(after, "the spine is still placed").toBeTruthy();
  expect(Math.abs(after!.rect[0] - (before.rect[0] - 400))).toBeLessThanOrEqual(2);
  await wall.touchPath(points.slice().reverse()); // put it back
});

test("the shelf keeps up while a finger scrolls it", async () => {
  // the web wall's floor (wall.spec, 2026-10-08), read off the wall's own frame times: four long
  // swipes back and forth across the middle of the screen, then the recent frames' p90 and the share
  // over 25 ms. A floor, not a target: worse than this is a regression.
  const shelves = (await wall.byTestId("shelves"))[0]!;
  const [x0, y0, w, h] = shelves.rect;
  const y = y0 + h / 2;
  for (let i = 0; i < 4; i++) {
    const dir = i % 2 === 0 ? -1 : 1;
    const path = Array.from({ length: 30 }, (_, k) => ({ x: x0 + w / 2 + (dir * k * w * 0.4) / 29, y }));
    await wall.touchPath(path);
  }
  const s = await wall.stats();
  console.log(`wall-rs scroll: p90 ${s.p90.toFixed(1)} ms, ${(s.over25 * 100).toFixed(0)}% over 25 ms`);
  expect(s.p90).toBeLessThan(50);
  expect(s.over25).toBeLessThan(0.3);
});

test("an idle wall draws nothing, or 30 frames a second for a marquee", async () => {
  // once every picture asked for is in and nothing has moved for a moment...
  const s = await wall.settled();
  const t0 = Date.now();
  await new Promise((r) => setTimeout(r, 2_000));
  const frames = (await wall.stats()).frames - s.frames;
  if (onlyLooping(s)) {
    // a title sliding or the EQ bars on screen: no more than 30 frames a second (timed, not assumed)
    const perSecond = frames / ((Date.now() - t0) / 1000);
    expect(perSecond, `${s.animating?.join(",")}: ${frames} frames`).toBeLessThanOrEqual(31.5);
  } else {
    // ...two seconds go by without a single frame
    expect(frames).toBe(0);
  }
});

// Ported from wall.spec (stage 8): the server's own player playing out of the Pi, into the silent
// PipeWire output the Pi's e2e run makes (local:shelf_test_silent). It plays, so it runs only in
// the announced audible run (SHELF_AUDIBLE=1, Task 6); the destination is put back after.
const SERVER = process.env.SHELF_SERVER ?? "http://127.0.0.1:18080";
const SILENT = "local:shelf_test_silent";
test("the wall's own player plays out of the Pi", async () => {
  test.skip(process.env.SHELF_AUDIBLE !== "1", "plays: only in the announced audible run (into the Pi's silent output)");
  test.setTimeout(150_000);
  const get = async (path: string): Promise<Record<string, unknown>> => (await (await fetch(`${SERVER}${path}`)).json()) as Record<string, unknown>;
  const post = async (path: string, body?: unknown): Promise<boolean> =>
    (await fetch(`${SERVER}${path}`, { method: "POST", headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })).ok;
  // the player, its queue's track and its destination, all put back after (Review B: a null
  // destination was left on the silent sink, and the track was lost)
  const was = (await get("/api/destinations")).selected as string | null;
  test.skip(was === null, "no destination chosen to put back afterwards");
  const held = await holdPlayer(SERVER);
  try {
    // Shelf re-reads the Pi's outputs every minute; the silent one was only just made.
    await expect.poll(async () => ((await get("/api/destinations")).destinations as { id: string; available: boolean }[]).some((d) => d.id === SILENT && d.available),
      { timeout: 75_000, intervals: [2_000] }).toBe(true);
    expect(await post("/api/player/destination", { id: SILENT })).toBe(true);
    const items = (await get("/api/shelves/albums")).items as { id: string }[];
    expect(await post("/api/player/play", { workId: items[0]!.id, mode: "all" })).toBe(true);
    // Under way, and still moving a few seconds later: mpv is playing into PipeWire, not stuck.
    const position = async (): Promise<number> => Number((await get("/api/player")).positionS);
    await expect.poll(position, { timeout: 20_000 }).toBeGreaterThan(1);
    const at = await position();
    await expect.poll(position, { timeout: 10_000 }).toBeGreaterThan(at + 2);
  } finally {
    await held.restore();
  }
});
