import type { fetchStationLogo } from "../radio/logo.js";
import { cacheShowArt, type ArtSink } from "./art.js";
import { NotAFeedError, parseFeed } from "./feed.js";
import { FeedFetchError, fetchFeed as realFetchFeed } from "./fetchFeed.js";
import type { PodcastShow, Podcasts } from "./store.js";

export interface FeedDeps {
  podcasts: Podcasts;
  fetchFeed?: typeof realFetchFeed;
  artCache?: ArtSink;
  fetchImage?: typeof fetchStationLogo;
}

/** Words for the show header's "Couldn't update" line. */
export function refreshMessage(e: unknown): string {
  if (e instanceof FeedFetchError || e instanceof NotAFeedError) return e.message;
  return "the feed could not be read";
}

/**
 * Subscribe by feed URL -- the one path for both a directory result and a pasted address. The feed
 * is read before anything is stored, so a bad address leaves no half-made show behind.
 */
export async function subscribeToFeed(deps: FeedDeps, feedUrl: string): Promise<PodcastShow> {
  const { podcasts } = deps;
  const existing = podcasts.showByFeed(feedUrl);
  if (existing) return existing;

  const got = await (deps.fetchFeed ?? realFetchFeed)(feedUrl);
  if (got.status !== "ok") throw new FeedFetchError("the feed sent nothing to read", "http");
  const feed = parseFeed(got.xml);

  const finalUrl = got.movedTo ?? feedUrl;
  const moved = podcasts.showByFeed(finalUrl);
  if (moved) {
    podcasts.addFormerFeed(moved.id, feedUrl);
    return podcasts.show(moved.id)!;
  }

  const show = podcasts.subscribe({
    feedUrl: finalUrl, title: feed.title, author: feed.author,
    description: feed.description, artworkUrl: feed.artworkUrl, category: feed.category,
  });
  if (finalUrl !== feedUrl) podcasts.addFormerFeed(show.id, feedUrl);
  podcasts.upsertEpisodes(show.id, feed.episodes);
  podcasts.recordRefresh(show.id, { error: null, etag: got.etag, lastModified: got.lastModified });
  if (deps.artCache) {
    await cacheShowArt(podcasts, deps.artCache, podcasts.show(show.id)!, deps.fetchImage ? { fetchImage: deps.fetchImage } : {});
  }
  return podcasts.show(show.id)!;
}

/** Re-read one show's feed. Never throws: a failure is recorded on the show and retried next time. */
export async function refreshShow(deps: FeedDeps, showId: number): Promise<"updated" | "unchanged" | "failed" | "gone"> {
  const { podcasts } = deps;
  const show = podcasts.show(showId);
  if (!show) return "gone";
  try {
    // A show with no category yet (subscribed before groups existed) is read in full once: a 304
    // would leave it ungrouped until the feed next changed.
    const conditional = show.category === null ? {} : { etag: show.etag, lastModified: show.lastModified };
    const got = await (deps.fetchFeed ?? realFetchFeed)(show.feedUrl, conditional);
    if (got.status === "unchanged") {
      podcasts.recordRefresh(showId, { error: null });
      return "unchanged";
    }
    const feed = parseFeed(got.xml);
    podcasts.upsertEpisodes(showId, feed.episodes);
    podcasts.recordRefresh(showId, {
      error: null, etag: got.etag, lastModified: got.lastModified,
      ...(got.movedTo ? { feedUrl: got.movedTo } : {}),
      meta: { title: feed.title, author: feed.author, description: feed.description, artworkUrl: feed.artworkUrl, category: feed.category },
    });
    if (deps.artCache && (show.artHash === null || feed.artworkUrl !== show.artworkUrl)) {
      await cacheShowArt(podcasts, deps.artCache, podcasts.show(showId)!, deps.fetchImage ? { fetchImage: deps.fetchImage } : {});
    }
    return "updated";
  } catch (e) {
    podcasts.recordRefresh(showId, { error: refreshMessage(e) });
    return "failed";
  }
}
