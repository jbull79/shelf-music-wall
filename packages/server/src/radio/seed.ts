import type { Station } from "../radioprovider/types.js";
import type { createStations } from "./stations.js";

/**
 * Default stations seeded onto a brand-new, empty shelf.
 *
 * A finished wall ships with no library, so without this the very first boot is silent. The
 * national BBC stations fill that: they are lightweight (no scan, no files) and, since the RMS
 * metadata work, they show live now-playing, per-track artwork and a schedule -- a full, moving
 * tile rather than a bare name. RMS keys on the `bbc_*` service id embedded in the bearer URL,
 * so the now-playing/art/schedule keep working even if a stream URL below is later refreshed.
 *
 * Kept under the `radiobrowser` provider with the directory's own UUID refs, so if a listener
 * later adds one of these from the directory, `keep()` dedupes it rather than doubling the spine.
 *
 * The bearer URLs are BBC HLS manifests, captured from a working install. These are NOT stable
 * identities -- BBC rotates the pool ids -- so a URL here can eventually 404. That only affects
 * *playback* of a seeded station (which a listener can delete and re-add from the directory to
 * refresh); the RMS metadata is unaffected, and this is why nothing keys on the URL.
 */
export const DEFAULT_STATIONS: readonly Station[] = [
  {
    ref: "fdbdc2b0-c184-437b-8643-9a5bfa45c253", name: "BBC Radio 1",
    genre: null, tags: [], homepage: "https://www.bbc.co.uk/radio1",
    countryCode: "GB", language: "english", region: null, logoUrl: null, available: true,
    bearers: [{ kind: "ip", url: "http://a.files.bbci.co.uk/ms6/live/3441A116-B12E-4D2F-ACA8-C1984642FA4B/audio/simulcast/hls/nonuk/pc_hd_abr_v2/ak/bbc_radio_one.m3u8", codec: "AAC+", bitrate: 101000 }],
  },
  {
    ref: "3606ef8c-cd58-4440-8c47-dbf1e0cacdac", name: "BBC Radio 2",
    genre: "adult contemporary", tags: ["adult contemporary"], homepage: "https://www.bbc.co.uk/radio2",
    countryCode: "GB", language: "english", region: null, logoUrl: null, available: true,
    bearers: [{ kind: "ip", url: "http://as-hls-ww-live.akamaized.net/pool_74208725/live/ww/bbc_radio_two/bbc_radio_two.isml/bbc_radio_two-audio%3d128000.norewind.m3u8", codec: null, bitrate: null }],
  },
  {
    ref: "03e68f6d-1ca3-459f-891a-c55d84711646", name: "BBC Radio 3",
    genre: "classical", tags: ["classical"], homepage: "https://www.bbc.co.uk/radio3",
    countryCode: "GB", language: "english", region: null, logoUrl: null, available: true,
    bearers: [{ kind: "ip", url: "http://as-hls-ww-live.akamaized.net/pool_23461179/live/ww/bbc_radio_three/bbc_radio_three.isml/bbc_radio_three-audio%3d128000.norewind.m3u8", codec: null, bitrate: null }],
  },
  {
    ref: "ccd9d009-b369-4451-9ebb-a2138bed734f", name: "BBC Radio 4 Extra",
    genre: "comedy", tags: ["comedy", "drama", "entertainment"], homepage: "https://www.bbc.co.uk/radio4extra",
    countryCode: "GB", language: "english", region: null, logoUrl: null, available: true,
    bearers: [{ kind: "ip", url: "http://as-hls-ww-live.akamaized.net/pool_26173715/live/ww/bbc_radio_four_extra/bbc_radio_four_extra.isml/bbc_radio_four_extra-audio%3d128000.norewind.m3u8", codec: null, bitrate: null }],
  },
  {
    ref: "eec6dc9b-79de-4609-8c6d-88f2bfeb8110", name: "BBC Radio 6 Music",
    genre: "alternative", tags: ["alternative"], homepage: "https://www.bbc.co.uk/6music",
    countryCode: "GB", language: "english", region: null, logoUrl: null, available: true,
    bearers: [{ kind: "ip", url: "http://as-hls-ww-live.akamaized.net/pool_81827798/live/ww/bbc_6music/bbc_6music.isml/bbc_6music-audio%3d128000.norewind.m3u8", codec: null, bitrate: null }],
  },
];

/**
 * Seeds the default stations, but only onto a genuinely empty shelf -- so it never fights a
 * listener who has curated their own list or deliberately removed one of these. Idempotent:
 * keeping is deduped on (provider, ref), so even a mis-fire cannot double a spine. Returns how
 * many were newly seeded.
 */
export function seedDefaultStations(
  stations: ReturnType<typeof createStations>,
  defaults: readonly Station[] = DEFAULT_STATIONS,
): number {
  if (stations.list().length > 0) return 0;
  let seeded = 0;
  for (const s of defaults) {
    stations.keep("radiobrowser", s, { ref: s.ref });
    seeded += 1;
  }
  return seeded;
}
