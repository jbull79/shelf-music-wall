import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { describeCode, aqiBand, type Weather } from "../weather/weather.js";

/**
 * The resting wall's server side (Settings > Dev spikes; spec 2026-10-04-wall-rest-mode-design.md):
 * weather for the clock, and the display power switch. Kiosk surface only, like power-off: the
 * companion (phone) app never registers these.
 */
export interface RestDeps {
  weather?: Weather;
  /**
   * Turns the wall's own display off or on. The server cannot reach the display from inside its
   * container, so this drops a request file that a host unit acts on (wlopm). Absent where there
   * is no host bridge: the route 404s and the wall falls back to a black screen.
   */
  onDisplayPower?: (on: boolean) => Promise<void> | void;
}

const placeBody = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  name: z.string().min(1).max(80),
});

export function registerRestRoutes(app: FastifyInstance, deps: RestDeps): void {
  const weather = deps.weather;
  if (weather) {
    app.get("/api/weather", async () => {
      const reading = await weather.current();
      return {
        place: weather.place(),
        reading: reading ? { ...reading, ...describeCode(reading.code), aqiBand: reading.aqi === null ? null : aqiBand(reading.aqi) } : null,
      };
    });
    app.post("/api/weather/guess", async (_req, reply) => {
      try { return { place: await weather.guessPlace() }; } catch { return reply.code(502).send({ error: "could not guess the place" }); }
    });
    app.get<{ Querystring: { q?: string } }>("/api/weather/places", async (req, reply) => {
      const q = (req.query.q ?? "").trim();
      if (q.length < 2 || q.length > 80) return reply.code(400).send({ error: "search for a town" });
      try { return { places: await weather.searchPlaces(q) }; } catch { return reply.code(502).send({ error: "could not search" }); }
    });
    app.put("/api/weather/place", async (req, reply) => {
      const parsed = placeBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: "invalid place" });
      weather.choosePlace({ ...parsed.data, source: "chosen" });
      return { place: weather.place() };
    });
  }

  app.post("/api/display/power", async (req, reply) => {
    if (!deps.onDisplayPower) return reply.code(404).send({ error: "this wall cannot switch its screen off" });
    const parsed = z.object({ on: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "say on or off" });
    try { await deps.onDisplayPower(parsed.data.on); } catch { return reply.code(500).send({ error: "could not ask the display" }); }
    return reply.code(202).send({ ok: true });
  });
}
