import type { Database } from "better-sqlite3";
import { open, stat } from "node:fs/promises";

/**
 * Files cut short: an MP3 whose header promises more audio than the file holds, and any song the
 * player heard stop well short of its length while its music answered (2026-11-17: 2-12 Feel The
 * Tide held 3:07 of the 3:41 its header promised, so its album ended 34 s early). Only the files
 * can mend it -- a fresh copy -- so the library check lists them and fixes nothing.
 */

/**
 * What a file's header promised (bytes of audio, from its first frame) and the whole file's size.
 * The whole file, tags included: some taggers rewrite the byte count as the file's full size (02
 * Same Jeans, 2026-11-17), so a file is cut short only when it is smaller than the promise even
 * with its tags counted. A cut smaller than the tags is missed; a whole file is never accused.
 */
export interface Mp3Promise { promised: number; have: number }

/** Cut short: more missing than a tag, padding or a rounding could explain. */
export function isCutShort(promised: number, have: number): boolean {
  return promised - have > Math.max(16 * 1024, promised * 0.01);
}

/** Where an MP3's audio starts: past an ID3v2 tag (and its footer), if it has one. */
function audioStart(head: Buffer): number {
  if (head.length < 10 || head.toString("latin1", 0, 3) !== "ID3") return 0;
  const size = ((head[6]! & 0x7f) << 21) | ((head[7]! & 0x7f) << 14) | ((head[8]! & 0x7f) << 7) | (head[9]! & 0x7f);
  const footer = (head[5]! & 0x10) !== 0 ? 10 : 0;
  return 10 + size + footer;
}

/** The first MPEG audio frame's offset within `b`, or -1. */
function frameSync(b: Buffer): number {
  for (let i = 0; i + 1 < b.length; i++) if (b[i] === 0xff && (b[i + 1]! & 0xe0) === 0xe0) return i;
  return -1;
}

/**
 * The bytes of audio an MP3's Xing or Info header promises, and the size of the whole file. Null when the file has no such header (it cannot be judged this way) or is not
 * an MP3. Reads the first 10 bytes and 4 KB at the audio, never the whole file.
 */
export async function readMp3Promise(path: string): Promise<Mp3Promise | null> {
  const fh = await open(path, "r");
  try {
    const { size } = await fh.stat();
    const head = Buffer.alloc(10);
    await fh.read(head, 0, 10, 0);
    const start = audioStart(head);
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    const b = buf.subarray(0, bytesRead);
    const sync = frameSync(b);
    if (sync < 0) return null;
    // the header sits after the frame's side information: within its first 64 bytes
    const window = b.subarray(sync, sync + 64);
    let at = window.indexOf("Xing", 0, "latin1");
    if (at < 0) at = window.indexOf("Info", 0, "latin1");
    if (at < 0 || at + 8 > window.length) return null;
    const flags = window.readUInt32BE(at + 4);
    if ((flags & 0x2) === 0) return null; // no byte count
    const bytesAt = sync + at + 8 + ((flags & 0x1) !== 0 ? 4 : 0);
    if (bytesAt + 4 > b.length) return null;
    return { promised: b.readUInt32BE(bytesAt), have: size };
  } finally {
    await fh.close();
  }
}

/**
 * Check every MP3 in the catalogue that is new or changed since the last sweep (by size and
 * modified time) and remember what its header promised. Returns how many files were read. A
 * file that cannot be reached is skipped and keeps what was found before.
 */
export async function refreshCutShort(db: Database): Promise<number> {
  const tracks = db.prepare(`SELECT DISTINCT path FROM tracks
    WHERE path IS NOT NULL AND missing_since IS NULL AND lower(coalesce(format, '')) = 'mp3'`).all() as { path: string }[];
  const known = db.prepare("SELECT size, mtime_ms FROM file_heads WHERE path = ?");
  const save = db.prepare(`INSERT INTO file_heads (path, size, mtime_ms, promised, have) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, promised = excluded.promised, have = excluded.have`);
  let read = 0;
  for (const { path } of tracks) {
    try {
      const st = await stat(path);
      const was = known.get(path) as { size: number; mtime_ms: number } | undefined;
      if (was && was.size === st.size && was.mtime_ms === st.mtimeMs) continue;
      const p = await readMp3Promise(path);
      read++;
      save.run(path, st.size, st.mtimeMs, p?.promised ?? null, p?.have ?? null);
    } catch { /* gone or unreadable: judged next time */ }
  }
  // files no longer in the catalogue are not kept
  db.prepare(`DELETE FROM file_heads WHERE path NOT IN (SELECT path FROM tracks WHERE path IS NOT NULL)`).run();
  return read;
}

/** A song found cut short, with how many of its seconds actually play. */
export interface CutShortFile { workId: string; title: string; artist: string; path: string; durationS: number; playsS: number }

/** The catalogue's MP3s whose header promises more than the file holds. */
export function cutShortFiles(db: Database): CutShortFile[] {
  const rows = db.prepare(`SELECT t.work_id, t.title, t.artist, t.path, t.duration_s, h.promised, h.have
    FROM file_heads h JOIN tracks t ON t.path = h.path
    WHERE h.promised IS NOT NULL AND t.missing_since IS NULL ORDER BY t.artist, t.title`).all() as
    { work_id: string; title: string; artist: string; path: string; duration_s: number; promised: number; have: number }[];
  return rows.filter((r) => isCutShort(r.promised, r.have)).map((r) => ({
    workId: r.work_id, title: r.title, artist: r.artist, path: r.path, durationS: r.duration_s,
    playsS: Math.round(r.duration_s * Math.max(0, r.have) / r.promised),
  }));
}

/** A song stopped this long into it is not "would not load": its file may be cut short. */
export const EARLY_FROM_S = 10;

/** The player heard this song stop well short of its length with its music answering. */
export function noteEndedEarly(db: Database, workId: string, stoppedAtS: number, durationS: number): void {
  if (stoppedAtS < EARLY_FROM_S) return;
  db.prepare(`INSERT INTO ended_early (work_id, stopped_at_s, duration_s, at) VALUES (?, ?, ?, ?)
    ON CONFLICT(work_id) DO UPDATE SET stopped_at_s = excluded.stopped_at_s, duration_s = excluded.duration_s, at = excluded.at`)
    .run(workId, stoppedAtS, durationS, new Date().toISOString());
}

/** The song played to its end: whatever stopped it before, it is whole now. */
export function clearEndedEarly(db: Database, workId: string): void {
  db.prepare("DELETE FROM ended_early WHERE work_id = ?").run(workId);
}

/** A song heard to stop early, while its length is still the one it stopped short of. */
export interface EndedEarly { workId: string; title: string; artist: string; path: string | null; stoppedAtS: number; durationS: number }

export function endedEarly(db: Database): EndedEarly[] {
  const rows = db.prepare(`SELECT e.work_id, e.stopped_at_s, e.duration_s, t.title, t.artist, t.path, t.duration_s AS now_s
    FROM ended_early e JOIN tracks t ON t.work_id = e.work_id
    WHERE t.missing_since IS NULL ORDER BY t.artist, t.title`).all() as
    { work_id: string; stopped_at_s: number; duration_s: number; title: string; artist: string; path: string | null; now_s: number }[];
  return rows.filter((r) => Math.abs(r.now_s - r.duration_s) < 1).map((r) => ({
    workId: r.work_id, title: r.title, artist: r.artist, path: r.path, stoppedAtS: r.stopped_at_s, durationS: r.duration_s,
  }));
}
