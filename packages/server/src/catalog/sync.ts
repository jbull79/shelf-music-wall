import type { LibraryProvider, UpstreamAlbum, UpstreamTrack } from "../library/types.js";
import type { createCatalogStore } from "./store.js";
import { normaliseTitle } from "./workId.js";
import { sourceForPath } from "../player/musicConnection.js";
import { fileUnderRule, filedIds, namesArtist, VARIOUS_ARTISTS, type Filing } from "./albumMerges.js";

export interface SyncResult {
  albums: number; tracks: number; markedMissing: number; skipped: boolean;
  /** True when this run observed too little of the library to trust as a deletion signal. */
  declined: boolean;
  declinedReason?: string;
  /** Every track this run produced: the library check's word for which copy is real. */
  seenTracks: Set<string>;
  /**
   * Songs tagged onto an artist's album under a ruled title that do not name that artist, filed
   * under the rule instead: the library check's "Song on the wrong album?" (2026-10-24).
   */
  strays?: Stray[];
}

/** A song tagged as on an artist's album that another act sings. */
export interface Stray { upstreamId: string; albumArtist: string; album: string; artist: string; title: string; path: string | null }

/**
 * A sync that comes back with far fewer albums than the mirror already holds is
 * treated as a Navidrome rescan in progress (or a broken/empty upstream response),
 * never as a mass deletion. 0.5 is chosen so that a realistic single deletion — one
 * album gone from a library of any meaningful size — still clears it comfortably
 * (e.g. 9/10 = 0.9, 99/100 = 0.99), while a scan that returns less than half of what
 * we already mirrored is far more likely to be a partially-built index than a library
 * that lost more than half its albums between two five-minute cycles. Overridable
 * through the options object so tests can drive the boundary without a huge fixture.
 */
export const DEFAULT_MIN_OBSERVED_FRACTION = 0.5;

/**
 * Mirrors upstream into our catalog. Missing detection runs only against sources the
 * caller says are connected — and not at all if none are, because an unreachable
 * source must never be read as deleted content. It also refuses to run at all when
 * this run's observed album count looks suspiciously small next to what the mirror
 * already holds — see DEFAULT_MIN_OBSERVED_FRACTION — because an empty or partial
 * upstream scan is not the same thing as deleted albums.
 */
export async function runSync(deps: {
  store: ReturnType<typeof createCatalogStore>;
  library: LibraryProvider;
  /**
   * The source a song is filed under when no source folder holds its path (or it has none).
   * Deliberately separate from connectedSourceIds: that array decides what is *eligible to be
   * expired*, not who owns the rows being written. Conflating the two (e.g. always using
   * connectedSourceIds[0]) means the day a second source is connected, every album synced here
   * silently flips to whichever source happens to sort first.
   */
  sourceId: number;
  /**
   * Every source's folder. Each song is filed under the one whose folder holds its file, the
   * nearest winning, and an album under the source most of its songs are on. Filing everything
   * under the local source (shelf until 2026-10-26: /music holds the share's /music/nas/2)
   * left a dropped share's albums eligible to be marked missing while /music still answered,
   * and never greyed.
   */
  sources?: readonly { id: number; path: string }[];
  connectedSourceIds: number[];
  onAlbum?: (workId: string, coverArtId: string | null) => void;
  minObservedFraction?: number;
  /**
   * Confirmed album-merge rules, normalised title -> the artist to file it under.
   *
   * Applied here rather than after the fact because this is where work_ids are decided. A
   * merge performed by rewriting rows would be undone by the very next sync, which recomputes
   * the fragment ids from the same unchanged tags and recreates every spine it removed.
   */
  mergeRules?: ReadonlyMap<string, string>;
  /**
   * The Shelf's own corrections (catalog/corrections.ts), applied to each album as it is read,
   * before any id is worked out: the ids follow the corrected values, and a resync never undoes
   * a Library check fix.
   */
  corrections?: { apply(up: UpstreamAlbum, tracks: readonly UpstreamTrack[]): { up: UpstreamAlbum; tracks: UpstreamTrack[] } };
  /** Songs a person (through the library check) confirmed are on their album, guest tracks the
   *  credit does not show: never split off as strays. */
  albumMembers?: ReadonlySet<string>;
}): Promise<SyncResult> {
  const { store, library, sourceId, connectedSourceIds, onAlbum } = deps;
  const minObservedFraction = deps.minObservedFraction ?? DEFAULT_MIN_OBSERVED_FRACTION;

  if (connectedSourceIds.length === 0) {
    return { albums: 0, tracks: 0, markedMissing: 0, skipped: true, declined: false, seenTracks: new Set() };
  }

  // Baseline taken before this run touches anything: how many albums on connected
  // sources the mirror currently believes are present. This is what "far fewer albums
  // than the mirror already holds" is measured against.
  const priorActiveCount = store.listAlbums()
    .filter((a) => a.missingSince === null && a.sourceId !== null && connectedSourceIds.includes(a.sourceId))
    .length;

  const seen = new Set<string>();
  const seenTracks = new Set<string>();
  const seenFiles = new Set<string>();
  let albums = 0;
  let tracks = 0;

  const mergeRules = deps.mergeRules ?? new Map<string, string>();
  const sourceOf = (path: string | null): number =>
    (path !== null && deps.sources ? sourceForPath(deps.sources, path)?.id : undefined) ?? sourceId;

  type Upstream = { up: UpstreamAlbum; upTracks: UpstreamTrack[] };
  const file = ({ up, upTracks }: Upstream, filing: Filing): void => {
    const albumArtist = filing?.albumArtist ?? up.albumArtist;
    const mbid = filing ? filing.mbid : up.mbid;

    const aId = filedIds.album(filing, up);

    const trackRows = upTracks.map((t) => ({
      // Track ids take the album artist too, so a rule that redirected only the album would
      // leave every track derived from the artist the merge exists to discard.
      workId: filedIds.track(filing, up, t),
      albumWorkId: aId, title: t.title, artist: t.artist, disc: t.disc, track: t.track,
      durationS: t.durationS, upstreamId: t.upstreamId, missingSince: null,
      mbid: t.mbid, path: t.path, format: t.format,
      samplerate: t.samplerate, bitDepth: t.bitDepth, bitRate: t.bitRate ?? null, sourceId: sourceOf(t.path),
    }));
    // the source most of its songs are on (the first to get there on a tie)
    const counts = new Map<number, number>();
    for (const t of trackRows) counts.set(t.sourceId, (counts.get(t.sourceId) ?? 0) + 1);
    let albumSourceId = sourceId; let most = 0;
    for (const [id, n] of counts) if (n > most) { albumSourceId = id; most = n; }

    // Subsonic's album list has no disc count of its own; the highest disc number
    // actually seen among this album's tracks is the only place that number lives.
    const discCount = trackRows.reduce((max, t) => Math.max(max, t.disc), 1);

    // One commit per album, not one per row: the album and every one of its tracks
    // land in a single transaction rather than each upsert implicitly committing on
    // its own — ~900 commits per cycle today, ~110k at 10k albums, otherwise.
    store.upsertAlbumWithTracks(
      {
        workId: aId, albumArtist, title: up.title, year: up.year,
        trackCount: up.trackCount, durationS: up.durationS, upstreamId: up.upstreamId,
        artHash: null, sourceId: albumSourceId, missingSince: null, mbid, discCount,
        genre: up.genre ?? null, addedAt: up.addedAt ?? null,
      },
      trackRows,
    );
    albums++;
    tracks += trackRows.length;
    seen.add(aId);

    for (const t of trackRows) { seenTracks.add(t.workId); seenFiles.add(t.upstreamId); }

    onAlbum?.(aId, up.coverArtId);
  };

  // Pieces of a title a rule names wait for the end, when every piece of it is known: the rule
  // is decided over all of that title's albums at once (fileUnderRule).
  const ruled = new Map<string, Upstream[]>();
  for await (const listed of library.listAlbums()) {
    const { tracks: read } = await library.getAlbum(listed.upstreamId);
    const { up, tracks: upTracks } = deps.corrections ? deps.corrections.apply(listed, read) : { up: listed, tracks: read };
    const key = normaliseTitle(up.title);
    if (mergeRules.has(key)) ruled.set(key, [...(ruled.get(key) ?? []), { up, upTracks }]);
    else file({ up, upTracks }, null);
  }
  const strays: Stray[] = [];
  for (const [key, all] of ruled) {
    // Each song is checked: one tagged onto an artist's album that another act sings is not the
    // album's (the owner, 2026-10-24: "check each song ... and keep the rule of the artist singing the
    // whole album"). It goes where the title's rule sends it, and the album is judged without it.
    const pieces: Upstream[] = [];
    for (const p of all) {
      const own = p.up.albumArtist.trim();
      const real = own !== "" && normaliseTitle(own) !== normaliseTitle(VARIOUS_ARTISTS);
      const away = real
        ? p.upTracks.filter((t) => !namesArtist(own, t.artist) && !deps.albumMembers?.has(t.upstreamId))
        : [];
      const kept = p.upTracks.filter((t) => !away.includes(t));
      if (kept.length > 0) pieces.push({ up: p.up, upTracks: kept });
      if (away.length > 0) {
        file({ up: p.up, upTracks: away }, { albumArtist: mergeRules.get(key)!, mbid: null });
        for (const t of away) strays.push({ upstreamId: t.upstreamId, albumArtist: own, album: p.up.title, artist: t.artist, title: t.title, path: t.path });
      }
    }
    // Decided per album, not per piece: the pieces that share an id with no rule are one row in
    // the catalogue and one album in Merges, which is what confirm() decided on. A rule replaces
    // the album artist before any id is computed, and drops the release MBID with it: a fragment
    // carrying its own MBID would otherwise keep an `mb:` id and refuse to join the others, and
    // a person saying "these are one album" outranks a release id the tagger happened to write.
    // Not onto another artist's whole album, though: the rule is stored by title, and Queen's
    // own Platinum Collection is not a piece of the loose songs that share its name.
    const piecesOf = new Map<string, Upstream[]>();
    for (const p of pieces) {
      const id = filedIds.album(null, p.up);
      piecesOf.set(id, [...(piecesOf.get(id) ?? []), p]);
    }
    const asAlbums = [...piecesOf.values()];
    const filings = fileUnderRule(mergeRules.get(key)!, asAlbums.map((ps) => {
      // the catalogue row keeps the spelling of the last piece upserted into it
      const { up } = ps[ps.length - 1]!;
      // a song confirmed to be on this album (a guest track the credit does not show) counts as
      // the album artist's when the album is judged
      const tracks = ps.flatMap((p) => p.upTracks.map((t) => (deps.albumMembers?.has(t.upstreamId) ? { ...t, artist: up.albumArtist } : t)));
      return { albumArtist: up.albumArtist, title: up.title, mbid: up.mbid ?? null, tracks };
    }));
    asAlbums.forEach((ps, i) => { for (const p of ps) file(p, filings[i] ?? null); });
  }

  // Deterministic gate, checked before the heuristics below. Navidrome's boot rescan reports
  // a partial library while it runs -- 2500 of ~3400 on shelf, 73%, which sails past the
  // fraction guard -- and marking the not-yet-scanned remainder missing is the exact bug this
  // closes. scanStatus is optional and may throw; a failure falls through to the guards below,
  // so a broken status call can never make things worse than the pre-existing baseline.
  let scanning = false;
  if (library.scanStatus) {
    try {
      scanning = (await library.scanStatus()).scanning === true;
    } catch {
      scanning = false;
    }
  }

  let declined = false;
  let declinedReason: string | undefined;
  if (scanning) {
    declined = true;
    declinedReason = "upstream is mid-scan; refusing to expire against a partial index";
  } else if (albums === 0) {
    declined = true;
    declinedReason = "upstream returned zero albums; refusing to treat that as a mass deletion";
  } else if (priorActiveCount > 0 && albums < priorActiveCount * minObservedFraction) {
    declined = true;
    declinedReason =
      `upstream returned only ${albums} of ${priorActiveCount} previously known albums `
      + `(below the ${minObservedFraction} threshold); assuming a partial rescan, not a deletion`;
  }

  const markedMissing = declined ? 0 : store.markMissing(seen, connectedSourceIds);
  // songs whose file has gone from an album still there (copies are the library check's)
  if (!declined && store.retireGoneTracks(seen, seenTracks, seenFiles, connectedSourceIds) > 0) store.recountAlbums(seen);
  // A track that left an album still reported stays there as a copy until a person says it
  // goes: the library check finds it (catalog/libraryCheck.ts, the owner: "ask before fixing").

  // An album the library reports in fragments was upserted once per fragment, each time with
  // that fragment's figures; the tracks all landed. Count from the tracks, once, at the end.
  store.recountAlbums(seen);

  // Recorded so a person can answer it. The guard is right to refuse an unverified drop, but
  // the ratio never improves on its own -- every later cycle declines for the same reason --
  // so without somewhere to surface this the mirror stays stale forever. Cleared as soon as a
  // cycle does not decline, so the UI cannot keep offering to confirm something already gone.
  if (declined) {
    store.setSyncState("last_declined_sync", JSON.stringify({
      reason: declinedReason ?? "unknown", observed: albums,
      known: priorActiveCount, at: new Date().toISOString(),
    }));
  } else {
    store.setSyncState("last_declined_sync", "");
  }

  store.setSyncState("last_full_sync", new Date().toISOString());
  return {
    albums, tracks, markedMissing, skipped: false, declined, seenTracks, strays,
    ...(declinedReason !== undefined ? { declinedReason } : {}),
  };
}
