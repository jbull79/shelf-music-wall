import type { createArtCache } from "../art/cache.js";
import type { createCatalogStore } from "../catalog/store.js";

/**
 * Undoes a replacement the upgrade job got wrong.
 *
 * P4a only replaces artwork when it is confident the release matches, but confident is not
 * certain -- and from across a room a wrong sleeve looks exactly like a right one. The promise
 * "if we are not sure, we leave your artwork alone" is only worth anything if being wrong is
 * also recoverable, which is what this is.
 *
 * The original is not stored anywhere: it lives in the music library and can simply be fetched
 * again. Reverting therefore means forgetting what we chose, not restoring a copy -- one fewer
 * thing to keep in step, and it cannot rot.
 */
export async function revertArt(deps: {
  store: ReturnType<typeof createCatalogStore>;
  artCache: ReturnType<typeof createArtCache>;
  workId: string;
  lock?: <T>(fn: () => Promise<T>) => Promise<T>;
}): Promise<{ reverted: boolean }> {
  const { store, artCache, workId } = deps;
  const album = store.getAlbum(workId);
  if (!album) return { reverted: false };

  const run = deps.lock ?? (<T,>(fn: () => Promise<T>) => fn());
  await run(async () => {
    // forget() hands back the upstream cover id it was holding, which is the only record of
    // where the library's own art came from -- the albums table stores the album's upstream
    // id, which is a different thing entirely.
    const { coverArtId } = await artCache.forget(workId);
    const rebuilt = await artCache.ensure(workId, coverArtId);
    store.setArtHash(workId, rebuilt.artHash);
    store.setArtPx(workId, rebuilt.sourcePx);
    store.setLabelColours(workId, JSON.stringify(rebuilt.labelColours));
    store.setArtSource(workId, "library", null);
    // Locked, not merely reset: without this the next run would look at the same too-small
    // artwork, find the same confident match, and put the same wrong sleeve back.
    store.setArtLocked(workId, true);
  });

  return { reverted: true };
}
