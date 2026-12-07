import { describe, expect, it, vi } from "vitest";
import { createConnectSpeaker } from "./connectSpeaker.js";

const OUT = "bluez_output.AA_AA_AA_AA_AA_AA.1";
const A = "AA:AA:AA:AA:AA:AA";

describe("connecting a speaker for the local sink", () => {
  it("applies the wanted codec after a fresh connect, once the output is up, before answering", async () => {
    const order: string[] = [];
    let up = false;
    const connect = createConnectSpeaker({
      bluetoothOutput: async () => { order.push("look"); return up ? OUT : null; },
      connect: async () => { order.push("connect"); up = true; return { ok: true }; },
      codecs: { apply: async (a: string) => { order.push(`codec ${a}`); } },
      everyMs: 1,
    });
    expect(await connect(A)).toBe(OUT);
    expect(order).toEqual(["look", "connect", "look", `codec ${A}`]);
  });

  // A speaker that connected itself (switched on) never went through a fresh connect here.
  it("applies it to an already-connected speaker too: mpv hasn't started yet", async () => {
    const apply = vi.fn(async () => {});
    const connect = createConnectSpeaker({ bluetoothOutput: async () => OUT, connect: async () => ({ ok: true }), codecs: { apply } });
    expect(await connect(A)).toBe(OUT);
    expect(apply).toHaveBeenCalledWith(A);
  });

  it("applies nothing when the speaker never comes up", async () => {
    const apply = vi.fn(async () => {});
    const connect = createConnectSpeaker({
      bluetoothOutput: async () => null, connect: async () => ({ ok: false, error: "no" }), codecs: { apply }, everyMs: 1,
    });
    expect(await connect(A)).toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });

  it("works with no codec support", async () => {
    const connect = createConnectSpeaker({ bluetoothOutput: async () => OUT, connect: async () => ({ ok: true }) });
    expect(await connect(A)).toBe(OUT);
  });

  // shelf, 2026-10-09: headphones switched on try to reconnect to the Pi themselves; Shelf's
  // connect at the same moment got "Operation already in progress" and play said "Can't reach
  // the speaker" though they were on. A failed connect may just be busy: keep looking, try again.
  it("a busy connect is not the end: the speaker's own connection is picked up", async () => {
    let looks = 0;
    const connect = createConnectSpeaker({
      bluetoothOutput: async () => (++looks > 4 ? OUT : null),
      connect: async () => ({ ok: false, error: "org.bluez.Error.InProgress" }),
      everyMs: 1,
    });
    expect(await connect(A)).toBe(OUT);
  });

  it("tries the connect again while the speaker hasn't come up", async () => {
    let tries = 0; let up = false;
    const connect = createConnectSpeaker({
      bluetoothOutput: async () => (up ? OUT : null),
      connect: async () => { tries++; if (tries === 2) { up = true; return { ok: true }; } return { ok: false, error: "busy" }; },
      everyMs: 1,
    });
    expect(await connect(A)).toBe(OUT);
    expect(tries).toBe(2);
  });

  it("a speaker that stays off still fails, after a few tries", async () => {
    const tries = vi.fn(async () => ({ ok: false as const, error: "Host is down" }));
    const connect = createConnectSpeaker({ bluetoothOutput: async () => null, connect: tries, everyMs: 1 });
    expect(await connect(A)).toBeNull();
    expect(tries).toHaveBeenCalledTimes(3);
  });

  // shelf, 2026-10-09 (second try): retrying a busy connect kept colliding with the headphones'
  // own reconnect, ~8 s a time, so neither got through. Busy means wait for it, not try again.
  it("once a connect is busy, it waits for that connection instead of trying again", async () => {
    let looks = 0;
    const tries = vi.fn(async () => ({ ok: false as const, error: "Can't reach the speaker", busy: true as const }));
    const connect = createConnectSpeaker({
      bluetoothOutput: async () => (++looks > 50 ? OUT : null), // well past the old 40-look window
      connect: tries, everyMs: 1,
    });
    expect(await connect(A)).toBe(OUT);
    expect(tries).toHaveBeenCalledTimes(1);
  });
});
