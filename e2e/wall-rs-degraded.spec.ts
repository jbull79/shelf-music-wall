import { expect, test } from "@playwright/test";
import { connectWallRs, holdPlayer, type WallElement, type WallRs, pinContentsShown } from "./wallRs.js";

/**
 * The library-offline drill on the native wall (degraded.spec.ts's cases; plan ruling 10). Run
 * once, by hand, under scripts/degraded-drill.sh on shelf and only with the owner's go-ahead: the
 * script stops the music index (Navidrome) first and starts it again afterwards. Skipped unless
 * SHELF_DEGRADED=1, and the case that taps ▶ also needs SHELF_AUDIBLE=1 (if the library were not
 * really offline, it would play); it puts the player back after (holdPlayer). SHELF_SERVER
 * (default http://127.0.0.1:18080) is the server.
 */
const PORT = Number(process.env.SHELF_WALL_RS_PORT ?? 0);
const SERVER = process.env.SHELF_SERVER ?? "http://127.0.0.1:18080";
test.skip(!PORT, "only with SHELF_WALL_RS_PORT (a running native wall with --automation-port)");
test.skip(process.env.SHELF_DEGRADED !== "1", "only inside scripts/degraded-drill.sh, by hand, with the owner's go-ahead (ruling 10)");
test.describe.configure({ timeout: 60_000, mode: "serial" });

type Json = Record<string, unknown>;
let wall: WallRs;
let restoreOpen: () => Promise<void> = async () => {};
test.beforeAll(async () => { wall = await connectWallRs(PORT); restoreOpen = await pinContentsShown(SERVER); await wall.refresh(); });
test.afterAll(async () => { await restoreOpen(); await wall?.refresh().catch(() => {}); wall?.close(); });

const api = async (method: string, path: string): Promise<Json> => {
  const r = await fetch(`${SERVER}${path}`, { method });
  expect(r.ok, `${method} ${path}: ${r.status}`).toBe(true);
  const t = await r.text();
  return t ? (JSON.parse(t) as Json) : {};
};
const centre = (e: WallElement): { x: number; y: number } => ({ x: e.rect[0] + e.rect[2] / 2, y: e.rect[1] + e.rect[3] / 2 });
const tapOn = async (e: WallElement): Promise<void> => { const c = centre(e); await wall.tap(c.x, c.y); };
const one = async (id: string, timeout = 8_000): Promise<WallElement> => {
  await expect.poll(async () => (await wall.byTestId(id)).length, { message: id, timeout }).toBeGreaterThan(0);
  return (await wall.byTestId(id))[0]!;
};
/** The first album spine fully on screen, on the Albums shelf, nothing open. */
const firstAlbum = async (): Promise<WallElement> => {
  await wall.key("Escape");
  await expect.poll(async () => (await wall.byTestId("gl-open")).length, { timeout: 8_000 }).toBe(0);
  if (String((await wall.byTestId("shelves"))[0]?.state.shelf) !== "albums") {
    await tapOn(await one("shelf-tab-albums"));
    await expect.poll(async () => String((await wall.byTestId("shelves"))[0]?.state.shelf), { timeout: 5_000 }).toBe("albums");
  }
  await wall.settled(300, 0);
  const s = (await wall.byTestId("spine")).filter((x) => x.key.startsWith("h1:") && x.rect[0] >= 0).sort((a, b) => a.rect[0] - b.rect[0]);
  expect(s.length).toBeGreaterThan(0);
  return s[0]!;
};
const openFirst = async (): Promise<void> => {
  await tapOn(await firstAlbum());
  await one("album-view");
  await wall.settled(400, 0);
};

test.afterEach(async () => { await wall.key("Escape"); });

test.describe("library offline", () => {
  test("the shelf still draws from the catalogue it already has", async () => {
    const shelf = await api("GET", "/api/shelf");
    expect((shelf.albums as unknown[]).length).toBeGreaterThan(20);
    await wall.refresh();
    await expect.poll(async () => (await wall.byTestId("spine")).length, { timeout: 15_000 }).toBeGreaterThan(0);
  });

  test("an album still opens with its tracklist", async () => {
    await openFirst();
    await one("track-row");
  });

  test("a song that cannot be streamed pauses, keeps the queue, and says why", async () => {
    test.skip(process.env.SHELF_AUDIBLE !== "1", "plays: only in the announced audible run");
    // ▶ replaces the queue: what the player had goes back after, paused (final review C26)
    const held = await holdPlayer(SERVER);
    try {
      await openFirst();
      await tapOn(await one("track-play"));
      await expect.poll(async () => (await wall.byTestId("np-error"))[0]?.text ?? "", { timeout: 20_000 }).toMatch(/couldn't be played/);
      const player = await api("GET", "/api/player");
      expect(player.status).toBe("paused");
      expect((player.queue as unknown[]).length).toBeGreaterThan(0);
      expect(String(player.lastError)).toMatch(/music library may be offline/);
    } finally {
      await held.restore();
    }
  });
});
