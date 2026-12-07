import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, posix } from "node:path";

/**
 * Playlist files in the library (spec 2026-10-24, "Playlist files become playlists"), read straight
 * from the server's read-only view of the share. The Shelf never writes them. `.cue` sheets are
 * not playlists (they cut one file into an album's tracks) and are not read.
 */
export const PLAYLIST_EXTENSIONS = [".m3u", ".m3u8", ".pls", ".xspf", ".wpl", ".zpl"] as const;

export interface PlaylistFile { path: string; hash: string; mtimeMs: number }
export interface PlaylistEntry { path: string | null; title: string | null }
export interface ParsedPlaylist { name: string; entries: PlaylistEntry[] }

/** Folders that are never music: the NAS's own thumbnails and recycle bins, and dot-folders. */
const SKIP_DIR = /^(\.|@eaDir$|#recycle$|#snapshot$|\$RECYCLE\.BIN$)/i;

const isPlaylist = (name: string): boolean =>
  (PLAYLIST_EXTENSIONS as readonly string[]).includes(extname(name).toLowerCase());

/**
 * Every playlist file under the roots: its path, a hash of what it says, and when it changed. Only
 * the six extensions are opened; audio and art are passed over by name alone, so a share of
 * 28,000 files is one directory walk. A root inside another is walked once; one that cannot be
 * read is skipped.
 */
export async function findPlaylistFiles(roots: readonly string[],
  known: ReadonlyMap<string, { mtimeMs: number; hash: string }> = new Map()): Promise<PlaylistFile[]> {
  const clean = [...new Set(roots.map((r) => r.replace(/\/+$/, "") || "/"))];
  const within = (r: string, other: string): boolean => r !== other && (other === "/" || r.startsWith(`${other}/`));
  const walk = clean.filter((r) => !clean.some((o) => within(r, o)));
  const out: PlaylistFile[] = [];
  async function visit(dir: string): Promise<void> {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIR.test(e.name)) await visit(p);
      } else if (e.isFile() && isPlaylist(e.name)) {
        try {
          // unchanged since the last walk (same modified time): its hash is known, not read again
          const st = await stat(p);
          const was = known.get(p);
          if (was && was.mtimeMs === st.mtimeMs) { out.push({ path: p, hash: was.hash, mtimeMs: st.mtimeMs }); continue; }
          const bytes = await readFile(p);
          out.push({ path: p, hash: createHash("sha256").update(bytes).digest("hex"), mtimeMs: st.mtimeMs });
        } catch { /* gone or unreadable since the listing: not found */ }
      }
    }
  }
  for (const r of walk) await visit(r);
  return out;
}

/**
 * Whether to walk the shares for playlist files after a sync: when what the sync saw (`signature`:
 * its counts and the shares it read) differs from last time, or an hour has passed. Walking every
 * share over SMB every five minutes kept the NAS awake for nothing (review I4).
 */
export function createPlaylistWalkGate(now: () => number = Date.now, everyMs = 3_600_000): (signature: string) => boolean {
  let last: { signature: string; at: number } | null = null;
  return (signature) => {
    const t = now();
    if (last && last.signature === signature && t - last.at < everyMs) return false;
    last = { signature, at: t };
    return true;
  };
}

/** A playlist file's text: UTF-8, or Latin-1 when it is not (a plain .m3u from an old player). */
export function readPlaylistText(path: string): string {
  const bytes = readFileSync(path);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return bytes.toString("latin1"); }
}

/** `%xx` escapes decoded; a `%` that is not one is kept as it is. */
function decodePercents(s: string): string {
  if (!/%[0-9a-f]{2}/i.test(s)) return s;
  try { return decodeURIComponent(s); } catch { return s; }
}

const WINDOWS_DRIVE = /^[a-z]:\//i;

/**
 * Where a listed song is, as an absolute, `/`-separated path: a `file://` URL and `%xx` decoded,
 * `\` taken as `/`, and a relative path taken from the playlist's folder. A Windows drive
 * (`C:/Music/…`) is kept as it is, for matching by its last folder and name.
 */
export function resolveEntry(fileDir: string, raw: string): string {
  let s = raw.trim();
  if (/^file:/i.test(s)) {
    s = s.replace(/^file:(\/\/(localhost)?)?/i, "");
    s = decodePercents(s);
    // file:///C:/Music -> /C:/Music: the drive is the start
    if (/^\/[a-z]:[\\/]/i.test(s)) s = s.slice(1);
  } else {
    s = decodePercents(s);
  }
  s = s.replace(/\\/g, "/");
  if (WINDOWS_DRIVE.test(s)) return s.slice(0, 3) + posix.normalize(s.slice(3)).replace(/^\/+/, "");
  if (s.startsWith("/")) return posix.normalize(s);
  return posix.normalize(posix.join(fileDir.replace(/\\/g, "/"), s));
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return XML_ENTITIES[e.toLowerCase()] ?? m;
  });
}
const tagText = (xml: string, tag: string): string | null => {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i").exec(xml);
  return m ? unescapeXml(m[1]!.replace(/^<!\[CDATA\[|\]\]>$/g, "").trim()) : null;
};
const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? unescapeXml(m[2] ?? m[3] ?? "") : null;
};
/** A stream, not a file: kept in the count, never matched. */
const isRemote = (s: string): boolean => /^(https?|rtsp|mms):\/\//i.test(s.trim());

/** One playlist file's name and its songs in order, in any of the six formats. */
export function parsePlaylist(path: string, text: string): ParsedPlaylist {
  const body = text.replace(/^\uFEFF/, "");
  const dir = posix.dirname(path.replace(/\\/g, "/"));
  const fallback = basename(path, extname(path));
  const entry = (raw: string | null, title: string | null): PlaylistEntry => ({
    path: raw === null || raw.trim() === "" || isRemote(raw) ? null : resolveEntry(dir, raw),
    title: title === null || title.trim() === "" ? null : title.trim(),
  });
  const ext = extname(path).toLowerCase();

  if (ext === ".pls") {
    const files = new Map<number, string>();
    const titles = new Map<number, string>();
    for (const line of body.split(/\r?\n/)) {
      const m = /^\s*(File|Title)(\d+)\s*=(.*)$/i.exec(line);
      if (!m) continue;
      (m[1]!.toLowerCase() === "file" ? files : titles).set(Number(m[2]), m[3]!.trim());
    }
    const entries = [...files.keys()].sort((a, b) => a - b).map((n) => entry(files.get(n)!, titles.get(n) ?? null));
    return { name: fallback, entries };
  }

  if (ext === ".xspf") {
    const list = /<trackList[^>]*>([\s\S]*?)<\/trackList>/i.exec(body)?.[1] ?? "";
    const head = body.replace(/<trackList[\s\S]*<\/trackList>/i, "");
    const entries = [...list.matchAll(/<track[\s>][\s\S]*?<\/track>/gi)].map(([t]) => entry(tagText(t, "location"), tagText(t, "title")));
    return { name: tagText(head, "title") || fallback, entries };
  }

  if (ext === ".wpl" || ext === ".zpl") {
    const headXml = /<head[\s>][\s\S]*?<\/head>/i.exec(body)?.[0] ?? "";
    const entries = [...body.matchAll(/<media\s[^>]*>/gi)].map(([t]) => entry(attr(t, "src"), attr(t, "trackTitle")));
    return { name: tagText(headXml, "title") || fallback, entries };
  }

  // .m3u and .m3u8, plain or extended
  let name: string | null = null;
  let title: string | null = null;
  const entries: PlaylistEntry[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    if (line.startsWith("#")) {
      if (/^#PLAYLIST:/i.test(line)) name = line.slice("#PLAYLIST:".length).trim();
      else if (/^#EXTINF:/i.test(line)) {
        const comma = line.indexOf(",");
        title = comma >= 0 ? line.slice(comma + 1) : null;
      }
      continue;
    }
    entries.push(entry(line, title));
    title = null;
  }
  return { name: name || fallback, entries };
}
