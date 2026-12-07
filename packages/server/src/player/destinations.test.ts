import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { BROWSER_DESTINATION, HIFIBERRY_REMINDER_ID, bluetoothId, createDestinations } from "./destinations.js";
import type { SonosDevice } from "../sinks/sonos/discover.js";

let dir: string; let db: Database;

const kitchen: SonosDevice = {
  host: "192.168.1.33", room: "Kitchen", model: "Sonos One", uuid: "RINCON_AAA",
};
const study: SonosDevice = {
  host: "192.168.1.34", room: "Study", model: "Sonos Play:1", uuid: "RINCON_BBB",
};

const build = (found: SonosDevice[] = []) => {
  const discover = vi.fn(async () => found);
  return { discover, dests: createDestinations({ db, discover }) };
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-dest-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

describe("destinations", () => {
  it("always offers this screen, selected until something else is chosen", () => {
    const { dests } = build();
    const list = dests.list();
    expect(list[0]!.id).toBe(BROWSER_DESTINATION);
    expect(list[0]!.selected).toBe(true);
  });

  it("on a machine with no sound output this screen is listed but unavailable, and says why", () => {
    // the Mac stack: nothing plays "This screen" there, so it must not pretend to (2026-10-27)
    const { dests } = build();
    expect(dests.list()[0]).toMatchObject({ name: "This screen", detail: "No sound output on this machine", available: false });
    expect(dests.screenTarget()).toBeNull();
  });

  it("lists speakers discovery has found, by the room name a person recognises", async () => {
    const { dests } = build([kitchen, study]);
    await dests.refresh();

    expect(dests.list().map((d) => d.name)).toEqual(["This screen", "HiFiBerry", "Kitchen", "Study"]);
    expect(dests.list().map((d) => d.kind)).toEqual(["browser", "local", "sonos", "sonos"]);
  });

  /**
   * A Sonos keeps its RINCON id forever and its IP only until the next DHCP lease. Remembering
   * the address would silently point at whatever took the lease, which on a home network could
   * be any device at all.
   */
  it("remembers a speaker by its RINCON id, not its address", async () => {
    const { dests } = build([kitchen]);
    await dests.refresh();
    dests.select(`sonos:${kitchen.uuid}`);

    // Same speaker, new lease.
    const moved = { ...kitchen, host: "192.168.1.99" };
    const again = createDestinations({ db, discover: vi.fn(async () => [moved]) });
    await again.refresh();

    expect(again.selectedId()).toBe(`sonos:${kitchen.uuid}`);
    expect(again.deviceFor(again.selectedId())?.host).toBe("192.168.1.99");
  });

  it("survives a restart -- the wall comes back playing to the same speaker", async () => {
    const { dests } = build([kitchen]);
    await dests.refresh();
    dests.select(`sonos:${kitchen.uuid}`);

    const after = createDestinations({ db, discover: vi.fn(async () => [kitchen]) });
    expect(after.selectedId()).toBe(`sonos:${kitchen.uuid}`);
  });

  /**
   * Step 4 of the plan: "handle the speaker vanishing without wedging". A speaker that is off,
   * or that the Sonos app has taken over, must not erase the choice -- it comes back.
   */
  it("keeps showing a chosen speaker that has gone quiet, marked unavailable", async () => {
    const { dests } = build([kitchen]);
    await dests.refresh();
    dests.select(`sonos:${kitchen.uuid}`);

    const gone = createDestinations({ db, discover: vi.fn(async () => []) });
    await gone.refresh();

    const entry = gone.list().find((d) => d.id === `sonos:${kitchen.uuid}`);
    expect(entry, "the chosen speaker must still be listed when it is off").toBeDefined();
    expect(entry!.available).toBe(false);
    expect(entry!.selected).toBe(true);
    expect(entry!.name).toBe("Kitchen");
  });

  it("does not list an unchosen speaker that has gone away", async () => {
    const { dests } = build([kitchen, study]);
    await dests.refresh();

    const one = createDestinations({ db, discover: vi.fn(async () => [kitchen]) });
    await one.refresh();
    expect(one.list().map((d) => d.name)).toEqual(["This screen", "HiFiBerry", "Kitchen"]);
  });

  it("one empty discovery does not forget a speaker: the link changing (2026-10-27 cable test)", async () => {
    // The search that ran while the cable was out found nothing; the Sonos was then unknown for a
    // whole minute and could not be handed the new address.
    const answers: SonosDevice[][] = [[kitchen], [], []];
    const dests = createDestinations({ db, discover: vi.fn(async () => answers.shift() ?? []) });
    await dests.refresh();
    await dests.refresh();
    expect(dests.deviceFor(`sonos:${kitchen.uuid}`)).toEqual(kitchen);
    await dests.refresh();
    expect(dests.deviceFor(`sonos:${kitchen.uuid}`), "two misses in a row: gone").toBeNull();
  });

  it("refuses a destination that is not on offer, rather than selecting nothing", async () => {
    const { dests } = build([kitchen]);
    await dests.refresh();
    expect(dests.select("sonos:RINCON_NOPE")).toBe(false);
    expect(dests.selectedId()).toBe(BROWSER_DESTINATION);
  });

  it("can always be put back on the wall", async () => {
    const { dests } = build([kitchen]);
    await dests.refresh();
    dests.select(`sonos:${kitchen.uuid}`);
    expect(dests.select(BROWSER_DESTINATION)).toBe(true);
    expect(dests.selectedId()).toBe(BROWSER_DESTINATION);
  });

  it("hands back the device to build a sink from, and nothing for the browser", async () => {
    const { dests } = build([kitchen]);
    await dests.refresh();
    expect(dests.deviceFor(`sonos:${kitchen.uuid}`)).toEqual(kitchen);
    expect(dests.deviceFor(BROWSER_DESTINATION)).toBeNull();
  });

  /**
   * SSDP takes seconds. Doing it inside a request would make the destinations list the slowest
   * thing on the wall, and doing it on a timer means the answer is already there when asked.
   */
  it("discovers on a timer rather than per request", async () => {
    vi.useFakeTimers();
    try {
      const discover = vi.fn(async () => [kitchen]);
      const dests = createDestinations({ db, discover, refreshMs: 30_000 });
      dests.start();
      expect(discover).toHaveBeenCalledTimes(1); // once immediately, so the first ask is warm

      await vi.advanceTimersByTimeAsync(30_000);
      expect(discover).toHaveBeenCalledTimes(2);

      dests.stop();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(discover).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("survives discovery failing -- the wall still lists itself", async () => {
    const dests = createDestinations({ db, discover: vi.fn(async () => { throw new Error("no socket"); }) });
    await expect(dests.refresh()).resolves.toBeUndefined();
    expect(dests.list().map((d) => d.id)).toEqual([BROWSER_DESTINATION, HIFIBERRY_REMINDER_ID]);
  });
});

/**
 * A HiFiBerry card and a paired Bluetooth speaker are the same kind of thing once pairing is
 * done: a named output this machine opens. That is the distinction P10 turns on -- choosing
 * between them is device selection, not a new sink.
 *
 * Built against a stub because the server is in a container and PipeWire is a user session on
 * the host, with no socket between them yet. The routing, the registry and the picker are all
 * real; only the last hop is pretended, and it swaps for `createPactlDevices` with one setting.
 */
describe("this machine's own outputs", () => {
  const card = {
    id: "alsa_output.platform-soc_sound.stereo-fallback",
    name: "HiFiBerry", kind: "analogue" as const, isDefault: true,
  };
  const speaker = {
    id: "bluez_output.E4_5F_01_0F_52_67.1",
    name: "E4:5F:01:0F:52:67", kind: "bluetooth" as const, isDefault: false,
  };
  const withOutputs = (devices = [card, speaker]) => createDestinations({
    db, discover: vi.fn(async () => []),
    audioDevices: { list: async () => devices },
  });

  /** "This screen" is the Pi's own output whenever it has one, wall or no wall (2026-10-27). */
  const jack = {
    id: "alsa_output.platform-fe00b840.mailbox.stereo-fallback",
    name: "fe00b840", kind: "analogue" as const, isDefault: false,
  };
  const onScreen = (devices = [card, speaker], all = [...devices, jack]) => createDestinations({
    db, discover: vi.fn(async () => []),
    audioDevices: { list: async () => devices, listAll: async () => all },
  });

  it("this screen is listed once, named for the screen output, with no wall connected at all", async () => {
    const d = onScreen();
    await d.refresh();
    const list = d.list();
    const screen = list.find((x) => x.id === BROWSER_DESTINATION)!;
    expect(screen).toMatchObject({ name: "This screen", detail: "HiFiBerry", available: true });
    expect(list.some((x) => x.id === `local:${card.id}`)).toBe(false);
    expect(d.screenTarget()).toEqual({ kind: "output", output: card.id, name: "This screen" });
  });

  it("on a Pi without the HiFiBerry this screen is the headphone jack", async () => {
    const d = onScreen([speaker]);
    await d.refresh();
    expect(d.list().find((x) => x.id === BROWSER_DESTINATION)).toMatchObject({ detail: "Headphone jack", available: true });
  });

  it("a saved choice of the screen's own output shows as this screen", async () => {
    // stage 3 minor (review A): the output picked on the web wall is hidden (it is This screen),
    // so the picker showed nothing selected
    const d = onScreen();
    await d.refresh();
    expect(d.select(`local:${card.id}`)).toBe(true);
    const list = d.list();
    expect(list.find((x) => x.id === BROWSER_DESTINATION)?.selected).toBe(true);
    expect(list.filter((x) => x.selected)).toHaveLength(1);
  });

  it("with no screen output this screen is offered but unavailable", async () => {
    const d = onScreen([speaker], [speaker]);
    await d.refresh();
    expect(d.list().find((x) => x.id === BROWSER_DESTINATION)).toMatchObject({ detail: "No sound output on this machine", available: false });
    expect(d.screenTarget()).toBeNull();
  });

  it("says when the screen output first appears or changes, and only then", async () => {
    // review A (critical): the native wall's claim at boot lands before the outputs are read; the
    // screen output turning up later must move "This screen" onto it
    let all = [speaker];
    const changed = vi.fn();
    const d = createDestinations({
      db, discover: vi.fn(async () => []),
      audioDevices: { list: async () => [speaker], listAll: async () => all },
      onScreenChanged: changed,
    });
    await d.refresh();
    expect(changed).not.toHaveBeenCalled();
    all = [speaker, jack];
    await d.refresh();
    expect(changed).toHaveBeenCalledTimes(1);
    await d.refresh();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("one missed read of the outputs does not take this screen away", async () => {
    // review D: a pactl read that failed or came back empty moved the music to the native
    // wall (which plays nothing) for up to a minute
    let all: typeof speaker[] = [speaker, jack];
    const changed = vi.fn();
    const d = createDestinations({
      db, discover: vi.fn(async () => []),
      audioDevices: { list: async () => [speaker], listAll: async () => all },
      onScreenChanged: changed,
    });
    await d.refresh();
    expect(changed).toHaveBeenCalledTimes(1);
    all = [];
    await d.refresh();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(d.screenTarget()).toMatchObject({ output: jack.id });
    all = [speaker, jack];
    await d.refresh();
    all = [];
    await d.refresh();
    await d.refresh();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(d.screenTarget()).toBeNull();
  });

  it("offers a paired speaker alongside this screen, which is the card", async () => {
    const d = withOutputs();
    await d.refresh();
    expect(d.list().map((x) => x.kind)).toEqual(["browser", "local"]);
  });

  it("says a Bluetooth speaker is Bluetooth, since its name is only a MAC", async () => {
    const d = withOutputs();
    await d.refresh();
    const bt = d.list().find((x) => x.id.includes("bluez"))!;
    expect(bt.name).toBe("E4:5F:01:0F:52:67 (Bluetooth)");
  });

  /**
   * Not a disclaimer. A2DP is lossy and audibly delayed -- fine for a kitchen speaker, wrong
   * as the wall's main output -- and saying so where the choice is made beats someone
   * discovering it and concluding the whole thing sounds bad.
   */
  it("warns about Bluetooth where the choice is made, and only about Bluetooth", async () => {
    const d = withOutputs();
    await d.refresh();
    const list = d.list();
    expect(list.find((x) => x.id.includes("bluez"))!.caveat).toMatch(/lossy|delay/i);
    expect(list.find((x) => x.id === BROWSER_DESTINATION)!.caveat).toBeUndefined();
  });

  it("can be selected, and remembers which", async () => {
    const d = withOutputs();
    await d.refresh();
    expect(d.select(`local:${card.id}`)).toBe(true);
    expect(d.selectedId()).toBe(`local:${card.id}`);
    expect(d.outputFor(`local:${card.id}`)?.name).toBe("HiFiBerry");
  });

  it("refuses an output that is not there", async () => {
    const d = withOutputs();
    await d.refresh();
    expect(d.select("local:alsa_output.imaginary")).toBe(false);
  });

  /**
   * Local outputs are read separately from SSDP on purpose. Discovery failing is a network
   * event and has nothing to do with this machine's own sound card, so it must not take the
   * card off the list.
   */
  it("still offers the sound card, as this screen, when speaker discovery fails", async () => {
    const d = createDestinations({
      db,
      discover: vi.fn(async () => { throw new Error("no socket"); }),
      audioDevices: { list: async () => [card] },
      onError: () => {},
    });
    await d.refresh();
    expect(d.list().map((x) => x.kind)).toEqual(["browser"]);
    expect(d.list()[0]).toMatchObject({ detail: "HiFiBerry", available: true });
  });

  it("offers none at all where this machine has no outputs to give", async () => {
    const d = createDestinations({ db, discover: vi.fn(async () => []) });
    await d.refresh();
    // Only the greyed HiFiBerry reminder, which is not an output.
    expect(d.list().map((x) => x.id)).toEqual([BROWSER_DESTINATION, HIFIBERRY_REMINDER_ID]);
  });
});

describe("the HiFiBerry reminder", () => {
  it("is listed greyed, with its reason, when no HiFiBerry output exists", async () => {
    const { dests } = build();
    const r = dests.list().find((d) => d.id === HIFIBERRY_REMINDER_ID)!;
    expect(r).toMatchObject({ kind: "local", name: "HiFiBerry", detail: "Not fitted yet", available: false, selected: false });
  });

  it("cannot be chosen", () => {
    const { dests } = build();
    expect(dests.select(HIFIBERRY_REMINDER_ID)).toBe(false);
  });

  it("gives way to a real HiFiBerry output", async () => {
    const dests = createDestinations({
      db, discover: async () => [],
      audioDevices: { list: async () => [
        { id: "alsa_output.platform-soc_sound.stereo-fallback", name: "soc sound", kind: "analogue", isDefault: true },
      ] },
    });
    await dests.refresh();
    expect(dests.list().some((d) => d.id === HIFIBERRY_REMINDER_ID)).toBe(false);
  });
});

const echo = { address: "AA:AA:AA:AA:AA:AA", name: "Echo", paired: true, connected: false };
const btBuild = (devices = [echo], sinks: string[] = []) => createDestinations({
  db, discover: async () => [],
  bluetooth: { status: async () => ({ adapter: { powered: true }, scanning: false, devices }) },
  audioDevices: { list: async () => sinks.map((id) => ({ id, name: id, kind: "bluetooth" as const, isDefault: false })) },
});

describe("Bluetooth speakers", () => {
  it("refreshes the paired speakers alone, without SSDP or the sound cards", async () => {
    const discover = vi.fn(async () => []);
    const list = vi.fn(async () => []);
    const status = vi.fn(async () => ({ adapter: { powered: true }, scanning: false, devices: [echo] }));
    const d = createDestinations({ db, discover, bluetooth: { status }, audioDevices: { list } });
    await d.refreshBluetooth();
    expect(status).toHaveBeenCalledTimes(1);
    expect(discover).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(d.list().some((x) => x.id === bluetoothId(echo.address))).toBe(true);
  });

  // A speaker paired in Settings must reach the picker in seconds, not the 60 s SSDP clock.
  it("re-reads the paired speakers every 10 s, and stops with the rest", async () => {
    vi.useFakeTimers();
    try {
      const discover = vi.fn(async () => []);
      const status = vi.fn(async () => ({ adapter: { powered: true }, scanning: false, devices: [echo] }));
      const d = createDestinations({ db, discover, bluetooth: { status } });
      d.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(status).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(status).toHaveBeenCalledTimes(4);
      expect(discover).toHaveBeenCalledTimes(1);
      d.stop();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(status).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists a paired speaker by name, not connected but choosable", async () => {
    const d = btBuild(); await d.refresh();
    expect(d.list().find((x) => x.id === bluetoothId(echo.address))).toMatchObject({
      kind: "local", name: "Echo (Bluetooth)", available: false, connectable: true,
      caveat: "Bluetooth is lossy and slightly delayed",
    });
  });

  it("does not list a speaker that is found but not paired", async () => {
    const d = btBuild([{ ...echo, paired: false }]); await d.refresh();
    expect(d.list().some((x) => x.id === bluetoothId(echo.address))).toBe(false);
  });

  it("can be selected while not connected, and is remembered", async () => {
    const d = btBuild(); await d.refresh();
    expect(d.select(bluetoothId(echo.address))).toBe(true);
    expect(d.selectedId()).toBe(bluetoothId(echo.address));
  });

  it("stays listed and selected when the helper stops answering", async () => {
    const d = btBuild(); await d.refresh(); d.select(bluetoothId(echo.address));
    const broken = createDestinations({
      db, discover: async () => [], onError: () => {},
      bluetooth: { status: async () => { throw new Error("down"); } },
    });
    await broken.refresh();
    expect(broken.list().find((x) => x.id === bluetoothId(echo.address))).toMatchObject({ name: "Echo (Bluetooth)", selected: true, connectable: true });
  });

  it("keeps the speakers it already knew when the helper stops answering", async () => {
    let down = false;
    const d = createDestinations({
      db, discover: async () => [], onError: () => {},
      bluetooth: { status: async () => { if (down) throw new Error("down"); return { adapter: { powered: true }, scanning: false, devices: [echo] }; } },
    });
    await d.refresh(); down = true; await d.refresh();
    expect(d.list().some((x) => x.id === bluetoothId(echo.address))).toBe(true);
  });

  it("resolves a Bluetooth id to a target to connect", async () => {
    const d = btBuild(); await d.refresh();
    expect(d.localTarget(bluetoothId(echo.address))).toEqual({ kind: "bluetooth", address: echo.address, name: "Echo" });
  });

  it("finds a connected speaker's PipeWire output by its address", async () => {
    const d = btBuild([echo], ["bluez_output.AA_AA_AA_AA_AA_AA.1"]);
    expect(await d.bluetoothOutput(echo.address)).toBe("bluez_output.AA_AA_AA_AA_AA_AA.1");
    expect(await btBuild([echo], []).bluetoothOutput(echo.address)).toBeNull();
  });

  it("resolves a remembered speaker only for its own id", async () => {
    const d = btBuild(); await d.refresh(); d.select(bluetoothId(echo.address));
    const broken = createDestinations({
      db, discover: async () => [], onError: () => {},
      bluetooth: { status: async () => { throw new Error("down"); } },
    });
    await broken.refresh();
    expect(broken.localTarget("bluetooth:BB:BB:BB:BB:BB:BB")).toBeNull();
    expect(broken.localTarget(bluetoothId(echo.address))).toEqual({ kind: "bluetooth", address: echo.address, name: "Echo" });
  });

  it("does not borrow another speaker's saved name for a chosen, unlisted id", async () => {
    const d = btBuild(); await d.refresh(); d.select(bluetoothId(echo.address));
    // Choice moves to a speaker the helper never listed, as if saved by an older build.
    db.prepare("UPDATE sync_state SET value = ? WHERE key = 'player_destination'").run("bluetooth:BB:BB:BB:BB:BB:BB");
    const broken = createDestinations({
      db, discover: async () => [], onError: () => {},
      bluetooth: { status: async () => { throw new Error("down"); } },
    });
    await broken.refresh();
    expect(broken.list().find((x) => x.id === "bluetooth:BB:BB:BB:BB:BB:BB")).toMatchObject({ name: "Bluetooth speaker (Bluetooth)", selected: true });
  });
});
