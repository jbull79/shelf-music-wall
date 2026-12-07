import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { SonosSound } from "../sinks/sonos/soap.js";

export const NOT_RESPONDING = "That speaker isn't responding";
export const NO_SUCH_SETTING = "That speaker doesn't have that setting";

/**
 * Shelf's own presets: a Sonos has none, only bass, treble and loudness, so each preset is a set
 * of those three (the owner, 2026-10-28: "both" presets and sliders). The one whose values a speaker
 * has is shown as chosen; any other mix is "Custom".
 */
export const PRESETS = [
  { id: "flat", name: "Flat", bass: 0, treble: 0, loudness: false },
  { id: "bass", name: "More bass", bass: 4, treble: 0, loudness: false },
  { id: "bright", name: "Bright", bass: 0, treble: 3, loudness: false },
  { id: "warm", name: "Warm", bass: 2, treble: -2, loudness: false },
  { id: "night", name: "Late night", bass: -2, treble: 0, loudness: true },
] as const;

export interface SonosSpeaker { id: string; room: string; model: string; host: string }

const level = z.number().int().min(-10).max(10);
const change = z.object({
  bass: level, treble: level, loudness: z.boolean(), crossfade: z.boolean(),
  nightMode: z.boolean(), speech: z.boolean(),
  preset: z.enum(PRESETS.map((p) => p.id) as [string, ...string[]]),
}).partial().strict().refine((c) => Object.keys(c).length > 0);

const presetOf = (s: SonosSound): string | null =>
  PRESETS.find((p) => p.bass === s.bass && p.treble === s.treble && p.loudness === s.loudness)?.id ?? null;

/**
 * Settings -> Sonos: each Sonos speaker's own sound -- bass, treble, loudness, crossfade, and a
 * soundbar's night sound and speech enhancement -- read from and set on the speaker itself, so the
 * Sonos app sees the same. On the wall's (kiosk) surface. One log line per change.
 */
export function registerSonosRoutes(app: FastifyInstance, deps: {
  /** The Sonos speakers found now. */
  speakers: () => SonosSpeaker[];
  client: (host: string) => { sound(): Promise<SonosSound>; setSound(change: Partial<SonosSound>): Promise<void> };
  log?: (line: string) => void;
}): void {
  const log = deps.log ?? ((line: string) => console.log(line));

  const describe = async (sp: SonosSpeaker) => {
    const base = { id: sp.id, room: sp.room, model: sp.model };
    try {
      const s = await deps.client(sp.host).sound();
      return { ...base, ok: true as const, ...s, preset: presetOf(s) };
    } catch {
      return { ...base, ok: false as const, error: NOT_RESPONDING };
    }
  };

  app.get("/api/sonos/sound", async () => ({
    speakers: await Promise.all(deps.speakers().map(describe)),
    presets: PRESETS,
  }));

  app.put<{ Params: { id: string } }>("/api/sonos/sound/:id", async (req, reply) => {
    const p = change.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "invalid sound setting" });
    const sp = deps.speakers().find((s) => s.id === req.params.id);
    if (!sp) return reply.code(404).send({ error: "no such speaker" });
    const { preset, ...given } = p.data;
    // zod's partial gives `?: T | undefined`; keep only what was sent
    const rest = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) as Partial<SonosSound>;
    const chosen = PRESETS.find((x) => x.id === preset);
    const set: Partial<SonosSound> = chosen ? { bass: chosen.bass, treble: chosen.treble, loudness: chosen.loudness, ...rest } : rest;
    const client = deps.client(sp.host);
    let now: SonosSound;
    try { now = await client.sound(); } catch { return reply.code(409).send({ error: NOT_RESPONDING }); }
    // a setting only a soundbar has is refused on a speaker without it, not sent to be faulted
    if ((set.nightMode !== undefined && now.nightMode === null) || (set.speech !== undefined && now.speech === null)) {
      return reply.code(409).send({ error: NO_SUCH_SETTING });
    }
    try { await client.setSound(set); } catch { return reply.code(409).send({ error: NOT_RESPONDING }); }
    log(`sonos: ${sp.room} sound ${chosen ? `"${chosen.name}"` : JSON.stringify(set)}`);
    return describe(sp);
  });
}
