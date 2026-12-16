import type { Database } from "../db/index.js";
import type { UpstreamAlbum, UpstreamTrack } from "../library/types.js";

export type Field = "artist" | "albumArtist" | "disc" | "track" | "title";

/**
 * One of the Shelf's own corrections to what the music index says about a file. The Shelf can
 * only read the NAS, so a Library check fix that changes a song's artist, album artist, disc or
 * number is kept here and applied at every sync (spec 2026-10-23, "Shelf-side corrections").
 */
export interface Correction {
  upstreamId: string;
  field: Field;
  value: string;
  /** The file's tag the correction replaced. Once the tag differs, the file was fixed at the source. */
  was: string;
  findingId: string;
  madeAt: string;
}

interface Row { upstream_id: string; field: Field; value: string; was: string; finding_id: string; made_at: string }
const fromRow = (r: Row): Correction =>
  ({ upstreamId: r.upstream_id, field: r.field, value: r.value, was: r.was, findingId: r.finding_id, madeAt: r.made_at });

export function createCorrections(db: Database) {
  const forFile = db.prepare("SELECT * FROM library_corrections WHERE upstream_id = ?");
  const drop = db.prepare("DELETE FROM library_corrections WHERE upstream_id = ? AND field = ?");

  function add(cs: readonly Correction[]): void {
    // a field already corrected keeps the file's own tag as what it replaced: the later fix saw
    // the corrected value, not the tag, and the tag is what says the file was fixed at the source
    const put = db.prepare(`INSERT INTO library_corrections (upstream_id, field, value, was, finding_id, made_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (upstream_id, field) DO UPDATE SET value = excluded.value, finding_id = excluded.finding_id, made_at = excluded.made_at`);
    db.transaction(() => { for (const c of cs) put.run(c.upstreamId, c.field, c.value, c.was, c.findingId, c.madeAt); })();
  }

  function removeFinding(findingId: string): Correction[] {
    const rows = (db.prepare("SELECT * FROM library_corrections WHERE finding_id = ?").all(findingId) as Row[]).map(fromRow);
    db.prepare("DELETE FROM library_corrections WHERE finding_id = ?").run(findingId);
    return rows;
  }

  function listByFinding(): Map<string, Correction[]> {
    const out = new Map<string, Correction[]>();
    for (const r of db.prepare("SELECT * FROM library_corrections ORDER BY made_at, upstream_id").all() as Row[]) {
      out.set(r.finding_id, [...(out.get(r.finding_id) ?? []), fromRow(r)]);
    }
    return out;
  }

  /**
   * The album and its tracks as the Shelf believes them. A correction whose file no longer says
   * what it replaced is dropped, and the file's own tag wins. An album artist is per album: it
   * applies when the album's corrected tracks agree on it.
   */
  function apply(up: UpstreamAlbum, tracks: readonly UpstreamTrack[]): { up: UpstreamAlbum; tracks: UpstreamTrack[] } {
    const albumArtists: (string | null)[] = [];
    const out = tracks.map((t) => {
      const next = { ...t };
      let albumArtist: string | null = null;
      for (const c of (forFile.all(t.upstreamId) as Row[]).map(fromRow)) {
        const now = c.field === "albumArtist" ? up.albumArtist : String(t[c.field]);
        if (now !== c.was) { drop.run(c.upstreamId, c.field); continue; }
        if (c.field === "artist") next.artist = c.value;
        else if (c.field === "disc") next.disc = Number(c.value);
        else if (c.field === "track") next.track = Number(c.value);
        else if (c.field === "title") next.title = c.value;
        else albumArtist = c.value;
      }
      albumArtists.push(albumArtist);
      return next;
    });
    // the album's corrected songs agree: a song the fix never saw (hidden, or added since) does
    // not undo it (final review I1); two that disagree leave the file's own
    const given = new Set(albumArtists.filter((a): a is string => a !== null));
    const [only] = given;
    return { up: given.size === 1 ? { ...up, albumArtist: only! } : up, tracks: out };
  }

  return { add, removeFinding, listByFinding, apply };
}
