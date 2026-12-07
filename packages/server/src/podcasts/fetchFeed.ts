import { BlockedAddressError, guardedFetch } from "../net/outbound.js";

/** Large back catalogues run to a few MB; nothing honest needs more than this. */
export const MAX_FEED_BYTES = 10 * 1024 * 1024;
const FEED_TIMEOUT_MS = 20_000;
export const USER_AGENT = "Shelf/0.2 (podcasts)";

export class FeedFetchError extends Error {
  constructor(message: string, readonly kind: "blocked" | "unreachable" | "http" | "too-large") {
    super(message);
    this.name = "FeedFetchError";
  }
}

export type FeedFetch =
  | { status: "unchanged" }
  | { status: "ok"; xml: string; etag: string | null; lastModified: string | null; movedTo: string | null };

async function readCapped(res: Response): Promise<string> {
  if (Number(res.headers.get("content-length") ?? 0) > MAX_FEED_BYTES) {
    void res.body?.cancel();
    throw new FeedFetchError("that feed is too large to read", "too-large");
  }
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_FEED_BYTES) {
      void reader.cancel();
      throw new FeedFetchError("that feed is too large to read", "too-large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Reads a feed through the outbound guard (every redirect hop re-checked). Sends the validators
 * from the last read, so an unchanged feed is a 304 and costs almost nothing. A chain made only of
 * permanent redirects (301/308) reports where it ended, so the stored URL can follow the move.
 */
export async function fetchFeed(
  url: string,
  cond: { etag?: string | null; lastModified?: string | null } = {},
  opts: { doFetch?: typeof fetch; assertHost?: (u: string) => Promise<void> } = {},
): Promise<FeedFetch> {
  const hops: { url: string; status: number }[] = [];
  const base = opts.doFetch ?? fetch;
  const recording = (async (input: string | URL | Request, init?: RequestInit) => {
    const res = await base(input, init);
    hops.push({ url: String(input), status: res.status });
    return res;
  }) as typeof fetch;

  const headers: Record<string, string> = {
    "user-agent": USER_AGENT,
    accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.1",
  };
  if (cond.etag) headers["if-none-match"] = cond.etag;
  if (cond.lastModified) headers["if-modified-since"] = cond.lastModified;

  let res: Response;
  try {
    res = await guardedFetch(url, { headers, signal: AbortSignal.timeout(FEED_TIMEOUT_MS) }, {
      doFetch: recording, ...(opts.assertHost ? { assertHost: opts.assertHost } : {}),
    });
  } catch (e) {
    if (e instanceof BlockedAddressError) throw new FeedFetchError(e.message, "blocked");
    throw new FeedFetchError("the feed could not be reached", "unreachable");
  }

  if (res.status === 304) return { status: "unchanged" };
  if (!res.ok) {
    void res.body?.cancel();
    throw new FeedFetchError(`the feed answered HTTP ${res.status}`, "http");
  }

  const xml = await readCapped(res);
  const redirects = hops.slice(0, -1);
  const permanent = redirects.length > 0 && redirects.every((h) => h.status === 301 || h.status === 308);
  return {
    status: "ok", xml,
    etag: res.headers.get("etag"),
    lastModified: res.headers.get("last-modified"),
    movedTo: permanent ? hops.at(-1)!.url : null,
  };
}
