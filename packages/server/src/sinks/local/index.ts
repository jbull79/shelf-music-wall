import { execFile, spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Levelling, Sink, SinkCommand } from "../types.js";
import { connectMpvIpc, type MpvIpc } from "./mpvIpc.js";

export interface MpvProcess {
  socketPath: string;
  /** mpv's process id as this process sees it: PipeWire's application.process.id for its stream. */
  pid: number | undefined;
  kill(): void;
  onExit(cb: (code: number | null) => void): void;
}
export interface LocalSinkOptions {
  name: string;
  /** Resolve the PipeWire output to play to -- connecting a Bluetooth speaker first if need be. Null: cannot. Aborted when the sink is closed. */
  ensureOutput: (signal: AbortSignal) => Promise<string | null>;
  localBaseUrl: string;
  onPosition: (positionS: number) => void;
  onEnded: () => void;
  /** The output went away or the player died: pause, say why. */
  onLost: (reason: string) => void;
  /** This track failed (bad file, dropped radio stream) but the output is fine: move on. */
  onTrackFailed: () => void;
  /** The output in use changed: an mpv came up on it, or went away. */
  onOutputChanged?: () => void;
  spawnMpv?: (output: string) => MpvProcess;
  connect?: typeof connectMpvIpc;
  /**
   * Where mpv's stream (found by mpv's process id) stands against the output. mpv notices neither
   * its output vanishing -- a Bluetooth speaker dropped by the session manager left the stream on
   * no output, neither exiting nor erroring -- nor the output being recreated under the same name
   * (a codec switch), which leaves the stream attached to nothing. So the sink asks while it
   * plays. Absent: not watched.
   */
  streamState?: (pid: number | undefined, output: string) => Promise<StreamState>;
  /** How often to ask (ms). */
  watchMs?: number;
  /** Set the output's own volume (0-100). A Bluetooth speaker's is the one its buttons move. */
  setOutputVolume?: (output: string, percent: number) => Promise<void>;
  /**
   * Whether the output has a volume of its own that Shelf can move. A Bluetooth speaker with
   * absolute volume (AVRCP) does, and Shelf's level moves the speaker's own volume. An Echo does
   * not ("fixed"): the output is fed full level and Shelf's level is mpv's, so the slider still
   * turns it down (the owner, 2026-10-20) and the speaker's own buttons work on top. "unknown" (or
   * absent) is treated as hardware, the original behaviour. Asked per mpv, as the output can be
   * recreated by a codec switch.
   */
  outputVolumeMode?: (output: string) => Promise<VolumeMode>;
  /**
   * Shelf's level is mpv's own and the output stays at 100: for "This screen" on the native wall,
   * whose output (the Pi's jack) has no mixer of its own; its volume mode is never asked.
   */
  softVolume?: boolean;
  /** The clock for throttling position reports. */
  now?: () => number;
}
export type VolumeMode = "hardware" | "fixed" | "unknown";
/**
 * attached: playing into the output. orphaned: the output is there but the stream is not in it.
 * gone: the output no longer exists. unknown: can't tell (pactl failed) -- do nothing.
 */
export type StreamState = "attached" | "orphaned" | "gone" | "unknown";
/** mpv reports time-pos many times a second; the player needs about what the browser sends. */
const POSITION_EVERY_MS = 250;
export const OUTPUT_LOST = "The speaker disconnected";
export const UNREACHABLE = "Can't reach the speaker";

/**
 * The real mpv: no video, no terminal, one named output, and told never to move to another.
 *
 * PipeWire moves a stream to the default output when its own disappears -- which would carry the
 * music from a Bluetooth speaker that has just been switched off to whatever else is plugged in.
 * `node.dont-reconnect` asks it not to; with it the stream fails instead, and that failure is how
 * the sink learns the speaker went. Confirmed against a real speaker in Task 71.
 */
/** The output's volume through PipeWire's pulse server -- for Bluetooth, the speaker's own (AVRCP). */
function realSetOutputVolume(output: string, percent: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("pactl", ["set-sink-volume", output, `${percent}%`], { timeout: 3000 },
      (err) => (err ? reject(err) : resolve()));
  });
}

export function mpvArgs(output: string, socketPath: string): string[] {
  return [
    // No user config or scripts, and never hand a URL to youtube-dl: this mpv plays our streams only.
    "--no-config", "--ytdl=no",
    "--idle=yes", "--no-video", "--no-terminal", "--audio-display=no",
    "--ao=pulse", `--audio-device=pulse/${output}`, "--audio-fallback-to-null=no",
    "--cache=yes", `--input-ipc-server=${socketPath}`,
    // gapless: the song queued behind ("preload") is opened before the playing one ends
    "--prefetch-playlist=yes",
    // One constant application.name: WirePlumber keeps a restore entry per name. The stream is
    // told apart by mpv's process id (application.process.id), not by this.
    "--audio-client-name=shelf",
  ];
}

function realSpawn(output: string): MpvProcess {
  const socketPath = join(tmpdir(), `shelf-mpv-${process.pid}-${Date.now()}.sock`);
  const child = spawn("mpv", mpvArgs(output, socketPath),
    { stdio: "ignore", env: { ...process.env, PULSE_PROP: "node.dont-reconnect=true" } });
  // mpv unlinks its socket on a clean exit, not on a crash; clear it either way.
  child.once("exit", () => { void rm(socketPath, { force: true }).catch(() => undefined); });
  return {
    socketPath,
    pid: child.pid,
    kill: () => { child.kill("SIGTERM"); },
    // A missing mpv (ENOENT) emits "error" and never "exit"; either way the callback fires once.
    onExit: (cb) => {
      let done = false;
      const fire = (code: number | null): void => { if (!done) { done = true; cb(code); } };
      child.once("exit", fire);
      child.once("error", () => fire(null));
    },
  };
}

/**
 * Playing on this machine: an output PipeWire knows by name -- a Bluetooth speaker today, the
 * HiFiBerry later. The sink knows the name and nothing about what is behind it.
 *
 * It survives a wall restart: the decoding is in its own mpv, not in the wall.
 */
export function createLocalSink(opts: LocalSinkOptions): Sink & {
  readonly kind: "local"; output(): string | null;
  /** True while the output has no volume of its own: Shelf plays at full level into it. */
  volumeFixed(): boolean;
  /** Shelf is about to change this output itself (a codec switch): ride it out for `ms`. */
  expectOutputChange(ms?: number): void;
} {
  const spawnMpv = opts.spawnMpv ?? realSpawn;
  const connectIpc = opts.connect ?? connectMpvIpc;
  const now = opts.now ?? Date.now;
  // What mpv is playing, where, and whether paused: enough to start it again after an orphan.
  let current: { streamUrl: string; live: boolean } | null = null;
  let positionS = 0;
  let paused = false;
  // False from an orphan restart until the new stream is seen attached: an orphan in between is
  // not another codec switch but the speaker going.
  let attachedSinceRestart = true;
  // One "gone" can be a codec switch (the output is missing for 0.5-1.5 s); two in a row are not.
  let goneOnce = false;
  // Until when an output change is expected (a codec switch Shelf made): inside it a missing output
  // is a transition and an orphaned stream is always re-attached, however soon after the last.
  let transitionUntil = 0;
  const inTransition = (): boolean => now() < transitionUntil;
  // When position was last reported; null = report the next one (after a load or a seek).
  let lastPositionAt: number | null = null;
  let proc: MpvProcess | null = null;
  let outputName: string | null = null;
  let ipc: MpvIpc | null = null;
  let closing = false;
  let lostReported = false;
  let live = false;
  // Shelf's level: applied to the output itself when it has a volume of its own (mpv at 100, so
  // the two never multiply), else to mpv with the output at full.
  let volume = 100;
  const setOutputVolume = opts.setOutputVolume ?? realSetOutputVolume;
  const soft = opts.softVolume === true;
  // this mpv's level is Shelf's: soft volume, or an output with no volume of its own
  let inMpv = soft;
  const applyVolume = (): void => {
    if (inMpv) {
      // the output went to full once when it opened; the level is mpv's alone
      void ipc?.command("set_property", "volume", volume).catch(() => undefined);
      return;
    }
    if (outputName) void setOutputVolume(outputName, volume).catch(() => undefined);
  };
  const abort = new AbortController();
  // A load not yet sent to mpv. The player follows a load with a pause in the same tick when it
  // is only bringing a sink up to date (a paused session, a sink swap); that must not connect a
  // speaker, so the load waits a microtask and, if a pause arrived, waits for play.
  let pending: { streamUrl: string; positionS: number; live: boolean; deferred: boolean; levelling?: Levelling | undefined } | null = null;
  // The song queued behind the playing one in mpv's playlist, so it runs on without a gap.
  let preloaded: { streamUrl: string; levelling?: Levelling | undefined } | null = null;
  /** mpv 0.35's loadfile options: one "key=value,key=value" string, or nothing. */
  const fileOptions = (startS: number, levelling?: Levelling): string[] => {
    const o = [startS > 0 ? `start=${startS}` : null, levelling ? `replaygain=${levelling}` : null].filter((x) => x !== null);
    return o.length > 0 ? [o.join(",")] : [];
  };
  /** mpv's playlist down to the playing song, then the preloaded one behind it. */
  async function queueBehind(c: MpvIpc): Promise<void> {
    await c.command("playlist-clear");
    const p = preloaded;
    if (p) await c.command("loadfile", url(p.streamUrl), "append", ...fileOptions(0, p.levelling));
  }
  let chain: Promise<unknown> = Promise.resolve();
  const run = (fn: () => Promise<unknown>): void => { chain = chain.then(fn).catch(() => undefined); };

  // What the sink does with its output, for finding a speaker that stays silent (the owner, 2026-10-20)
  const say = (what: string): void => console.info(`local sink ${opts.name}: ${what}`);
  const lost = (reason: string): void => {
    if (closing || lostReported) return;
    say(`lost (${reason})`);
    lostReported = true;
    attachedSinceRestart = true; goneOnce = false; // the next mpv starts afresh
    teardown();
    opts.onLost(reason);
  };

  let watch: ReturnType<typeof setInterval> | null = null;
  let checking = false;
  function watchOutput(): void {
    if (!opts.streamState || watch) return;
    watch = setInterval(() => {
      const name = outputName;
      const c = ipc;
      if (!name || !c || closing || checking) return;
      checking = true;
      void opts.streamState!(proc?.pid, name).catch((): StreamState => "unknown").then((state) => {
        checking = false;
        if (ipc !== c || outputName !== name) return; // the answer is about an mpv since replaced
        if (state === "gone") {
          if (inTransition()) { goneOnce = false; return; }
          if (goneOnce) lost(OUTPUT_LOST); else goneOnce = true;
          return;
        }
        goneOnce = false;
        if (state === "attached") attachedSinceRestart = true;
        else if (state === "orphaned") orphaned();
      });
    }, opts.watchMs ?? 2000);
    watch.unref?.();
  }

  /** The output is there but the stream is not in it: a fresh mpv on it, same place, same pause. */
  function orphaned(): void {
    if (!attachedSinceRestart && !inTransition()) { lost(OUTPUT_LOST); return; }
    attachedSinceRestart = false;
    // Dropped before killing, so neither the exit nor the socket closing reads as a loss. The
    // output name stays: it is the same output, and the meters need not blink.
    const c = ipc; const p = proc;
    ipc = null; proc = null;
    c?.close(); p?.kill();
    const was = current;
    const wasPaused = paused;
    const from = positionS;
    lastPositionAt = null;
    run(async () => {
      const next = await ensureMpv();
      if (!next || !was) return;
      if (wasPaused) await next.command("set_property", "pause", true);
      const hasStart = from > 0 && !was.live;
      await next.command("loadfile", url(was.streamUrl), "replace", ...(hasStart ? [`start=${from}`] : []));
      await queueBehind(next);
    });
  }

  function teardown(): void {
    if (watch) { clearInterval(watch); watch = null; }
    ipc?.close(); ipc = null;
    proc?.kill(); proc = null;
    inMpv = soft;
    if (outputName !== null) { outputName = null; opts.onOutputChanged?.(); }
  }

  async function ensureMpv(): Promise<MpvIpc | null> {
    if (closing) return null;
    if (ipc) return ipc;
    lostReported = false;
    say("starting: finding its output");
    const output = await opts.ensureOutput(abort.signal);
    if (closing) return null;
    if (!output) { lost(UNREACHABLE); return null; }
    say(`playing into ${output}`);
    const p = spawnMpv(output); proc = p;
    if (outputName !== output) { outputName = output; opts.onOutputChanged?.(); }
    p.onExit(() => { if (proc === p) lost(OUTPUT_LOST); });
    // close() may land during any await below; whatever was made then is ours to clean up.
    const abandon = (c?: MpvIpc): void => {
      c?.close(); p.kill();
      if (proc === p) { proc = null; if (outputName !== null) { outputName = null; opts.onOutputChanged?.(); } }
    };
    try {
      const c = await connectIpc(p.socketPath);
      if (closing) { abandon(c); return null; }
      ipc = c;
      c.on("close", () => { if (ipc === c) lost(OUTPUT_LOST); });
      c.on("property", (name, value) => {
        if (name !== "time-pos" || typeof value !== "number") return;
        positionS = value;
        const at = now();
        if (lastPositionAt !== null && at - lastPositionAt < POSITION_EVERY_MS) return;
        lastPositionAt = at;
        opts.onPosition(value);
      });
      c.on("event", (name, data) => {
        if (name !== "end-file") return;
        if (data.reason === "eof") {
          // mpv runs on into a preloaded song: that is what plays now
          current = preloaded ? { streamUrl: preloaded.streamUrl, live: false } : null;
          if (preloaded) { positionS = 0; lastPositionAt = null; }
          preloaded = null;
          // A radio stream has no end: reaching one means it dropped.
          if (live) opts.onTrackFailed(); else opts.onEnded();
        } else if (data.reason === "error") {
          say(`mpv could not play it (${String(data.file_error)})`);
          if (data.file_error === "audio output initialization failed") lost(OUTPUT_LOST);
          else opts.onTrackFailed();
        }
      });
      c.observe("time-pos");
      await c.command("set_property", "volume", 100);
      // soft volume never asks the output's mode: the first sound need not wait on pactl
      const mode = soft ? "unknown" : await (opts.outputVolumeMode?.(output) ?? Promise.resolve<VolumeMode>("unknown"))
        .catch((): VolumeMode => "unknown");
      if (closing) { abandon(c); return null; }
      inMpv = soft || mode === "fixed";
      if (inMpv && outputName) void setOutputVolume(outputName, 100).catch(() => undefined);
      applyVolume();
      watchOutput();
      if (closing) return null; // close() already tore down what was assigned
      return c;
    } catch {
      if (closing) { abandon(ipc ?? undefined); return null; }
      lost(OUTPUT_LOST);
      return null;
    }
  }

  const url = (streamUrl: string): string =>
    /^https?:\/\//i.test(streamUrl) ? streamUrl : `${opts.localBaseUrl.replace(/\/$/, "")}${streamUrl.startsWith("/") ? "" : "/"}${streamUrl}`;

  /** Send the waiting load to mpv, connecting the output first if need be. */
  function materialise(): void {
    const p = pending;
    if (!p) return;
    pending = null;
    lastPositionAt = null;
    run(async () => {
      live = p.live;
      current = { streamUrl: p.streamUrl, live: p.live };
      positionS = p.positionS;
      const c = await ensureMpv();
      if (!c) return;
      // mpv 0.35 (Debian 12): loadfile options are a "key=value" STRING third argument;
      // the JSON-object form is 0.36+. Nothing to pass for live streams or position 0.
      await c.command("loadfile", url(p.streamUrl), "replace", ...fileOptions(p.live ? 0 : p.positionS, p.levelling));
      await queueBehind(c);
    });
  }

  return {
    kind: "local",
    name: opts.name,
    /** The PipeWire output a live mpv is using; null when none is up. */
    output: () => outputName,
    // every local output's level is Shelf's now: on the output, or in mpv
    volumeFixed: () => false,
    gapless: true,
    expectOutputChange(ms = 8000): void { transitionUntil = now() + ms; goneOnce = false; },

    send(cmd: SinkCommand): void {
      switch (cmd.type) {
        case "load": {
          if (!cmd.streamUrl) return;
          const mine = { streamUrl: cmd.streamUrl, positionS: cmd.positionS ?? 0, live: !!cmd.track?.live, deferred: false, levelling: cmd.levelling };
          preloaded = null; // the player hands the next one over again after a load
          pending = mine;
          queueMicrotask(() => { if (pending === mine && !mine.deferred) materialise(); });
          return;
        }
        case "pause":
          paused = true;
          if (pending) {
            pending.deferred = true;
            // An mpv that is already up is still playing the previous track: silence it now.
            if (ipc) run(async () => { await ipc?.command("set_property", "pause", true); });
            return;
          }
          run(async () => { await ipc?.command("set_property", "pause", true); });
          return;
        case "resume":
          paused = false;
          if (!pending && !ipc) say("resume with nothing loaded and no player: nothing to do");
          if (pending) materialise();
          run(async () => {
          // A sink that lost its output has no mpv; the player clears its load guard on loss, so a
          // resume after a drop arrives as load + resume and ensureMpv reconnects first.
          await ipc?.command("set_property", "pause", false);
        }); return;
        case "seek":
          lastPositionAt = null;
          if (pending && typeof cmd.positionS === "number") { pending.positionS = cmd.positionS; return; }
          if (typeof cmd.positionS === "number") {
            positionS = cmd.positionS;
            run(async () => { await ipc?.command("seek", cmd.positionS, "absolute"); });
          }
          return;
        case "preload":
          preloaded = cmd.streamUrl ? { streamUrl: cmd.streamUrl, levelling: cmd.levelling } : null;
          // a load still on its way queues it behind itself once it has gone to mpv
          if (!pending) run(async () => { if (ipc) await queueBehind(ipc); });
          return;
        case "stop": pending = null; current = null; preloaded = null; run(async () => { await ipc?.command("stop"); }); return;
      }
    },

    async setVolume(level: number) {
      volume = Math.round(Math.max(0, Math.min(1, level)) * 100);
      applyVolume();
    },

    async close() {
      closing = true;
      pending = null;
      abort.abort();
      teardown();
    },
  };
}
