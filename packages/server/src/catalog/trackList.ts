import { CONFIDENT, type TrackListEntry } from "../artprovider/musicbrainz.js";
import type { ArtCandidate, LookupQuery } from "../artprovider/types.js";
import type { KindTrack } from "./libraryKinds.js";
import { normaliseTitle } from "./workId.js";

export type ListEntry = TrackListEntry;
export type Placement = Map<string, { disc: number; track: number }>;

/**
 * Each song's disc and number by a release's track list, matched by title as the catalogue
 * matches titles. Nothing unless every song lands on exactly one entry and no entry takes two:
 * a fix acts only when it is sure (spec 2026-10-23).
 */
export function placeByTrackList(tracks: readonly KindTrack[], list: readonly ListEntry[]): Placement | null {
  const byTitle = new Map<string, ListEntry[]>();
  for (const e of list) { const k = normaliseTitle(e.title); byTitle.set(k, [...(byTitle.get(k) ?? []), e]); }
  const out: Placement = new Map();
  const used = new Set<ListEntry>();
  for (const t of tracks) {
    const at = byTitle.get(normaliseTitle(t.title)) ?? [];
    if (at.length !== 1 || used.has(at[0]!)) return null;
    used.add(at[0]!);
    out.set(t.upstreamId, { disc: at[0]!.disc, track: at[0]!.position });
  }
  return out;
}

/** What placing needs of MusicBrainz: its search, and a release's track list. */
export interface TrackLists {
  findCandidates(q: LookupQuery): Promise<ArtCandidate[]>;
  trackList(releaseId: string): Promise<ListEntry[]>;
}

/**
 * Looks the album up, and places its songs by the one release the lookup is sure of. MusicBrainz
 * only: Apple's search reports no disc layout without a request per song (ruling, 2026-10-23).
 */
export async function findPlacement(
  mb: TrackLists, album: { albumArtist: string; title: string; trackCount: number }, tracks: readonly KindTrack[],
): Promise<{ placed: Placement } | { unsure: string }> {
  try {
    const best = (await mb.findCandidates({ artist: album.albumArtist, album: album.title, trackCount: album.trackCount }))[0];
    if (!best || best.score < CONFIDENT) return { unsure: "no release it was sure of" };
    const placed = placeByTrackList(tracks, await mb.trackList(best.id));
    return placed ? { placed } : { unsure: "the release's songs don't match ours" };
  } catch (e) {
    return { unsure: `couldn't reach MusicBrainz (${e instanceof Error ? e.message : String(e)})` };
  }
}

/** The song titles of the one release the lookup is sure an album is ("Song on the wrong album?"). */
export async function findReleaseTitles(
  mb: TrackLists, album: { albumArtist: string; title: string; trackCount: number },
): Promise<{ titles: string[] } | { unsure: string }> {
  try {
    const best = (await mb.findCandidates({ artist: album.albumArtist, album: album.title, ...(album.trackCount > 0 ? { trackCount: album.trackCount } : {}) }))[0];
    if (!best || best.score < CONFIDENT) return { unsure: "no release it was sure of" };
    return { titles: (await mb.trackList(best.id)).map((e) => e.title) };
  } catch (e) {
    return { unsure: `couldn't reach MusicBrainz (${e instanceof Error ? e.message : String(e)})` };
  }
}
