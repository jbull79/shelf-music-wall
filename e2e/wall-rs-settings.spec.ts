import { expect, test } from "@playwright/test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectWallRs, launchWallRs, type WallElement, type WallRs } from "./wallRs.js";

/**
 * The native wall's Settings (stage 7): the groups, the Appearance cards and the slider writing
 * their keys, Storage in the web's words, Update now arming (never its second tap), a Rest screen pill
 * and a night picker, Bluetooth's paired speakers, the health charts and a finger across one,
 * the pairing QR (cancelled, never paired), and Recent errors.
 *
 * Silent, and shared: the settings are server-wide (The owner's walls follow them), so every key it
 * touches is read first, written to $TMPDIR/shelf-wall-rs-settings-saved.json, and put back in
 * afterAll; a run that finds that file (an interrupted run) puts those back first. It never gives
 * a second tap to Restart, Power off, Update now, Forget or Remove, never confirms a merge, a
 * relink or a restore, never adds a share, and never plays. Skipped unless SHELF_WALL_RS_PORT is
 * set; SHELF_SERVER (default http://127.0.0.1:18080, the tunnel to shelf) is the server.
 */
const PORT = Number(process.env.SHELF_WALL_RS_PORT ?? 0);
const SERVER = process.env.SHELF_SERVER ?? "http://127.0.0.1:18080";
test.skip(!PORT, "only with SHELF_WALL_RS_PORT (a running native wall with --automation-port)");
test.describe.configure({ timeout: 120_000, mode: "serial" });

type Json = Record<string, unknown>;
let wall: WallRs;
let player0 = "";
/** The settings it may change: the key, and its field on /api/shelf. */
const KEYS: Record<string, string> = {
  spine_theme: "theme", album_animation: "animation", album_tracks_on_open: "albumTracksOnOpen", album_sort: "albumSort", shelf_board: "board", track_rows: "trackRows",
  rich_search: "richSearch", spine_title_dir: "titleDir", spine_width: "spineWidth", rest_meter: "restMeter", night_from: "nightFrom",
};
const saved: Record<string, string> = {};
const SAVED = join(tmpdir(), "shelf-wall-rs-settings-saved.json");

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
const shelf = async (): Promise<Json> => api("GET", "/api/shelf?albums=none");
/** A setting as the server holds it ("on"/"off" for a boolean). */
const setting = async (key: string): Promise<string> => {
  const v = (await shelf())[KEYS[key]!];
  return typeof v === "boolean" ? (v ? "on" : "off") : String(v);
};
const restore = async (values: Record<string, string>): Promise<boolean> => {
  let ok = true;
  for (const [k, v] of Object.entries(values)) {
    try { await api("PUT", `/api/settings/${k}`, { value: v }); } catch { ok = false; }
  }
  return ok;
};

const all = async (id: string): Promise<WallElement[]> => wall.byTestId(id);
const one = async (id: string, timeout = 15_000): Promise<WallElement> => {
  await expect.poll(async () => (await all(id)).length, { message: id, timeout }).toBeGreaterThan(0);
  return (await all(id))[0]!;
};
const screenH = async (): Promise<number> => (await one("settings")).rect[3];
/** Scrolled until the element is on the page, then it. */
const show = async (id: string, key?: string): Promise<WallElement> => {
  const h = await screenH();
  for (let i = 0; i < 120; i++) {
    const e = (await all(id)).find((x) => key === undefined || x.key === key);
    if (e && e.rect[1] >= 60 && e.rect[1] + e.rect[3] <= h - 10) return e;
    await wall.wheel(e && e.rect[1] < 60 ? 160 : -160);
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`${id} never came into view`);
};
const tapOn = async (e: WallElement): Promise<void> => wall.tap(e.rect[0] + e.rect[2] / 2, e.rect[1] + e.rect[3] / 2);
const tapId = async (id: string, key?: string): Promise<void> => {
  await tapOn(await show(id, key));
  await wall.settled(300, 0);
};
/** A fold's toggle: `<fold>-toggle`, but the health and logs panels' own. */
const toggle = (fold: string): string => fold === "system-health" ? "health-toggle" : `${fold}-toggle`;
const open = async (fold: string): Promise<void> => {
  const t = await show(toggle(fold));
  if (t.state.expanded !== true) await tapId(toggle(fold));
};
const close = async (fold: string): Promise<void> => {
  const t = await show(toggle(fold));
  if (t.state.expanded === true) await tapId(toggle(fold));
};

test.beforeAll(async () => {
  wall = await connectWallRs(PORT);
  player0 = await player();
  if (existsSync(SAVED)) {
    expect(await restore(JSON.parse(readFileSync(SAVED, "utf8")) as Record<string, string>), "the last run's settings put back").toBe(true);
    rmSync(SAVED);
  }
  for (const k of Object.keys(KEYS)) saved[k] = await setting(k);
  writeFileSync(SAVED, JSON.stringify(saved));
  // Settings opened fresh: one left up by an interrupted run may hold an armed button
  const up = (await all("settings-close"))[0];
  if (up) {
    await tapOn(up);
    await expect.poll(async () => (await all("settings")).length).toBe(0);
  }
  if ((await all("settings-open")).length === 0) await tapOn(await one("chrome-handle"));
  await tapOn(await one("settings-open"));
  await one("settings");
  await wall.settled(500, 0);
});

test.afterAll(async () => {
  try {
    const back = await restore(saved);
    if (back) rmSync(SAVED, { force: true });
    await wall.refresh().catch(() => undefined);
    const x = (await all("settings-close"))[0];
    if (x) await tapOn(x);
    expect(back, "every setting put back").toBe(true);
    expect(await player(), "nothing played").toBe(player0);
  } finally {
    wall.close();
  }
});

test("the groups come in the web's order", async () => {
  const ys = await Promise.all(["group-appearance", "group-library", "group-devices", "group-maintenance"].map(async (g) => (await one(g)).rect[1]));
  expect([...ys].sort((a, b) => a - b)).toEqual(ys);
});

test("each Appearance card writes its key and the shelf follows", async () => {
  // each fold, its key, and two of its cards: the one not chosen now is tapped
  const cards: [string, string, [string, string][]][] = [
    ["fold-spines", "spine_theme", [["slice", "theme-slice"], ["jewel", "theme-jewel"]]],
    ["fold-opening", "album_animation", [["swing", "animation-swing"], ["instant", "animation-instant"]]],
    ["fold-opening", "album_tracks_on_open", [["on", "album-tracks-on"], ["off", "album-tracks-off"]]],
    ["fold-shelf", "album_sort", [["title", "album-sort-title"], ["artist", "album-sort-artist"]]],
    ["fold-shelf", "shelf_board", [["none", "board-none"], ["oak", "board-oak"]]],
    ["fold-opening", "track_rows", [["compact", "track-rows-compact"], ["large", "track-rows-large"]]],
    ["fold-search", "rich_search", [["off", "search-mode-classic"], ["on", "search-mode-rich"]]],
    ["fold-spines", "spine_title_dir", [["up", "title-dir-up"], ["down", "title-dir-down"]]],
  ];
  for (const [fold, key, pair] of cards) {
    await open(fold);
    const before = await setting(key);
    const [value, card] = pair.find(([v]) => v !== before)!;
    await tapId(card);
    await expect.poll(() => setting(key), { message: key }).toBe(value);
    await expect.poll(async () => (await show(card)).state.pressed, { message: `${card} pressed` }).toBe(true);
    await close(fold);
  }
});

test("the slider writes a px and Automatic puts it back", async () => {
  await open("fold-spines");
  const s = await show("spine-width-slider");
  const y = s.rect[1] + s.rect[3] / 2;
  // to whichever end of the track is further from the width now, so the write is seen
  const before = await setting("spine_width");
  const frac = before !== "auto" && Number(before) < 60 ? 0.95 : 0.05;
  await wall.touchPath([{ x: s.rect[0] + s.rect[2] * 0.5, y }, { x: s.rect[0] + s.rect[2] * (0.5 + frac) / 2, y }, { x: s.rect[0] + s.rect[2] * frac, y }]);
  await expect.poll(() => setting("spine_width")).toMatch(/^\d+$/);
  expect(await setting("spine_width"), "the drag wrote a new width").not.toBe(before);
  await tapId("spine-width-auto");
  await expect.poll(() => setting("spine_width")).toBe("auto");
  await close("fold-spines");
});

test("Storage shows its sources in the web's words", async () => {
  const sources = (await api("GET", "/api/storage/sources")).sources as Json[];
  test.skip(sources.length === 0, "no sources on this server");
  await open("fold-storage");
  const states = (await all("storage-state")).map((e) => e.text);
  expect(states.length).toBe(sources.length);
  for (const t of states) expect(t).toMatch(/^(Connected|Not answering|Trying to reconnect|Offline)/);
});

test("Update now arms with the exact words, and closing the fold disarms it, nothing sent", async () => {
  const before = JSON.stringify((await api("GET", "/api/system/update")).status ?? null);
  await open("fold-updates");
  // never a second tap: it must read as unarmed before the one tap it gets
  expect((await show("update-now")).text).toBe("Update now");
  await tapId("update-now");
  expect((await show("update-now")).text).toBe("Update now? Music will stop");
  await close("fold-updates");
  await open("fold-updates");
  expect((await show("update-now")).text).toBe("Update now");
  expect(JSON.stringify((await api("GET", "/api/system/update")).status ?? null), "no update asked for").toBe(before);
  await close("fold-updates");
});

test("a Rest screen pill writes its key, and a Screen off picker chooses a night hour", async () => {
  await open("fold-rest");
  const meter = (await setting("rest_meter")) === "vu" ? "spectrum" : "vu";
  await tapId(`dev-rest_meter-${meter}`);
  await expect.poll(() => setting("rest_meter")).toBe(meter);
  await close("fold-rest");
  await open("fold-screen-off");
  const from = await setting("night_from");
  const hour = from === "22" ? "21" : "22";
  await tapId("dev-night-from");
  await tapId("picker-option", hour);
  await expect.poll(() => setting("night_from")).toBe(hour);
  await close("fold-screen-off");
});

test("Bluetooth shows the paired speakers", async () => {
  const bt = await api("GET", "/api/bluetooth");
  test.skip(bt.available !== true, "no Bluetooth on this server");
  await open("fold-bluetooth");
  const paired = ((bt.devices ?? []) as Json[]).filter((d) => d.paired);
  await expect.poll(async () => (await wall.tree()).filter((e) => e.testid.startsWith("bt-paired-")).length).toBe(paired.length);
  await close("fold-bluetooth");
});

// Read-only, always: this is the owner's real network and the way in. Nothing in the fold is tapped
// -- no Wi-Fi off, no join, no forget, no Tailscale off or sign out (spec, Testing).
test("Network shows the connection and Tailscale's state", async () => {
  const net = await api("GET", "/api/network");
  await open("fold-network");
  if (net.available !== true) {
    await expect.poll(async () => (await all("net-unavailable")).length).toBe(1);
  } else {
    const wired = net.wired as Json;
    if (wired.present === true) expect((await one("net-cable")).text).toMatch(/^Cable: /);
    expect((await one("ts-state")).text.length).toBeGreaterThan(0);
  }
  await close("fold-network");
});

test("the health charts come with their ticks, and a finger across one reads it off", async () => {
  await open("system-health");
  const cpu = await show("trend-cpu");
  expect((await one("health-verdict")).text.length).toBeGreaterThan(0);
  // a finger down on the plot and across it: the tip; lifted: gone
  const y = cpu.rect[1] + cpu.rect[3] - 18 - 60;
  const x0 = cpu.rect[0] + 74 + 20;
  await wall.touch("down", x0, y);
  await wall.touch("move", x0 + 20, y);
  await wall.touch("move", x0 + 60, y);
  await expect.poll(async () => (await all("trend-tip")).length).toBeGreaterThan(0);
  await wall.touch("up", x0 + 60, y);
  await expect.poll(async () => (await all("trend-tip")).length).toBe(0);
  await close("system-health");
});

test("Add a device shows the QR and the code; Cancel closes it", async () => {
  await open("fold-devices");
  await tapId("add-device");
  await one("pairing-qr-code");
  expect((await one("pairing-code")).text).toMatch(/^\d{3} \d{3}$/);
  await tapId("pairing-cancel");
  await expect.poll(async () => (await all("pairing-qr")).length).toBe(0);
  await one("add-device");
  await close("fold-devices");
});

test("Recent errors loads", async () => {
  await open("logs");
  await expect.poll(async () => (await all("log-row")).length + (await all("logs-empty")).length).toBeGreaterThan(0);
  await close("logs");
});

// What the check fold lists that is not the check's own: the merge proposals, the relink
// proposals (and the sync's question), and the missing albums (the overhaul, 2026-10-23).
const outside = async (): Promise<{ noArtist: number; same: number; missing: number }> => ({
  noArtist: ((await api("GET", "/api/merges")).proposals as unknown[]).length,
  same: ((await api("GET", "/api/relink")).candidates as unknown[]).length + ((await api("GET", "/api/sync")).declined ? 1 : 0),
  missing: ((await api("GET", "/api/relink/cleanup")).albums as unknown[]).length,
});

// The native wall's own (the library check, stage 8). Never presses a fix: The owner's library is real.
test("Library check lists what it found, and a tick goes to the server and back", async () => {
  const state = await api("GET", "/api/library/check");
  const findings = state.findings as Json[];
  const o = await outside();
  await open("library-check");
  if (findings.length === 0) {
    if (o.noArtist + o.same + o.missing === 0) await show("lc-nothing");
    return;
  }
  // what a fix couldn't be sure of is folded under Couldn't be sure until shown (2026-11-27)
  const file = (f: Json) => f.kind === "playlist" || f.kind === "stray";
  const shown = findings.filter((f) => f.unsure == null || file(f));
  await expect.poll(async () => (await all("lc-row")).length).toBe(shown.length);
  // a tick on a row that has one: not what only the files can fix, nor one it couldn't be sure of
  // not a playlist file: asked about one at a time, it has no tick (spec 2026-10-24)
  const first = shown.find((f) => f.fixable !== false && f.unsure == null && !file(f));
  test.skip(first === undefined, "nothing here has a tick box");
  if (first === undefined) return;
  const was = first.ticked as boolean;
  const flipped = async (): Promise<boolean> =>
    ((await api("GET", "/api/library/check")).findings as Json[]).find((f) => f.id === first.id)!.ticked as boolean;
  try {
    await tapId("lc-tick", first.id as string);
    await expect.poll(flipped).toBe(!was);
    await expect.poll(async () => (await all("lc-tick")).find((e) => e.key === first.id)?.state.checked).toBe(!was);
  } finally {
    // put back whatever happened
    await api("POST", "/api/library/check/tick", { ids: [first.id], ticked: was });
  }
  await expect.poll(flipped).toBe(was);
});

// Read-only: presses nothing, only reads the headings (the overhaul, 2026-10-23).
test("the library check holds a section per kind, merges and relink inside, in the spec's order", async () => {
  const ORDER = ["merge", "no_artist", "same", "copies", "extras", "untitled", "discs", "numbers", "artist", "singer", "misfiled", "cover", "files", "unsure", "playlist", "stray", "missing", "corrections", "left"];
  const state = await api("GET", "/api/library/check");
  const o = await outside();
  // a row a fix couldn't be sure of sits under Couldn't be sure, not its kind (2026-11-27)
  const kinds = new Set((state.findings as Json[]).map((f) =>
    f.unsure != null && f.kind !== "playlist" && f.kind !== "stray" ? "unsure" : f.kind as string));
  if ((state.left as unknown[] | undefined)?.length) kinds.add("left");
  if (o.noArtist > 0) kinds.add("no_artist");
  if (o.same > 0) kinds.add("same");
  if (o.missing > 0) kinds.add("missing");
  if ((state.corrections as unknown[] | undefined)?.length) kinds.add("corrections");
  const want = ORDER.filter((k) => kinds.has(k));
  await open("library-check");
  await expect.poll(async () => (await all("lc-section")).map((e) => e.key)).toEqual(want);
  expect(await all("fold-merges-toggle")).toHaveLength(0);
  expect(await all("fold-relink-toggle")).toHaveLength(0);
  await close("library-check");
});

// Read-only (spec 2026-10-24): the intro says how many albums are trusted, as the server counts
// them. Presses nothing.
test("the intro counts trusted albums as the server does", async () => {
  const state = await api("GET", "/api/library/check");
  const trusted = Number(state.trusted ?? 0);
  const o = await outside();
  const empty = (state.findings as Json[]).length === 0 && o.noArtist + o.same + o.missing === 0;
  await open("library-check");
  const intro = async (): Promise<string> => (await all(empty ? "lc-nothing" : "lc-intro"))[0]?.text ?? "";
  if (trusted === 0) {
    await expect.poll(intro).not.toBe("");
    expect(await intro()).not.toContain("carefully tagged");
  } else {
    const said = trusted === 1 ? "1 album looks carefully tagged and is left alone." : `${trusted} albums look carefully tagged and are left alone.`;
    await expect.poll(intro).toContain(said);
  }
  await close("library-check");
});

// Ported from settings.spec (stage 8): the web wall's cases with no native counterpart, under the
// web's titles. The choice that must survive a restart is read by a second wall started for it
// (SHELF_WALL_RS_BIN, on SHELF_WALL_RS_SPARE_PORT, default 9225); album_animation is put back.
const BIN = process.env.SHELF_WALL_RS_BIN ?? "";
const SPARE = Number(process.env.SHELF_WALL_RS_SPARE_PORT ?? 9225);
test.describe("settings (the web's cases)", () => {
  /** Settings closed and opened again, as a person opens it. */
  const reopen = async (): Promise<void> => {
    const x = (await all("settings-close"))[0];
    if (x) {
      await tapOn(x);
      await expect.poll(async () => (await all("settings")).length).toBe(0);
      await wall.settled(300, 0);
    }
    for (let i = 0; i < 4 && (await all("settings")).length === 0; i++) {
      if ((await all("chrome")).length === 0) await tapOn(await one("chrome-handle"));
      await one("chrome");
      await tapOn(await one("settings-open"));
      try { await expect.poll(async () => (await all("settings")).length, { timeout: 2_000 }).toBe(1); } catch { await wall.settled(300, 0); }
    }
    await one("settings");
    await wall.settled(500, 0);
  };

  test("sections start folded, and the dry run, trial run and renderer switch are gone", async () => {
    await reopen();
    expect((await show("fold-spines-toggle")).state.expanded).toBe(false);
    expect(await all("theme-slice")).toHaveLength(0);
    await open("fold-spines");
    await show("theme-slice");
    expect((await all("renderer-css")).length + (await all("renderer-webgl")).length).toBe(0);
    await close("fold-spines");
    await open("fold-art");
    await show("art-start");
    expect((await all("art-dry-run")).length + (await all("art-start-10")).length).toBe(0);
    await close("fold-art");
  });

  test("shows no relink section when nothing is missing", async () => {
    const o = await outside();
    test.skip(o.same > 0 || o.missing > 0, "this library currently has missing albums, so the section belongs on screen");
    await reopen();
    await open("library-check");
    await expect.poll(async () => (await all("lc-section")).length + (await all("lc-nothing")).length).toBeGreaterThan(0);
    expect((await all("relink")).length + (await all("relink-missing-list")).length + (await all("fold-relink-toggle")).length).toBe(0);
    await close("library-check");
  });

  test("offers no reconnect for a healthy local source", async () => {
    const sources = (await api("GET", "/api/storage/sources")).sources as { kind: string; state: string }[];
    test.skip(!sources.some((s) => s.kind === "local" && s.state === "connected"), "no healthy local source on this server");
    await reopen();
    await open("fold-storage");
    await show("storage-state");
    expect(await all("storage-reconnect")).toHaveLength(sources.some((s) => s.kind === "smb" && s.state !== "connected") ? 1 : 0);
  });

  test("the choice survives a reload, because it belongs to the wall", async () => {
    test.skip(!BIN, "only with SHELF_WALL_RS_BIN (a second wall started to read it back)");
    const was = saved.album_animation ?? (await setting("album_animation"));
    try {
      await reopen();
      await open("fold-opening");
      if (was === "instant") {
        // chosen already: choose the turn first, so the tap below is what writes it
        await tapId("animation-swing");
        await expect.poll(() => setting("album_animation")).toBe("swing");
      }
      await tapId("animation-instant");
      await expect.poll(() => setting("album_animation")).toBe("instant");
      await close("fold-opening");
      // a wall started now, as after a restart: instant opens at once, rows and all
      const fresh = await launchWallRs(BIN, SERVER, SPARE);
      try {
        const w = fresh.wall;
        await expect.poll(async () => (await w.byTestId("spine")).filter((x) => x.key.startsWith("h1:") && x.rect[0] >= 0).length, { timeout: 15_000 }).toBeGreaterThan(2);
        await w.settled(300, 0);
        const s = (await w.byTestId("spine")).filter((x) => x.key.startsWith("h1:") && x.rect[0] >= 0).sort((a, b) => a.rect[0] - b.rect[0])[1]!;
        await w.tap(s.rect[0] + s.rect[2] / 2, s.rect[1] + s.rect[3] / 2);
        await new Promise((r) => setTimeout(r, 700));
        expect((await w.byTestId("track-row")).length, "rows at once, not after a 1.3 s turn").toBeGreaterThan(0);
      } finally {
        await fresh.stop();
      }
    } finally {
      await api("PUT", "/api/settings/album_animation", { value: was });
    }
  });
});
