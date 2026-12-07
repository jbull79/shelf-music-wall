/** A release that might be the album we hold, with how sure we are that it is. */
export interface ArtCandidate {
  /**
   * Opaque, and meaningful only to the provider that produced it — a MusicBrainz release id
   * for one, an artwork URL for another. Hand it back to the same provider's `fetchArt`.
   */
  id: string;
  title: string;
  artist: string;
  /** Track count of the candidate release, when the provider reports one. */
  trackCount: number | null;
  /**
   * 0..1. **Not the upstream service's own score.** It is our judgement of whether this is
   * the same record, computed from things we can check: exact artist and title after
   * normalisation, and agreement on track count. A high number here has to mean "safe to
   * replace someone's artwork with", which is a stronger claim than "the search engine
   * ranked it first".
   */
  score: number;
  /** Tracks on each disc, in order, when the provider reports them (MusicBrainz media). */
  discTrackCounts?: number[] | null;
}

/** What an artwork search asks for. Built from the album's tags or a person's override. */
export interface LookupQuery {
  artist: string;
  album: string;
  year?: number | null;
  trackCount?: number | null;
  /** When the album already carries a release id, the lookup is exact and scoring moot. */
  mbid?: string | null;
  /** This album is disc N of a set (from the title's marker or an override). */
  disc?: number | null;
  /** Track count summed over every library album that is a disc of the same set. */
  releaseTrackCount?: number | null;
  /** The album's songs as the files number them: an album holding only some of a release's
   *  songs is matched by where they sit on it (2026-11-27). */
  songs?: { disc: number | null; track: number | null; title: string }[] | null;
}

export interface ArtProvider {
  readonly name: string;
  findCandidates(q: LookupQuery): Promise<ArtCandidate[]>;
  /** The largest available front cover, or null when the release has none. */
  fetchArt(id: string): Promise<Buffer | null>;
}
