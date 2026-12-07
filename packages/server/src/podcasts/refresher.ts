/** About once an hour (spec). A feed that has not changed answers 304. */
const DEFAULT_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Re-reads every subscribed feed, one at a time, only while podcasts are switched on. Switching
 * them off stops the fetching without touching anything stored.
 */
export function createPodcastRefresher(deps: {
  podcasts: { enabled(): boolean; listShows(): { id: number }[] };
  refresh: (showId: number) => Promise<unknown>;
  intervalMs?: number;
}) {
  let running = false;
  const runOnce = async (): Promise<void> => {
    if (running || !deps.podcasts.enabled()) return;
    running = true;
    try {
      for (const { id } of deps.podcasts.listShows()) {
        try { await deps.refresh(id); } catch (e) { console.warn(`[podcasts] refresh of show ${id} failed:`, e); }
      }
    } finally {
      running = false;
    }
  };
  return {
    runOnce,
    /** Starts the hourly loop; returns a stop function. The timer never holds the process open. */
    start(): () => void {
      const t = setInterval(() => { void runOnce(); }, deps.intervalMs ?? DEFAULT_INTERVAL_MS);
      t.unref();
      return () => clearInterval(t);
    },
  };
}
