import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createCodecs, defaultCodec, parseCodecs } from "./codecs.js";

// shelf's `pactl -f json list cards` with the WH-1000XM2 connected on aptX (2026-10-08).
const CARDS = readFileSync(new URL("./fixtures/pactl-cards.json", import.meta.url), "utf8");
const MAC = "70:26:05:88:C3:83";
const withActive = (profile: string): string => {
  const cards = JSON.parse(CARDS) as { name: string; active_profile: string }[];
  for (const c of cards) if (c.name.startsWith("bluez_card.")) c.active_profile = profile;
  return JSON.stringify(cards);
};
const onlyProfiles = (names: string[]): string => {
  const cards = JSON.parse(CARDS) as { name: string; profiles: Record<string, unknown> }[];
  for (const c of cards) {
    if (!c.name.startsWith("bluez_card.")) continue;
    c.profiles = Object.fromEntries(Object.entries(c.profiles).filter(([k]) => names.includes(k)));
  }
  return JSON.stringify(cards);
};

describe("reading a speaker's codecs", () => {
  // Only the music profiles: a call profile's description could end the same way.
  it("looks only at a2dp-sink profiles", () => {
    const cards = JSON.parse(CARDS) as { name: string; profiles: Record<string, { description: string }> }[];
    const bt = cards.find((c) => c.name.startsWith("bluez_card."))!;
    bt.profiles = { "headset-head-unit": { description: "Headset (codec LDAC)" }, ...bt.profiles };
    expect(parseCodecs(JSON.stringify(cards), MAC)?.profiles.ldac).toBe("a2dp-sink");
  });

  it("finds each codec by description, best first, and the active one", () => {
    expect(parseCodecs(CARDS, MAC)).toEqual({
      active: "aptx", available: ["ldac", "aptx", "sbc_xq", "sbc"],
      profiles: { ldac: "a2dp-sink", aptx: "a2dp-sink-aptx", sbc_xq: "a2dp-sink-sbc_xq", sbc: "a2dp-sink-sbc" },
    });
  });
  // The P6 (2026-10-09): SBC is its unsuffixed profile, the way LDAC is the headphones'.
  it("reads an SBC-only speaker", () => {
    const cards = JSON.parse(onlyProfiles(["a2dp-sink-sbc_xq", "off"])) as { name: string; profiles: Record<string, unknown>; active_profile: string }[];
    const bt = cards.find((c) => c.name.startsWith("bluez_card."))!;
    bt.profiles["a2dp-sink"] = { description: "High Fidelity Playback (A2DP Sink, codec SBC)" };
    bt.active_profile = "a2dp-sink";
    expect(parseCodecs(JSON.stringify(cards), MAC)).toEqual({
      active: "sbc", available: ["sbc_xq", "sbc"], profiles: { sbc_xq: "a2dp-sink-sbc_xq", sbc: "a2dp-sink" },
    });
  });
  it("matches the address in any case", () => {
    expect(parseCodecs(CARDS, MAC.toLowerCase())?.active).toBe("aptx");
  });
  // aptX HD's description contains "aptX": matching on a substring would call it aptX.
  it("calls aptX HD other, and tells SBC-XQ from SBC", () => {
    expect(parseCodecs(withActive("a2dp-sink-aptx_hd"), MAC)?.active).toBe("other");
    expect(parseCodecs(withActive("a2dp-sink-sbc"), MAC)?.active).toBe("sbc");
    expect(parseCodecs(withActive("a2dp-sink-sbc_xq"), MAC)?.active).toBe("sbc_xq");
    expect(parseCodecs(withActive("a2dp-sink"), MAC)?.active).toBe("ldac");
  });
  it("an off card has no active codec", () => {
    expect(parseCodecs(withActive("off"), MAC)?.active).toBeNull();
  });
  it("offers only what the speaker has", () => {
    expect(parseCodecs(onlyProfiles(["a2dp-sink-sbc", "a2dp-sink-aptx_hd", "off"]), MAC)?.available).toEqual(["sbc"]);
    expect(parseCodecs(onlyProfiles(["a2dp-sink-aptx_hd", "off"]), MAC)?.available).toEqual([]);
  });
  it("a speaker with no card is not connected: null", () => {
    expect(parseCodecs(CARDS, "AA:BB:CC:DD:EE:FF")).toBeNull();
    expect(parseCodecs("not json", MAC)).toBeNull();
  });
});

describe("the default codec", () => {
  it("is aptX on onboard Bluetooth and LDAC on a USB adapter", () => {
    expect(defaultCodec("onboard", ["ldac", "aptx"])).toBe("aptx");
    expect(defaultCodec("usb", ["ldac", "aptx"])).toBe("ldac");
  });
  it("falls back to the other of the two, else none", () => {
    expect(defaultCodec("onboard", ["ldac", "sbc_xq", "sbc"])).toBe("ldac");
    expect(defaultCodec("usb", ["aptx", "sbc"])).toBe("aptx");
  });
  // An Echo refused and renegotiated for ~30 s when switched to SBC-XQ just after connecting.
  it("never picks SBC-XQ or SBC: an SBC speaker stays as it connected", () => {
    expect(defaultCodec("onboard", ["sbc_xq", "sbc"])).toBeNull();
    expect(defaultCodec("usb", ["sbc"])).toBeNull();
    expect(defaultCodec("usb", [])).toBeNull();
  });
});

const OUT = "bluez_output.70_26_05_88_C3_83.1";
/**
 * PipeWire behind pactl: a profile switch takes the speaker's output away for `gap` sink reads and
 * shows the new profile after `lag` card reads, as on shelf (output gone 0.5-1.5 s).
 */
function setup(cards = CARDS, bus: "usb" | "onboard" | null = "onboard", opts: { gap?: number; lag?: number; never?: boolean; onSwitch?: (address: string) => void } = {}) {
  const db: Database = openDb(":memory:");
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  let current = cards;
  let pending: string | null = null;
  let lagLeft = 0; let gapLeft = 0;
  const log: string[] = [];
  const exec = vi.fn(async (_cmd: string, args: string[]) => {
    if (args[0] === "set-card-profile") {
      log.push(`set ${args[2]}`);
      pending = args[2]!; lagLeft = opts.lag ?? 0; gapLeft = opts.gap ?? 0;
      if (!opts.never && lagLeft === 0) { current = withActiveIn(current, pending); pending = null; }
      return { stdout: "", stderr: "" };
    }
    if (args.includes("sinks")) {
      const there = gapLeft === 0 && !opts.never;
      if (gapLeft > 0) gapLeft--;
      log.push(there ? "sinks: up" : "sinks: missing");
      return { stdout: JSON.stringify(there ? [{ index: 1, name: OUT }] : []), stderr: "" };
    }
    if (pending && !opts.never) {
      if (lagLeft > 0) lagLeft--;
      if (lagLeft === 0) { current = withActiveIn(current, pending); pending = null; }
    }
    return { stdout: current, stderr: "" };
  });
  const sleep = vi.fn(async () => { log.push("sleep"); });
  const codecs = createCodecs({ db, exec: exec as never, bus: async () => bus, sleep,
    ...(opts.onSwitch ? { onSwitch: (a: string) => { log.push(`announce ${a}`); opts.onSwitch!(a); } } : {}) });
  return { db, exec, codecs, log, sleep };
}
const switches = (exec: ReturnType<typeof setup>["exec"]) => exec.mock.calls.filter((c) => c[1][0] === "set-card-profile");
function withActiveIn(cards: string, profile: string): string {
  const all = JSON.parse(cards) as { name: string; active_profile: string }[];
  for (const c of all) if (c.name.startsWith("bluez_card.")) c.active_profile = profile;
  return JSON.stringify(all);
}

describe("switching codecs", () => {
  it("lists through pactl's JSON", async () => {
    const { codecs, exec } = setup();
    expect(await codecs.list(MAC)).toEqual({ active: "aptx", available: ["ldac", "aptx", "sbc_xq", "sbc"] });
    expect(exec).toHaveBeenCalledWith("pactl", ["-f", "json", "list", "cards"], expect.anything());
  });

  // The LDAC profile is the unsuffixed one.
  it("sets the card profile whose description names the codec", async () => {
    const { codecs, exec } = setup();
    expect(await codecs.set(MAC, "ldac")).toEqual({ ok: true });
    expect(exec).toHaveBeenCalledWith("pactl", ["set-card-profile", "bluez_card.70_26_05_88_C3_83", "a2dp-sink"], expect.anything());
  });

  // The local player must know the output is about to vanish and come back (shelf,
  // 2026-10-09: two ticks a second apart read as the speaker disconnecting).
  it("announces each switch before making it", async () => {
    const onSwitch = vi.fn();
    const { codecs, log } = setup(CARDS, "onboard", { onSwitch });
    await codecs.set(MAC, "ldac");
    expect(onSwitch).toHaveBeenCalledWith(MAC);
    expect(log.indexOf(`announce ${MAC}`)).toBeLessThan(log.findIndex((l) => l.startsWith("set ")));
  });

  it("refuses in words when the speaker isn't connected or doesn't offer it", async () => {
    const { codecs } = setup(onlyProfiles(["a2dp-sink-aptx", "off"]));
    expect(await codecs.set("AA:BB:CC:DD:EE:FF", "ldac")).toEqual({ ok: false, error: "Connect the speaker first" });
    expect(await codecs.set(MAC, "ldac")).toEqual({ ok: false, error: "This speaker doesn't offer LDAC" });
  });

  it("remembers a hand choice per speaker", async () => {
    const { codecs, db } = setup();
    expect(codecs.chosen(MAC)).toBeNull();
    codecs.remember(MAC.toLowerCase(), "ldac");
    expect(codecs.chosen(MAC)).toBe("ldac");
    const row = db.prepare("SELECT value FROM sync_state WHERE key = ?").get(`bt_codec:${MAC}`) as { value: string };
    expect(row.value).toBe("ldac");
  });
});

describe("applying the wanted codec on connect", () => {
  it("switches to the default on a first connect (onboard: aptX), and remembers it", async () => {
    const { codecs, exec } = setup(withActive("a2dp-sink"), "onboard");
    await codecs.apply(MAC);
    expect(exec).toHaveBeenCalledWith("pactl", ["set-card-profile", "bluez_card.70_26_05_88_C3_83", "a2dp-sink-aptx"], expect.anything());
    expect(codecs.chosen(MAC)).toBe("aptx");
  });
  it("goes back to the codec last used over the default", async () => {
    const { codecs, exec } = setup(withActive("a2dp-sink-aptx"), "onboard");
    codecs.remember(MAC, "ldac");
    await codecs.apply(MAC);
    expect(exec).toHaveBeenCalledWith("pactl", ["set-card-profile", "bluez_card.70_26_05_88_C3_83", "a2dp-sink"], expect.anything());
  });
  it("leaves an already-right codec alone, and remembers it", async () => {
    const { codecs, exec } = setup(withActive("a2dp-sink"), "usb");
    await codecs.apply(MAC);
    expect(exec.mock.calls.filter((c) => c[1][0] === "set-card-profile")).toEqual([]);
    expect(codecs.chosen(MAC)).toBe("ldac");
  });
  // SBC-XQ ticked last time: the next connect is SBC-XQ again, not the speaker's plain SBC.
  it("puts an SBC speaker back on SBC-XQ when that was last used", async () => {
    const { codecs, exec } = setup(onlyProfiles(["a2dp-sink-sbc", "a2dp-sink-sbc_xq", "off"]).replace('"active_profile":"a2dp-sink-aptx"', '"active_profile":"a2dp-sink-sbc"'), "onboard");
    codecs.remember(MAC, "sbc_xq");
    await codecs.apply(MAC);
    expect(exec).toHaveBeenCalledWith("pactl", ["set-card-profile", "bluez_card.70_26_05_88_C3_83", "a2dp-sink-sbc_xq"], expect.anything());
  });
  it("leaves an SBC speaker on what it connected with, and remembers that", async () => {
    const { codecs, exec } = setup(onlyProfiles(["a2dp-sink-sbc", "a2dp-sink-sbc_xq", "off"]).replace('"active_profile":"a2dp-sink-aptx"', '"active_profile":"a2dp-sink-sbc"'), "onboard");
    await codecs.apply(MAC);
    expect(exec.mock.calls.filter((c) => c[1][0] === "set-card-profile")).toEqual([]);
    expect(codecs.chosen(MAC)).toBe("sbc");
  });
  it("leaves PipeWire alone when the speaker offers none of ours", async () => {
    const { codecs, exec } = setup(onlyProfiles(["a2dp-sink-aptx_hd", "off"]), "onboard");
    await codecs.apply(MAC);
    expect(exec.mock.calls.filter((c) => c[1][0] === "set-card-profile")).toEqual([]);
  });
  it("can wait for a just-connected speaker's card to appear", async () => {
    const { codecs, exec } = setup(withActive("a2dp-sink"), "onboard");
    const real = exec.getMockImplementation()!;
    let calls = 0;
    exec.mockImplementation(async (cmd: string, args: string[]) => (
      args.includes("cards") && ++calls < 3 ? { stdout: "[]", stderr: "" } : real(cmd, args)));
    await codecs.apply(MAC, { waitMs: 1000 });
    expect(exec).toHaveBeenCalledWith("pactl", ["set-card-profile", "bluez_card.70_26_05_88_C3_83", "a2dp-sink-aptx"], expect.anything());
  });
  it("never throws", async () => {
    const exec = vi.fn(async () => { throw new Error("no pactl"); });
    const db: Database = openDb(":memory:");
    migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
    await expect(createCodecs({ db, exec: exec as never, bus: async () => "usb" }).apply(MAC)).resolves.toBeUndefined();
  });
});

// Switching takes the output away for a moment; handing it to mpv then orphans mpv's stream.
describe("a switch is finished only when PipeWire has settled", () => {
  it("set resolves once the new profile is active and the output is back", async () => {
    const { codecs, log } = setup(CARDS, "onboard", { gap: 2, lag: 1 });
    expect(await codecs.set(MAC, "ldac")).toEqual({ ok: true });
    const at = log.indexOf("set a2dp-sink");
    expect(log.slice(at)).toEqual(["set a2dp-sink", "sleep", "sinks: missing", "sleep", "sinks: missing", "sleep", "sinks: up"]);
  });
  it("apply waits the same way", async () => {
    const { codecs, log } = setup(withActive("a2dp-sink"), "onboard", { gap: 1 });
    await codecs.apply(MAC);
    expect(log[log.length - 1]).toBe("sinks: up");
    expect(log.filter((l) => l === "sinks: missing")).toHaveLength(1);
  });
  it("a switch that never settles is refused in words, after about 5 s", async () => {
    const { codecs, sleep } = setup(CARDS, "onboard", { never: true });
    expect(await codecs.set(MAC, "ldac")).toEqual({ ok: false, error: "The speaker didn't take the new codec — try again" });
    expect(sleep).toHaveBeenCalledTimes(20);
  });
  // A Settings connect applies in the background while a play's connect applies too.
  it("applies for one speaker one at a time: only one switch", async () => {
    const { codecs, exec } = setup(withActive("a2dp-sink"), "onboard", { gap: 2 });
    await Promise.all([codecs.apply(MAC), codecs.apply(MAC)]);
    expect(switches(exec)).toHaveLength(1);
  });
  it("a play's apply waits for the one in flight", async () => {
    const { codecs, log } = setup(withActive("a2dp-sink"), "onboard", { gap: 2 });
    const first = codecs.apply(MAC);
    await codecs.apply(MAC);
    log.push("second done");
    await first;
    expect(log.indexOf("sinks: up")).toBeLessThan(log.indexOf("second done"));
  });
});
