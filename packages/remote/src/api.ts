export interface ShelfAlbum {
  workId: string; title: string; albumArtist: string; year: number | null;
  trackCount: number; durationS: number; artHash: string | null;
  /** Decided by the server from the rendered spine for the current theme. */
  labelColour: "light" | "dark";
  starred: boolean; missing: boolean;
  /** Source temporarily offline (NAS off): shown greyed and unplayable, returns on reconnect. */
  degraded?: boolean;
}
export interface ShelfResponse {
  theme: SpineTheme;
  animation: AlbumAnimation;
  /** Rich search (albums + songs + artists) spike toggle. Off = the classic in-place filter. */
  richSearch: boolean;
  /** Which way spine titles read. */
  titleDir: "down" | "up";
  /** How tall the open album's track rows are on the wall: compact (64px) or large (76px). */
  trackRows: "compact" | "large";
  /** The board the spines stand on. */
  board: ShelfBoard;
  /** How the albums shelf is ordered (and grouped). */
  albumSort: AlbumSort;
  /** How every bookend on the wall is drawn. */
  bookendStyle: BookendStyle;
  /**
   * How wide a spine is drawn: "auto" (scaled to the viewport, so the spine count holds) or a
   * width in CSS px from the Settings slider. See shelf/gl/spineMetrics.ts.
   */
  spineWidth: string;
  /** The wall screen's graphics: "smooth" for the Pi 4, "full" for a faster Pi (wallQuality.ts). */
  wallGraphics: WallGraphics;
  // Settings > Dev: the rest-mode spikes (rest/). Strings as stored; see restState.ts.
  restMode: "on" | "off";
  restAfter: string;
  restMeter: "vu" | "spectrum";
  restClock: "on" | "off";
  clockFormat: "24" | "12";
  weather: "on" | "off";
  screenOff: "on" | "off";
  screenOffMethod: "power" | "black";
  screenOffAfter: string;
  nightFrom: string;
  nightTo: string;
  /** Settings > Updates: install finished releases overnight, at autoUpdateAt ("HH:MM"). */
  autoUpdate: "on" | "off";
  autoUpdateAt: string;
  albums: ShelfAlbum[];
  /** Whether podcasts are switched on (the shelf and 🎙️ exist). */
  podcasts: boolean;
  /** What happens when an episode ends. */
  podcastOnEnd: PodcastOnEnd;
}
export type ShelfBoard = "none" | "white" | "oak" | "maple" | "pine";
export type AlbumSort = "artist" | "title" | "genre" | "year-new" | "year-old" | "added" | "played";
/** The wall's bookend look; the remote only passes it through. */
export type BookendStyle = string;

export interface BtSpeaker { address: string; name: string; paired: boolean; connected: boolean }
export interface BluetoothStatus {
  available: boolean; error?: string; scanning?: boolean; devices: BtSpeaker[];
  /** `bus`: the adapter in use -- a USB dongle or the Pi's own (absent from an older helper). */
  adapter?: { powered: boolean; bus?: "usb" | "onboard" };
}
export type BtCodec = "ldac" | "aptx" | "sbc_xq" | "sbc";
/** A speaker's codecs: nothing available when it isn't connected. `other`: one Shelf doesn't offer. */
export interface BtCodecs { available: BtCodec[]; active: BtCodec | "other" | null; chosen: BtCodec | null; default: BtCodec | null }

export interface SearchAlbum {
  workId: string; title: string; artist: string; artHash: string | null;
  missing: boolean; degraded: boolean;
}
export interface SearchSong {
  workId: string; title: string; artist: string;
  albumWorkId: string; albumTitle: string; albumArtHash: string | null;
}
export interface SearchArtist { name: string; albumCount: number }
/** "Update now" progress, written by the host (scripts/shelf.sh update-from-wall). */
export interface UpdateStatus {
  state: "requested" | "running" | "current" | "updated" | "failed";
  at: string; detail: string;
}
/** The overnight update's last word, written by the host (scripts/shelf.sh autoupdate). */
export interface AutoUpdateStatus {
  state: "current" | "updated" | "skipped" | "failed";
  at: string; detail: string;
}
export interface LogEntry { at: string; level: "warn" | "error"; message: string }
export interface PairedDevice { id: string; name: string; pairedAt: number; lastSeen: number | null }
export interface TopPlayedSong {
  workId: string; title: string; artist: string;
  albumWorkId: string; albumTitle: string; albumArtHash: string | null;
  durationS: number; playCount: number; missing: boolean;
}
export interface FavouriteSong {
  workId: string; title: string; artist: string;
  albumWorkId: string; albumTitle: string; albumArtHash: string | null;
  durationS: number; missing: boolean;
}
export interface SearchResults {
  albums: SearchAlbum[];
  songs: SearchSong[];
  artists: SearchArtist[];
}
export type SpineTheme = "slice" | "palette" | "jewel" | "jewelslice";
/** Spine-render cache-buster; keep in step with the server's SPINE_RENDER_VERSION. */
const SPINE_RENDER_VERSION = 2;
/** "swing" is the CD-case turn (the stored id predates the WebGL wall); "instant" opens with no motion. */
export type AlbumAnimation = "swing" | "instant";
export interface WeatherPlace { lat: number; lon: number; name: string; source: "guess" | "chosen" }
export interface WeatherReading {
  at: string; tempC: number; code: number; windKph: number; aqi: number | null; pm25: number | null;
  word: string; icon: "sun" | "cloud" | "rain" | "snow" | "fog" | "storm"; aqiBand: string | null;
}
/** How the wall draws itself on its own screen (shelf/gl/wallQuality.ts). */
export type WallGraphics = "auto" | "smooth" | "full";

export interface TrackDetail {
  workId: string; title: string; artist: string; disc: number; track: number;
  durationS: number; starred: boolean; missing: boolean;
}
export interface AlbumDetail {
  album: ShelfAlbum; tracks: TrackDetail[]; starredCount: number;
  /** Whether the album itself (not merely one of its songs) is starred. */
  albumStarred: boolean;
}

export interface QueueEntry {
  workId: string; title: string; artist: string; album: string;
  /** Null for a live stream. Nothing may divide by or display this without checking. */
  durationS: number | null;
  /** A stream with no end: no scrub bar, no remaining time, and it never advances by itself. */
  live?: boolean;
  /** The album this track is on, so the shelf can mark the playing spine. Absent for a station. */
  albumWorkId?: string;
  /** The podcast show an episode belongs to; the shelf marks `podcast:<showId>`. */
  showId?: number;
}
export interface PlayerState {
  status: "stopped" | "playing" | "paused";
  positionS: number; index: number;
  current: (QueueEntry & { streamPath: string }) | null;
  queue: QueueEntry[]; sink: string;
  /** What a station says it is playing. Null for the library, which has real tags. */
  liveTitle: string | null;
  /** Proxy path to the current track's artwork (BBC RMS), or null. Never an origin URL. */
  liveArt: string | null;
  /** Output level, 0..1. Server-authoritative; the output applies it. */
  volume: number;
  /** "none" when the shelf's own screen is chosen but the machine has no sound output. */
  audioOutput: "ok" | "none";
  /** Why playback stopped by itself (the song or station could not be played), or null. */
  lastError: string | null;
  sinkKind?: "sonos" | "local" | "none";
  /** Playing to an output with no volume of its own: the speaker sets it. Absent on older servers. */
  volumeFixed?: boolean;
  /** The loudest this speaker may go, 0.1..1, set on the wall. Absent on older servers. */
  volumeMax?: number;
  shuffle?: boolean;
  repeat?: "off" | "all" | "one";
}

export interface StationPlay {
  id: number;
  title: string;
  artist: string | null;
  streamUrl: string | null;
  firstHeard: string;
  lastHeard: string;
}

/** One programme in a station's day (BBC via RMS). Empty for stations without a schedule. */
export interface ScheduleEntry {
  start: string;
  end: string;
  title: string;
  subtitle: string | null;
}
/** A subscribed podcast show. */
export interface PodcastShow {
  id: number; title: string; author: string | null; artHash: string | null;
  /** Unplayed episodes published since subscribing. */
  newCount: number;
  feedUrl: string;
  /** Old addresses of the same feed, which the directory may still list. */
  formerFeedUrls?: string[];
  lastRefreshedAt: string | null;
  /** Why the last refresh failed, or null when it worked. */
  lastError: string | null;
}
/** One episode. Its audio is always `/api/podcasts/episodes/<id>/audio`, never the host's URL. */
export interface PodcastEpisode {
  id: number; title: string; publishedAt: string | null; durationS: number | null;
  positionS: number; played: boolean; isNew: boolean;
  /** The host refused or could not be reached last time. */
  unavailable: boolean;
}
/** A directory search result. The wall shows a glyph, never `artworkUrl`. */
/** `genre` is Apple's group for the show ("Comedy"); the search page files results under it. */
export interface DirectoryShow { title: string; author: string | null; artworkUrl: string | null; feedUrl: string; genre: string | null }
/** A podcast group the search page lists: Apple's name and genre id. */
export interface PodcastCategory { id: number; name: string }
export type PodcastOnEnd = "stop" | "next" | "queue";

/** `auto` names a playlist Shelf fills itself (Recently played, the moods): not editable. */
export interface Playlist { id: number; name: string; itemCount: number; auto?: string | null }

export interface BtDevice { address: string; name: string; paired: boolean; connected: boolean }
export interface BtStatus { available: boolean; error?: string; scanning?: boolean; devices: BtDevice[] }

/** A station in the directory, not yet kept. `ref` is meaningful only to its own provider. */
export interface DirectoryStation {
  ref: string;
  name: string;
  genre: string | null;
  tags: string[];
  countryCode: string | null;
  region: string | null;
  language: string | null;
  homepage: string | null;
  logoUrl: string | null;
  bearers: { kind: "ip" | "dab" | "fm"; url: string; codec: string | null; bitrate: number | null }[];
  available: boolean;
}
/** A station on the shelf. */
export interface KeptStation {
  id: number;
  name: string;
  /** Null when the station has no usable logo -- the common case. Draw a spine instead. */
  artHash: string | null;
  codec: string | null;
  /** Bits per second, as the directory reported it. */
  bitrate: number | null;
  genre: string | null;
  tags: string[];
  countryCode: string | null;
  region: string | null;
  language: string | null;
  homepage: string | null;
  logoUrl: string | null;
  available: boolean;
  provider: string;
  lastPlayedAt: string | null;
  /** Set only when there is nothing to play at all -- a broadcast-only station. */
  unplayableReason: string | null;
  /** False for HLS, which goes straight to the browser and so never passes our metadata reader. */
  hasMetadata: boolean;
}

export interface PlaylistEntry {
  position: number; workId: string; kind: "album" | "track";
  /** null when the work_id resolves to nothing at all -- render it, do not drop it. */
  title: string | null; artist: string | null;
  albumWorkId: string | null; artHash: string | null;
  trackCount: number | null;
  durationS: number | null;
  missing: boolean;
}
export interface PlaylistDetail { id: number; name: string; auto?: string | null; items: PlaylistEntry[] }

export interface RelinkAlbum {
  workId: string; title: string; albumArtist: string;
  trackCount: number; artHash: string | null;
}
export interface RelinkCandidate {
  id: number; score: number; detectedAt: string;
  missing: RelinkAlbum | null; candidate: RelinkAlbum | null;
}
export interface MissingAlbum extends RelinkAlbum { missingSince: string | null }
export interface HiddenAlbum { workId: string; title: string; albumArtist: string; artHash: string | null; hiddenAt: string | null }

export interface ArtUpgradeStatus {
  running: boolean;
  waiting: boolean;
  done: number;
  total: number;
  current: string | null;
  report: { considered: number; replaced: number; leftAlone: number; failed: number } | null;
  error: string | null;
  library: { albums: number; measured: number; below600: number; below900: number; /** No cover at all, counting the index's stand-in picture. Absent on an older server. */ noArt?: number };
}

export type ShelfKind = "albums" | "recent" | "playlists" | "radio" | "podcasts";

/** Where the music can come out. Mirrors the server's `Destination`. */
export type { Destination } from "./player/destinations.js";
import type { Destination } from "./player/destinations.js";

/** What every shelf's items have in common — nothing more than the shelf actually draws. */
export interface ShelfItem {
  id: string;
  kind: ShelfKind;
  title: string;
  subtitle: string;
  /**
   * The work id the art is cached under, when it differs from `id`. A station's item id is
   * `station:<n>` but its art is keyed `st:<n>`, because the art cache's work-id rule allows
   * a prefix of at most four characters.
   */
  artId?: string;
  artHash: string | null;
  /** For a playlist with no single sleeve: the first few album covers, drawn as a mosaic. */
  covers?: { id: string; artHash: string | null }[];
  labelColour: "light" | "dark";
  unavailable: boolean;
  starred: boolean;
  /** A bookend dividing the playlists shelf -- drawn on the WebGL wall, dropped by the CSS one. */
  bookend?: boolean;
  /** A short note beside the title (a podcast's "3 new"). */
  badge?: string;
}

export interface ShelfSummary { kind: ShelfKind; label: string; count: number }

/**
 * A share to add. `user` and `password` are omitted for a guest share, which is the
 * arrangement to prefer: nothing to send, nothing to store, nothing to leak.
 */
export interface ShareInput {
  label: string;
  host: string;
  share: string;
  subpath?: string;
  user?: string;
  password?: string;
}

export interface StorageSource {
  id: number;
  kind: "local" | "smb";
  label: string;
  path: string;
  host: string | null;
  share: string | null;
  user: string | null;
  state: "connected" | "degraded" | "reconnecting" | "offline";
  lastOkAt: string | null;
  lastError: string | null;
  enabled: boolean;
  /** A second address for the same share (the NAS over Tailscale, say), or null. */
  hostAlt?: string | null;
  /** Settings' choice: connect by the second address. */
  preferAlt?: boolean;
  /** Which address is mounted now; differs from the choice while Shelf has fallen back. */
  onAlt?: boolean;
  hostInUse?: string | null;
}

export interface UpgradedAlbum {
  workId: string;
  title: string;
  albumArtist: string;
  artHash: string | null;
  artPx: number | null;
  source: string | null;
  upgradedAt: string | null;
  /** What the upgrade matched it as, e.g. "Various Artists — Now 55, disc 2". */
  matchedAs: string | null;
}

/** What the artwork upgrade searches an album as: automatic from the tags, or a person's override. */
export interface ArtLookup { artist: string; title: string; disc: number | null }
export interface PendingAlbum {
  workId: string; title: string; albumArtist: string;
  artPx: number | null; artHash: string | null;
  lookup: ArtLookup;
  auto: { artist: boolean; title: boolean; disc: boolean };
}
export interface MergeProposal {
  title: string;
  suggestedArtist: string;
  /** Names to file it under: the suggestion first, then the artists seen, then Various Artists. */
  artistChoices?: string[];
  distinctCovers: number;
  fragmentCount: number;
  sample: { workId: string; albumArtist: string; trackCount: number; artHash: string | null }[];
  /** Where the pieces' files are, and whether their track numbers fit together or clash. */
  evidence?: { folders: string[]; clash: boolean; fits: boolean; trackTotal: number };
}
export interface MergePiece {
  workId: string; albumArtist: string; year: number | null; artHash: string | null; folder: string | null;
  tracks: { disc: number; track: number; title: string; artist: string; durationS: number }[];
}
export interface MergeRule { titleNormalised: string; albumArtist: string; decidedAt: string }

export interface SyncStatus {
  lastSyncAt: string | null;
  /** Present only while the mass-expiry guard has refused a drop nobody has answered. */
  declined: { reason: string; observed: number; known: number; at: string } | null;
  /** count is a running tally, never a total: the index does not know its own until it ends. */
  scan: { scanning: boolean; count: number | null };
  albums: number;
}

/** The one wall helper the remote uses: a cover's URL, the same on either surface. */
export const api = {
  coverUrl: (workId: string, size: "small" | "large", artHash: string | null) =>
    `/api/art/cover/${encodeURIComponent(workId)}/${size}.jpg?v=${artHash ?? "0"}`,
};
