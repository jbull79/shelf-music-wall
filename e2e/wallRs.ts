import { spawn, type ChildProcess } from "node:child_process";
import { createConnection, type Socket } from "node:net";

/**
 * The native wall's dev-only test port (packages/wall-rs/src/automation.rs): newline-delimited
 * JSON on 127.0.0.1, one reply per request. On shelf, reach it through `ssh -L 9223:127.0.0.1:9223`.
 */
export interface WallElement {
  testid: string;
  key: string;
  rect: [number, number, number, number];
  text: string;
  state: Record<string, unknown>;
}

export interface WallStats {
  frames: number; p90: number; over25: number; rssMB: number | null; inFlight: number; queued: number;
  /** Why the last frame asked for another (anim.rs Why): empty on a still wall. */
  animating?: string[];
  /** When the wall's next timed wake is due (the chrome hiding, a retry), ms; null when none. */
  wakeInMs?: number | null;
}

/** Animations that run as long as they are on screen, at no more than 30 frames a second. */
export const LOOPING = ["Marquee", "Eq", "Shimmer", "Pulse"];
/** Only looping animations, at their own pace: as still as a wall with one on screen gets. */
export const onlyLooping = (s: WallStats): boolean => (s.animating ?? []).length > 0 && (s.animating ?? []).every((w) => LOOPING.includes(w));

export interface WallRs {
  tree(): Promise<WallElement[]>;
  byTestId(id: string): Promise<WallElement[]>;
  tap(x: number, y: number): Promise<void>;
  /** A finger along these points, ~16 ms apart, held still before it lifts (so it does not coast). */
  touchPath(points: { x: number; y: number }[]): Promise<void>;
  /** One finger event: down, a move, or up (a finger held still between calls). */
  touch(phase: "down" | "move" | "up", x: number, y: number): Promise<void>;
  /** A mouse wheel turned by `dy` (negative: the page goes down). */
  wheel(dy: number): Promise<void>;
  /** As touchPath, but lifted while moving: a flick. */
  flick(points: { x: number; y: number }[]): Promise<void>;
  stats(): Promise<WallStats>;
  /** Fetch every shelf again (after a setting changed); resolves once they are on screen. */
  refresh(): Promise<void>;
  /** A finger down the A–Z rail through these heights, then lifted. */
  scrub(ys: number[]): Promise<void>;
  /** A key pressed on the wall: "Escape" anywhere; an arrow, "Home" or "End" as the keyboard's
   *  (Settings' slider, else ↑/↓ between shelves); "Backspace" and "Enter" in the focused field. */
  key(key: string): Promise<void>;
  /** Text typed into the focused field, as a real keyboard types it. */
  type(text: string): Promise<void>;
  /** Save the next frame as a PNG at `path` on the wall's own machine (shelf, through a tunnel). */
  shot(path: string): Promise<void>;
  /** Rest now, until the next touch (Settings > Rest screen's "Show it now"); `asPlaying`: as if the paused
   *  track were playing, for the meters without sound. */
  restNow(asPlaying?: boolean): Promise<void>;
  /** One meter frame, as the server's feed sends it. */
  meter(left: number, right: number, bands: number[]): Promise<void>;
  /** Until no picture is loading and no frame has been drawn for `quietMs` (or only looping
   *  animations, a marquee or the EQ bars, are drawing). */
  /** Still for `quietMs`, nothing loading, and no timed wake due within `clearMs`. */
  settled(quietMs?: number, clearMs?: number): Promise<WallStats>;
  close(): void;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function connectWallRs(port: number): Promise<WallRs> {
  const sock: Socket = await new Promise((resolve, reject) => {
    const s = createConnection({ host: "127.0.0.1", port }, () => resolve(s));
    s.once("error", reject);
  });
  sock.setEncoding("utf8");
  let buf = "";
  let next = 1;
  let gone: Error | null = null;
  const waiting = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  const failAll = (e: Error): void => {
    gone = e;
    for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(e); }
    waiting.clear();
  };
  sock.on("error", (e) => failAll(new Error(`wall test port: ${e.message}`)));
  sock.on("close", () => failAll(new Error("wall test port closed (did the wall restart?)")));
  sock.on("data", (chunk: string) => {
    buf += chunk;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let v: Record<string, unknown>;
      try { v = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
      const w = waiting.get(v.id as number);
      if (!w) continue; // a reply to a request that already timed out
      waiting.delete(v.id as number);
      clearTimeout(w.timer);
      if (v.error) w.reject(new Error(String(v.error))); else w.resolve(v);
    }
  });
  const ask = (cmd: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      if (gone) { reject(gone); return; }
      const id = next++;
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`wall test port: no answer to ${String(cmd.cmd)}`)); }, cmd.cmd === "refresh" ? 30_000 : 3_000);
      waiting.set(id, { resolve, reject, timer });
      sock.write(`${JSON.stringify({ id, ...cmd })}\n`);
    });
  const path = async (points: { x: number; y: number }[], holdMs: number): Promise<void> => {
    const [first, ...rest] = points;
    if (!first) return;
    await ask({ cmd: "touch", phase: "down", ...first });
    for (const p of rest) { await sleep(16); await ask({ cmd: "touch", phase: "move", ...p }); }
    await sleep(holdMs);
    const last = points[points.length - 1]!;
    await ask({ cmd: "touch", phase: "up", ...last });
  };
  const tree = async (): Promise<WallElement[]> => (await ask({ cmd: "tree" })).elements as WallElement[];
  return {
    tree,
    byTestId: async (id) => (await tree()).filter((e) => e.testid === id),
    tap: async (x, y) => { await ask({ cmd: "tap", x, y }); },
    touch: async (phase, x, y) => { await ask({ cmd: "touch", phase, x, y }); },
    wheel: async (dy) => { await ask({ cmd: "wheel", dx: 0, dy }); },
    touchPath: (points) => path(points, 120),
    flick: (points) => path(points, 0),
    stats: async () => (await ask({ cmd: "stats" })) as unknown as WallStats,
    refresh: async () => { await ask({ cmd: "refresh" }); },
    scrub: async (ys) => { await ask({ cmd: "scrub", ys }); },
    shot: async (p) => { await ask({ cmd: "shot", path: p }); },
    key: async (k) => { await ask({ cmd: "key", key: k }); },
    restNow: async (asPlaying = false) => { await ask({ cmd: "rest-now", playing: asPlaying }); },
    meter: async (left, right, bands) => { await ask({ cmd: "meter", left, right, bands }); },
    type: async (text) => { await ask({ cmd: "type", text }); },
    settled: async (quietMs = 500, clearMs = 2500) => {
      const until = Date.now() + 60_000;
      let last = (await ask({ cmd: "stats" })) as unknown as WallStats;
      for (;;) {
        await sleep(quietMs);
        const now = (await ask({ cmd: "stats" })) as unknown as WallStats;
        const wakeSoon = now.wakeInMs != null && now.wakeInMs <= clearMs;
        if (now.inFlight === 0 && now.queued === 0 && !wakeSoon && (now.frames === last.frames || onlyLooping(now))) return now;
        if (Date.now() > until) throw new Error(`the wall never settled: ${JSON.stringify(now)}`);
        last = now;
      }
    },
    close: () => sock.destroy(),
  };
}

/** A second native wall a spec starts and stops itself (the start-up splash, a scratch server). */
export interface LaunchedWall {
  wall: WallRs;
  /** When the process was started (Date.now()). */
  startedAt: number;
  /** Close the connection and the wall, and wait for it to go. */
  stop(): Promise<void>;
}

/**
 * Walls started here and not yet gone. A case that times out inside its try never reaches the
 * finally that stops its wall, and the worker then exits: they go with it, so none is left
 * running on the machine, heartbeating the server (final review C24).
 */
const launched = new Set<ChildProcess>();
process.on("exit", () => { for (const c of launched) c.kill(); });

/**
 * Start the wall at `bin` (SHELF_WALL_RS_BIN) against `server`, with its test port on `port` and a
 * window of `window`, and connect as soon as the port answers. Only on the machine running the
 * spec: never the Pi's own wall. Refuses a port something already answers on (a wall an earlier
 * run left there), rather than drive a wall that is not the fresh one asked for.
 */
export async function launchWallRs(bin: string, server: string, port: number, window = "1600x720"): Promise<LaunchedWall> {
  const taken = await new Promise<boolean>((resolve) => {
    const s = createConnection({ host: "127.0.0.1", port }, () => { s.destroy(); resolve(true); });
    s.once("error", () => resolve(false));
  });
  if (taken) throw new Error(`port ${port} already answers: a wall an earlier run left there? (stop it: pkill -f "automation-port ${port}")`);
  const startedAt = Date.now();
  const child = spawn(bin, ["--server", server, "--automation-port", String(port), "--window", window], { stdio: "ignore" });
  launched.add(child);
  let exited = false;
  const gone = new Promise<void>((r) => child.once("exit", () => { exited = true; launched.delete(child); r(); }));
  let wall: WallRs | null = null;
  for (let i = 0; i < 400 && !wall && !exited; i++) {
    try { wall = await connectWallRs(port); } catch { await sleep(25); }
  }
  if (!wall) {
    child.kill();
    throw new Error(`the wall at ${bin} never opened its test port ${port}`);
  }
  const w = wall;
  return {
    wall: w,
    startedAt,
    stop: async () => {
      w.close();
      if (!exited) child.kill();
      await Promise.race([gone, sleep(5_000)]);
      if (!exited) { child.kill("SIGKILL"); await gone; }
    },
  };
}

/** The number after `prefix` in a player work id (`station:3`, `episode:9`), else null. */
const idAfter = (prefix: string, workId: string): number | null => {
  if (!workId.startsWith(prefix)) return null;
  const n = Number(workId.slice(prefix.length));
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * The player as it is, for a case that plays: `restore()` silences it and puts back what was on it
 * (a track, a station or an episode, at its place; nothing, when nothing was), the volume and the
 * destination, paused (stopped, if it was) -- in a `finally`, so a failed assertion never leaves
 * the house speaker playing (stage 8 Review B). The queue is not put back: it is the one thing.
 * Every step is tried; any that fails fails restore() after, so a case that could not put the
 * player back never passes (final review C23). Only something back on the player is sought to
 * its place: a seek on the test's own track could run it off its end and on to the next.
 */
export async function holdPlayer(server: string): Promise<{ restore: () => Promise<void> }> {
  const get = async (path: string): Promise<Record<string, unknown>> => {
    const r = await fetch(`${server}${path}`);
    if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
    return (await r.json()) as Record<string, unknown>;
  };
  const p = await get("/api/player");
  const d = await get("/api/destinations");
  const current = p.current as Record<string, unknown> | null;
  const saved = {
    workId: current ? String(current.workId) : null, status: String(p.status), positionS: Number(p.positionS ?? 0),
    volume: Number(p.volume ?? 1), destination: (d.selected as string | null) ?? null,
  };
  return {
    restore: async () => {
      const failed: string[] = [];
      const post = async (path: string, body?: unknown): Promise<void> => {
        try {
          const init: RequestInit = { method: "POST" };
          if (body !== undefined) { init.headers = { "content-type": "application/json" }; init.body = JSON.stringify(body); }
          const r = await fetch(`${server}${path}`, init);
          if (!r.ok) failed.push(`${path}: ${r.status}`);
        } catch (e) {
          failed.push(`${path}: ${(e as Error).message}`);
        }
      };
      await post("/api/player/pause");
      if (saved.destination) await post("/api/player/destination", { id: saved.destination });
      if (saved.workId === null) {
        await post("/api/player/queue/clear");
      } else {
        const station = idAfter("station:", saved.workId);
        const episode = idAfter("episode:", saved.workId);
        if (station !== null) await post("/api/player/play-station", { stationId: station });
        else if (episode !== null) await post("/api/player/play-episode", { episodeId: episode });
        else await post("/api/player/play", { workId: saved.workId, mode: "track" });
        await post(saved.status === "stopped" ? "/api/player/stop" : "/api/player/pause");
        const now = await get("/api/player").then((q) => (q.current as Record<string, unknown> | null)?.workId ?? null, (e: Error) => e.message);
        if (now !== saved.workId) failed.push(`${saved.workId} is not back on the player (it has ${String(now)})`);
        // a station has no place to seek to, and a stopped player is at the start
        else if (station === null && saved.status !== "stopped") await post("/api/player/seek", { positionS: saved.positionS });
      }
      await post("/api/player/volume", { level: saved.volume });
      if (failed.length) throw new Error(`the player was not put back: ${failed.join("; ")}`);
    },
  };
}


/**
 * The specs open things as they always opened, contents shown: The owner's wall may be on Cover only
 * (Settings > Show contents when opened, 2026-10-27). Pins it on `server`, and returns what puts the
 * wall's own choice back -- call it in the spec's afterAll.
 */
export async function pinContentsShown(server: string): Promise<() => Promise<void>> {
  const own = String(((await (await fetch(`${server}/api/settings`)).json()) as Record<string, unknown>).album_tracks_on_open ?? "on");
  const put = (value: string) => fetch(`${server}/api/settings/album_tracks_on_open`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }) });
  if (own !== "on") await put("on");
  return async () => { if (own !== "on") await put(own).catch(() => undefined); };
}
