import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { FastifyReply, FastifyRequest } from "fastify";
import { guardedFetch } from "../net/outbound.js";
import { copyPassHeaders } from "../net/passHeaders.js";
import { USER_AGENT } from "./fetchFeed.js";
import type { Podcasts } from "./store.js";

/** Podcast hosts chain trackers before the file (podtrac, chartable...); allow more hops than a feed. */
const MAX_HOPS = 10;

/**
 * An episode's audio, through the shelf. Streamed, never buffered -- an episode can be hundreds of
 * MB. Range is passed through so the browser and a Sonos can seek and resume. The host's URL stays
 * on this side, and every hop is checked by the outbound guard. A failure greys the episode
 * ("Unavailable") until a later fetch succeeds.
 */
export function makeEpisodeStream(deps: {
  podcasts: Podcasts;
  doFetch?: typeof fetch;
  assertHost?: (u: string) => Promise<void>;
}) {
  return async function streamEpisode(id: number, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    const ep = deps.podcasts.episode(id);
    if (!ep) return reply.code(404).send({ error: "no such episode" });

    const upstreamAbort = new AbortController();
    req.raw.on("close", () => upstreamAbort.abort());
    const head = req.method === "HEAD";
    const range = req.headers.range;

    let upstream: Response;
    try {
      upstream = await guardedFetch(ep.audioUrl, {
        method: head ? "HEAD" : "GET",
        // An explicit language, because Node's fetch otherwise sends `accept-language: *`, which
        // Captivate answers with a 404 for every episode (see audio.test.ts).
        headers: { "user-agent": USER_AGENT, "accept-language": "en-GB,en;q=0.9", ...(range ? { range } : {}) },
        signal: upstreamAbort.signal,
      }, {
        maxHops: MAX_HOPS,
        ...(deps.doFetch ? { doFetch: deps.doFetch } : {}),
        ...(deps.assertHost ? { assertHost: deps.assertHost } : {}),
      });
    } catch {
      // A client disconnecting cancels this same fetch (browsers abort range requests
      // routinely), and a HEAD some hosts simply refuse is not a dead episode either -- only
      // count a fetch we actually asked to complete and that failed on its own.
      if (!upstreamAbort.signal.aborted && !head) deps.podcasts.setAudioFailed(id, true);
      return reply.code(502).send({ error: "the episode could not be reached" });
    }

    // A range past the end is the client's mistake, not a dead episode.
    if (upstream.status === 416) {
      void upstream.body?.cancel();
      return reply.code(416).send();
    }
    if (upstream.status !== 200 && upstream.status !== 206) {
      void upstream.body?.cancel();
      if (!upstreamAbort.signal.aborted && !head) deps.podcasts.setAudioFailed(id, true);
      return reply.code(502).send({ error: `the podcast host answered HTTP ${upstream.status}` });
    }
    if (ep.audioFailedAt !== null) deps.podcasts.setAudioFailed(id, false);

    copyPassHeaders(upstream, reply);
    reply.header("cache-control", "no-store").code(upstream.status);
    if (head || upstream.body === null) return reply.send();
    return reply.send(Readable.fromWeb(upstream.body as unknown as WebReadableStream));
  };
}
