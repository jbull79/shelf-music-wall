import { expect, test } from "@playwright/test";
import { connectWallRs, holdPlayer, onlyLooping, type WallElement, type WallRs } from "./wallRs.js";

/**
 * The native wall's open views (stage 2): an album opening and closing, switching and sliding,
 * the list, the stars, the Add sheet, Remove from shelf and Undo, a playlist, a station, a show,
 * the queue, Top 20 and Starred. Driven through the wall's dev-only test port and the server's
 * API; every record and setting a test changes is put back, and a playlist an interrupted run
 * left (named e2e-wall-rs-…) goes at the start. Nothing here starts playback unless
 * SHELF_AUDIBLE=1 (the announced audible run, the player put back). Skipped unless
 * SHELF_WALL_RS_PORT is set; SHELF_SERVER (default http://127.0.0.1:18080, the tunnel to
 * shelf) is the server the wall is showing.
 */
const PORT = Number(process.env.SHELF_WALL_RS_PORT ?? 0);
const SERVER = process.env.SHELF_SERVER ?? "http://127.0.0.1:18080";
test.skip(!PORT, "only with SHELF_WALL_RS_PORT (a running native wall with --automation-port)");
test.describe.configure({ timeout: 60_000 });

let wall: WallRs;
test.beforeAll(async () => {
  wall = await connectWallRs(PORT);
  // a playlist an interrupted run left behind (the shelves spec's share the prefix; nothing else uses it)
  const lists = ((await api("GET", "/api/playlists")).playlists as { id: number; name: string }[]).filter((l) => l.name.startsWith("e2e-wall-rs-"));
  for (const l of lists) await api("DELETE", `/api/playlists/${l.id}`);
  // the opens below are today's, contents shown; the wall's own choice is put back after
  ownOpen = String(((await api("GET", "/api/settings")) as Json).album_tracks_on_open ?? "on");
  if (ownOpen !== "on") await api("PUT", "/api/settings/album_tracks_on_open", { value: "on" });
  await wall.refresh();
});
let ownOpen = "on";
test.afterAll(async () => {
  if (ownOpen !== "on") await api("PUT", "/api/settings/album_tracks_on_open", { value: ownOpen }).catch(() => undefined);
  await wall?.refresh().catch(() => undefined);
  wall?.close();
});

type Json = Record<string, unknown>;
const centre = (e: WallElement): { x: number; y: number } => ({ x: e.rect[0] + e.rect[2] / 2, y: e.rect[1] + e.rect[3] / 2 });
const tapOn = async (e: WallElement): Promise<void> => { const c = centre(e); await wall.tap(c.x, c.y); };
const one = async (id: string): Promise<WallElement> => {
  await expect.poll(async () => (await wall.byTestId(id)).length, { message: id, timeout: 8_000 }).toBeGreaterThan(0);
  return (await wall.byTestId(id))[0]!;
};
const api = async (method: string, path: string, body?: unknown): Promise<Json> => {
  const r = await fetch(`${SERVER}${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  expect(r.ok, `${method} ${path}: ${r.status}`).toBe(true);
  const t = await r.text();
  return t ? (JSON.parse(t) as Json) : {};
};
const shelfInView = async (): Promise<string> => String((await wall.byTestId("shelves"))[0]?.state.shelf ?? "");
const showShelf = async (kind: string): Promise<void> => {
  if ((await shelfInView()) === kind) return;
  await tapOn(await one(`shelf-tab-${kind}`));
  await expect.poll(shelfInView, { timeout: 5_000 }).toBe(kind);
  await wall.settled(300, 0); // a tap on a moving wall only stops it
};
/** The spines on screen, left to right, fully in view. */
const spines = async (): Promise<WallElement[]> => {
  const w = (await wall.byTestId("shelves"))[0]?.rect[2] ?? 2560;
  return (await wall.byTestId("spine")).filter((s) => s.rect[0] >= 0 && s.rect[0] + s.rect[2] <= w).sort((a, b) => a.rect[0] - b.rect[0]);
};
const isOpen = async (): Promise<boolean> => (await wall.byTestId("gl-open")).length > 0;
const openSpine = async (s: WallElement, view = "album-view"): Promise<WallElement> => {
  await tapOn(s);
  await expect.poll(async () => (await wall.byTestId(view)).length, { message: `${s.key} opens ${view}`, timeout: 8_000 }).toBe(1);
  await wall.settled(400, 0);
  return (await wall.byTestId(view))[0]!;
};
const closeView = async (): Promise<void> => {
  if ((await wall.byTestId("add-sheet")).length) {
    await wall.key("Escape");
    await expect.poll(async () => (await wall.byTestId("add-sheet")).length, { timeout: 5_000 }).toBe(0);
  }
  if (!(await isOpen())) return;
  await wall.settled(300, 0); // the ✕ is tapped where it is drawn: wait for it to be out
  // an album resting on its cover alone has no ✕: the cover closes it
  if ((await wall.byTestId("album-close")).length === 0) {
    const c = await one("album-cover");
    await wall.tap(c.rect[0] + 40, c.rect[1] + c.rect[3] / 2);
  } else {
    await tapOn(await one("album-close"));
  }
  await expect.poll(isOpen, { timeout: 8_000 }).toBe(false);
  await wall.settled(300, 0);
};
// ☰ says whether the tracks are out; resting on the cover alone they are not
const onCoverAlone = async () => {
  const e = await wall.byTestId("cover-expand");
  return e.length === 1 && e[0].state.tracks === false;
};
const firstAlbum = async (): Promise<WallElement> => {
  await closeView();
  await showShelf("albums");
  const s = (await spines()).filter((x) => x.key.startsWith("h1:"));
  expect(s.length, "albums on screen").toBeGreaterThan(3);
  return s[1]!;
};

test.afterEach(async () => { await closeView(); });

test("a spine opens its album and the rows come after the turn", async () => {
  const s = await firstAlbum();
  await tapOn(s);
  await one("gl-open");
  await expect.poll(async () => (await wall.byTestId("album-view")).length, { timeout: 8_000 }).toBe(1);
  await wall.settled(400, 0);
  const view = (await wall.byTestId("album-view"))[0]!;
  expect(view.state.workId).toBe(s.key);
  const album = await api("GET", `/api/album/${encodeURIComponent(s.key)}`);
  expect((await one("album-title")).text).toBe(String((album.album as Json).title));
  await expect.poll(async () => (await wall.byTestId("track-row")).length).toBeGreaterThan(0);
  expect((await wall.byTestId("track-row"))[0]!.state.workId).toBe(((album.tracks as Json[])[0]!).workId);
});

test("✕ closes and the shelf holds its place", async () => {
  const s = await firstAlbum();
  await openSpine(s);
  const left = (await spines()).map((x) => x.key);
  await closeView();
  const after = await spines();
  expect(after.some((x) => x.key === s.key), "the opened spine is still in view").toBe(true);
  expect(left.length).toBeGreaterThan(0);
});

test("a tap outside over another spine switches to it", async () => {
  const s = await firstAlbum();
  await openSpine(s);
  const view = (await wall.byTestId("album-view"))[0]!;
  const other = (await spines()).find((x) => x.rect[0] > view.rect[0] + view.rect[2] && x.key.startsWith("h1:"));
  test.skip(!other, "no spine right of the open album");
  await tapOn(other!);
  await expect.poll(async () => (await wall.byTestId("album-view"))[0]?.state.workId, { timeout: 10_000 }).toBe(other!.key);
});

test("a slide stops at the right margin", async () => {
  const s = await firstAlbum();
  const view = await openSpine(s);
  const w = (await wall.byTestId("shelves"))[0]!.rect[2];
  const y = view.rect[1] + 40;
  await wall.touchPath(Array.from({ length: 30 }, (_, i) => ({ x: 1400 - i * 60, y })));
  await wall.settled(300, 0);
  const moved = (await wall.byTestId("album-view"))[0]!;
  const right = moved.rect[0] + moved.rect[2];
  if (view.rect[0] + view.rect[2] > w - 24) expect(Math.abs(right - (w - 24)), `the view's right edge ${right}`).toBeLessThanOrEqual(2);
  else expect(moved.rect[0]).toBe(view.rect[0]);
});

test("a list drag scrolls, and the fade goes at the bottom", async () => {
  await closeView();
  await showShelf("albums");
  // the album with the most tracks among those on screen
  let best: { s: WallElement; n: number } | null = null;
  for (const s of (await spines()).filter((x) => x.key.startsWith("h1:")).slice(0, 12)) {
    const n = ((await api("GET", `/api/album/${encodeURIComponent(s.key)}`)).tracks as unknown[]).length;
    if (!best || n > best.n) best = { s, n };
  }
  await openSpine(best!.s);
  const list = await one("track-list");
  test.skip((await wall.byTestId("track-fade")).length === 0, "no album on screen overflows its list");
  const firstBefore = (await wall.byTestId("track-row"))[0]!.rect[1];
  const x = list.rect[0] + 100;
  await wall.touchPath(Array.from({ length: 12 }, (_, i) => ({ x, y: list.rect[1] + list.rect[3] - 20 - i * 25 })));
  await wall.settled(300, 0);
  expect((await wall.byTestId("track-row"))[0]!.rect[1]).toBeLessThan(firstBefore);
  for (let k = 0; k < 80 && (await wall.byTestId("track-fade")).length > 0; k++) {
    await wall.touchPath(Array.from({ length: 12 }, (_, i) => ({ x, y: list.rect[1] + list.rect[3] - 20 - i * 40 })));
  }
  await wall.settled(300, 0);
  expect(await wall.byTestId("track-fade"), "at the bottom, no fade").toHaveLength(0);
});

test("the album and track stars toggle, and are put back", async () => {
  const s = await firstAlbum();
  const before = await api("GET", `/api/album/${encodeURIComponent(s.key)}`);
  const track = (before.tracks as Json[])[0]!;
  try {
    await openSpine(s);
    await tapOn(await one("album-star"));
    await expect.poll(async () => (await api("GET", `/api/album/${encodeURIComponent(s.key)}`)).albumStarred, { timeout: 5_000 }).toBe(!before.albumStarred);
    await expect.poll(async () => (await wall.byTestId("album-star"))[0]?.state.pressed, { timeout: 5_000 }).toBe(!before.albumStarred);
    await tapOn((await wall.byTestId("track-star"))[0]!);
    await expect.poll(async () => ((await api("GET", `/api/album/${encodeURIComponent(s.key)}`)).tracks as Json[])[0]!.starred, { timeout: 5_000 }).toBe(!track.starred);
  } finally {
    await api("POST", "/api/stars", { workId: s.key, kind: "album", starred: before.albumStarred });
    await api("POST", "/api/stars", { workId: track.workId, kind: "track", starred: track.starred });
  }
});

test("the Add sheet queues last, adds to a playlist, and Escape closes only the sheet", async () => {
  const s = await firstAlbum();
  const made = await api("POST", "/api/playlists", { name: `e2e sheet ${Date.now()}` });
  const id = Number(made.id);
  const queueBefore = ((await api("GET", "/api/player")).queue as Json[]).length;
  try {
    await wall.refresh();
    await openSpine(s);
    // queue last: the album joins the queue (nothing plays)
    await tapOn(await one("album-add"));
    await tapOn(await one("queue-last"));
    await expect.poll(async () => (await wall.byTestId("add-sheet")).length, { timeout: 5_000 }).toBe(0);
    await expect.poll(async () => ((await api("GET", "/api/player")).queue as Json[]).length, { timeout: 5_000 }).toBeGreaterThan(queueBefore);
    // add to the playlist
    await tapOn(await one("album-add"));
    const name = String(made.name ?? (await api("GET", `/api/playlists/${id}`)).name);
    await expect.poll(async () => (await wall.byTestId("playlist-row")).map((r) => r.text), { message: "the sheet's playlists", timeout: 5_000 }).toContain(name);
    const row = (await wall.byTestId("playlist-row")).find((r) => r.text === name);
    await tapOn(row!);
    await expect.poll(async () => ((await api("GET", `/api/playlists/${id}`)).items as unknown[]).length, { timeout: 5_000 }).toBeGreaterThan(0);
    // Escape takes the sheet and leaves the album
    await tapOn(await one("album-add"));
    await one("add-sheet");
    await wall.key("Escape");
    await expect.poll(async () => (await wall.byTestId("add-sheet")).length, { timeout: 5_000 }).toBe(0);
    expect(await isOpen()).toBe(true);
  } finally {
    const q = (await api("GET", "/api/player")).queue as Json[];
    for (let i = q.length - 1; i >= queueBefore; i--) await api("POST", "/api/player/queue/remove", { position: i });
    await api("DELETE", `/api/playlists/${id}`);
    await wall.refresh();
  }
});

test("Remove from shelf shows the toast, and Undo puts the album back", async () => {
  const s = await firstAlbum();
  try {
    await openSpine(s);
    await tapOn(await one("album-hide"));
    const toast = await one("undo-toast");
    expect(toast.text).toContain("Removed");
    await expect.poll(isOpen, { timeout: 8_000 }).toBe(false);
    await tapOn(await one("undo-hide"));
    await expect.poll(async () => (await wall.byTestId("spine")).some((x) => x.key === s.key), { timeout: 15_000 }).toBe(true);
  } finally {
    await api("POST", `/api/albums/${encodeURIComponent(s.key)}/hidden`, { hidden: false });
  }
});

test("a playlist made through the API: its view, an item removed, then deleted", async () => {
  await closeView();
  await showShelf("albums");
  const albums = (await spines()).filter((x) => x.key.startsWith("h1:")).slice(0, 2);
  const tracks = await Promise.all(albums.map(async (a) => ((await api("GET", `/api/album/${encodeURIComponent(a.key)}`)).tracks as Json[])[0]!.workId));
  const made = await api("POST", "/api/playlists", { name: `e2e list ${Date.now()}` });
  const id = Number(made.id);
  try {
    for (const t of tracks) await api("POST", `/api/playlists/${id}/items`, { workId: t, kind: "track" });
    await wall.refresh();
    await showShelf("playlists");
    const sp = (await wall.byTestId("spine")).find((x) => x.key === `playlist:${id}`);
    expect(sp, "the playlist's spine").toBeTruthy();
    const view = await openSpine(sp!, "playlist-view");
    expect(view.state.playlistId).toBe(id);
    await expect.poll(async () => (await wall.byTestId("track-row")).length, { timeout: 5_000 }).toBe(2);
    await tapOn((await wall.byTestId("track-remove"))[0]!);
    await expect.poll(async () => ((await api("GET", `/api/playlists/${id}`)).items as unknown[]).length, { timeout: 5_000 }).toBe(1);
    await expect.poll(async () => (await wall.byTestId("track-row")).length, { timeout: 5_000 }).toBe(1);
  } finally {
    await api("DELETE", `/api/playlists/${id}`);
    await closeView().catch(() => undefined);
    await wall.refresh();
  }
});

test("a station opens its view", async () => {
  await closeView();
  await showShelf("radio");
  const st = (await spines()).find((x) => x.key.startsWith("station:"));
  test.skip(!st, "no station on the radio shelf");
  const view = await openSpine(st!, "station-view");
  expect(view.state.stationId).toBe(Number(st!.key.slice("station:".length)));
  expect((await wall.byTestId("station-play")).length + (await wall.byTestId("station-stop")).length + (await wall.byTestId("station-unplayable")).length).toBe(1);
  await one("station-history");
});

test("a show opens its view when podcasts are on", async () => {
  await closeView();
  test.skip((await wall.byTestId("shelf-tab-podcasts")).length === 0, "podcasts are off");
  await showShelf("podcasts");
  const sh = (await spines()).find((x) => x.key.startsWith("podcast:"));
  test.skip(!sh, "no show on the podcasts shelf");
  const view = await openSpine(sh!, "show-view");
  expect(String(view.state.showId)).toBe(sh!.key.slice("podcast:".length));
  await one("show-checked");
  expect((await wall.byTestId("episode-row")).length + (await wall.byTestId("show-empty")).length).toBeGreaterThan(0);
});

for (const [key, view, rows, empty] of [["queue:", "queue-view", "queue-track", "queue-empty"], ["top20:", "top-played-view", "top-played-track", "top-played-empty"], ["favourites:", "favourites-view", "favourites-track", "favourites-empty"]] as const) {
  test(`the ${key} spine opens ${view}`, async () => {
    await closeView();
    await showShelf("playlists");
    const sp = (await wall.byTestId("spine")).find((x) => x.key === key);
    test.skip(!sp, `no ${key} spine`);
    await openSpine(sp!, view);
    await expect.poll(async () => (await wall.byTestId(rows)).length + (await wall.byTestId(empty)).length, { timeout: 5_000 }).toBeGreaterThan(0);
  });
}

test("an album can open to its cover, and its tracks come with the three lines", async () => {
  // The owner 2026-10-27: Settings > Appearance > Show contents when opened = Cover only
  const was = String(((await api("GET", "/api/settings")) as Json).album_tracks_on_open ?? "on");
  try {
    await api("PUT", "/api/settings/album_tracks_on_open", { value: "off" });
    await wall.refresh();
    const s = await firstAlbum();
    await openSpine(s);
    await expect.poll(onCoverAlone, { timeout: 5_000 }).toBe(true);
    expect((await wall.byTestId("cover-play")).length).toBe(1);
    expect((await wall.byTestId("track-row")).length, "no tracks on the cover alone").toBe(0);
    expect((await wall.byTestId("album-close")).length, "no ✕ on the cover alone").toBe(0);
    // ▶ plays music: only when the run may be heard
    if (process.env.SHELF_AUDIBLE) {
      await tapOn(await one("cover-play"));
      await expect.poll(async () => (await one("cover-play")).state.playing, { timeout: 8_000 }).toBe(true);
      await tapOn(await one("cover-play"));
      await expect.poll(async () => (await one("cover-play")).state.playing, { timeout: 8_000 }).toBe(false);
    }
    await tapOn(await one("cover-expand"));
    await expect.poll(async () => (await wall.byTestId("track-row")).length, { message: "☰ brings the tracks", timeout: 5_000 }).toBeGreaterThan(0);
    expect((await wall.byTestId("cover-play")).length, "▶ stays when the tracks come out (the owner 2026-11-05)").toBe(1);
    // ☰ again folds the buttons and tracks back to the cover (the owner 2026-10-27: it toggles)
    await wall.settled(300, 0);
    await tapOn(await one("cover-expand"));
    await expect.poll(onCoverAlone, { message: "back on the cover", timeout: 5_000 }).toBe(true);
    await expect.poll(async () => (await wall.byTestId("track-row")).length, { timeout: 5_000 }).toBe(0);
    await closeView();
    // the cover itself still closes it
    await openSpine(await firstAlbum());
    await expect.poll(onCoverAlone, { timeout: 5_000 }).toBe(true);
    const c = await one("album-cover");
    await wall.tap(c.rect[0] + 40, c.rect[1] + c.rect[3] / 2);
    await expect.poll(isOpen, { timeout: 8_000 }).toBe(false);
  } finally {
    await api("PUT", "/api/settings/album_tracks_on_open", { value: was });
    await wall.refresh();
  }
});

test("a playlist, a station, a show and the Top 20 open to their cover too", async () => {
  // The owner 2026-10-27: the album's cover-only open on every shelf; silent (▶ is not tapped)
  try {
    await api("PUT", "/api/settings/album_tracks_on_open", { value: "off" });
    await wall.refresh();
    // a playlist made of an album (review: an album item's playlist never knew its own play)
    await closeView();
    await showShelf("albums");
    const album = (await spines()).find((x) => x.key.startsWith("h1:"));
    const made = await api("POST", "/api/playlists", { name: `e2e-wall-rs-cover-${Date.now()}` });
    madeList = Number(made.id);
    if (album) await api("POST", `/api/playlists/${madeList}/items`, { workId: album.key, kind: "album" });
    await wall.refresh();
    const kinds: [string, string, string][] = [["playlists", `playlist:${madeList}`, "playlist-view"], ["radio", "station:", "station-view"], ["podcasts", "podcast:", "show-view"], ["albums", "top20:", "top-played-view"]];
    let tried = 0;
    for (const [shelf, prefix, view] of kinds) {
      await closeView();
      if ((await wall.byTestId(`shelf-tab-${shelf}`)).length === 0) continue;
      await showShelf(shelf);
      const sp = (await spines()).find((x) => x.key.startsWith(prefix));
      if (!sp) continue;
      tried++;
      await openSpine(sp, view);
      await expect.poll(onCoverAlone, { message: `${prefix} rests on its cover`, timeout: 5_000 }).toBe(true);
      expect((await wall.byTestId("album-close")).length, "no ✕ on the cover alone").toBe(0);
      await tapOn(await one("cover-expand"));
      await expect.poll(async () => (await wall.byTestId("album-close")).length, { message: `☰ brings ${prefix}'s contents`, timeout: 5_000 }).toBe(1);
      await wall.settled(300, 0);
      await tapOn(await one("cover-expand"));
      await expect.poll(async () => (await wall.byTestId("cover-play")).length, { message: "☰ folds them back", timeout: 5_000 }).toBe(1);
    }
    expect(tried, "at least one of them on this wall").toBeGreaterThan(0);
  } finally {
    await api("PUT", "/api/settings/album_tracks_on_open", { value: "on" });
    await closeView().catch(() => undefined);
    if (madeList) await api("DELETE", `/api/playlists/${madeList}`).catch(() => undefined);
    await wall.refresh();
  }
});
let madeList = 0;

test("animation=instant opens at once", async () => {
  const was = String(((await api("GET", "/api/settings")) as Json).album_animation ?? "swing");
  try {
    await api("PUT", "/api/settings/album_animation", { value: "instant" });
    await wall.refresh();
    const s = await firstAlbum();
    await tapOn(s);
    await new Promise((r) => setTimeout(r, 700));
    expect((await wall.byTestId("track-row")).length, "rows at once, not after a 1.3 s turn").toBeGreaterThan(0);
  } finally {
    // the setting first: a failed close must not leave the wall without its animation
    await api("PUT", "/api/settings/album_animation", { value: was });
    await closeView().catch(() => undefined);
    await wall.refresh();
  }
});

test("an open view at rest draws nothing", async () => {
  const s = await firstAlbum();
  await openSpine(s);
  const st = await wall.settled(500, 0);
  const t0 = Date.now();
  await new Promise((r) => setTimeout(r, 2_000));
  const frames = (await wall.stats()).frames - st.frames;
  if (onlyLooping(st)) expect(frames / ((Date.now() - t0) / 1000), `${st.animating?.join(",")}: ${frames}`).toBeLessThanOrEqual(31.5);
  else expect(frames).toBe(0);
});

// Ported from album.spec.ts (stage 8): the web wall's album cases with no native counterpart.
// Audible cases run only with SHELF_AUDIBLE=1 (announced, the player put back).
const AUDIBLE = process.env.SHELF_AUDIBLE === "1";
test.describe("album (the web's cases)", () => {
  const setting = async (key: string): Promise<string> => String((await api("GET", "/api/settings"))[key] ?? "");
  const put = (key: string, value: string) => api("PUT", `/api/settings/${key}`, { value });
  const openFirst = async (): Promise<WallElement> => openSpine(await firstAlbum());

  test("expands in place, leaving the rest of the shelf on screen", async () => {
    // the web's case runs at the wall's 2560x720; at 1600 the open album alone is wider than that
    const w = (await wall.byTestId("shelves"))[0]?.rect[2] ?? 0;
    test.skip(w < 2560, "at the wall's own width only (the Pi)");
    await openFirst();
    await expect.poll(async () => (await spines()).length, { timeout: 5_000 }).toBeGreaterThan(3);
  });

  test("track rows are at least 76px tall for touch, and compact ones fit more", async () => {
    const was = await setting("track_rows");
    try {
      await put("track_rows", "large");
      await wall.refresh();
      await openFirst();
      const big = (await one("track-row")).rect[3];
      expect(big).toBeGreaterThanOrEqual(76);
      await closeView();
      await put("track_rows", "compact");
      await wall.refresh();
      await openFirst();
      const small = (await one("track-row")).rect[3];
      expect(small).toBeGreaterThanOrEqual(60);
      expect(small).toBeLessThan(76);
    } finally {
      await put("track_rows", was || "compact");
      await wall.refresh();
    }
  });

  test("Play favourites is hidden until something is starred", async () => {
    const view = await openFirst();
    const workId = String(view.state.workId);
    const album = await api("GET", `/api/album/${encodeURIComponent(workId)}`);
    const starred = ((album.tracks as Json[]) ?? []).filter((t) => t.starred).map((t) => String(t.workId));
    test.skip(starred.length > 0, "this album already has starred songs; not touching them");
    await expect.poll(async () => (await wall.byTestId("play-favourites")).length).toBe(0);
    const star = (await wall.byTestId("track-star"))[0]!;
    try {
      await tapOn(star);
      await expect.poll(async () => (await wall.byTestId("play-favourites")).length, { timeout: 5_000 }).toBe(1);
    } finally {
      const now = await api("GET", `/api/album/${encodeURIComponent(workId)}`);
      for (const t of (now.tracks as Json[]).filter((t) => t.starred)) {
        await api("POST", "/api/stars", { workId: String(t.workId), kind: "track", starred: false });
      }
    }
  });

  test("Play all reaches the player and leaves the album open", async () => {
    test.skip(!AUDIBLE, "plays: only in the announced audible run (SHELF_AUDIBLE=1)");
    const held = await holdPlayer(SERVER);
    try {
      await openFirst();
      await tapOn(await one("play-all"));
      await expect.poll(async () => String((await api("GET", "/api/player")).status), { timeout: 8_000 }).toBe("playing");
      expect((await wall.byTestId("album-view")).length).toBe(1);
    } finally {
      await held.restore();
    }
  });

  test("is not an overlay, and does not cover the spines beside it", async () => {
    const view = await openFirst();
    await expect.poll(async () => {
      const v = (await wall.byTestId("album-view"))[0]?.rect ?? view.rect;
      return (await spines()).filter((s) => s.rect[0] < v[0] + v[2] && s.rect[0] + s.rect[2] > v[0]).length;
    }, { timeout: 5_000 }).toBe(0);
  });

  test("shows the album title beside the cover, not printed over it", async () => {
    await openFirst();
    await expect.poll(async () => {
      const c = (await wall.byTestId("album-cover"))[0]?.rect;
      const t = (await wall.byTestId("album-title"))[0]?.rect;
      if (!c || !t) return "missing";
      return t[0] < c[0] + c[2] && t[0] + t[2] > c[0] ? "over" : "beside";
    }, { timeout: 5_000 }).toBe("beside");
  });

  test("the last track is as legible as the first", async () => {
    await openFirst();
    // scrolled to the end, as the web's case: every row not missing is drawn at full strength
    const list = await one("track-list");
    const x = list.rect[0] + 100;
    for (let k = 0; k < 6 && (await wall.byTestId("track-fade")).length > 0; k++) {
      await wall.touchPath(Array.from({ length: 12 }, (_, i) => ({ x, y: list.rect[1] + list.rect[3] - 20 - i * 25 })));
      await wall.settled(300, 0);
    }
    const rows = await wall.byTestId("track-row");
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(typeof r.state.alpha, "the row says how strongly it is drawn").toBe("number");
      if (r.state.missing !== true) expect(Number(r.state.alpha), `${r.text} drawn dim`).toBe(1);
    }
  });

  test("tapping the artwork closes the album, after its closing animation", async () => {
    await openFirst();
    await tapOn(await one("album-cover"));
    // still there, folding away, just after the tap
    expect(await isOpen()).toBe(true);
    await expect.poll(isOpen, { timeout: 8_000 }).toBe(false);
    expect((await spines()).length).toBeGreaterThan(3);
  });

  test("the close button and Escape animate out the same way", async () => {
    await openFirst();
    await tapOn(await one("album-close"));
    expect(await isOpen()).toBe(true);
    await expect.poll(isOpen, { timeout: 8_000 }).toBe(false);
    await openFirst();
    await wall.key("Escape");
    expect(await isOpen()).toBe(true);
    await expect.poll(isOpen, { timeout: 8_000 }).toBe(false);
  });
});

// Ported from sheet.spec.ts (stage 8): the Add sheet's cases with no native counterpart, under the
// web's titles. A playlist made here is named e2e-wall-rs-… and deleted after.
test.describe("add sheet (the web's cases)", () => {
  let madeName: string | null = null;
  test.afterEach(async () => {
    for (let i = 0; i < 3 && (await wall.byTestId("wall-keyboard")).length > 0; i++) await wall.key("Escape");
    if (!madeName) return;
    const lists = (await api("GET", "/api/playlists")).playlists as { id: number; name: string }[];
    for (const p of lists.filter((l) => l.name === madeName)) await api("DELETE", `/api/playlists/${p.id}`);
    madeName = null;
    await wall.refresh();
  });
  const openSheetFromTrack = async (): Promise<void> => {
    await openSpine(await firstAlbum());
    await tapOn(await one("track-add"));
    await one("add-sheet");
    await wall.settled(300, 0);
  };
  /** New playlist, named `name`, saved with Enter. */
  const newPlaylist = async (name: string): Promise<void> => {
    await tapOn(await one("new-playlist"));
    await expect.poll(async () => (await one("new-playlist-name")).state.focused).toBe(true);
    await one("wall-keyboard");
    await wall.settled(200, 0); // the keyboard slid up
    await wall.type(name);
    await expect.poll(async () => (await one("new-playlist-name")).state.value).toBe(name);
    await wall.key("Enter");
  };

  test("sheet rows are at least 84px tall", async () => {
    await openSheetFromTrack();
    expect((await one("queue-next")).rect[3]).toBeGreaterThanOrEqual(84);
  });

  test("names the track when opened from a row", async () => {
    await openSheetFromTrack();
    expect((await one("add-sheet-title")).text.length).toBeGreaterThan(0);
  });

  test("names the album when opened from the album header", async () => {
    await openSpine(await firstAlbum());
    const albumTitle = (await one("album-title")).text;
    await tapOn(await one("album-add"));
    await expect.poll(async () => (await wall.byTestId("add-sheet-title"))[0]?.text, { timeout: 5_000 }).toBe(albumTitle);
  });

  test("says the name is taken only when it actually is", async () => {
    // A generic catch used to report "that name is already taken" for any failure,
    // including the case where the playlist WAS created and only the add failed.
    const name = `e2e-wall-rs-${Date.now()}`;
    madeName = name;
    await openSheetFromTrack();
    await newPlaylist(name);
    await expect.poll(async () => (await wall.byTestId("add-sheet")).length, { timeout: 5_000 }).toBe(0);
    await closeView();

    // Same name again: a genuine 409.
    await openSheetFromTrack();
    await newPlaylist(name);
    await expect.poll(async () => (await wall.byTestId("add-sheet-error"))[0]?.text, { timeout: 5_000 }).toBe("That name is already taken");

    // And the sheet is still usable, not stuck.
    for (let i = 0; i < 3 && (await wall.byTestId("wall-keyboard")).length > 0; i++) await wall.key("Escape");
    if ((await wall.byTestId("add-sheet")).length) {
      await tapOn(await one("add-sheet-close"));
      await expect.poll(async () => (await wall.byTestId("add-sheet")).length, { timeout: 5_000 }).toBe(0);
    }
    const lists = (await api("GET", "/api/playlists")).playlists as { name: string }[];
    expect(lists.filter((l) => l.name === name)).toHaveLength(1);
  });
});
