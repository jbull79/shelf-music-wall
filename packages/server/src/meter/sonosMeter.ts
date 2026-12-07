import type { MeterSource } from "./capture.js";
import type { MeterFrame } from "./levels.js";
import { decodeTimeline, type Timeline } from "./timeline.js";

/**
 * How far behind its reported position a Sonos is heard. Its RelTime is what it is playing, so
 * none is assumed; tune by eye at the wall if the needles move ahead of the sound.
 */
export const SONOS_METER_DELAY_MS = 0;

/**
 * The meters for a Sonos (the owner, 2026-10-28: "the VU meters ... the needles aren't moving"; the
 * spectrum the same). Shelf cannot hear a Sonos, so the song's file is decoded ahead
 * (meter/timeline.ts) and the frame for where the Sonos is (meter/clock.ts) is sent at the same 30
 * a second as a local output's. Nothing is sent while paused or stopped, so the needles fall as
 * they do when a local output goes quiet. `start` takes the song's stream URL.
 */
export function createSonosMeter(opts: {
  clock: { positionS(): number | null; playing(): boolean };
  decode?: (url: string) => Pick<Timeline, "frameAt" | "stop">;
  delayMs?: number;
  fps?: number;
}): MeterSource {
  const decode = opts.decode ?? ((url: string) => decodeTimeline(url));
  const delayS = (opts.delayMs ?? SONOS_METER_DELAY_MS) / 1000;
  const listeners: ((f: MeterFrame) => void)[] = [];
  let current: { url: string; timeline: Pick<Timeline, "frameAt" | "stop"> } | null = null;
  let tick: ReturnType<typeof setInterval> | null = null;

  function stop(): void {
    current?.timeline.stop(); current = null;
    if (tick) clearInterval(tick);
    tick = null;
  }

  return {
    onFrame: (cb) => { listeners.push(cb); },
    stop,
    start(url) {
      if (current?.url === url) return;
      stop();
      current = { url, timeline: decode(url) };
      const mine = current;
      tick = setInterval(() => {
        if (current !== mine || !opts.clock.playing()) return;
        const s = opts.clock.positionS();
        if (s === null) return;
        const f = mine.timeline.frameAt(s - delayS);
        if (f) for (const cb of listeners) cb(f);
      }, 1000 / (opts.fps ?? 30));
    },
  };
}
