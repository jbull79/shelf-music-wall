import type { Database } from "better-sqlite3";
import { trustedAlbums } from "./trust.js";
import type { CatalogAlbum, createCatalogStore } from "./store.js";
import { repointWorkId } from "./repoint.js";
import type { CatalogTrack } from "./store.js";
import { albumWorkId, normaliseTitle, trackWorkId } from "./workId.js";

export interface AlbumMergeRule {
  titleNormalised: string;
  albumArtist: string;
  decidedAt: string;
}

export interface MergeProposal {
  /** The most common raw spelling among the fragments, for display. */
  title: string;
  titleNormalised: string;
  fragments: CatalogAlbum[];
  /** Shown as evidence, never used as a gate -- see the note in createAlbumMerges. */
  distinctCovers: number;
  /** What confirming would file them under. */
  suggestedArtist: string;
  /** Other names the person might file it under: the artists seen, then Various Artists. */
  artistChoices: string[];
}

export const VARIOUS_ARTISTS = "Various Artists";

/** "Various Artists" and its short forms, already normalised. */
const isVarious = (k: string): boolean => k === normaliseTitle(VARIOUS_ARTISTS) || k === "va" || k === "various";

/** Who sings, with guests dropped and spelling folded: "Queen feat. X" and "queen" agree. */
export const performer = (name: string): string =>
  normaliseTitle(name.replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/i, ""));

/**
 * Whether a song's artist names the album's artist: the artist alone, or among the names a credit
 * joins ("Queen with Elton John", "David Bowie & Queen", "Queen + Paul Rodgers"). A guest credit is
 * the artist singing; another act is not (Californication by the Red Hot Chili Peppers, tagged as
 * on Queen's Greatest Hits, 2026-10-24), nor is a name that merely contains it ("Queens Of The
 * Stone Age").
 */
export function namesArtist(albumArtist: string, artist: string): boolean {
  const own = performer(albumArtist);
  if (own === "") return false;
  if (performer(artist) === own) return true;
  return artist.split(/\s*(?:\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\bvs\.?|&|\+|\band\b|,|;|\/|\bx\b)\s*/i)
    .some((name) => normaliseTitle(name) === own);
}

/** What `isWholeAlbum` needs from a track. */
export interface WholeAlbumTrack { artist: string; disc: number; track: number }

/**
 * A whole album by its own artist: at least four songs, a real album artist who sings every
 * one (a guest credit naming them counts: `namesArtist`), numbered from 1 -- or from 2, a rip that lost its first song -- and covering at least
 * half of its numbered range. Such an album is never a piece of anyone else's, and a merge rule
 * decided for other albums of the same title does not reach it (the owner, 2026-09-30: Queen's
 * Platinum Collection and a lone Louis Armstrong song "ARE NOT in the same album"; nor are
 * ABBA's Gold and Status Quo's).
 *
 * Four, because a one-song-per-artist split never gets there and a real album almost always
 * does. The range, because an artist with several songs in a chart compilation (Post Malone
 * at 3, 17, 42, 60 and 88 of the Billboard Hot 100) would otherwise pass for an album. From 2,
 * because Shania Twain's Greatest Hits is songs 2 to 21 and Queen's is nine songs from 2, both
 * still theirs (shelf, 2026-10-21); no further, because one act's run inside a soundtrack,
 * a split release or a live compilation (songs 5 to 8, or 9 to 16) covers its range too, and is
 * the compilation's (final review C3).
 */
export function isWholeAlbum(albumArtist: string, tracks: readonly WholeAlbumTrack[]): boolean {
  const own = performer(albumArtist);
  if (tracks.length < 4 || own === "" || isVarious(own)) return false;
  if (!tracks.every((t) => namesArtist(albumArtist, t.artist))) return false;
  const byDisc = new Map<number, number[]>();
  for (const t of tracks) if (t.track > 0) byDisc.set(t.disc || 1, [...(byDisc.get(t.disc || 1) ?? []), t.track]);
  const numbered = [...byDisc.values()].flat().length;
  const span = [...byDisc.values()].reduce((sum, ns) => sum + Math.max(...ns), 0);
  const fromStart = [...byDisc.values()].some((ns) => Math.min(...ns) <= 2);
  return numbered > 0 && fromStart && numbered >= span / 2;
}

/** Whether a title-wide merge rule filing under `ruleArtist` should reach this album. */
export function ruleReaches(ruleArtist: string, albumArtist: string, tracks: readonly WholeAlbumTrack[]): boolean {
  return !isWholeAlbum(albumArtist, tracks) || performer(albumArtist) === performer(ruleArtist);
}

/**
 * One album of a ruled title as it stands with no rule: the pieces the library reports under one
 * id, which are one row in the catalogue and one album in Merges. A rule is decided per album,
 * never per piece: an album is what the person saw when they confirmed, and all `confirm` can
 * see, and the sync has to decide what `confirm` decided (final review, 2026-10-21).
 */
export interface MergeAlbum { albumArtist: string; title: string; mbid: string | null; tracks: readonly WholeAlbumTrack[] }

/**
 * Where a rule files an album: under this album artist and release id, its songs' own recording
 * ids dropped, as a rule drops them. `null` is the album's own filing: its ids from its own tags,
 * exactly as with no rule.
 */
export type Filing = { albumArtist: string; mbid: string | null } | null;

/**
 * Which of one title's albums are one artist's own album that the library split up: grouped by
 * album artist, every song sung by that artist, and together a whole album. Navidrome reported
 * Springsteen's Greatest Hits as six albums of one to four songs; none is whole alone, so a
 * "greatest hits" rule took them all (shelf, 2026-10-21). Not the rule's own artist: a rule
 * naming them is a person saying their pieces are one album, so it files them as any rule does.
 * Returns each group's indexes.
 */
export function ownAlbumsInPieces(ruleArtist: string, albums: readonly MergeAlbum[]): number[][] {
  const rule = performer(ruleArtist);
  const groups = new Map<string, number[]>();
  albums.forEach((a, i) => {
    const own = performer(a.albumArtist);
    if (own === "" || isVarious(own) || own === rule || !a.tracks.every((t) => namesArtist(a.albumArtist, t.artist))) return;
    groups.set(own, [...(groups.get(own) ?? []), i]);
  });
  return [...groups.values()].filter((idx) => isWholeAlbum(albums[idx[0]!]!.albumArtist, idx.flatMap((i) => albums[i]!.tracks)));
}

/**
 * How a rule filing one title under `ruleArtist` files each of its albums -- the one decision the
 * sync and `confirm` both take, so the ids `confirm` moves stars onto are the ids the sync makes.
 *
 * - An album whole by its own artist keeps its own ids (`ruleReaches`).
 * - One artist's albums that together make a whole album (`ownAlbumsInPieces`) are filed as one:
 *   onto the biggest of them that is whole alone, whose ids never change -- changing an album's
 *   id leaves its stars behind -- or, with none whole alone, under that artist with the release
 *   ids dropped, as a rule files its album.
 * - The rest goes to the rule.
 */
export function fileUnderRule(ruleArtist: string, albums: readonly MergeAlbum[]): Filing[] {
  const toRule = { albumArtist: ruleArtist, mbid: null };
  const out: Filing[] = albums.map((a) => (ruleReaches(ruleArtist, a.albumArtist, a.tracks) ? toRule : null));
  // biggest first; between equals, the same one whichever order the albums came in
  const id = (a: MergeAlbum): string => albumWorkId({ mbid: a.mbid, albumArtist: a.albumArtist, album: a.title });
  const biggest = (idx: number[]): MergeAlbum => idx.map((i) => albums[i]!)
    .sort((a, b) => b.tracks.length - a.tracks.length || (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0))[0]!;
  for (const idx of ownAlbumsInPieces(ruleArtist, albums)) {
    const whole = idx.filter((i) => out[i] === null);
    const home = biggest(whole.length > 0 ? whole : idx);
    const joined = { albumArtist: home.albumArtist, mbid: whole.length > 0 ? home.mbid : null };
    for (const i of idx) if (out[i] !== null) out[i] = joined;
  }
  return out;
}

/**
 * Who to file a merged album under.
 *
 * Decided from who performs the songs, not from the album-artist tags: Atom Heart Mother came
 * as two pieces, one tagged album artist "Various Artists", yet every song is Pink Floyd's, and
 * filing it under Various Artists was plainly wrong (the owner, 2026-09-29). So: one performer across
 * every song -> them; otherwise one real album artist across the pieces -> them; otherwise it is
 * a compilation. The choices offer every name seen, most-used first, then Various Artists.
 */
export function artistFor(albumArtists: readonly string[], trackArtists: readonly string[]): { suggested: string; choices: string[] } {
  const count = (names: readonly string[]): Map<string, { name: string; n: number }> => {
    const m = new Map<string, { name: string; n: number }>();
    for (const name of names) {
      const k = normaliseTitle(name);
      if (k === "") continue;
      const e = m.get(k);
      if (e) e.n++; else m.set(k, { name, n: 1 });
    }
    return m;
  };
  const performers = count(trackArtists);
  const albumNames = count(albumArtists);
  const realAlbum = [...albumNames.entries()].filter(([k]) => !isVarious(k));

  let suggested = VARIOUS_ARTISTS;
  if (performers.size === 1 && !isVarious([...performers.keys()][0]!)) suggested = [...performers.values()][0]!.name;
  else if (realAlbum.length === 1) suggested = realAlbum[0]![1].name;

  const seen = new Map<string, { name: string; n: number }>();
  for (const [k, v] of [...albumNames, ...performers]) {
    if (isVarious(k)) continue;
    const e = seen.get(k);
    if (e) e.n += v.n; else seen.set(k, { ...v });
  }
  const choices = [suggested, ...[...seen.values()].sort((a, b) => b.n - a.n).map((v) => v.name), VARIOUS_ARTISTS]
    .filter((name, i, all) => all.findIndex((x) => normaliseTitle(x) === normaliseTitle(name)) === i)
    .slice(0, 8);
  return { suggested, choices };
}

/**
 * What a person needs to answer "one album or several?" (the owner, 2026-09-29: "there isn't enough
 * info in these to make a decision"). The title alone cannot say; these usually can.
 *
 * - `folders`: where the pieces' files live. One folder is almost always one album.
 * - `clash`: two songs claiming the same disc and track number. One album cannot have two
 *   track 1s, so a clash points to different albums sharing a title ("Greatest Hits").
 * - `fits`: the track numbers, put together, run 1..N with no gaps or repeats -- the shape of
 *   one album that was split up.
 */
export interface MergeEvidence {
  folders: string[]; clash: boolean; fits: boolean; trackTotal: number;
  /** The songs that share a number, so a person sees which (the owner, 2026-10-24). */
  clashes: { disc: number; track: number; songs: { title: string; artist: string }[] }[];
  /** When every piece is a different artist singing their own songs: those artists, and how
   *  many songs each -- different albums that share a title, not one album mis-labelled. */
  ownAlbums: { artist: string; songs: number }[] | null;
}

type EvidenceTrack = Pick<CatalogTrack, "disc" | "track" | "path"> & { title?: string; artist?: string };

export function mergeEvidence(tracks: readonly EvidenceTrack[], pieces?: readonly { albumArtist: string; tracks: readonly EvidenceTrack[] }[]): MergeEvidence {
  const folders = [...new Set(tracks.map((t) => (t.path ?? "").split("/").slice(0, -1).join("/")).filter((f) => f !== ""))].sort();
  const seen = new Set<string>();
  let clash = false;
  for (const t of tracks) {
    if (!t.track) continue;
    const k = `${t.disc || 1}:${t.track}`;
    if (seen.has(k)) clash = true;
    seen.add(k);
  }
  // Per disc, numbers 1..n with nothing missing.
  const byDisc = new Map<number, number[]>();
  for (const t of tracks) if (t.track) byDisc.set(t.disc || 1, [...(byDisc.get(t.disc || 1) ?? []), t.track]);
  const fits = !clash && tracks.length > 1 && byDisc.size > 0
    && [...byDisc.values()].every((ns) => ns.length === Math.max(...ns) && Math.min(...ns) === 1);
  const at = new Map<string, EvidenceTrack[]>();
  for (const t of tracks) if (t.track) at.set(`${t.disc || 1}:${t.track}`, [...(at.get(`${t.disc || 1}:${t.track}`) ?? []), t]);
  const clashes = [...at.values()].filter((ts) => ts.length > 1).slice(0, 3).map((ts) => ({
    disc: ts[0]!.disc || 1, track: ts[0]!.track,
    songs: ts.map((t) => ({ title: t.title ?? "", artist: t.artist ?? "" })),
  }));
  const owners = pieces?.map((p) => p.albumArtist) ?? [];
  const ownAlbums = pieces && pieces.length >= 2
    && new Set(owners.map(performer)).size === pieces.length
    && pieces.every((p) => performer(p.albumArtist) !== "" && !isVarious(performer(p.albumArtist))
      && p.tracks.every((t) => namesArtist(p.albumArtist, t.artist ?? "")))
    ? pieces.map((p) => ({ artist: p.albumArtist, songs: p.tracks.length }))
    : null;
  return { folders, clash, fits, trackTotal: tracks.length, clashes, ownAlbums };
}

/**
 * The ids a filing gives an album and its songs, computed with the same functions `runSync`
 * files with, so a confirmation and the sync that follows it cannot disagree.
 *
 * A rule's filing drops the release and recording MBIDs. A fragment carrying its own release
 * MBID would otherwise keep an `mb:` id and refuse to join the others -- and a person saying
 * "these are one album" is a stronger statement than a release id the tagger happened to write.
 */
export const filedIds = {
  album: (filing: Filing, a: { albumArtist: string; title: string; mbid?: string | null }): string =>
    albumWorkId({ mbid: filing ? filing.mbid : a.mbid ?? null, albumArtist: filing?.albumArtist ?? a.albumArtist, album: a.title }),
  track: (filing: Filing, a: { albumArtist: string; title: string }, t: { mbid?: string | null; disc: number; track: number; title: string }): string =>
    trackWorkId({
      mbid: filing ? null : t.mbid ?? null, albumArtist: filing?.albumArtist ?? a.albumArtist, album: a.title,
      disc: t.disc, track: t.track, title: t.title,
    }),
};

/**
 * Merge rules: the reading and writing side of `album_merges`.
 *
 * Deliberately proposes on a title collision alone, with the cover art shown beside it rather
 * than required. Gating on shared art was tried and measured: "Billboard Hot 100 Singles
 * Chart" has 78 fragments and 78 different covers -- every track carries its own embedded
 * sleeve -- so the gate would refuse exactly the worst case, and it cannot tell that case
 * apart from "Greatest Hits", which is four albums with four covers and genuinely four
 * different records. Only a person knows the difference, so only a person decides.
 */
export function createAlbumMerges(deps: {
  db: Database;
  store: ReturnType<typeof createCatalogStore>;
}) {
  const { db, store } = deps;

  const decided = (): Map<string, string | null> =>
    new Map((db.prepare("SELECT title_normalised, album_artist FROM album_merges").all() as
      { title_normalised: string; album_artist: string | null }[])
      .map((r) => [r.title_normalised, r.album_artist]));

  /** Every album of these titles, by title, hidden ones too: the sync files those as well. */
  const albumTitles = db.prepare("SELECT work_id, title FROM albums");
  function albumsTitled(keys: ReadonlySet<string>): Map<string, CatalogAlbum[]> {
    const out = new Map<string, CatalogAlbum[]>();
    for (const r of albumTitles.all() as { work_id: string; title: string }[]) {
      const key = normaliseTitle(r.title);
      if (keys.has(key)) out.set(key, [...(out.get(key) ?? []), store.getAlbum(r.work_id)!]);
    }
    return out;
  }
  /** An album as a rule decides it: the songs the library reports on it now, hidden ones too. */
  const mergeAlbum = (a: CatalogAlbum, tracks: readonly CatalogTrack[]): MergeAlbum => ({
    albumArtist: a.albumArtist, title: a.title, mbid: a.mbid ?? null, tracks: tracks.filter((t) => t.missingSince === null),
  });
  /** What `repointWorkId` moves: a star, a playlist entry, the queue, the history. */
  const pointedAt = db.prepare(`SELECT 1 FROM (
    SELECT work_id FROM stars UNION ALL SELECT work_id FROM playlist_items
    UNION ALL SELECT work_id FROM queue UNION ALL SELECT work_id FROM play_history
  ) WHERE work_id = ? LIMIT 1`);
  /** A relink proposal is the person's question about that album, and it does not move. */
  const inRelink = db.prepare("SELECT 1 FROM relink_candidates WHERE missing_work_id = ? LIMIT 1");
  const liveAlbum = db.prepare("SELECT 1 FROM albums WHERE work_id = ? AND missing_since IS NULL");
  const liveTrack = db.prepare("SELECT 1 FROM tracks WHERE work_id = ? AND missing_since IS NULL");

  /**
   * One title's fragments, split so a whole album by its own artist is never offered as a piece
   * of someone else's -- see `isWholeAlbum`. Other pieces join a whole album only when its artist
   * sings on them (Frank's Various Artists piece of Amy Winehouse songs still does). Whole albums
   * of the same artist stay together (two spellings of one band). Whatever is left over is
   * suggested among itself, as before: a soundtrack split one song per artist has no whole album
   * in it, so nothing about it changes.
   */
  function splitWholeAlbums(fragments: CatalogAlbum[]): CatalogAlbum[][] {
    const tracksOf = new Map(fragments.map((f) => [f.workId, store.listTracks(f.workId)]));
    const artistsOf = new Map(fragments.map((f) => [f.workId, new Set(tracksOf.get(f.workId)!.map((t) => performer(t.artist)))]));
    const whole = new Map<string, CatalogAlbum[]>();
    const rest: CatalogAlbum[] = [];
    for (const f of fragments) {
      const own = performer(f.albumArtist);
      // judged on the songs that name its artist: one mis-tagged song does not make Queen's
      // Greatest Hits a piece of the loose songs (2026-10-24, as the sync judges it)
      const sung = tracksOf.get(f.workId)!.filter((t) => namesArtist(f.albumArtist, t.artist));
      if (isWholeAlbum(f.albumArtist, sung)) whole.set(own, [...(whole.get(own) ?? []), f]);
      else rest.push(f);
    }
    if (whole.size === 0) return [fragments];
    const groups = [...whole.entries()].map(([own, g]) => ({ own, g: [...g] }));
    const leftover: CatalogAlbum[] = [];
    for (const f of rest) {
      const home = groups.find(({ own }) => artistsOf.get(f.workId)!.has(own));
      if (home) home.g.push(f);
      else leftover.push(f);
    }
    return [...groups.map(({ g }) => g), leftover];
  }

  return {
    /** Confirmed merges only. Dismissals are decisions too, but they are not rules. */
    rules(): AlbumMergeRule[] {
      return (db.prepare(
        "SELECT title_normalised, album_artist, decided_at FROM album_merges "
        + "WHERE album_artist IS NOT NULL ORDER BY decided_at",
      ).all() as { title_normalised: string; album_artist: string; decided_at: string }[])
        .map((r) => ({
          titleNormalised: r.title_normalised, albumArtist: r.album_artist, decidedAt: r.decided_at,
        }));
    },

    /** The shape `runSync` wants: normalised title -> the artist to file it under. */
    rulesMap(): Map<string, string> {
      return new Map(this.rules().map((r) => [r.titleNormalised, r.albumArtist]));
    },

    /**
     * Title collisions worth deciding about, worst first.
     *
     * Ordered by fragment count because the wall is unusable at 4000 spines and fine at 600:
     * the first twenty decisions do most of that work, so those are the ones to meet first.
     */
    propose(limit = 50): MergeProposal[] {
      const answered = decided();
      // a carefully tagged album is never part of one: its release id says what belongs to it
      // (spec 2026-10-24, trusted albums)
      const trusted = trustedAlbums(db);
      const groups = new Map<string, CatalogAlbum[]>();
      for (const album of store.listAlbums()) {
        if (album.missingSince !== null || trusted.has(album.workId)) continue;
        const key = normaliseTitle(album.title);
        if (key === "" || answered.has(key)) continue;
        const group = groups.get(key);
        if (group) group.push(album);
        else groups.set(key, [album]);
      }

      const proposals: MergeProposal[] = [];
      for (const [key, fragments] of [...groups].flatMap(([k, g]) => splitWholeAlbums(g).map((p) => [k, p] as const))) {
        if (fragments.length < 2) continue;

        // The raw spellings can differ ("Now 42" / "NOW 42"); show the commonest.
        const spellings = new Map<string, number>();
        for (const f of fragments) spellings.set(f.title, (spellings.get(f.title) ?? 0) + 1);
        const title = [...spellings.entries()].sort((a, b) => b[1] - a[1])[0]![0];

        const tracks = fragments.flatMap((f) => store.listTracks(f.workId));
        const { suggested, choices } = artistFor(fragments.map((f) => f.albumArtist), tracks.map((t) => t.artist));
        proposals.push({
          title,
          titleNormalised: key,
          fragments,
          distinctCovers: new Set(fragments.map((f) => f.artHash)).size,
          suggestedArtist: suggested,
          artistChoices: choices,
        });
      }

      return proposals
        .sort((a, b) => b.fragments.length - a.fragments.length || a.title.localeCompare(b.title))
        .slice(0, limit);
    },

    /**
     * Records the decision and moves anything already attached to a fragment onto the album
     * the next sync will produce.
     *
     * Decided as the sync decides (`fileUnderRule`), over the same albums -- every one the
     * library reports under the title, hidden ones too, which the sync files as well -- with the
     * ids computed by the same functions, so the rule and the repointing cannot disagree about
     * where things land. A hidden album is left as it is, as it always was. A missing album is
     * not the library's now: the sweep after the sync (`retireMergedFragments`) moves what
     * points at it onto the songs the sync filed.
     */
    confirm(title: string, albumArtist: string): { moved: number; retired: number } {
      const key = normaliseTitle(title);
      const artist = albumArtist.trim() === "" ? VARIOUS_ARTISTS : albumArtist.trim();
      if (key === "") return { moved: 0, retired: 0 };

      let moved = 0;
      let retired = 0;
      const tx = db.transaction(() => {
        db.prepare(
          "INSERT INTO album_merges (title_normalised, album_artist) VALUES (?, ?) "
          + "ON CONFLICT(title_normalised) DO UPDATE SET album_artist = excluded.album_artist, "
          + "decided_at = datetime('now')",
        ).run(key, artist);

        const albums = (albumsTitled(new Set([key])).get(key) ?? []).filter((a) => a.missingSince === null);
        const tracksOf = albums.map((a) => store.listTracks(a.workId, { includeHidden: true }));
        const filings = fileUnderRule(artist, albums.map((a, i) => mergeAlbum(a, tracksOf[i]!)));
        albums.forEach((fragment, i) => {
          const filing = filings[i] ?? null;
          // a hidden album counts in the decision, but stays as it is: hiding it was a ruling
          if (filing === null || fragment.hiddenAt !== null) return;
          const filedAlbumId = filedIds.album(filing, fragment);
          if (fragment.workId !== filedAlbumId) {
            repointWorkId(db, fragment.workId, filedAlbumId);
            moved++;
          }
          for (const t of tracksOf[i]!) {
            const filedTrackId = filedIds.track(filing, fragment, t);
            if (t.workId === filedTrackId) continue;
            repointWorkId(db, t.workId, filedTrackId);
            moved++;
            // An album keeping its id (the rule's own, or its artist's home) keeps its rows; a
            // song on it whose id changes goes, as a fragment's rows go below.
            if (fragment.workId === filedAlbumId) db.prepare("DELETE FROM tracks WHERE work_id = ?").run(t.workId);
          }
          if (fragment.workId === filedAlbumId) return;

          // The fragment rows go now, rather than being left to the next sync to stamp
          // missing.
          //
          // Leaving them is what "still shows hundreds of the same album" looks like: a
          // missing album keeps rendering on the shelf, greyed, which is right for music that
          // has genuinely gone and wrong for an id that has merely been superseded. Retiring
          // 84 of them at once would also trip the mass-expiry guard, leaving them on screen
          // until someone answered a question they should never have been asked.
          //
          // This is a removal a person has explicitly confirmed, which the never-hard-delete
          // rule permits -- the rule governs what the system decides on its own. Nothing is
          // lost: the same files come back attached to the merged album on the next sync,
          // which is why confirming asks for one immediately.
          db.prepare("DELETE FROM tracks WHERE album_work_id = ?").run(fragment.workId);
          db.prepare("DELETE FROM albums WHERE work_id = ?").run(fragment.workId);
          retired++;
        });
      });
      tx();
      return { moved, retired };
    },

    /**
     * Clears out fragments belonging to titles that have already been merged.
     *
     * `confirm` retires them as it goes, but rules confirmed before it did that left their
     * fragments behind for the sync to stamp missing -- and a missing album still draws a
     * greyed spine, so the shelf went on showing thousands of rows for albums that had been
     * put back together. This finishes the job.
     *
     * Not the system deciding that music is gone: every row it removes belongs to a title a
     * person explicitly merged, is not the merged album itself, and is already marked missing
     * because upstream no longer reports it under that id. It completes an action that was
     * authorised; it does not take a new one.
     *
     * Each is decided as the sync would decide it, were the library to report it again beside the
     * albums it does (`fileUnderRule`): an album of its own comes back under its id and stays.
     * What points at a fragment -- a star, a playlist entry, the queue, the history -- moves onto
     * the song the sync filed in its place. A fragment with something that cannot move (nothing
     * filed in its place, or a relink proposal naming it) stays, missing: never lost.
     */
    retireMergedFragments(): { retired: number } {
      const ruled = new Map(this.rules().map((r) => [r.titleNormalised, r.albumArtist]));
      if (ruled.size === 0) return { retired: 0 };

      let retired = 0;
      const tx = db.transaction(() => {
        for (const [key, albums] of albumsTitled(new Set(ruled.keys()))) {
          const artist = ruled.get(key)!;
          // not the merged album itself, nor one a person has hidden (as before: those stay)
          const gone = albums.filter((a) => a.missingSince !== null && a.hiddenAt === null
            && a.workId !== filedIds.album({ albumArtist: artist, mbid: null }, a));
          if (gone.length === 0) continue;
          const reported = albums.filter((a) => a.missingSince === null)
            .map((a) => mergeAlbum(a, store.listTracks(a.workId, { includeHidden: true })));
          for (const album of gone) {
            const tracks = store.listTracks(album.workId, { includeHidden: true });
            const filing = fileUnderRule(artist, [...reported, { ...mergeAlbum(album, []), tracks }]).at(-1) ?? null;
            if (filing === null) continue;
            const filedAlbumId = filedIds.album(filing, album);
            if (filedAlbumId === album.workId) continue;
            const songs = tracks.map((t) => ({ from: t.workId, to: filedIds.track(filing, album, t) }));
            if (inRelink.get(album.workId) !== undefined) continue;
            if (pointedAt.get(album.workId) !== undefined && liveAlbum.get(filedAlbumId) === undefined) continue;
            if (songs.some(({ from, to }) => pointedAt.get(from) !== undefined && liveTrack.get(to) === undefined)) continue;

            repointWorkId(db, album.workId, filedAlbumId);
            for (const { from, to } of songs) repointWorkId(db, from, to);
            db.prepare("DELETE FROM tracks WHERE album_work_id = ?").run(album.workId);
            db.prepare("DELETE FROM albums WHERE work_id = ?").run(album.workId);
            retired++;
          }
        }
      });
      tx();
      return { retired };
    },

    /** "These are genuinely different albums." Recorded so it is never proposed again. */
    dismiss(title: string): void {
      const key = normaliseTitle(title);
      if (key === "") return;
      db.prepare(
        "INSERT INTO album_merges (title_normalised, album_artist) VALUES (?, NULL) "
        + "ON CONFLICT(title_normalised) DO UPDATE SET album_artist = NULL, "
        + "decided_at = datetime('now')",
      ).run(key);
    },

    /** Undoes either decision, so the title is proposed again on the next look. */
    reopen(title: string): void {
      db.prepare("DELETE FROM album_merges WHERE title_normalised = ?").run(normaliseTitle(title));
    },
  };
}
