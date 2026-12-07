import type { SonosDevice } from "../sinks/sonos/discover.js";
import type { Sink } from "../sinks/types.js";
import { BROWSER_DESTINATION, type Destination, type Destinations, type LocalTarget } from "./destinations.js";

/**
 * Turning a chosen destination into a live sink, and keeping the player honest about it.
 *
 * The registry knows what exists and what was picked; the player knows how to swap a sink
 * mid-album. This is the piece between them, and it exists because choosing a Sonos is not
 * only a swap: a speaker that fetches for itself owns the position, so something has to poll
 * it and feed that back, and something has to decide what to do when it stops answering.
 */

export interface DestinationRouter {
  list(): Destination[];
  current(): string;
  select(id: string): Promise<{ ok: boolean; reason?: string }>;
  /** Put the wall back where it was, at boot. Never throws; falls back to "This screen". */
  restore(): Promise<void>;
  /**
   * "This screen"'s output appeared, went or changed. Re-applies it when it is the choice, or
   * when it stands in for a speaker not reached yet. True when it swapped the sink.
   */
  screenChanged(): Promise<boolean>;
  stop(): void;
}

export function createDestinationRouter(deps: {
  destinations: Destinations;
  /** "This screen" on a machine with no output to play it from (sinks/none.ts). */
  noOutputSink: Sink;
  makeSonosSink: (device: SonosDevice) => Sink;
  /** A sink for a named output on this machine (a sound card, a Bluetooth speaker). */
  makeLocalSink?: (target: LocalTarget) => Sink;
  /** "This screen": the local sink on the Pi's own output, with software volume. */
  makeScreenSink?: (target: LocalTarget) => Sink;
  setSink: (sink: Sink) => Promise<void>;
  reportPosition: (positionS: number) => void;
  transport: (host: string) => Promise<{ state: string; positionS: number | null }>;
  /**
   * The speaker finished a track, so the queue should advance. Wired to the same `trackEnded`
   * the local sink reaches when mpv ends -- a Sonos has no such event, so this poll is where
   * its end-of-track is noticed.
   */
  onEnded: () => void;
  /**
   * Whether the player currently believes it is playing. The gate that stops a *user* stop or
   * pause -- which also lands the speaker on STOPPED -- from being read as a finished track and
   * silently resuming the queue.
   */
  isPlaying: () => boolean;
  /**
   * The speaker was told to play and never started: it could not fetch or decode the stream.
   * Wired to the same `reportStreamError` the local sink reaches on an error, so a
   * Sonos failure pauses and says why instead of showing "playing" over silence.
   */
  onStuck?: () => void;
  /**
   * Connect a paired Bluetooth speaker and wait for its output; false if it never came up.
   * Used only when one is chosen mid-song -- paused or at boot, the local sink connects on play.
   */
  connectBluetooth?: (address: string) => Promise<boolean>;
  /** What the player has loaded, so a new track has to be seen playing afresh. */
  currentId?: () => string | null;
  /** How many polls in a row without the speaker playing before it counts as stuck. */
  stuckPolls?: number;
  /** How often to ask the speaker where it has got to. */
  pollMs?: number;
  /** How often to retry reaching a remembered-but-undiscovered speaker, and how many times. */
  reconcileMs?: number;
  reconcileTries?: number;
  onError?: (message: string) => void;
}): DestinationRouter {
  const pollMs = deps.pollMs ?? 2000;
  const report = deps.onError ?? ((m: string) => console.error(m));
  // How often, and for how long, to keep trying to reach a remembered speaker that was not yet
  // discovered at boot (SSDP finishes seconds after the server starts). Bounded so a genuinely
  // absent speaker does not spin forever.
  const reconcileMs = deps.reconcileMs ?? 3000;
  const reconcileTries = deps.reconcileTries ?? 20;

  let poll: ReturnType<typeof setInterval> | undefined;
  let reconcile: ReturnType<typeof setTimeout> | undefined;

  const stopPolling = (): void => {
    if (poll) clearInterval(poll);
    poll = undefined;
  };
  const stopReconcile = (): void => {
    if (reconcile) clearTimeout(reconcile);
    reconcile = undefined;
  };

  /**
   * Keep trying to reach a remembered speaker that was not answering yet (typically: discovery
   * had not finished at boot). Each tick refreshes discovery and, once the device appears, swaps
   * the sink to it -- so the wall stops playing to itself and moves to the chosen speaker on its
   * own, without the listener re-picking it. Aborts if the choice changes or the tries run out.
   */
  function scheduleReconcile(id: string, attempt = 0): void {
    stopReconcile();
    reconcile = setTimeout(() => {
      void (async () => {
        if (deps.destinations.selectedId() !== id) return; // the listener changed their mind
        await deps.destinations.refresh().catch(() => {});
        if (deps.destinations.deviceFor(id) || deps.destinations.localTarget(id)) {
          const r = await apply(id).catch(() => ({ ok: false as const }));
          if (r.ok) return; // swapped to the speaker; nothing more to do
        }
        if (attempt + 1 < reconcileTries) scheduleReconcile(id, attempt + 1);
        else report(`destinations: gave up reaching the remembered speaker`);
      })();
    }, reconcileMs);
    reconcile.unref?.();
  }

  /**
   * Ask the speaker where it has got to, and tell the player.
   *
   * Every failure is swallowed on purpose. This runs on a timer, and a speaker that has been
   * switched off or grabbed by the Sonos app is an ordinary event, not an error worth taking
   * the interval down with -- an unhandled rejection in here would stop the wall updating for
   * good, which is worse than a stale progress bar.
   */
  function startPolling(host: string): void {
    stopPolling();
    // A track's end is a PLAYING -> STOPPED transition, so we must have *seen* it playing before
    // a STOPPED counts as "finished". This also swallows the transient STOPPED a speaker reports
    // in the instant after a new URI is loaded but before it starts, which would otherwise skip
    // a track the moment it began.
    let seenPlaying = false;
    // Polls in a row where the player means to play but the speaker has not yet started.
    let notStarted = 0;
    let loaded = deps.currentId?.() ?? null;
    const stuckPolls = deps.stuckPolls ?? 8;
    poll = setInterval(() => {
      void (async () => {
        try {
          const state = await deps.transport(host);
          const id = deps.currentId?.() ?? null;
          if (id !== loaded) {
            // A new track (a skip, a pick): it must be seen playing before its STOPPED means
            // anything, and it gets its own time to start.
            loaded = id;
            seenPlaying = false;
            notStarted = 0;
          }
          // A live stream has no position. Reporting the 0 the device returns would drag the
          // progress bar back to the start once a second. Nor does a stopped speaker: it reads 0
          // the moment a song ends, and passing that on would make a finished song look as if it
          // stopped at 0:00 -- and so never count as played.
          if (typeof state.positionS === "number" && state.state !== "STOPPED") deps.reportPosition(state.positionS);

          if (state.state === "PLAYING" || state.state === "TRANSITIONING") {
            seenPlaying = true;
            notStarted = 0;
          } else if (!seenPlaying && deps.isPlaying()) {
            // Told to play, and still not playing. A speaker that cannot reach or decode the
            // stream sits in STOPPED rather than saying so; after long enough, that is the answer.
            if (++notStarted >= stuckPolls) {
              notStarted = 0;
              deps.onStuck?.();
            }
          } else if (state.state === "STOPPED" && seenPlaying && deps.isPlaying()) {
            // Finished a track. Advance exactly once (reset, so the next track must be seen
            // playing again), and only while the player still means to be playing -- a user
            // stop or pause also lands on STOPPED, and must not be read as a finished track.
            seenPlaying = false;
            deps.onEnded();
          }
        } catch (e) {
          report(`sonos transport: ${e instanceof Error ? e.message : String(e)}`);
        }
      })();
    }, pollMs);
    poll.unref?.();
  }

  /** "This screen": the Pi's own output, or nowhere when this machine has none. */
  function thisScreen(): Sink {
    const target = deps.destinations.screenTarget?.() ?? null;
    if (!target || !deps.makeScreenSink) return deps.noOutputSink;
    // the same output keeps its sink while it is the live one: a new one would restart the song
    const key = target.kind === "output" ? target.output : target.address;
    if (screen?.key !== key) screen = { key, sink: deps.makeScreenSink(target) };
    return screen.sink;
  }

  /** The screen's sink, while it is the live one (the player closes a sink it swaps out). */
  let screen: { key: string; sink: Sink } | null = null;
  let live: Sink | null = null;

  /** Swap to `sink`, unless it is already the live one. */
  async function swap(sink: Sink): Promise<void> {
    if (sink === live) return;
    live = sink;
    if (screen && screen.sink !== sink) screen = null;
    await deps.setSink(sink);
  }

  /** The live sink is "This screen" standing in for a remembered speaker not reached yet. */
  let fallingBack = false;

  /** Swap the sink and start or stop the reconcile loop to match. */
  async function apply(id: string): Promise<{ ok: boolean; reason?: string }> {
    // Any concrete swap settles the destination, so a pending "keep trying" loop is done.
    stopReconcile();
    if (id === BROWSER_DESTINATION) {
      stopPolling();
      await swap(thisScreen());
      fallingBack = false;
      return { ok: true };
    }

    const target = deps.destinations.localTarget(id);
    if (target) {
      if (!deps.makeLocalSink) return { ok: false, reason: "this machine cannot play locally" };
      stopPolling();
      // Choosing (or restoring) only sets the sink. The local sink connects its output when it is
      // asked to play, so a speaker that is switched off can still be chosen and stays chosen.
      await swap(deps.makeLocalSink(target));
      fallingBack = false;
      return { ok: true };
    }

    const device = deps.destinations.deviceFor(id);
    // Remembered but not answering: it has no address worth talking to. Better to say so than
    // to build a sink against a stale host and let every command time out into the void.
    if (!device) return { ok: false, reason: "that speaker is not responding" };

    await swap(deps.makeSonosSink(device));
    fallingBack = false;
    startPolling(device.host);
    return { ok: true };
  }

  return {
    list: () => deps.destinations.list(),
    current: () => deps.destinations.selectedId(),

    async select(id: string): Promise<{ ok: boolean; reason?: string }> {
      // Resolve the sink *before* recording the choice, so a speaker that cannot be driven
      // never becomes the remembered destination. This screen is always taken, even with no
      // output behind it yet: the no-output sink's state says so (audioOutput "none"), and it moves
      // onto the output when one turns up (screenChanged).
      const local = deps.destinations.localTarget(id);
      if (local && !deps.makeLocalSink) return { ok: false, reason: "this machine cannot play locally" };
      const device = id === BROWSER_DESTINATION || local ? null : deps.destinations.deviceFor(id);
      if (id !== BROWSER_DESTINATION && !local && !device) {
        return { ok: false, reason: "that speaker is not responding" };
      }
      // Connect first, so a speaker that cannot be reached leaves the music where it was rather
      // than pausing it on a silent output (spec Section 2) -- and, paused or stopped, so it is
      // ready for play and one that is off says so now, not on play (the owner, 2026-10-29).
      if (local?.kind === "bluetooth" && deps.connectBluetooth
          && deps.destinations.list().find((d) => d.id === id)?.available !== true
          && !(await deps.connectBluetooth(local.address).catch(() => false))) {
        return { ok: false, reason: "Can't reach the speaker" };
      }
      if (!deps.destinations.select(id)) {
        return { ok: false, reason: "that destination is not on offer" };
      }
      return apply(id);
    },

    async restore(): Promise<void> {
      const id = deps.destinations.selectedId();
      const result = await apply(id).catch((e: unknown) => ({
        ok: false as const, reason: e instanceof Error ? e.message : String(e),
      }));
      if (!result.ok) {
        // The remembered speaker is off, or -- usually at boot -- not discovered yet. Play to
        // this screen so the wall is not silent, but keep trying in the background so it moves
        // to the speaker on its own once SSDP finds it, rather than waiting for a re-pick.
        report(`destinations: ${result.reason ?? "unavailable"} — falling back to this screen, will retry`);
        await swap(thisScreen());
        fallingBack = true;
        scheduleReconcile(id);
      }
    },

    async screenChanged(): Promise<boolean> {
      const before = live;
      if (deps.destinations.selectedId() === BROWSER_DESTINATION) await apply(BROWSER_DESTINATION);
      // standing in for a speaker not reached yet: the stand-in moves too, and the speaker is still tried
      else if (fallingBack) await swap(thisScreen());
      return live !== before;
    },

    stop: () => { stopPolling(); stopReconcile(); },
  };
}
