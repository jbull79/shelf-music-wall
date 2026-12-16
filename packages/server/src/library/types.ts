export interface UpstreamAlbum {
  upstreamId: string;
  mbid: string | null;
  albumArtist: string;
  title: string;
  year: number | null;
  trackCount: number;
  durationS: number;
  coverArtId: string | null;
  /** The album's first genre, as the index names it. Optional: absent means unknown. */
  genre?: string | null;
  /** When the index first saw the album (ISO). Optional: absent means unknown. */
  addedAt?: string | null;
}

export interface UpstreamTrack {
  upstreamId: string;
  mbid: string | null;
  title: string;
  artist: string;
  disc: number;
  track: number;
  durationS: number;
  path: string | null;
  format: string | null;
  samplerate: number | null;
  bitDepth: number | null;
  /** kbps; null when the library does not say. Optional: tests and older callers leave it out. */
  bitRate?: number | null;
}

export interface LibraryHealth { ok: boolean; detail?: string }

export interface LibraryProvider {
  listAlbums(): AsyncIterable<UpstreamAlbum>;
  getAlbum(upstreamId: string): Promise<{ album: UpstreamAlbum; tracks: UpstreamTrack[] }>;
  streamUrl(upstreamId: string): string;
  artUrl(coverArtId: string, size: number): string;
  fetchArt(coverArtId: string, size: number): Promise<Buffer>;
  health(): Promise<LibraryHealth>;
  /**
   * Whether the backing index is rebuilding, and how far it has got.
   *
   * Optional because not every index can answer it -- a provider that cannot simply omits it,
   * and the UI says nothing rather than inventing a number. Deliberately generic: "how many
   * items has it seen" is as true of a film library as of a music one.
   */
  scanStatus?(): Promise<{ scanning: boolean; count: number | null }>;
  /**
   * Asks the index to look at the files again.
   *
   * Optional for the same reason as `scanStatus`: not every index can be told to. Without it
   * a share that has just been mounted stays invisible until the index next scans on its own
   * schedule -- fifteen minutes on the Pi -- which reads as "the share did not work".
   */
  startScan?(): Promise<void>;
  /**
   * The lyrics the index holds for a track (embedded tags or an .lrc beside the file), or null.
   * Optional: used only by the lyrics feature (lyrics/, removable).
   */
  lyrics?(upstreamId: string): Promise<import("../lyrics/lrc.js").Lyrics | null>;
}
