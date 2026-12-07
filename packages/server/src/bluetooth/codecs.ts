import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Database } from "better-sqlite3";

const run = promisify(execFile);

/**
 * The Bluetooth codecs Shelf lets a person choose between, best first; a speaker is offered only
 * those it has. aptX HD is deferred (see docs/superpowers/specs/2026-10-08-bluetooth-codec-choice.md).
 */
export type Codec = "ldac" | "aptx" | "sbc_xq" | "sbc";
export type Bus = "usb" | "onboard";
export const CODECS = ["ldac", "aptx", "sbc_xq", "sbc"] as const satisfies readonly Codec[];
const LABEL: Record<Codec, string> = { ldac: "LDAC", aptx: "aptX", sbc_xq: "SBC-XQ", sbc: "SBC" };
/**
 * A codec is recognised by how PipeWire's profile description ENDS: "... codec aptX HD)" contains
 * "aptX", so a substring match would take aptX HD for aptX. The profile names are no better: on
 * shelf LDAC is the unsuffixed `a2dp-sink`.
 */
const ENDING: Record<Codec, string> = { ldac: "codec LDAC)", aptx: "codec aptX)", sbc_xq: "codec SBC-XQ)", sbc: "codec SBC)" };

export interface CodecInfo {
  /** null: the card is off. other: a codec Shelf doesn't offer (aptX HD...). */
  active: Codec | "other" | null;
  available: Codec[];
}
export type CodecResult = { ok: true } | { ok: false; error: string };

const mac_ = (address: string): string => address.toUpperCase().replace(/:/g, "_");
const cardName = (address: string): string => `bluez_card.${mac_(address)}`;
/** How long a switch may take to settle: SETTLE_TRIES looks, EVERY_MS apart. */
const SETTLE_TRIES = 20;
const EVERY_MS = 250;
const NOT_TAKEN = "The speaker didn't take the new codec — try again";
const key = (address: string): string => `bt_codec:${address.toUpperCase()}`;

/**
 * A speaker's codecs from `pactl -f json list cards`, and the profile that selects each. Null when
 * the speaker has no card -- it isn't connected -- or the JSON can't be read.
 */
export function parseCodecs(cardsJson: string, address: string): (CodecInfo & { profiles: Partial<Record<Codec, string>> }) | null {
  let cards: { name?: string; active_profile?: string; profiles?: Record<string, { description?: string }> }[];
  try { cards = JSON.parse(cardsJson); } catch { return null; }
  if (!Array.isArray(cards)) return null;
  const card = cards.find((c) => c.name === cardName(address));
  if (!card) return null;
  const profiles: Partial<Record<Codec, string>> = {};
  for (const [name, p] of Object.entries(card.profiles ?? {})) {
    if (!name.startsWith("a2dp-sink")) continue; // the music profiles only
    for (const codec of CODECS) if (p.description?.endsWith(ENDING[codec]) && !profiles[codec]) profiles[codec] = name;
  }
  const activeProfile = card.active_profile ?? "off";
  const active = activeProfile === "off" ? null
    : CODECS.find((c) => profiles[c] === activeProfile) ?? "other";
  return { active, available: CODECS.filter((c) => profiles[c]), profiles };
}

/**
 * Until a box is ticked by hand: aptX on onboard Bluetooth (its UART crackled on LDAC), LDAC on a
 * USB adapter; the other of the two if the speaker lacks that one. Never SBC-XQ or SBC: a speaker
 * with neither stays on what it connected with (null = leave PipeWire's pick), because switching
 * an Echo to SBC-XQ straight after it connected made it refuse and renegotiate for ~30 s
 * (2026-10-09). Ticking SBC-XQ by hand still switches and is remembered.
 */
export function defaultCodec(bus: Bus, available: Codec[]): Codec | null {
  const want: Codec = bus === "usb" ? "ldac" : "aptx";
  if (available.includes(want)) return want;
  return available.find((c) => c === "ldac" || c === "aptx") ?? null;
}

export interface Codecs {
  list(address: string): Promise<CodecInfo | null>;
  /** Switch now (mid-song included). Doesn't remember: see `remember`. */
  set(address: string, codec: Codec): Promise<CodecResult>;
  /** The codec this speaker last used (ticked by hand, or what it settled on), if known. */
  chosen(address: string): Codec | null;
  remember(address: string, codec: Codec): void;
  /** The default for this speaker on the adapter in use, given what it offers. */
  defaultFor(available: Codec[]): Promise<Codec | null>;
  /**
   * Put the speaker back on the codec it last used; only on its first connect, the default. What it
   * ends up on is remembered, so the next connect is the same again. Resolves only once PipeWire
   * has settled. Best effort: never throws. `waitMs`: how long to wait for a just-connected speaker's
   * card to appear (default: don't). One at a time per speaker: a second call waits for the first.
   */
  apply(address: string, opts?: { waitMs?: number }): Promise<void>;
}

/**
 * Codec choice through PipeWire's pulse server (`pactl`, which the server container has).
 * Switching recreates the speaker's output under the same name; the local sink copes with that
 * (see sinks/local), and applying on connect, before mpv starts, avoids it entirely.
 */
export function createCodecs(deps: {
  db: Database;
  /** The bus of the adapter in use (the helper's status); null when it can't be told. */
  bus: () => Promise<Bus | null>;
  exec?: typeof run;
  /** The pause between looks (tests make it instant). */
  sleep?: (ms: number) => Promise<void>;
  /** Called just before a switch: the speaker's output is about to vanish and come back. */
  onSwitch?: (address: string) => void;
}): Codecs {
  const exec = deps.exec ?? run;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // Per speaker, the switch in flight: a background apply after a Settings connect and a play's
  // apply must not both switch, and the play must not hand mpv an output mid-switch.
  const queues = new Map<string, Promise<unknown>>();
  const queued = <T>(address: string, fn: () => Promise<T>): Promise<T> => {
    const k = address.toUpperCase();
    const next = (queues.get(k) ?? Promise.resolve()).catch(() => undefined).then(fn);
    const tail = next.catch(() => undefined);
    queues.set(k, tail);
    void tail.then(() => { if (queues.get(k) === tail) queues.delete(k); });
    return next;
  };
  const read = async (address: string) => {
    const { stdout } = await exec("pactl", ["-f", "json", "list", "cards"], { timeout: 3000, maxBuffer: 4 << 20 });
    return parseCodecs(stdout, address);
  };
  const outputUp = async (address: string): Promise<boolean> => {
    const { stdout } = await exec("pactl", ["-f", "json", "list", "sinks"], { timeout: 3000, maxBuffer: 4 << 20 });
    const sinks = JSON.parse(stdout) as { name?: string }[];
    return Array.isArray(sinks) && sinks.some((s) => s.name?.startsWith(`bluez_output.${mac_(address)}.`));
  };
  /**
   * Switch, then wait until the new profile is active AND the speaker's output is back: switching
   * removes the output for 0.5-1.5 s and recreates it, and mpv handed it meanwhile is orphaned.
   * False if it never settles.
   */
  const switchTo = async (address: string, codec: Codec, profile: string): Promise<boolean> => {
    deps.onSwitch?.(address);
    await exec("pactl", ["set-card-profile", cardName(address), profile], { timeout: 5000 });
    for (let i = 0; i < SETTLE_TRIES; i++) {
      await sleep(EVERY_MS);
      const info = await read(address).catch(() => null);
      if (info?.active !== codec) continue;
      if (await outputUp(address).catch(() => false)) return true;
    }
    return false;
  };
  const defaultFor = async (available: Codec[]): Promise<Codec | null> => {
    const bus = await deps.bus().catch(() => null);
    return defaultCodec(bus ?? "onboard", available);
  };
  const chosen = (address: string): Codec | null => {
    const v = (deps.db.prepare("SELECT value FROM sync_state WHERE key = ?").get(key(address)) as
      { value: string } | undefined)?.value;
    return CODECS.find((c) => c === v) ?? null;
  };

  const remember = (address: string, codec: Codec): void => {
    deps.db.prepare(
      "INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(key(address), codec);
  };

  return {
    async list(address) {
      const info = await read(address).catch(() => null);
      return info ? { active: info.active, available: info.available } : null;
    },
    set: (address, codec) => queued(address, async (): Promise<CodecResult> => {
      const info = await read(address).catch(() => null);
      if (!info) return { ok: false, error: "Connect the speaker first" };
      const profile = info.profiles[codec];
      if (!profile) return { ok: false, error: `This speaker doesn't offer ${LABEL[codec]}` };
      if (info.active === codec) return { ok: true };
      try {
        if (!(await switchTo(address, codec, profile))) return { ok: false, error: NOT_TAKEN };
      } catch {
        return { ok: false, error: "Couldn't switch the codec — try again" };
      }
      return { ok: true };
    }),
    chosen,
    remember,
    defaultFor,
    apply: (address, opts = {}) => queued(address, async () => {
      try {
        let info = await read(address);
        for (let waited = 0; !info && waited < (opts.waitMs ?? 0); waited += EVERY_MS) {
          await sleep(EVERY_MS);
          info = await read(address);
        }
        if (!info) return;
        const last = chosen(address);
        const want = last && info.available.includes(last) ? last : await defaultFor(info.available);
        // No default for it (an SBC speaker's first connect): what it connected with is its codec.
        const keep = (c: Codec | "other" | null): void => { if (c && c !== "other" && c !== last) remember(address, c); };
        if (!want) return keep(info.active);
        if (info.active === want) return keep(want);
        if (await switchTo(address, want, info.profiles[want]!)) return keep(want);
        console.error(`bluetooth: ${address} did not settle on ${LABEL[want]}`);
      } catch (e) {
        console.error(`bluetooth: could not set the codec for ${address}:`, e);
      }
    }),
  };
}
