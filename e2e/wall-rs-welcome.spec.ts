import { expect, test } from "@playwright/test";
import { connectWallRs, launchWallRs, type LaunchedWall, type WallElement, type WallRs } from "./wallRs.js";

/**
 * The native wall's first-run welcome (welcome.spec.ts's cases). The web fakes an empty Albums
 * shelf by answering its request; the native wall cannot be lied to that way, and the owner's library is
 * never emptied, so the brand-new wall is a second wall (SHELF_WALL_RS_BIN, on
 * SHELF_WALL_RS_SPARE_PORT, default 9225) against a scratch server with no music:
 * SHELF_EMPTY_SERVER, e.g. packages/server started with its own temp SHELF_DB_PATH and
 * SHELF_ART_PATH, an empty SHELF_MUSIC_PATH and no Navidrome. The cases refuse a server that has
 * albums. The last case runs on the running wall (SHELF_WALL_RS_PORT), which has albums. Silent.
 */
const PORT = Number(process.env.SHELF_WALL_RS_PORT ?? 0);
const BIN = process.env.SHELF_WALL_RS_BIN ?? "";
const SPARE = Number(process.env.SHELF_WALL_RS_SPARE_PORT ?? 9225);
const EMPTY = process.env.SHELF_EMPTY_SERVER ?? "";
test.skip(!PORT, "only with SHELF_WALL_RS_PORT (a running native wall with --automation-port)");
test.describe.configure({ timeout: 60_000, mode: "serial" });

const centre = (e: WallElement): { x: number; y: number } => ({ x: e.rect[0] + e.rect[2] / 2, y: e.rect[1] + e.rect[3] / 2 });

test.describe("a brand-new wall", () => {
  test.skip(!BIN || !EMPTY, "only with SHELF_WALL_RS_BIN and SHELF_EMPTY_SERVER (a scratch server with no music)");
  let started: LaunchedWall;
  let wall: WallRs;
  const one = async (id: string): Promise<WallElement> => {
    await expect.poll(async () => (await wall.byTestId(id)).length, { message: id, timeout: 15_000 }).toBeGreaterThan(0);
    return (await wall.byTestId(id))[0]!;
  };
  const tapOn = async (e: WallElement): Promise<void> => { const c = centre(e); await wall.tap(c.x, c.y); };
  const shelfInView = async (): Promise<string> => String((await wall.byTestId("shelves"))[0]?.state.shelf ?? "");

  test.beforeAll(async () => {
    const albums = (await (await fetch(`${EMPTY}/api/shelves/albums`)).json()) as { items: unknown[] };
    expect(albums.items, "SHELF_EMPTY_SERVER must have no albums (never the owner's library)").toHaveLength(0);
    started = await launchWallRs(BIN, EMPTY, SPARE);
    wall = started.wall;
  });
  test.afterAll(async () => { await started?.stop(); });
  test.beforeEach(async () => {
    // on the Albums shelf, the splash gone, nothing over it
    await one("shelves");
    await expect.poll(async () => (await wall.byTestId("loading")).length, { timeout: 15_000 }).toBe(0);
    await wall.key("Escape");
    if ((await shelfInView()) !== "albums") {
      await tapOn(await one("shelf-tab-albums"));
      await expect.poll(shelfInView, { timeout: 5_000 }).toBe("albums");
    }
    await wall.settled(300, 0);
  });

  test("shows the three steps where the albums will be, and the radio works from it", async () => {
    await one("welcome");
    expect((await wall.byTestId("welcome-step")).map((s) => s.key)).toEqual(["1", "2", "3"]);
    await one("welcome-pair");

    await tapOn(await one("welcome-radio"));
    await expect.poll(shelfInView, { timeout: 5_000 }).toBe("radio");
    await expect.poll(async () => (await wall.byTestId("welcome")).length, { timeout: 5_000 }).toBe(0);
  });

  test("Connect music opens Settings", async () => {
    await tapOn(await one("welcome-music"));
    await one("settings");
    await tapOn(await one("settings-close"));
    await expect.poll(async () => (await wall.byTestId("settings")).length, { timeout: 5_000 }).toBe(0);
  });
});

test("a wall with albums never shows the welcome", async () => {
  const wall = await connectWallRs(PORT);
  try {
    await expect.poll(async () => (await wall.byTestId("spine")).length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(await wall.byTestId("welcome")).toHaveLength(0);
  } finally {
    wall.close();
  }
});
