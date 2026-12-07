import type { CatalogAlbum } from "../catalog/store.js";
import { normaliseTitle } from "../catalog/workId.js";
import { autoLookup } from "./naming.js";
import type { LookupQuery } from "./types.js";

/** Track counts summed per multi-disc set, keyed by the set's automatic artist and title. */
export type DiscTotals = Map<string, number>;

const setKey = (artist: string, title: string): string => `${normaliseTitle(artist)}\u0000${normaliseTitle(title)}`;

/** Built once per run: a library of a few hundred albums, not worth a query per album. */
export function discTotals(all: CatalogAlbum[]): DiscTotals {
  const totals: DiscTotals = new Map();
  for (const a of all) {
    if (a.missingSince !== null) continue;
    const k = autoLookup(a);
    if (k.disc === null) continue;
    const key = setKey(k.artist, k.title);
    totals.set(key, (totals.get(key) ?? 0) + a.trackCount);
  }
  return totals;
}

export interface ResolvedLookup extends LookupQuery {
  /** Which fields came from the tags rather than a person's override. */
  auto: { artist: boolean; title: boolean; disc: boolean };
  /** "<artist> — <title>[, disc N]": recorded with a replacement, shown in review. */
  matchedAs: string;
}

/**
 * What to search for this album: the person's override where there is one, field by field,
 * otherwise the name worked out from the tags. The album itself is never renamed.
 */
export function resolveLookup(album: CatalogAlbum, totals: DiscTotals): ResolvedLookup {
  const auto = autoLookup(album);
  const artist = album.artLookupArtist ?? auto.artist;
  const title = album.artLookupTitle ?? auto.title;
  const disc = album.artLookupDisc ?? auto.disc;
  const releaseTrackCount = disc !== null ? totals.get(setKey(auto.artist, auto.title)) ?? null : null;
  return {
    artist, album: title, year: album.year, trackCount: album.trackCount, mbid: album.mbid ?? null,
    disc, releaseTrackCount,
    auto: { artist: album.artLookupArtist == null, title: album.artLookupTitle == null, disc: album.artLookupDisc == null },
    matchedAs: `${artist} — ${title}${disc !== null ? `, disc ${disc}` : ""}`,
  };
}
