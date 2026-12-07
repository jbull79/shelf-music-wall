import { expect, test } from "@playwright/test";
import { connectWallRs, type WallElement, type WallRs, pinContentsShown } from "./wallRs.js";

/**
 * The native wall's search (stage 4): the wall keyboard and the search box, classic filtering,
 * rich results and opening from them, the found song, the artist view, and the Add sheet's New
 * playlist. Driven through the wall's dev-only test port and the server's API.
 *
 * Silent: nothing here plays. A result row opens an album and never plays it, and every tap is
 * kept clear of the player bar (its transport) and the keyboard. The rich_search setting is put
 * back at the end, and the playlist the New playlist case makes is deleted. Skipped unless
 * SHELF_WALL_RS_PORT is set; SHELF_SERVER (default http://127.0.0.1:18080, the tunnel to
 * shelf) is the server the wall is showing.
 */
const PORT = Number(process.env.SHELF_WALL_RS_PORT ?? 0);
const SERVER = process.env.SHELF_SERVER ?? "http://127.0.0.1:18080";
test.skip(!PORT, "only with SHELF_WALL_RS_PORT (a running native wall with --automation-port)");
test.describe.configure({ timeout: 60_000, mode: "serial" });

type Json = Record<string, unknown>;
let wall: WallRs;
let saved: { rich: boolean; status: string };
/** The names of playlists the spec asks for: deleted at the end whatever happened (review D). */
const madeNames: string[] = [];

const api = async (method: string, path: string, body?: unknown): Promise<Json> => {
  const r = await fetch(`${SERVER}${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  expect(r.ok, `${method} ${path}: ${r.status}`).toBe(true);
  const t = await r.text();
  return t ? (JSON.parse(t) as Json) : {};
};
const status = async (): Promise<string> => String((await api("GET", "/api/player")).status);
const centre = (e: WallElement): { x: number; y: number } => ({ x: e.rect[0] + e.rect[2] / 2, y: e.rect[1] + e.rect[3] / 2 });
const tapOn = async (e: WallElement): Promise<void> => { const c = centre(e); await wall.tap(c.x, c.y); };
const all = async (id: string): Promise<WallElement[]> => wall.byTestId(id);
const one = async (id: string): Promise<WallElement> => {
  await expect.poll(async () => (await all(id)).length, { message: id, timeout: 8_000 }).toBeGreaterThan(0);
  return (await all(id))[0]!;
};
const gone = async (id: string): Promise<void> => {
  await expect.poll(async () => (await all(id)).length, { message: `${id} gone`, timeout: 8_000 }).toBe(0);
};
const value = async (): Promise<string> => String((await one("search")).state.value);

/** Where a tap is safe: above the bar (and its transport) and the keyboard, below the chrome. */
const safeY = async (): Promise<number> => {
  const kb = (await all("wall-keyboard"))[0];
  const bar = (await all("now-playing"))[0];
  const screen = (await one("shelves")).rect;
  // a tucked bar's handle strip takes taps too (final review)
  const handle = (await all("bar-handle"))[0];
  const bottoms = [kb?.rect[1], bar && bar.state.tucked === false ? bar.rect[1] : undefined, handle?.rect[1], screen[3]].filter((v): v is number => v !== undefined);
  return Math.min(...bottoms) - 8;
};
const safe = async (rows: WallElement[]): Promise<WallElement[]> => {
  const y = await safeY();
  return rows.filter((r) => r.rect[1] > 100 && r.rect[1] + r.rect[3] < y);
};

/** A row of `id` clear of the bar and keyboard, scrolling the panel (a held drag, no coast) to
 *  bring one up if it has to; null if none comes. */
const safeRow = async (id: string): Promise<WallElement | null> => {
  const w = (await one("shelves")).rect[2];
  for (let i = 0; i < 20; i++) {
    const rows = await safe(await all(id));
    if (rows.length) return rows[0]!;
    await wall.touchPath(Array.from({ length: 12 }, (_, k) => ({ x: w * 0.75, y: 380 - k * 20 })));
    await wall.settled(200, 0);
  }
  return null;
};

const setRich = async (on: boolean): Promise<void> => {
  await api("PUT", "/api/settings/rich_search", { value: on ? "on" : "off" });
  await wall.refresh();
};
/** The search box focused (the chrome shown first if it has gone up). */
const focusSearch = async (): Promise<void> => {
  // the chrome down first (while it slides away its box is drawn but a tap only brings it back)
  if (!(await all("chrome")).length) {
    await tapOn(await one("chrome-handle"));
    await one("chrome");
  }
  await tapOn(await one("search"));
  await expect.poll(async () => (await one("search")).state.focused).toBe(true);
};
const typeQuery = async (q: string): Promise<void> => { await focusSearch(); await wall.type(q); };
/** Back to a clean wall: no query, nothing focused, nothing open. */
const reset = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) {
    if ((await all("artist-view")).length || (await all("album-view")).length || (await all("wall-keyboard")).length) {
      await wall.key("Escape");
      await wall.settled(300, 3500);
    }
  }
  // a query left unfocused: its ✕ (Escape only clears a focused box)
  if (!(await all("chrome")).length) {
    await tapOn(await one("chrome-handle"));
    await one("chrome");
  }
  if ((await all("search-clear")).length) await tapOn(await one("search-clear"));
  await gone("search-clear");
  await wall.settled(300, 0);
};
const spines = async (): Promise<number> => (await all("spine")).length;

let restoreOpen: () => Promise<void> = async () => {};
test.beforeAll(async () => {
  wall = await connectWallRs(PORT);
  const shelf = await api("GET", "/api/shelf?albums=none");
  saved = { rich: shelf.richSearch === true, status: await status() };
  restoreOpen = await pinContentsShown(SERVER);
  await wall.refresh();
});

test.afterAll(async () => {
  await restoreOpen();
  if (saved) await api("PUT", "/api/settings/rich_search", { value: saved.rich ? "on" : "off" }).catch(() => {});
  const lists = ((await api("GET", "/api/playlists").catch(() => ({ playlists: [] }))).playlists ?? []) as { id: number; name: string }[];
  for (const p of lists.filter((l) => madeNames.includes(l.name))) await fetch(`${SERVER}/api/playlists/${p.id}`, { method: "DELETE" }).catch(() => {});
  await wall?.refresh().catch(() => {});
  await reset().catch(() => {});
  wall?.close();
});

test.afterEach(async () => {
  // nothing here may start the music
  if (saved.status !== "playing") expect(await status()).not.toBe("playing");
});

test("the wall keyboard types into the box, shift once", async () => {
  await reset();
  await focusSearch();
  await one("wall-keyboard");
  for (const c of "ab") await tapOn(await one(`kb-${c}`));
  await tapOn(await one("kb-shift"));
  expect((await one("kb-shift")).state.on).toBe(true);
  await tapOn(await one("kb-c"));
  await tapOn(await one("kb-d"));
  expect(await value()).toBe("abCd");
  expect((await one("kb-shift")).state.on).toBe(false);
  await tapOn(await one("kb-backspace"));
  await tapOn(await one("kb-layer"));
  await tapOn(await one("kb-/"));
  expect(await value()).toBe("abC/");
  await tapOn(await one("kb-layer"));
  await tapOn(await one("kb-clear"));
  expect(await value()).toBe("");
  await tapOn(await one("kb-hide"));
  await gone("wall-keyboard");
  expect((await one("search")).state.focused).toBe(false);
});

test("classic: the shelf narrows, a nonsense query says so, ✕ and Escape bring it back", async () => {
  await reset();
  await setRich(false);
  const before = await spines();
  await typeQuery("beatles");
  await expect.poll(spines).toBeLessThan(before);
  const narrowed = await spines();
  await wall.type("zzqqxx");
  expect((await one("shelf-empty")).text).toBe("Nothing matches “beatleszzqqxx”.");
  await tapOn(await one("search-clear"));
  await gone("shelf-empty");
  await expect.poll(spines).toBeGreaterThan(narrowed);
  await typeQuery("zzqqxx");
  await one("shelf-empty");
  await wall.key("Escape");
  await gone("shelf-empty");
  expect(await value()).toBe("");
  await gone("wall-keyboard");
});

test("classic: typing closes an open album", async () => {
  await reset();
  await setRich(false);
  const s = (await all("spine")).find((e) => e.state.kind === "albums" && e.rect[0] > 300 && e.rect[0] < 1000)!;
  await wall.tap(centre(s).x, s.rect[1] + 100);
  await one("album-view");
  await wall.settled(300, 4000);
  await typeQuery("a");
  await gone("album-view");
});

test("rich: grouped results come once typing pauses, and an album row opens its album", async () => {
  await reset();
  await setRich(true);
  await typeQuery("abbey road");
  await one("search-results");
  await one("search-albums");
  await tapOn(await one("kb-hide"));
  const row = await safeRow("search-album");
  expect(row).not.toBeNull();
  const id = row!.key;
  await wall.tap(row!.rect[0] + 200, centre(row!).y);
  await gone("search-results");
  await expect.poll(async () => (await all("album-view"))[0]?.state.workId, { timeout: 10_000 }).toBe(id);
  expect(await value()).toBe("");
});

test("rich: a song row opens its album with the song marked", async () => {
  await reset();
  await setRich(true);
  await typeQuery("sultans of swing");
  await one("search-songs");
  await tapOn(await one("kb-hide"));
  const row = await safeRow("search-song");
  expect(row).not.toBeNull();
  const track = row!.key;
  await wall.tap(row!.rect[0] + 200, centre(row!).y);
  await one("album-view");
  await expect.poll(async () => (await all("track-row")).some((r) => r.state.workId === track), { timeout: 10_000 }).toBe(true);
});

test("rich: an artist row opens the artist view; ✕, Escape and a tile", async () => {
  const r = await fetch(`${SERVER}/api/artist?name=x`);
  test.skip(r.status === 404, "the server has no /api/artist yet");
  await reset();
  await setRich(true);
  const open = async (): Promise<void> => {
    await typeQuery("radiohead");
    await one("search-artists");
    await tapOn(await one("kb-hide"));
    const a = (await safeRow("search-artist"))!;
    await wall.tap(a.rect[0] + 200, centre(a).y);
    await one("artist-view");
    await one("artist-album");
  };
  await open();
  await tapOn(await one("artist-close"));
  await gone("artist-view");
  await open();
  await wall.key("Escape");
  await gone("artist-view");
  await open();
  const tile = (await safe(await all("artist-album")))[0]!;
  await tapOn(tile);
  await gone("artist-view");
  await expect.poll(async () => (await all("album-view"))[0]?.state.workId, { timeout: 10_000 }).toBe(tile.key);
});

test("New playlist: a blank name says so, then it is made with the album in it", async () => {
  await reset();
  const s = (await all("spine")).find((e) => e.state.kind === "albums" && e.rect[0] > 300 && e.rect[0] < 1000)!;
  await wall.tap(centre(s).x, s.rect[1] + 100);
  await one("track-row");
  await wall.settled(300, 4000);
  await tapOn(await one("album-add"));
  await tapOn(await one("new-playlist"));
  expect((await one("new-playlist-name")).state.focused).toBe(true);
  await one("wall-keyboard");
  await wall.key("Enter");
  expect((await one("add-sheet-error")).text).toBe("Give the playlist a name");
  const name = `e2e-${Date.now()}`;
  madeNames.push(name);
  await wall.type(name);
  await gone("add-sheet-error");
  await tapOn(await one("kb-enter"));
  await gone("add-sheet");
  await gone("wall-keyboard");
  const lists = (await api("GET", "/api/playlists")).playlists as { id: number; name: string; itemCount: number }[];
  const mine = lists.filter((p) => p.name === name);
  expect(mine.length).toBe(1);
  expect(mine[0]!.itemCount).toBeGreaterThan(0);
});
