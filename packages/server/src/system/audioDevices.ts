import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * What this machine can play out of.
 *
 * A HiFiBerry card and a paired Bluetooth speaker are the same kind of thing once pairing is
 * done: a named output the local sink opens. That is the distinction P10 turns on — choosing
 * between them is device selection, not a new sink — so this lists both and says which is
 * which, and nothing here knows how to make a sound.
 *
 * Pairing itself stays out of here. It is done in Settings > Bluetooth speakers, through the
 * Bluetooth helper (packages/bluetooth); this only reads the outputs PipeWire publishes once a
 * speaker is connected. See docs/PI-SETUP.md §6.
 */

export interface AudioDevice {
  /** PipeWire's own name, which is what the sink will be told to open. */
  id: string;
  /** What a person calls it. */
  name: string;
  kind: "analogue" | "hdmi" | "bluetooth" | "other";
  /** True for the one PipeWire would use by default. */
  isDefault: boolean;
}

export interface AudioDevices {
  list(): Promise<AudioDevice[]>;
  /** Every sink, Bluetooth included. Absent means `list` already is everything. */
  listAll?(): Promise<AudioDevice[]>;
}

/**
 * `pactl list short sinks`, which under PipeWire lists every output including Bluetooth.
 *
 * Tab-separated: index, name, driver, sample spec, state. Only the name is load-bearing, and
 * the name is also what says what the device *is* — `bluez_output.*` is a paired speaker,
 * `alsa_output.*.hdmi*` is a television, and anything else on a Pi with a hat is the hat.
 *
 * Without `all`, only what the picker should offer: Bluetooth sinks are skipped (the picker lists
 * speakers from the helper, paired whether or not connected), and so are HDMI and the Pi's jack.
 * With `all`, every sink -- for looking an output up by name or address.
 */
export function parseSinks(
  stdout: string, defaultName = "", opts: { all?: boolean } = {},
): AudioDevice[] {
  const out: AudioDevice[] = [];
  for (const line of stdout.split("\n")) {
    const fields = line.split("\t");
    const id = fields[1]?.trim();
    if (!id) continue;
    // The picker's list leaves out Bluetooth (listed from the helper), HDMI (where the wall's
    // screen already plays: "This screen") and the Pi 4's headphone jack (the firmware "mailbox"
    // device, nothing plugged in). `all` keeps everything: it answers "does this output exist?".
    if (!opts.all && (id.startsWith("bluez_output.") || /hdmi/i.test(id) || /\.mailbox\./.test(id))) continue;
    out.push({ id, name: describe(id), kind: kindOf(id), isDefault: id === defaultName });
  }
  return out;
}

/** A fitted HAT's output: the SoC sound node, with the bus address on a Pi 5 (review A), or by name. */
export const HAT_OUTPUT = /soc(?:_[0-9a-f]+)?_sound|hifiberry/i;

/** The output "This screen" plays from on the native wall (rust wall stage 3, ruling 3). */
export interface ScreenOutput {
  /** PipeWire's sink name. */
  id: string;
  /** What the picker says it is. */
  description: string;
}

/**
 * The Pi's own output for "This screen" on the native wall: the HiFiBerry once it is fitted,
 * otherwise the Pi 4's headphone jack (the owner, 2026-10-18), never HDMI. From every sink (`listAll`):
 * the picker's own list hides the jack.
 */
export function screenOutput(devices: AudioDevice[]): ScreenOutput | null {
  const hat = devices.find((d) => HAT_OUTPUT.test(d.id));
  if (hat) return { id: hat.id, description: "HiFiBerry" };
  const jack = devices.find((d) => /\.mailbox\./.test(d.id));
  if (jack) return { id: jack.id, description: "Headphone jack" };
  return null;
}

function kindOf(id: string): AudioDevice["kind"] {
  if (id.startsWith("bluez_output.")) return "bluetooth";
  if (/hdmi/i.test(id)) return "hdmi";
  if (id.startsWith("alsa_output.")) return "analogue";
  return "other";
}

/**
 * A readable name from PipeWire's node name.
 *
 * `bluez_output.E4_5F_01_0F_52_67.1` carries the speaker's MAC with underscores, which is the
 * only identity available without asking BlueZ for the friendly name. Shown as a MAC rather
 * than invented: a wrong name on a speaker is worse than an ugly true one, and the picker
 * pairs it with the word "Bluetooth" so it is at least obvious what it is.
 */
function describe(id: string): string {
  // The capture stops at the dot before PipeWire's profile index, so there is nothing further
  // to strip. An earlier version stripped a trailing ":<digits>" as well and ate the last
  // octet of any MAC ending in digits -- E4:5F:01:0F:52:67 came out as E4:5F:01:0F:52.
  const bt = /^bluez_output\.([0-9A-Fa-f]{2}(?:_[0-9A-Fa-f]{2})+)/.exec(id);
  if (bt) return bt[1]!.replace(/_/g, ":");
  if (/hdmi/i.test(id)) return "HDMI";
  const alsa = /^alsa_output\.(?:platform-)?([^.]+)/.exec(id);
  if (alsa) return alsa[1]!.replace(/[-_]/g, " ");
  return id;
}

/** Reads the real machine. Absent PipeWire, an empty list rather than an error. */
export function createPactlDevices(opts: { exec?: typeof run } = {}): AudioDevices {
  const exec = opts.exec ?? run;
  async function read(all: boolean): Promise<AudioDevice[]> {
    try {
      const [sinks, fallback] = await Promise.all([
        exec("pactl", ["list", "short", "sinks"], { timeout: 3000 }),
        exec("pactl", ["get-default-sink"], { timeout: 3000 }).catch(() => ({ stdout: "" })),
      ]);
      return parseSinks(sinks.stdout, fallback.stdout.trim(), { all });
    } catch {
      // No PipeWire, no pactl, or no session bus -- all of which are the normal case inside
      // the container today. An empty list means "no local outputs offered", which is
      // honest, rather than an error that would take the destinations list down with it.
      return [];
    }
  }
  return { list: () => read(false), listAll: () => read(true) };
}

/**
 * Where a local mpv's stream stands against its output, from `pactl -f json list sinks` and
 * `list sink-inputs`. The stream is found by application.process.id -- mpv's pid as the server
 * sees it (mpv is the client, so it reports its own pid). Every Shelf mpv has the same name.
 *
 * A codec switch recreates the speaker's output under the same name and leaves the stream on
 * sink 4294967295 (u32 -1, no sink) -- orphaned. An output missing from the list is gone (the sink
 * waits for a second such reading: a switch removes the output for a moment). Anything that can't
 * be read, or no stream from that process yet, is unknown: the sink does nothing on it.
 */
export function streamStateFrom(
  sinksJson: string, inputsJson: string, pid: number | undefined, output: string,
): "attached" | "orphaned" | "gone" | "unknown" {
  if (pid === undefined) return "unknown";
  let sinks: { index?: number; name?: string }[];
  let inputs: { sink?: number; properties?: Record<string, string> }[];
  try { sinks = JSON.parse(sinksJson); inputs = JSON.parse(inputsJson); } catch { return "unknown"; }
  if (!Array.isArray(sinks) || !Array.isArray(inputs) || sinks.length === 0) return "unknown";
  const out = sinks.find((s) => s.name === output);
  if (!out) return "gone";
  const mine = inputs.filter((i) => i.properties?.["application.process.id"] === String(pid));
  if (mine.length === 0) return "unknown";
  // Any attached is fine. Otherwise it is on no sink (NO_SINK) or another one: either way not in the output.
  return mine.some((i) => i.sink === out.index) ? "attached" : "orphaned";
}

/**
 * Whether an output has a volume of its own, from `pactl -f json list sinks` flags: HW_VOLUME_CTRL
 * is hardware (Bluetooth absolute volume); a sink without it is attenuated digitally by PipeWire
 * ahead of a speaker that cannot hear Shelf's level (an Echo): fixed. Anything unreadable, or an
 * output not listed: unknown.
 */
export function volumeModeFrom(sinksJson: string, output: string): "hardware" | "fixed" | "unknown" {
  let sinks: { name?: string; flags?: string[] }[];
  try { sinks = JSON.parse(sinksJson); } catch { return "unknown"; }
  if (!Array.isArray(sinks)) return "unknown";
  const out = sinks.find((s) => s.name === output);
  if (!out || !Array.isArray(out.flags)) return "unknown";
  return out.flags.includes("HW_VOLUME_CTRL") ? "hardware" : "fixed";
}

export function createPactlVolumeMode(opts: { exec?: typeof run } = {}) {
  const exec = opts.exec ?? run;
  return async (output: string) => {
    try {
      const sinks = await exec("pactl", ["-f", "json", "list", "sinks"], { timeout: 3000, maxBuffer: 4 << 20 });
      return volumeModeFrom(sinks.stdout, output);
    } catch {
      return "unknown" as const;
    }
  };
}

/** The real check, through pactl. A failure is unknown, never gone. */
export function createPactlStreamState(opts: { exec?: typeof run } = {}) {
  const exec = opts.exec ?? run;
  return async (pid: number | undefined, output: string) => {
    try {
      const [sinks, inputs] = await Promise.all([
        exec("pactl", ["-f", "json", "list", "sinks"], { timeout: 3000, maxBuffer: 4 << 20 }),
        exec("pactl", ["-f", "json", "list", "sink-inputs"], { timeout: 3000, maxBuffer: 4 << 20 }),
      ]);
      return streamStateFrom(sinks.stdout, inputs.stdout, pid, output);
    } catch {
      return "unknown" as const;
    }
  };
}

/**
 * A stand-in, for everywhere the real thing cannot be reached yet.
 *
 * The server runs in a container and PipeWire is a user session on the host, so there is no
 * socket between them until that is provisioned. Rather than leave the whole local-output path
 * unwritten until the hardware and the plumbing arrive, it is built against this: the routing,
 * the registry, the picker and the tests are all real, and only the last hop is pretended.
 *
 * Opt-in only (SHELF_AUDIO_DEVICES=stub); the default offers no local outputs.
 * Switch to `createPactlDevices` by setting SHELF_AUDIO_DEVICES=pactl once the socket is
 * mounted. Nothing else changes.
 */
export function createStubDevices(devices: AudioDevice[] = STUB_DEVICES): AudioDevices {
  // Like pactl's `list`, the plain list leaves Bluetooth to the helper, so a speaker is not
  // offered twice; `listAll` keeps them for looking an output up by address.
  return {
    list: async () => devices.filter((d) => d.kind !== "bluetooth"),
    listAll: async () => devices,
  };
}

/** Shaped like a Pi with a HiFiBerry fitted and one speaker paired. */
export const STUB_DEVICES: AudioDevice[] = [
  {
    id: "alsa_output.platform-soc_sound.stereo-fallback",
    name: "HiFiBerry", kind: "analogue", isDefault: true,
  },
  {
    id: "bluez_output.E4_5F_01_0F_52_67.1",
    name: "E4:5F:01:0F:52:67", kind: "bluetooth", isDefault: false,
  },
];
