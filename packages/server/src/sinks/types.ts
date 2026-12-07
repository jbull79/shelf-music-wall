/**
 * What is being loaded, for a sink that has to *describe* it rather than just fetch it.
 *
 * A networked player needs it: a Sonos will not accept a URI at all unless it is told the type and
 * the length (see sinks/sonos/didl.ts). Carried on the command rather than looked up by the
 * sink, so a sink stays a thing that is told what to do.
 */
export interface SinkTrack {
  workId: string;
  title: string;
  artist: string;
  album: string;
  /** Null for a live stream, which has no length. */
  durationS: number | null;
  /** A stream with no end: nothing to seek through, nothing to count towards. */
  live: boolean;
}

/** ReplayGain as mpv names it: by the song's own level, the album's, or not at all. */
export type Levelling = "track" | "album" | "no";

export interface SinkCommand {
  /**
   * "preload": the song to play straight after this one, without a gap (a sink with `gapless`
   * only). With no streamUrl: forget the one handed over before. Reaching the end of the current
   * song then plays it, and the sink reports the end as usual; the player does not load it again.
   */
  type: "load" | "pause" | "resume" | "stop" | "seek" | "preload";
  streamUrl?: string;
  positionS?: number;
  /** Set on "load" and "preload". */
  track?: SinkTrack;
  /** Set on "load" and "preload": how the song's loudness is evened out. */
  levelling?: Levelling;
}

export interface Sink {
  readonly name: string;
  /** What sort of output this is, for the UI; "none": nothing to play to. Absent: a Sonos. */
  readonly kind?: "sonos" | "local" | "none";
  /** Takes "preload", so one song runs into the next without a gap. Absent: false. */
  readonly gapless?: boolean;
  send(cmd: SinkCommand): void;
  /** Apply the output level, for a sink that drives a device (a Sonos, a sound card). */
  setVolume?(level: number): void | Promise<void>;
  /** True while the output has no volume of its own, so setVolume is not applied. Absent: false. */
  volumeFixed?(): boolean;
  /** Let go of any device or connection. Called when the destination changes. */
  close?(): void | Promise<void>;
}
