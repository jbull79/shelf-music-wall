/**
 * Whether the wall's page is still alive, for the host's watchdog (scripts/shelf-wall-watchdog.sh).
 *
 * On 2026-10-11 the wall's page locked up -- titles on screen over a frozen shelf, no menus, no
 * shelf changes -- while the server played on, and it took a power pull. The kiosk page now sends
 * a heartbeat over its socket every few seconds (a timer, not a frame: a powered-down screen may
 * stop frames, and that is not a hang). If the heartbeats stop, the host restarts the kiosk.
 *
 * Each heartbeat carries the page's JS heap and how long since it last drew a frame. Logged every
 * so often, they leave a trail in the journal (30 days): a slow leak shows as a climbing heap.
 */
/** Which wall sent it: the Chromium wall ("web", which sends no field) or the native one (packages/wall-rs). */
export type KioskWall = "web" | "native";
export interface KioskBeat { at: number; heapMB: number | null; frameAgoMs: number | null; wall: KioskWall }
/** `watchingMs`: how long this server has been listening -- what "never heard from" is measured by. */
export interface KioskStatus { aliveAgoMs: number | null; heapMB: number | null; frameAgoMs: number | null; wall: KioskWall | null; watchingMs: number }

const wallOf = (v: unknown): KioskWall => (v === "native" ? "native" : "web");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

export function createKioskWatch(opts: { now?: () => number; log?: (line: string) => void; logEveryMs?: number } = {}) {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((line: string) => console.log(line));
  const logEveryMs = opts.logEveryMs ?? 15 * 60_000;
  const since = now();
  let last: KioskBeat | null = null;
  let loggedAt: number | null = null;
  return {
    alive(info: { heapMB?: unknown; frameAgoMs?: unknown; wall?: unknown }): void {
      const at = now();
      last = { at, heapMB: num(info.heapMB), frameAgoMs: num(info.frameAgoMs), wall: wallOf(info.wall) };
      if (loggedAt === null || at - loggedAt >= logEveryMs) {
        loggedAt = at;
        log(`kiosk (${last.wall}): alive, page heap ${last.heapMB ?? "?"} MB, last frame ${last.frameAgoMs ?? "?"} ms ago`);
      }
    },
    status(): KioskStatus {
      const watchingMs = now() - since;
      if (!last) return { aliveAgoMs: null, heapMB: null, frameAgoMs: null, wall: null, watchingMs };
      return { aliveAgoMs: now() - last.at, heapMB: last.heapMB, frameAgoMs: last.frameAgoMs, wall: last.wall, watchingMs };
    },
  };
}
export type KioskWatch = ReturnType<typeof createKioskWatch>;
