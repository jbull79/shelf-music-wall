import { MIN_LOGO_PX, fetchStationLogo } from "../radio/logo.js";
import { podcastArtId } from "./ids.js";
import type { PodcastShow, Podcasts } from "./store.js";

export interface ArtSink {
  replaceCover(workId: string, image: Buffer): Promise<{
    artHash: string; sourcePx: number | null; labelColours: Record<string, string>;
  }>;
  forget(workId: string): Promise<unknown>;
}

/**
 * Fetches a show's artwork once, server-side, and puts it in the art cache under `pc:<id>` -- the
 * same pipeline and the same reason as a station logo: the wall must never fetch a stranger's
 * image itself. Never throws; a show without usable art gets a drawn spine.
 */
export async function cacheShowArt(
  podcasts: Podcasts, artCache: ArtSink, show: PodcastShow,
  opts: { fetchImage?: typeof fetchStationLogo } = {},
): Promise<void> {
  const fetched = await (opts.fetchImage ?? fetchStationLogo)(show.artworkUrl);
  if (fetched === null) return;
  const artId = podcastArtId(show.id);
  try {
    const { artHash, sourcePx, labelColours } = await artCache.replaceCover(artId, fetched.image);
    if (sourcePx !== null && sourcePx < MIN_LOGO_PX) {
      await artCache.forget(artId);
      podcasts.setArt(show.id, { artHash: null, labelColours: null });
      return;
    }
    podcasts.setArt(show.id, { artHash, labelColours: JSON.stringify(labelColours) });
  } catch {
    podcasts.setArt(show.id, { artHash: null, labelColours: null });
  }
}
