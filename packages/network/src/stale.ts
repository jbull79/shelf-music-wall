import type { Tailscaled } from "./types.js";

/**
 * tailscaled's socket directory is bound into this container, and systemd makes that directory
 * afresh whenever tailscaled restarts (RuntimeDirectory=tailscale; an apt upgrade does it). The
 * container keeps the old, deleted one, so Tailscale would read "not available" until the helper
 * restarted. So: a socket that answered and has since failed `after` reads in a row is stale, and
 * `onStale` runs (main.ts exits; compose's restart mounts the new directory). One that never
 * answered -- Tailscale not installed -- is left alone, so there is no restart loop.
 */
export function watchStale(ts: Tailscaled, o: { after: number; onStale: () => void }): Tailscaled {
  let answered = false;
  let failures = 0;
  let said = false;
  return {
    ...ts,
    async status() {
      try {
        const s = await ts.status();
        answered = true;
        failures = 0;
        return s;
      } catch (e) {
        failures++;
        if (answered && failures >= o.after && !said) {
          said = true;
          o.onStale();
        }
        throw e;
      }
    },
  };
}
