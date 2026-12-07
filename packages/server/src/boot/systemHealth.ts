import type { Database } from "better-sqlite3";
import { createHealth } from "../system/health.js";
import { createSamples, SAMPLE_INTERVAL_MS } from "../system/samples.js";

/**
 * The health panel's source, and the history behind its trends. Moved out of main.ts unchanged
 * (code-health 2b).
 *
 * `/data` and `/music` rather than just `/`: on the Pi they are different disks with different
 * consequences -- one filling stops the catalogue writing, the other means the library has nowhere
 * left to grow. Sampling starts immediately and runs whether or not anyone is looking: the whole
 * value is in having the readings from *before* the thing you are investigating, and nobody opens a
 * health panel until after the machine has misbehaved.
 */
export function startSystemHealth(deps: { db: Database; musicPath: string }) {
  const health = createHealth({
    disks: [
      { path: "/", label: "System" },
      { path: "/data", label: "Shelf data" },
      { path: deps.musicPath, label: "Music" },
    ],
  });
  const systemSamples = createSamples(deps.db);
  setInterval(() => {
    void health.read()
      .then((reading) => systemSamples.record(reading))
      // Never take the timer down. A sampler that dies on one bad reading stops recording the
      // run-up to the next fault, which is the only thing it was there for.
      .catch((e: unknown) => console.error(`system sample failed: ${e}`));
  }, SAMPLE_INTERVAL_MS).unref();
  // Hourly, and cheap: an indexed delete of anything past the retention window.
  setInterval(() => {
    try { systemSamples.prune(); } catch (e) { console.error(`system prune failed: ${e}`); }
  }, 60 * 60 * 1000).unref();
  return { health, systemSamples };
}
