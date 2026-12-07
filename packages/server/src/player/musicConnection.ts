import type { ProbeResult } from "../storage/prober.js";
import type { Source } from "../storage/sources.js";

/** Why a song cannot be read now: which source, and what it said (or did not). */
export interface NotAnswering {
  source: string;
  error: string;
}

/**
 * Whether the music a song lives on can be read, asked by the player before it moves past a song
 * that would not play. A song that will not load because its share is not answering is not a bad
 * song: skipping it, and the next, and the next, runs through an album in seconds while the NAS
 * is away (shelf, 2026-10-26). Stations and episodes come from elsewhere and have no source.
 */
export interface MusicConnection {
  /** Ask the song's source now (bounded in time). Null: it answers, or the song has no source. */
  check(workId: string): Promise<NotAnswering | null>;
  /** The prober already has the song's source down (reconnecting or offline): no need to ask. */
  knownDown(workId: string): NotAnswering | null;
}

/**
 * The source whose folder holds the file at `path`, the nearest (longest) folder winning: the
 * local source's folder (/music) holds the NAS share's folder too. Asked of /music, a hung NAS
 * answered and the player ran on (shelf 2026-10-26). The sync files songs by the same rule.
 */
export function sourceForPath<S extends { path: string }>(sources: readonly S[], path: string): S | null {
  let best: S | null = null;
  for (const s of sources) {
    const dir = s.path.replace(/\/+$/, "");
    if ((path === dir || path.startsWith(`${dir}/`)) && (!best || dir.length > best.path.replace(/\/+$/, "").length)) best = s;
  }
  return best;
}

export function createMusicConnection(deps: {
  /** The source a library song lives on; null for anything else. */
  sourceOf: (workId: string) => Source | null;
  probe: (source: Source) => Promise<ProbeResult>;
}): MusicConnection {
  return {
    async check(workId) {
      const source = deps.sourceOf(workId);
      if (!source) return null;
      const r = await deps.probe(source).catch((e: unknown): ProbeResult => ({ ok: false, error: String(e) }));
      return r.ok ? null : { source: source.label, error: r.error ?? "unreachable" };
    },
    knownDown(workId) {
      const source = deps.sourceOf(workId);
      // degraded is one failed probe, usually a blip: the song is tried rather than held
      if (!source || !source.enabled || (source.state !== "reconnecting" && source.state !== "offline")) return null;
      return { source: source.label, error: source.state };
    },
  };
}
