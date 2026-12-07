import { createReadStream, existsSync, statSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { createArtCache } from "../art/cache.js";
import { SPINE_THEMES, type SpineTheme } from "../art/themes.js";

const SIZES = new Set(["small", "large"]);

function isTheme(v: string): v is SpineTheme {
  return (SPINE_THEMES as readonly string[]).includes(v);
}

export const LONG_CACHE = "public, max-age=31536000, immutable";
// Short enough that a stale spine left over from before a regeneration clears out
// on its own; the ETag makes the common case of "nothing changed" cheap to confirm.
const SHORT_CACHE = "public, max-age=60, must-revalidate";

/**
 * A weak identifier for the file's current bytes, cheap to compute from stat alone.
 * Returns null rather than throwing when the file cannot be stat'd — the art cache
 * can rm() and regenerate a file mid-request, so a file present for the route's
 * existsSync check can be gone by the time this runs. That race must surface as a
 * 404, never an unhandled exception turning into a 500.
 */
function etagFor(path: string): string | null {
  try {
    const s = statSync(path);
    return `"${s.size.toString(16)}-${Math.floor(s.mtimeMs).toString(16)}"`;
  } catch {
    return null;
  }
}

/**
 * Art URLs are stable per work_id/theme/size — they don't change when the artwork
 * does — so an unqualified request must stay revalidatable, never immutable, or a
 * regenerated spine keeps getting served from every HTTP cache for a year. Once the
 * UI cache-busts with `?v=<artHash>` the URL itself changes on every regeneration,
 * and the long immutable response is safe again.
 */
function sendArt(
  req: FastifyRequest<{ Querystring: { v?: string } }>,
  reply: FastifyReply,
  path: string,
  contentType: string,
): FastifyReply {
  reply.type(contentType);
  if (req.query.v) {
    return reply.header("cache-control", LONG_CACHE).send(createReadStream(path));
  }
  const etag = etagFor(path);
  if (etag === null) return reply.code(404).send();
  reply.header("cache-control", SHORT_CACHE).header("etag", etag);
  if (matchesEtag(req.headers["if-none-match"], etag)) return reply.code(304).send();
  return reply.send(createReadStream(path));
}

/**
 * RFC 9110 If-None-Match: the header may carry `*`, or a comma-separated list, and the
 * comparison for a GET is weak — a client may echo back `W/"…"` for a tag we sent
 * unprefixed. A strict string equality would silently never match and re-send the body.
 */
function matchesEtag(header: string | string[] | undefined, etag: string): boolean {
  if (header === undefined) return false;
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (raw.trim() === "*") return true;
  const strip = (t: string): string => t.trim().replace(/^W\//, "");
  const ours = strip(etag);
  return raw.split(",").some((candidate) => strip(candidate) === ours);
}

export function registerSpineArtRoute(app: FastifyInstance, cache: ReturnType<typeof createArtCache>): void {
  app.get<{ Params: { workId: string; theme: string; size: string }; Querystring: { v?: string } }>(
    "/api/art/spine/:workId/:theme/:size.png",
    async (req, reply) => {
      const { workId, theme, size } = req.params;
      if (!isTheme(theme) || !SIZES.has(size)) return reply.code(404).send();
      let path: string;
      try {
        path = cache.spinePath(workId, theme, size as "small" | "large");
      } catch {
        return reply.code(400).send();
      }
      // Render on demand if this theme/size was never generated (e.g. a theme added after the
      // album was first processed); 404 only when there is no cover to render from.
      if (!existsSync(path) && !(await cache.ensureSpine(workId, theme, size as "small" | "large"))) {
        return reply.code(404).send();
      }
      return sendArt(req, reply, path, "image/png");
    },
  );
}

/** Just what the cover route needs, so the companion can be tested without a real cache. */
export interface CoverSource {
  coverPath(workId: string, size: "small" | "large"): string;
}

export function registerCoverArtRoute(app: FastifyInstance, cache: CoverSource): void {
  app.get<{ Params: { workId: string; size: string }; Querystring: { v?: string } }>(
    "/api/art/cover/:workId/:size.jpg",
    async (req, reply) => {
      const { workId, size } = req.params;
      if (!SIZES.has(size)) return reply.code(404).send();
      let path: string;
      try {
        path = cache.coverPath(workId, size as "small" | "large");
      } catch {
        return reply.code(400).send();
      }
      if (!existsSync(path)) return reply.code(404).send();
      return sendArt(req, reply, path, "image/jpeg");
    },
  );
}
