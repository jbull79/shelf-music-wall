/**
 * Small, independently testable pieces pulled out of main.ts's sync loop. main.ts
 * stays wiring-only: it constructs the real artCache/store and composes these two
 * functions, but the loop logic and the reentrancy guard are exercised here directly
 * rather than through the live entrypoint (which has side effects — opening a real
 * DB, listening on a port — that make it unsuitable to import from a test).
 */

export interface ArtJob {
  workId: string;
  coverArtId: string | null;
}

/**
 * One art job per album.
 *
 * The library can hand one album over in many pieces -- Navidrome splits a compilation into one
 * "album" per artist (Now 80 arrives as 42, a song each), which the sync joins back into one. Each
 * piece carries its own cover id, so a job per piece had the cache see a different cover on every
 * job, call the album stale and rebuild all its art -- 42 times a pass, every pass, for every
 * compilation. One job per album, with the cover chosen the same way every time (the lowest id; a
 * real cover over none), so an album whose art is built is skipped until its cover really changes.
 */
export function oneJobPerAlbum(jobs: readonly ArtJob[]): ArtJob[] {
  const byAlbum = new Map<string, string | null>();
  for (const { workId, coverArtId } of jobs) {
    const had = byAlbum.get(workId);
    if (had === undefined) byAlbum.set(workId, coverArtId);
    else if (coverArtId !== null && (had === null || coverArtId < had)) byAlbum.set(workId, coverArtId);
  }
  return [...byAlbum].map(([workId, coverArtId]) => ({ workId, coverArtId }));
}

export interface ArtCacheLike {
  ensure(workId: string, coverArtId: string | null): Promise<{
    artHash: string | null;
    labelColours: Record<string, "light" | "dark">;
    sourcePx: number | null;
  }>;
}

export interface ArtStoreLike {
  setArtHash(workId: string, artHash: string | null): void;
  setLabelColours(workId: string, labelColours: string | null): void;
  setArtPx(workId: string, artPx: number | null): void;
  /** See the note on the store's own implementation: replaced art is not ours to rebuild. */
  hasReplacedArt(workId: string): boolean;
}

/**
 * Generates art for each pending album independently. A failure on one album — a
 * bad fetch, a full disk, an unexpected exception from ensure() or setArtHash() —
 * is logged with its work_id and skipped; it must never prevent the albums queued
 * after it from getting their art. A failed job is simply left as-is and picked up
 * again on the next sync cycle.
 */
export async function processArtJobs(
  jobs: readonly ArtJob[],
  artCache: ArtCacheLike,
  store: ArtStoreLike,
  log: (message: string) => void = (m) => console.error(m),
  /**
   * Taken per album, not for the whole pass. The race this guards is two jobs writing one
   * album's files; holding it across four thousand albums would instead starve anything else
   * that needs the art cache -- a person pressing "look for better artwork" would wait out
   * an entire scan, every scan, and conclude the button was broken.
   */
  lock: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn(),
  /** Told as each album is dealt with, done or failed -- the "artwork still coming in" count. */
  onEach: (workId: string) => void = () => {},
): Promise<void> {
  for (const job of jobs) {
    // An album whose artwork was deliberately replaced is not rebuilt from the library's copy.
    // Doing so undoes the upgrade while leaving its provenance in place, which is worse than
    // either outcome on its own: the record says replaced and the wall shows the old sleeve.
    if (store.hasReplacedArt(job.workId)) continue;
    try {
      await lock(async () => {
        const { artHash, labelColours, sourcePx } = await artCache.ensure(job.workId, job.coverArtId);
        store.setArtHash(job.workId, artHash);
        store.setLabelColours(job.workId, JSON.stringify(labelColours));
        store.setArtPx(job.workId, sourcePx);
      });
    } catch (e) {
      log(`art generation failed for ${job.workId}: ${e instanceof Error ? e.message : String(e)}`);
    }
    onEach(job.workId);
  }
}

/**
 * Runs one job at a time, in the order they ask.
 *
 * The sync's art pass and the cover-art upgrade both write the same files for the same album,
 * and running together they corrupt each other's work: the upgrade replaces a cover while the
 * art pass is mid-iteration, the art pass sees the files in flux, decides they are stale, and
 * re-fetches the original small artwork over the top of the upgrade. That happened, and it
 * looked like a database write going missing rather than a race.
 */
export function createMutex() {
  let tail: Promise<unknown> = Promise.resolve();
  // Counted on enqueue rather than on start: a caller asking "is art work in flight" wants
  // yes for a job that is queued behind another, not just for the one currently running.
  let outstanding = 0;

  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      outstanding++;
      const mine = tail.then(fn).finally(() => { outstanding--; });
      // Later jobs queue behind this one whether it succeeded or not, so one failure cannot
      // let the rest run at once -- which is the situation this exists to prevent.
      tail = mine.catch(() => {});
      return mine;
    },
    busy(): boolean { return outstanding > 0; },
  };
}

/** The one-shot override key, written by POST /api/sync/accept-expiry. */
export const EXPIRY_OVERRIDE_KEY = "expiry_override";

export interface SyncStateStore {
  getSyncState(key: string): string | undefined;
  setSyncState(key: string, value: string): void;
}

/**
 * Reads the "yes, the library really did shrink" flag and clears it in the same breath.
 *
 * One shot by construction: cleared whether or not the cycle it unblocks ends up expiring
 * anything. A persistent switch would be the guard deleted, and someone would leave it on.
 * Note what it permits -- markMissing, which stamps missing_since. It never deletes; the only
 * hard delete in the system stays relink.purge(), behind its own confirmation.
 */
export function consumeExpiryOverride(store: SyncStateStore): boolean {
  const raw = store.getSyncState(EXPIRY_OVERRIDE_KEY);
  if (raw !== "1") return false;
  store.setSyncState(EXPIRY_OVERRIDE_KEY, "");
  return true;
}

/**
 * Wraps an async function so a call that arrives while the previous one is still
 * in flight is skipped rather than run concurrently. Two overlapping sync cycles
 * would otherwise race each other's writes to the same on-disk cache entries, and
 * whichever `ensure()` finishes last would win the sidecar even if its own writes
 * finished first — leaving the sidecar describing bytes that never actually landed.
 * The skip is reported through onSkip so it is observable (e.g. logged) rather than
 * silently vanishing.
 */
export interface GuardedRun {
  /** Skip-if-running: the interval's contract, so no backlog of cycles piles up. */
  (): Promise<void>;
  /**
   * Join-if-running: await the in-flight run instead of skipping, or start one if idle.
   *
   * This is the repair button's contract. A clean sync *is* a repair, so if one is already
   * running there is nothing to do but wait for it -- and two presses coalesce onto that same
   * run. It shares the single in-flight promise with the skip path, so a join and the interval
   * can never execute `fn` concurrently, which is the whole point: two syncs writing the
   * catalog at once corrupt each other.
   */
  join(): Promise<void>;
  /** A run that starts after this call: the library check's undo of a merge, which must not
   *  ride a sync that read the rules before the undo. */
  fresh(): Promise<void>;
}

export function guardReentry(
  fn: () => Promise<void>,
  onSkip: () => void = () => {},
): GuardedRun {
  // The single in-flight run, shared by both entry points. Null when idle.
  let inFlight: Promise<void> | null = null;

  const start = (): Promise<void> => {
    const mine = (async () => { await fn(); })().finally(() => {
      // Cleared whether it resolved or threw, so a failed run never wedges the next call.
      if (inFlight === mine) inFlight = null;
    });
    inFlight = mine;
    return mine;
  };

  const guarded = (async () => {
    if (inFlight) { onSkip(); return; }
    await start();
  }) as GuardedRun;

  guarded.join = async () => {
    // Join whatever is running, or start a run if nothing is.
    await (inFlight ?? start());
  };

  guarded.fresh = async () => {
    // A run already going read the world before this call: wait it out, then join or start one
    // that began after it (another caller's fresh run is as good as ours).
    if (inFlight) await inFlight.catch(() => {});
    await (inFlight ?? start());
  };

  return guarded;
}
