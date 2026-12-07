import type { Database } from "better-sqlite3";
import { isPlaceholder } from "./libraryKinds.js";
import { normaliseTitle } from "./workId.js";

/**
 * Trusted albums (spec 2026-10-24, "Trusted albums: left alone"): an album somebody has already
 * tagged with care, which the merge suggestions and the cover upgrade leave alone. Judged album by
 * album, so a tidy part of a messy library is trusted too.
 *
 * The owner's fourth sign, artwork matching the online database, is not a test (spec: trust itself
 * stops cover replacement, so a comparison could only change a label).
 */

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISC_DIR = /^(disc|disk|cd)\s*\d+$/i;
/** 9 songs in 10 or more carry a recording id. */
const RECORDING_SHARE = 0.9;

export interface TrustAlbum { mbid: string | null; albumArtist: string }
export interface TrustTrack { mbid: string | null; path: string | null; upstreamId: string | null }

/** A song's album folder: the folder its file is in, a disc sub-folder counting as its parent. */
export function albumFolderOf(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").slice(0, -1);
  if (parts.length > 1 && DISC_DIR.test(parts[parts.length - 1]!.trim())) parts.pop();
  return parts.join("/");
}

/**
 * Whether one album is trusted: a release id, recording ids on nearly every song, a real album
 * artist, and its files together in one folder (or its disc sub-folders) that holds no other
 * album's songs. `folderMates(dir)` counts the live songs of other albums in that folder.
 */
export function isTrusted(album: TrustAlbum, tracks: readonly TrustTrack[], folderMates: (dir: string) => number): boolean {
  if (album.mbid === null || !MBID.test(album.mbid.trim())) return false;
  if (isPlaceholder(album.albumArtist)) return false;
  if (tracks.length === 0) return false;
  const withIds = tracks.filter((t) => t.mbid !== null && t.mbid.trim() !== "").length;
  if (withIds / tracks.length < RECORDING_SHARE) return false;
  const folders = new Set<string>();
  for (const t of tracks) {
    if (t.path === null || t.path === "") return false;
    folders.add(albumFolderOf(t.path));
  }
  if (folders.size !== 1) return false;
  return folderMates([...folders][0]!) === 0;
}

/**
 * The live albums that are trusted, by work id, in one pass over the catalogue. An album under a
 * title a person merged by a rule is never trusted: it is built from pieces of several releases
 * (and the rule's filing drops their release ids anyway). The rule still applies -- what is done
 * stays (the owner, 2026-10-24).
 */
export function trustedAlbums(db: Database): Set<string> {
  const albums = db.prepare("SELECT work_id, mbid, album_artist, title FROM albums WHERE missing_since IS NULL")
    .all() as { work_id: string; mbid: string | null; album_artist: string; title: string }[];
  const tracks = db.prepare(`SELECT t.album_work_id a, t.mbid, t.path, t.upstream_id upstreamId
    FROM tracks t JOIN albums al ON al.work_id = t.album_work_id
    WHERE t.missing_since IS NULL AND al.missing_since IS NULL`).all() as (TrustTrack & { a: string })[];
  const ruled = new Set((db.prepare("SELECT title_normalised FROM album_merges WHERE album_artist IS NOT NULL").all() as
    { title_normalised: string }[]).map((r) => r.title_normalised));

  const byAlbum = new Map<string, TrustTrack[]>();
  /** Each album folder's live songs, by album. */
  const byFolder = new Map<string, Map<string, number>>();
  for (const { a, ...t } of tracks) {
    const list = byAlbum.get(a);
    if (list) list.push(t); else byAlbum.set(a, [t]);
    if (t.path) {
      const f = albumFolderOf(t.path);
      const m = byFolder.get(f) ?? new Map<string, number>();
      m.set(a, (m.get(a) ?? 0) + 1);
      byFolder.set(f, m);
    }
  }
  const out = new Set<string>();
  for (const a of albums) {
    if (ruled.has(normaliseTitle(a.title))) continue;
    const mates = (dir: string): number => {
      let n = 0;
      for (const [other, c] of byFolder.get(dir) ?? []) if (other !== a.work_id) n += c;
      return n;
    };
    if (isTrusted({ mbid: a.mbid, albumArtist: a.album_artist }, byAlbum.get(a.work_id) ?? [], mates)) out.add(a.work_id);
  }
  return out;
}

/**
 * `trustedAlbums`, worked out at most once a minute. The wall's Settings polls the art routes
 * every 2 s, and each reading walks every live song (review I3); trust changes only with a sync.
 */
export function cachedTrusted(db: Database, now: () => number = Date.now, ttlMs = 60_000): () => Set<string> {
  let at = -Infinity;
  let set = new Set<string>();
  return () => {
    if (now() - at >= ttlMs) { set = trustedAlbums(db); at = now(); }
    return set;
  };
}
