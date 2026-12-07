import { assertPublicHost, guardedFetch } from "../net/outbound.js";

/**
 * Fetching a station's logo, once, on this side.
 *
 * Radio Browser reports a `favicon` URL for many stations. Pointing an `<img>` at it would
 * have meant every station operator seeing this house's IP address every time the shelf drew
 * -- a tracking beacon per spine on a device that sits on a wall all day. So the server
 * fetches it, hands it to the same art cache that renders album sleeves, and serves it back
 * from our own routes. Nothing on the page ever talks to a station's server.
 *
 * The bytes are a stranger's file: the content type is checked here, and sharp re-encodes the
 * pixels downstream, so a mislabelled or malformed image cannot reach the disk cache as-is.
 */

/**
 * Below this a logo is a favicon, not artwork.
 *
 * The cover is drawn at 600px, so anything smaller is soft -- but a soft logo still says which
 * station this is, where a coloured rectangle does not, and `withoutEnlargement` means we are
 * never inventing pixels. The floor is set where an image stops being recognisable at spine
 * size rather than where it starts being crisp; expect a good share of stations to fall below
 * it and keep their drawn spine.
 */
export const MIN_LOGO_PX = 144;

/** Big enough to hold any sane logo, small enough that a hostile URL cannot fill the disk. */
const MAX_BYTES = 4 * 1024 * 1024;

export interface FetchedLogo {
  image: Buffer;
  contentType: string;
}

/**
 * Returns the logo bytes, or null for every ordinary reason a station has no usable one --
 * no URL, a dead link, an HTML error page served with a 200, a file that is not an image.
 * None of those is a failure worth surfacing: the shelf simply draws its own spine.
 */
export async function fetchStationLogo(
  url: string | null,
  opts: { fetchImpl?: typeof fetch; assertHost?: (u: string) => Promise<void> } = {},
): Promise<FetchedLogo | null> {
  if (url === null || url === "") return null;
  const doFetch = opts.fetchImpl ?? fetch;
  const assertHost = opts.assertHost ?? assertPublicHost;

  // Same rule as the stream: a URL a person supplied is not a licence to make this server fetch
  // things on the LAN it happens to sit on -- and guardedFetch re-checks each redirect hop, so a
  // 302 to a private address cannot smuggle one past the check.
  try {
    const res = await guardedFetch(url, {
      headers: { "user-agent": "Shelf/0.2", accept: "image/*" },
    }, { doFetch, assertHost });
    if (!res.ok) return null;

    const contentType = res.headers.get("content-type") ?? "";
    // Stations frequently list a page that no longer exists, and the host answers 200 with
    // HTML. That is not a logo and must not reach sharp.
    if (!contentType.startsWith("image/")) return null;

    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > MAX_BYTES) return null;

    const image = Buffer.from(await res.arrayBuffer());
    // Checked again after reading: content-length is a claim, not a guarantee.
    if (image.length === 0 || image.length > MAX_BYTES) return null;
    return { image, contentType };
  } catch {
    return null;
  }
}

/** The art cache's key for a station. See migration 011 for why it is not `station:<id>`. */
export const stationArtId = (stationId: number): string => `st:${stationId}`;
