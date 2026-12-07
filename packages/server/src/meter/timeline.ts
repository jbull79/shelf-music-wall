import { spawn } from "node:child_process";
import { frameFrom, type MeterFrame } from "./levels.js";

/**
 * A song's meter frames, worked out ahead from its file, for an output whose sound Shelf cannot
 * hear: a Sonos fetches and plays the song itself. mpv (already here for the local sink) decodes
 * it as fast as it can, and only the frames are kept, packed (levels to 1/65535, bands to 1/255):
 * 52 bytes a frame, ~0.4 MB for four minutes, ~11 MB for a two-hour podcast -- never the audio.
 * The frame for a moment is then looked up by where the Sonos is (meter/clock.ts).
 */
export interface Timeline {
  /** The frame for `s` seconds into the song, or null where nothing is decoded (yet). */
  frameAt(s: number): MeterFrame | null;
  /** True once the decoder has finished, or could not start. */
  readonly done: boolean;
  stop(): void;
}

const RATE = 48_000; const BYTES_PER_FRAME = 8; // stereo float32, as capture.ts reads a monitor
const BANDS = 48; export const PACKED = 4 + BANDS; // two u16 levels, then a byte a band
/** The most a timeline holds: four hours, ~22 MB. A web address that turns out to be an endless
 * stream is cut off there rather than growing without end. */
export const MAX_TIMELINE_S = 4 * 3600;

/** One frame packed into `data` at `o`: two u16 levels, then a byte a band. */
export function packFrame(data: Uint8Array, o: number, f: MeterFrame): void {
  const q = (x: number, max: number) => Math.round(Math.min(1, Math.max(0, x)) * max);
  const v = new DataView(data.buffer, data.byteOffset + o, 4);
  v.setUint16(0, q(f.left, 65535)); v.setUint16(2, q(f.right, 65535));
  for (let b = 0; b < BANDS; b++) data[o + 4 + b] = q(f.bands[b] ?? 0, 255);
}

export function unpackFrame(data: Uint8Array, o: number): MeterFrame {
  const v = new DataView(data.buffer, data.byteOffset + o, 4);
  return {
    left: v.getUint16(0) / 65535, right: v.getUint16(2) / 65535,
    bands: Array.from(data.subarray(o + 4, o + PACKED), (x) => x / 255),
  };
}

/**
 * Raw decoder output (stereo float32 at 48 kHz) cut into one frame a 1/`fps` s, however the bytes
 * arrive. `push` returns false to stop taking more.
 */
export function frameChunker(fps: number, push: (f: MeterFrame) => boolean): (d: Buffer) => void {
  const chunkBytes = Math.round(RATE / fps) * BYTES_PER_FRAME;
  let buf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let open = true;
  return (d) => {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    let at = 0;
    while (open && buf.length - at >= chunkBytes) {
      const chunk = buf.subarray(at, at + chunkBytes); at += chunkBytes;
      open = push(frameFrom(new Float32Array(chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.length))));
    }
    buf = buf.subarray(at);
  };
}

/** Frames packed end to end, grown by doubling. */
function packedFrames() {
  let data = new Uint8Array(PACKED * 1024);
  let count = 0;
  return {
    get count() { return count; },
    push(f: MeterFrame): void {
      if ((count + 1) * PACKED > data.length) { const next = new Uint8Array(data.length * 2); next.set(data); data = next; }
      packFrame(data, count * PACKED, f);
      count++;
    },
    at(i: number): MeterFrame | null {
      return i < 0 || i >= count ? null : unpackFrame(data, i * PACKED);
    },
  };
}

/** The decoder's arguments after its input: raw float32 to stdout, in encode mode. */
export const DECODE_TO_STDOUT = [
  "--no-config", "--no-video", "--no-terminal", "--msg-level=all=no", "--replaygain=no",
  "--o=-", "--of=f32le", "--oac=pcm_f32le", "--audio-channels=stereo", `--audio-samplerate=${RATE}`,
];

function realDecoder(url: string): { stdout: NodeJS.ReadableStream; kill(): void } {
  // Encode mode to "-", raw float32: --ao=pcm into /dev/stdout gave nothing under Node, whose
  // child stdout is a socket that /dev/stdout cannot open (shelf, 2026-10-28).
  const p = spawn("mpv", [...DECODE_TO_STDOUT, url], { stdio: ["ignore", "pipe", "ignore"] });
  p.on("error", () => undefined); // no mpv: an empty timeline, the meters stay still
  p.stdout.on("error", () => undefined);
  return { stdout: p.stdout, kill: () => { p.kill("SIGTERM"); } };
}

export function decodeTimeline(url: string, opts: {
  spawnDecoder?: (url: string) => { stdout: NodeJS.ReadableStream; kill(): void };
  fps?: number;
  maxSeconds?: number;
} = {}): Timeline {
  const fps = opts.fps ?? 30;
  const maxFrames = Math.ceil((opts.maxSeconds ?? MAX_TIMELINE_S) * fps);
  const frames = packedFrames();
  let done = false;
  let proc: { stdout: NodeJS.ReadableStream; kill(): void } | null = null;
  try {
    proc = (opts.spawnDecoder ?? realDecoder)(url);
  } catch {
    done = true;
  }
  if (proc) {
    proc.stdout.on("data", frameChunker(fps, (f) => {
      if (done) return false;
      frames.push(f);
      if (frames.count >= maxFrames) { done = true; proc!.kill(); }
      return !done;
    }));
    proc.stdout.on("end", () => { done = true; });
    proc.stdout.on("close", () => { done = true; });
  }

  return {
    frameAt: (s) => (s < 0 ? null : frames.at(Math.floor(s * fps))),
    get done() { return done; },
    stop: () => { proc?.kill(); done = true; },
  };
}
