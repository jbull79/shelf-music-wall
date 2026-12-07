import { expect, test } from "@playwright/test";
import { launchWallRs, type LaunchedWall } from "./wallRs.js";

/**
 * The native wall's start-up splash (loading.spec.ts's cases). The splash shows only while a wall
 * starts, so each case starts a wall of its own: the binary at SHELF_WALL_RS_BIN, against
 * SHELF_SERVER (default http://127.0.0.1:18080), its test port on SHELF_WALL_RS_SPARE_PORT (default
 * 9225), in a 1600x720 window, and closes it afterwards. The running wall (SHELF_WALL_RS_PORT) is
 * not touched. The splash holds at least 4.5 s (splash.rs `up`), so the tree is read at once.
 * Skipped unless both SHELF_WALL_RS_PORT and SHELF_WALL_RS_BIN are set. Silent: nothing plays.
 */
const PORT = Number(process.env.SHELF_WALL_RS_PORT ?? 0);
const BIN = process.env.SHELF_WALL_RS_BIN ?? "";
const SPARE = Number(process.env.SHELF_WALL_RS_SPARE_PORT ?? 9225);
const SERVER = process.env.SHELF_SERVER ?? "http://127.0.0.1:18080";
test.skip(!PORT || !BIN, "only with SHELF_WALL_RS_PORT and SHELF_WALL_RS_BIN (a wall binary this machine can start)");
test.describe.configure({ timeout: 60_000, mode: "serial" });

let started: LaunchedWall | null = null;
test.afterEach(async () => {
  await started?.stop();
  started = null;
});

const count = async (id: string): Promise<number> => (await started!.wall.byTestId(id)).length;

test.describe("loading screen", () => {
  test("shows a shelf-shaped placeholder while the collection is on its way", async () => {
    started = await launchWallRs(BIN, SERVER, SPARE);
    await expect.poll(() => count("loading"), { timeout: 5_000 }).toBe(1);
    // Shelf-shaped, not a spinner: the placeholders stand where the records will.
    expect(await count("loading-spine")).toBeGreaterThan(10);
    expect((await started.wall.byTestId("loading"))[0]!.text.toLowerCase()).toContain("shelf");
  });

  test("gives way to the real shelf and does not linger", async () => {
    started = await launchWallRs(BIN, SERVER, SPARE);
    await expect.poll(() => count("loading"), { timeout: 5_000 }).toBe(1);
    await expect.poll(() => count("spine"), { timeout: 15_000 }).toBeGreaterThan(0);
    expect(await count("loading")).toBe(0);
    expect(await count("loading-spine")).toBe(0);
  });

  // Plan ruling 11: the web's CSS font stack and its font file over HTTP. The native wall bakes
  // its wordmark from the Rubik it carries in the binary (splash.rs RUBIK_TTF, checked by
  // the_wordmark_is_rubik_in_its_grey_with_a_shadow_below); there is no stack or URL to read.
  test("the wordmark uses the bundled font, and it is fetchable", async () => {
    test.skip(true, "web-only (plan ruling 11): a CSS font-family and an HTTP font fetch");
  });

  // Plan ruling 11: role=status and aria-live are the web page's ARIA; the native wall has none.
  test("announces itself", async () => {
    test.skip(true, "web-only (plan ruling 11): ARIA role and aria-live");
  });
});
