/**
 * ICY (Shoutcast/Icecast) stream metadata.
 *
 * A station interleaves small metadata blocks into its audio: ask for them with
 * `Icy-MetaData: 1`, and the response carries `icy-metaint: N` meaning "a block appears after
 * every N bytes of audio". Each block is one length byte (multiply by 16), then that many
 * bytes of `StreamTitle='...';StreamUrl='...';`, null-padded.
 *
 * **Everything in here is text a stranger's server pushes at us mid-stream.** It is not a
 * document, it is not markup, and it has no length anyone agreed to. It is capped, stripped of
 * control characters, and handed on as a plain string -- nothing downstream should ever treat
 * it as anything else.
 *
 * MPD does all of this itself and exposes StreamTitle as the Title tag, so when the MPD sink
 * lands on the Pi this file becomes the fallback rather than the path.
 */

/** Long enough for "Artist - Title (Remastered 2011)"; short enough to bound a row. */
const MAX_TITLE = 200;

/**
 * Control characters, and the Unicode direction overrides that let a title render as something
 * other than what it says. Neither has any business in a song title.
 */
const UNSAFE = /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** Collapses a stranger's string into something safe to store and show, or null. */
export function cleanText(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(UNSAFE, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
  return cleaned === "" ? null : cleaned;
}

/**
 * How many bytes of audio sit between metadata blocks, or null when the station sends none.
 *
 * Bounded on both sides: a station claiming an interval of zero would have us reading a
 * metadata block per byte, and one claiming a gigabyte is not sending metadata in any useful
 * sense. Either way it is a stream we read as plain audio instead.
 */
export function parseMetaInt(header: string | null | undefined): number | null {
  if (typeof header !== "string") return null;
  const n = Number(header.trim());
  if (!Number.isInteger(n) || n <= 0 || n > 1_000_000) return null;
  return n;
}

export interface IcyMetadata {
  streamTitle: string | null;
  streamUrl: string | null;
}

/**
 * Pulls the fields out of one metadata block.
 *
 * The format has no escaping worth the name: a title containing a quote is simply ambiguous,
 * and stations disagree about what to do. `';` is the terminator in practice, so it is tried
 * first and a bare quote is the fallback -- which keeps "Guns N' Roses" intact where a
 * single-quote-terminated parse would cut it in half.
 */
export function parseMetadata(block: string): IcyMetadata {
  const field = (name: string): string | null => {
    const start = block.indexOf(`${name}='`);
    if (start === -1) return null;
    const from = start + name.length + 2;
    const terminated = block.indexOf("';", from);
    const end = terminated === -1 ? block.indexOf("'", from) : terminated;
    return cleanText(block.slice(from, end === -1 ? undefined : end));
  };
  return { streamTitle: field("StreamTitle"), streamUrl: field("StreamUrl") };
}

/** Station-level facts from the response headers. Same untrusted text, same treatment. */
export function parseIcyHeaders(get: (name: string) => string | null): {
  name: string | null; genre: string | null; description: string | null; metaInt: number | null;
} {
  return {
    name: cleanText(get("icy-name")),
    genre: cleanText(get("icy-genre")),
    description: cleanText(get("icy-description")),
    metaInt: parseMetaInt(get("icy-metaint")),
  };
}

/**
 * Splits an ICY byte stream into audio and metadata.
 *
 * Stateful because blocks straddle whatever chunk sizes the socket happens to deliver -- the
 * length byte routinely lands at the end of one chunk and its contents at the start of the
 * next. Feed it everything that arrives, in order.
 */
export function createIcyReader(metaInt: number, onMetadata: (m: IcyMetadata) => void) {
  let untilMeta = metaInt;
  /** null while reading audio; otherwise how many bytes of the current block are still to come. */
  let metaRemaining: number | null = null;
  let metaBuffer: Buffer[] = [];
  /** Set when the block's length byte has not arrived yet. */
  let awaitingLength = false;

  return {
    /** Returns the audio bytes from this chunk, metadata having been lifted out of it. */
    push(chunk: Buffer): Buffer {
      const audio: Buffer[] = [];
      let at = 0;

      // Three states, tested in the order they occur: the length byte, then the block it
      // describes, then audio again. Ordered this way so each branch narrows the one below it.
      while (at < chunk.length) {
        if (awaitingLength) {
          const length = chunk[at]! * 16;
          at += 1;
          awaitingLength = false;
          untilMeta = metaInt;
          // A zero-length block means "nothing has changed", which is most of them.
          if (length === 0) continue;
          metaRemaining = length;
          metaBuffer = [];
          continue;
        }

        if (metaRemaining !== null) {
          const take = Math.min(metaRemaining, chunk.length - at);
          metaBuffer.push(chunk.subarray(at, at + take));
          at += take;
          metaRemaining -= take;
          if (metaRemaining === 0) {
            const text = Buffer.concat(metaBuffer).toString("utf8").replace(/\0+$/, "");
            metaBuffer = [];
            metaRemaining = null;
            const parsed = parseMetadata(text);
            if (parsed.streamTitle !== null || parsed.streamUrl !== null) onMetadata(parsed);
          }
          continue;
        }

        const take = Math.min(untilMeta, chunk.length - at);
        audio.push(chunk.subarray(at, at + take));
        at += take;
        untilMeta -= take;
        if (untilMeta === 0) awaitingLength = true;
      }

      return audio.length === 1 ? audio[0]! : Buffer.concat(audio);
    },
  };
}

/**
 * What a station means by its StreamTitle.
 *
 * There is no standard here, only conventions, and the difference matters more than it looks:
 *
 *  - Most stations send `Artist - Title`.
 *  - Some send a tilde-delimited record instead. Virgin Radio's, observed live, is
 *    `title~artist~~year~~duration~startedAt~now~station~elapsed~uuid` -- and two of those
 *    fields tick every thirty seconds, so the raw string is never equal to itself for long.
 *    Storing it whole produced three rows for one play of one song.
 *  - Some send a bare title and nothing else.
 *
 * Splitting the volatile parts off is what makes "is this still the same song?" answerable.
 */
export function parseStreamTitle(raw: string): { title: string; artist: string | null } | null {
  const parsed = splitStreamTitle(raw);
  // "_" between songs (Virgin, 2026-10-29) is no title: nothing a person could read
  return parsed && READABLE.test(parsed.title)
    ? { title: parsed.title, artist: parsed.artist && READABLE.test(parsed.artist) ? parsed.artist : null }
    : null;
}

const READABLE = /[\p{L}\p{N}]/u;

/**
 * The title the player shows for a StreamTitle: "song — artist", the bare title, or null when
 * there is nothing to read, so the station's own name shows rather than "_" or the last song.
 */
export function nowPlayingText(raw: string): string | null {
  const parsed = parseStreamTitle(raw);
  if (parsed === null) return null;
  return parsed.artist === null ? parsed.title : `${parsed.title} — ${parsed.artist}`;
}

function splitStreamTitle(raw: string): { title: string; artist: string | null } | null {
  const cleaned = cleanText(raw);
  if (cleaned === null) return null;

  // The tilde form. Three fields or more, because a title legitimately containing one tilde
  // is far likelier than a station inventing a two-field record.
  if (cleaned.includes("~")) {
    const fields = cleaned.split("~");
    if (fields.length >= 3) {
      const title = cleanText(fields[0]);
      if (title !== null) return { title, artist: cleanText(fields[1]) };
    }
  }

  // "Artist - Title", split at the first separator so "What's Going On - Live" survives
  // intact as the title rather than being truncated at the second one.
  const dash = cleaned.indexOf(" - ");
  if (dash > 0) {
    const artist = cleanText(cleaned.slice(0, dash));
    const title = cleanText(cleaned.slice(dash + 3));
    if (title !== null) return { title, artist };
  }

  return { title: cleaned, artist: null };
}
