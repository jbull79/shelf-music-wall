/**
 * A once-per-boot check that every kept station still has a bearer that plays, and a repair for
 * the ones that do not.
 *
 * Stream URLs rot. A community directory re-points a station; a broadcaster moves a pool; a host
 * that used to serve the stream now answers with a 301 to a new one. That last case is the quiet
 * killer: an HLS manifest behind a redirect *loads*, but its segments are named relative to the
 * original URL and 404 at the new host, so the station goes silent while looking healthy (see
 * radio/playlist.ts on why manifests are never proxied). A plain HEAD would call that station
 * fine. So here a redirect is treated as broken, exactly like a 404.
 *
 * The repair is the one a listener would do by hand: ask the directory for the station again.
 * Radio Browser's `url_resolved` has already followed playlists and redirects, so re-resolving a
 * kept station by its `providerRef` yields a URL that points where the redirect went. Only
 * stations with a `providerRef` can be repaired -- one typed in by hand has no directory entry to
 * go back to, so it is reported failed and left untouched for the listener to fix.
 *
 * Runs fire-and-forget at startup: a slow directory or a dead stream must never hold up the wall.
 */
import type { StationProvider } from "../radioprovider/types.js";
import { playableBearers, type createStations } from "./stations.js";

/** Answers whether a bearer URL is reachable *and* does not redirect. */
export type BearerProbe = (url: string) => Promise<boolean>;

/**
 * The default probe: a GET (HEAD is refused by many icecast servers) with redirects left
 * unfollowed, so a 3xx reads as broken rather than being chased off to a URL whose segments will
 * 404. The body is never read -- the status line is the whole answer, and the request is aborted
 * the moment it arrives so a continuous stream is not pulled down.
 */
export function createBearerProbe(
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 6000,
): BearerProbe {
  return async (url) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { method: "GET", redirect: "manual", signal: ctrl.signal });
      return res.status >= 200 && res.status < 300;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      ctrl.abort();
    }
  };
}

export interface HealthResult {
  /** Stations that had at least one bearer to check. */
  checked: number;
  /** Stations whose bearers were re-resolved from the directory. */
  repaired: number;
  /** Stations that are broken and could not be repaired (no ref, or the fresh URL is dead too). */
  failed: number;
}

type Verdict = "ok" | "repaired" | "failed";
type KeptStation = ReturnType<ReturnType<typeof createStations>["list"]>[number];

/**
 * Probes one station and, if it is broken, re-resolves it from its directory and stores the
 * fresh bearers. The single place the repair lives, so the boot sweep and the on-error heal
 * behave identically.
 *
 * "ok" means the current bearers still play -- so a transient blip that has already passed is a
 * no-op, and a working URL is never swapped. "failed" means broken and unrepairable (no
 * directory ref, the directory has nothing, or even the fresh URL is dead too).
 */
async function repairStation(
  stations: ReturnType<typeof createStations>,
  st: KeptStation,
  providers: Record<string, StationProvider>,
  probe: BearerProbe,
): Promise<Verdict> {
  const ip = st.bearers.filter((b) => b.kind === "ip");
  if (ip.length === 0) return "ok"; // Nothing reachable from here (DAB/FM); not our problem to fix.

  const health = await Promise.all(ip.map((b) => probe(b.url)));
  if (health.every(Boolean)) return "ok";

  const provider = st.providerRef === null ? undefined : providers[st.provider];
  if (provider === undefined || st.providerRef === null) return "failed";

  try {
    const fresh = await provider.byId(st.providerRef);
    const bearers = fresh === null ? [] : playableBearers(fresh.bearers);
    if (bearers.length === 0) return "failed";
    // byId does not apply the directory's broken filter, so confirm the fresh URL before we
    // trade a dead bearer for another. If even the refreshed one is dead, leave the old row be.
    const freshHealth = await Promise.all(bearers.map((b) => probe(b.url)));
    if (!freshHealth.some(Boolean)) return "failed";
    stations.setBearers(st.id, bearers);
    return "repaired";
  } catch {
    return "failed";
  }
}

/**
 * Probes every kept station and re-resolves the broken ones. Providers are keyed by name so a
 * station is repaired from the directory it came from and no other.
 */
export async function checkStations(opts: {
  stations: ReturnType<typeof createStations>;
  providers: Record<string, StationProvider>;
  probe: BearerProbe;
}): Promise<HealthResult> {
  let checked = 0;
  let repaired = 0;
  let failed = 0;

  for (const st of opts.stations.list()) {
    if (st.bearers.every((b) => b.kind !== "ip")) continue;
    checked += 1;
    const verdict = await repairStation(opts.stations, st, opts.providers, opts.probe);
    if (verdict === "repaired") repaired += 1;
    else if (verdict === "failed") failed += 1;
  }

  return { checked, repaired, failed };
}

/**
 * Heals one station on demand -- called when the wall reports it could not play. Returns true
 * only when the bearers were actually replaced, which is the caller's signal to retry the load.
 * A station that still plays (a transient error) returns false and is left untouched.
 */
export async function healStation(opts: {
  stations: ReturnType<typeof createStations>;
  providers: Record<string, StationProvider>;
  probe: BearerProbe;
  id: number;
}): Promise<boolean> {
  const st = opts.stations.get(opts.id);
  if (st === null) return false;
  return (await repairStation(opts.stations, st, opts.providers, opts.probe)) === "repaired";
}
