import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { createConnection, createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { holdPlayer, launchWallRs, type WallElement } from "./wallRs.js";

/**
 * The harness itself: wallRs.ts, and the specs' own care for the owner's library and his ears, checked
 * against a fake wall and a fake server on 127.0.0.1 -- never a real wall, never a real server.
 * A spec under check runs in a Playwright of its own with every SHELF_ variable cleared but the
 * fakes' (so never SHELF_AUDIBLE, never a wall binary), its own $TMPDIR and its own output folder.
 * Silent, and it needs no wall: it runs whenever playwright.wall-rs.config.ts does.
 */
test.beforeEach(() => {
  test.skip(!/playwright\.wall-rs\.config/.test(test.info().config.configFile ?? ""), "the native wall's harness: only under playwright.wall-rs.config.ts");
});
test.describe.configure({ timeout: 90_000 });

type Json = Record<string, unknown>;
interface Call { method: string; path: string; body: Json | null }
interface FakeServer { url: string; calls: Call[]; close(): Promise<void> }
/** An answer to "METHOD /path?query": a body, a status number, or a function of the request's body. */
type Answer = unknown;

/**
 * A server that answers only what it is told to, and keeps every request. A GET it has no answer
 * for is a 404; anything else is answered {}.
 */
const fakeServer = async (answers: Record<string, Answer>): Promise<FakeServer> => {
  const calls: Call[] = [];
  const srv = createHttpServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => { raw += c; });
    req.on("end", () => {
      const body = raw ? (JSON.parse(raw) as Json) : null;
      calls.push({ method: req.method ?? "", path: req.url ?? "", body });
      const key = `${req.method} ${req.url}`;
      const a = key in answers ? answers[key] : req.method === "GET" ? 404 : {};
      const v = typeof a === "function" ? (a as (b: Json | null) => unknown)(body) : a;
      res.writeHead(typeof v === "number" ? v : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(typeof v === "number" ? { error: `the fake answers ${v}` } : v));
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`,
    calls,
    close: () => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); }),
  };
};

interface FakeWall { port: number; taps: string[]; close(): Promise<void> }
/**
 * A still wall on the test port's protocol: `shelves`' spines (key and title) on the shelf in
 * view, a tab per shelf down the right. A tap on a tab changes shelf; every tap keeps the test ids
 * under it. Nothing it is asked to do reaches a server.
 */
const fakeWall = async (shelves: Record<string, { key: string; text: string }[]>): Promise<FakeWall> => {
  const kinds = Object.keys(shelves);
  let shelf = kinds[0]!;
  const taps: string[] = [];
  const el = (testid: string, key: string, rect: [number, number, number, number], text = "", state: Json = {}): WallElement => ({ testid, key, rect, text, state });
  const tree = (): WallElement[] => [
    el("shelves", "", [0, 0, 1600, 720], "", { shelf }),
    ...kinds.map((k, i) => el(`shelf-tab-${k}`, k, [1540, 100 + i * 60, 40, 40], "", { active: k === shelf })),
    ...shelves[shelf]!.map((s, i) => el("spine", s.key, [20 + i * 70, 22, 64, 676], s.text)),
  ];
  const srv = createNetServer((sock) => {
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("error", () => undefined);
    sock.on("data", (chunk: string) => {
      buf += chunk;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const q = JSON.parse(buf.slice(0, i)) as Json;
        buf = buf.slice(i + 1);
        let reply: Json = { ok: true };
        if (q.cmd === "tree") reply = { elements: tree() };
        else if (q.cmd === "stats") reply = { frames: 1, p90: 0, over25: 0, rssMB: null, inFlight: 0, queued: 0, animating: [], wakeInMs: null };
        else if (q.cmd === "tap") {
          const x = Number(q.x), y = Number(q.y);
          const hit = tree().filter((e) => x >= e.rect[0] && x <= e.rect[0] + e.rect[2] && y >= e.rect[1] && y <= e.rect[1] + e.rect[3]);
          taps.push(...hit.map((e) => e.testid));
          const tab = hit.find((e) => e.testid.startsWith("shelf-tab-"));
          if (tab) shelf = tab.key;
        }
        sock.write(`${JSON.stringify({ id: q.id, ...reply })}\n`);
      }
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return {
    port: (srv.address() as AddressInfo).port,
    taps,
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
};

/** The e2e workspace, where the wall config lives (the specs moved here 2026-10-25). */
const WEB = fileURLToPath(new URL(".", import.meta.url));
const CLI = createRequire(import.meta.url).resolve("@playwright/test/cli");
/** A folder of the harness's own, as the spec under check's $TMPDIR. */
const scratch = (): string => mkdtempSync(join(tmpdir(), "shelf-wall-rs-harness-"));
interface Ran { title: string; status: string; said: string }
/**
 * The cases of `file` whose titles match `grep`, run in a Playwright of their own against the
 * fakes, with `tmp` as their $TMPDIR; what became of each, and what it said (its stderr, the
 * spec's beforeAll's with the first case's).
 */
const runSpec = async (file: string, grep: string | null, fakes: { wall: FakeWall; server: FakeServer }, tmp: string): Promise<Ran[]> => {
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SHELF_|TEST_|PW_|PLAYWRIGHT_)/.test(k)));
  Object.assign(env, {
    SHELF_WALL_RS_PORT: String(fakes.wall.port), SHELF_SERVER: fakes.server.url, TMPDIR: tmp,
    PLAYWRIGHT_JSON_OUTPUT_NAME: join(tmp, "report.json"), FORCE_COLOR: "0",
  });
  const args = [CLI, "test", "-c", "playwright.wall-rs.config.ts", file, "--reporter=json", "--output", join(tmp, "results"), ...(grep ? ["--grep", grep] : [])];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: WEB, env, stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", () => resolve());
  });
  interface Suite { specs?: { title: string; tests: { results: { status: string; stderr?: { text?: string }[] }[] }[] }[]; suites?: Suite[] }
  const report = JSON.parse(readFileSync(join(tmp, "report.json"), "utf8")) as Suite & { errors: { message: string }[] };
  expect(report.errors.map((e) => e.message), `${file} loads`).toEqual([]);
  const ran: Ran[] = [];
  const walk = (s: Suite): void => {
    for (const sp of s.specs ?? []) {
      const last = sp.tests[0]?.results.at(-1);
      ran.push({ title: sp.title, status: last?.status ?? "skipped", said: (last?.stderr ?? []).map((c) => c.text ?? "").join("") });
    }
    for (const c of s.suites ?? []) walk(c);
  };
  walk(report);
  return ran;
};
/** A server with no playlists and no stations kept: nothing for a spec's first sweep to take. */
const NOTHING_KEPT = { "GET /api/playlists": { playlists: [] }, "GET /api/radio/stations": { stations: [] } };
/** Fakes for one check, closed (and its $TMPDIR removed) after it whatever happens. The server
 *  has no playlists and no stations unless `answers` says otherwise. */
const withFakes = async (answers: Record<string, Answer>, shelves: Record<string, { key: string; text: string }[]>, check: (f: { wall: FakeWall; server: FakeServer; tmp: string }) => Promise<void>): Promise<void> => {
  const server = await fakeServer({ ...NOTHING_KEPT, ...answers });
  const wall = await fakeWall(shelves);
  const tmp = scratch();
  try {
    await check({ wall, server, tmp });
  } finally {
    await wall.close();
    await server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
};

/** A request that makes the player play (or move on to the next thing, playing). */
const PLAYS = ["play", "play-playlist", "play-station", "play-episode", "resume", "next", "previous", "surprise"].map((p) => `/api/player/${p}`);
const plays = (calls: Call[]): string[] => calls.filter((c) => c.method === "POST" && PLAYS.includes(c.path)).map((c) => `${c.path} ${JSON.stringify(c.body)}`);
const ALBUMS = { albums: Array.from({ length: 8 }, (_, i) => ({ key: `h1:a${i}`, text: `Album ${i}` })), playlists: [], radio: [] };

test.describe("the specs that play", () => {
  // Stage 8 final review C25: the player spec gated only its newest cases on SHELF_AUDIBLE, so a
  // run of every wall-rs spec with the port set played music on the owner's destination.
  test("the player spec plays nothing without SHELF_AUDIBLE", async () => {
    await withFakes({
      "GET /api/player": { status: "paused", positionS: 12, volume: 1, current: { workId: "h1:t1", albumWorkId: "h1:a1" }, queue: [] },
      "GET /api/destinations": { selected: "browser", destinations: [{ id: "browser", name: "This screen", available: true }] },
    }, ALBUMS, async ({ wall, server, tmp }) => {
      const ran = await runSpec("wall-rs-player.spec.ts", null, { wall, server }, tmp);
      expect(ran.length, "the spec's cases").toBeGreaterThan(10);
      expect(plays(server.calls), "asked the player to play").toEqual([]);
      expect(ran.filter((r) => r.status !== "skipped").map((r) => `${r.title}: ${r.status}`), "cases that ran").toEqual([]);
    });
  });
});

/** What a run did to stars: "+id" starred, "-id" unstarred, in order. */
const starring = (calls: Call[]): string[] => calls.filter((c) => c.method === "POST" && c.path === "/api/stars").map((c) => `${c.body?.starred ? "+" : "-"}${String(c.body?.workId)}`);

test.describe("the specs that change the owner's library", () => {
  /** The owner's favourites for the bookends case: h1:a0 starred as an album, no song starred. */
  const ONE_STARRED = {
    "GET /api/shelves/playlists": { items: [{ id: "bookend:albums" }, { id: "h1:a0" }] },
    "GET /api/favourites/songs": { songs: [] },
    "GET /api/shelves/albums": { items: [{ id: "h1:a0", unavailable: false, starred: true }, { id: "h1:a1", unavailable: false, starred: false }] },
    "GET /api/album/h1%3Aa0": { tracks: [{ workId: "h1:a0:t1", starred: false }] },
    "GET /api/album/h1%3Aa1": { tracks: [{ workId: "h1:a1:t1", starred: false }] },
  };
  const ONE_STARRED_SHELVES = { ...ALBUMS, playlists: [{ key: "favourites:", text: "Starred songs" }, { key: "h1:a0", text: "Album 0" }] };

  // Stage 8 final review C22: with albums starred and no song starred there is no bookend:songs,
  // and the case took the owner's starred album for one of its own -- and unstarred it after.
  test("the bookends case stars and unstars only an album nobody had starred", async () => {
    await withFakes(ONE_STARRED, ONE_STARRED_SHELVES, async ({ wall, server, tmp }) => {
      const ran = await runSpec("wall-rs-shelves.spec.ts", "bookends never become spines", { wall, server }, tmp);
      expect(ran.map((r) => r.status)).toEqual(["passed"]);
      expect(starring(server.calls)).toEqual(["+h1:a1", "+h1:a1:t1", "-h1:a1", "-h1:a1:t1"]);
      expect(existsSync(join(tmp, "shelf-wall-rs-stars-made.json")), "the record of the stars, once undone").toBe(false);
    });
  });

  // Stage 8 final review C30: a run killed mid-case (its afterEach never ran) left its playlist,
  // its station and its stars on the owner's walls, and no later run took them away.
  const leftovers = {
    "GET /api/playlists": { playlists: [{ id: 41, name: "e2e-wall-rs-1761000000000" }, { id: 42, name: "Sunday morning" }, { id: 43, name: "e2e-panel-1761000000000" }] },
    "GET /api/radio/stations": { stations: [{ id: 7, name: "e2e-wall-rs Station One" }, { id: 8, name: "BBC Radio 6 Music" }] },
  };
  const deleted = (calls: Call[]): string[] => calls.filter((c) => c.method === "DELETE").map((c) => c.path);

  test("the shelves spec first takes away what an interrupted run of it left", async () => {
    await withFakes(leftovers, ALBUMS, async ({ wall, server, tmp }) => {
      writeFileSync(join(tmp, "shelf-wall-rs-stars-made.json"), JSON.stringify({ [server.url]: { album: "h1:a3", song: "h1:a3:t2" } }));
      const ran = await runSpec("wall-rs-shelves.spec.ts", "is one of the shelves, even with nothing on it", { wall, server }, tmp);
      expect(ran.map((r) => r.status)).toEqual(["passed"]);
      expect(deleted(server.calls)).toEqual(["/api/playlists/41", "/api/radio/stations/7"]);
      expect(starring(server.calls)).toEqual(["-h1:a3", "-h1:a3:t2"]);
      expect(existsSync(join(tmp, "shelf-wall-rs-stars-made.json")), "the record of them, once they are gone").toBe(false);
    });
  });

  // C30's fix, reviewed: an h1 id is the same on every server over the same library, so the stars
  // a killed run made on a scratch server were undone on shelf by the next run there --
  // unstarring an album the owner had starred himself.
  test("the shelves spec undoes a killed run's stars only on the server it made them on", async () => {
    let refuse = true; // the unstar fails, so the record stays as a killed run's would
    const scratchServer = await fakeServer({ ...NOTHING_KEPT, ...ONE_STARRED, "POST /api/stars": (b: Json | null) => (refuse && b?.starred === false ? 500 : {}) });
    try {
      await withFakes({}, ONE_STARRED_SHELVES, async ({ wall, server, tmp }) => {
        await runSpec("wall-rs-shelves.spec.ts", "bookends never become spines", { wall, server: scratchServer }, tmp);
        expect(starring(scratchServer.calls), "starred, and the undo refused").toEqual(["+h1:a1", "+h1:a1:t1", "-h1:a1"]);
        const elsewhere = await runSpec("wall-rs-shelves.spec.ts", "is one of the shelves, even with nothing on it", { wall, server }, tmp);
        expect(elsewhere.map((r) => r.status)).toEqual(["passed"]);
        expect(starring(server.calls), "stars undone on a server they were never made on").toEqual([]);
        expect(elsewhere[0]!.said, "says whose stars it left").toContain(scratchServer.url);
        refuse = false;
        await runSpec("wall-rs-shelves.spec.ts", "is one of the shelves, even with nothing on it", { wall, server: scratchServer }, tmp);
        expect(starring(scratchServer.calls).slice(3), "undone on their own server").toEqual(["-h1:a1", "-h1:a1:t1"]);
        expect(existsSync(join(tmp, "shelf-wall-rs-stars-made.json")), "the record, once they are undone").toBe(false);
      });
    } finally {
      await scratchServer.close();
    }
  });

  test("the open spec first takes away a playlist an interrupted run of it left", async () => {
    await withFakes(leftovers, ALBUMS, async ({ wall, server, tmp }) => {
      // a case that skips on a 1600 px wall: the spec's beforeAll is what is checked
      await runSpec("wall-rs-open.spec.ts", "expands in place, leaving the rest of the shelf on screen", { wall, server }, tmp);
      expect(deleted(server.calls)).toEqual(["/api/playlists/41"]);
    });
  });
});

test.describe("cases that would prove nothing", () => {
  // Stage 8 final review C28: with podcasts already off, switching them off changed nothing, and
  // with no show "the show is kept" compared two empty lists; the case passed whatever the wall did.
  for (const [was, shows, then] of [[false, [{ id: 5 }], "skipped"], [true, [], "skipped"], [true, [{ id: 5 }], "passed"]] as const) {
    test(`"switched off, the shelf and 🎙️ disappear" with podcasts ${was ? "on" : "off"} and ${shows.length} shows: ${then}`, async () => {
      await withFakes({
        "GET /api/shelf?albums=none": { podcasts: was },
        "GET /api/podcasts/shows": { shows },
      }, ALBUMS, async ({ wall, server, tmp }) => {
        const ran = await runSpec("wall-rs-shelves.spec.ts", "switched off, the shelf", { wall, server }, tmp);
        expect(ran.map((r) => r.status)).toEqual([then]);
      });
    });
  }
});

/**
 * A player as the server keeps it, enough for holdPlayer: what is on it, where, how loud and
 * where it plays. Playing something puts it on (a track only if `missing` does not hold it);
 * `refuse` answers those requests 409.
 */
const fakePlayer = (was: { status: string; positionS: number; volume: number; current: Json | null; destination: string | null }, opts: { missing?: string[]; refuse?: string[] } = {}): Record<string, Answer> => {
  let p: Json = { status: was.status, positionS: was.positionS, volume: was.volume, current: was.current, queue: was.current ? [was.current] : [] };
  const on = (workId: string): Json => { p = { ...p, status: "playing", positionS: 0, current: { workId }, queue: [{ workId }] }; return p; };
  const answers: Record<string, Answer> = {
    "GET /api/player": () => p,
    "GET /api/destinations": { selected: was.destination, destinations: [] },
    "POST /api/player/play": (b: Json | null) => (opts.missing?.includes(String(b?.workId)) ? p : on(String(b?.workId))),
    "POST /api/player/play-station": (b: Json | null) => on(`station:${String(b?.stationId)}`),
    "POST /api/player/play-episode": (b: Json | null) => on(`episode:${String(b?.episodeId)}`),
    "POST /api/player/pause": () => (p = { ...p, status: "paused" }),
    "POST /api/player/stop": () => (p = { ...p, status: "stopped", positionS: 0 }),
    "POST /api/player/seek": (b: Json | null) => (p = { ...p, positionS: b?.positionS }),
    "POST /api/player/queue/clear": () => (p = { ...p, status: "stopped", current: null, queue: [] }),
  };
  for (const r of opts.refuse ?? []) answers[r] = 409;
  return answers;
};
/** What was asked of the server, reads left out. */
const asked = (calls: Call[]): string[] => calls.filter((c) => c.method !== "GET").map((c) => `${c.path}${c.body ? ` ${JSON.stringify(c.body)}` : ""}`);

// Stage 8 final review C23: restore() put back only a library track (a station or an episode came
// back as the test's album, sought to the station's running time), and passed when it failed.
test.describe("holdPlayer", () => {
  const was = { status: "paused", positionS: 5400, volume: 0.4, destination: "sonos:kitchen" };
  /** Held, the test's own album played (as a case that plays leaves it), then put back: what
   *  restore() asked, and why it failed if it did. */
  const holdAndRestore = async (answers: Record<string, Answer>): Promise<{ asked: string[]; failed: string | null }> => {
    const server = await fakeServer(answers);
    try {
      const held = await holdPlayer(server.url);
      await fetch(`${server.url}/api/player/play`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workId: "h1:test-album", mode: "all" }) });
      server.calls.length = 0;
      const failed = await held.restore().then(() => null, (e: Error) => e.message);
      return { asked: asked(server.calls), failed };
    } finally {
      await server.close();
    }
  };

  test("puts back a track, at its place, paused", async () => {
    const r = await holdAndRestore(fakePlayer({ ...was, positionS: 61, current: { workId: "h1:t1" } }));
    expect(r).toEqual({ failed: null, asked: [
      "/api/player/pause", '/api/player/destination {"id":"sonos:kitchen"}', '/api/player/play {"workId":"h1:t1","mode":"track"}',
      "/api/player/pause", '/api/player/seek {"positionS":61}', '/api/player/volume {"level":0.4}',
    ] });
  });

  test("puts back a station, which has no place to seek to", async () => {
    const r = await holdAndRestore(fakePlayer({ ...was, current: { workId: "station:3" } }));
    expect(r).toEqual({ failed: null, asked: [
      "/api/player/pause", '/api/player/destination {"id":"sonos:kitchen"}', '/api/player/play-station {"stationId":3}',
      "/api/player/pause", '/api/player/volume {"level":0.4}',
    ] });
  });

  test("puts back an episode, at its place", async () => {
    const r = await holdAndRestore(fakePlayer({ ...was, positionS: 600, current: { workId: "episode:9" } }));
    expect(r).toEqual({ failed: null, asked: [
      "/api/player/pause", '/api/player/destination {"id":"sonos:kitchen"}', '/api/player/play-episode {"episodeId":9}',
      "/api/player/pause", '/api/player/seek {"positionS":600}', '/api/player/volume {"level":0.4}',
    ] });
  });

  test("puts back a stopped player stopped", async () => {
    const r = await holdAndRestore(fakePlayer({ ...was, status: "stopped", positionS: 0, current: { workId: "h1:t1" } }));
    expect(r).toEqual({ failed: null, asked: [
      "/api/player/pause", '/api/player/destination {"id":"sonos:kitchen"}', '/api/player/play {"workId":"h1:t1","mode":"track"}',
      "/api/player/stop", '/api/player/volume {"level":0.4}',
    ] });
  });

  test("leaves nothing loaded when nothing was", async () => {
    const r = await holdAndRestore(fakePlayer({ ...was, status: "stopped", positionS: 0, current: null }));
    expect(r).toEqual({ failed: null, asked: [
      "/api/player/pause", '/api/player/destination {"id":"sonos:kitchen"}', "/api/player/queue/clear", '/api/player/volume {"level":0.4}',
    ] });
  });

  test("fails when a put-back fails, having tried the rest", async () => {
    // the speaker refused (409), and the owner's track gone from the library: the album the test played
    // stays on, so nothing seeks it to his place
    const r = await holdAndRestore(fakePlayer({ ...was, positionS: 61, current: { workId: "h1:gone" } }, { missing: ["h1:gone"], refuse: ["POST /api/player/destination"] }));
    expect(r.failed).toMatch(/destination: 409/);
    expect(r.failed).toMatch(/h1:gone/);
    expect(r.asked).toEqual([
      "/api/player/pause", '/api/player/destination {"id":"sonos:kitchen"}', '/api/player/play {"workId":"h1:gone","mode":"track"}',
      "/api/player/pause", '/api/player/volume {"level":0.4}',
    ]);
  });
});

/** Whether anything answers on 127.0.0.1:`port`. */
const answers = (port: number): Promise<boolean> => new Promise((resolve) => {
  const s = createConnection({ host: "127.0.0.1", port }, () => { s.destroy(); resolve(true); });
  s.once("error", () => resolve(false));
});
/** A port nothing listens on just now. */
const freePort = async (): Promise<number> => {
  const s = createNetServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
};
/**
 * A wall binary that is only a test port: it answers every request with nothing, and writes its
 * pid to $FAKE_WALL_PID when that is set.
 */
const fakeWallBin = (dir: string): string => {
  const bin = join(dir, "fake-wall.cjs");
  writeFileSync(bin, `#!${process.execPath}
const a = process.argv.slice(2);
const port = Number(a[a.indexOf("--automation-port") + 1]);
if (process.env.FAKE_WALL_PID) require("node:fs").writeFileSync(process.env.FAKE_WALL_PID, String(process.pid));
require("node:net").createServer((s) => {
  let b = "";
  s.setEncoding("utf8");
  s.on("error", () => {});
  s.on("data", (c) => {
    b += c;
    for (let i = b.indexOf("\\n"); i >= 0; i = b.indexOf("\\n")) {
      const q = JSON.parse(b.slice(0, i));
      b = b.slice(i + 1);
      s.write(JSON.stringify({ id: q.id, ok: true, elements: [] }) + "\\n");
    }
  });
}).listen(port, "127.0.0.1");
`, { mode: 0o755 });
  return bin;
};

// Stage 8 final review C24: launchWallRs connected to whatever answered on the spare port (a wall
// an earlier run left there), and a wall a timed-out case never stopped outlived the run.
test.describe("launchWallRs", () => {
  test("starts a wall on a free port, and stops it", async () => {
    const dir = scratch();
    const port = await freePort();
    try {
      const w = await launchWallRs(fakeWallBin(dir), "http://127.0.0.1:1", port);
      expect(await w.wall.tree()).toEqual([]);
      await w.stop();
      expect(await answers(port), "gone").toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("will not drive a wall it did not start", async () => {
    const dir = scratch();
    const left = createNetServer((s) => s.on("error", () => undefined));
    await new Promise<void>((r) => left.listen(0, "127.0.0.1", r));
    const port = (left.address() as AddressInfo).port;
    process.env.FAKE_WALL_PID = join(dir, "pid");
    try {
      const why = await launchWallRs(fakeWallBin(dir), "http://127.0.0.1:1", port).then(async (w) => { await w.stop(); return null; }, (e: Error) => e.message);
      expect(why, "refused").toMatch(new RegExp(`${port}.*already answers`));
      expect(existsSync(join(dir, "pid")), "no wall started").toBe(false);
    } finally {
      delete process.env.FAKE_WALL_PID;
      await new Promise<void>((r) => left.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a wall a case never stopped goes with the process that started it", async () => {
    const dir = scratch();
    const port = await freePort();
    const script = join(dir, "leave-it.mjs");
    // a worker going after a case that timed out inside its try: its finally (stop()) never ran
    writeFileSync(script, `import { launchWallRs } from ${JSON.stringify(new URL("./wallRs.ts", import.meta.url).href)};
await launchWallRs(process.argv[2], "http://127.0.0.1:1", Number(process.argv[3]));
process.exit(0);
`);
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        const child = spawn(process.execPath, [script, fakeWallBin(dir), String(port)], { env: { ...process.env, FAKE_WALL_PID: join(dir, "pid") }, stdio: "ignore" });
        child.once("error", reject);
        child.once("exit", resolve);
      });
      expect(code, "the wall was started").toBe(0);
      expect(existsSync(join(dir, "pid"))).toBe(true);
      await expect.poll(() => answers(port), { message: "the wall left on the port", timeout: 3_000 }).toBe(false);
    } finally {
      try { process.kill(Number(readFileSync(join(dir, "pid"), "utf8")), "SIGKILL"); } catch { /* gone */ }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
