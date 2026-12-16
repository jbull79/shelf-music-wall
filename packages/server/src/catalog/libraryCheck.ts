import type { Database } from "better-sqlite3";
import type { createAlbumMerges } from "./albumMerges.js";
import { isWholeAlbum, performer } from "./albumMerges.js";
import { setVerdict, verdictOf } from "./albumMembers.js";
import type { Correction, createCorrections } from "./corrections.js";
import {
  discsFromFiles, discsNotNumbered, extraCopies, impossibleNumbers, isIpodCopy, numbersFromFiles, oneSinger, songsNotNumbered, wrongArtists,
  type ExtraTrack, type KindTrack,
} from "./libraryKinds.js";
import { markForMove, moveByFile } from "./moveByFile.js";
import { repointWorkId } from "./repoint.js";
import type { Placement } from "./trackList.js";
import type { CatalogAlbum, createCatalogStore } from "./store.js";
import { trustedAlbums } from "./trust.js";
import { currentSummary, fillSummaries, summaryOpened as markOpened, summarySeen as forgetSummary, type LibrarySummary } from "./newLibrary.js";
import { cutShortFiles, endedEarly } from "../library/cutShort.js";
import { addPlaylist, foundCounts, ignoreFile as ignorePlaylistFile, playlistFileRows } from "../library/playlistOffer.js";
import { normaliseTitle } from "./workId.js";

/**
 * The library check: problems the catalogue shows, found after every sync and fixed only when a
 * person says yes (docs/superpowers/specs/2026-10-21-library-check-design.md).
 *
 * Born of 2026-10-21, when two Springsteen "Greatest Hits" spines turned out to be three faults
 * in Shelf itself, none of which any Settings tool could find or mend: 447 files left on two
 * albums, a merge rule that took seventeen artists' albums, and Navidrome's guessed cover worn by
 * six albums. The record of each kind is docs/library-problems.md.
 *
 * A check reads the catalogue and writes only its own table. A fix is the catalogue's own
 * operation, run under the catalogue lock -- the finding read again there, so one a sync has
 * made stale is never fixed -- and only one run of fixes goes at a time. Nothing a star, a
 * playlist, the queue, the history or a relink points at is ever deleted.
 */

export type Kind = "copies" | "extras" | "untitled" | "merge" | "cover" | "discs" | "numbers" | "artist" | "singer" | "misfiled" | "files"
  | "playlist" | "stray";
/** Playlist files (spec 2026-10-24): asked about one at a time, never in Fix all or Fix ticked. */
const FILE_KINDS: readonly Kind[] = ["playlist", "stray"];
/** The kinds a fix keeps as Shelf-side corrections (spec 2026-10-23). */
type AlbumKind = "untitled" | "discs" | "numbers" | "artist" | "singer";
const ALBUM_KINDS: readonly Kind[] = ["untitled", "discs", "numbers", "artist", "singer"];
/** What the artwork lookup made of one album: a sure match, nothing sure, no answer, or an
 *  album a person has ruled on (not looked up at all). */
export type CoverOutcome = "replaced" | "leftAlone" | "failed" | "notAsked";

export interface Finding {
  id: string; kind: Kind; subject: string; detail: string; fixLabel: string;
  ticked: boolean; error: string | null;
  /** A fix that could not be sure says why; it is unticked and left out of Fix all. */
  unsure: string | null;
  /** False for what only the files can fix: listed, never fixed. */
  fixable: boolean;
}
/** One finding's Shelf-side corrections, listed so each can be undone. */
export interface CorrectionEntry { id: string; kind: Kind; subject: string; detail: string; madeAt: string }
export interface FixedFinding { id: string; kind: Kind; subject: string; fixedAt: string }
/** A finding a person left as it is ("Leave it"): off the list until what it found changes. */
export interface LeftFinding { id: string; kind: Kind; subject: string; leftAt: string }
export interface CheckState {
  checkedAt: string | null; fixing: string | null; findings: Finding[]; fixed: FixedFinding[]; corrections: CorrectionEntry[];
  left: LeftFinding[];
  /** Albums carefully tagged and left alone (catalog/trust.ts): shown, so a wrong one is seen. */
  trusted: number;
  /** A library added in Settings › Storage, after its first full sync, until seen (spec 2026-10-24). */
  summary: LibrarySummary | null;
}
/** What a check is given by the sync it follows. */
export interface LastSync {
  /** Every track the sync produced: which copy of a file is the real one. */
  seenTracks: Set<string>;
  /** Songs tagged onto an artist's album that another act sings (catalog/sync.ts Stray). */
  strays?: { upstreamId: string; albumArtist: string; album: string; artist: string; title: string; path: string | null }[];
  /** The sources it could read. A finding on the others is kept as it was, not judged. */
  connectedSourceIds?: number[];
}

const FIX_LABEL: Record<Kind, string> = {
  copies: "Remove copies", extras: "Hide the extra copies", untitled: "Name them", merge: "Undo the merge", cover: "Find its cover",
  discs: "Sort into discs", numbers: "Number them", artist: "Use the album artist", singer: "File under the singer",
  misfiled: "Check online", files: "", playlist: "Add", stray: "Ignore",
};
/** Merges first: undoing one changes which copies exist. Then copies, the corrections, and
 *  covers last: they are slow. What only the files can fix is never fixed. */
const ORDER: Record<Kind, number> = {
  merge: 0, copies: 1, extras: 2, untitled: 3, discs: 4, numbers: 5, artist: 6, singer: 7, misfiled: 8, cover: 9, files: 10, playlist: 11, stray: 12,
};
/** A picture shared by this many different artists or more is Navidrome's stand-in (the blue
 *  record, 225 albums on 2026-10-04): "no cover", for Cover artwork's Start, not this check. */
export const STAND_IN_ARTISTS = 10;
const FIXED_FOR_MS = 24 * 3600_000;

const NOT_SURE = "The lookup found no cover it was sure of.";
const NO_ANSWER = "Couldn't reach the artwork services. Try again later.";
const BY_HAND = "This album's cover is set by hand, so it is left alone.";
const PUT_BACK = "The library couldn't be read, so the merge was put back. Try again later.";
const NOT_YET = "Shelf hasn't looked at the library since it started. Try again after the next look.";
const UNREAD = "Its music couldn't be read just now, so nothing was removed. Try again later.";

/** An album finding of the newer kinds: its album, its songs as found, and the name a fix uses. */
interface AlbumData { album: string; sig: string; name?: string }
/** A song on the wrong album? -- the song, and the album it is tagged as on. */
interface MisfiledData { upstreamId: string; albumArtist: string; album: string; title: string; path: string | null; not?: boolean }

/** A playlist file finding's file. */
interface FileData { path: string }
const STRAY_DETAIL = "This list isn't this album's: move it to your playlists folder, or ignore it.";

/** The files' own words, for a fix that could not be sure. */
const FILES_SAY = "The files are the place to fix it.";

/** A copies finding's rows: the leftover copies, by track id. */
interface CopiesData { tracks: string[] }
/** An extras finding's copies, each with the song it copies; once fixed, the copies it hid. */
interface ExtrasData { album: string; pairs: { copy: string; keep: string }[]; hidden?: string[] }
/** A cover finding's picture: the one the album was found wearing. */
interface CoverData { hash: string }
/** An undo of a merge under way: what the rule was, and what the merged album held. */
interface UndoData {
  undo: { artist: string; decidedAt: string; albums: string[]; tracks: { workId: string; upstreamId: string | null }[] };
}
interface Draft { id: string; kind: Kind; subject: string; detail: string; data: unknown }
interface Row {
  id: string; kind: Kind; subject: string; detail: string; ticked: number; fixed_at: string | null; error: string | null; data: string | null;
  unsure: string | null; unsure_sig: string | null;
  left_at: string | null; left_sig: string | null;
}

/** What a left finding was left as: its album's songs, its song, or what it is made of. A
 *  finding found again unlike this is a new problem, listed again. */
function leftSig(kind: Kind, data: unknown): string {
  if (ALBUM_KINDS.includes(kind)) return (data as AlbumData | null)?.sig ?? "";
  if (kind === "misfiled") return (data as MisfiledData | null)?.upstreamId ?? "";
  return JSON.stringify(data ?? null);
}

export function createLibraryCheck(deps: {
  db: Database;
  store: ReturnType<typeof createCatalogStore>;
  merges: ReturnType<typeof createAlbumMerges>;
  /** The catalogue lock: the sync phase holds it, and so does each fix. */
  lock: { run<T>(fn: () => Promise<T>): Promise<T> };
  /** A sync that starts after the call, ending in a check (or not, if it could read nothing). */
  resync: () => Promise<void>;
  /** The artwork lookup for one album, its borrowed picture treated as no art. */
  findCover: (workId: string) => Promise<CoverOutcome>;
  /** The ids a fix moved onto others, once it has committed: the running player's queue holds
   *  ids in memory and follows them (player/service.ts followRepoint). */
  onRepoint?: (moves: ReadonlyMap<string, string>) => void;
  /** The Shelf's own corrections: where the newer kinds' fixes are kept (catalog/corrections.ts). */
  corrections: ReturnType<typeof createCorrections>;
  /** Each song's disc and number by a release's track list, when the files cannot say
   *  (catalog/trackList.ts findPlacement, over MusicBrainz). */
  place: (album: { albumArtist: string; title: string; trackCount: number }, tracks: KindTrack[]) =>
    Promise<{ placed: Placement } | { unsure: string }>;
  /** The song titles of the release an album is, from MusicBrainz, for "Song on the wrong album?". */
  releaseTitles: (album: { albumArtist: string; title: string; trackCount: number }) =>
    Promise<{ titles: string[] } | { unsure: string }>;
}) {
  const { db, store, merges, lock } = deps;
  let checkedAt: string | null = null;
  let fixing: string | null = null;
  /** The last good sync's tracks: null until one has run since the server started. */
  let lastSeen: Set<string> | null = null;
  /** Fixes asked for and not yet started, and the one run working through them. */
  const queued = new Set<string>();
  let running: Promise<void> | null = null;
  /** Undos waiting for their sync's check to finish them. */
  const finished = new Map<string, () => void>();
  /** A run of fixes kept corrections: it ends with one sync, not one per album (final review I3). */
  let corrected = false;
  /** How many albums the last check found trusted; worked out on first ask before any check. */
  let trustedCount: number | null = null;

  /** A row a star, a playlist entry, the queue, the history or a relink points at. */
  const referenced = db.prepare(`SELECT 1 FROM (
    SELECT work_id FROM stars UNION ALL SELECT work_id FROM playlist_items UNION ALL SELECT work_id FROM queue
    UNION ALL SELECT work_id FROM play_history UNION ALL SELECT missing_work_id FROM relink_candidates
    UNION ALL SELECT candidate_work_id FROM relink_candidates
  ) WHERE work_id = ? LIMIT 1`);
  const isReferenced = (workId: string): boolean => referenced.get(workId) !== undefined;
  const trackRow = db.prepare("SELECT work_id, album_work_id, upstream_id, missing_since, source_id FROM tracks WHERE work_id = ?");
  type TrackRow = { work_id: string; album_work_id: string; upstream_id: string | null; missing_since: string | null; source_id: number | null };
  const liveOfFile = db.prepare(`SELECT t.work_id, t.album_work_id FROM tracks t JOIN albums a ON a.work_id = t.album_work_id
    WHERE t.upstream_id = ? AND t.missing_since IS NULL AND a.missing_since IS NULL`);

  /** Move what points at `from` onto `to`, noting it for the running player. */
  function repoint(moves: Map<string, string>, from: string, to: string): void {
    repointWorkId(db, from, to);
    moves.set(from, to);
  }
  /** Once a fix has committed: the player follows its moves, or its next change writes back ids
   *  that are gone (final review K0). Its trouble is not the fix's: the fix stands. */
  function follow(moves: Map<string, string>): void {
    if (moves.size === 0) return;
    try { deps.onRepoint?.(moves); } catch (e) {
      console.error(`library check: the player could not follow a fix — ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function copies(seen: Set<string>): Draft[] {
    const rows = db.prepare(`
      SELECT t.work_id, t.upstream_id, t.album_work_id, t.title, t.artist, t.disc_no, t.track_no
      FROM tracks t JOIN albums a ON a.work_id = t.album_work_id
      WHERE t.missing_since IS NULL AND a.missing_since IS NULL AND t.upstream_id IN (
        SELECT t2.upstream_id FROM tracks t2 JOIN albums a2 ON a2.work_id = t2.album_work_id
        WHERE t2.missing_since IS NULL AND a2.missing_since IS NULL AND t2.upstream_id IS NOT NULL
        GROUP BY t2.upstream_id HAVING count(*) > 1)
      ORDER BY t.disc_no, t.track_no, t.title`).all() as
      { work_id: string; upstream_id: string; album_work_id: string; title: string; artist: string }[];
    const byFile = new Map<string, typeof rows>();
    for (const r of rows) byFile.set(r.upstream_id, [...(byFile.get(r.upstream_id) ?? []), r]);
    const pairs = new Map<string, { same: boolean; cs: typeof rows }>();
    for (const group of byFile.values()) {
      // the real one is the copy this run's sync produced; with none, or two, it cannot say
      const real = group.filter((r) => seen.has(r.work_id));
      if (real.length !== 1) continue;
      for (const c of group) {
        if (c === real[0]) continue;
        const key = `copies:${c.album_work_id}:${real[0]!.album_work_id}`;
        const p = pairs.get(key) ?? { same: c.album_work_id === real[0]!.album_work_id, cs: [] };
        p.cs.push(c);
        pairs.set(key, p);
      }
    }
    return [...pairs].map(([id, { same, cs }]) => {
      const album = store.getAlbum(cs[0]!.album_work_id)!;
      const more = cs.length > 1 ? `, and ${cs.length - 1} more` : "";
      return {
        id, kind: "copies" as const,
        subject: `${cs[0]!.artist} – ${cs[0]!.title}${more}`,
        detail: (same
          ? "The same files are on this album twice: once from older tags. "
          : `The same files are also on “${album.title} · ${album.albumArtist}”, where they no longer belong. `)
          + "The old copies go; a star, a playlist entry or history on one moves to the real song.",
        data: { tracks: cs.map((c) => c.work_id) } satisfies CopiesData,
      };
    });
  }

  /** The live albums by normalised title and album artist, so each rule finds its own at once
   *  rather than reading every album again (final review C4: a check ran in O(rules x albums)). */
  const filedKey = (title: string, artist: string): string => `${title}\u0000${normaliseTitle(artist)}`;
  function filed(live: CatalogAlbum[]): Map<string, CatalogAlbum[]> {
    const out = new Map<string, CatalogAlbum[]>();
    for (const a of live) {
      const k = filedKey(normaliseTitle(a.title), a.albumArtist);
      const group = out.get(k);
      if (group) group.push(a); else out.set(k, [a]);
    }
    return out;
  }
  /** The live albums a rule files under its artist: the merged album, in its spellings. */
  const mergedAlbums = (byFiling: Map<string, CatalogAlbum[]>, key: string, artist: string): CatalogAlbum[] =>
    byFiling.get(filedKey(key, artist)) ?? [];

  /**
   * A merge rule holding an artist's own album: one performer's songs inside the merged album
   * that together make a whole album (2026-10-21: Bon Jovi's 30). Sync no longer files a whole
   * album under a rule, so these are what an older rule left. Not a clash of numbers: real
   * compilations clash too (Now 42's discs untold apart, Billboard's two weeks), and with no
   * "Leave it" a guess would sit on the list for good with Undo as its only fix.
   */
  function broadMerges(live: CatalogAlbum[]): Draft[] {
    const out: Draft[] = [];
    const rules = merges.rules();
    const byFiling = rules.length > 0 ? filed(live) : new Map<string, CatalogAlbum[]>();
    for (const rule of rules) {
      const albums = mergedAlbums(byFiling, rule.titleNormalised, rule.albumArtist);
      const tracks = albums.flatMap((a) => store.listTracks(a.workId)).filter((t) => t.missingSince === null);
      const byPerformer = new Map<string, typeof tracks>();
      for (const t of tracks) {
        const k = performer(t.artist);
        if (k !== "") byPerformer.set(k, [...(byPerformer.get(k) ?? []), t]);
      }
      // an artist's album filed under that artist is the rule doing its job (Atom Heart Mother)
      const own = performer(rule.albumArtist);
      const swallowed = [...byPerformer].filter(([k, ts]) => k !== own && isWholeAlbum(ts[0]!.artist, ts)).map(([, ts]) => ts);
      if (swallowed.length === 0) continue;
      const who = swallowed.map((ts) => `${ts.length} songs by ${ts[0]!.artist}`);
      out.push({
        id: `merge:${rule.titleNormalised}`, kind: "merge",
        subject: `“${albums[0]?.title ?? rule.titleNormalised}” is filed under ${rule.albumArtist}`,
        detail: `It holds ${who.slice(0, 3).join(", ")}${who.length > 3 ? " and more" : ""}: an artist's own album, not part of a compilation. `
          + "Undoing the merge puts each album back on its own spine.",
        data: null,
      });
    }
    return out;
  }

  /** Who wears each picture: its hash, to the different album artists of the live albums wearing it. */
  function wearers(live: CatalogAlbum[]): Map<string, Map<string, string>> {
    const artists = new Map<string, Map<string, string>>();
    for (const a of live) {
      if (a.artHash === null) continue;
      const m = artists.get(a.artHash) ?? new Map<string, string>();
      m.set(normaliseTitle(a.albumArtist), a.albumArtist);
      artists.set(a.artHash, m);
    }
    return artists;
  }

  /** The index's guess, still: a picture neither Shelf looked up nor a person ruled on. */
  const fromIndex = (a: CatalogAlbum): boolean => (a.artSource ?? null) === null && a.artLocked !== true;

  /**
   * Albums wearing the index's guess of a picture other artists' albums wear too. `listed` is the
   * picture each cover finding still listed was found in: an album still wearing it, from the
   * index, stays a finding after the others wearing it got their own (one lookup not sure). It
   * goes when the album's art changes, a person rules on it, or the album goes -- not because the
   * others were fixed (final review K1) -- and says no more than is true now.
   */
  function borrowedCovers(live: CatalogAlbum[], worn: Map<string, Map<string, string>>, listed: Map<string, string>,
    trusted: ReadonlySet<string>): Draft[] {
    const out: Draft[] = [];
    for (const a of live) {
      // a carefully tagged album's cover is never replaced, so never listed (spec 2026-10-24)
      if (a.artHash === null || trusted.has(a.workId)) continue;
      const sharing = worn.get(a.artHash)!;
      if (sharing.size >= STAND_IN_ARTISTS) continue;
      // a cover Shelf looked up, or one a person has ruled on, is not the index's guess
      if (!fromIndex(a)) continue;
      const others = [...sharing].filter(([k]) => k !== normaliseTitle(a.albumArtist)).map(([, name]) => name);
      if (others.length === 0 && listed.get(a.workId) !== a.artHash) continue;
      const names = others.slice(0, 3).join(", ") + (others.length > 3 ? " …" : "");
      out.push({
        id: `cover:${a.workId}`, kind: "cover",
        subject: `${a.albumArtist} – ${a.title}`,
        detail: (others.length > 0
          ? `Wears the same picture as ${others.length} other artists' albums (${names}): the music index's guess. `
          : "Wears a picture the music index gave other artists' albums too: its guess. ")
          + "Shelf will look up its own cover.",
        data: { hash: a.artHash } satisfies CoverData,
      });
    }
    return out;
  }

  /** The picture each cover finding still listed was found in, by its album. */
  function coversListed(): Map<string, string> {
    const out = new Map<string, string>();
    for (const r of rowsOf()) {
      const hash = r.kind === "cover" && r.fixed_at === null ? dataOf<CoverData>(r)?.hash : undefined;
      if (hash !== undefined) out.set(r.id.slice("cover:".length), hash);
    }
    return out;
  }

  /** Each live album's songs, as the newer kinds judge them. */
  function songsByAlbum(): Map<string, KindTrack[]> {
    const rows = db.prepare(`SELECT album_work_id a, upstream_id upstreamId, title, artist, disc_no disc, track_no track, path,
        duration_s durationS
      FROM tracks WHERE missing_since IS NULL AND hidden_at IS NULL AND upstream_id IS NOT NULL ORDER BY disc_no, track_no, title`)
      .all() as (KindTrack & { a: string })[];
    // A file held twice is the copies kind's, not a clash of numbers: each file counts once.
    const out = new Map<string, KindTrack[]>();
    const counted = new Set<string>();
    for (const { a, ...t } of rows) {
      if (counted.has(`${a}|${t.upstreamId}`)) continue;
      counted.add(`${a}|${t.upstreamId}`);
      out.set(a, [...(out.get(a) ?? []), t]);
    }
    return out;
  }
  const sigOf = (ts: readonly KindTrack[]): string =>
    ts.map((t) => `${t.upstreamId}:${t.disc}:${t.track}:${t.artist}`).sort().join("|");
  const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
  const folderOf = (ts: readonly KindTrack[]): string => {
    const p = ts.find((t) => t.path)?.path;
    return p ? p.split("/").slice(0, -1).join("/") : "";
  };

  /** Each live album's extra copies of its songs (2026-12-09, libraryKinds.ts extraCopies). */
  function extrasByAlbum(): Map<string, ReturnType<typeof extraCopies<ExtraTrack & { workId: string }>>> {
    const rows = db.prepare(`SELECT album_work_id a, work_id workId, upstream_id upstreamId, title, artist, disc_no disc,
        track_no track, path, duration_s durationS, bit_rate bitRate
      FROM tracks WHERE missing_since IS NULL AND hidden_at IS NULL AND upstream_id IS NOT NULL
      ORDER BY disc_no, track_no, title`).all() as (ExtraTrack & { workId: string; a: string })[];
    const byAlbum = new Map<string, (ExtraTrack & { workId: string })[]>();
    const counted = new Set<string>();
    for (const { a, ...t } of rows) {
      // a file held twice is the copies kind's: each file counts once
      if (counted.has(`${a}|${t.upstreamId}`)) continue;
      counted.add(`${a}|${t.upstreamId}`);
      byAlbum.set(a, [...(byAlbum.get(a) ?? []), t]);
    }
    const out = new Map<string, ReturnType<typeof extraCopies<ExtraTrack & { workId: string }>>>();
    for (const [a, ts] of byAlbum) {
      const pairs = extraCopies(ts);
      if (pairs.length > 0) out.set(a, pairs);
    }
    return out;
  }

  /** The newer kinds (spec 2026-10-23): what the Shelf can correct on its side, and what only
   *  the files can. */
  function albumKinds(live: CatalogAlbum[]): Draft[] {
    const songs = songsByAlbum();
    const extras = extrasByAlbum();
    const ruled = new Set([...merges.rulesMap()].filter(([, artist]) => artist !== null).map(([title]) => title));
    const out: Draft[] = [];
    for (const a of live) {
      const pairs = extras.get(a.workId) ?? [];
      // the extra copies are their own finding: the album is judged without them, so an iPod's
      // unnumbered copies do not list it as songs with no number too
      const extra = new Set(pairs.map((p) => p.copy.upstreamId));
      const ts = (songs.get(a.workId) ?? []).filter((t) => !extra.has(t.upstreamId));
      if (ts.length === 0) continue;
      const subject = `${a.albumArtist} – ${a.title}`;
      if (pairs.length > 0) {
        const named = pairs.slice(0, 3).map((p) => p.copy.title).join(", ") + (pairs.length > 3 ? " …" : "");
        out.push({
          id: `extras:${a.workId}`, kind: "extras", subject,
          detail: `${plural(pairs.length, "song")} ${pairs.length === 1 ? "is" : "are"} here twice: again as files with no titles `
            + `(${named}), no better than the real ones. Shelf will hide the extra copies, on its own side; the files stay.`,
          data: { album: a.workId, pairs: pairs.map((p) => ({ copy: p.copy.workId, keep: p.keep.workId })) } satisfies ExtrasData,
        });
      }
      const draft = (kind: Kind, detail: string, name?: string): Draft => ({
        id: `${kind}:${a.workId}`, kind, subject, detail,
        data: { album: a.workId, sig: sigOf(ts), ...(name !== undefined ? { name } : {}) } satisfies AlbumData,
      });
      if (discsNotNumbered(a.title, ts, ruled.has(normaliseTitle(a.title)))) {
        out.push(draft("discs", "Its discs aren't numbered: songs from different discs share numbers. "
          + "Shelf will sort them into discs from the folders, the file names or MusicBrainz, on its own side."));
      }
      // an iPod's untitled songs (2026-12-09): named and numbered from the release, so their
      // missing numbers are this finding's, not "songs not numbered"
      const untitled = ts.filter(isIpodCopy);
      if (untitled.length > 0) {
        const names = untitled.slice(0, 3).map((t) => t.title).join(", ") + (untitled.length > 3 ? " …" : "");
        out.push(draft("untitled", `${untitled.length} of ${plural(ts.length, "song")} have no titles: their files are an iPod's (${names}). `
          + "Shelf will name and number them from MusicBrainz, by their lengths, on its own side."));
      }
      const unnumbered = songsNotNumbered(ts.filter((t) => !isIpodCopy(t)));
      if (unnumbered.length > 0) {
        out.push(draft("numbers", `${unnumbered.length} of ${plural(ts.length, "song")} have no number. `
          + "Shelf will number them from the file names or MusicBrainz, on its own side."));
      }
      const wrong = wrongArtists(a.albumArtist, ts);
      if (wrong.length > 0) {
        const said = [...new Set(wrong.map((t) => (t.artist.trim() === "" ? "nobody" : `“${t.artist}”`)))].slice(0, 3).join(", ");
        out.push(draft("artist", `${plural(wrong.length, "song")} credited to ${said}. `
          + `Shelf will credit ${wrong.length === 1 ? "it" : "them"} to ${a.albumArtist}, on its own side.`, a.albumArtist));
      }
      const singer = oneSinger(a.albumArtist, ts);
      if (singer !== null) {
        out.push(draft("singer", `Every song is by ${singer}. Shelf will file it under ${singer}, on its own side.`, singer));
      }
      if (impossibleNumbers(ts)) {
        const high = ts.reduce((m, t) => Math.max(m, t.track), 0);
        out.push(draft("files", `${plural(ts.length, "song")} numbered up to ${high}: the numbers can't be right. `
          + `Fix them in the files: ${folderOf(ts)}`));
      }
    }
    return out;
  }

  /**
   * Songs the sync found tagged onto an artist's album that another act sings (Californication on
   * Queen's Greatest Hits, 2026-10-24). One the release lookup said is not on it is listed for
   * fixing in the files; one it said is on it goes back on its album and is not found again.
   */
  function misfiledSongs(lastSync: LastSync): Draft[] {
    if (lastSync.strays === undefined) {
      // a sync that did not say (or a check run by hand): keep what was found
      return rowsOf().filter((r) => r.kind === "misfiled" && r.fixed_at === null)
        .map((r) => ({ id: r.id, kind: r.kind, subject: r.subject, detail: r.detail, data: dataOf<MisfiledData>(r) }));
    }
    return lastSync.strays.map((s) => {
      const not = verdictOf(db, s.upstreamId) === "not";
      const on = `${s.albumArtist} – ${s.album}`;
      const detail = not
        ? `Tagged as on ${on}, which MusicBrainz says doesn't have it. Fix its tags in the files: ${s.path ?? "(no path)"}`
        : `Tagged as on ${on}, but sung by ${s.artist}. Shelf will look the release up on MusicBrainz.`;
      const data: MisfiledData = { upstreamId: s.upstreamId, albumArtist: s.albumArtist, album: s.album, title: s.title, path: s.path, ...(not ? { not } : {}) };
      return { id: `misfiled:${s.upstreamId}`, kind: "misfiled" as const, subject: `${s.title} · ${s.artist}`, detail, data };
    });
  }

  /**
   * Playlist files the last walk sorted (library/playlistOffer.ts, refreshed after each sync):
   * a playlist offered, with how many of its songs the Shelf has, and a stray list in an album's
   * folder. An album's own list, an added playlist and an ignored file are not listed.
   */
  function playlistFiles(): Draft[] {
    const rows = playlistFileRows(db).filter((r) => r.state === "offered" || r.state === "stray");
    const found = foundCounts(db, rows.filter((r) => r.state === "offered"));
    return rows.map((r) => r.state === "offered"
      ? {
        id: `playlist:${r.path}`, kind: "playlist" as const, subject: r.name,
        detail: `Playlist file · ${plural(r.entries.length, "song")}, ${found.get(r.path) ?? 0} found`
          + (r.addedHash !== null ? " · changed since it was added" : ""),
        data: { path: r.path } satisfies FileData,
      }
      : {
        id: `stray:${r.path}`, kind: "stray" as const, subject: r.path.split("/").slice(-2).join("/"),
        detail: STRAY_DETAIL, data: { path: r.path } satisfies FileData,
      });
  }

  /**
   * Songs whose files are cut short (2026-11-17): an MP3 whose header promises more than the file
   * holds (the sweep after each walk, library/cutShort.ts), and a song the player heard stop well
   * short with its music answering. Only a fresh copy mends either, so neither has a fix.
   */
  function cutShort(): Draft[] {
    const out = new Map<string, Draft>();
    for (const f of cutShortFiles(db)) {
      out.set(f.workId, {
        id: `short:${f.workId}`, kind: "files", subject: `${f.title} · ${f.artist}`,
        detail: `Plays ${mmss(f.playsS)} of its ${mmss(f.durationS)}: the file is cut short. A fresh copy of it is the fix: ${f.path}`,
        data: null,
      });
    }
    for (const e of endedEarly(db)) {
      if (out.has(e.workId)) continue;
      out.set(e.workId, {
        id: `short:${e.workId}`, kind: "files", subject: `${e.title} · ${e.artist}`,
        detail: `Stopped at ${mmss(e.stoppedAtS)} of ${mmss(e.durationS)} last time it played, with its music answering: `
          + `the file looks cut short. A fresh copy of it is the fix${e.path ? `: ${e.path}` : "."}`,
        data: null,
      });
    }
    return [...out.values()];
  }

  const rowsOf = (): Row[] => db.prepare("SELECT * FROM library_findings").all() as Row[];
  const rowOf = (id: string): Row | undefined => db.prepare("SELECT * FROM library_findings WHERE id = ?").get(id) as Row | undefined;
  const markFixed = (id: string) =>
    db.prepare("UPDATE library_findings SET fixed_at = ?, error = NULL, data = NULL WHERE id = ?").run(new Date().toISOString(), id);
  const markError = (id: string, error: string) =>
    db.prepare("UPDATE library_findings SET error = ? WHERE id = ?").run(error, id);
  const dataOf = <T,>(r: Row): T | null => (r.data ? JSON.parse(r.data) as T : null);

  /**
   * Whether this run could judge a finding: a copies finding on sources it did not read is kept
   * as it was, tick and all, rather than dropped and found again (Review A: a skipped sync).
   */
  function judged(r: Row, connected: number[] | undefined): boolean {
    if (r.kind !== "copies" || connected === undefined) return true;
    const ids = dataOf<CopiesData>(r)?.tracks ?? [];
    // no rows of its own (the first deploy's, before 030): nothing on an unread source to keep
    if (ids.length === 0) return true;
    return ids.some((id) => {
      const t = trackRow.get(id) as TrackRow | undefined;
      return t === undefined || t.source_id === null || connected.includes(t.source_id);
    });
  }

  /** Look over the catalogue after a sync: finish any undo it brought home, record what is
   *  true now, keep ticks, drop the rest. */
  function run(lastSync: LastSync): Finding[] {
    lastSeen = lastSync.seenTracks;
    // files a fix or an undo changed: what was attached to their old rows moves to the rows this
    // sync produced, before anything is judged (catalog/moveByFile.ts; kept in the database, so a
    // restart between a fix and its sync loses nothing)
    follow(moveByFile(db, lastSync.seenTracks).moves);
    for (const r of rowsOf()) {
      const undo = r.kind === "merge" && r.fixed_at === null ? dataOf<UndoData>(r)?.undo : undefined;
      if (undo) finishUndo(r.id, undo, lastSync.seenTracks);
    }
    const live = store.listAlbums().filter((a) => a.missingSince === null);
    const trusted = trustedAlbums(db);
    trustedCount = trusted.size;
    // a library added since: what it is like, once a sync has read it
    if (lastSync.connectedSourceIds) fillSummaries(db, lastSync.connectedSourceIds, trusted);
    const drafts = [...broadMerges(live), ...copies(lastSync.seenTracks), ...borrowedCovers(live, wearers(live), coversListed(), trusted),
      ...albumKinds(live), ...misfiledSongs(lastSync), ...playlistFiles(), ...cutShort()];
    const now = new Set(drafts.map((d) => d.id));
    db.transaction(() => {
      for (const d of drafts) {
        db.prepare(`INSERT INTO library_findings (id, kind, subject, detail, data) VALUES (@id, @kind, @subject, @detail, @data)
          ON CONFLICT(id) DO UPDATE SET subject = excluded.subject, detail = excluded.detail, data = excluded.data,
            -- back after being fixed: a new problem, ticked again
            ticked = CASE WHEN fixed_at IS NULL THEN ticked ELSE 1 END,
            error = CASE WHEN fixed_at IS NULL THEN error ELSE NULL END,
            fixed_at = NULL`).run({ ...d, data: d.data === null ? null : JSON.stringify(d.data) });
        // a playlist file is asked about on its own: never ticked, so never in Fix ticked
        if (FILE_KINDS.includes(d.kind)) db.prepare("UPDATE library_findings SET ticked = 0 WHERE id = ?").run(d.id);
        // a fix that could not be sure is tried by Fix all again once its album has changed
        const sig = ALBUM_KINDS.includes(d.kind) ? (d.data as AlbumData).sig : null;
        if (sig !== null) {
          db.prepare("UPDATE library_findings SET unsure = NULL, unsure_sig = NULL WHERE id = ? AND unsure_sig IS NOT NULL AND unsure_sig <> ?")
            .run(d.id, sig);
        }
        // one left as it was stays left; found otherwise, it is a new problem
        db.prepare("UPDATE library_findings SET left_at = NULL, left_sig = NULL WHERE id = ? AND left_sig IS NOT NULL AND left_sig <> ?")
          .run(d.id, leftSig(d.kind, d.data));
      }
      for (const r of rowsOf()) {
        if (r.fixed_at !== null || now.has(r.id)) continue;
        // an undo still waiting for the library stays; so does what this sync could not see
        if (r.kind === "merge" && dataOf<UndoData>(r)?.undo) continue;
        if (!judged(r, lastSync.connectedSourceIds)) continue;
        db.prepare("DELETE FROM library_findings WHERE id = ?").run(r.id);
      }
    })();
    checkedAt = new Date().toISOString();
    return state().findings;
  }

  function state(): CheckState {
    const cutoff = Date.now() - FIXED_FOR_MS;
    const rows = rowsOf();
    const findings = rows.filter((r) => r.fixed_at === null && r.left_at === null)
      .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.subject.localeCompare(b.subject))
      .map((r) => ({
        id: r.id, kind: r.kind, subject: r.subject, detail: r.unsure ?? r.detail, fixLabel: labelOf(r),
        ticked: r.ticked === 1, error: r.error, unsure: r.unsure,
        fixable: r.kind !== "files" && !(r.kind === "misfiled" && dataOf<MisfiledData>(r)?.not === true),
      }));
    const fixed = rows.filter((r) => r.fixed_at !== null && Date.parse(r.fixed_at) >= cutoff)
      .sort((a, b) => b.fixed_at!.localeCompare(a.fixed_at!))
      .map((r) => ({ id: r.id, kind: r.kind, subject: r.subject, fixedAt: r.fixed_at! }));
    const left = rows.filter((r) => r.fixed_at === null && r.left_at !== null)
      .sort((a, b) => b.left_at!.localeCompare(a.left_at!))
      .map((r) => ({ id: r.id, kind: r.kind, subject: r.subject, leftAt: r.left_at! }));
    trustedCount ??= trustedAlbums(db).size;
    return { checkedAt, fixing, findings, fixed, corrections: correctionEntries(), left, trusted: trustedCount,
      summary: currentSummary(db) };
  }

  function labelOf(r: Row): string {
    const name = (r.kind === "artist" || r.kind === "singer") ? dataOf<AlbumData>(r)?.name : undefined;
    if (r.kind === "artist" && name) return `Use “${name}”`;
    if (r.kind === "singer" && name) return `File under “${name}”`;
    return FIX_LABEL[r.kind];
  }

  /** What the Shelf has corrected on its side, one entry per fix, newest first. */
  function correctionEntries(): CorrectionEntry[] {
    const out: CorrectionEntry[] = [];
    for (const [id, cs] of deps.corrections.listByFinding()) {
      const kind = id.slice(0, id.indexOf(":")) as Kind;
      const row = rowOf(id);
      const songs = new Set(cs.map((c) => c.upstreamId)).size;
      const detail = kind === "artist" ? `${plural(songs, "song")} credited to ${cs[0]!.value}`
        : kind === "singer" ? `Filed under ${cs[0]!.value}`
        : kind === "discs" ? `Discs set on ${plural(songs, "song")}`
        : kind === "untitled" ? `Titles set on ${plural(songs, "song")}`
        : `Numbers set on ${plural(songs, "song")}`;
      out.push({ id, kind, subject: row?.subject ?? "An album", detail, madeAt: cs[0]!.madeAt });
    }
    for (const r of rowsOf()) {
      const hidden = r.kind === "extras" && r.fixed_at !== null ? dataOf<ExtrasData>(r)?.hidden ?? [] : [];
      if (hidden.length === 0) continue;
      out.push({ id: r.id, kind: r.kind, subject: r.subject, detail: `${hidden.length} extra ${hidden.length === 1 ? "copy" : "copies"} hidden`, madeAt: r.fixed_at! });
    }
    return out.sort((a, b) => b.madeAt.localeCompare(a.madeAt));
  }

  function tick(ids: string[], ticked: boolean): void {
    const st = db.prepare(`UPDATE library_findings SET ticked = ? WHERE id = ? AND fixed_at IS NULL
      AND kind NOT IN ('playlist', 'stray')`);
    db.transaction(() => { for (const id of ids) st.run(ticked ? 1 : 0, id); })();
  }

  /**
   * An album with nothing left on it goes; one something points at, or a person has ruled on
   * (hidden it, kept or reverted its cover), is kept, marked missing. A cover the lookup found
   * is not a ruling: it waits for review (final review C9). One kept counts the songs it still
   * holds, not those the fix moved off it: a recount passes over an album with no live songs.
   */
  function settleAlbum(workId: string, now: string): void {
    const all = store.listTracks(workId, { includeHidden: true });
    if (all.some((t) => t.missingSince === null)) return;
    const a = store.getAlbum(workId);
    const ruled = a !== undefined && (a.hiddenAt != null || a.artLocked === true);
    if (all.length === 0 && !isReferenced(workId) && !ruled) db.prepare("DELETE FROM albums WHERE work_id = ?").run(workId);
    else {
      db.prepare("UPDATE albums SET missing_since = coalesce(missing_since, ?), track_count = ?, duration_s = ? WHERE work_id = ?")
        .run(now, all.length, all.reduce((s, t) => s + (t.durationS ?? 0), 0), workId);
    }
  }

  /**
   * Hide an album's extra copies, each only while it and its song are still there: what a star,
   * a playlist entry, the queue or the history attached to a copy moves to its song first. The
   * rows stay (hidden_at), so Undo can bring them back; a sync never un-hides. The copies hidden.
   */
  function hideExtras(pairs: ExtrasData["pairs"]): string[] {
    const hidden: string[] = [];
    const moves = new Map<string, string>();
    const liveRow = db.prepare("SELECT 1 FROM tracks WHERE work_id = ? AND missing_since IS NULL AND hidden_at IS NULL");
    db.transaction(() => {
      for (const { copy, keep } of pairs) {
        if (liveRow.get(copy) === undefined || liveRow.get(keep) === undefined) continue;
        repoint(moves, copy, keep);
        store.setTrackHidden(copy, true);
        hidden.push(copy);
      }
    })();
    follow(moves);
    return hidden;
  }

  /**
   * The leftover copies a finding was made of, and only those: each still live, not a track the
   * last sync produced, and its file present (live) as one that it did. Never "every track with
   * that file", which on a retagged album is the real ones too (Review A). What a star, a playlist
   * entry, the queue or the history attached to one moves to the real song, and the copy goes
   * (final review C10, ruled 2026-10-23).
   */
  function removeCopies(tracks: string[], seen: Set<string>): number {
    const now = new Date().toISOString();
    const albums = new Set<string>();
    const moves = new Map<string, string>();
    let n = 0;
    db.transaction(() => {
      for (const id of tracks) {
        const t = trackRow.get(id) as TrackRow | undefined;
        if (!t || t.missing_since !== null || seen.has(id) || t.upstream_id === null) continue;
        const real = (liveOfFile.all(t.upstream_id) as { work_id: string }[]).find((r) => r.work_id !== id && seen.has(r.work_id));
        if (!real) continue;
        albums.add(t.album_work_id);
        n++;
        // What a person attached to the copy goes to the real song, and the copy goes: a leftover
        // that is never coming back is removed, not kept greyed (the owner, 2026-09-30; final review C10)
        repoint(moves, id, real.work_id);
        db.prepare("DELETE FROM relink_candidates WHERE missing_work_id = ? OR candidate_work_id = ?").run(id, id);
        db.prepare("DELETE FROM tracks WHERE work_id = ?").run(id);
      }
      store.recountAlbums(albums);
      for (const a of albums) settleAlbum(a, now);
    })();
    follow(moves);
    return n;
  }

  /**
   * The second half of undoing a merge, run by the check after a sync that read the library:
   * move each track's star, playlist entries, queue place and history onto the piece's track
   * with the same file (the one the sync produced), an album star onto the piece with the most
   * songs, drop relink proposals naming the merged album, and clear it away. It never waits for
   * another sync: the sync reads the rules under the catalogue lock, which the undo's first half
   * held too, so any check that sees the undo follows a sync that read the rules without it.
   * (Not "the sync produced no other artist's rows": a piece tagged with the rule's own artist
   * keeps the merged ids, and its songs are sung by others -- final review C2.)
   */
  function finishUndo(id: string, undo: UndoData["undo"], seen: Set<string>): void {
    const landed = new Map<string, number>();
    const moves = new Map<string, string>();
    const now = new Date().toISOString();
    db.transaction(() => {
      for (const t of undo.tracks) {
        // a track the sync produced is its own home; another track's is the one it produced, and
        // with none what points at it stays with it (kept, missing) -- never an older copy
        // (final review C7)
        if (t.upstreamId === null || seen.has(t.workId)) continue;
        const home = (liveOfFile.all(t.upstreamId) as { work_id: string; album_work_id: string }[])
          .find((h) => h.work_id !== t.workId && seen.has(h.work_id));
        if (!home) continue;
        repoint(moves, t.workId, home.work_id);
        landed.set(home.album_work_id, (landed.get(home.album_work_id) ?? 0) + 1);
      }
      const best = [...landed].sort((a, b) => b[1] - a[1])[0]?.[0];
      for (const album of undo.albums) {
        // proposals only: a pair a person rejected must stay rejected (003_relink.sql), and one
        // they confirmed is their record -- each kept, as is an album one names (final review C14)
        db.prepare("DELETE FROM relink_candidates WHERE state = 'pending' AND (missing_work_id = ? OR candidate_work_id = ?)").run(album, album);
        // a merged id that is still a piece's own: its leftover rows go (the ones the sync did
        // not produce), the album and its star stay
        const stillOwn = store.getAlbum(album)?.missingSince === null;
        if (best && !stillOwn) repoint(moves, album, best);
        for (const t of store.listTracks(album, { includeHidden: true })) {
          if (seen.has(t.workId)) continue;
          if (!isReferenced(t.workId)) db.prepare("DELETE FROM tracks WHERE work_id = ?").run(t.workId);
          else if (t.missingSince === null) db.prepare("UPDATE tracks SET missing_since = ? WHERE work_id = ?").run(now, t.workId);
        }
        if (stillOwn) store.recountAlbums([album]);
        else settleAlbum(album, now);
      }
      markFixed(id);
    })();
    follow(moves);
    finished.get(id)?.();
    finished.delete(id);
  }

  /**
   * Undo a merge: forget the rule and record what it held (so a restart cannot lose the undo),
   * then wait for a sync to bring the pieces home -- its check finishes the undo. A sync that
   * could read nothing puts the merge back as it was.
   */
  async function undoMerge(row: Row): Promise<void> {
    const key = row.id.slice("merge:".length);
    const started = await lock.run(async () => {
      const now = rowOf(row.id);
      if (!now || now.fixed_at !== null) return false;
      const rule = merges.rules().find((r) => r.titleNormalised === key);
      if (!rule) return false;
      const live = store.listAlbums().filter((a) => a.missingSince === null);
      const albums = mergedAlbums(filed(live), key, rule.albumArtist).map((a) => a.workId);
      const tracks = albums.flatMap((a) => store.listTracks(a, { includeHidden: true }))
        .map((t) => ({ workId: t.workId, upstreamId: t.upstreamId }));
      const data: UndoData = { undo: { artist: rule.albumArtist, decidedAt: rule.decidedAt, albums, tracks } };
      db.transaction(() => {
        merges.reopen(key);
        db.prepare("UPDATE library_findings SET data = ?, error = NULL WHERE id = ?").run(JSON.stringify(data), row.id);
      })();
      return true;
    });
    if (!started) return;
    const done = new Promise<void>((r) => finished.set(row.id, r));
    await Promise.race([deps.resync(), done]);
    await lock.run(async () => {
      const now = rowOf(row.id);
      if (!now || now.fixed_at !== null) return;
      // the sync read nothing (no source, the index down, declined): the merge goes back
      const undo = dataOf<UndoData>(now)?.undo;
      db.transaction(() => {
        if (undo) {
          db.prepare("INSERT INTO album_merges (title_normalised, album_artist, decided_at) VALUES (?, ?, ?) "
            + "ON CONFLICT(title_normalised) DO UPDATE SET album_artist = excluded.album_artist, decided_at = excluded.decided_at")
            .run(key, undo.artist, undo.decidedAt);
        }
        db.prepare("UPDATE library_findings SET data = NULL, error = ? WHERE id = ?").run(PUT_BACK, row.id);
      })();
      finished.delete(row.id);
    });
  }

  /** The corrections an album finding's fix would make, from its songs alone, or null when only a
   *  track list could say. */
  function fromFiles(kind: AlbumKind, row: Row, ts: KindTrack[], madeAt: string): Correction[] | null {
    const c = (t: KindTrack, field: Correction["field"], value: string, was: string): Correction =>
      ({ upstreamId: t.upstreamId, field, value, was, findingId: row.id, madeAt });
    // an iPod's untitled songs: only the release can name them
    if (kind === "untitled") return null;
    const a = store.getAlbum(dataOf<AlbumData>(row)!.album);
    if (kind === "artist") return a ? wrongArtists(a.albumArtist, ts).map((t) => c(t, "artist", a.albumArtist, t.artist)) : [];
    if (kind === "singer") {
      const singer = a ? oneSinger(a.albumArtist, ts) : null;
      return singer && a ? ts.map((t) => c(t, "albumArtist", singer, a.albumArtist)) : [];
    }
    if (kind === "discs") {
      const discs = discsFromFiles(ts);
      return discs && ts.filter((t) => discs.get(t.upstreamId) !== t.disc).map((t) => c(t, "disc", String(discs.get(t.upstreamId)), String(t.disc)));
    }
    const numbers = numbersFromFiles(ts);
    return numbers && ts.filter((t) => numbers.has(t.upstreamId)).map((t) => c(t, "track", String(numbers.get(t.upstreamId)), String(t.track)));
  }

  /** A track list's placement as corrections: for discs every song's place, for numbers the
   *  unnumbered songs' (and their disc, when the list puts them on another). */
  function fromPlacement(kind: AlbumKind, row: Row, ts: KindTrack[], placed: Placement, madeAt: string): Correction[] {
    const out: Correction[] = [];
    for (const t of ts) {
      const p = placed.get(t.upstreamId);
      if (!p || (kind === "numbers" && t.track !== 0) || (kind === "untitled" && p.title === undefined)) continue;
      const base = { upstreamId: t.upstreamId, findingId: row.id, madeAt };
      if (kind === "untitled") out.push({ ...base, field: "title", value: p.title!, was: t.title });
      if (p.disc !== t.disc) out.push({ ...base, field: "disc", value: String(p.disc), was: String(t.disc) });
      if (p.track !== t.track) out.push({ ...base, field: "track", value: String(p.track), was: String(t.track) });
    }
    return out;
  }

  /**
   * A newer kind's fix: work out the corrections (from the files, else a track list, looked up
   * outside the lock), keep them, mark their files to move, and call the finding fixed. The run
   * of fixes ends with one sync, whose check moves what a person attached to the old ids. Not
   * sure: say why, untick, and wait for the album to change.
   */
  async function fixCorrection(id: string, kind: AlbumKind): Promise<void> {
    const madeAt = new Date().toISOString();
    type Step = { cs: Correction[] } | { lookup: { album: { albumArtist: string; title: string; trackCount: number }; ts: KindTrack[] } } | null;
    let ts: KindTrack[] = [];
    const first: Step = await lock.run(async () => {
      const row = rowOf(id);
      if (!row || row.fixed_at !== null) return null;
      const album = dataOf<AlbumData>(row)?.album;
      ts = album ? songsByAlbum().get(album) ?? [] : [];
      const cs = fromFiles(kind, row, ts, madeAt);
      if (cs !== null) return { cs };
      const a = store.getAlbum(album!)!;
      return { lookup: { album: { albumArtist: a.albumArtist, title: a.title, trackCount: ts.length }, ts } };
    });
    if (first === null) return;
    const looked = "lookup" in first ? await deps.place(first.lookup.album, first.lookup.ts) : null;
    await lock.run(async () => {
      const row = rowOf(id);
      if (!row || row.fixed_at !== null) return;
      const cs = "cs" in first ? first.cs : looked && "placed" in looked ? fromPlacement(kind, row, ts, looked.placed, madeAt) : [];
      if (cs.length === 0) {
        const why = looked && "unsure" in looked ? `${looked.unsure}` : "nothing it could change";
        const lead = kind === "discs" || kind === "numbers" ? "the folders and file names don't say, and " : "";
        db.prepare("UPDATE library_findings SET unsure = ?, unsure_sig = ?, ticked = 0, error = NULL WHERE id = ?")
          .run(`Couldn't be sure: ${lead}${why}. ${FILES_SAY}`, sigOf(ts), id);
        return;
      }
      // an album artist changes every song's id, hidden ones too: all of the album's files move
      const album = dataOf<AlbumData>(row)!.album;
      const files = kind === "singer"
        ? (db.prepare("SELECT upstream_id u FROM tracks WHERE album_work_id = ? AND upstream_id IS NOT NULL").all(album) as { u: string }[]).map((r) => r.u)
        : [];
      db.transaction(() => {
        deps.corrections.add(cs);
        markForMove(db, [...cs.map((c) => c.upstreamId), ...files]);
        markFixed(id);
      })();
      corrected = true;
    });
  }

  /**
   * Take back one fix's corrections: the files' own tags count again, a sync follows, and what a
   * person attached moves back. The finding returns if the problem is still there.
   */
  async function undoCorrection(id: string): Promise<boolean> {
    const found = await lock.run(async () => {
      const r = rowOf(id);
      const hidden = r?.kind === "extras" && r.fixed_at !== null ? dataOf<ExtrasData>(r)?.hidden ?? [] : [];
      if (hidden.length > 0) {
        // the copies come back; what moved to the real songs stays there, on the better copy
        db.transaction(() => {
          for (const copy of hidden) store.setTrackHidden(copy, false);
          db.prepare("DELETE FROM library_findings WHERE id = ?").run(id);
        })();
        return true;
      }
      if (!deps.corrections.listByFinding().has(id)) return false;
      db.transaction(() => {
        markForMove(db, deps.corrections.removeFinding(id).map((c) => c.upstreamId));
        db.prepare("DELETE FROM library_findings WHERE id = ?").run(id);
      })();
      return true;
    });
    if (!found) return false;
    await deps.resync();
    return true;
  }

  /**
   * "Check online": is the song on the release its tags name? On it, it is a guest track the
   * credit does not show: it goes back on its album at the run's sync. Not on it: it is listed for
   * fixing in the files. No sure release: say so, as the other lookups do.
   */
  async function checkOnline(id: string): Promise<void> {
    const row = rowOf(id);
    const d = row ? dataOf<MisfiledData>(row) : null;
    if (!row || !d) return;
    const album = store.listAlbums().find((a) => a.missingSince === null && a.albumArtist === d.albumArtist && a.title === d.album);
    const r = await deps.releaseTitles({ albumArtist: d.albumArtist, title: d.album, trackCount: album?.trackCount ?? 0 });
    await lock.run(async () => {
      const now = rowOf(id);
      if (!now || now.fixed_at !== null) return;
      if ("unsure" in r) {
        db.prepare("UPDATE library_findings SET unsure = ?, unsure_sig = ?, ticked = 0, error = NULL WHERE id = ?")
          .run(`Couldn't be sure: ${r.unsure}. ${FILES_SAY}`, d.upstreamId, id);
        return;
      }
      const on = r.titles.some((t) => normaliseTitle(t) === normaliseTitle(d.title));
      db.transaction(() => {
        setVerdict(db, d.upstreamId, on ? "member" : "not");
        if (on) {
          markForMove(db, [d.upstreamId]);
          markFixed(id);
          corrected = true;
        } else {
          db.prepare("UPDATE library_findings SET data = ?, ticked = 0, error = NULL WHERE id = ?")
            .run(JSON.stringify({ ...d, not: true }), id);
        }
      })();
    });
  }

  async function fixOne(id: string): Promise<void> {
    const row = rowOf(id);
    if (!row || row.fixed_at !== null) return;
    fixing = id;
    try {
      if (row.kind === "files" || row.kind === "stray") {
        return;
      } else if (row.kind === "playlist") {
        await lock.run(async () => {
          const now = rowOf(id);
          if (!now || now.fixed_at !== null) return;
          addPlaylist(db, dataOf<FileData>(now)!.path);
          markFixed(id);
        });
      } else if (row.kind === "misfiled") {
        await checkOnline(id);
      } else if (ALBUM_KINDS.includes(row.kind)) {
        await fixCorrection(id, row.kind as AlbumKind);
      } else if (row.kind === "merge") {
        await undoMerge(row);
      } else if (row.kind === "extras") {
        await lock.run(async () => {
          const now = rowOf(id);
          if (!now || now.fixed_at !== null) return;
          const hidden = hideExtras(dataOf<ExtrasData>(now)?.pairs ?? []);
          if (hidden.length === 0) { markError(id, UNREAD); return; }
          db.transaction(() => {
            // after markFixed, which clears a finding's data: Undo reads the copies hidden from it
            markFixed(id);
            db.prepare("UPDATE library_findings SET data = ? WHERE id = ?").run(JSON.stringify({ ...dataOf<ExtrasData>(now)!, hidden }), id);
          })();
        });
      } else if (row.kind === "copies") {
        await lock.run(async () => {
          // read again under the lock: a sync while this waited may have made it stale
          const now = rowOf(id);
          if (!now || now.fixed_at !== null) return;
          if (lastSeen === null) { markError(id, NOT_YET); return; }
          // nothing removed: its real copies were not read (a source offline) -- not fixed
          if (removeCopies(dataOf<CopiesData>(now)?.tracks ?? [], lastSeen) === 0) markError(id, UNREAD);
          else markFixed(id);
        });
      } else {
        // the lookup is slow and network-bound, so it does not hold the catalogue lock; its
        // writes go through the art cache's own lock
        const outcome = await deps.findCover(id.slice("cover:".length));
        await lock.run(async () => {
          const now = rowOf(id);
          if (!now || now.fixed_at !== null) return;
          if (outcome === "replaced") markFixed(id);
          else markError(id, outcome === "leftAlone" ? NOT_SURE : outcome === "notAsked" ? BY_HAND : NO_ANSWER);
        });
      }
    } catch (e) {
      markError(id, e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * Fix these findings, one at a time, merges first. One run at a time: ids asked for while one
   * goes join it. A finding gone by its turn (an undo or a sync made it stale) is skipped, never
   * fixed. `onStep` hears each id as it starts.
   */
  function fix(ids: string[], opts: { again?: boolean; onStep?: (id: string) => void } = {}): Promise<void> {
    const { onStep } = opts;
    // What only the files can fix is never fixed. A fix that could not be sure waits for its album
    // to change, unless its own button asks again.
    const asked = ids.filter((id) => {
      const r = rowOf(id);
      if (!r || r.left_at !== null || r.kind === "files" || (r.kind === "misfiled" && dataOf<MisfiledData>(r)?.not === true)) return false;
      // a playlist is added only by its own Add: a run of several (Fix all, Fix ticked) never adds one
      if (r.kind === "stray" || (r.kind === "playlist" && ids.length !== 1)) return false;
      return opts.again === true || r.unsure === null;
    });
    for (const id of asked) queued.add(id);
    if (running) return running;
    running = (async () => {
      // Yield first: a run with nothing to do would otherwise finish, and clear `running`, before
      // `running` is even assigned -- leaving it holding a finished run that every later fix is
      // handed back, so nothing ever ran again (found 2026-10-23).
      await Promise.resolve();
      try {
        for (;;) {
          const next = rowsOf().filter((r) => queued.has(r.id) && r.fixed_at === null)
            .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.subject.localeCompare(b.subject))[0];
          if (!next) break;
          queued.delete(next.id);
          onStep?.(next.id);
          await fixOne(next.id);
          // a fix holds the thread, and an idle lock hands over without one: the server answers
          // (the wall, /api/stream) between findings, not only once the whole run is done
          await new Promise<void>((r) => setImmediate(r));
        }
        // the corrections kept along the way take at one sync, whose check moves their files
        if (corrected) {
          corrected = false;
          fixing = null;
          await deps.resync();
        }
      } finally {
        queued.clear();
        fixing = null;
        running = null;
      }
    })();
    return running;
  }

  /** "Add all": every playlist file offered, made into a playlist. How many were added. */
  async function addAll(): Promise<number> {
    return lock.run(async () => {
      let n = 0;
      for (const r of rowsOf()) {
        if (r.kind !== "playlist" || r.fixed_at !== null) continue;
        try {
          addPlaylist(db, dataOf<FileData>(r)!.path);
          markFixed(r.id);
          n++;
        } catch (e) {
          markError(r.id, e instanceof Error ? e.message : String(e));
        }
      }
      return n;
    });
  }

  /** "Ignore" on a playlist file: remembered, so it is not suggested again. False: no such finding. */
  function ignoreFile(id: string): boolean {
    const r = rowOf(id);
    if (!r || !FILE_KINDS.includes(r.kind) || r.fixed_at !== null) return false;
    db.transaction(() => {
      ignorePlaylistFile(db, dataOf<FileData>(r)!.path);
      db.prepare("DELETE FROM library_findings WHERE id = ?").run(id);
    })();
    return true;
  }

  /**
   * "Leave it": a person has looked and it is fine as it is. Off the list and out of Fix all until
   * what it found changes. Not a playlist file: those have Add and Ignore. False: no such finding.
   */
  function leave(id: string): boolean {
    const r = rowOf(id);
    if (!r || FILE_KINDS.includes(r.kind) || r.fixed_at !== null || r.left_at !== null) return false;
    db.prepare("UPDATE library_findings SET left_at = ?, left_sig = ?, ticked = 0 WHERE id = ?")
      .run(new Date().toISOString(), leftSig(r.kind, dataOf(r)), id);
    return true;
  }

  /** "List again": a left finding back on the list at once, unticked. False: none left by that id. */
  function listAgain(id: string): boolean {
    return db.prepare("UPDATE library_findings SET left_at = NULL, left_sig = NULL WHERE id = ? AND left_at IS NOT NULL")
      .run(id).changes > 0;
  }

  /** A new library's summary, seen: it goes. */
  function summarySeen(sourceId: number): void { forgetSummary(db, sourceId); }
  function summaryOpened(sourceId: number): void { markOpened(db, sourceId); }

  return { run, state, tick, fix, undoCorrection, addAll, ignoreFile, leave, listAgain, summarySeen, summaryOpened };
}

/** Seconds as m:ss. */
function mmss(s: number): string {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}
