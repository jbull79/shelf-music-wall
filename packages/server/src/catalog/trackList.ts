import { CONFIDENT, type TrackListEntry } from "../artprovider/musicbrainz.js";
import type { ArtCandidate, LookupQuery } from "../artprovider/types.js";
import { isIpodCopy, type KindTrack } from "./libraryKinds.js";
import { normaliseTitle } from "./workId.js";

export type ListEntry = TrackListEntry;
/** Each song's place; and its title, for an iPod's untitled song named by its length. */
export type Placement = Map<string, { disc: number; track: number; title?: string }>;

/** An iPod's song and its release song differ in length by this much at most. */
const NEAR_S = 3;
/** The next release song must be this much further off, or the length cannot tell them apart. */
const CLEAR_S = 2;
/** Releases tried, best first: each is one request to MusicBrainz, at one a second. */
const MAX_RELEASES = 5;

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
  const ipod = tracks.filter(isIpodCopy);
  for (const t of tracks) {
    if (ipod.includes(t)) continue;
    const at = byTitle.get(normaliseTitle(t.title)) ?? [];
    if (at.length !== 1 || used.has(at[0]!)) return null;
    used.add(at[0]!);
    out.set(t.upstreamId, { disc: at[0]!.disc, track: at[0]!.position });
  }
  // An iPod's untitled songs (2026-12-09): matched to the release songs no named song took, all
  // together by length (in length order, skipping any the album lacks). Only when every one is
  // near its song, and no other way is nearly as good -- two of a like length could swap.
  const free = list.filter((e) => !used.has(e) && e.lengthS !== undefined);
  const matched = matchByLength(ipod, free);
  if (matched === null) return null;
  for (const [t, e] of matched) out.set(t.upstreamId, { disc: e.disc, track: e.position, title: e.title });
  return out;
}

/**
 * Songs to release songs by length: the cheapest match in length order (in one dimension the
 * best match keeps the order), each within NEAR_S. Nothing when a song has no length, when
 * swapping two songs, or moving one to a release song left over, costs less than CLEAR_S more.
 */
function matchByLength(songs: readonly KindTrack[], entries: readonly ListEntry[]): [KindTrack, ListEntry][] | null {
  if (songs.length === 0) return [];
  if (songs.some((t) => t.durationS === undefined) || entries.length < songs.length) return null;
  const a = [...songs].sort((x, y) => x.durationS! - y.durationS!);
  const b = [...entries].sort((x, y) => x.lengthS! - y.lengthS!);
  const gap = (t: KindTrack, e: ListEntry): number => Math.abs(t.durationS! - e.lengthS!);
  const n = a.length, m = b.length;
  // cost[i][j]: the first i songs matched within the first j release songs
  const cost = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(Infinity));
  for (let j = 0; j <= m; j++) cost[0]![j] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = i; j <= m; j++) cost[i]![j] = Math.min(cost[i]![j - 1]!, cost[i - 1]![j - 1]! + gap(a[i - 1]!, b[j - 1]!));
  }
  const pairs: [KindTrack, ListEntry][] = [];
  for (let i = n, j = m; i > 0; j--) {
    if (cost[i]![j] === cost[i - 1]![j - 1]! + gap(a[i - 1]!, b[j - 1]!)) { pairs.push([a[i - 1]!, b[j - 1]!]); i--; }
  }
  if (pairs.some(([t, e]) => gap(t, e) > NEAR_S)) return null;
  const taken = new Set(pairs.map(([, e]) => e));
  const spare = b.filter((e) => !taken.has(e));
  for (const [t, e] of pairs) {
    if (spare.some((x) => gap(t, x) - gap(t, e) < CLEAR_S)) return null;
    for (const [u, f] of pairs) {
      if (u === t) continue;
      if (gap(t, f) + gap(u, e) - (gap(t, e) + gap(u, f)) < CLEAR_S) return null;
    }
  }
  return pairs;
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
    // each release it is sure of, best first: editions differ (Autobahn's 22-minute title track,
    // a remaster's bonus songs), and the first whose songs match ours places them
    const sure = (await mb.findCandidates({ artist: album.albumArtist, album: album.title, trackCount: album.trackCount }))
      .filter((c) => c.score >= CONFIDENT).slice(0, MAX_RELEASES);
    if (sure.length === 0) return { unsure: "no release it was sure of" };
    for (const c of sure) {
      const placed = placeByTrackList(tracks, await mb.trackList(c.id));
      if (placed) return { placed };
    }
    return { unsure: "the release's songs don't match ours" };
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
