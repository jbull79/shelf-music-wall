/**
 * Playlist files that stand in front of a stream.
 *
 * Radio Browser's `url_resolved` has usually already followed these, which is most of the
 * reason to use that directory at all. Usually is not always: when it is empty we fall back to
 * the raw `url`, and that is routinely a `.pls` or `.m3u` — a few lines of text naming the real
 * stream. Handed to an `<audio>` element it is not audio, and the station fails silently.
 *
 * So the proxy resolves it, once, on this side. Only there: the proxy is already the thing that
 * makes the outbound connection, and doing it anywhere else would mean a second one.
 */

/** A manifest, not a playlist: segmented formats a browser assembles for itself. */
export function isManifest(url: string): boolean {
  return /\.(m3u8|mpd)(\?|$)/i.test(url);
}

/**
 * HLS and DASH are told apart from an ordinary playlist by their contents, not their name.
 *
 * A `.m3u` extension says nothing reliable — plenty of HLS is served under it, and plenty of
 * simple playlists are served as `.m3u8`. `#EXT-X-` tags only appear in HLS.
 */
export function isHlsBody(body: string): boolean {
  return body.includes("#EXT-X-");
}

const PLAYLIST_TYPES = [
  "audio/x-scpls", "application/pls+xml", "audio/x-mpegurl",
  "application/x-mpegurl", "audio/mpegurl", "video/x-ms-asf", "application/xspf+xml",
];

const mimeOf = (contentType: string): string => contentType.split(";")[0]!.trim().toLowerCase();

/**
 * A content type that names a playlist.
 *
 * Worth its own function because two of them -- `audio/x-scpls` and `audio/x-mpegurl` -- begin
 * with `audio/`, so anything deciding "is this audio?" by prefix gets them wrong. That is
 * exactly what happened: the proxy streamed a `.pls` as though it were sound.
 */
export function isPlaylistType(contentType: string): boolean {
  return PLAYLIST_TYPES.includes(mimeOf(contentType));
}

/** Whether what came back is a list of streams rather than a stream. */
export function looksLikePlaylist(contentType: string, body: string): boolean {
  const type = mimeOf(contentType);
  if (PLAYLIST_TYPES.includes(type)) return !isHlsBody(body);
  // Some hosts serve a playlist as text/plain, or with no type at all.
  if (type === "" || type.startsWith("text/")) {
    return (/^\s*(\[playlist\]|#EXTM3U|<asx)/i.test(body) || /^\s*https?:\/\//im.test(body))
      && !isHlsBody(body);
  }
  return false;
}

/**
 * The first stream URL a playlist names, or null.
 *
 * First rather than best: these files list mirrors of the same stream, in the order the
 * broadcaster wants them tried, and second-guessing that ordering is not our business.
 */
export function firstStreamUrl(body: string): string | null {
  // PLS: File1=http://…
  const pls = /^\s*File\d*\s*=\s*(\S+)\s*$/im.exec(body);
  if (pls) return httpOnly(pls[1]!);

  // ASX: <ref href="http://…" />
  const asx = /<ref\s+href\s*=\s*["']([^"']+)["']/i.exec(body);
  if (asx) return httpOnly(asx[1]!);

  // XSPF: <location>http://…</location>
  const xspf = /<location>\s*([^<\s]+)\s*<\/location>/i.exec(body);
  if (xspf) return httpOnly(xspf[1]!);

  // Plain M3U: the first line that is a URL rather than a comment.
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const url = httpOnly(trimmed);
    if (url !== null) return url;
  }
  return null;
}

/** Same rule as everywhere else: a stream we would play is http or https, and nothing else. */
function httpOnly(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}
