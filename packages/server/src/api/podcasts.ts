import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isHttpUrl } from "../net/url.js";
import { NotAFeedError } from "../podcasts/feed.js";
import { FeedFetchError } from "../podcasts/fetchFeed.js";
import { PODCAST_CATEGORIES } from "../podcasts/categories.js";
import type { PodcastDirectory } from "../podcasts/directory.js";
import { podcastArtId } from "../podcasts/ids.js";
import { ON_END_VALUES } from "../podcasts/listening.js";
import type { makeEpisodeStream } from "../podcasts/audio.js";
import type { PodcastEpisode, PodcastShow, Podcasts } from "../podcasts/store.js";
import { subscribeToFeed, type FeedDeps } from "../podcasts/subscribe.js";
import { positiveId } from "./params.js";

export interface PodcastRouteDeps extends FeedDeps {
  directory?: Pick<PodcastDirectory, "search" | "topChart">;
  /** Lets the player let go of a show that has just been unsubscribed. */
  onUnsubscribed?: (showId: number) => void;
  /** Lets the refresher catch up at once when podcasts are switched on. */
  onEnabled?: () => void;
  episodeStream?: ReturnType<typeof makeEpisodeStream>;
}

export const publicShow = (s: PodcastShow) => ({
  id: s.id, title: s.title, author: s.author, artHash: s.artHash, newCount: s.newCount,
  feedUrl: s.feedUrl, formerFeedUrls: s.formerFeedUrls, lastRefreshedAt: s.lastRefreshedAt, lastError: s.lastError,
});

/** The audio URL is deliberately absent: clients play `/api/podcasts/episodes/<id>/audio`. */
export const publicEpisode = (e: PodcastEpisode) => ({
  id: e.id, title: e.title, publishedAt: e.publishedAt, durationS: e.durationS,
  positionS: e.positionS, played: e.playedAt !== null, isNew: e.isNew, unavailable: e.audioFailedAt !== null,
});

/** Shared by the kiosk and the companion. Empty while podcasts are off. */
export function showList(podcasts: Podcasts) {
  const enabled = podcasts.enabled();
  return { enabled, shows: enabled ? podcasts.listShows().map(publicShow) : [] };
}

export function showDetail(podcasts: Podcasts, id: number) {
  const show = podcasts.show(id);
  return show ? { show: publicShow(show), episodes: podcasts.episodes(id).map(publicEpisode) } : null;
}

const subscribeBody = z.object({
  feedUrl: z.string().max(2000).refine(isHttpUrl),
});
const playedBody = z.object({ played: z.boolean() });
const settingsBody = z.object({ enabled: z.boolean().optional(), onEnd: z.enum(ON_END_VALUES).optional() });
const searchQuery = z.object({ q: z.string().trim().min(1).max(200) });

/** The read side, for both surfaces: the phone can browse and play, not subscribe. */
export function registerPodcastReadRoutes(app: FastifyInstance, podcasts: Podcasts): void {
  app.get("/api/podcasts/shows", async () => showList(podcasts));
  app.get<{ Params: { id: string } }>("/api/podcasts/shows/:id", async (req, reply) => {
    const id = positiveId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid show" });
    return showDetail(podcasts, id) ?? reply.code(404).send({ error: "no such show" });
  });
}

export function registerPodcastRoutes(app: FastifyInstance, deps: PodcastRouteDeps): void {
  const { podcasts } = deps;
  registerPodcastReadRoutes(app, podcasts);

  app.get("/api/podcasts/search", async (req, reply) => {
    if (!deps.directory) return reply.code(503).send({ error: "no podcast directory configured" });
    const parsed = searchQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid search" });
    try {
      return { results: await deps.directory.search(parsed.data.q) };
    } catch {
      return reply.code(502).send({ error: "The podcast directory couldn't be reached. Try again in a moment." });
    }
  });

  /** The groups the search page lists, in order. Apple's names and genre ids. */
  app.get("/api/podcasts/categories", async () => ({ categories: PODCAST_CATEGORIES }));

  /** One group's UK top 10. Only the listed groups: the id goes into a URL to Apple. */
  app.get<{ Params: { id: string } }>("/api/podcasts/categories/:id/top", async (req, reply) => {
    if (!deps.directory) return reply.code(503).send({ error: "no podcast directory configured" });
    const category = PODCAST_CATEGORIES.find((c) => String(c.id) === req.params.id);
    if (!category) return reply.code(404).send({ error: "unknown category" });
    try {
      return { category, results: await deps.directory.topChart(category.id) };
    } catch {
      return reply.code(502).send({ error: "The podcast charts couldn't be reached. Try again in a moment." });
    }
  });

  app.post("/api/podcasts/shows", async (req, reply) => {
    const parsed = subscribeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "A feed address starts with http:// or https://." });
    try {
      return reply.code(201).send(publicShow(await subscribeToFeed(deps, parsed.data.feedUrl)));
    } catch (e) {
      if (e instanceof NotAFeedError) return reply.code(422).send({ error: "That address isn't a podcast feed." });
      if (e instanceof FeedFetchError && e.kind === "blocked") {
        return reply.code(403).send({ error: "That address isn't one the shelf will connect to." });
      }
      if (e instanceof FeedFetchError && e.kind === "too-large") {
        return reply.code(422).send({ error: "That feed is too large to read." });
      }
      return reply.code(502).send({ error: "The feed couldn't be reached. Check the address, or try again later." });
    }
  });

  app.delete<{ Params: { id: string } }>("/api/podcasts/shows/:id", async (req, reply) => {
    const id = positiveId(req.params.id);
    if (id === null) return reply.code(400).send({ error: "invalid show" });
    if (!podcasts.unsubscribe(id)) return reply.code(404).send({ error: "no such show" });
    deps.onUnsubscribed?.(id);
    void deps.artCache?.forget(podcastArtId(id));
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/api/podcasts/episodes/:id/played", async (req, reply) => {
    const id = positiveId(req.params.id);
    const parsed = playedBody.safeParse(req.body);
    if (id === null || !parsed.success) return reply.code(400).send({ error: "invalid request" });
    if (!podcasts.episode(id)) return reply.code(404).send({ error: "no such episode" });
    podcasts.setPlayed(id, parsed.data.played);
    return publicEpisode(podcasts.episode(id)!);
  });

  app.put("/api/podcasts/settings", async (req, reply) => {
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid setting" });
    const wasOn = podcasts.enabled();
    if (parsed.data.enabled !== undefined) podcasts.setEnabled(parsed.data.enabled);
    if (parsed.data.onEnd !== undefined) podcasts.setOnEnd(parsed.data.onEnd);
    if (!wasOn && podcasts.enabled()) deps.onEnabled?.();
    return { enabled: podcasts.enabled(), onEnd: podcasts.onEnd() };
  });

  if (deps.episodeStream) {
    const stream = deps.episodeStream;
    app.get<{ Params: { id: string } }>("/api/podcasts/episodes/:id/audio", async (req, reply) => {
      const id = positiveId(req.params.id);
      if (id === null) return reply.code(400).send({ error: "invalid episode" });
      return stream(id, req, reply);
    });
  }
}
