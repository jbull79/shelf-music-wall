import { expect, test } from "@playwright/test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectWallRs, launchWallRs, onlyLooping, type WallElement, type WallRs, pinContentsShown } from "./wallRs.js";
import { holdPlayer } from "./wallRs.js";

/**
 * The native wall's shelves (stage 1): the switcher, swiping between shelves, the A–Z rail,
 * bookends, the star, and an idle wall. Driven through its dev-only test port and the server's
 * settings API; any setting it changes is put back. What an interrupted run left (a playlist or a
 * station named e2e-wall-rs…, the stars it recorded making on this server in
 * $TMPDIR/shelf-wall-rs-stars-made.json) goes first. Skipped unless SHELF_WALL_RS_PORT is set.
 * SHELF_SERVER (default http://127.0.0.1:18080, the tunnel to shelf) is the server the wall is
 * showing.
 */
const PORT = Number(process.env.SHELF_WALL_RS_PORT ?? 0);
const SERVER = process.env.SHELF_SERVER ?? "http://127.0.0.1:18080";
test.skip(!PORT, "only with SHELF_WALL_RS_PORT (a running native wall with --automation-port)");

let wall: WallRs;
let restoreOpen: () => Promise<void> = async () => {};
test.beforeAll(async () => {
  wall = await connectWallRs(PORT);
  restoreOpen = await pinContentsShown(SERVER);
  await sweep();
  await wall.refresh();
});
test.afterAll(async () => { await restoreOpen(); await wall?.refresh().catch(() => {}); wall?.close(); });

const centre = (e: WallElement): { x: number; y: number } => ({ x: e.rect[0] + e.rect[2] / 2, y: e.rect[1] + e.rect[3] / 2 });
const shelfInView = async (): Promise<string> => String((await wall.byTestId("shelves"))[0]?.state.shelf ?? "");
const tab = async (kind: string): Promise<WallElement | undefined> => (await wall.byTestId(`shelf-tab-${kind}`))[0];
const showShelf = async (kind: string): Promise<void> => {
  const t = await tab(kind);
  expect(t, `a ${kind} tab`).toBeTruthy();
  await wall.tap(centre(t!).x, centre(t!).y);
  await expect.poll(shelfInView, { timeout: 5_000 }).toBe(kind);
};
const setting = async (key: string, value: string): Promise<void> => {
  const r = await fetch(`${SERVER}/api/settings/${encodeURIComponent(key)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }) });
  expect(r.ok, `PUT ${key}=${value}: ${r.status}`).toBe(true);
};
const settings = async (): Promise<Record<string, unknown>> => (await (await fetch(`${SERVER}/api/shelf?albums=none`)).json()) as Record<string, unknown>;

test("the tabs switch shelves and the wall follows", async () => {
  await expect.poll(async () => (await wall.tree()).filter((e) => e.testid.startsWith("shelf-tab-")).length, { timeout: 15_000 }).toBeGreaterThan(1);
  await showShelf("radio");
  expect((await tab("radio"))!.state.active).toBe(true);
  await showShelf("albums");
});

test("a vertical swipe moves one shelf", async () => {
  await showShelf("albums");
  const kinds = (await wall.tree()).filter((e) => e.testid.startsWith("shelf-tab-")).map((e) => e.key);
  const y = 500;
  await wall.touchPath(Array.from({ length: 9 }, (_, i) => ({ x: 900, y: y - i * 15 })));
  await expect.poll(shelfInView, { timeout: 5_000 }).toBe(kinds[1]);
  await wall.touchPath(Array.from({ length: 9 }, (_, i) => ({ x: 900, y: y - 120 + i * 15 })));
  await expect.poll(shelfInView, { timeout: 5_000 }).toBe("albums");
});

test("the rail jumps the albums shelf to the first spine of a letter", async () => {
  await showShelf("albums");
  const letters = await wall.byTestId("az-letter");
  test.skip(letters.length === 0, "no rail: the albums are not sorted by artist or title, or there are 30 or fewer");
  const sort = String((await settings()).albumSort);
  const target = letters.filter((l) => l.state.empty === false && l.key !== "A" && l.key !== "#")[0];
  expect(target, "a letter with albums").toBeTruthy();
  const before = (await wall.byTestId("spine"))[0]!.key;
  await wall.scrub([centre(target!).y]);
  await expect.poll(async () => (await wall.byTestId("spine"))[0]?.key, { timeout: 5_000 }).not.toBe(before);
  if (sort === "title") {
    // the spine at the left edge files under that letter
    const first = (await wall.byTestId("spine")).sort((a, b) => a.rect[0] - b.rect[0]).find((s) => s.rect[0] >= -2)!;
    const name = first.text.trim().replace(/^the\s+/i, "");
    expect(name[0]!.toUpperCase()).toBe(target!.key);
  }
  await wall.scrub([letters[0]!.rect[1] + 1]); // back to A
});

test("bookends come with a grouped sort and go with the style none", async () => {
  const was = await settings();
  try {
    await setting("bookend_style", "neon");
    await setting("album_sort", "genre");
    await wall.refresh();
    await showShelf("albums");
    await expect.poll(async () => (await wall.byTestId("bookend")).length, { timeout: 10_000 }).toBeGreaterThan(0);
    const b = (await wall.byTestId("bookend"))[0]!;
    expect(String(b.state.name)).toMatch(/\S/);
    await setting("bookend_style", "none");
    await wall.refresh();
    await expect.poll(async () => (await wall.byTestId("bookend")).length, { timeout: 10_000 }).toBe(0);
  } finally {
    await setting("bookend_style", String(was.bookendStyle));
    await setting("album_sort", String(was.albumSort));
    await wall.refresh();
  }
});

test("a starred album wears the star", async () => {
  await showShelf("albums");
  const starred = (await wall.byTestId("spine")).filter((s) => s.state.starred === true);
  test.skip(starred.length === 0, "no starred album in view");
  expect(starred[0]!.state.kind).toBe("albums");
});

test("an idle wall draws nothing, or no more than 30 frames a second for a marquee", async () => {
  const s = await wall.settled();
  const t0 = Date.now();
  await new Promise((r) => setTimeout(r, 2_000));
  const frames = (await wall.stats()).frames - s.frames;
  if (onlyLooping(s)) expect(frames / ((Date.now() - t0) / 1000), `${s.animating?.join(",")}: ${frames} frames`).toBeLessThanOrEqual(31.5);
  else expect(frames).toBe(0);
});

// Ported from shelves.spec, favourites.spec, shelf.spec, podcasts.spec and radio.spec (stage 8):
// the web wall's cases with no native counterpart, under the web's titles. Every star, playlist,
// station and setting a case changes is put back; anything made is named e2e-wall-rs-… and
// deleted after. Cases that play run only with SHELF_AUDIBLE=1 (the announced audible run).
const BIN = process.env.SHELF_WALL_RS_BIN ?? "";
const SPARE = Number(process.env.SHELF_WALL_RS_SPARE_PORT ?? 9225);
const AUDIBLE = process.env.SHELF_AUDIBLE === "1";
type Json = Record<string, unknown>;
const api = async (method: string, path: string, body?: unknown): Promise<Json> => {
  const r = await fetch(`${SERVER}${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  expect(r.ok, `${method} ${path}: ${r.status}`).toBe(true);
  const t = await r.text();
  return t ? (JSON.parse(t) as Json) : {};
};
/**
 * The stars the favourites cases made, by the server they made them on: written before they are
 * made and taken out once they are undone, so a run killed in between leaves them here, and the
 * next run against that server undoes them first. Never on another server: an h1 id is the same on
 * every server over the same library, and there the same album may be one the owner starred himself.
 */
const STARS_MADE = join(tmpdir(), "shelf-wall-rs-stars-made.json");
type Made = { album: string; song: string | null };
const starsMade = (): Record<string, Made> => (existsSync(STARS_MADE) ? (JSON.parse(readFileSync(STARS_MADE, "utf8")) as Record<string, Made>) : {});
/** This server's stars in the record (or, with null, out of it, and the file with the last). */
const recordStars = (made: Made | null): void => {
  const record = starsMade();
  if (made) record[SERVER] = made;
  else delete record[SERVER];
  if (Object.keys(record).length) writeFileSync(STARS_MADE, JSON.stringify(record));
  else rmSync(STARS_MADE, { force: true });
};
const unstar = async (made: Made): Promise<void> => {
  await api("POST", "/api/stars", { workId: made.album, kind: "album", starred: false });
  if (made.song) await api("POST", "/api/stars", { workId: made.song, kind: "track", starred: false });
  recordStars(null);
};
/**
 * What an interrupted run left (its afterEach never ran, or a delete failed): the playlists and
 * stations this spec names e2e-wall-rs… (the open spec's playlists share the prefix; nothing else
 * uses it), and the stars it recorded making on this server. Another server's are left, and said
 * so. Whether there was any.
 */
const sweep = async (): Promise<boolean> => {
  const lists = ((await api("GET", "/api/playlists")).playlists as { id: number; name: string }[]).filter((l) => l.name.startsWith("e2e-wall-rs-"));
  for (const l of lists) await api("DELETE", `/api/playlists/${l.id}`);
  const stations = ((await api("GET", "/api/radio/stations")).stations as { id: number; name: string }[]).filter((s) => s.name.startsWith("e2e-wall-rs "));
  for (const s of stations) await api("DELETE", `/api/radio/stations/${s.id}`);
  const { [SERVER]: here, ...elsewhere } = starsMade();
  if (here) await unstar(here);
  for (const [server, made] of Object.entries(elsewhere)) {
    console.warn(`the stars an interrupted run made on ${server} (${JSON.stringify(made)}) are left in ${STARS_MADE} for a run against it`);
  }
  return lists.length + stations.length > 0 || here !== undefined;
};
const all = async (id: string): Promise<WallElement[]> => wall.byTestId(id);
const count = async (id: string): Promise<number> => (await all(id)).length;
const one = async (id: string, timeout = 8_000): Promise<WallElement> => {
  await expect.poll(() => count(id), { message: id, timeout }).toBeGreaterThan(0);
  return (await all(id))[0]!;
};
const tapOn = async (e: WallElement): Promise<void> => { const c = centre(e); await wall.tap(c.x, c.y); };
/** The spines fully on screen, left to right. */
const onScreen = async (): Promise<WallElement[]> => {
  const w = (await all("shelves"))[0]?.rect[2] ?? 2560;
  return (await all("spine")).filter((s) => s.rect[0] >= 0 && s.rect[0] + s.rect[2] <= w).sort((a, b) => a.rect[0] - b.rect[0]);
};
const isOpen = async (): Promise<boolean> => (await count("gl-open")) > 0;
const closeAll = async (): Promise<void> => {
  if (await count("add-sheet")) {
    await wall.key("Escape");
    await expect.poll(() => count("add-sheet"), { timeout: 5_000 }).toBe(0);
  }
  if (await isOpen()) {
    await wall.key("Escape");
    await expect.poll(isOpen, { timeout: 8_000 }).toBe(false);
  }
  await wall.settled(300, 0);
};
/** On shelf `kind`, nothing open, the wall still. */
const goTo = async (kind: string): Promise<void> => {
  await closeAll();
  if ((await shelfInView()) !== kind) {
    await tapOn(await one(`shelf-tab-${kind}`));
    await expect.poll(shelfInView, { timeout: 5_000 }).toBe(kind);
  }
  await wall.settled(300, 0); // a tap on a moving wall only stops it
};
const openSpine = async (s: WallElement, view: string): Promise<WallElement> => {
  await tapOn(s);
  await expect.poll(() => count(view), { message: `${s.key} opens ${view}`, timeout: 8_000 }).toBe(1);
  await wall.settled(400, 0);
  return (await all(view))[0]!;
};
const albumsOnScreen = async (): Promise<WallElement[]> => {
  await goTo("albums");
  const s = (await onScreen()).filter((x) => x.key.startsWith("h1:"));
  expect(s.length, "albums on screen").toBeGreaterThan(3);
  return s;
};
const tracksOf = async (workId: string): Promise<Json[]> => ((await api("GET", `/api/album/${encodeURIComponent(workId)}`)).tracks ?? []) as Json[];
/** A finger along the shelf from its middle by (dx, dy), clear of the switcher and the rail. */
const drag = async (dx: number, dy: number): Promise<void> => {
  const x = 700;
  const y = 360;
  await wall.touchPath(Array.from({ length: 7 }, (_, i) => ({ x: x + (dx * i) / 6, y: y + (dy * i) / 6 })));
  await wall.settled(300, 0);
};

test.describe("more than one shelf (the web's cases)", () => {
  test.describe.configure({ timeout: 60_000 });
  test.afterEach(async () => { await goTo("albums"); });

  test("starts on the albums and says which shelves there are", async () => {
    await goTo("albums");
    const tabs = (await wall.tree()).filter((e) => e.testid.startsWith("shelf-tab-")).sort((a, b) => a.rect[1] - b.rect[1]).map((e) => e.key);
    expect(tabs[0]).toBe("albums");
    expect(tabs).toContain("playlists");
    // a wall of its own, to see where it starts: the running one may be anywhere (Review B: without
    // it the "starts on" half proved nothing)
    test.skip(!BIN, "where it starts needs a fresh wall (SHELF_WALL_RS_BIN)");
    const fresh = await launchWallRs(BIN, SERVER, SPARE);
    try {
      await expect.poll(async () => (await fresh.wall.byTestId("spine")).length, { timeout: 15_000 }).toBeGreaterThan(0);
      expect(String((await fresh.wall.byTestId("shelves"))[0]?.state.shelf)).toBe("albums");
    } finally {
      await fresh.stop();
    }
  });

  // The test that matters: a shelf that jumps while you are browsing is far worse than one
  // that occasionally needs a second swipe.
  test("a horizontal drag along the shelf does not change it", async () => {
    await goTo("albums");
    await drag(-400, 0);
    expect(await shelfInView()).toBe("albums");
    // Nor does a mostly-horizontal diagonal, which is what a real flick looks like.
    await drag(-400, -80);
    expect(await shelfInView()).toBe("albums");
  });

  test("a tap is not a swipe", async () => {
    await goTo("albums");
    await drag(0, -8);
    expect(await shelfInView()).toBe("albums");
  });

  test("arrow keys move between shelves", async () => {
    await goTo("albums");
    const next = (await wall.tree()).filter((e) => e.testid.startsWith("shelf-tab-")).sort((a, b) => a.rect[1] - b.rect[1])[1]!.key;
    await wall.key("ArrowDown");
    await expect.poll(shelfInView, { timeout: 5_000 }).toBe(next);
    await wall.key("ArrowUp");
    await expect.poll(shelfInView, { timeout: 5_000 }).toBe("albums");
  });

  test("does not change shelf while someone is typing in the search box", async () => {
    await goTo("albums");
    try {
      if ((await count("chrome")) === 0) await tapOn(await one("chrome-handle"));
      await one("chrome");
      await wall.settled(300, 0);
      await tapOn(await one("search"));
      await expect.poll(async () => (await all("search"))[0]?.state.focused, { timeout: 5_000 }).toBe(true);
      await wall.key("ArrowDown");
      await wall.settled(300, 0);
      expect(await shelfInView()).toBe("albums");
    } finally {
      for (let i = 0; i < 3 && ((await all("search"))[0]?.state.focused === true || (await count("wall-keyboard")) > 0); i++) await wall.key("Escape");
    }
  });

  test("changing shelf closes anything that was open on the last one", async () => {
    const s = (await albumsOnScreen())[1]!;
    await openSpine(s, "album-view");
    // The shelf switch hides while something is open, so change shelf the other way a person
    // can: the arrow key (or a swipe).
    await wall.key("ArrowDown");
    await expect.poll(() => count("album-view"), { timeout: 8_000 }).toBe(0);
  });

  test("says so when a shelf is empty rather than showing nothing", async () => {
    await goTo("playlists");
    await wall.settled(400, 0);
    // on a shelf with spines this proves nothing (Review B): only an empty one is the case
    test.skip((await count("spine")) > 0, "the playlists shelf has spines here (run against SHELF_EMPTY_SERVER to cover it)");
    await expect.poll(() => count("shelf-empty"), { timeout: 8_000 }).toBeGreaterThan(0);
  });
});

/**
 * A playlist of this test's own, with two real tracks in it, opened on the playlists shelf. Made
 * through the API, and deleted after (each test's own, recorded the moment it is known, and
 * forgotten only once it is gone).
 */
let ownList: { id: number; name: string } | null = null;
const dropOwnList = async (): Promise<void> => {
  if (!ownList) return;
  await closeAll().catch(() => undefined);
  await api("DELETE", `/api/playlists/${ownList.id}`);
  ownList = null;
  await wall.refresh();
};
const openOwnPlaylist = async (): Promise<WallElement> => {
  let ids: string[] = [];
  for (const a of (await albumsOnScreen()).slice(0, 20)) {
    ids = (await tracksOf(a.key)).map((t) => String(t.workId));
    if (ids.length >= 2) break;
  }
  expect(ids.length, "an album on screen with two tracks").toBeGreaterThanOrEqual(2);
  const name = `e2e-wall-rs-${Date.now()}`;
  const made = await api("POST", "/api/playlists", { name });
  ownList = { id: Number(made.id), name };
  for (const workId of ids.slice(0, 2)) await api("POST", `/api/playlists/${ownList.id}/items`, { workId, kind: "track" });
  await wall.refresh();
  await goTo("playlists");
  const sp = await expect.poll(async () => (await all("spine")).some((x) => x.key === `playlist:${ownList!.id}`), { timeout: 10_000 }).toBe(true)
    .then(async () => (await all("spine")).find((x) => x.key === `playlist:${ownList!.id}`)!);
  const view = await openSpine(sp, "playlist-view");
  await one("track-list");
  return view;
};

test.describe("a playlist opens like an album (the web's cases)", () => {
  test.describe.configure({ timeout: 60_000 });
  test.afterEach(async () => { await dropOwnList(); await goTo("albums"); });

  // A playlist wears its spine's plain colour, not a mosaic of its albums' covers (the owner
  // 2026-11-05: the mosaics made the shelf too busy to read).
  test("the cover is its plain colour, and closes when touched, like an album's", async () => {
    await openOwnPlaylist();
    const cover = await one("album-cover");
    expect(Number(cover.state.tiles)).toBe(0);
    await tapOn(cover);
    await expect.poll(() => count("playlist-view"), { timeout: 8_000 }).toBe(0);
  });

  test("playing a track starts the playlist from there", async () => {
    test.skip(!AUDIBLE, "plays: only in the announced audible run (SHELF_AUDIBLE=1)");
    const held = await holdPlayer(SERVER);
    try {
      await openOwnPlaylist();
      const rows = await wall.byTestId("track-row");
      await tapOn((await wall.byTestId("track-play"))[rows.length > 1 ? 1 : 0]!);
      await expect.poll(async () => String((await api("GET", "/api/player")).status), { timeout: 15_000 }).toBe("playing");
      // from there: the second song is the one playing
      if (rows.length > 1) expect(String(((await api("GET", "/api/player")).current as Json).workId)).toBe(String(rows[1]!.state.workId));
    } finally {
      await held.restore();
    }
  });

  test("Play all plays the whole list", async () => {
    test.skip(!AUDIBLE, "plays: only in the announced audible run (SHELF_AUDIBLE=1)");
    const held = await holdPlayer(SERVER);
    try {
      await openOwnPlaylist();
      const rows = (await wall.byTestId("track-row")).length;
      await tapOn(await one("play-all"));
      await expect.poll(async () => String((await api("GET", "/api/player")).status), { timeout: 15_000 }).toBe("playing");
      // the whole list, every song of it (Review B minor: not just "something queued")
      expect(((await api("GET", "/api/player")).queue as unknown[]).length).toBe(rows);
    } finally {
      await held.restore();
    }
  });
});

test.describe("adding to and removing from a playlist (the web's cases)", () => {
  test.describe.configure({ timeout: 60_000 });
  test.afterEach(async () => { await dropOwnList(); await goTo("albums"); });

  test("the plus opens the add sheet for that track", async () => {
    await openOwnPlaylist();
    await tapOn(await one("track-add"));
    await one("add-sheet");
    expect((await one("add-sheet-title")).text).not.toBe("");
  });

  // A list you are already looking at is not somewhere to file something into.
  test("does not offer the playlist the track is already in", async () => {
    await openOwnPlaylist();
    await tapOn(await one("track-add"));
    await one("add-sheet");
    await one("new-playlist");
    expect((await all("playlist-row")).map((r) => r.text)).not.toContain(ownList!.name);
  });

  // The same sheet opened from an album must still offer every list, including that one.
  test("still offers it when the track is reached from an album", async () => {
    await openOwnPlaylist();
    const s = (await albumsOnScreen())[1]!;
    await openSpine(s, "album-view");
    await tapOn(await one("track-add"));
    await one("add-sheet");
    await expect.poll(async () => (await all("playlist-row")).filter((r) => r.text === ownList!.name).length, { timeout: 5_000 }).toBe(1);
  });

  // Removing renumbers everything after it, so the view has to reload rather than assume its
  // positions still mean what they did.
  test("removing twice in a row removes the right rows", async () => {
    await openOwnPlaylist();
    await expect.poll(() => count("track-row"), { timeout: 5_000 }).toBe(2);
    await tapOn(await one("track-remove"));
    await expect.poll(() => count("track-row"), { timeout: 5_000 }).toBe(1);
    await tapOn(await one("track-remove"));
    await expect.poll(() => count("track-row"), { timeout: 5_000 }).toBe(0);
    expect(await count("playlist-error")).toBe(0);
    expect(((await api("GET", `/api/playlists/${ownList!.id}`)).items as unknown[]).length).toBe(0);
  });

  // An album's tracks are not ours to remove.
  test("an album's rows have no remove button", async () => {
    const s = (await albumsOnScreen())[1]!;
    await openSpine(s, "album-view");
    await one("track-row");
    expect(await count("track-remove")).toBe(0);
  });
});

test.describe("favourites on the playlists shelf (the web's cases)", () => {
  test.describe.configure({ timeout: 60_000 });
  let starred: Made | null = null;
  /** About to star these: recorded first, here and in STARS_MADE. */
  const willStar = (made: Made): void => {
    starred = made;
    recordStars(made);
  };
  test.afterEach(async () => {
    await closeAll().catch(() => undefined);
    if (starred) {
      await unstar(starred);
      starred = null;
      await wall.refresh();
    }
    await goTo("albums");
  });
  const playlistIds = async (): Promise<string[]> => ((await api("GET", "/api/shelves/playlists")).items as { id: string }[]).map((i) => i.id);
  /** Albums already starred (behind bookend:albums, up to bookend:songs or the end: with no song
   *  starred there is no bookend:songs), never touched here. */
  const starredAlbums = async (): Promise<Set<string>> => {
    const ids = await playlistIds();
    const a = ids.indexOf("bookend:albums");
    const s = ids.indexOf("bookend:songs");
    return new Set(a < 0 ? [] : ids.slice(a + 1, s > a ? s : undefined));
  };

  test("bookends never become spines you can tap or read", async () => {
    // an album and one of its songs, neither starred already: unstarring after deletes the star,
    // so a star of the owner's taken for the case's own would be lost (final review C22). The shelf
    // marks an album starred as an album or for a starred song of its own.
    const already = await starredAlbums();
    const songs = new Set(((await api("GET", "/api/favourites/songs")).songs as { workId: string }[]).map((s) => s.workId));
    const items = (await api("GET", "/api/shelves/albums")).items as { id: string; unavailable: boolean; starred: boolean }[];
    for (const a of items) {
      if (a.unavailable || a.starred || already.has(a.id)) continue;
      const song = (await tracksOf(a.id)).filter((t) => t.starred !== true).map((t) => String(t.workId)).find((t) => !songs.has(t));
      if (!song) continue;
      willStar({ album: a.id, song });
      await api("POST", "/api/stars", { workId: a.id, kind: "album", starred: true });
      await api("POST", "/api/stars", { workId: song, kind: "track", starred: true });
      break;
    }
    expect(starred, "an album with an unstarred song").not.toBeNull();
    await wall.refresh();
    await goTo("playlists");
    await expect.poll(async () => (await all("spine")).some((s) => s.key === "favourites:"), { timeout: 8_000 }).toBe(true);
    // A bookend is drawn as a bookend, not a spine, and no spine's title is empty.
    const sp = await all("spine");
    expect(sp.filter((s) => s.key.startsWith("bookend:")).map((s) => s.key)).toEqual([]);
    expect(sp.every((s) => s.text.trim().length > 0), sp.map((s) => s.text).join("|")).toBe(true);
  });

  test("starring an album through the UI puts it behind bookend:albums", async () => {
    const already = await starredAlbums();
    const album = (await albumsOnScreen()).find((s) => s.state.starred !== true && s.state.missing !== true && !already.has(s.key));
    test.skip(!album, "no unstarred album on screen");
    await openSpine(album!, "album-view");
    const star = await one("album-star");
    expect(star.state.pressed).toBe(false);
    willStar({ album: album!.key, song: null });
    await tapOn(star);
    await expect.poll(async () => (await all("album-star"))[0]?.state.pressed, { timeout: 5_000 }).toBe(true);
    await expect.poll(async () => {
      const ids = await playlistIds();
      return ids.indexOf("bookend:albums") >= 0 && ids.indexOf(album!.key) > ids.indexOf("bookend:albums");
    }, { timeout: 5_000 }).toBe(true);
  });
});

/**
 * A door to `server` that lets its reads through (GET and HEAD) and nothing else: the socket's
 * upgrade is refused (counted), and anything that would write is answered 405, so a wall behind
 * it can change nothing.
 */
const readsOnly = async (server: string): Promise<{ url: string; refused: () => number; close: () => Promise<void> }> => {
  const to = new URL(server);
  let refused = 0;
  const door = createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405).end(); return; }
    const on = request({ host: to.hostname, port: to.port, path: req.url, method: req.method, headers: { ...req.headers, host: to.host } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    on.once("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    on.end();
  });
  door.on("upgrade", (_req, sock: Socket) => { refused++; sock.destroy(); });
  await new Promise<void>((r) => door.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(door.address() as AddressInfo).port}`,
    refused: () => refused,
    close: () => new Promise<void>((r) => { door.closeAllConnections(); door.close(() => r()); }),
  };
};

test.describe("shelf (the web's cases)", () => {
  test.describe.configure({ timeout: 60_000 });

  test("a library with varied artwork produces both colours", async () => {
    await goTo("albums");
    const albums = (await api("GET", "/api/shelf")).albums as { labelColour: string }[];
    const counts = albums.reduce<Record<string, number>>((acc, a) => ({ ...acc, [a.labelColour]: (acc[a.labelColour] ?? 0) + 1 }), {});
    test.skip(!counts.dark, "this library has no dark-labelled album; nothing to compare");
    expect(counts.light).toBeGreaterThan(0);
    expect(counts.dark).toBeGreaterThan(0);
    // and the wall labels its spines from the same field
    expect((await all("spine")).every((s) => s.state.label === "light" || s.state.label === "dark")).toBe(true);
  });

  test("a dark label is actually dark, not white with a different attribute", async () => {
    await goTo("albums");
    const dark = (await onScreen()).filter((s) => s.state.label === "dark" && s.state.playing !== true);
    test.skip(dark.length === 0, "no dark-labelled album on screen to inspect");
    const ink = dark[0]!.state.ink as number[];
    // Any near-black; the exact colour can change without this test caring.
    expect(Math.max(...ink)).toBeLessThan(90);
  });

  test("does not claim to be reconnecting when it never connected", async () => {
    // A fresh wall whose shelf comes in but whose socket never opens, as the web's case was
    // written before the server had one (Review B: the running wall is connected; final review
    // C27: a wall against a dead server never leaves its splash, which hides every banner).
    test.skip(!BIN, "needs a fresh wall (SHELF_WALL_RS_BIN)");
    const door = await readsOnly(SERVER);
    try {
      const fresh = await launchWallRs(BIN, door.url, SPARE);
      try {
        await expect.poll(async () => (await fresh.wall.byTestId("loading")).length === 0 && (await fresh.wall.byTestId("shelves")).length > 0,
          { message: "the shelf in", timeout: 20_000 }).toBe(true);
        await new Promise((r) => setTimeout(r, 2_500));
        expect(door.refused(), "it asked for its socket").toBeGreaterThan(0);
        expect(await fresh.wall.byTestId("offline-banner")).toHaveLength(0);
      } finally {
        await fresh.stop();
      }
    } finally {
      await door.close();
    }
  });
});

test.describe("the controls hide themselves (the web's cases)", () => {
  test.describe.configure({ timeout: 60_000 });
  const reach = async (): Promise<void> => {
    if ((await count("chrome")) === 0) await tapOn(await one("chrome-handle"));
    await one("chrome");
  };
  test.afterEach(async () => {
    for (let i = 0; i < 3 && ((await all("search"))[0]?.state.focused === true || (await count("wall-keyboard")) > 0 || String((await all("search"))[0]?.state.value ?? "") !== ""); i++) await wall.key("Escape");
    await closeAll();
  });

  // A wall display is furniture: they are shown at first load so the gesture is discovered,
  // then slide away, and come back when reached for.
  test("slide away on their own, and come back when reached for", async () => {
    if (BIN) {
      const fresh = await launchWallRs(BIN, SERVER, SPARE);
      try {
        await expect.poll(async () => (await fresh.wall.byTestId("chrome")).length, { message: "shown at first load", timeout: 15_000 }).toBe(1);
        await expect.poll(async () => (await fresh.wall.byTestId("chrome")).length, { timeout: 12_000 }).toBe(0);
      } finally {
        await fresh.stop();
      }
    }
    await goTo("albums");
    await reach();
    await expect.poll(() => count("chrome"), { timeout: 12_000 }).toBe(0);
    await tapOn(await one("chrome-handle"));
    await one("chrome");
  });

  // Otherwise the strip would sit on top of the very buttons it just revealed.
  test("the handle gets out of the way once they are down", async () => {
    await goTo("albums");
    await reach();
    expect(await count("chrome-handle")).toBe(0);
  });

  test("using them keeps them there", async () => {
    await goTo("albums");
    // a fresh reveal: chrome left up by the last case may hide mid-test (a 5 s timer it started)
    await expect.poll(() => count("chrome"), { timeout: 12_000 }).toBe(0);
    await reach();
    await tapOn(await one("search"));
    await wall.type("a");
    await new Promise((r) => setTimeout(r, 2_500));
    await wall.type("b");
    await new Promise((r) => setTimeout(r, 2_500));
    // Six seconds after revealing, but never four seconds after being touched.
    expect(await count("chrome")).toBe(1);
  });

  test("a spine click does not summon them", async () => {
    await goTo("albums");
    await expect.poll(() => count("chrome"), { timeout: 12_000 }).toBe(0);
    await openSpine((await onScreen()).filter((s) => s.key.startsWith("h1:"))[1]!, "album-view");
    expect(await count("chrome")).toBe(0);
  });
});

test.describe("podcasts (the web's cases)", () => {
  test.describe.configure({ timeout: 60_000 });

  test("switched off, the shelf and 🎙️ disappear and the show is kept", async () => {
    const was = (await api("GET", "/api/shelf?albums=none")).podcasts === true;
    const before = ((await api("GET", "/api/podcasts/shows")).shows as { id: number }[]).map((s) => s.id).sort();
    // already off, switching them off proves nothing; with no show, nor does "kept" (final review
    // C28). The web's case switches them on and subscribes its feed; the owner's are not added to.
    test.skip(!was, "podcasts are off");
    test.skip(before.length === 0, "no show to keep");
    try {
      await api("PUT", "/api/podcasts/settings", { enabled: false });
      await wall.refresh();
      await goTo("albums");
      await expect.poll(() => count("podcasts-open"), { timeout: 8_000 }).toBe(0);
      expect(await count("shelf-tab-podcasts")).toBe(0);
    } finally {
      await api("PUT", "/api/podcasts/settings", { enabled: was });
      await wall.refresh();
    }
    const after = ((await api("GET", "/api/podcasts/shows")).shows as { id: number }[]).map((s) => s.id).sort();
    expect(after).toEqual(before);
  });

  // Groups: the shelf stands each show behind a bookend wearing its group's name.
  test("a show stands in its group on the shelf, behind a bookend named for it", async () => {
    test.skip((await api("GET", "/api/shelf?albums=none")).podcasts !== true, "podcasts are off");
    const items = (await api("GET", "/api/shelves/podcasts")).items as { id: string; title: string; bookend?: boolean }[];
    const at = items.findIndex((i) => i.id.startsWith("podcast:"));
    test.skip(at < 0, "no show on the podcasts shelf");
    const group = items.slice(0, at).reverse().find((i) => i.bookend);
    expect(group, "every show sits behind a group bookend").toBeDefined();
    await goTo("podcasts");
    // The bookend's name is a label, not a spine: nothing to open, not counted among spines.
    await expect.poll(async () => (await all("bookend")).some((b) => b.state.name === group!.title), { timeout: 8_000 }).toBe(true);
    expect((await all("spine")).filter((s) => s.text === group!.title)).toHaveLength(0);
    // Opening a show keeps the group names: a bookend is never the thing opened.
    const show = (await onScreen()).find((s) => s.key === items[at]!.id);
    expect(show, "the show's spine on screen").toBeTruthy();
    await openSpine(show!, "show-view");
    await one("gl-open");
    expect((await all("bookend")).some((b) => b.state.name === group!.title)).toBe(true);
  });
});

test.describe("the radio shelf (the web's cases)", () => {
  test.describe.configure({ timeout: 60_000 });
  /** Stations this file kept, removed after (never one it did not make), each forgotten only once
   *  it is gone. */
  const mine: number[] = [];
  const keepStation = async (name: string): Promise<number> => {
    const st = await api("POST", "/api/radio/stations", { name, url: "https://stream.invalid/live.mp3" });
    mine.push(Number(st.id));
    await wall.refresh();
    return Number(st.id);
  };
  test.afterEach(async () => {
    await closeAll().catch(() => undefined);
    if (mine.length) {
      while (mine.length) {
        await api("DELETE", `/api/radio/stations/${mine[0]!}`);
        mine.shift();
      }
      await wall.refresh();
    }
    await goTo("albums");
  });
  const stationSpine = async (id: number): Promise<WallElement> => {
    await goTo("radio");
    const key = `station:${id}`;
    for (let i = 0; i < 20; i++) {
      const s = (await onScreen()).find((x) => x.key === key);
      if (s) return s;
      await drag(-300, 0); // a kept station sorts after the rest
    }
    throw new Error(`${key} never came on screen`);
  };

  test("is one of the shelves, even with nothing on it", async () => {
    await goTo("albums");
    await one("shelf-tab-radio");
  });

  // Only meaningful on a server with nothing kept. Skipped rather than made true by
  // deleting someone's stations.
  test("says so when empty rather than showing nothing", async () => {
    const { stations } = (await api("GET", "/api/radio/stations")) as { stations: unknown[] };
    test.skip(stations.length > 0, "there are real stations kept on this server");
    await goTo("radio");
    await one("shelf-empty");
  });

  test("a kept station gets a drawn spine, having no artwork", async () => {
    const id = await keepStation("e2e-wall-rs Station One");
    const s = await stationSpine(id);
    expect(s.text).toBe("e2e-wall-rs Station One");
    expect(s.state.look).toBe("drawn");
  });

  test("the cover closes the fold-out, as an album's does", async () => {
    const id = await keepStation("e2e-wall-rs Station Eight");
    await openSpine(await stationSpine(id), "station-view");
    await tapOn(await one("album-cover"));
    await expect.poll(() => count("station-view"), { timeout: 8_000 }).toBe(0);
  });
});
