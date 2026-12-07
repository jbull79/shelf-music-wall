import sharp from "sharp";
import type { createArtCache } from "../art/cache.js";
import type { CatalogAlbum, createCatalogStore } from "../catalog/store.js";
import { sourcesOf } from "./chain.js";
import { discTotals, resolveLookup, type DiscTotals } from "./lookup.js";
import { CONFIDENT } from "./musicbrainz.js";
import type { ArtProvider } from "./types.js";
import { hasRealArt, stockArtHashes } from "./stockArt.js";

/** An album with no art has nothing to beat, but a thumbnail is not an improvement worth locking in. */
export const NO_ART_MIN_PX = 300;

/** A found cover a person kept is locked out of lookups only at this size or more (the owner,
 *  2026-10-21): a smaller one kept is still replaced by any bigger one (2026-10-24). */
export const KEPT_PX = 900;
/** Releases it is sure of whose sleeves are asked for, one after another, per source. */
const SLEEVES_TRIED = 3;

/**
 * A person has ruled on this album's cover for good: they put the library's own back (Revert --
 * looking again would only find the same wrong sleeve), or kept a found one of KEPT_PX or more.
 */
export function lockedOut(a: { artLocked?: boolean; artPx?: number | null; artSource?: string | null }): boolean {
  if (a.artLocked !== true) return false;
  const found = (a.artSource ?? "").startsWith("remote:");
  return !found || (a.artPx ?? 0) >= KEPT_PX;
}

export interface UpgradeReport {
  considered: number;
  replaced: number;
  /** Looked up, but nothing was confident enough or big enough to justify replacing. */
  leftAlone: number;
  failed: number;
}

export interface UpgradeOptions {
  /** Albums whose source art is smaller than this are candidates. */
  wantPx: number;
  /**
   * Look up these albums only, their current art taken as none: the library check's "Find its
   * cover", for a picture the music index lent from another artist's album. A person's ruling
   * (art locked) still stands.
   */
  only?: ReadonlySet<string>;
  onProgress?: (done: number, total: number, title: string) => void;
  shouldStop?: () => boolean;
  /**
   * Held only while this album's files are being written -- never across the lookup, which is
   * the slow part. Shared with the sync's art pass so the two cannot write one album at once.
   */
  lock?: <T>(fn: () => Promise<T>) => Promise<T>;
}

/**
 * Replaces artwork that is too small, and only when we are sure it is the same record.
 *
 * The governing rule, decided by the person whose wall it is: **if we are not certain, leave
 * what is there.** A cover that is small but right beats one that is large and wrong -- from
 * across a room you cannot tell a wrong sleeve from a right one, you just end up with someone
 * else's album on your wall and no way to know why. So every gate below fails closed.
 */
export async function upgradeArt(deps: {
  store: ReturnType<typeof createCatalogStore>;
  artCache: ReturnType<typeof createArtCache>;
  provider: ArtProvider;
  options: UpgradeOptions;
  /** Carefully tagged albums (catalog/trust.ts): their covers are never replaced, not even
   *  asked for alone (spec 2026-10-24). */
  trusted?: ReadonlySet<string>;
  log?: (message: string) => void;
}): Promise<UpgradeReport> {
  const { store, artCache, provider, options } = deps;
  const log = deps.log ?? (() => {});
  const report: UpgradeReport = { considered: 0, replaced: 0, leftAlone: 0, failed: 0 };

  const all = store.listAlbums();
  const totals = discTotals(all);
  // The index's stand-in image counts as no art at all (stockArt.ts).
  const stock = stockArtHashes(all);
  const only = options.only;
  const real = (a: CatalogAlbum): boolean => !only?.has(a.workId) && hasRealArt(a, stock);
  const trusted = deps.trusted;
  const candidates = only
    ? all.filter((a) => only.has(a.workId) && a.missingSince === null && !lockedOut(a) && !trusted?.has(a.workId))
    : all
    .filter((a) => a.missingSince === null && !trusted?.has(a.workId))
    // A person has ruled on this album's artwork. Their decision outlives the job.
    .filter((a) => !lockedOut(a))
    // No art at all, or measured and too small. An album with art that has not been measured
    // yet is neither, and stays out: acting on unknown would send the whole library through
    // rate-limited services for nothing.
    .filter((a) => !real(a) || (a.artPx != null && a.artPx < options.wantPx))
    // Longest since last checked first (never checked before all), so a run that was stopped
    // -- Stop, a restart, an update -- carries on where it left off rather than starting again
    // from the top and never reaching the end. Within that, nothing is worse than small: albums
    // with no art first, then smallest first.
    .sort((a, b) =>
      (a.artCheckedAt ?? "").localeCompare(b.artCheckedAt ?? "")
      || (real(a) ? 0 : -1) - (real(b) ? 0 : -1)
      || (a.artPx ?? 0) - (b.artPx ?? 0));

  const work = candidates;

  for (const [index, album] of work.entries()) {
    if (options.shouldStop?.()) break;
    report.considered++;
    options.onProgress?.(index + 1, work.length, album.title);

    try {
      const outcome = await upgradeOne(album, totals);
      report[outcome]++;
      // Only a real answer counts as checked. A lookup that could not reach a service stays at
      // the front of the queue for next time.
      if (outcome !== "failed") store.setArtCheckedAt(album.workId, new Date().toISOString());
    } catch (e) {
      report.failed++;
      log(`art upgrade failed for ${album.workId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return report;

  /**
   * Every source in turn until one gives a cover that is both confident and big enough. The
   * chain used to stop at the first source that answered at all, so a MusicBrainz match with
   * a small sleeve meant Apple's 1200px one was never asked for.
   */
  async function upgradeOne(album: CatalogAlbum, totals: DiscTotals): Promise<"replaced" | "leftAlone" | "failed"> {
    // its songs as numbered: an album holding some of a release's songs is matched by where they
    // sit on it (2026-11-27)
    const songs = store.listTracks(album.workId).filter((t) => t.missingSince === null)
      .map((t) => ({ disc: t.disc, track: t.track, title: t.title }));
    const query = { ...resolveLookup(album, totals), songs };
    // Any bigger cover replaces it, and a bigger one again later (the owner, 2026-10-24: "forget the
    // quarter bigger -- if the cover is bigger then replace it"). With no art at all, anything
    // better than a thumbnail.
    const floor = real(album) ? (album.artPx ?? 0) + 1 : NO_ART_MIN_PX;
    let asked = 0;
    let errored = 0;

    for await (const source of sourcesOf(provider, query)) {
      asked++;
      if (source.error !== undefined) {
        errored++;
        log(`art lookup: ${source.provider.name} failed for ${album.workId}: ${source.error}`);
        continue;
      }
      // each release it is sure of, in turn, until one has a sleeve big enough: the first may
      // have none uploaded (Dylan's Greatest Hits, 2026-11-29). A few at most, each a request.
      for (const best of source.candidates.filter((c) => c.score >= CONFIDENT).slice(0, SLEEVES_TRIED)) {
        let bytes: Buffer | null;
        try {
          bytes = await source.provider.fetchArt(best.id);
        } catch (e) {
          errored++;
          log(`art fetch: ${source.provider.name} failed for ${album.workId}: ${e instanceof Error ? e.message : String(e)}`);
          continue;
        }
        if (!bytes) continue;
        const image = bytes;

        // Untrusted bytes: sharp both tells us the real dimensions and, by re-encoding, means
        // nothing reaches the cache in whatever container the remote host sent.
        let px = 0;
        try {
          const meta = await sharp(image).metadata();
          px = Math.min(meta.width ?? 0, meta.height ?? 0);
        } catch (e) {
          // A broken image is a source error, not "nothing better": if every source ends like
          // this the album counts as failed and is retried next run.
          errored++;
          log(`art image from ${source.provider.name} unreadable for ${album.workId}: ${e instanceof Error ? e.message : String(e)}`);
          continue;
        }
        if (px === 0 || px < floor) continue;

        const provenance = `remote:${source.provider.name}:${best.id}`;
        const lock = options.lock ?? (<T,>(fn: () => Promise<T>) => fn());
        const written = await lock(async () => {
          const w = await artCache.replaceCover(album.workId, image);
          store.setArtHash(album.workId, w.artHash);
          store.setArtPx(album.workId, w.sourcePx);
          store.setLabelColours(album.workId, JSON.stringify(w.labelColours));
          // Provenance, so the match can be reviewed later and undone if it was wrong. Confident
          // is not certain, and a replacement nobody can trace is one nobody can correct.
          store.setArtSource(album.workId, provenance, new Date().toISOString());
          // a new found cover: nobody has ruled on it, so it waits for review (a Keep given to the
          // cover it replaced does not carry over)
          store.setArtLocked(album.workId, false);
          store.setArtMatchedAs(album.workId, query.matchedAs);
          return w;
        });
        log(`art upgraded ${album.albumArtist} — ${album.title} as "${query.matchedAs}": ${album.artPx ?? "none"}px -> ${written.sourcePx}px`);
        return "replaced";
      }
    }
    // Any source that could not be asked (throttled, down) means we do not know that nothing
    // better exists -- that is a failure to look, not a verdict.
    return errored > 0 ? "failed" : "leftAlone";
  }
}
