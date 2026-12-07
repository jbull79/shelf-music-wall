import type { MeterSource } from "../meter/capture.js";

/** The bit of the player's state the meters follow. */
export interface MeterPlayerState {
  status: string;
  current?: { workId: string; streamPath: string; durationS: number | null } | null;
}

/**
 * When the meters run, and from what: someone is looking at a meter AND
 *   - the player is on a local output that has an mpv up: its PipeWire monitor (meter/capture.ts);
 *   - or on a Sonos, playing a song with a length: the song's own file, decoded ahead and shown at
 *     where the Sonos is (meter/sonosMeter.ts). Radio has no length to line up with, so on a
 *     Sonos its meters stay still -- unless it is one of our stations, whose bytes are decoded as
 *     they go to the Sonos (meter/liveTimeline.ts); no output at all stays still too.
 * Re-evaluated whenever demand, the sink, the local sink's output, or the song changes.
 */
/** A station played through us: its frames come from what the Sonos is sent. */
export const STATION_STREAM = /^\/api\/radio\/stream\/(\d+)$/;

export function createMeterWiring(meter: MeterSource, sonos?: { source: MeterSource; localBaseUrl: string }) {
  let wanted = false;
  let sink: { kind?: string; output?: () => string | null } | null = null;
  let song: MeterPlayerState["current"] = null;

  const refresh = (): void => {
    const output = sink?.kind === "local" ? (sink.output?.() ?? null) : null;
    if (wanted && output) meter.start(output); else meter.stop();
    if (!sonos) return;
    // a sink with no kind is a Sonos (sinks/types.ts)
    const onSonos = sink !== null && (sink.kind === "sonos" || sink.kind === undefined);
    if (wanted && onSonos && song && (song.durationS !== null || STATION_STREAM.test(song.streamPath))) {
      // a library song is ours; a podcast episode is fetched from where it is, as the Sonos does
      sonos.source.start(/^https?:/.test(song.streamPath) ? song.streamPath : `${sonos.localBaseUrl}${song.streamPath}`);
    } else {
      sonos.source.stop();
    }
  };

  return {
    demand(on: boolean): void { wanted = on; refresh(); },
    sinkChanged(next: { kind?: string; output?: () => string | null }): void { sink = next; refresh(); },
    playerChanged(state: MeterPlayerState): void {
      const next = state.status === "stopped" ? null : (state.current ?? null);
      if (next?.streamPath === song?.streamPath && next?.durationS === song?.durationS) return;
      song = next;
      refresh();
    },
    refresh,
  };
}
