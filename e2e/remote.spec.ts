import { devices as pwDevices, type Browser, type Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { PODCAST_FEED } from "./podcastFeed.js";

/** The companion as the phone reaches it. On shelf: http://shelf.local:8081. */
const COMPANION = process.env.SHELF_COMPANION_URL ?? "http://localhost:8081";

/** Pair a fresh phone-sized context through the real claim route and land on the remote. */
async function pairedPhone(browser: Browser, request: import("@playwright/test").APIRequestContext): Promise<Page> {
  const start = await request.post("/api/pairing/start");
  expect(start.ok()).toBe(true);
  const { url } = await start.json() as { url: string };
  const nonce = new URL(url).hash.slice(1);
  const ctx = await browser.newContext({ ...pwDevices["iPhone 13"], baseURL: COMPANION });
  const phone = await ctx.newPage();
  await phone.goto(`/pair#${nonce}`);
  await expect(phone.getByTestId("remote")).toBeVisible();
  return phone;
}

async function wallQueue(request: import("@playwright/test").APIRequestContext): Promise<string[]> {
  const s = await (await request.get("/api/player")).json() as { index: number; queue: { workId: string }[] };
  return s.queue.slice(Math.max(0, s.index)).map((q) => q.workId);
}

test.describe("the phone remote", () => {
  // Every test in this file pairs a fresh device through the real claim route, which leaves it
  // registered on the kiosk. Nothing resets the fixture DB between runs (same reasoning as
  // playlists.spec.ts / sheet.spec.ts), so a bare test run would pile up paired devices on
  // shelf forever. Sweep anything paired since this test started.
  let testStart = 0;
  test.beforeEach(() => { testStart = Date.now(); });
  test.afterEach(async ({ request }) => {
    const { devices } = await (await request.get("/api/pairing/devices")).json() as
      { devices: { id: string; pairedAt: number }[] };
    for (const d of devices) {
      if (d.pairedAt >= testStart) await request.delete(`/api/pairing/devices/${encodeURIComponent(d.id)}`);
    }
  });

  test("pairing lands on the remote, not the wall", async ({ browser, request }) => {
    const phone = await pairedPhone(browser, request);
    await expect(phone.getByTestId("remote-now")).toBeVisible();
    await expect(phone.getByTestId("chrome")).toHaveCount(0);
  });

  // AUDIBLE: plays music on shelf. Announce before running.
  test("an album added from the phone appears in the wall's queue", async ({ browser, request }) => {
    const phone = await pairedPhone(browser, request);
    await request.post("/api/player/queue/clear");
    await phone.getByTestId("tab-browse").click();
    await phone.getByTestId("remote-album").first().click();
    await phone.getByTestId("album-add-end").click();
    await expect.poll(() => wallQueue(request).then((q) => q.length)).toBeGreaterThan(0);
  });

  // AUDIBLE.
  test("a song found by search and played next is next on the wall", async ({ browser, request }) => {
    const phone = await pairedPhone(browser, request);
    const shelf = await (await request.get("/api/shelf")).json() as { albums: { workId: string; title: string }[] };
    await request.post("/api/player/play", { data: { workId: shelf.albums[0]!.workId, mode: "all" } });
    const album = await (await request.get(`/api/album/${encodeURIComponent(shelf.albums[1]!.workId)}`)).json() as
      { tracks: { workId: string; title: string }[] };
    const song = album.tracks[0]!;
    await phone.getByTestId("tab-browse").click();
    await phone.getByTestId("remote-search").fill(song.title);
    const row = phone.getByTestId("search-song").filter({ hasText: song.title }).first();
    await row.getByRole("button", { name: "Play next" }).click();
    await expect.poll(async () => (await wallQueue(request))[1]).toBe(song.workId);
  });

  test("reorder and remove from the phone change the wall's queue", async ({ browser, request }) => {
    const phone = await pairedPhone(browser, request);
    const shelf = await (await request.get("/api/shelf")).json() as { albums: { workId: string }[] };
    await request.post("/api/player/play", { data: { workId: shelf.albums[0]!.workId, mode: "all" } });
    await request.post("/api/player/pause");
    const before = await wallQueue(request);
    test.skip(before.length < 4, "needs an album with 4+ tracks first on the shelf");
    await phone.getByTestId("tab-queue").click();

    await phone.getByTestId("remote-queue-remove").nth(1).click();
    await expect.poll(() => wallQueue(request)).toEqual([before[0], ...before.slice(2)]);

    const after = await wallQueue(request);
    const rows = phone.getByTestId("remote-queue-row");
    const handle = rows.nth(2).getByRole("button", { name: /^Move / });
    const target = await rows.nth(1).boundingBox();
    const box = await handle.boundingBox();
    await phone.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await phone.mouse.down();
    await phone.mouse.move(box!.x + box!.width / 2, target!.y + 4, { steps: 5 });
    await phone.mouse.up();
    await expect.poll(() => wallQueue(request)).toEqual([after[0], after[2], after[1], ...after.slice(3)]);
  });

  // AUDIBLE (volume change audible if something plays).
  test("volume from the phone reaches the wall", async ({ browser, request }) => {
    const phone = await pairedPhone(browser, request);
    await phone.getByTestId("remote-volume").fill("0.3");
    await phone.getByTestId("remote-volume").dispatchEvent("pointerup");
    await expect.poll(async () => ((await (await request.get("/api/player")).json()) as { volume: number }).volume)
      .toBeCloseTo(0.3, 1);
    await request.post("/api/player/volume", { data: { level: 1 } });
  });

  test("a home-screen app with no token pairs by typing the wall's code", async ({ browser, request }) => {
    // A fresh context holds no token, as a newly installed home-screen app does: it lands on re-pair.
    const ctx = await browser.newContext({ ...pwDevices["iPhone 13"], baseURL: COMPANION });
    const phone = await ctx.newPage();
    await phone.goto("/");
    await expect(phone.getByTestId("remote-repair")).toBeVisible();
    const { code } = await (await request.post("/api/pairing/start")).json() as { code: string };
    await phone.getByTestId("remote-code").fill(`${code.slice(0, 3)} ${code.slice(3)}`);
    await phone.getByTestId("remote-code-pair").click();
    await expect(phone.getByTestId("remote-now")).toBeVisible();
    const { devices } = await (await request.get("/api/pairing/devices")).json() as { devices: { name: string; pairedAt: number }[] };
    expect(devices.sort((a, b) => b.pairedAt - a.pairedAt)[0]!.name).toBe("iPhone");
  });

  test("a revoked phone is told to scan again", async ({ browser, request }) => {
    const phone = await pairedPhone(browser, request);
    const { devices } = await (await request.get("/api/pairing/devices")).json() as { devices: { id: string; pairedAt: number }[] };
    const newest = devices.sort((a, b) => b.pairedAt - a.pairedAt)[0]!;
    await request.delete(`/api/pairing/devices/${encodeURIComponent(newest.id)}`);
    await phone.reload();
    await expect(phone.getByTestId("remote-repair")).toContainText("Scan the code on the shelf again");
  });

  test("starring an album from the phone stars it on the wall", async ({ browser, request }) => {
    const shelf = await (await request.get("/api/shelf")).json() as { albums: { workId: string; title: string }[] };
    const albumStarred = async (workId: string): Promise<boolean> =>
      ((await (await request.get(`/api/album/${encodeURIComponent(workId)}`)).json()) as { albumStarred: boolean }).albumStarred;
    const target = shelf.albums[0]!;
    const before = await albumStarred(target.workId);
    try {
      const phone = await pairedPhone(browser, request);
      await phone.getByTestId("tab-browse").click();
      await phone.getByTestId("remote-album").first().click();
      const star = phone.getByTestId("remote-album-star");
      await expect(star).toHaveAttribute("aria-pressed", String(before));
      await star.click();
      await expect.poll(() => albumStarred(target.workId)).toBe(!before);
      await expect(star).toHaveAttribute("aria-pressed", String(!before));
      await star.click();
      await expect.poll(() => albumStarred(target.workId)).toBe(before);
    } finally {
      await request.post("/api/stars", { data: { workId: target.workId, kind: "album", starred: before } });
    }
  });

  // AUDIBLE: starts an album to show the modes, then pauses it straight away.
  test("shuffle and repeat from the phone reach the wall", async ({ browser, request }) => {
    type Modes = { shuffle: boolean; repeat: "off" | "all" | "one" };
    const modes = async (): Promise<Modes> => {
      const s = await (await request.get("/api/player")).json() as Modes;
      return { shuffle: s.shuffle, repeat: s.repeat };
    };
    const before = await modes();
    const shelf = await (await request.get("/api/shelf")).json() as { albums: { workId: string }[] };
    await request.post("/api/player/play", { data: { workId: shelf.albums[0]!.workId, mode: "all" } });
    await request.post("/api/player/pause");
    await request.post("/api/player/shuffle", { data: { on: false } });
    await request.post("/api/player/repeat", { data: { mode: "off" } });
    try {
      const phone = await pairedPhone(browser, request);
      await phone.getByTestId("remote-shuffle").click();
      await expect.poll(async () => (await modes()).shuffle).toBe(true);
      await expect(phone.getByTestId("remote-shuffle")).toHaveAttribute("aria-pressed", "true");
      await phone.getByTestId("remote-shuffle").click();
      await expect.poll(async () => (await modes()).shuffle).toBe(false);

      // Repeat goes off -> all -> one -> off, as on the wall.
      for (const mode of ["all", "one", "off"] as const) {
        await phone.getByTestId("remote-repeat").click();
        await expect.poll(async () => (await modes()).repeat).toBe(mode);
      }
    } finally {
      await request.post("/api/player/shuffle", { data: { on: before.shuffle } });
      await request.post("/api/player/repeat", { data: { mode: before.repeat } });
    }
  });

  test("a playlist made, filled, renamed and deleted from the phone", async ({ browser, request }) => {
    const name = `Phone ${Date.now()}`;
    const mine = async (): Promise<{ id: number; name: string; itemCount: number }[]> =>
      ((await (await request.get("/api/playlists")).json()) as { playlists: { id: number; name: string; itemCount: number }[] })
        .playlists.filter((p) => p.name.startsWith(name));
    const phone = await pairedPhone(browser, request);
    phone.on("dialog", (d) => void d.accept()); // the delete asks first
    try {
      await phone.getByTestId("tab-browse").click();
      await phone.getByTestId("tab-playlists").click();
      await phone.getByTestId("remote-make-playlist").fill(name);
      await phone.getByTestId("remote-make-playlist").press("Enter");
      await expect.poll(async () => (await mine()).length).toBe(1);

      // Fill it with an album, through the album's "+ Playlist".
      await phone.getByTestId("tab-albums").click();
      await phone.getByTestId("remote-album").first().click();
      await phone.getByTestId("remote-album-to-playlist").click();
      await phone.getByTestId("remote-add-to-playlist").getByRole("button", { name }).click();
      await expect.poll(async () => (await mine())[0]?.itemCount ?? 0).toBeGreaterThan(0);
      const filled = (await mine())[0]!.itemCount;

      // Open it, take the first song out, rename it.
      await phone.getByRole("button", { name: /Back$/ }).first().click();
      await phone.getByTestId("tab-playlists").click();
      await phone.getByRole("button", { name: new RegExp(`^${name}`) }).click();
      await phone.getByRole("button", { name: /^Take .* out$/ }).first().click();
      await expect.poll(async () => (await mine())[0]?.itemCount).toBe(filled - 1);
      await phone.getByTestId("remote-playlist-name").fill(`${name} renamed`);
      await phone.getByTestId("remote-playlist-rename").click();
      await expect.poll(async () => (await mine())[0]?.name).toBe(`${name} renamed`);

      await phone.getByTestId("remote-playlist-delete").click();
      await expect.poll(async () => (await mine()).length).toBe(0);
    } finally {
      for (const p of await mine()) await request.delete(`/api/playlists/${p.id}`);
    }
  });

  test("a wall setting changed on the phone changes on the wall", async ({ browser, request }) => {
    const read = async (): Promise<string | undefined> =>
      ((await (await request.get("/api/settings")).json()) as Record<string, string>).rest_after;
    const before = await read();
    const to = (before ?? "2") === "5" ? "10" : "5";
    try {
      const phone = await pairedPhone(browser, request);
      await phone.getByTestId("tab-settings").click();
      await phone.getByTestId(`remote-set-rest_after-${to}`).click();
      await expect.poll(read).toBe(to);
      await expect(phone.getByTestId(`remote-set-rest_after-${to}`)).toHaveAttribute("aria-pressed", "true");
    } finally {
      await request.put("/api/settings/rest_after", { data: { value: before ?? "2" } });
    }
  });

  test("podcasts turned off and on from the phone", async ({ browser, request }) => {
    const enabled = async (): Promise<boolean> =>
      ((await (await request.get("/api/podcasts/shows")).json()) as { enabled: boolean }).enabled;
    const before = await enabled();
    try {
      const phone = await pairedPhone(browser, request);
      await phone.getByTestId("tab-settings").click();
      await phone.getByTestId(before ? "remote-podcasts-off" : "remote-podcasts-on").click();
      await expect.poll(enabled).toBe(!before);
      await phone.getByTestId(before ? "remote-podcasts-on" : "remote-podcasts-off").click();
      await expect.poll(enabled).toBe(before);
    } finally {
      await request.put("/api/podcasts/settings", { data: { enabled: before } });
    }
  });

  // Read-only: pairing or connecting a real speaker is not something a test may do in someone's house.
  test("the phone shows the wall's Bluetooth speakers", async ({ browser, request }) => {
    const bt = await (await request.get("/api/bluetooth")).json() as { available: boolean; devices: { name: string }[] };
    const phone = await pairedPhone(browser, request);
    await phone.getByTestId("tab-settings").click();
    const settings = phone.getByTestId("remote-settings");
    await expect(settings.getByRole("heading", { name: "Bluetooth speakers" })).toBeVisible();
    if (bt.available) {
      await expect(phone.getByTestId("remote-bt-scan")).toBeVisible();
      // Every speaker gets its one action button (the name shares a span with its "Paired" label).
      for (const d of bt.devices) {
        await expect(settings.getByRole("button", { name: new RegExp(`^(Connect|Disconnect|Pair) ${d.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) })).toBeVisible();
      }
    } else {
      await expect(phone.getByTestId("remote-bt-scan")).toHaveCount(0);
    }
  });

  test("the phone lists the wall's kept stations", async ({ browser, request }) => {
    const { stations } = await (await request.get("/api/radio/stations")).json() as { stations: { name: string }[] };
    test.skip(stations.length === 0, "no stations kept on this shelf");
    const phone = await pairedPhone(browser, request);
    await phone.getByTestId("tab-browse").click();
    await phone.getByTestId("tab-radio").click();
    await expect(phone.getByText(stations[0]!.name, { exact: true }).first()).toBeVisible();
  });

  test("the Podcasts tab lists shows while podcasts are on", async ({ browser, request }) => {
    const before = ((await (await request.get("/api/shelf")).json()) as { podcasts: boolean }).podcasts;
    await request.put("/api/podcasts/settings", { data: { enabled: true } });
    const { shows } = await (await request.get("/api/podcasts/shows")).json() as { shows: { id: number; feedUrl: string }[] };
    let mine: number | null = null;
    if (!shows.some((s) => s.feedUrl === PODCAST_FEED)) {
      mine = ((await (await request.post("/api/podcasts/shows", { data: { feedUrl: PODCAST_FEED } })).json()) as { id: number }).id;
    }
    try {
      const phone = await pairedPhone(browser, request);
      await phone.getByTestId("tab-browse").click();
      await phone.getByTestId("tab-podcasts").click();
      await expect(phone.getByTestId("remote-show").first()).toBeVisible();
      await phone.getByTestId("remote-show").first().locator(".r-main").click();
      await expect(phone.getByTestId("remote-episode").first()).toBeVisible();
    } finally {
      if (mine !== null) await request.delete(`/api/podcasts/shows/${mine}`);
      await request.put("/api/podcasts/settings", { data: { enabled: before } });
    }
  });
});
