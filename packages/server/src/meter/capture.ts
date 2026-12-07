import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { frameFrom, type MeterFrame } from "./levels.js";

export interface MeterSource { start(output: string): void; stop(): void; onFrame(cb: (f: MeterFrame) => void): void }

const run = promisify(execFile);
const RATE = 48_000; const BYTES_PER_FRAME = 8; // stereo float32

let warned = false;
function warnOnce(why: string): void {
  if (warned) return;
  warned = true;
  console.warn(`meter: cannot read the output's monitor (${why}); meters stay still`);
}

function realParec(monitor: string): { stdout: NodeJS.ReadableStream; kill(): void } {
  const p = spawn("parec", ["-d", monitor, "--raw", "--format=float32le", "--channels=2", `--rate=${RATE}`, "--latency-msec=20"],
    { stdio: ["ignore", "pipe", "ignore"] });
  // A missing parec emits "error" (ENOENT) rather than throwing; without a listener that is fatal.
  p.on("error", (e) => { warnOnce(e.message); });
  p.stdout.on("error", () => undefined);
  return { stdout: p.stdout, kill: () => { p.kill("SIGTERM"); } };
}

/** How far behind what it is sent an output plays: a Bluetooth speaker's buffer, mostly. */
/**
 * A Bluetooth speaker plays this far behind what it is sent, when PipeWire won't say. Tune by eye:
 * the needles should move with the sound, not ahead of it. (WH-1000XM2 over LDAC reported 0.)
 */
export const BLUETOOTH_METER_DELAY_MS = 200;

/** A paced backlog longer than this means capture ran ahead; start again from now. */
const MAX_BACKLOG_MS = 250;

/** How long to hold meter frames back: the reported latency, or a typical one for Bluetooth. */
export function meterDelayMs(output: string, reportedMs: number): number {
  if (reportedMs > 0) return reportedMs;
  return output.startsWith("bluez_output.") ? BLUETOOTH_METER_DELAY_MS : 0;
}

async function realLatencyMs(output: string): Promise<number> {
  try {
    const { stdout } = await run("pactl", ["-f", "json", "list", "sinks"], { timeout: 3000 });
    const sink = (JSON.parse(stdout) as { name: string; latency?: { actual?: number } }[]).find((s) => s.name === output);
    return meterDelayMs(output, Math.round((sink?.latency?.actual ?? 0) / 1000));
  } catch { return meterDelayMs(output, 0); }
}

/**
 * The meters' numbers for a local output: what PipeWire is sending it (its monitor), cut into
 * frames, measured, and held back by the output's own delay so the needles move with the sound
 * rather than ahead of it. Runs only while someone is looking at a meter.
 */
export function createMeterSource(opts: {
  spawnParec?: (monitor: string) => { stdout: NodeJS.ReadableStream; kill(): void };
  latencyMs?: (output: string) => Promise<number>;
  fps?: number;
  now?: () => number;
} = {}): MeterSource {
  const spawnParec = opts.spawnParec ?? realParec;
  const latencyMs = opts.latencyMs ?? realLatencyMs;
  const chunkBytes = Math.round(RATE / (opts.fps ?? 30)) * BYTES_PER_FRAME;
  const frameMs = 1000 / (opts.fps ?? 30);
  const now = opts.now ?? Date.now;
  const listeners: ((f: MeterFrame) => void)[] = [];
  let current: { output: string; kill(): void } | null = null;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  function stop(): void {
    current?.kill(); current = null;
    for (const t of timers) clearTimeout(t);
    timers.clear();
  }

  return {
    onFrame: (cb) => { listeners.push(cb); },
    stop,
    start(output) {
      if (current?.output === output) return;
      stop();
      let proc: ReturnType<typeof spawnParec>;
      try { proc = spawnParec(`${output}.monitor`); } catch (e) { warnOnce(String(e)); return; }
      const mine = { output, kill: () => proc.kill() };
      current = mine;
      let delay = 0;
      void latencyMs(output).then((ms) => { delay = ms; }, () => undefined);
      let buf = Buffer.alloc(0);
      // parec hands audio over ~100 ms at a time, i.e. several frames at once. Each frame is due one
      // frame after the last, so a burst plays out evenly; a backlog longer than that resets to now.
      let lastDue = -Infinity;
      proc.stdout.on("error", () => undefined);
      // parec went away on its own: forget it, so the next start() may try again.
      proc.stdout.on("end", () => { if (current === mine) current = null; });
      proc.stdout.on("data", (d: Buffer) => {
        if (current !== mine) return;
        buf = Buffer.concat([buf, d]);
        while (buf.length >= chunkBytes) {
          const chunk = buf.subarray(0, chunkBytes); buf = buf.subarray(chunkBytes);
          const samples = new Float32Array(chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.length));
          const frame = frameFrom(samples);
          const t0 = now();
          let due = Math.max(t0 + delay, lastDue + frameMs);
          if (due > t0 + delay + MAX_BACKLOG_MS) due = t0 + delay;
          lastDue = due;
          const t = setTimeout(() => { timers.delete(t); for (const cb of listeners) cb(frame); }, due - t0);
          timers.add(t);
        }
      });
    },
  };
}
