import { readdir as fsReaddir } from "node:fs/promises";
import type { ProbeResult } from "./prober.js";
import type { Source } from "./sources.js";

/** How long a source may take to list its music before it counts as not answering. */
export const PROBE_TIMEOUT_MS = 3_000;

/**
 * Whether a source answers: its music folder can be listed, and is not empty. The prober asks
 * this on every cycle, and the player before it moves past a song that would not play.
 *
 * Bounded in time. A hung SMB mount does not fail a read, it blocks it until the kernel gives up
 * on the server -- 180 s on shelf (2026-10-26), while the player ran through an album of songs
 * it could not read. The read itself cannot be cancelled and finishes when the kernel lets it; the
 * answer does not wait for it.
 */
export function createSourceProbe(deps: {
  /** The local source's music, as this process sees it. */
  musicPath: string;
  timeoutMs?: number;
  readdir?: (path: string) => Promise<string[]>;
}): (source: Source) => Promise<ProbeResult> {
  const timeoutMs = deps.timeoutMs ?? PROBE_TIMEOUT_MS;
  const readdir = deps.readdir ?? ((p: string) => fsReaddir(p));
  // One read per folder at a time: a hung one is joined, not repeated. Each blocked read holds one
  // of Node's four file threads until the kernel lets it go, and a check every few seconds would
  // soon hold them all -- and with them every other file the server reads.
  const reading = new Map<string, Promise<ProbeResult>>();
  return async (source) => {
    const path = source.kind === "local" ? deps.musicPath : source.path;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<ProbeResult>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, error: `no answer in ${timeoutMs / 1000} s` }), timeoutMs);
    });
    const read = reading.get(path) ?? readdir(path).then(
      // An empty directory where music should be is not a healthy source. This is the shape the
      // SMB drop actually took: the mount point was still there, and empty.
      (entries): ProbeResult => (entries.length > 0 ? { ok: true } : { ok: false, error: `${path} is empty` }),
      (e: unknown): ProbeResult => ({ ok: false, error: e instanceof Error ? e.message : String(e) }),
    ).finally(() => reading.delete(path));
    reading.set(path, read);
    try {
      return await Promise.race([read, late]);
    } finally {
      clearTimeout(timer);
    }
  };
}
