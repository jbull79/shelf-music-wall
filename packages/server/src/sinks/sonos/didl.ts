/**
 * DIDL-Lite metadata for a track handed to a Sonos.
 *
 * **This is not optional and that is the whole reason this file exists.** A Sonos does not probe
 * the Content-Type of a URL you give it. Handed a bare `http://…/api/stream/<workId>` — which has
 * no file extension to infer from — it refuses the URI outright with UPnP `errorCode=714`,
 * "Illegal MIME-type", before it ever fetches a byte. Proved against a Sonos One on 2026-09-04:
 * identical request, metadata absent = 714, metadata present = playing.
 *
 * The `duration` attribute matters for a subtler reason: without it the speaker reports
 * `TrackDuration 0:00:00`, shows no track length and cannot scrub. Also observed.
 */

export interface DidlTrack {
  title: string;
  artist: string;
  album: string;
  /** Null for a live stream, which has no length and gets no duration attribute. */
  durationS: number | null;
  /** The absolute URL the speaker will fetch. Must be reachable *from the speaker*. */
  url: string;
  /** The real type of what that URL serves. Never guess it: a mixed library serves both. */
  mimeType: string;
}

/** `H:MM:SS`, which is the only duration format the UPnP AV spec accepts. */
export function upnpDuration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** XML text escaping. The values are album and track titles, so apostrophes and ampersands are
 *  the normal case, not the exotic one. */
export function xml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * The DIDL-Lite document for one track. Returned unescaped: the SOAP layer escapes it again when
 * it embeds it in `CurrentURIMetaData`, which is correct and is why this must not pre-escape it.
 */
export function buildDidl(track: DidlTrack): string {
  const duration = track.durationS === null ? "" : ` duration="${upnpDuration(track.durationS)}"`;
  const protocolInfo = `http-get:*:${track.mimeType}:*`;
  return (
    '<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/"'
    + ' xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"'
    + ' xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">'
    + '<item id="shelf" parentID="-1" restricted="1">'
    + `<dc:title>${xml(track.title)}</dc:title>`
    + `<dc:creator>${xml(track.artist)}</dc:creator>`
    + `<upnp:artist>${xml(track.artist)}</upnp:artist>`
    + `<upnp:album>${xml(track.album)}</upnp:album>`
    + "<upnp:class>object.item.audioItem.musicTrack</upnp:class>"
    + `<res protocolInfo="${xml(protocolInfo)}"${duration}>${xml(track.url)}</res>`
    + "</item></DIDL-Lite>"
  );
}
