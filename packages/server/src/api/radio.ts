import { PassThrough } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { BlockedAddressError, assertPublicHost } from "../net/outbound.js";
import type { createStationHistory } from "../radio/history.js";
import { nowPlayingText } from "../radio/icy.js";
import { MIN_LOGO_PX, fetchStationLogo, stationArtId } from "../radio/logo.js";
import { openStationStream } from "../radio/proxy.js";
import { isManifest, isPlayableUrl, type createStations, type KeptStation } from "../radio/stations.js";
import { bbcRmsServiceId } from "../radioprovider/bbcrms.js";
import type { ScheduleEntry, StationProvider } from "../radioprovider/types.js";
import { LONG_CACHE } from "./art.js";
import { positiveId } from "./params.js";

export interface RadioDeps {
  stations: ReturnType<typeof createStations>;
  /** Absent when no directory is configured; a station can still be typed in by hand. */
  provider?: StationProvider;
  /** When provided, what a station announces is kept and the fold-out has contents. */
  history?: ReturnType<typeof createStationHistory>;
  /** Lets the player relabel now-playing with what the station just announced. */
  onNowPlaying?: (stationId: number, title: string | null) => void;
  /** Lets the player let go of a station that has just been taken off the shelf. */
  onForgotten?: (stationId: number) => void;
  /**
   * Caches a station's own logo on this side. Without it the shelf draws every station's
   * spine, which is the same thing it does when a station has no logo at all.
   */
  artCache?: {
    replaceCover(workId: string, image: Buffer): Promise<{
      artHash: string; sourcePx: number | null; labelColours: Record<string, string>;
    }>;
    forget(workId: string): Promise<unknown>;
  };
  /**
   * Per-track now-playing artwork held on this side (BBC RMS). The bytes are already fetched by
   * the poll; this route only serves what is held, so the wall never talks to the BBC itself.
   */
  nowPlayingArt?: { get(stationId: number): { image: Buffer; contentType: string } | null };
  /**
   * A metadata source that publishes a station's day schedule (BBC RMS). Absent leaves the
   * schedule empty -- a station without one is the norm, not a fault.
   */
  rms?: { schedule(serviceId: string): Promise<ScheduleEntry[]> };
  /**
   * A paired phone (the companion surface): the now-playing art route is already at that app's
   * root, unguarded, so it is not registered twice (a Fastify instance has one router); and a
   * station is kept only from the directory, never a hand-typed address, which the Pi would then
   * fetch on the phone's behalf from inside the LAN.
   */
  phone?: boolean;
}

const searchQuery = z.object({
  name: z.string().min(1).max(200).optional(),
  countryCode: z.string().length(2).optional(),
  tag: z.string().min(1).max(60).optional(),
  language: z.string().min(1).max(60).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const keepBody = z.union([
  z.object({ ref: z.string().min(1).max(200) }),
  z.object({
    name: z.string().min(1).max(200),
    url: z.string().min(1).max(2000),
    genre: z.string().min(1).max(60).nullish(),
  }),
]);

/**
 * Fetches and caches a station's logo, and records the outcome either way.
 *
 * Deliberately not fatal and deliberately not awaited by the caller's success: a station with
 * a dead logo link is still a station worth keeping, and the shelf has a drawn spine for
 * exactly this case. Most stations end up here with nothing.
 */
async function cacheLogo(
  stations: ReturnType<typeof createStations>,
  artCache: NonNullable<RadioDeps["artCache"]>,
  station: KeptStation,
): Promise<void> {
  const fetched = await fetchStationLogo(station.logoUrl);
  if (fetched === null) return;
  try {
    const { artHash, sourcePx, labelColours } = await artCache.replaceCover(
      stationArtId(station.id), fetched.image,
    );
    // Too small to be artwork: the render is discarded rather than left as a blurry square
    // pretending to be a sleeve.
    if (sourcePx !== null && sourcePx < MIN_LOGO_PX) {
      await artCache.forget(stationArtId(station.id));
      stations.setArt(station.id, { artHash: null, logoPx: sourcePx, labelColours: null });
      return;
    }
    stations.setArt(station.id, {
      artHash, logoPx: sourcePx, labelColours: JSON.stringify(labelColours),
    });
  } catch {
    // A malformed image is a station without a logo, not a failed request.
    stations.setArt(station.id, { artHash: null, logoPx: null, labelColours: null });
  }
}

/**
 * Why this machine cannot play a station, when it cannot.
 *
 * Deliberately narrow. An earlier version claimed HLS was unplayable, which was simply wrong:
 * browsers that support it play it fine, and the only reason it had stopped was that the
 * proxy had repointed its segments. Only a station with no IP bearer at all belongs here.
 */
function unplayableReason(s: KeptStation): string | null {
  const bearer = s.bearers.find((b) => b.kind === "ip");
  return bearer ? null : "This station is only broadcast, not streamed.";
}

export const publicStation = (s: KeptStation) => ({
  id: s.id,
  artHash: s.artHash,
  name: s.name,
  genre: s.genre,
  tags: s.tags,
  countryCode: s.countryCode,
  region: s.region,
  language: s.language,
  homepage: s.homepage,
  logoUrl: s.logoUrl,
  available: s.available,
  provider: s.provider,
  lastPlayedAt: s.lastPlayedAt,
  unplayableReason: unplayableReason(s),
  // A manifest stream goes straight to the browser, so nothing on this side ever sees its
  // metadata -- and neither HLS nor DASH carries any *in-band*. But a BBC station resolves to
  // an RMS service, which supplies now-playing out of band, so it has metadata after all. The
  // fold-out uses this only to decide whether an empty history is a fault or just quiet.
  hasMetadata:
    !s.bearers.some((b) => b.kind === "ip" && isManifest(b.url)) || bbcRmsServiceId(s) !== null,
  // Enough to say "128 kbps MP3" in the fold-out. The URL itself stays on this side.
  codec: s.bearers.find((b) => b.kind === "ip")?.codec ?? null,
  bitrate: s.bearers.find((b) => b.kind === "ip")?.bitrate ?? null,
});

/** The kept stations, in their public shape. Shared by the kiosk and companion station lists. */
/** How many radio searches may wait on the directory at once before more are turned away (P8 Task 59). */
export const MAX_WAITING_SEARCHES = 4;

export function stationList(stations: ReturnType<typeof createStations>): { stations: ReturnType<typeof publicStation>[] } {
  return { stations: stations.list().map(publicStation) };
}

/**
 * A station's audio through our ICY proxy, by id -- the body of `/api/radio/stream/:id`, shared with
 * the session-scoped `/media` route on the companion so a Sonos can play a proxied station while the
 * kiosk (and this route) is loopback-only. The caller has already validated `id` as a positive int.
 */
export function makeStationStream(deps: Pick<RadioDeps, "stations" | "history" | "onNowPlaying"> & {
  /** Where the bytes sent are copied for the meters: the Sonos's route only (meter/liveTimeline.ts). */
  tap?: (stationId: number) => { write(bytes: Buffer): void; close(): void };
}) {
  const { stations, history, onNowPlaying, tap } = deps;
  return async function streamStation(
    id: number, req: FastifyRequest, reply: FastifyReply,
  ): Promise<FastifyReply> {
    const station = stations.get(id);
    if (!station) return reply.code(404).send({ error: "no such station" });

    const bearer = station.bearers.find((b) => b.kind === "ip");
    if (!bearer || !isPlayableUrl(bearer.url)) {
      return reply.code(422).send({ error: "that station has nothing this machine can play" });
    }

    // The one place a person's own URL becomes an outbound connection from this server. It is
    // checked here, at the moment of connecting, rather than when the station was saved.
    try {
      await assertPublicHost(bearer.url);
    } catch (e) {
      if (e instanceof BlockedAddressError) return reply.code(403).send({ error: e.message });
      throw e;
    }

    let stream;
    try {
      stream = await openStationStream({
        url: bearer.url,
        // Followed playlists name a host of their own, and it gets the same check as this one.
        assertHost: assertPublicHost,
        onTitle: (meta) => {
          if (meta.streamTitle === null) return;
          history?.record(id, meta.streamTitle, meta.streamUrl);
          // Parsed for the player too, not just for the history. Handing the raw StreamTitle
          // over put a station's whole tilde-delimited record -- timestamps, track id and all
          // -- across the now-playing bar.
          onNowPlaying?.(id, nowPlayingText(meta.streamTitle));
        },
      });
    } catch {
      return reply.code(502).send({ error: "the station could not be reached" });
    }

    // The listener going away has to close the upstream, or a browser refresh leaves a
    // connection reading a station nobody is hearing until the process restarts.
    req.raw.on("close", () => stream.close());
    // Copied for the meters through a pass-through, both attached now: a "data" listener alone
    // would start the flow before the reply is piped, and the Sonos would miss those bytes.
    let body: NodeJS.ReadableStream = stream.audio;
    if (tap) {
      const t = tap(id);
      const out = new PassThrough();
      stream.audio.on("data", (b: Buffer) => t.write(b));
      stream.audio.pipe(out);
      body = out;
      req.raw.on("close", () => t.close());
    }

    return reply
      .header("content-type", stream.contentType)
      .header("cache-control", "no-store")
      .send(body);
  };
}

/**
 * The current track's artwork for a station, proxied from the metadata source.
 *
 * The bytes are fetched and held server-side by the now-playing poll, so this only ever
 * serves what is already here -- the wall points its `<img>` at us, never at the BBC. The
 * `?v=` token changes with the track, so the response is immutable and cacheable.
 */
export function registerNowPlayingArtRoute(app: FastifyInstance, nowPlayingArt: RadioDeps["nowPlayingArt"]): void {
  app.get<{ Params: { id: string } }>("/api/radio/nowplaying-art/:id", async (req, reply) => {
    const id = positiveId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid station" });
    const art = nowPlayingArt?.get(id);
    if (!art) return reply.code(404).send({ error: "no now-playing art" });
    return reply
      .header("content-type", art.contentType)
      .header("cache-control", LONG_CACHE)
      .send(art.image);
  });
}

export function registerRadioRoutes(app: FastifyInstance, deps: RadioDeps): void {
  const { stations, provider, history, onNowPlaying, onForgotten, artCache, nowPlayingArt, rms } = deps;
  const streamStation = makeStationStream(deps);

  app.get("/api/radio/stations", async () => stationList(stations));

  /**
   * Searching the directory, which is the only route here that reaches outside the house.
   * A directory that is down is not an error in Shelf, so it answers 502 with something a
   * person can act on rather than a stack trace.
   */
  let searchesWaiting = 0;

  app.get("/api/radio/search", async (req, reply) => {
    if (!provider) return reply.code(503).send({ error: "no station directory configured" });
    const parsed = searchQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid search" });
    const { name, countryCode, tag, language, limit } = parsed.data;
    // P8 Task 59: the directory is asked at most once a second, so every search waits its turn --
    // and a flood from anything on the LAN used to queue without end, our address being rude to a
    // volunteer-run service the whole time. A person types a few searches at most; past that, say so.
    if (searchesWaiting >= MAX_WAITING_SEARCHES) {
      return reply.code(429).send({ error: "Too many searches at once. Try again in a moment." });
    }
    searchesWaiting++;
    try {
      return { stations: await provider.search({
        ...(name !== undefined ? { name } : {}),
        ...(countryCode !== undefined ? { countryCode } : {}),
        ...(tag !== undefined ? { tag } : {}),
        ...(language !== undefined ? { language } : {}),
        ...(limit !== undefined ? { limit } : {}),
      }) };
    } catch {
      return reply.code(502).send({ error: "the station directory could not be reached" });
    } finally {
      searchesWaiting--;
    }
  });

  app.post("/api/radio/stations", async (req, reply) => {
    const parsed = keepBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid station" });
    if (deps.phone && !("ref" in parsed.data)) return reply.code(403).send({ error: "Add a station by its address on the wall" });

    // Kept from the directory: looked up again rather than trusted from the request, so what
    // lands on the shelf is what the directory actually holds and not what a caller typed.
    if ("ref" in parsed.data) {
      if (!provider) return reply.code(503).send({ error: "no station directory configured" });
      let found;
      try {
        found = await provider.byId(parsed.data.ref);
      } catch {
        return reply.code(502).send({ error: "the station directory could not be reached" });
      }
      if (!found) return reply.code(404).send({ error: "no such station" });
      let kept;
      try {
        kept = stations.keep(provider.name, found);
      } catch {
        return reply.code(422).send({ error: "that station has nothing playable" });
      }
      // Also fills in a station kept before there was any logo handling: logo_px null means
      // never measured, which is different from measured and found wanting.
      if (artCache && kept.artHash === null && kept.logoPx === null) {
        await cacheLogo(stations, artCache, kept);
      }
      return reply.code(201).send(publicStation(stations.get(kept.id) ?? kept));
    }

    if (!isPlayableUrl(parsed.data.url)) {
      return reply.code(400).send({ error: "a station URL must be http or https" });
    }
    const kept = stations.keep("manual", {
      ref: "",
      name: parsed.data.name,
      genre: parsed.data.genre ?? null,
      tags: parsed.data.genre ? [parsed.data.genre] : [],
      countryCode: null,
      region: null,
      language: null,
      // Nobody typing a stream URL is also going to type the station's website, and we are
      // not going to go looking for one.
      homepage: null,
      logoUrl: null,
      // Typed by hand and deliberately not probed. Fetching a URL someone typed, from the
      // server, to see what is there is exactly the shape of request an attacker would like
      // us to make on their behalf -- the player finds out whether it plays.
      bearers: [{ kind: "ip", url: parsed.data.url, codec: null, bitrate: null }],
      available: true,
    }, { ref: null });
    return reply.code(201).send(publicStation(kept));
  });

  app.get<{ Params: { id: string } }>("/api/radio/stations/:id", async (req, reply) => {
    const id = positiveId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid station" });
    const station = stations.get(id);
    if (!station) return reply.code(404).send({ error: "no such station" });
    return publicStation(station);
  });

  /** What a station has played, newest first. The station fold-out's contents. */
  app.get<{ Params: { id: string } }>("/api/radio/stations/:id/history", async (req, reply) => {
    const id = positiveId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid station" });
    if (!stations.get(id)) return reply.code(404).send({ error: "no such station" });
    return {
      current: history?.current(id) ?? null,
      played: history?.list(id) ?? [],
    };
  });

  /**
   * Today's programmes for a station, when a metadata source has them (BBC via RMS).
   *
   * Read-only, and empty for everything the source does not cover -- most stations. The station
   * has to resolve to a known BBC service id, so this reaches out only for the ones RMS knows.
   */
  app.get<{ Params: { id: string } }>("/api/radio/stations/:id/schedule", async (req, reply) => {
    const id = positiveId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid station" });
    const station = stations.get(id);
    if (!station) return reply.code(404).send({ error: "no such station" });
    const serviceId = bbcRmsServiceId(station);
    if (serviceId === null || !rms) return { schedule: [] };
    return { schedule: await rms.schedule(serviceId) };
  });

  if (!deps.phone) registerNowPlayingArtRoute(app, nowPlayingArt);

  /**
   * A station's audio, with its metadata lifted out on the way past.
   *
   * The browser cannot read ICY metadata from an `<audio>` element, so the alternative to
   * proxying is a second connection to the station -- twice the bandwidth for one listener,
   * and a listener count that says two. This is scaffolding: MPD reads ICY itself, so the
   * route goes when that sink lands.
   */
  app.get<{ Params: { id: string } }>("/api/radio/stream/:id", async (req, reply) => {
    const id = positiveId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid station" });

    return streamStation(id, req, reply);
  });

  app.delete<{ Params: { id: string } }>("/api/radio/stations/:id", async (req, reply) => {
    const id = positiveId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid station" });
    if (!stations.forget(id)) return reply.code(404).send({ error: "no such station" });
    // Before anything else can take this id: SQLite reuses a deleted row's, and a player
    // still pointing at it would claim the next station to arrive was already playing.
    onForgotten?.(id);
    void artCache?.forget(stationArtId(id));
    return { ok: true };
  });
}
