import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Database } from "better-sqlite3";
import type { createCatalogStore } from "../catalog/store.js";
import type { LibraryProvider } from "../library/types.js";
import type { createPlayerService } from "../player/service.js";
import { copyPassHeaders } from "../net/passHeaders.js";
import type { MediaSessions } from "../player/mediaSessions.js";
import type { DestinationRouter } from "../player/routing.js";
import { episodeIdOf } from "../podcasts/ids.js";
import { stationIdOf } from "../radio/ids.js";

// Playback routes: the player, its destinations, and the station stream proxy. Split out of routes.ts.

export interface PlayerDeps {
  player: ReturnType<typeof createPlayerService>;
  /** For "surprise me" -- picking an album at random. Absent leaves that route a 404. */
  store?: ReturnType<typeof createCatalogStore>;
}

const playBody = z.object({
  workId: z.string().min(1).max(140),
  mode: z.enum(["all", "favourites", "track"]),
  /** The list a track is played from (a cover's Top 20 or Starred), for PlayerState.source. */
  source: z.string().max(140).optional(),
});

/** A playlist is played by its own id, not by a work_id: it is ours, not the library's. */
const playPlaylistBody = z.object({
  playlistId: z.number().int().positive(),
  startAt: z.number().int().min(0).optional(),
  /** The song tapped inside the album at `startAt`. */
  song: z.string().min(1).max(140).optional(),
});
const queueBody = z.object({
  workId: z.string().min(1).max(140),
  kind: z.enum(["album", "track", "episode"]),
  where: z.enum(["next", "last"]),
});
const playStationBody = z.object({ stationId: z.number().int().positive() });
const playEpisodeBody = z.object({ episodeId: z.number().int().positive() });
const showBody = z.object({ id: z.number().int().positive() });
const moveBody = z.object({
  from: z.number().int().min(0),
  to: z.number().int().min(0),
  workId: z.string().min(1).max(140).optional(),
});

const destinationBody = z.object({ id: z.string().min(1).max(120) });
export interface DestinationDeps {
  destinations: DestinationRouter;
}

/**
 * Where the music comes out.
 *
 * Two routes and no state of their own: the registry remembers the choice and the router does
 * the swapping. A refusal comes back as 409 with the reason in it, because "that speaker is
 * off" is an ordinary thing for a person to have just done, not a server fault -- and the
 * picker has to be able to say which speaker and why.
 */
export function registerDestinationRoutes(app: FastifyInstance, deps: DestinationDeps): void {
  app.get("/api/destinations", async () => ({
    destinations: deps.destinations.list(),
    selected: deps.destinations.current(),
  }));

  app.post("/api/player/destination", async (req, reply) => {
    const parsed = destinationBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid destination request" });

    const result = await deps.destinations.select(parsed.data.id);
    if (!result.ok) {
      return reply.code(409).send({ error: result.reason ?? "that destination cannot be used" });
    }
    return { destinations: deps.destinations.list(), selected: deps.destinations.current() };
  });
}
const seekBody = z.object({ positionS: z.number().min(0).max(86_400) });
const volumeBody = z.object({ level: z.number().min(0).max(1) });
const shuffleBody = z.object({ on: z.boolean() });
const repeatBody = z.object({ mode: z.enum(["off", "all", "one"]) });

export function registerPlayerRoutes(app: FastifyInstance, deps: PlayerDeps): void {
  const { player } = deps;

  app.get("/api/player", async () => player.getState());

  app.post("/api/player/play", async (req, reply) => {
    const parsed = playBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid play request" });
    if (parsed.data.mode === "track") player.playTrack(parsed.data.workId, parsed.data.source ?? null);
    else player.playAlbum(parsed.data.workId, parsed.data.mode);
    return player.getState();
  });

  app.post("/api/player/play-playlist", async (req, reply) => {
    const parsed = playPlaylistBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid play request" });
    const played = player.playPlaylist(parsed.data.playlistId, parsed.data.startAt, parsed.data.song);
    if (!played) return reply.code(404).send({ error: "nothing playable in that playlist" });
    return player.getState();
  });

  app.post("/api/player/play-station", async (req, reply) => {
    const parsed = playStationBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid play request" });
    if (!player.playStation(parsed.data.stationId)) {
      return reply.code(404).send({ error: "that station has nothing this machine can play" });
    }
    return player.getState();
  });

  app.post("/api/player/play-episode", async (req, reply) => {
    const parsed = playEpisodeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid play request" });
    if (!player.playEpisode(parsed.data.episodeId)) {
      return reply.code(404).send({ error: "that episode cannot be played" });
    }
    return player.getState();
  });

  /** A show's cover ▶ and its long push: the episode to play next, played or queued last. */
  app.post("/api/player/play-show", async (req, reply) => {
    const parsed = showBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid show" });
    if (!player.playShow(parsed.data.id)) return reply.code(404).send({ error: "that show has nothing to play" });
    return player.getState();
  });
  app.post("/api/player/queue-show", async (req, reply) => {
    const parsed = showBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid show" });
    if (!player.queueShow(parsed.data.id)) return reply.code(404).send({ error: "that show has nothing to queue" });
    return player.getState();
  });

  /** The episode ■: forget its place so it starts over (stops it first if it is playing). */
  app.post("/api/player/forget-episode", async (req, reply) => {
    const parsed = playEpisodeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid request" });
    if (!player.forgetEpisodePlace(parsed.data.episodeId)) {
      return reply.code(404).send({ error: "no such episode" });
    }
    return player.getState();
  });

  app.post("/api/player/queue", async (req, reply) => {
    const parsed = queueBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid queue request" });
    player.enqueue(parsed.data.workId, parsed.data.kind, parsed.data.where);
    return player.getState();
  });

  app.post<{ Body: { position?: unknown; workId?: unknown } }>("/api/player/queue/remove", async (req, reply) => {
    const body = (req.body ?? {}) as { position?: unknown; workId?: unknown };
    const { position, workId } = body;
    if (typeof position !== "number" || !Number.isInteger(position) || position < 0) {
      return reply.code(400).send({ error: "invalid position" });
    }
    if (workId !== undefined && (typeof workId !== "string" || workId === "")) {
      return reply.code(400).send({ error: "invalid workId" });
    }
    if (player.removeFromQueue(position, workId) === "conflict") {
      return reply.code(409).send({ error: "queue changed", state: player.getState() });
    }
    return player.getState();
  });

  /**
   * Reorders one upcoming entry (a drag on the phone). The workId guards against a second
   * editor having changed the queue since the caller looked; the 409 carries the fresh state
   * so the caller can redraw without another round-trip.
   */
  app.post("/api/player/queue/move", async (req, reply) => {
    const parsed = moveBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid move" });
    const { from, to, workId } = parsed.data;
    const result = player.moveInQueue(from, to, workId);
    if (result === "conflict") return reply.code(409).send({ error: "queue changed", state: player.getState() });
    if (result === "invalid") return reply.code(400).send({ error: "that entry cannot move" });
    return player.getState();
  });

  app.post("/api/player/queue/clear", async () => { player.clearQueue(); return player.getState(); });

  app.post("/api/player/pause", async () => { player.pause(); return player.getState(); });
  app.post("/api/player/resume", async () => { player.resume(); return player.getState(); });
  app.post("/api/player/stop", async () => { player.stop(); return player.getState(); });
  app.post("/api/player/next", async () => { player.next(); return player.getState(); });
  app.post("/api/player/previous", async () => { player.previous(); return player.getState(); });

  app.post("/api/player/seek", async (req, reply) => {
    const parsed = seekBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid seek" });
    player.seek(parsed.data.positionS);
    return player.getState();
  });

  app.post("/api/player/volume", async (req, reply) => {
    const parsed = volumeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid volume" });
    player.setVolume(parsed.data.level);
    return player.getState();
  });

  app.post("/api/player/shuffle", async (req, reply) => {
    const parsed = shuffleBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid shuffle" });
    player.setShuffle(parsed.data.on);
    return player.getState();
  });

  app.post("/api/player/repeat", async (req, reply) => {
    const parsed = repeatBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid repeat" });
    player.setRepeat(parsed.data.mode);
    return player.getState();
  });

  app.post("/api/player/surprise", async (_req, reply) => {
    const album = deps.store?.randomAlbum();
    if (!album) return reply.code(404).send({ error: "nothing on the shelf to play" });
    player.playAlbum(album.workId, "all");
    return player.getState();
  });
}

export interface StreamDeps {
  store: ReturnType<typeof createCatalogStore>;
  db: Database;
  library: LibraryProvider;
  fetchImpl?: typeof fetch;
}

/** Serve one track's audio, honouring Range. Shared by the kiosk stream and the companion media route. */
function makeServe(deps: StreamDeps) {
  const doFetch = deps.fetchImpl ?? fetch;

  return async function serve(
    workId: string, range: string | undefined, reply: FastifyReply,
  ): Promise<FastifyReply> {
    const row = deps.db.prepare(
      "SELECT upstream_id, missing_since FROM tracks WHERE work_id = ?",
    ).get(workId) as { upstream_id: string | null; missing_since: string | null } | undefined;

    if (!row?.upstream_id) return reply.code(404).send({ error: "unknown track" });
    if (row.missing_since !== null) return reply.code(404).send({ error: "track is offline" });

    let upstream: Response;
    try {
      upstream = await doFetch(deps.library.streamUrl(row.upstream_id), {
        headers: range ? { range } : {},
      });
    } catch {
      return reply.code(502).send({ error: "library offline" });
    }

    if (!upstream.ok) {
      return reply.code(502).send({ error: `library returned ${upstream.status}` });
    }

    copyPassHeaders(upstream, reply);
    reply.header("cache-control", "no-store");
    return reply.code(upstream.status).send(Buffer.from(await upstream.arrayBuffer()));
  };
}

/**
 * Proxies audio from Navidrome. Deliberately a proxy and never a redirect: the upstream
 * URL carries an auth token, and a redirect would hand that token to the browser.
 *
 * Kiosk-only. On the Pi the kiosk binds loopback, so this unauthenticated route is no longer
 * a LAN-wide pass to the catalogue (P8 Phase 2).
 */
/**
 * A speaker's loudest level. The wall's alone (kiosk, loopback): a phone is held to the limit, and
 * a limit any paired phone could lift would protect nothing. Never registered on the companion.
 */
export function registerVolumeLimitRoute(app: FastifyInstance, deps: Pick<PlayerDeps, "player">): void {
  app.post("/api/player/volume-max", async (req, reply) => {
    const parsed = volumeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid volume" });
    deps.player.setVolumeMax(parsed.data.level);
    return deps.player.getState();
  });
}

export function registerStreamRoute(app: FastifyInstance, deps: StreamDeps): void {
  const serve = makeServe(deps);
  app.get<{ Params: { workId: string } }>("/api/stream/:workId", async (req, reply) =>
    serve(req.params.workId, req.headers.range, reply));
}

export interface MediaDeps extends StreamDeps {
  mediaSessions: MediaSessions;
  /**
   * Serves a station we proxy (see radio.ts `makeStationStream`). A Sonos playing such a station
   * is handed `/media/<token>/station:<id>`, since the proxy itself is on the loopback kiosk.
   */
  station?: (id: number, req: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply>;
  /**
   * Serves a podcast episode through the shelf (see podcasts/audio.ts). A Sonos playing an episode
   * is handed `/media/<token>/episode:<id>`.
   */
  episode?: (id: number, req: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply>;
}

/**
 * The same audio, for a player that cannot authenticate.
 *
 * A Sonos will never present a token of its own, so this surface is unauthenticated by
 * necessity (P8/P10). What makes it narrow is the session: the token authorises only the
 * tracks in the queue being played to that speaker, and dies when playback does. Register it
 * on the LAN-facing companion surface, never behind the device guard -- a speaker presents no
 * device token; the mediaSessions token in the URL is the whole authorisation. It is the one
 * route deliberately reachable from the LAN once the kiosk is loopback-only.
 */
export function registerMediaRoute(app: FastifyInstance, deps: MediaDeps): void {
  const serve = makeServe(deps);
  const sessions = deps.mediaSessions;
  app.get<{ Params: { token: string; workId: string } }>(
    "/media/:token/:workId", async (req, reply) => {
      // The same answer for a bad token as for a track outside the session: a prober learns
      // nothing about which of the two it got wrong, nor whether the work id exists.
      if (!sessions.allows(req.params.token, req.params.workId)) {
        return reply.code(404).send({ error: "not found" });
      }
      // The session admits only the canonical `station:<n>` / `episode:<n>` the queue wrote.
      const stationId = stationIdOf(req.params.workId);
      if (stationId !== null) {
        return deps.station
          ? deps.station(stationId, req, reply)
          : reply.code(404).send({ error: "not found" });
      }
      const episodeId = episodeIdOf(req.params.workId);
      if (episodeId !== null) {
        return deps.episode
          ? deps.episode(episodeId, req, reply)
          : reply.code(404).send({ error: "not found" });
      }
      return serve(req.params.workId, req.headers.range, reply);
    });
}
