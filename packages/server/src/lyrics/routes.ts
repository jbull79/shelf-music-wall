import type { FastifyInstance } from "fastify";
import type { LyricsService } from "./service.js";

/**
 * GET /api/lyrics/:workId -> { lyrics: { synced, lines: [{ t, text }] } | null }.
 * Not registered at all when the feature is off (SHELF_LYRICS=0): the wall then gets a 404,
 * treats it as "no lyrics", and never shows the button.
 */
export function registerLyricsRoutes(app: FastifyInstance, lyrics: LyricsService): void {
  app.get<{ Params: { workId: string } }>("/api/lyrics/:workId", async (req, reply) => {
    const workId = req.params.workId;
    if (workId.length > 140) return reply.code(400).send({ error: "invalid track" });
    return { lyrics: await lyrics.forTrack(workId) };
  });
}
