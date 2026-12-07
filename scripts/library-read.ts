// Read-only: what the Library check's kinds find in a copy of a wall's database, album by album.
//
// The baseline the check is measured against (docs/library-problems.md, 2026-10-23). It uses the
// check's own rules (packages/server/src/catalog/libraryKinds.ts), so a count that later differs
// is a library that changed, not two sets of rules drifting apart. Never point it at a live
// database: copy one first (better-sqlite3's backup), then
//   npx tsx scripts/library-read.ts /path/to/copy.db
import Database from "better-sqlite3";
import {
  discsNotNumbered, impossibleNumbers, isPlaceholder, oneSinger, songsNotNumbered, wrongArtists, type KindTrack,
} from "../packages/server/src/catalog/libraryKinds.js";
import { albumFolderOf, isTrusted } from "../packages/server/src/catalog/trust.js";
import { normaliseTitle } from "../packages/server/src/catalog/workId.js";

const db = new Database(process.argv[2]!, { readonly: true, fileMustExist: true });
const albums = db.prepare("SELECT work_id, album_artist, title FROM albums WHERE missing_since IS NULL ORDER BY album_artist, title")
  .all() as { work_id: string; album_artist: string; title: string }[];
const songs = db.prepare(`SELECT album_work_id a, upstream_id upstreamId, title, artist, disc_no disc, track_no track, path
  FROM tracks WHERE missing_since IS NULL`).all() as (KindTrack & { a: string })[];
const byAlbum = new Map<string, KindTrack[]>();
for (const s of songs) byAlbum.set(s.a, [...(byAlbum.get(s.a) ?? []), s]);
const rules = new Set((db.prepare("SELECT title_normalised t FROM album_merges WHERE album_artist IS NOT NULL").all() as { t: string }[]).map((r) => r.t));

const found: Record<string, string[]> = { artist: [], discs: [], numbers: [], singer: [], files: [] };
for (const a of albums) {
  const ts = byAlbum.get(a.work_id) ?? [];
  const name = `${a.album_artist} – ${a.title}`;
  const wrong = wrongArtists(a.album_artist, ts);
  if (wrong.length) found.artist!.push(`${name} (${wrong.length}: ${[...new Set(wrong.map((t) => t.artist || "(empty)"))].join(", ")})`);
  if (discsNotNumbered(a.title, ts, rules.has(normaliseTitle(a.title)))) found.discs!.push(name);
  const un = songsNotNumbered(ts);
  if (un.length) found.numbers!.push(`${name} (${un.length} of ${ts.length})`);
  const singer = oneSinger(a.album_artist, ts);
  if (singer) found.singer!.push(`${name} → ${singer}`);
  if (impossibleNumbers(ts)) found.files!.push(`${name} (${ts.length} songs, numbered to ${Math.max(...ts.map((t) => t.track))})`);
}
const heading: Record<string, string> = {
  artist: "Wrong song artist", discs: "Discs not numbered", numbers: "Songs not numbered",
  singer: "One singer, filed as Various Artists", files: "Fix in the files (numbers that cannot be right)",
};
console.log(`Live albums: ${albums.length}, songs: ${songs.length}\n`);
for (const k of Object.keys(found)) {
  console.log(`### ${heading[k]}: ${found[k]!.length}\n`);
  for (const line of found[k]!) console.log(`- ${line}`);
  console.log("");
}

// Trusted albums (spec 2026-10-24), album by album with the rule's own test (catalog/trust.ts
// isTrusted), its catalogue read and folder count done here, so the check's count can be compared.
const trustRows = db.prepare("SELECT work_id, mbid, album_artist, title FROM albums WHERE missing_since IS NULL")
  .all() as { work_id: string; mbid: string | null; album_artist: string; title: string }[];
const trustSongs = db.prepare(`SELECT t.album_work_id a, t.mbid, t.path, t.upstream_id upstreamId FROM tracks t
  JOIN albums al ON al.work_id = t.album_work_id WHERE t.missing_since IS NULL AND al.missing_since IS NULL`)
  .all() as { a: string; mbid: string | null; path: string | null; upstreamId: string | null }[];
const songsOf = new Map<string, typeof trustSongs>();
for (const t of trustSongs) songsOf.set(t.a, [...(songsOf.get(t.a) ?? []), t]);
const inFolder = new Map<string, Map<string, number>>();
for (const t of trustSongs) {
  if (!t.path) continue;
  const f = albumFolderOf(t.path);
  const m = inFolder.get(f) ?? new Map<string, number>();
  m.set(t.a, (m.get(t.a) ?? 0) + 1);
  inFolder.set(f, m);
}
const trusted: string[] = [];
const why: Record<string, number> = { "no release id": 0, "no album artist": 0, "song ids under 9 in 10": 0, "files not in one folder of their own": 0, "merged by a rule": 0 };
for (const a of trustRows) {
  const ts = songsOf.get(a.work_id) ?? [];
  const mates = (dir: string): number => [...(inFolder.get(dir) ?? new Map()).entries()].filter(([w]) => w !== a.work_id).reduce((n, [, c]) => n + c, 0);
  if (rules.has(normaliseTitle(a.title))) { why["merged by a rule"]!++; continue; }
  if (isTrusted({ mbid: a.mbid, albumArtist: a.album_artist }, ts, mates)) { trusted.push(`${a.album_artist} – ${a.title}`); continue; }
  if (!a.mbid || !/^[0-9a-f-]{36}$/i.test(a.mbid.trim())) why["no release id"]!++;
  else if (isPlaceholder(a.album_artist)) why["no album artist"]!++;
  else if (ts.filter((t) => t.mbid && t.mbid.trim()).length / Math.max(ts.length, 1) < 0.9) why["song ids under 9 in 10"]!++;
  else why["files not in one folder of their own"]!++;
}
console.log(`### Trusted albums: ${trusted.length} of ${trustRows.length}\n`);
for (const [k, n] of Object.entries(why)) console.log(`- not trusted, ${k}: ${n}`);
