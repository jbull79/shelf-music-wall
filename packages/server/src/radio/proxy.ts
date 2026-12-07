import { Readable } from "node:stream";
import { guardedFetch } from "../net/outbound.js";
import { createIcyReader, parseIcyHeaders, type IcyMetadata } from "./icy.js";
import { firstStreamUrl, isPlaylistType, looksLikePlaylist } from "./playlist.js";

/**
 * Playing a station through the server rather than straight from the browser.
 *
 * The browser cannot do this itself: an `<audio>` element exposes no ICY metadata, and there
 * is no way to ask it for any. So if a station's now-playing is ever to be shown, something on
 * this side has to read the stream.
 *
 * Reading it *as well as* the browser would mean two connections and twice the bandwidth for
 * one listener -- and would tell the station it had two. Proxying means exactly one connection
 * upstream, which is both cheaper and the truth. The metadata is lifted out on the way past
 * and the browser gets clean audio.
 *
 * **This is scaffolding with a known expiry.** MPD reads ICY itself and exposes StreamTitle as
 * the Title tag, so when the MPD sink lands on the Pi the whole of this file goes and the
 * history is fed from `currentsong` instead. It is deliberately shaped as one function behind
 * one route for that reason.
 */

/** Ample for any stream's metadata interval; a station asking for more is not sending music. */
const MAX_META_INT = 1_000_000;

/** A playlist is a few lines. Anything longer is not one, and is not worth reading. */
const MAX_PLAYLIST_BYTES = 64 * 1024;

/**
 * Whether the response is audio, and so must be streamed rather than read.
 *
 * Deliberately permissive: an unknown `audio/*`, Ogg, or a stream a host has labelled
 * `application/octet-stream` is audio as far as we are concerned. Being wrong in this
 * direction hands the browser something it may not play; being wrong the other way would
 * buffer a live stream forever looking for a playlist in it.
 */
function isAudioType(contentType: string): boolean {
  // Checked first: `audio/x-scpls` and `audio/x-mpegurl` are playlists that begin with
  // `audio/`, and deciding by prefix alone streams a .pls as though it were sound.
  if (isPlaylistType(contentType)) return false;
  const type = contentType.split(";")[0]!.trim().toLowerCase();
  return type.startsWith("audio/")
    || type === "application/ogg"
    || type === "application/octet-stream";
}

export interface StationStream {
  /** Audio with the metadata taken out. */
  audio: Readable;
  contentType: string;
  /** What the station said about itself in the response headers. */
  station: { name: string | null; genre: string | null; description: string | null };
  /** Closes the upstream connection. Called when the listener goes away. */
  close: () => void;
}

/**
 * Opens a station's stream and separates the metadata from the audio.
 *
 * `onTitle` fires for every title the station announces, including the repeats it sends
 * several times a minute -- de-duplicating is the history store's job, because it is the thing
 * that knows what came before.
 */
export async function openStationStream(opts: {
  url: string;
  onTitle: (meta: IcyMetadata) => void;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  assertHost?: (url: string) => Promise<void>;
  /** Internal: how many playlist files have already been followed. */
  depth?: number;
}): Promise<StationStream> {
  const doFetch = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  // A caller's own signal still aborts us, without them having to hold both.
  opts.signal?.addEventListener("abort", () => controller.abort(), { once: true });

  // guardedFetch re-checks each redirect hop against the outbound guard: a station URL that
  // passed the check cannot 302 the proxy onto 192.168.x or a metadata endpoint. In production the
  // route passes assertPublicHost; when a caller passes none the hop check is a no-op, exactly as
  // the playlist follow below has always been.
  const res = await guardedFetch(opts.url, {
    headers: {
      // The whole point: without this a station sends audio and says nothing.
      "icy-metadata": "1",
      "user-agent": "Shelf/0.2",
    },
    signal: controller.signal,
  }, { doFetch, assertHost: opts.assertHost ?? (async () => {}) });

  if (!res.ok || res.body === null) {
    controller.abort();
    throw new Error(`station returned HTTP ${res.status}`);
  }

  const headers = parseIcyHeaders((n) => res.headers.get(n));
  const contentType = res.headers.get("content-type") ?? "audio/mpeg";

  /**
   * A `.pls` or `.m3u` naming the real stream, rather than the stream.
   *
   * Radio Browser's `url_resolved` has usually followed these already; when it has not we fall
   * back to the raw URL, and that is routinely a playlist. Handed to an `<audio>` element it is
   * a few lines of text, not audio, and the station fails silently.
   *
   * The body is only read when the response is *not* audio, so a real stream is never buffered
   * looking for something it cannot be. Followed once only: a chain of playlists pointing at
   * each other is an obvious way to waste this server.
   */
  if (!isAudioType(contentType)) {
    const body = (await res.text()).slice(0, MAX_PLAYLIST_BYTES);
    controller.abort();
    if (!looksLikePlaylist(contentType, body)) {
      throw new Error(`station returned ${contentType || "no content type"}, which is not audio`);
    }
    const next = firstStreamUrl(body);
    if (next === null) throw new Error("station playlist names nothing playable");
    if ((opts.depth ?? 0) >= 1) throw new Error("station playlist points at another playlist");
    // The host named inside a stranger's file is checked exactly as the first one was.
    await (opts.assertHost ?? (async () => {}))(next);
    return openStationStream({ ...opts, url: next, depth: (opts.depth ?? 0) + 1 });
  }

  const upstream = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);

  const close = (): void => {
    controller.abort();
    upstream.destroy();
  };

  // A station that sends no metadata is simply a stream. Piped straight through rather than
  // treated as an error -- plenty of stations never announce anything, and they still play.
  if (headers.metaInt === null || headers.metaInt > MAX_META_INT) {
    return { audio: upstream, contentType, station: headers, close };
  }

  const reader = createIcyReader(headers.metaInt, opts.onTitle);
  const audio = new Readable({ read() {} });

  upstream.on("data", (chunk: Buffer) => {
    let clean: Buffer;
    try {
      clean = reader.push(chunk);
    } catch {
      // A stream that stops making sense mid-way is a stream we stop reading, not one that
      // takes the server down with it.
      close();
      audio.push(null);
      return;
    }
    if (clean.length > 0 && !audio.push(clean)) upstream.pause();
  });
  audio._read = (): void => { upstream.resume(); };

  upstream.on("end", () => audio.push(null));
  upstream.on("error", (e) => audio.destroy(e));

  return { audio, contentType, station: headers, close };
}
