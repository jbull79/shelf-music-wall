import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { PRESETS, registerSonosRoutes, NOT_RESPONDING } from "./sonos.js";
import type { SonosSound } from "../sinks/sonos/soap.js";

const kitchen = { id: "sonos:RINCON_K", room: "Kitchen", model: "Sonos One", host: "192.168.1.33" };
const lounge = { id: "sonos:RINCON_L", room: "Lounge", model: "Sonos Beam", host: "192.168.1.34" };
const plain = (over: Partial<SonosSound> = {}): SonosSound => ({ bass: 5, treble: 0, loudness: true, crossfade: false, nightMode: null, speech: null, ...over });

/** Speakers whose settings live in a map, so a set is seen by the next read. */
function speakers(start: Record<string, SonosSound>, down: string[] = []) {
  const state = { ...start };
  const setSound = vi.fn(async (host: string, change: Partial<SonosSound>) => { state[host] = { ...state[host]!, ...change }; });
  const client = (host: string) => ({
    sound: async () => { if (down.includes(host)) throw new Error("timeout"); return state[host]!; },
    setSound: (change: Partial<SonosSound>) => (down.includes(host) ? Promise.reject(new Error("timeout")) : setSound(host, change)),
  });
  return { state, setSound, client };
}

const app = (list = [kitchen, lounge], s = speakers({ [kitchen.host]: plain(), [lounge.host]: plain({ bass: 0, loudness: false, nightMode: false, speech: true }) }), log = vi.fn()) => {
  const a = Fastify();
  registerSonosRoutes(a, { speakers: () => list, client: s.client, log });
  return { a, s, log };
};
const put = (a: ReturnType<typeof Fastify>, id: string, payload: unknown) =>
  a.inject({ method: "PUT", url: `/api/sonos/sound/${encodeURIComponent(id)}`, payload: payload as object });

describe("Settings -> Sonos (the owner, 2026-10-28)", () => {
  it("lists each speaker's sound, and the presets", async () => {
    const { a } = app();
    const res = await a.inject({ url: "/api/sonos/sound" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.presets.map((p: { name: string }) => p.name)).toEqual(["Flat", "More bass", "Bright", "Warm", "Late night"]);
    expect(body.speakers).toEqual([
      { id: kitchen.id, room: "Kitchen", model: "Sonos One", ok: true, bass: 5, treble: 0, loudness: true, crossfade: false, nightMode: null, speech: null, preset: null },
      { id: lounge.id, room: "Lounge", model: "Sonos Beam", ok: true, bass: 0, treble: 0, loudness: false, crossfade: false, nightMode: false, speech: true, preset: "flat" },
    ]);
  });

  it("names the preset whose values a speaker has", async () => {
    const bass = PRESETS.find((p) => p.id === "bass")!;
    const { a } = app([kitchen], speakers({ [kitchen.host]: plain({ bass: bass.bass, treble: bass.treble, loudness: bass.loudness }) }));
    expect((await a.inject({ url: "/api/sonos/sound" })).json().speakers[0].preset).toBe("bass");
  });

  it("says so for a speaker that does not answer, and still lists the others", async () => {
    const { a } = app(undefined, speakers({ [kitchen.host]: plain(), [lounge.host]: plain() }, [lounge.host]));
    const [k, l] = (await a.inject({ url: "/api/sonos/sound" })).json().speakers;
    expect(k.ok).toBe(true);
    expect(l).toEqual({ id: lounge.id, room: "Lounge", model: "Sonos Beam", ok: false, error: NOT_RESPONDING });
  });

  it("no speakers: an empty list", async () => {
    const { a } = app([]);
    expect((await a.inject({ url: "/api/sonos/sound" })).json().speakers).toEqual([]);
  });

  it("sets what it is sent and answers with the speaker as it now is", async () => {
    const { a, s, log } = app();
    const res = await put(a, kitchen.id, { bass: -3, crossfade: true });
    expect(res.statusCode).toBe(200);
    expect(s.setSound).toHaveBeenCalledWith(kitchen.host, { bass: -3, crossfade: true });
    expect(res.json()).toMatchObject({ id: kitchen.id, bass: -3, crossfade: true, ok: true });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^sonos: Kitchen sound/));
  });

  it("a preset sets bass, treble and loudness together", async () => {
    const { a, s } = app();
    const night = PRESETS.find((p) => p.id === "night")!;
    const res = await put(a, kitchen.id, { preset: "night" });
    expect(s.setSound).toHaveBeenCalledWith(kitchen.host, { bass: night.bass, treble: night.treble, loudness: night.loudness });
    expect(res.json().preset).toBe("night");
  });

  it("refuses what is not a setting, a level out of range, and an unknown preset", async () => {
    const { a, s } = app();
    for (const body of [{ bass: 11 }, { treble: 2.5 }, { volume: 1 }, { preset: "loud" }, {}, { loudness: "yes" }]) {
      expect((await put(a, kitchen.id, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(s.setSound).not.toHaveBeenCalled();
  });

  it("a speaker it does not know is a 404; one that does not answer a 409", async () => {
    const { a } = app(undefined, speakers({ [kitchen.host]: plain(), [lounge.host]: plain() }, [lounge.host]));
    expect((await put(a, "sonos:RINCON_X", { bass: 1 })).statusCode).toBe(404);
    const res = await put(a, lounge.id, { bass: 1 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe(NOT_RESPONDING);
  });

  it("night sound or speech on a speaker that has neither is refused", async () => {
    const { a, s } = app();
    expect((await put(a, kitchen.id, { nightMode: true })).statusCode).toBe(409);
    expect(s.setSound).not.toHaveBeenCalled();
  });
});
