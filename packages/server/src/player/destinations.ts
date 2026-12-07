import type { Database } from "better-sqlite3";
import type { SonosDevice } from "../sinks/sonos/discover.js";
import type { BluetoothClient, BtDevice } from "../bluetooth/client.js";
import { HAT_OUTPUT, screenOutput, type AudioDevice, type AudioDevices, type ScreenOutput } from "../system/audioDevices.js";

/**
 * What the music can come out of, and which one is chosen.
 *
 * Two *classes* of destination: outputs this machine plays to ("This screen", a named card, a
 * Bluetooth speaker), and players that fetch for themselves (a Sonos). This registry is
 * deliberately about naming and remembering a choice rather than about how sound is made.
 */

/**
 * "This screen": the machine's own output. The id (and the destination's kind) is "browser"
 * because the web wall once played it in its page; kept so saved choices and the clients that
 * match on it carry on (spec 2026-10-27-this-screen-pi-output).
 */
export const BROWSER_DESTINATION = "browser";

/** What "This screen" says when the machine has no output to play it from. */
export const NO_SOUND_OUTPUT = "No sound output on this machine";

/** The prefix that makes a RINCON id into a destination id. */
const SONOS_PREFIX = "sonos:";
/** A named output on this machine: a sound card. */
const LOCAL_PREFIX = "local:";

/** A Bluetooth speaker's destination id. */
export const BLUETOOTH_PREFIX = "bluetooth:";
export const bluetoothId = (address: string): string => `${BLUETOOTH_PREFIX}${address.toUpperCase()}`;
/** What a local destination plays to: a sound-card output now, or a speaker to connect first. */
export type LocalTarget =
  | { kind: "output"; output: string; name: string }
  | { kind: "bluetooth"; address: string; name: string };

/** The fitted-card reminder the owner asked to keep in the picker until the HiFiBerry arrives. */
export const HIFIBERRY_REMINDER_ID = "local:hifiberry";
/** PipeWire names the Pi's I2S card after the SoC sound node; a HiFiBerry is that card. */
const isHifiberry = (d: AudioDevice): boolean => HAT_OUTPUT.test(d.id);

const SELECTED_KEY = "player_destination";
/** The chosen speaker's own details, so it can be named while it is switched off. */
const REMEMBERED_KEY = "player_destination_device";
/** The chosen Bluetooth speaker's details, so it is named while the helper is not answering. */
const BT_REMEMBERED_KEY = "player_destination_bluetooth";

export interface Destination {
  id: string;
  kind: "browser" | "sonos" | "local";
  /** What a person calls it: the room, for a Sonos. */
  name: string;
  /** The model, or how the wall describes itself. Secondary text in the picker. */
  detail: string;
  /** False for a speaker that is remembered but not answering right now. */
  available: boolean;
  selected: boolean;
  /**
   * Something true about this destination that the person choosing it should know.
   *
   * Only Bluetooth has one so far, and it is not a disclaimer: A2DP is lossy and adds enough
   * latency to be obvious, which is fine for a speaker in a kitchen and wrong as the wall's
   * main output. Saying so where the choice is made beats letting somebody discover it and
   * conclude the whole thing sounds bad.
   */
  caveat?: string;
  /** Not connected, but choosing it will try to connect (a paired Bluetooth speaker). */
  connectable?: boolean;
}

const idOf = (device: SonosDevice): string => `${SONOS_PREFIX}${device.uuid}`;

export interface Destinations {
  list(): Destination[];
  selectedId(): string;
  /** False when the id names nothing on offer, in which case the choice is unchanged. */
  select(id: string): boolean;
  outputFor(id: string): AudioDevice | null;
  localTarget(id: string): LocalTarget | null;
  /** The output "This screen" plays from, or null when this machine has none. */
  screenTarget(): LocalTarget | null;
  /** The PipeWire output name of a connected Bluetooth speaker, from a fresh read; null if absent. */
  bluetoothOutput(address: string): Promise<string | null>;
  /** The speaker behind an id, or null for the browser or a speaker that is not answering. */
  deviceFor(id: string): SonosDevice | null;
  refresh(): Promise<void>;
  /** Re-read the paired speakers only (one helper call; no SSDP, no pactl). */
  refreshBluetooth(): Promise<void>;
  start(): void;
  stop(): void;
}

export function createDestinations(deps: {
  db: Database;
  discover: () => Promise<SonosDevice[]>;
  /** This machine's own outputs. Absent means none are offered, which is the dev-machine case. */
  audioDevices?: AudioDevices;
  /** Paired Bluetooth speakers, from the helper. Absent means none are offered. */
  bluetooth?: Pick<BluetoothClient, "status">;
  /** SSDP takes seconds, so it runs on a clock and the answer is ready when asked. */
  refreshMs?: number;
  /** The paired speakers are one socket call, so they are re-read far more often. */
  bluetoothRefreshMs?: number;
  onError?: (message: string) => void;
  /** The screen output appeared, went or changed (it is read after boot, so it can come late). */
  onScreenChanged?: () => void;
}): Destinations {
  const { db, discover } = deps;
  const refreshMs = deps.refreshMs ?? 60_000;
  const bluetoothRefreshMs = deps.bluetoothRefreshMs ?? 10_000;
  const report = deps.onError ?? ((m: string) => console.error(m));

  /** Live discovery results, keyed by destination id. Empty until the first refresh. */
  let found = new Map<string, SonosDevice>();
  /** Speakers kept through one missed search, by id: how many searches in a row have missed them. */
  const foundMisses = new Map<string, number>();
  let outputs = new Map<string, AudioDevice>();
  /** "This screen"'s output, from every sink (the picker's list hides the jack). */
  let screen: ScreenOutput | null = null;
  let screenMisses = 0;
  /** Paired Bluetooth speakers by destination id; kept across a helper failure. */
  let paired = new Map<string, BtDevice>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let btTimer: ReturnType<typeof setInterval> | undefined;

  const read = (key: string): string | null =>
    (db.prepare("SELECT value FROM sync_state WHERE key = ?").get(key) as
      { value: string } | undefined)?.value ?? null;

  const write = (key: string, value: string): void => {
    db.prepare(
      "INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(key, value);
  };

  /**
   * The chosen speaker as it was when it was chosen.
   *
   * Kept so a speaker that is switched off can still be *named* in the picker. Listing it as
   * a bare id, or dropping it entirely and silently falling back to the wall, would both make
   * turning a speaker off look like a bug.
   */
  function remembered(): SonosDevice | null {
    const raw = read(REMEMBERED_KEY);
    if (raw === null) return null;
    try {
      const parsed = JSON.parse(raw) as SonosDevice;
      return typeof parsed?.uuid === "string" ? parsed : null;
    } catch {
      return null;
    }
  }

  function readJson<T>(key: string): T | null {
    const raw = read(key);
    if (raw === null) return null;
    try { return JSON.parse(raw) as T; } catch { return null; }
  }

  /** The saved speaker, but only for its own id: another speaker's id must never resolve to it. */
  function rememberedBluetooth(id: string): BtDevice | null {
    const saved = readJson<BtDevice>(BT_REMEMBERED_KEY);
    return saved && typeof saved.address === "string" && bluetoothId(saved.address) === id ? saved : null;
  }

  function selectedId(): string {
    return read(SELECTED_KEY) ?? BROWSER_DESTINATION;
  }

  async function refreshBluetooth(): Promise<void> {
    if (!deps.bluetooth) return;
    try {
      const s = await deps.bluetooth.status();
      paired = new Map(s.devices.filter((d) => d.paired).map((d) => [bluetoothId(d.address), d]));
      const cur = paired.get(selectedId());
      if (cur) write(BT_REMEMBERED_KEY, JSON.stringify(cur));
    } catch (e) {
      report(`destinations: bluetooth helper: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return {
    selectedId,

    list(): Destination[] {
      const chosen = selectedId();
      const out: Destination[] = [{
        id: BROWSER_DESTINATION, kind: "browser", name: "This screen",
        detail: screen?.description ?? NO_SOUND_OUTPUT, available: screen !== null,
        // a saved choice of the screen's own output (picked on the web wall) is This screen
        selected: chosen === BROWSER_DESTINATION || (screen !== null && chosen === `${LOCAL_PREFIX}${screen.id}`),
      }];

      for (const [id, device] of outputs) {
        // shown once: the screen's output is "This screen" (ruling 4)
        if (device.id === screen?.id) continue;
        out.push({
          id, kind: "local",
          name: device.kind === "bluetooth" ? `${device.name} (Bluetooth)` : device.name,
          detail: device.isDefault ? "This machine — default output" : "This machine",
          available: true, selected: id === chosen,
          ...(device.kind === "bluetooth"
            ? { caveat: "Bluetooth is lossy and slightly delayed" }
            : {}),
        });
      }

      const btEntry = (id: string, d: BtDevice): Destination => ({
        id, kind: "local", name: `${d.name} (Bluetooth)`, detail: "Bluetooth",
        available: d.connected, selected: id === chosen, connectable: true,
        caveat: "Bluetooth is lossy and slightly delayed",
      });
      for (const [id, d] of paired) out.push(btEntry(id, d));
      // Chosen, but the helper did not list it (down, or not yet refreshed): keep it, by its saved name.
      if (chosen.startsWith(BLUETOOTH_PREFIX) && !paired.has(chosen)) {
        const saved = rememberedBluetooth(chosen);
        out.push(btEntry(chosen, saved ?? {
          address: chosen.slice(BLUETOOTH_PREFIX.length), name: "Bluetooth speaker", paired: true, connected: false,
        }));
      }

      if (![...outputs.values()].some(isHifiberry)) {
        out.push({
          id: HIFIBERRY_REMINDER_ID, kind: "local", name: "HiFiBerry",
          detail: "Not fitted yet", available: false, selected: false,
        });
      }

      for (const [id, device] of found) {
        out.push({
          id, kind: "sonos", name: device.room, detail: device.model,
          available: true, selected: id === chosen,
        });
      }

      // A chosen speaker that discovery did not see: off, asleep, or on the other side of a
      // switch that just rebooted. It stays on the list, marked, because it is coming back.
      if (chosen.startsWith(SONOS_PREFIX) && !found.has(chosen)) {
        const device = remembered();
        out.push({
          id: chosen, kind: "sonos",
          name: device?.room ?? "Sonos", detail: device?.model ?? "not responding",
          available: false, selected: true,
        });
      }

      return out;
    },

    select(id: string): boolean {
      if (id === BROWSER_DESTINATION) {
        write(SELECTED_KEY, id);
        return true;
      }
      if (id.startsWith(LOCAL_PREFIX)) {
        // A local output is remembered by name only. There is nothing else to keep: unlike a
        // Sonos it has no address that can change, and a speaker that is switched off simply
        // stops being listed until it reconnects.
        if (!outputs.has(id)) return false;
        write(SELECTED_KEY, id);
        return true;
      }
      if (id.startsWith(BLUETOOTH_PREFIX)) {
        if (!paired.has(id) && selectedId() !== id) return false;
        write(SELECTED_KEY, id);
        const d = paired.get(id);
        if (d) write(BT_REMEMBERED_KEY, JSON.stringify(d));
        return true;
      }

      const device = found.get(id);
      // Only something actually on offer. Accepting an arbitrary id would let a typo leave the
      // wall pointed at a speaker that has never existed, with no way back but the database.
      if (!device) return false;
      write(SELECTED_KEY, id);
      write(REMEMBERED_KEY, JSON.stringify(device));
      return true;
    },

    deviceFor(id: string): SonosDevice | null {
      return found.get(id) ?? null;
    },

    /** The local output behind an id, or null for anything that is not one. */
    outputFor(id: string): AudioDevice | null {
      return outputs.get(id) ?? null;
    },

    screenTarget(): LocalTarget | null {
      return screen ? { kind: "output", output: screen.id, name: "This screen" } : null;
    },

    localTarget(id: string): LocalTarget | null {
      if (id.startsWith(LOCAL_PREFIX)) {
        const o = outputs.get(id);
        return o ? { kind: "output", output: o.id, name: o.name } : null;
      }
      if (id.startsWith(BLUETOOTH_PREFIX)) {
        const d = paired.get(id) ?? rememberedBluetooth(id);
        return d ? { kind: "bluetooth", address: d.address.toUpperCase(), name: d.name } : null;
      }
      return null;
    },

    async bluetoothOutput(address: string): Promise<string | null> {
      const src = deps.audioDevices;
      if (!src) return null;
      const all = await (src.listAll ?? src.list).call(src).catch(() => [] as AudioDevice[]);
      const key = address.toUpperCase().replace(/:/g, "_");
      return all.find((o) => o.id.startsWith(`bluez_output.${key}`))?.id ?? null;
    },

    async refresh(): Promise<void> {
      // Local outputs first and separately: they are cheap to read and must not be lost when
      // SSDP fails, which is a network event and nothing to do with this machine's own card.
      if (deps.audioDevices) {
        try {
          const local = await deps.audioDevices.list();
          outputs = new Map(local.map((d) => [`${LOCAL_PREFIX}${d.id}`, d]));
          const src = deps.audioDevices;
          let next = screenOutput(await (src.listAll ?? src.list).call(src).catch(() => local));
          // gone only when two reads in a row miss it: one failed or empty read (a slow pactl, a
          // PipeWire restart) must not move the music off the Pi for a minute (review D)
          if (next) screenMisses = 0;
          else if (screen && ++screenMisses < 2) next = screen;
          const moved = next?.id !== screen?.id;
          screen = next;
          if (moved) deps.onScreenChanged?.();
        } catch (e) {
          report(`destinations: local outputs failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }

      if (deps.bluetooth) await refreshBluetooth();

      try {
        const devices = await discover();
        // A speaker goes only when two searches in a row miss it: one empty search while the link
        // changes (the cable pulled, Wi-Fi coming up) left the Sonos unknown for a minute, so it
        // could not be handed the new address (cable test, 2026-10-27).
        const next = new Map(devices.map((d) => [idOf(d), d]));
        for (const [id, d] of found) {
          if (next.has(id)) continue;
          const misses = (foundMisses.get(id) ?? 0) + 1;
          if (misses < 2) { next.set(id, d); foundMisses.set(id, misses); }
        }
        for (const id of [...foundMisses.keys()]) {
          if (!next.has(id) || devices.some((d) => idOf(d) === id)) foundMisses.delete(id);
        }
        found = next;

        // A speaker's address changes with its DHCP lease but its RINCON id does not, which is
        // why the id is what was saved. Re-record it whenever it is seen so the remembered
        // details -- including the address -- keep up.
        const chosen = selectedId();
        const current = found.get(chosen);
        if (current) write(REMEMBERED_KEY, JSON.stringify(current));
      } catch (e) {
        // Discovery is a nicety; the wall plays to itself without it. Never fatal.
        report(`destinations: discovery failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },

    refreshBluetooth,

    start(): void {
      if (timer) return;
      void this.refresh(); // once immediately, so the first request is not the slow one
      timer = setInterval(() => { void this.refresh(); }, refreshMs);
      // Never hold the process open for a speaker list.
      timer.unref?.();
      if (deps.bluetooth) {
        // A speaker paired in Settings (or switched on) shows in the picker within seconds.
        btTimer = setInterval(() => { void refreshBluetooth(); }, bluetoothRefreshMs);
        btTimer.unref?.();
      }
    },

    stop(): void {
      if (timer) clearInterval(timer);
      if (btTimer) clearInterval(btTimer);
      timer = undefined;
      btTimer = undefined;
    },
  };
}
