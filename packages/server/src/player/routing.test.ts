import { describe, expect, it, vi } from "vitest";
import { createDestinationRouter } from "./routing.js";
import { BROWSER_DESTINATION, NO_SOUND_OUTPUT, type Destination, type Destinations } from "./destinations.js";
import type { SonosDevice } from "../sinks/sonos/discover.js";
import type { LocalTarget } from "./destinations.js";
import type { Sink } from "../sinks/types.js";

const kitchen: SonosDevice = {
  host: "192.168.1.33", room: "Kitchen", model: "Sonos One", uuid: "RINCON_AAA",
};
const KITCHEN_ID = `sonos:${kitchen.uuid}`;

const fakeSink = (name: string): Sink => ({ name, send: vi.fn() });

function build(over: Partial<{
  selected: string;
  device: SonosDevice | null;
  localTarget: LocalTarget | null;
  noLocalSink: boolean;
  selectOk: boolean;
  transport: () => Promise<{ state: string; positionS: number | null }>;
  isPlaying: () => boolean;
  currentId: () => string | null;
  connectBluetooth: (address: string) => Promise<boolean>;
  listed: Destination[];
  screen: () => LocalTarget | null;
}> = {}) {
  let selected = over.selected ?? BROWSER_DESTINATION;
  const destinations: Destinations = {
    list: (): Destination[] => over.listed ?? [],
    selectedId: () => selected,
    select: vi.fn((id: string) => {
      if (over.selectOk === false) return false;
      selected = id;
      return true;
    }),
    deviceFor: () => (over.device === undefined ? kitchen : over.device),
    outputFor: () => null,
    localTarget: () => over.localTarget ?? null,
    screenTarget: () => over.screen?.() ?? null,
    bluetoothOutput: async () => null,
    refresh: vi.fn(async () => {}),
    refreshBluetooth: vi.fn(async () => {}),
    start: vi.fn(), stop: vi.fn(),
  };

  const none = fakeSink("none");
  const setSink = vi.fn(async (_s: Sink) => {});
  const made: string[] = [];
  const reported: number[] = [];
  let ended = 0;
  let stuck = 0;

  const router = createDestinationRouter({
    destinations,
    noOutputSink: none,
    makeSonosSink: (device) => { made.push(device.host); return fakeSink(`sonos:${device.room}`); },
    ...(over.noLocalSink ? {} : { makeLocalSink: (t: LocalTarget) => { made.push(t.name); return fakeSink(`local:${t.name}`); } }),
    makeScreenSink: (t: LocalTarget) => { made.push(`screen:${t.kind === "output" ? t.output : t.address}`); return fakeSink("screen"); },
    setSink,
    reportPosition: (p) => reported.push(p),
    transport: over.transport ?? (async () => ({ state: "PLAYING", positionS: 12 })),
    onEnded: () => { ended += 1; },
    isPlaying: over.isPlaying ?? (() => true),
    onStuck: () => { stuck += 1; },
    ...(over.currentId ? { currentId: over.currentId } : {}),
    ...(over.connectBluetooth ? { connectBluetooth: over.connectBluetooth } : {}),
    stuckPolls: 3,
    pollMs: 1000,
    onError: () => {},
  });

  return { router, destinations, setSink, made, reported, none, endedCount: () => ended, stuckCount: () => stuck };
}

describe("this screen is the Pi's own output, wall or no wall (2026-10-27)", () => {
  const jack: LocalTarget = { kind: "output", output: "alsa_output.platform-fe00b840.mailbox.stereo-fallback", name: "This screen" };
  const screenSink = (t: { setSink: { mock: { lastCall?: [Sink] } } }) => t.setSink.mock.lastCall?.[0].name;

  it("at boot, this screen goes to the Pi's output straight away, with no wall connected", async () => {
    // it waited for the wall to claim the screen: every update started a few seconds silent
    const t = build({ screen: () => jack });
    await t.router.restore();
    expect(screenSink(t)).toBe("screen");
    expect(t.made).toContain(`screen:${jack.kind === "output" ? jack.output : ""}`);
  });

  it("at boot, a speaker that cannot be reached falls back to the Pi's output and is still tried", async () => {
    const t = build({ selected: KITCHEN_ID, device: null, screen: () => jack });
    await t.router.restore();
    expect(screenSink(t)).toBe("screen");
    expect(t.router.current()).toBe(KITCHEN_ID);
    t.router.stop();
  });

  it("with no output on this machine, this screen is the no-output sink", async () => {
    const t = build({ screen: () => null });
    await t.router.restore();
    expect(t.setSink).toHaveBeenLastCalledWith(t.none);
  });

  it("the output turning up after boot moves this screen onto it, once", async () => {
    let out: LocalTarget | null = null;
    const t = build({ screen: () => out });
    await t.router.restore();
    expect(t.setSink).toHaveBeenLastCalledWith(t.none);
    out = jack;
    expect(await t.router.screenChanged()).toBe(true);
    expect(screenSink(t)).toBe("screen");
    expect(await t.router.screenChanged()).toBe(false);
  });

  it("a boot stand-in for an unreachable speaker moves onto an output that turns up later", async () => {
    let out: LocalTarget | null = null;
    const t = build({ selected: KITCHEN_ID, device: null, screen: () => out });
    await t.router.restore();
    expect(t.setSink).toHaveBeenLastCalledWith(t.none);
    out = jack;
    await t.router.screenChanged();
    expect(screenSink(t)).toBe("screen");
    expect(t.router.current()).toBe(KITCHEN_ID);
    t.router.stop();
  });

  it("choosing this screen again keeps the music where it is", async () => {
    // stage 3 minor (review A): every pick built a new mpv sink, restarting the song
    const t = build({ screen: () => jack });
    await t.router.select(BROWSER_DESTINATION);
    const calls = t.setSink.mock.calls.length;
    await t.router.select(BROWSER_DESTINATION);
    await t.router.screenChanged();
    expect(t.setSink.mock.calls.length).toBe(calls);
    expect(t.made.filter((m) => m.startsWith("screen:"))).toHaveLength(1);
  });

  it("a screen sink given up for a speaker is made afresh on the way back", async () => {
    const t = build({ screen: () => jack });
    await t.router.select(BROWSER_DESTINATION);
    await t.router.select("sonos:RINCON_K");
    await t.router.select(BROWSER_DESTINATION);
    expect(t.made.filter((m) => m.startsWith("screen:"))).toHaveLength(2);
    expect(screenSink(t)).toBe("screen");
  });

  it("this screen can always be chosen again, onto the no-output sink when there is no output yet", async () => {
    // review (2026-10-27): refusing it left no way back from a speaker on the Mac stack, or on the
    // Pi before boot's first read of the outputs, and the e2e fixture could not pin it; the
    // no-output sink's state says there is no sound instead (audioOutput "none")
    const t = build({ selected: KITCHEN_ID, screen: () => null, listed: [{ id: BROWSER_DESTINATION, kind: "browser", name: "This screen", detail: NO_SOUND_OUTPUT, available: false, selected: false }] });
    expect(await t.router.select(BROWSER_DESTINATION)).toEqual({ ok: true });
    expect(t.router.current()).toBe(BROWSER_DESTINATION);
    expect(t.setSink).toHaveBeenLastCalledWith(t.none);
    const ok = build({ screen: () => jack, listed: [{ id: BROWSER_DESTINATION, kind: "browser", name: "This screen", detail: "Headphone jack", available: true, selected: false }] });
    expect((await ok.router.select(BROWSER_DESTINATION)).ok).toBe(true);
  });

  it("the screen output changing with another speaker chosen leaves it alone", async () => {
    let out: LocalTarget | null = null;
    const t = build({ screen: () => out });
    await t.router.select(KITCHEN_ID);
    const calls = t.setSink.mock.calls.length;
    out = jack;
    await t.router.screenChanged();
    expect(t.setSink.mock.calls.length).toBe(calls);
  });
});

describe("choosing where the music comes out", () => {
  it("puts this screen back when it is chosen", async () => {
    const { router, setSink, none } = build({ selected: KITCHEN_ID });
    const r = await router.select(BROWSER_DESTINATION);
    expect(r.ok).toBe(true);
    expect(setSink).toHaveBeenCalledWith(none);
  });

  it("builds a Sonos sink for the speaker behind the id", async () => {
    const { router, setSink, made } = build();
    const r = await router.select(KITCHEN_ID);
    expect(r.ok).toBe(true);
    expect(made).toEqual(["192.168.1.33"]);
    expect(vi.mocked(setSink).mock.calls[0]![0]!.name).toBe("sonos:Kitchen");
  });

  it("refuses an id the registry does not know, and changes nothing", async () => {
    const { router, setSink } = build({ selectOk: false });
    const r = await router.select("sonos:RINCON_NOPE");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/not/i);
    expect(setSink).not.toHaveBeenCalled();
  });

  /**
   * A speaker that is remembered but switched off has no address to talk to. Saying so beats
   * building a sink against a stale host and letting every command time out silently.
   */
  it("refuses a speaker that is not answering, rather than driving a stale address", async () => {
    const { router, setSink } = build({ device: null });
    const r = await router.select(KITCHEN_ID);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/not responding|unavailable/i);
    expect(setSink).not.toHaveBeenCalled();
  });

  /**
   * The player is server-authoritative, but a Sonos decodes on its own -- position lives in
   * the speaker. Without feeding it back, the wall's progress bar sits still while music plays.
   */
  it("feeds the speaker's own position back into the player", async () => {
    vi.useFakeTimers();
    try {
      const { router, reported } = build();
      await router.select(KITCHEN_ID);
      await vi.advanceTimersByTimeAsync(1000);
      expect(reported).toContain(12);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops polling once the music is coming out of the wall again", async () => {
    vi.useFakeTimers();
    try {
      const { router, reported } = build();
      await router.select(KITCHEN_ID);
      await vi.advanceTimersByTimeAsync(1000);
      const seen = reported.length;

      await router.select(BROWSER_DESTINATION);
      await vi.advanceTimersByTimeAsync(5000);
      expect(reported.length).toBe(seen);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wedge when the speaker stops answering mid-track", async () => {
    vi.useFakeTimers();
    try {
      let fail = false;
      const { router, reported } = build({
        transport: async () => {
          if (fail) throw new Error("EHOSTUNREACH");
          return { state: "PLAYING", positionS: 5 };
        },
      });
      await router.select(KITCHEN_ID);
      await vi.advanceTimersByTimeAsync(1000);
      expect(reported).toContain(5);
      const seen = reported.length;

      // The speaker is unplugged. The poll must keep its footing rather than throw into the
      // timer, because an unhandled rejection here stops the wall updating for good.
      fail = true;
      await vi.advanceTimersByTimeAsync(3000);
      expect(reported.length).toBe(seen);

      // And it must still be running when the speaker comes back, which is the real proof it
      // was never taken down.
      fail = false;
      await vi.advanceTimersByTimeAsync(1000);
      expect(reported.length).toBeGreaterThan(seen);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a position the speaker cannot give, rather than reporting zero", async () => {
    vi.useFakeTimers();
    try {
      const { router, reported } = build({
        transport: async () => ({ state: "PLAYING", positionS: null }),
      });
      await router.select(KITCHEN_ID);
      await vi.advanceTimersByTimeAsync(2000);
      // A live stream has no position. Feeding 0 back would drag the progress bar to the start.
      expect(reported).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores the remembered destination on boot, without a request", async () => {
    const { router, made } = build({ selected: KITCHEN_ID });
    await router.restore();
    expect(made).toEqual(["192.168.1.33"]);
  });

  it("falls back to this screen when the remembered speaker is gone at boot", async () => {
    const { router, setSink, none, made } = build({ selected: KITCHEN_ID, device: null });
    await router.restore();
    // Better a wall that plays than a wall pointed at a speaker that is not there.
    expect(made).toEqual([]);
    expect(setSink).toHaveBeenCalledWith(none);
    router.stop();
  });

  it("reconciles to a remembered speaker discovered after boot", async () => {
    vi.useFakeTimers();
    // Kitchen is the saved choice but not discovered yet; it appears after a refresh.
    let discovered = false;
    const destinations = {
      list: () => [], selectedId: () => KITCHEN_ID,
      select: () => true,
      deviceFor: (id: string) => (discovered && id === KITCHEN_ID ? kitchen : null),
      localTarget: () => null,
      refresh: vi.fn(async () => { discovered = true; }),
      start: vi.fn(), stop: vi.fn(),
    } as unknown as Destinations;
    const setSink = vi.fn(async (_s: Sink) => {});
    const made: string[] = [];
    const router = createDestinationRouter({
      destinations, noOutputSink: fakeSink("none"),
      makeSonosSink: (d) => { made.push(d.host); return fakeSink(`sonos:${d.room}`); },
      setSink, reportPosition: () => {}, transport: async () => ({ state: "STOPPED", positionS: 0 }),
      onEnded: () => {}, isPlaying: () => false, reconcileMs: 1000, pollMs: 5000, onError: () => {},
    });

    await router.restore();
    // Fell back to this screen, no Sonos sink built yet.
    expect(made).toEqual([]);
    // The reconcile tick refreshes discovery, finds Kitchen, and swaps to it.
    await vi.advanceTimersByTimeAsync(1000);
    expect((destinations.refresh as ReturnType<typeof vi.fn>)).toHaveBeenCalled();
    expect(made).toEqual([kitchen.host]);
    router.stop();
    vi.useRealTimers();
  });

  describe("advancing when a Sonos finishes a track", () => {
    const states = (seq: string[]) => {
      let i = 0;
      return async () => ({ state: seq[Math.min(i++, seq.length - 1)]!, positionS: 1 });
    };

    it("advances on a PLAYING -> STOPPED transition, once", async () => {
      vi.useFakeTimers();
      const b = build({ selected: BROWSER_DESTINATION, transport: states(["PLAYING", "STOPPED", "STOPPED"]) });
      await b.router.select(KITCHEN_ID);
      await vi.advanceTimersByTimeAsync(1000); // PLAYING -> seenPlaying
      await vi.advanceTimersByTimeAsync(1000); // STOPPED -> ended
      await vi.advanceTimersByTimeAsync(1000); // STOPPED again -> no re-fire
      expect(b.endedCount()).toBe(1);
      b.router.stop();
      vi.useRealTimers();
    });

    it("reports the end with the position the song reached, not the 0 a stopped speaker reads", async () => {
      vi.useFakeTimers();
      let i = 0;
      const seq = [{ state: "PLAYING", positionS: 276 }, { state: "STOPPED", positionS: 0 }];
      const b = build({ selected: BROWSER_DESTINATION, transport: async () => seq[Math.min(i++, 1)]! });
      await b.router.select(KITCHEN_ID);
      await vi.advanceTimersByTimeAsync(2000);
      expect(b.endedCount()).toBe(1);
      expect(b.reported).toEqual([276]);
      b.router.stop();
      vi.useRealTimers();
    });

    it("does not advance on a STOPPED it never saw playing (start-of-track transient)", async () => {
      vi.useFakeTimers();
      const b = build({ selected: BROWSER_DESTINATION, transport: states(["STOPPED", "STOPPED"]) });
      await b.router.select(KITCHEN_ID);
      await vi.advanceTimersByTimeAsync(2000);
      expect(b.endedCount()).toBe(0);
      b.router.stop();
      vi.useRealTimers();
    });

    it("does not advance when the player is not playing (a user stop or pause)", async () => {
      vi.useFakeTimers();
      const b = build({
        selected: BROWSER_DESTINATION, isPlaying: () => false,
        transport: states(["PLAYING", "STOPPED"]),
      });
      await b.router.select(KITCHEN_ID);
      await vi.advanceTimersByTimeAsync(2000);
      expect(b.endedCount()).toBe(0);
      b.router.stop();
      vi.useRealTimers();
    });
  });

  describe("a Sonos that never starts", () => {
    const states = (seq: string[]) => {
      let i = 0;
      return async () => ({ state: seq[Math.min(i++, seq.length - 1)]!, positionS: 0 });
    };

    it("is reported once it has sat stopped long enough while the player means to play", async () => {
      vi.useFakeTimers();
      const b = build({ selected: BROWSER_DESTINATION, transport: states(["STOPPED"]) });
      await b.router.select(KITCHEN_ID);
      await vi.advanceTimersByTimeAsync(2000);
      expect(b.stuckCount()).toBe(0); // a slow start is not a failure
      await vi.advanceTimersByTimeAsync(1000);
      expect(b.stuckCount()).toBe(1);
      expect(b.endedCount()).toBe(0);
      b.router.stop();
      vi.useRealTimers();
    });

    it("is never reported while paused, or once it has started", async () => {
      vi.useFakeTimers();
      const paused = build({ selected: BROWSER_DESTINATION, isPlaying: () => false, transport: states(["STOPPED"]) });
      await paused.router.select(KITCHEN_ID);
      const started = build({ selected: BROWSER_DESTINATION, transport: states(["STOPPED", "PLAYING", "PAUSED_PLAYBACK"]) });
      await started.router.select(KITCHEN_ID);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(paused.stuckCount()).toBe(0);
      expect(started.stuckCount()).toBe(0);
      paused.router.stop(); started.router.stop();
      vi.useRealTimers();
    });

    it("gives a new track its own start: a skip's STOPPED is not read as the new one ending", async () => {
      vi.useFakeTimers();
      let id = "a";
      const b = build({ selected: BROWSER_DESTINATION, currentId: () => id, transport: states(["PLAYING", "STOPPED", "PLAYING"]) });
      await b.router.select(KITCHEN_ID);
      await vi.advanceTimersByTimeAsync(1000); // a playing
      id = "b";                                 // skipped
      await vi.advanceTimersByTimeAsync(1000); // b's load transient: STOPPED
      await vi.advanceTimersByTimeAsync(1000); // b playing
      expect(b.endedCount()).toBe(0);
      b.router.stop();
      vi.useRealTimers();
    });
  });
});

const echoTarget = { kind: "bluetooth" as const, address: "AA:AA:AA:AA:AA:AA", name: "Echo" };
const ECHO_ID = "bluetooth:AA:AA:AA:AA:AA:AA";

describe("local destinations", () => {
  it("choosing a Bluetooth speaker swaps to a local sink without needing it connected yet", async () => {
    const { router, setSink, made } = build({ localTarget: echoTarget });
    expect(await router.select(ECHO_ID)).toEqual({ ok: true });
    expect(made).toContain("Echo");
    expect(setSink).toHaveBeenCalledWith(expect.objectContaining({ name: "local:Echo" }));
  });

  it("restore keeps a remembered Bluetooth speaker even when it is off -- no fallback, no retry loop", async () => {
    const { router, setSink } = build({ selected: ECHO_ID, localTarget: echoTarget });
    await router.restore();
    expect(setSink).toHaveBeenCalledTimes(1);
    expect(setSink.mock.calls[0]![0].name).toBe("local:Echo");
  });

  // Spec Section 2: choose -> connect -> switch, and a failed connect leaves the output alone.
  it("while playing, connects an unconnected speaker before switching to it", async () => {
    const connectBluetooth = vi.fn(async () => true);
    const { router, setSink, destinations } = build({ localTarget: echoTarget, connectBluetooth, isPlaying: () => true });
    expect(await router.select(ECHO_ID)).toEqual({ ok: true });
    expect(connectBluetooth).toHaveBeenCalledWith("AA:AA:AA:AA:AA:AA");
    expect(destinations.select).toHaveBeenCalledWith(ECHO_ID);
    expect(setSink).toHaveBeenCalledWith(expect.objectContaining({ name: "local:Echo" }));
  });

  it("while playing, refuses a speaker that will not connect, without recording or switching", async () => {
    const { router, setSink, destinations } = build({
      localTarget: echoTarget, connectBluetooth: async () => false, isPlaying: () => true,
    });
    expect(await router.select(ECHO_ID)).toEqual({ ok: false, reason: "Can't reach the speaker" });
    expect(destinations.select).not.toHaveBeenCalled();
    expect(setSink).not.toHaveBeenCalled();
  });

  it("while playing, does not reconnect a speaker that is already connected", async () => {
    const connectBluetooth = vi.fn(async () => false);
    const listed: Destination[] = [{ id: ECHO_ID, kind: "local", name: "Echo (Bluetooth)", detail: "Bluetooth",
      available: true, selected: false, connectable: true }];
    const { router } = build({ localTarget: echoTarget, connectBluetooth, isPlaying: () => true, listed });
    expect(await router.select(ECHO_ID)).toEqual({ ok: true });
    expect(connectBluetooth).not.toHaveBeenCalled();
  });

  // The owner 2026-10-29: "connect on choosing" -- paused or stopped too, so the speaker is ready for
  // play and one that is off says so at once rather than on play
  it("while paused, connects the speaker on choosing it too", async () => {
    const connectBluetooth = vi.fn(async () => true);
    const { router, setSink } = build({ localTarget: echoTarget, connectBluetooth, isPlaying: () => false });
    expect(await router.select(ECHO_ID)).toEqual({ ok: true });
    expect(connectBluetooth).toHaveBeenCalledWith("AA:AA:AA:AA:AA:AA");
    expect(setSink).toHaveBeenCalledWith(expect.objectContaining({ name: "local:Echo" }));
  });

  it("while paused, a speaker that will not connect is refused and not recorded", async () => {
    const { router, setSink, destinations } = build({
      localTarget: echoTarget, connectBluetooth: async () => false, isPlaying: () => false,
    });
    expect(await router.select(ECHO_ID)).toEqual({ ok: false, reason: "Can't reach the speaker" });
    expect(destinations.select).not.toHaveBeenCalled();
    expect(setSink).not.toHaveBeenCalled();
  });

  it("an unknown local id is refused", async () => {
    const { router } = build({ localTarget: null, device: null });
    expect(await router.select("local:nothing")).toMatchObject({ ok: false });
  });
});

describe("local destinations: availability", () => {
  it("refuses a local target, without recording it, when this machine cannot play locally", async () => {
    const { router, destinations } = build({ localTarget: echoTarget, noLocalSink: true });
    expect(await router.select(ECHO_ID)).toMatchObject({ ok: false });
    expect(destinations.select).not.toHaveBeenCalled();
  });

  it("a remembered local output that appears after boot is applied on reconcile", async () => {
    vi.useFakeTimers();
    let present = false;
    const destinations = {
      selectedId: () => "local:card", select: vi.fn(() => true),
      deviceFor: () => null,
      localTarget: () => (present ? { kind: "output" as const, output: "alsa_card", name: "Card" } : null),
      refresh: vi.fn(async () => { present = true; }),
      list: () => [], start: vi.fn(), stop: vi.fn(),
    } as unknown as Destinations;
    const setSink = vi.fn(async (_s: Sink) => {});
    const router = createDestinationRouter({
      destinations, noOutputSink: fakeSink("none"), makeSonosSink: () => fakeSink("s"),
      makeLocalSink: (t) => fakeSink(`local:${t.name}`),
      setSink, reportPosition: () => {}, transport: async () => ({ state: "STOPPED", positionS: 0 }),
      onEnded: () => {}, isPlaying: () => false, reconcileMs: 1000, onError: () => {},
    });
    await router.restore();
    expect(setSink.mock.calls.map((c) => c[0].name)).toEqual(["none"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(setSink.mock.calls.map((c) => c[0].name)).toEqual(["none", "local:Card"]);
    router.stop();
    vi.useRealTimers();
  });
});
