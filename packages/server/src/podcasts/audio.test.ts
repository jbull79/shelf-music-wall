import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { makeEpisodeStream } from "./audio.js";
import { createPodcasts, type Podcasts } from "./store.js";

let dir: string; let db: Database; let podcasts: Podcasts; let episodeId: number; let app: FastifyInstance;
const ok = async (): Promise<void> => {};

function serve(doFetch: typeof fetch): FastifyInstance {
  const a = Fastify();
  const stream = makeEpisodeStream({ podcasts, doFetch, assertHost: ok });
  a.get<{ Params: { id: string } }>("/audio/:id", (req, reply) => stream(Number(req.params.id), req, reply));
  return a;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-podaudio-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  podcasts = createPodcasts(db);
  const show = podcasts.subscribe({ feedUrl: "https://f/rss", title: "S", author: null, description: null, artworkUrl: null });
  podcasts.upsertEpisodes(show.id, [{ guid: "a", title: "A", publishedAt: null, durationS: 10, audioUrl: "https://cdn.example/a.mp3", description: null }]);
  episodeId = podcasts.episodes(show.id)[0]!.id;
});
afterEach(async () => { await app?.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

describe("episode audio proxy", () => {
  it("streams the host's audio and passes Range through", async () => {
    const doFetch = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("range")).toBe("bytes=0-3");
      return new Response("ABCD", { status: 206, headers: { "content-type": "audio/mpeg", "content-range": "bytes 0-3/100", "content-length": "4", "accept-ranges": "bytes" } });
    }) as unknown as typeof fetch;
    app = serve(doFetch);
    const res = await app.inject({ url: `/audio/${episodeId}`, headers: { range: "bytes=0-3" } });
    expect(res.statusCode).toBe(206);
    expect(res.body).toBe("ABCD");
    expect(res.headers["content-range"]).toBe("bytes 0-3/100");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  /**
   * Node's fetch sends `accept-language: *` unless told otherwise, and Captivate -- a large podcast
   * host -- answers that with a 404 for every episode (found on shelf, 2026-10-06; curl, which
   * sends no accept-language, got the file). A real language is what a podcast app sends.
   */
  it("asks the host in a real language, not the wildcard Captivate 404s", async () => {
    const doFetch = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
      const lang = new Headers(init?.headers).get("accept-language");
      expect(lang).not.toBeNull();
      expect(lang).not.toBe("*");
      return new Response("ABCD", { status: 200, headers: { "content-type": "audio/mpeg" } });
    });
    app = serve(doFetch as unknown as typeof fetch);
    const res = await app.inject({ url: `/audio/${episodeId}` });
    expect(res.statusCode).toBe(200);
    expect(doFetch).toHaveBeenCalled();
  });

  it("answers HEAD with the host's headers from a HEAD of its own", async () => {
    const doFetch = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
      expect(init?.method).toBe("HEAD");
      return new Response(null, { status: 200, headers: { "content-type": "audio/mp4" } });
    }) as unknown as typeof fetch;
    app = serve(doFetch);
    const res = await app.inject({ method: "HEAD", url: `/audio/${episodeId}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("audio/mp4");
  });

  it("marks the episode unavailable when the host fails, and clears it on success", async () => {
    app = serve(vi.fn(async () => new Response("gone", { status: 404 })) as unknown as typeof fetch);
    expect((await app.inject({ url: `/audio/${episodeId}` })).statusCode).toBe(502);
    expect(podcasts.episode(episodeId)!.audioFailedAt).not.toBeNull();
    await app.close();
    app = serve(vi.fn(async () => new Response("ok", { status: 200, headers: { "content-type": "audio/mpeg" } })) as unknown as typeof fetch);
    expect((await app.inject({ url: `/audio/${episodeId}` })).statusCode).toBe(200);
    expect(podcasts.episode(episodeId)!.audioFailedAt).toBeNull();
  });

  it("404s an unknown episode without fetching", async () => {
    const doFetch = vi.fn() as unknown as typeof fetch;
    app = serve(doFetch);
    expect((await app.inject({ url: "/audio/999" })).statusCode).toBe(404);
    expect(doFetch).not.toHaveBeenCalled();
  });

  it("aborts the upstream fetch when the client disconnects, and does not mark the episode failed", async () => {
    // A browser cancelling a range request (scrubbing, closing the tab) closes the incoming
    // request. That has to reach through to the fetch of the podcast host -- so the server stops
    // pulling bytes nobody wants -- but a client hanging up is not the host failing, so a working
    // episode must not grey out because of it.
    let upstreamSignal: AbortSignal | undefined;
    const doFetch = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
      upstreamSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) { reject(new DOMException("aborted", "AbortError")); return; }
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }) as unknown as typeof fetch;
    const stream = makeEpisodeStream({ podcasts, doFetch, assertHost: ok });
    const raw = new EventEmitter();
    const req = { raw, headers: {}, method: "GET" } as unknown as FastifyRequest;
    const reply = {
      code() { return this; },
      header() { return this; },
      send() { return this; },
    } as unknown as FastifyReply;

    const result = stream(episodeId, req, reply);
    raw.emit("close"); // the client going away
    await result;

    expect(upstreamSignal?.aborted).toBe(true);
    expect(podcasts.episode(episodeId)!.audioFailedAt).toBeNull();
  });

  it("does not mark the episode failed when a host rejects HEAD outright", async () => {
    app = serve(vi.fn(async () => new Response(null, { status: 405 })) as unknown as typeof fetch);
    const res = await app.inject({ method: "HEAD", url: `/audio/${episodeId}` });
    expect(res.statusCode).toBe(502);
    expect(podcasts.episode(episodeId)!.audioFailedAt).toBeNull();
  });
});
