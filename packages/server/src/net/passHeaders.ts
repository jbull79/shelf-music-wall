import type { FastifyReply } from "fastify";

/** The upstream audio headers a proxied response hands on: enough for a player to seek. */
const PASS_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges"] as const;

/** Copies those of `PASS_HEADERS` the upstream sent onto the reply. */
export function copyPassHeaders(upstream: Response, reply: FastifyReply): void {
  for (const h of PASS_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) reply.header(h, v);
  }
}
