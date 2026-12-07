import { createServer, type Server, type Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectMpvIpc } from "./mpvIpc.js";
import { createLocalSink, mpvArgs, OUTPUT_LOST, UNREACHABLE, type MpvProcess, type StreamState } from "./index.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "shelf-mpv-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

/** A fake mpv: records commands, lets the test push property changes and events. */
function fakeMpv(path: string, pid = 101) {
  const commands: unknown[][] = [];
  let client: Socket | null = null;
  const server: Server = createServer((s) => {
    client = s;
    let buf = "";
    s.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        const msg = JSON.parse(line) as { command: unknown[]; request_id: number };
        commands.push(msg.command);
        s.write(JSON.stringify({ request_id: msg.request_id, error: "success", data: null }) + "\n");
      }
    });
  });
  server.listen(path);
  let exit: (c: number | null) => void = () => {};
  const proc: MpvProcess = { socketPath: path, pid, kill: vi.fn(() => exit(0)), onExit: (cb) => { exit = cb; } };
  return {
    commands, proc, server,
    push: (o: unknown) => client!.write(JSON.stringify(o) + "\n"),
    die: () => { client?.destroy(); exit(1); },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 30));

/** A stream check answering from a script, then "attached" for ever. `held`: "attached" until start(). */
function scripted(readings: StreamState[], held = false) {
  const queue = [...readings];
  let go = !held;
  const fn = vi.fn(async (_pid: number | undefined, _output: string): Promise<StreamState> =>
    (go ? queue.shift() : undefined) ?? "attached");
  return { fn, left: () => queue.length, start: () => { go = true; } };
}

function build(over: Partial<Parameters<typeof createLocalSink>[0]> = {}) {
  const mpv = fakeMpv(join(dir, "mpv.sock"));
  const events = { pos: [] as number[], ended: 0, failed: 0, lost: [] as string[] };
  const spawnMpv = vi.fn(() => mpv.proc);
  const sink = createLocalSink({
    name: "Echo", localBaseUrl: "http://127.0.0.1:8080",
    ensureOutput: async () => "bluez_output.AA_AA_AA_AA_AA_AA.1",
    onPosition: (p) => events.pos.push(p), onEnded: () => events.ended++, onLost: (r) => events.lost.push(r), onTrackFailed: () => events.failed++,
    spawnMpv, setOutputVolume: async () => {}, ...over,
  });
  return { sink, mpv, events, spawnMpv };
}

const track = { workId: "h1:abc", title: "T", artist: "A", album: "B", durationS: 200, live: false };

describe("local sink", () => {
  it("names the output only while an mpv is up, and says when that changes", async () => {
    const changes: (string | null)[] = [];
    let sinkRef: { output(): string | null } | null = null;
    const { sink } = build({ onOutputChanged: () => changes.push(sinkRef!.output()) });
    sinkRef = sink;
    expect(sink.output()).toBeNull();
    sink.send({ type: "load", streamUrl: "/s", positionS: 0, track });
    await tick(); await tick();
    expect(sink.output()).toBe("bluez_output.AA_AA_AA_AA_AA_AA.1");
    await sink.close?.();
    expect(sink.output()).toBeNull();
    expect(changes).toEqual(["bluez_output.AA_AA_AA_AA_AA_AA.1", null]);
  });

  it("starts mpv on the output and loads the track from the server over loopback", async () => {
    const { sink, mpv, spawnMpv } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track, positionS: 12 });
    await tick();
    expect(spawnMpv).toHaveBeenCalledWith("bluez_output.AA_AA_AA_AA_AA_AA.1");
    expect(mpv.commands).toContainEqual(["loadfile", "http://127.0.0.1:8080/api/stream/h1:abc", "replace", "start=12"]);
  });

  it("plays an absolute station URL as given", async () => {
    const { sink, mpv } = build();
    sink.send({ type: "load", streamUrl: "https://radio.example/live.mp3", track: { ...track, live: true, durationS: null } });
    await tick();
    expect(mpv.commands).toContainEqual(["loadfile", "https://radio.example/live.mp3", "replace"]);
  });

  it("maps pause, resume and seek", async () => {
    const { sink, mpv } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    sink.send({ type: "pause" }); sink.send({ type: "resume" }); sink.send({ type: "seek", positionS: 30 });
    await tick();
    expect(mpv.commands).toEqual(expect.arrayContaining([
      ["set_property", "pause", true], ["set_property", "pause", false],
      ["seek", 30, "absolute"],
    ]));
  });

  // A Bluetooth speaker has its own volume (the headphone buttons move it); at 17% it made
  // Shelf's max inaudible (2026-10-08). Shelf's level is the output's volume; mpv stays at 100.
  // 2026-10-08 on shelf: a kiosk restart dropped the headphones; mpv's stream was left with
  // no output and neither exited nor errored, so the wall said "playing" over silence.
  it("notices its output vanishing and reports the speaker gone, on the second reading", async () => {
    let state: StreamState = "attached";
    const streamState = vi.fn(async () => state);
    const { sink, events } = build({ streamState, watchMs: 20 });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick(); await tick();
    await new Promise((r) => setTimeout(r, 60));
    expect(streamState).toHaveBeenCalledWith(101, "bluez_output.AA_AA_AA_AA_AA_AA.1");
    expect(events.lost).toEqual([]);
    state = "gone";
    await new Promise((r) => setTimeout(r, 80));
    expect(events.lost).toEqual([OUTPUT_LOST]);
  });

  // A codec switch removes the speaker's output for 0.5-1.5 s before recreating it.
  it("one gone reading then attached is not a loss", async () => {
    const readings = scripted(["gone", "attached", "gone", "attached"]);
    const { sink, events, spawnMpv } = build({ streamState: readings.fn, watchMs: 20 });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    await new Promise((r) => setTimeout(r, 140));
    expect(readings.left()).toBe(0);
    expect(events.lost).toEqual([]); expect(spawnMpv).toHaveBeenCalledTimes(1);
  });

  it("two gone readings in a row are a loss", async () => {
    const readings = scripted(["gone", "gone"]);
    const { sink, events } = build({ streamState: readings.fn, watchMs: 20 });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    await new Promise((r) => setTimeout(r, 80));
    expect(events.lost).toEqual([OUTPUT_LOST]);
  });

  it("stops watching its output once closed", async () => {
    const streamState = vi.fn(async () => "attached" as const);
    const { sink } = build({ streamState, watchMs: 20 });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick(); await tick();
    await sink.close!();
    const calls = streamState.mock.calls.length;
    await new Promise((r) => setTimeout(r, 80));
    expect(streamState.mock.calls.length).toBe(calls);
  });

  // One stable name: WirePlumber keeps a restore entry per application name. The stream is found
  // by mpv's process id instead.
  it("gives mpv one constant client name", () => {
    const args = mpvArgs("bluez_output.X.1", "/tmp/s.sock");
    expect(args).toContain("--audio-client-name=shelf");
    expect(args).toContain("--audio-device=pulse/bluez_output.X.1");
  });

  it("can't-tell from the stream check does nothing", async () => {
    const { sink, events, spawnMpv } = build({ streamState: async () => "unknown", watchMs: 20 });
    sink.send({ type: "load", streamUrl: "/s", track }); await tick();
    await new Promise((r) => setTimeout(r, 80));
    expect(events.lost).toEqual([]); expect(spawnMpv).toHaveBeenCalledTimes(1);
  });

  // 2026-10-08: switching the speaker's codec recreates its output under the same name and
  // leaves mpv's stream attached to nothing, while the wall says "playing".
  it("an orphaned stream restarts mpv on the same output at the same position, still playing", async () => {
    const readings = scripted(["orphaned"], true);
    const { sink, mpv, events, spawnMpv } = build({ streamState: readings.fn, watchMs: 20 });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    mpv.push({ event: "property-change", name: "time-pos", data: 63.2 }); await tick();
    const again = fakeMpv(join(dir, "mpv2.sock"), 102);
    spawnMpv.mockReturnValue(again.proc);
    readings.start();
    await new Promise((r) => setTimeout(r, 80));
    expect(mpv.proc.kill).toHaveBeenCalled();
    expect(spawnMpv).toHaveBeenCalledTimes(2);
    expect(spawnMpv).toHaveBeenLastCalledWith("bluez_output.AA_AA_AA_AA_AA_AA.1");
    expect(again.commands).toContainEqual(["loadfile", "http://127.0.0.1:8080/api/stream/h1:abc", "replace", "start=63.2"]);
    expect(again.commands).not.toContainEqual(["set_property", "pause", true]);
    expect(readings.fn).toHaveBeenLastCalledWith(102, "bluez_output.AA_AA_AA_AA_AA_AA.1"); // the new mpv is watched
    expect(events.lost).toEqual([]);
    expect(sink.output()).toBe("bluez_output.AA_AA_AA_AA_AA_AA.1");
  });

  it("an orphaned stream that was paused comes back paused", async () => {
    const readings = scripted(["orphaned"], true);
    const { sink, spawnMpv } = build({ streamState: readings.fn, watchMs: 20 });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    sink.send({ type: "pause" }); await tick();
    const again = fakeMpv(join(dir, "mpv2.sock"), 102);
    spawnMpv.mockReturnValue(again.proc);
    readings.start();
    await new Promise((r) => setTimeout(r, 80));
    const pauseAt = again.commands.findIndex((c) => c[0] === "set_property" && c[1] === "pause" && c[2] === true);
    const loadAt = again.commands.findIndex((c) => c[0] === "loadfile");
    expect(pauseAt).toBeGreaterThanOrEqual(0); expect(pauseAt).toBeLessThan(loadAt);
  });

  // Two codec switches in quick succession are both survived: the restarted stream attached between.
  it("restart, attached, orphaned again: restarts again, no loss", async () => {
    const readings = scripted(["orphaned", "attached", "orphaned", "attached"]);
    const { sink, spawnMpv, events } = build({ streamState: readings.fn, watchMs: 20 });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    const second = fakeMpv(join(dir, "mpv2.sock"), 102);
    const third = fakeMpv(join(dir, "mpv3.sock"), 103);
    spawnMpv.mockReturnValueOnce(second.proc).mockReturnValueOnce(third.proc);
    await new Promise((r) => setTimeout(r, 200));
    expect(spawnMpv).toHaveBeenCalledTimes(3);
    expect(events.lost).toEqual([]);
  });

  // shelf, 2026-10-09: two codec ticks a second apart paused with a false "The speaker
  // disconnected". A switch Shelf makes itself announces the output change; inside that window
  // a missing output is a transition and an orphaned stream is always re-attached.
  it("rides out back-to-back codec switches it was told about", async () => {
    const readings = scripted(["gone", "orphaned", "gone", "gone", "orphaned", "attached"]);
    const { sink, spawnMpv, events } = build({ streamState: readings.fn, watchMs: 20 });
    sink.expectOutputChange(5000);
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    const two = fakeMpv(join(dir, "mpv2.sock"), 102);
    const three = fakeMpv(join(dir, "mpv3.sock"), 103);
    spawnMpv.mockReturnValueOnce(two.proc).mockReturnValueOnce(three.proc);
    await new Promise((r) => setTimeout(r, 250));
    expect(events.lost).toEqual([]);
    expect(spawnMpv).toHaveBeenCalledTimes(3);
  });

  it("outside a switch window, two missing readings are still the speaker gone", async () => {
    const readings = scripted(["gone", "gone"]);
    const { sink, events } = build({ streamState: readings.fn, watchMs: 20 });
    sink.expectOutputChange(1); // over before the first reading
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    await new Promise((r) => setTimeout(r, 120));
    expect(readings.fn.mock.calls.length).toBeGreaterThan(1);
    expect(events.lost).toEqual([OUTPUT_LOST]);
  });

  it("orphaned again before the restarted stream ever attached is the speaker gone", async () => {
    const readings = scripted(["orphaned", "orphaned"]);
    const { sink, spawnMpv, events } = build({ streamState: readings.fn, watchMs: 20 });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    const again = fakeMpv(join(dir, "mpv2.sock"), 102);
    spawnMpv.mockReturnValue(again.proc);
    await new Promise((r) => setTimeout(r, 120));
    expect(spawnMpv).toHaveBeenCalledTimes(2);
    expect(events.lost).toEqual([OUTPUT_LOST]);
  });

  it("an output with no volume of its own is turned down in mpv, and fed full level", async () => {
    // The owner, 2026-10-20: an Echo has no absolute volume over Bluetooth, so Shelf's slider turns the
    // sound down itself rather than leave the slider greyed ("Volume is set on the speaker")
    const setOutputVolume = vi.fn(async () => {});
    const { sink, mpv } = build({ setOutputVolume, outputVolumeMode: async () => "fixed" });
    await sink.setVolume!(0.3);
    sink.send({ type: "load", streamUrl: "/s/1", positionS: 0, track });
    await tick();
    expect(sink.volumeFixed()).toBe(false);
    expect(setOutputVolume).toHaveBeenLastCalledWith("bluez_output.AA_AA_AA_AA_AA_AA.1", 100);
    expect(mpv.commands).toContainEqual(["set_property", "volume", 30]);
    setOutputVolume.mockClear();
    await sink.setVolume!(0.6);
    await tick();
    expect(mpv.commands).toContainEqual(["set_property", "volume", 60]);
    expect(setOutputVolume).not.toHaveBeenCalled();
    await sink.close();
  });

  it("software volume moves mpv and leaves the output at 100", async () => {
    // "This screen" on the native wall (rust wall stage 3, ruling 5): the Pi's jack has no mixer of
    // its own, and Shelf's level is mpv's, the output staying at full
    const setOutputVolume = vi.fn(async () => {});
    const { sink, mpv } = build({ softVolume: true, setOutputVolume, outputVolumeMode: async () => "fixed" });
    await sink.setVolume!(0.3);
    sink.send({ type: "load", streamUrl: "/s/1", positionS: 0, track });
    await tick();
    expect(sink.volumeFixed()).toBe(false);
    expect(setOutputVolume).toHaveBeenLastCalledWith("bluez_output.AA_AA_AA_AA_AA_AA.1", 100);
    expect(mpv.commands).toContainEqual(["set_property", "volume", 30]);
    await sink.setVolume!(0.6);
    await tick();
    expect(mpv.commands).toContainEqual(["set_property", "volume", 60]);
    expect(setOutputVolume).not.toHaveBeenCalledWith("bluez_output.AA_AA_AA_AA_AA_AA.1", 60);
    await sink.close();
  });

  it("soft volume sets the output to full once and never waits on its volume mode", async () => {
    // stage 3 minor (review A): every level change ran pactl, and the first sound waited on a
    // mode read soft volume has no use for
    const setOutputVolume = vi.fn(async () => {});
    const outputVolumeMode = vi.fn(async () => "hardware" as const);
    const { sink, mpv } = build({ softVolume: true, setOutputVolume, outputVolumeMode });
    sink.send({ type: "load", streamUrl: "/s/1", positionS: 0, track });
    await tick();
    for (const l of [0.2, 0.4, 0.6]) await sink.setVolume!(l);
    await tick();
    expect(setOutputVolume).toHaveBeenCalledTimes(1);
    expect(outputVolumeMode).not.toHaveBeenCalled();
    expect(mpv.commands).toContainEqual(["set_property", "volume", 60]);
    await sink.close();
  });

  it.each(["hardware", "unknown", "error"] as const)("a %s output keeps Shelf's level", async (mode) => {
    {
      const setOutputVolume = vi.fn(async () => {});
      const outputVolumeMode = mode === "error" ? async () => { throw new Error("pactl"); } : async () => mode;
      const { sink } = build({ setOutputVolume, outputVolumeMode });
      await sink.setVolume!(0.3);
      sink.send({ type: "load", streamUrl: "/s/1", positionS: 0, track });
      await tick();
      expect(sink.volumeFixed()).toBe(false);
      expect(setOutputVolume).toHaveBeenLastCalledWith("bluez_output.AA_AA_AA_AA_AA_AA.1", 30);
      await sink.close();
    }
  });

  it("sets the output's own volume, not mpv's", async () => {
    const setOutputVolume = vi.fn(async () => {});
    const { sink, mpv } = build({ setOutputVolume });
    await sink.setVolume!(0.3);
    expect(setOutputVolume).not.toHaveBeenCalled(); // nothing to set until there is an output
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick(); await tick();
    expect(setOutputVolume).toHaveBeenLastCalledWith("bluez_output.AA_AA_AA_AA_AA_AA.1", 30);
    expect(mpv.commands).toContainEqual(["set_property", "volume", 100]);
    await sink.setVolume!(0.5);
    expect(setOutputVolume).toHaveBeenLastCalledWith("bluez_output.AA_AA_AA_AA_AA_AA.1", 50);
    expect(mpv.commands.filter((c) => c[1] === "volume" && c[2] !== 100)).toEqual([]);
  });

  it("reports position and the end of a track", async () => {
    const { sink, mpv, events } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    mpv.push({ event: "property-change", name: "time-pos", data: 42.5 });
    mpv.push({ event: "end-file", reason: "eof" });
    await tick();
    expect(events.pos).toContain(42.5); expect(events.ended).toBe(1);
  });

  describe("gapless and volume levelling", () => {
    const next = { ...track, workId: "h1:def" };
    it("loads with the levelling asked for, and clears anything queued behind", async () => {
      const { sink, mpv } = build();
      expect(sink.gapless).toBe(true);
      sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track, positionS: 12, levelling: "album" });
      await tick();
      const i = mpv.commands.findIndex((c) => c[0] === "loadfile");
      expect(mpv.commands[i]).toEqual(["loadfile", "http://127.0.0.1:8080/api/stream/h1:abc", "replace", "start=12,replaygain=album"]);
      expect(mpv.commands[i + 1]).toEqual(["playlist-clear"]);
      sink.send({ type: "load", streamUrl: "/api/stream/h1:x", track, levelling: "no" });
      await tick();
      expect(mpv.commands).toContainEqual(["loadfile", "http://127.0.0.1:8080/api/stream/h1:x", "replace", "replaygain=no"]);
    });

    it("queues the next song behind the playing one, and forgets it when told", async () => {
      const { sink, mpv } = build();
      sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track, levelling: "album" });
      await tick();
      mpv.commands.length = 0;
      sink.send({ type: "preload", streamUrl: "/api/stream/h1:def", track: next, levelling: "album" });
      await tick();
      expect(mpv.commands).toEqual([["playlist-clear"], ["loadfile", "http://127.0.0.1:8080/api/stream/h1:def", "append", "replaygain=album"]]);
      mpv.commands.length = 0;
      sink.send({ type: "preload" });
      await tick();
      expect(mpv.commands).toEqual([["playlist-clear"]]);
    });

    it("a hand-over sent with the load lands after it, not before", async () => {
      const { sink, mpv } = build();
      sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track, levelling: "track" });
      sink.send({ type: "preload", streamUrl: "/api/stream/h1:def", track: next, levelling: "track" });
      await tick(); await tick();
      const loads = mpv.commands.filter((c) => c[0] === "loadfile" || c[0] === "playlist-clear");
      expect(loads.at(-1)).toEqual(["loadfile", "http://127.0.0.1:8080/api/stream/h1:def", "append", "replaygain=track"]);
      expect(loads.findIndex((c) => c[2] === "replace")).toBeLessThan(loads.length - 1);
    });

    it("running on into the handed-over song reports the end as usual", async () => {
      const { sink, mpv, events } = build();
      sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track });
      sink.send({ type: "preload", streamUrl: "/api/stream/h1:def", track: next });
      await tick();
      mpv.push({ event: "end-file", reason: "eof" });
      await tick();
      expect(events.ended).toBe(1);
    });

    it("prefetches the next stream", () => {
      expect(mpvArgs("o", "/tmp/s.sock")).toContain("--prefetch-playlist=yes");
    });
  });

  // mpv reports time-pos many times a second; the browser reports about four.
  it("reports position at most once per 250 ms, and always the first after a load or seek", async () => {
    let t = 1000;
    const { sink, mpv, events } = build({ now: () => t });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    const pos = (n: number) => mpv.push({ event: "property-change", name: "time-pos", data: n });
    pos(1); pos(1.1); pos(1.2); await tick();
    t += 249; pos(1.3); await tick();
    t += 1; pos(1.4); await tick();
    sink.send({ type: "seek", positionS: 90 }); await tick();
    pos(90); await tick();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:def", track }); await tick();
    pos(0); await tick();
    expect(events.pos).toEqual([1, 1.4, 90, 0]);
  });

  it("a stop or replace is not an ending", async () => {
    const { sink, mpv, events } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    mpv.push({ event: "end-file", reason: "stop" });
    await tick();
    expect(events.ended).toBe(0);
  });

  it("an output that cannot be reached is reported, and mpv is not started", async () => {
    const { sink, events, spawnMpv } = build({ ensureOutput: async () => null });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    expect(events.lost).toEqual([UNREACHABLE]); expect(spawnMpv).not.toHaveBeenCalled();
  });

  it("mpv dying is reported once, and the next load starts a fresh one", async () => {
    const { sink, mpv, events, spawnMpv } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    mpv.die(); await tick();
    expect(events.lost).toEqual([OUTPUT_LOST]);
    mpv.server.close(); const again = fakeMpv(join(dir, "mpv2.sock"));
    spawnMpv.mockReturnValue(again.proc);
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    expect(spawnMpv).toHaveBeenCalledTimes(2);
  });

  it("an audio-output failure is the output going away", async () => {
    const { sink, mpv, events } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    mpv.push({ event: "end-file", reason: "error", file_error: "audio output initialization failed" });
    await tick();
    expect(events.lost).toEqual([OUTPUT_LOST]);
  });

  it("close stops mpv", async () => {
    const { sink, mpv } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    await sink.close!();
    expect(mpv.proc.kill).toHaveBeenCalled();
  });
});

describe("local sink lifecycle", () => {
  it("close during ensureOutput spawns nothing", async () => {
    let release!: (v: string) => void;
    const { sink, spawnMpv } = build({ ensureOutput: () => new Promise((r) => { release = r; }) });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    await sink.close!(); release("out"); await tick();
    expect(spawnMpv).not.toHaveBeenCalled();
  });

  it("close during connect kills the mpv just spawned and reports nothing", async () => {
    let release!: () => void;
    const closeIpc = vi.fn();
    const fake = { command: async () => null, observe() {}, on() {}, close: closeIpc };
    const connect = vi.fn(() => new Promise<never>((r) => { release = () => r(fake as never); }));
    const { sink, mpv, events } = build({ connect: connect as never });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    await sink.close!(); release(); await tick();
    expect(mpv.proc.kill).toHaveBeenCalled(); expect(closeIpc).toHaveBeenCalled(); expect(events.lost).toEqual([]);
  });

  it("an unreachable output is reported on every attempt", async () => {
    const { sink, events } = build({ ensureOutput: async () => null });
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    expect(events.lost).toEqual([UNREACHABLE, UNREACHABLE]);
  });

  it("a track error is a failed track, not a lost output, and mpv stays up", async () => {
    const { sink, mpv, events } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    mpv.push({ event: "end-file", reason: "error", file_error: "loading failed" }); await tick();
    expect(events.failed).toBe(1); expect(events.lost).toEqual([]); expect(mpv.proc.kill).not.toHaveBeenCalled();
  });

  it("a live stream reaching eof is a failure, not an ending", async () => {
    const { sink, mpv, events } = build();
    sink.send({ type: "load", streamUrl: "https://radio.example/live.mp3", track: { ...track, live: true, durationS: null } }); await tick();
    mpv.push({ event: "end-file", reason: "eof" }); await tick();
    expect(events.failed).toBe(1); expect(events.ended).toBe(0);
  });

  it("a stale mpv's exit after a fresh spawn reports nothing", async () => {
    const { sink, mpv, events, spawnMpv } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    mpv.die(); await tick();
    mpv.server.close(); const again = fakeMpv(join(dir, "mpv2.sock"));
    spawnMpv.mockReturnValue(again.proc);
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    events.lost.length = 0;
    mpv.die(); await tick();
    expect(events.lost).toEqual([]);
  });

  it("after a loss and reload the loadfile reaches the new mpv, and the chain recovers", async () => {
    const { sink, mpv, spawnMpv } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track }); await tick();
    mpv.die(); await tick();
    sink.send({ type: "pause" }); await tick(); // rejected/no-op against a dead mpv
    mpv.server.close(); const again = fakeMpv(join(dir, "mpv2.sock"));
    spawnMpv.mockReturnValue(again.proc);
    sink.send({ type: "load", streamUrl: "/api/stream/h1:abc", track, positionS: 5 }); await tick();
    expect(again.commands).toContainEqual(["loadfile", "http://127.0.0.1:8080/api/stream/h1:abc", "replace", "start=5"]);
  });
});

describe("local sink deferred load", () => {
  const load = { type: "load" as const, streamUrl: "/api/stream/h1:abc", track, positionS: 42 };

  it("a load followed by a pause in the same tick connects nothing", async () => {
    const { sink, spawnMpv } = build();
    sink.send(load); sink.send({ type: "pause" }); await tick();
    expect(spawnMpv).not.toHaveBeenCalled();
  });

  it("resume after a deferred load connects and loads at the held position", async () => {
    const { sink, mpv, spawnMpv } = build();
    sink.send(load); sink.send({ type: "pause" }); await tick();
    sink.send({ type: "resume" }); await tick();
    expect(spawnMpv).toHaveBeenCalledTimes(1);
    expect(mpv.commands).toContainEqual(["loadfile", "http://127.0.0.1:8080/api/stream/h1:abc", "replace", "start=42"]);
  });

  it("a deferred pause still pauses an mpv that is already playing, with no new loadfile", async () => {
    const { sink, mpv } = build();
    sink.send(load); await tick();
    const before = mpv.commands.filter((c) => c[0] === "loadfile").length;
    sink.send({ ...load, streamUrl: "/api/stream/h1:next" }); sink.send({ type: "pause" }); await tick();
    expect(mpv.commands).toContainEqual(["set_property", "pause", true]);
    expect(mpv.commands.filter((c) => c[0] === "loadfile")).toHaveLength(before);
    sink.send({ type: "resume" }); await tick();
    expect(mpv.commands.filter((c) => c[0] === "loadfile")).toHaveLength(before + 1);
  });

  it("a load alone connects and loads", async () => {
    const { sink, mpv, spawnMpv } = build();
    sink.send(load); await tick();
    expect(spawnMpv).toHaveBeenCalledTimes(1);
    expect(mpv.commands).toContainEqual(["loadfile", "http://127.0.0.1:8080/api/stream/h1:abc", "replace", "start=42"]);
  });

  it("a seek while deferred moves the start", async () => {
    const { sink, mpv } = build();
    sink.send(load); sink.send({ type: "pause" }); sink.send({ type: "seek", positionS: 90 }); await tick();
    sink.send({ type: "resume" }); await tick();
    expect(mpv.commands).toContainEqual(["loadfile", "http://127.0.0.1:8080/api/stream/h1:abc", "replace", "start=90"]);
  });

  it("a stop while deferred drops the load", async () => {
    const { sink, spawnMpv } = build();
    sink.send(load); sink.send({ type: "pause" }); sink.send({ type: "stop" });
    sink.send({ type: "resume" }); await tick();
    expect(spawnMpv).not.toHaveBeenCalled();
  });

  it("close aborts the signal given to ensureOutput", async () => {
    let signal!: AbortSignal;
    const { sink } = build({ ensureOutput: (s) => { signal = s; return new Promise(() => {}); } });
    sink.send(load); await tick();
    expect(signal.aborted).toBe(false);
    await sink.close!();
    expect(signal.aborted).toBe(true);
  });
});

describe("mpv ipc", () => {
  it("rejects a command after close", async () => {
    const mpv = fakeMpv(join(dir, "i.sock")); await tick();
    const c = await connectMpvIpc(join(dir, "i.sock"), { attempts: 3, delayMs: 10 });
    c.close(); await tick();
    await expect(c.command("get_property", "pause")).rejects.toThrow();
    mpv.server.close();
  });

  it("rejects a command that is never answered", async () => {
    const path = join(dir, "s.sock");
    const server = createServer((s) => { s.on("data", () => {}); }); server.listen(path);
    const c = await connectMpvIpc(path, { attempts: 5, delayMs: 10, commandTimeoutMs: 50 });
    await expect(c.command("get_property", "pause")).rejects.toThrow(/did not answer/);
    c.close(); server.close();
  });
});
