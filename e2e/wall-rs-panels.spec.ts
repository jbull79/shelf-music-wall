import { expect, test } from "@playwright/test";
import { PODCAST_FEED } from "./podcastFeed.js";
import { connectWallRs, type WallElement, type WallRs, pinContentsShown } from "./wallRs.js";

/**
 * The native wall's panels (stage 5): ♫ Playlists, 📻 Radio and 🎙️ Podcasts, opened from the
 * chrome. Driven through the wall's dev-only test port and the server's API.
 *
 * Silent: ▶ (radio-play) is never tapped, and a panel covers the player bar, so no tap lands on
 * its transport; after each case the player must be as it was. Only what this spec made is undone
 * in afterAll (each playlist, station and show recorded the moment it is known), so nothing the owner adds
 * during a run is touched; a playlist an interrupted run left (named e2e-panel-…) goes at the start.
 * The empty-playlists case is skipped when there are playlists, so the owner's are never touched. Skipped unless SHELF_WALL_RS_PORT is set; SHELF_SERVER (default
 * http://127.0.0.1:18080, the tunnel to shelf) is the server the wall is showing.
 */
const PORT = Number(process.env.SHELF_WALL_RS_PORT ?? 0);
const SERVER = process.env.SHELF_SERVER ?? "http://127.0.0.1:18080";
test.skip(!PORT, "only with SHELF_WALL_RS_PORT (a running native wall with --automation-port)");
test.describe.configure({ timeout: 90_000, mode: "serial" });

type Json = Record<string, unknown>;
let wall: WallRs;
/** The player as it was: nothing here may change what it plays or whether it plays. */
let player0 = "";
const made = { playlists: [] as number[], stations: [] as number[], shows: [] as number[] };
let stationsBefore = new Set<number>();

const api = async (method: string, path: string, body?: unknown): Promise<Json> => {
  const r = await fetch(`${SERVER}${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  expect(r.ok, `${method} ${path}: ${r.status}`).toBe(true);
  const t = await r.text();
  return t ? (JSON.parse(t) as Json) : {};
};
/** What the player is doing: its status and what is on it. */
const player = async (): Promise<string> => {
  const p = await api("GET", "/api/player");
  const c = (p.current ?? {}) as Json;
  return JSON.stringify([p.status, c.workId ?? null, c.stationId ?? null, c.episodeId ?? null]);
};
const stations = async (): Promise<{ id: number; name: string }[]> => (await api("GET", "/api/radio/stations")).stations as { id: number; name: string }[];
const shows = async (): Promise<{ id: number; feedUrl: string }[]> => ((await api("GET", "/api/podcasts/shows")).shows ?? []) as { id: number; feedUrl: string }[];

const centre = (e: WallElement): { x: number; y: number } => ({ x: e.rect[0] + e.rect[2] / 2, y: e.rect[1] + e.rect[3] / 2 });
const all = async (id: string): Promise<WallElement[]> => wall.byTestId(id);
const one = async (id: string, key?: string): Promise<WallElement> => {
  const pick = async (): Promise<WallElement | undefined> => (await all(id)).find((e) => key === undefined || e.key === key);
  await expect.poll(async () => (await pick()) !== undefined, { message: `${id} ${key ?? ""}`, timeout: 15_000 }).toBe(true);
  return (await pick())!;
};
const gone = async (id: string, key?: string): Promise<void> => {
  await expect.poll(async () => (await all(id)).filter((e) => key === undefined || e.key === key).length, { message: `${id} gone`, timeout: 15_000 }).toBe(0);
};

/** Where a tap on the panel is safe: below the top 20 px, above the keyboard if it is up. */
const bottom = async (): Promise<number> => {
  const kb = (await all("wall-keyboard"))[0];
  const screen = (await one("shelves")).rect;
  return (kb ? kb.rect[1] : screen[3]) - 8;
};
/** The element brought into view by dragging the panel (a held drag, no coast). */
const inView = async (id: string, key?: string): Promise<WallElement> => {
  const w = (await one("shelves")).rect[2];
  for (let i = 0; i < 30; i++) {
    const e = await one(id, key);
    if (e.rect[1] >= 20 && e.rect[1] + e.rect[3] <= (await bottom())) return e;
    const dir = e.rect[1] < 20 ? 1 : -1;
    await wall.touchPath(Array.from({ length: 12 }, (_, k) => ({ x: w * 0.75, y: 360 + dir * (k * 18 - 100) })));
    await wall.settled(150, 0);
  }
  throw new Error(`${id} ${key ?? ""} never came into view`);
};
/** The element brought into view, then tapped. Never ▶. */
const tapIn = async (id: string, key?: string): Promise<void> => {
  expect(id, "never ▶").not.toBe("radio-play");
  const c = centre(await inView(id, key));
  await wall.tap(c.x, c.y);
};
/** A key of the wall keyboard (always in view while it is up). */
const press = async (id: string): Promise<void> => {
  const k = await one(id);
  await wall.tap(centre(k).x, centre(k).y);
};

/** The chrome down, then its button for a panel. */
const openPanel = async (button: string, panel: string): Promise<void> => {
  // while the chrome slides away a tap on it only brings it back: try again
  for (let i = 0; i < 4; i++) {
    if (!(await all("chrome")).length) {
      const h = await one("chrome-handle");
      await wall.tap(centre(h).x, centre(h).y);
      await one("chrome");
    }
    const b = await one(button);
    await wall.tap(centre(b).x, centre(b).y);
    try {
      await expect.poll(async () => (await all(panel)).length, { timeout: 2_000 }).toBeGreaterThan(0);
      return;
    } catch {
      await wall.settled(300, 0);
    }
  }
  await one(panel);
};
const typeIn = async (field: string, text: string): Promise<void> => {
  await tapIn(field);
  await expect.poll(async () => (await one(field)).state.focused).toBe(true);
  await wall.settled(200, 0); // the keyboard slid up
  await wall.type(text);
};
/** Back to a clean wall: no panel, nothing open, no keyboard. */
const reset = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) {
    const up = ["playlists", "radio-panel", "podcasts-panel", "album-view", "wall-keyboard"];
    if ((await wall.tree()).some((e) => up.includes(e.testid))) {
      await wall.key("Escape");
      await wall.settled(300, 3500);
    }
  }
};

let restoreOpen: () => Promise<void> = async () => {};
test.beforeAll(async () => {
  player0 = await player();
  stationsBefore = new Set((await stations()).map((s) => s.id));
  // a playlist an interrupted run left behind (only this spec uses the prefix)
  const lists = (await api("GET", "/api/playlists")).playlists as { id: number; name: string }[];
  for (const l of lists.filter((l) => l.name.startsWith("e2e-panel-"))) await api("DELETE", `/api/playlists/${l.id}`);
  wall = await connectWallRs(PORT);
  restoreOpen = await pinContentsShown(SERVER);
  await wall.refresh();
});

test.afterAll(async () => {
  await restoreOpen();
  await reset().catch(() => {});
  // only what this spec made (a delete of something already gone fails quietly)
  for (const id of made.playlists) await fetch(`${SERVER}/api/playlists/${id}`, { method: "DELETE" }).catch(() => {});
  for (const id of made.stations) await fetch(`${SERVER}/api/radio/stations/${id}`, { method: "DELETE" }).catch(() => {});
  for (const id of made.shows) await fetch(`${SERVER}/api/podcasts/shows/${id}`, { method: "DELETE" }).catch(() => {});
  await wall?.refresh().catch(() => {});
  wall?.close();
});

test.afterEach(async () => {
  // nothing here may change what plays, or start it: a play on its way is given time to land
  await new Promise((r) => setTimeout(r, 1500));
  expect(await player()).toBe(player0);
});

test("Playlists: a playlist made elsewhere is listed; rename, remove an item, delete; back; ✕ and Escape", async () => {
  await reset();
  const shelf = await api("GET", "/api/shelf");
  const albums = ((shelf.albums ?? []) as { workId: string }[]).slice(0, 2);
  test.skip(albums.length < 2, "needs two albums");
  const name = `e2e-panel-${Date.now()}`;
  const pl = await api("POST", "/api/playlists", { name });
  const id = Number(pl.id);
  made.playlists.push(id);
  for (const a of albums) await api("POST", `/api/playlists/${id}/items`, { workId: a.workId, kind: "album" });
  await openPanel("playlists-open", "playlists");
  await tapIn("playlist-entry", String(id));
  expect((await one("playlist-name")).text).toBe(name);
  expect((await all("playlist-item")).length).toBe(2);
  // rename: blank says so, then a new name is saved and shown
  await tapIn("playlist-rename");
  expect((await one("playlist-rename-name")).state.focused).toBe(true);
  await one("wall-keyboard");
  await wall.settled(200, 0); // the keyboard slid up (a key tapped mid-slide is missed)
  await press("kb-clear");
  await expect.poll(async () => (await one("playlist-rename-name")).state.value).toBe("");
  await wall.key("Enter");
  expect((await one("playlist-error")).text).toBe("Give the playlist a name");
  await wall.type(`${name}-x`);
  await gone("playlist-error");
  await wall.key("Enter");
  await expect.poll(async () => (await all("playlist-name"))[0]?.text).toBe(`${name}-x`);
  await gone("wall-keyboard");
  expect(((await api("GET", `/api/playlists/${id}`)).name)).toBe(`${name}-x`);
  // ✕ on an item removes it, there and on the server
  await tapIn("playlist-item-remove", "0");
  await expect.poll(async () => ((await api("GET", `/api/playlists/${id}`)).items as unknown[]).length).toBe(1);
  await expect.poll(async () => (await all("playlist-item")).length).toBe(1);
  // ‹ Playlists goes back to the list, which shows the new name; then into it again
  await tapIn("playlist-back");
  await expect.poll(async () => (await all("playlist-entry")).find((e) => e.key === String(id))?.text).toBe(`${name}-x`);
  await tapIn("playlist-entry", String(id));
  await one("playlist-name");
  // Delete… asks, Cancel keeps it, then the confirm deletes it and goes back to the list
  await tapIn("playlist-delete");
  expect((await one("playlist-delete-confirm")).text).toBe(`Delete “${name}-x”`);
  await tapIn("playlist-delete-cancel");
  await gone("playlist-delete-confirm");
  await tapIn("playlist-delete");
  await tapIn("playlist-delete-confirm");
  await gone("playlist-back");
  await gone("playlist-entry", String(id));
  const lists = (await api("GET", "/api/playlists")).playlists as { id: number }[];
  expect(lists.some((l) => l.id === id)).toBe(false);
  // ✕ closes, and Escape
  await tapIn("playlists-close");
  await gone("playlists");
  await openPanel("playlists-open", "playlists");
  await wall.key("Escape");
  await gone("playlists");
});

test("Playlists: with none, it says how to make one", async () => {
  const lists = (await api("GET", "/api/playlists")).playlists as unknown[];
  test.skip(lists.length > 0, "there are playlists: they are never touched");
  await reset();
  await openPanel("playlists-open", "playlists");
  expect((await one("playlists-empty")).text).toBe("No playlists yet. Add a track or an album with its ✚ Add to… button to make one.");
  await wall.key("Escape");
});

test("Radio: search, Keep, Kept; − asks and Cancel keeps it; Remove? removes it", async () => {
  await reset();
  await openPanel("radio-open", "radio-panel");
  await typeIn("radio-search-input", "bbc");
  await wall.key("Enter");
  await one("radio-results");
  await press("kb-hide");
  await gone("wall-keyboard");
  const keeps = (await all("radio-keep")).filter((k) => k.state.disabled !== true);
  test.skip(keeps.length === 0, "every result is kept already");
  const ref = keeps[0]!.key;
  const found = (await api("GET", "/api/radio/search?name=bbc&limit=30")).stations as { ref: string; name: string }[];
  const keptName = found.find((f) => f.ref === ref)?.name ?? "";
  await tapIn("radio-keep", ref);
  // the station it kept: new since the start, under that name
  let kept = 0;
  await expect.poll(async () => { kept = (await stations()).find((s) => !stationsBefore.has(s.id) && s.name.toLowerCase() === keptName.toLowerCase())?.id ?? 0; return kept; }, { timeout: 20_000 }).toBeGreaterThan(0);
  made.stations.push(kept);
  await expect.poll(async () => (await one("radio-keep", ref)).text).toBe("Kept");
  // its − asks first; Cancel keeps it
  await tapIn("radio-forget", String(kept));
  await one("radio-forget-confirm", String(kept));
  await tapIn("radio-forget-cancel", String(kept));
  await gone("radio-forget-confirm");
  expect((await stations()).some((s) => s.id === kept)).toBe(true);
  // Remove? removes it
  await tapIn("radio-forget", String(kept));
  await tapIn("radio-forget-confirm", String(kept));
  await expect.poll(async () => (await stations()).some((s) => s.id === kept)).toBe(false);
  await gone("radio-forget", String(kept));
  await wall.key("Escape");
  await gone("radio-panel");
});

test("Podcasts: a feed subscribed through its field, unsubscribed with the confirm; a non-feed refused", async () => {
  test.skip(!(await api("GET", "/api/podcasts/shows")).enabled, "podcasts are off");
  // left by an interrupted run, or the owner's own: either way not this spec's to remove
  expect((await shows()).some((s) => s.feedUrl === PODCAST_FEED), `already subscribed to ${PODCAST_FEED}: unsubscribe it by hand`).toBe(false);
  await reset();
  await openPanel("podcasts-open", "podcasts-panel");
  // a non-feed address is refused in the server's words
  await typeIn("podcast-feed-input", "not a feed");
  await wall.key("Enter");
  const err = (await one("podcast-error")).text;
  expect(err.length).toBeGreaterThan(0);
  expect(err).not.toBe("Couldn't subscribe to that feed.");
  // the test feed: subscribed, the field cleared, on the shelf
  await press("kb-clear");
  await expect.poll(async () => (await one("podcast-feed-input")).state.value).toBe("");
  await wall.type(PODCAST_FEED);
  await wall.key("Enter");
  let id = 0;
  await expect.poll(async () => { id = (await shows()).find((s) => s.feedUrl === PODCAST_FEED)?.id ?? 0; return id; }, { timeout: 40_000 }).toBeGreaterThan(0);
  made.shows.push(id);
  await expect.poll(async () => (await one("podcast-feed-input")).state.value).toBe("");
  await press("kb-hide");
  await gone("wall-keyboard");
  // − asks first, Cancel keeps it; then Unsubscribe? removes it
  await tapIn("podcast-unsubscribe", String(id));
  await tapIn("podcast-unsubscribe-cancel", String(id));
  await gone("podcast-unsubscribe-confirm");
  await tapIn("podcast-unsubscribe", String(id));
  await tapIn("podcast-unsubscribe-confirm", String(id));
  await expect.poll(async () => (await shows()).some((s) => s.id === id)).toBe(false);
  await wall.key("Escape");
  await gone("podcasts-panel");
});

test("Podcasts: a search groups its results and Top 10s comes back; a jump puts its heading at the top", async () => {
  test.skip(!(await api("GET", "/api/podcasts/shows")).enabled, "podcasts are off");
  await reset();
  await openPanel("podcasts-open", "podcasts-panel");
  await typeIn("podcast-search-input", "bbc"); // a query whose results span several genres
  await wall.key("Enter");
  await one("podcast-results", undefined);
  // filed under their genres: several groups, each named once
  const groups = (await all("podcast-group")).map((g) => g.key);
  expect(groups.length).toBeGreaterThanOrEqual(2);
  expect(new Set(groups).size).toBe(groups.length);
  await press("kb-hide");
  await tapIn("podcast-show-charts");
  await gone("podcast-results");
  expect((await one("podcast-search-input")).state.value).toBe("");
  // the charts are back
  await expect.poll(async () => (await all("podcast-category")).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(4);
  expect((await all("podcast-chart")).length).toBeGreaterThanOrEqual(4);
  // a jump to the fourth group: the panel moves, and its heading is at the top (16 px) or as near
  // as the panel's end allows
  const cat = await inView("podcast-category", (await all("podcast-category"))[3]!.key);
  const before = ((await one("podcasts-panel")).state as { scroll: number }).scroll;
  await wall.tap(centre(cat).x, centre(cat).y);
  await wall.settled(400, 0);
  await expect.poll(async () => {
    const chart = (await all("podcast-chart")).find((c) => c.key === cat.key)!;
    const p = (await one("podcasts-panel")).state as { scroll: number; height: number };
    const screen = (await one("shelves")).rect[3];
    const atEnd = Math.abs(p.scroll - (p.height - screen)) < 2 && chart.rect[1] > 16;
    return p.scroll !== before && (Math.abs(chart.rect[1] - 16) < 2 || atEnd);
  }, { timeout: 20_000 }).toBe(true);
  await wall.key("Escape");
  await gone("podcasts-panel");
});

test("the keyboard types into a panel's field and goes when the panel goes", async () => {
  await reset();
  await openPanel("radio-open", "radio-panel");
  await tapIn("radio-search-input");
  await one("wall-keyboard");
  await wall.settled(200, 0); // the keyboard slid up (a key tapped mid-slide is missed)
  await press("kb-j");
  await press("kb-a");
  await expect.poll(async () => (await one("radio-search-input")).state.value).toBe("ja");
  await wall.key("Escape");
  await gone("radio-panel");
  await gone("wall-keyboard");
  // ✕ takes it too
  await openPanel("radio-open", "radio-panel");
  await tapIn("radio-search-input");
  await one("wall-keyboard");
  await tapIn("radio-close");
  await gone("radio-panel");
  await gone("wall-keyboard");
});

// Ported from playlists.spec (stage 8): the web wall's case with no native counterpart, under its title.
test.describe("playlists panel (the web's cases)", () => {
  test("rows are at least 84px tall", async () => {
    await reset();
    const pl = await api("POST", "/api/playlists", { name: `e2e-panel-${Date.now()}` });
    made.playlists.push(Number(pl.id));
    await openPanel("playlists-open", "playlists");
    const row = await inView("playlist-entry", String(pl.id));
    expect(row.rect[3]).toBeGreaterThanOrEqual(84);
    await wall.key("Escape");
    await gone("playlists");
  });
});
