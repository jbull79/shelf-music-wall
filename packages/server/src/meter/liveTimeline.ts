import { spawn } from "node:child_process";
import type { MeterFrame } from "./levels.js";
import { DECODE_TO_STDOUT, PACKED, frameChunker, packFrame, unpackFrame } from "./timeline.js";

/**
 * A station's meter frames for a Sonos (the owner, 2026-10-29: the radio on a Sonos left the needles
 * still). A station has no file to decode ahead, but the Sonos fetches it through us
 * (`makeStationStream`), so the very bytes it is sent are fed to mpv as they go, and each frame is
 * kept by its moment in that stream -- which is what the Sonos counts its position from. Only the
 * last `keepS` are kept: radio plays all day.
 */
export interface LiveTimeline {
  write(bytes: Buffer): void;
  /** The frame `s` seconds into the stream, or null where none is (yet, or any longer). */
  frameAt(s: number): MeterFrame | null;
  stop(): void;
}

type Decoder = { stdin: NodeJS.WritableStream; stdout: NodeJS.ReadableStream; kill(): void };

function realDecoder(): Decoder {
  const p = spawn("mpv", [...DECODE_TO_STDOUT, "-"], { stdio: ["pipe", "pipe", "ignore"] });
  p.on("error", () => undefined); // no mpv: no frames, the meters stay still
  p.stdin.on("error", () => undefined); // mpv gone: EPIPE on the next write
  p.stdout.on("error", () => undefined);
  return { stdin: p.stdin, stdout: p.stdout, kill: () => { p.kill("SIGTERM"); } };
}

/** Two minutes: far more than a Sonos holds back, ~190 KB. */
export const LIVE_KEEP_S = 120;

export function createLiveTimeline(opts: { spawnDecoder?: () => Decoder; fps?: number; keepS?: number } = {}): LiveTimeline {
  const fps = opts.fps ?? 30;
  const cap = Math.ceil((opts.keepS ?? LIVE_KEEP_S) * fps);
  const ring = new Uint8Array(cap * PACKED);
  let count = 0;
  let stopped = false;
  let proc: Decoder | null = null;
  try {
    proc = (opts.spawnDecoder ?? realDecoder)();
  } catch {
    proc = null;
  }
  proc?.stdout.on("data", frameChunker(fps, (f) => {
    if (stopped) return false;
    packFrame(ring, (count % cap) * PACKED, f);
    count++;
    return true;
  }));

  return {
    write: (bytes) => { if (!stopped) proc?.stdin.write(bytes); },
    frameAt: (s) => {
      const i = Math.floor(s * fps);
      return s < 0 || i >= count || i < count - cap ? null : unpackFrame(ring, (i % cap) * PACKED);
    },
    stop: () => { stopped = true; proc?.kill(); },
  };
}

/**
 * The stations being sent to a Sonos now, by station id: a tap is opened when the Sonos fetches a
 * station and closed when it lets go. Fetching again (a reconnect, or the station chosen again)
 * starts that station's frames afresh, as the Sonos's position does.
 */
export function createRadioTaps(opts: Parameters<typeof createLiveTimeline>[0] = {}) {
  const live = new Map<number, LiveTimeline>();
  return {
    open(stationId: number): { write(bytes: Buffer): void; close(): void } {
      live.get(stationId)?.stop();
      const t = createLiveTimeline(opts);
      live.set(stationId, t);
      return {
        write: (bytes) => t.write(bytes),
        close: () => {
          t.stop();
          if (live.get(stationId) === t) live.delete(stationId);
        },
      };
    },
    frameAt: (stationId: number, s: number): MeterFrame | null => live.get(stationId)?.frameAt(s) ?? null,
  };
}

export type RadioTaps = ReturnType<typeof createRadioTaps>;
