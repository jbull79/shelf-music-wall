/**
 * Where stations come from.
 *
 * There is one implementation today (Radio Browser) and a plausible second (Radioplayer's
 * WRAPI, enquired about 2026-09-02). The interface exists now so the second is an
 * implementation rather than a rewrite -- but it is shaped from two known cases, not from
 * imagination. Anything a third provider might want can be added when there is a third.
 */

/**
 * A way to reach a station.
 *
 * A list rather than one `url` because a station can be reachable more than one way: over IP
 * now, and over DAB or FM if a tuner is ever fitted to the Pi. WRAPI returns DAB bearers
 * alongside stream URLs, so a record that could hold only a URL is one we would have to
 * migrate the day a licence arrived. Three kinds, because three are known to exist -- no more.
 */
export interface Bearer {
  kind: "ip" | "dab" | "fm";
  /** For `ip`, the stream URL. Resolved: playlists and redirects already followed. */
  url: string;
  codec: string | null;
  /** Bits per second, where the provider reports it. */
  bitrate: number | null;
}

export interface Station {
  /**
   * Opaque, and meaningful only to the provider that produced it. Hand it back to the same
   * provider's `byId`. Not our station id -- that is assigned when the listener keeps one.
   */
  ref: string;
  name: string;
  genre: string | null;
  countryCode: string | null;
  logoUrl: string | null;
  /** The station's own site. Recorded, never fetched by us and never opened from the wall. */
  homepage: string | null;
  language: string | null;
  /** Radio Browser calls this `state`; `state` means a connection state everywhere else. */
  region: string | null;
  /** The whole tag list. `genre` is the first of these, which is all a spine has room for. */
  tags: string[];
  bearers: Bearer[];
  /**
   * The provider's own verdict on whether the station is up. Radio Browser votes across test
   * servers in several countries, which is a better answer than we would get by probing once
   * from one house -- and it costs us no outbound connection at all.
   */
  available: boolean;
}

export interface StationQuery {
  name?: string;
  countryCode?: string;
  tag?: string;
  language?: string;
  limit?: number;
}

/** What a station is playing right now, when the provider knows. */
export interface NowPlaying {
  title: string;
  artist: string | null;
  /** Current-track image URL (BBC RMS gives one per song); null when the source has none. */
  imageUrl: string | null;
}

/** One programme in a station's day, from a metadata source that publishes a schedule. */
export interface ScheduleEntry {
  /** ISO instants, as the source gives them; the client formats to local wall-clock time. */
  start: string;
  end: string;
  /** The programme (e.g. "OJ Borg"); the episode/strapline goes in `subtitle`. */
  title: string;
  subtitle: string | null;
}

export interface StationProvider {
  readonly name: string;
  search(q: StationQuery): Promise<Station[]>;
  byId(ref: string): Promise<Station | null>;
  /**
   * Null when this provider has no out-of-band metadata, which is the case for Radio Browser:
   * what a station is playing arrives in-band as ICY text from the stream itself. WRAPI would
   * answer here instead. Callers must treat null as "ask the stream", not as "nothing playing".
   */
  nowPlaying(ref: string): Promise<NowPlaying | null>;
  /**
   * Tells the directory a station was played, where it asks for that and the listener has
   * agreed to it. Never called unless `radio_report_plays` is on: it is a record of what
   * someone listens to, leaving the house.
   */
  reportPlay?(ref: string): Promise<void>;
}
