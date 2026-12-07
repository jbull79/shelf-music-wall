import { bbcRmsServiceId, type IdentifiableStation } from "../radioprovider/bbcrms.js";
import type { NowPlaying } from "../radioprovider/types.js";
import type { PublicPlayerState } from "../player/service.js";
import { stationIdOf } from "./ids.js";

/**
 * Polling a metadata source for what a manifest station is playing.
 *
 * BBC (and other HLS) stations bypass the server entirely -- there is no proxied connection to
 * read ICY from -- so their now-playing has to be *fetched*, on a timer, while such a station
 * is the one playing. This owns that timer: it watches player state, and whenever the target
 * station changes it starts, moves, or stops a poll loop to match.
 *
 * Source-agnostic by shape: it resolves a station to a `(source, id)` and calls that source's
 * `nowPlaying(id)`. Today the only source is BBC RMS; a second (a licensed WRAPI, say) would be
 * added here as another resolver + client, not a rewrite.
 */

export interface NowPlayingSource {
  nowPlaying(serviceId: string): Promise<NowPlaying | null>;
}

export interface StationLookup {
  get(id: number): (IdentifiableStation & { id: number }) | null;
}

export interface RmsTarget { stationId: number; serviceId: string; }

/**
 * The station to poll right now, or null.
 *
 * Pure, so the "should we poll, and what" decision is testable without a timer: only when a BBC
 * station is *actively playing* and resolves to a known service id. Anything paused, stopped, a
 * library track, or a non-BBC station is null -- non-BBC stations carry their own ICY.
 */
export function rmsTarget(state: PublicPlayerState, stations: StationLookup): RmsTarget | null {
  if (state.status !== "playing" || !state.current) return null;
  const workId = state.current.workId;
  const stationId = stationIdOf(workId);
  if (stationId === null) return null;
  const station = stations.get(stationId);
  if (!station) return null;
  const serviceId = bbcRmsServiceId(station);
  return serviceId === null ? null : { stationId, serviceId };
}

/** Holds the per-track image on this side and hands back the proxy path to broadcast. */
export interface NowPlayingArtStore {
  refresh(stationId: number, imageUrl: string | null): Promise<string | null>;
  clear(stationId: number): void;
}

export function createNowPlayingPoller(deps: {
  rms: NowPlayingSource;
  stations: StationLookup;
  history: { recordTrack(stationId: number, title: string, artist: string | null): unknown };
  onTitle: (stationId: number, liveTitle: string) => void;
  /** Optional: fetch and proxy per-track artwork, and tell the player its path. */
  art?: NowPlayingArtStore;
  onArt?: (stationId: number, path: string | null) => void;
  intervalMs: number;
}): { onPlayerState(state: PublicPlayerState): void; stop(): void } {
  let timer: ReturnType<typeof setInterval> | undefined;
  // The station currently being polled, so an unchanged target does not restart the timer on
  // every state broadcast (these arrive about once a second from position reports), and so the
  // held art can be dropped when it stops.
  let current: RmsTarget | null = null;

  const clear = (): void => {
    if (timer) clearInterval(timer);
    timer = undefined;
    if (current) deps.art?.clear(current.stationId);
    current = null;
  };

  const pollOnce = (target: RmsTarget): void => {
    void (async () => {
      try {
        const np = await deps.rms.nowPlaying(target.serviceId);
        if (!np) return;
        deps.history.recordTrack(target.stationId, np.title, np.artist);
        // The same "track — artist" shape ICY produces, so a BBC station reads identically to
        // any other on the now-playing bar.
        deps.onTitle(target.stationId, np.artist === null ? np.title : `${np.title} — ${np.artist}`);
        // Artwork rides the same poll: the URL is fetched and proxied here, and only the path
        // reaches the player -- the wall never fetches a BBC image itself.
        if (deps.art && deps.onArt) {
          const path = await deps.art.refresh(target.stationId, np.imageUrl);
          deps.onArt(target.stationId, path);
        }
      } catch {
        // A failed fetch is "ask again next tick", never something that takes the timer down.
      }
    })();
  };

  return {
    onPlayerState(state) {
      const target = rmsTarget(state, deps.stations);

      if (target === null) { clear(); return; }
      if (target.serviceId === current?.serviceId) return; // same station, timer already running

      // A new (or changed) target: move the timer, and fill the bar at once rather than after
      // a full interval.
      clear();
      current = target;
      pollOnce(target);
      timer = setInterval(() => pollOnce(target), deps.intervalMs);
      timer.unref?.();
    },

    stop: clear,
  };
}
