import { describe, expect, it, vi } from "vitest";
import { createPactlDevices, createPactlStreamState, createPactlVolumeMode, createStubDevices, parseSinks, screenOutput, streamStateFrom, volumeModeFrom, STUB_DEVICES } from "./audioDevices.js";

// Real `pactl list short sinks` output from a Pi running PipeWire, tabs and all.
const SINKS = [
  "1\talsa_output.platform-107c000000.hdmi.hdmi-stereo\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED",
  "2\talsa_output.platform-soc_sound.stereo-fallback\tPipeWire\ts32le 2ch 48000Hz\tRUNNING",
  "3\tbluez_output.E4_5F_01_0F_52_67.1\tPipeWire\ts16le 2ch 48000Hz\tSUSPENDED",
  "",
].join("\n");

describe("what this machine can play out of", () => {
  it("finds the wired outputs worth choosing", () => {
    expect(parseSinks(SINKS).map((d) => d.kind)).toEqual(["analogue"]);
  });

  // shelf's own lines (2026-10-08). HDMI is where the wall's screen already plays -- "This
  // screen" in the picker -- and the Pi 4's headphone jack (fe00b840 mailbox) has nothing plugged in.
  it("leaves out HDMI and the Pi's own headphone jack", () => {
    const pi4 = [
      "68\talsa_output.platform-fe00b840.mailbox.stereo-fallback\tPipeWire\ts16le 2ch 48000Hz\tSUSPENDED",
      "69\talsa_output.platform-fef00700.hdmi.hdmi-stereo\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED",
      "",
    ].join("\n");
    expect(parseSinks(pi4)).toEqual([]);
  });

  it("names a sound card readably rather than by its node path", () => {
    const card = parseSinks(SINKS).find((d) => d.kind === "analogue")!;
    expect(card.name).toBe("soc sound");
  });

  it("marks the one PipeWire would pick by itself", () => {
    const found = parseSinks(SINKS, "alsa_output.platform-soc_sound.stereo-fallback");
    expect(found.filter((d) => d.isDefault).map((d) => d.kind)).toEqual(["analogue"]);
  });

  it("survives output that is not what it expected", () => {
    expect(parseSinks("")).toEqual([]);
    expect(parseSinks("\n\n")).toEqual([]);
    expect(parseSinks("no sinks available")).toEqual([]);
  });

  describe("reading the real machine", () => {
    it("lists what pactl reports", async () => {
      const exec = vi.fn(async (_c: string, args?: readonly string[]) =>
        ({ stdout: args?.[0] === "get-default-sink" ? "" : SINKS, stderr: "" }));
      const found = await createPactlDevices({ exec: exec as never }).list();
      expect(found.map((d) => d.id)).toEqual(["alsa_output.platform-soc_sound.stereo-fallback"]);
    });

    /**
     * No PipeWire, no pactl, or no session bus -- all of which are the normal case inside the
     * container today. An empty list is honest; an error would take the whole destinations
     * list down with it, and the wall would lose the browser output too.
     */
    it("offers nothing rather than failing when there is no PipeWire", async () => {
      const exec = vi.fn(async () => { throw new Error("ENOENT"); });
      await expect(createPactlDevices({ exec: exec as never }).list()).resolves.toEqual([]);
    });
  });

  describe("the stand-in", () => {
    it("looks like a Pi with a hat fitted and a speaker paired", async () => {
      const found = await createStubDevices().listAll!();
      expect(found.map((d) => d.kind)).toEqual(["analogue", "bluetooth"]);
    });

    it("leaves Bluetooth out of list, as the real thing does, but keeps it in listAll", async () => {
      expect((await createStubDevices().list()).map((d) => d.kind)).toEqual(["analogue"]);
    });

    it("can be given whatever a test needs", async () => {
      expect(await createStubDevices([]).list()).toEqual([]);
      expect(await createStubDevices(STUB_DEVICES).listAll!()).toHaveLength(2);
    });
  });
});

it("leaves Bluetooth outputs out: those come from the Bluetooth helper", () => {
  const out = parseSinks("1\talsa_output.platform-soc_sound.stereo-fallback\tPipeWire\ts32le 2ch 48000Hz\tIDLE\n"
    + "2\tbluez_output.AA_BB_CC_DD_EE_FF.1\tPipeWire\ts16le 2ch 48000Hz\tIDLE\n");
  expect(out.map((d) => d.id)).toEqual(["alsa_output.platform-soc_sound.stereo-fallback"]);
});

describe("the native wall's screen output (rust wall stage 3, ruling 3)", () => {
  const pi4 = [
    "68\talsa_output.platform-fe00b840.mailbox.stereo-fallback\tPipeWire\ts16le 2ch 48000Hz\tSUSPENDED",
    "69\talsa_output.platform-fef00700.hdmi.hdmi-stereo\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED",
    "",
  ].join("\n");

  it("screen output is the HiFiBerry when fitted, else the headphone jack, else none", () => {
    expect(screenOutput(parseSinks(SINKS, "", { all: true }))).toEqual({ id: "alsa_output.platform-soc_sound.stereo-fallback", description: "HiFiBerry" });
    expect(screenOutput(parseSinks(pi4, "", { all: true }))).toEqual({ id: "alsa_output.platform-fe00b840.mailbox.stereo-fallback", description: "Headphone jack" });
    const hdmiOnly = "69\talsa_output.platform-fef00700.hdmi.hdmi-stereo\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED\n";
    expect(screenOutput(parseSinks(hdmiOnly, "", { all: true }))).toBeNull();
    // review A: a Pi 5 names its SoC sound node with the bus address
    const pi5 = "70\talsa_output.platform-soc_107c000000_sound.stereo-fallback\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED\n";
    expect(screenOutput(parseSinks(pi5, "", { all: true }))?.description).toBe("HiFiBerry");
  });
});

describe("parsing Bluetooth sinks when asked to", () => {
  it("keeps a bluez sink as kind bluetooth with the MAC, colons and all", () => {
    const out = parseSinks(SINKS, "", { all: true });
    const bt = out.find((d) => d.kind === "bluetooth")!;
    expect(bt.id).toBe("bluez_output.E4_5F_01_0F_52_67.1");
    // A MAC ending in digits must keep its last octet.
    expect(bt.name).toBe("E4:5F:01:0F:52:67");
  });

  it("lists everything via listAll, and leaves Bluetooth out of list", async () => {
    const exec = vi.fn(async (_c: string, args: string[]) =>
      ({ stdout: args[0] === "list" ? SINKS : "" })) as never;
    const dev = createPactlDevices({ exec });
    expect((await dev.list()).some((d) => d.kind === "bluetooth")).toBe(false);
    expect((await dev.listAll!()).some((d) => d.kind === "bluetooth")).toBe(true);
  });

  // listAll answers "does this output exist?" for the local sink. Filtered like the picker, a
  // Pi whose Bluetooth speaker had just dropped listed nothing at all -- which read as "can't
  // tell" -- so the drop went unnoticed (shelf, 2026-10-08).
  it("listAll keeps the outputs the picker hides", async () => {
    const exec = vi.fn(async (_c: string, args: string[]) =>
      ({ stdout: args[0] === "list" ? SINKS : "" })) as never;
    const ids = (await createPactlDevices({ exec }).listAll!()).map((d) => d.id);
    expect(ids).toContain("alsa_output.platform-107c000000.hdmi.hdmi-stereo");
  });
});

// Shaped like shelf's `pactl -f json list sinks` / `list sink-inputs` (2026-10-08), trimmed.
// mpv's stream is told apart by application.process.id; every Shelf mpv is named "shelf".
const OUT = "bluez_output.70_26_05_88_C3_83.1";
const jsonSinks = (names: string[]) => JSON.stringify(names.map((name, i) => ({ index: 6019 + i, name })));
const jsonInputs = (rows: [number, number][]) => JSON.stringify(rows.map(([pid, sink], i) => ({
  index: 7172 + i, sink, properties: {
    "application.name": "shelf", "application.process.id": String(pid), "media.name": "Dance of the Blessed Spirits - mpv",
  },
})));

describe("where a local mpv's stream stands", () => {
  it("attached when its stream plays into the output", () => {
    expect(streamStateFrom(jsonSinks([OUT]), jsonInputs([[1363, 6019]]), 1363, OUT)).toBe("attached");
  });
  // A codec switch recreates the output under the same name; the stream is left on sink 4294967295.
  it("orphaned when the output is there but the stream is attached to nothing", () => {
    expect(streamStateFrom(jsonSinks([OUT]), jsonInputs([[1363, 4294967295]]), 1363, OUT)).toBe("orphaned");
  });
  it("orphaned when the stream is in another output", () => {
    expect(streamStateFrom(jsonSinks(["alsa_output.x", OUT]), jsonInputs([[1363, 6019]]), 1363, OUT)).toBe("orphaned");
  });
  it("finds its own stream by process id, not another mpv's", () => {
    expect(streamStateFrom(jsonSinks([OUT]), jsonInputs([[999, 6019], [1363, 4294967295]]), 1363, OUT)).toBe("orphaned");
  });
  it("gone when the output no longer exists", () => {
    expect(streamStateFrom(jsonSinks(["alsa_output.x"]), jsonInputs([[1363, 4294967295]]), 1363, OUT)).toBe("gone");
  });
  it("unknown on empty or broken data, no stream of that process, or no pid", () => {
    expect(streamStateFrom("[]", jsonInputs([[1363, 6019]]), 1363, OUT)).toBe("unknown");
    expect(streamStateFrom("nope", "[]", 1363, OUT)).toBe("unknown");
    expect(streamStateFrom(jsonSinks([OUT]), jsonInputs([[999, 6019]]), 1363, OUT)).toBe("unknown");
    expect(streamStateFrom(jsonSinks([OUT]), jsonInputs([[1363, 6019]]), undefined, OUT)).toBe("unknown");
  });
  it("asks pactl in JSON, and reads a failure as unknown", async () => {
    const exec = vi.fn(async (_c: string, args: string[]) => ({
      stdout: args.includes("sinks") ? jsonSinks([OUT]) : jsonInputs([[1363, 4294967295]]), stderr: "",
    }));
    expect(await createPactlStreamState({ exec: exec as never })(1363, OUT)).toBe("orphaned");
    expect(exec).toHaveBeenCalledWith("pactl", ["-f", "json", "list", "sinks"], expect.anything());
    expect(exec).toHaveBeenCalledWith("pactl", ["-f", "json", "list", "sink-inputs"], expect.anything());
    const failing = vi.fn(async () => { throw new Error("no pactl"); });
    expect(await createPactlStreamState({ exec: failing as never })(1363, OUT)).toBe("unknown");
  });
});

describe("whether an output has a volume of its own", () => {
  const flagged = (flags: string[]) => JSON.stringify([{ name: OUT, flags }]);
  it("hardware with HW_VOLUME_CTRL, fixed without it", () => {
    expect(volumeModeFrom(flagged(["HARDWARE", "HW_VOLUME_CTRL", "DECIBEL_VOLUME", "LATENCY"]), OUT)).toBe("hardware");
    expect(volumeModeFrom(flagged(["HARDWARE", "DECIBEL_VOLUME", "LATENCY"]), OUT)).toBe("fixed");
  });
  it("unknown when the output is missing or the data is unreadable", () => {
    expect(volumeModeFrom("[]", OUT)).toBe("unknown");
    expect(volumeModeFrom("nope", OUT)).toBe("unknown");
    expect(volumeModeFrom(JSON.stringify([{ name: OUT }]), OUT)).toBe("unknown");
  });
  it("asks pactl in JSON, and reads a failure as unknown", async () => {
    const exec = vi.fn(async () => ({ stdout: flagged(["HARDWARE"]), stderr: "" }));
    expect(await createPactlVolumeMode({ exec: exec as never })(OUT)).toBe("fixed");
    expect(exec).toHaveBeenCalledWith("pactl", ["-f", "json", "list", "sinks"], expect.anything());
    const failing = vi.fn(async () => { throw new Error("no pactl"); });
    expect(await createPactlVolumeMode({ exec: failing as never })(OUT)).toBe("unknown");
  });
});
