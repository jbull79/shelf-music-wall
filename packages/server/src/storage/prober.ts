import type { createSources, Source, SourceState } from "./sources.js";

/**
 * Watches each source and decides what we currently believe about it.
 *
 * The distinction it exists to draw has already cost real time on this project: when the SMB
 * share dropped, the library looked exactly like a library whose music had been deleted, and
 * only the sync's mass-expiry guard stopped four thousand albums being marked missing. The
 * guard is a blunt last resort. This is the thing that should have known.
 *
 * The states are deliberately four, not two:
 *
 *   connected     — seen just now. The only state whose absence of an album is evidence.
 *   degraded      — was fine, one probe failed. Almost always a blip; says nothing yet.
 *   reconnecting  — failing for a while, and being retried with a widening gap.
 *   offline       — failing long enough that a person should be told.
 *
 * Nothing but `connected` ever licenses the sync to mark anything missing, so the cost of
 * being wrong about the other three is only a delay.
 */
export interface ProbeResult {
  ok: boolean;
  error?: string;
}

const BACKOFF_MS = [5_000, 15_000, 60_000, 300_000];

export function createProber(deps: {
  sources: ReturnType<typeof createSources>;
  probe: (source: Source) => Promise<ProbeResult>;
  now?: () => number;
  /** How long a source may keep failing before it is called offline rather than reconnecting. */
  offlineGraceMs?: number;
  log?: (message: string) => void;
}) {
  const now = deps.now ?? (() => Date.now());
  const offlineGraceMs = deps.offlineGraceMs ?? 120_000;
  const log = deps.log ?? (() => {});

  /** Consecutive failures per source, and when the run of failures started. */
  const failures = new Map<number, { count: number; since: number }>();

  function nextState(id: number): SourceState {
    const run = failures.get(id);
    if (!run) return "connected";
    if (run.count === 1) return "degraded";
    return now() - run.since >= offlineGraceMs ? "offline" : "reconnecting";
  }

  return {
    /** Probes every enabled source once and records what it found. */
    async tick(): Promise<void> {
      for (const source of deps.sources.list()) {
        if (!source.enabled) continue;

        let result: ProbeResult;
        try {
          result = await deps.probe(source);
        } catch (e) {
          result = { ok: false, error: e instanceof Error ? e.message : String(e) };
        }

        if (result.ok) {
          const wasFailing = failures.delete(source.id);
          deps.sources.setState(source.id, "connected", null);
          if (wasFailing) log(`storage: ${source.label} is back`);
          continue;
        }

        const run = failures.get(source.id) ?? { count: 0, since: now() };
        run.count++;
        failures.set(source.id, run);

        const state = nextState(source.id);
        deps.sources.setState(source.id, state, result.error ?? "unreachable");
        // Logged once on each change of state rather than on every failed probe: a share that
        // is down for a day should not write a line every five seconds.
        if (source.state !== state) log(`storage: ${source.label} is ${state} — ${result.error ?? "unreachable"}`);
      }
    },

    /**
     * How long to wait before probing this source again.
     *
     * A healthy source is checked on the ordinary interval; a failing one is backed off, so a
     * NAS that is switched off for the night is not hammered every few seconds all night.
     */
    nextDelayMs(id: number): number {
      const run = failures.get(id);
      if (!run) return BACKOFF_MS[0]!;
      return BACKOFF_MS[Math.min(run.count - 1, BACKOFF_MS.length - 1)]!;
    },

    /** Exposed for the settings panel: how long each source has been unhappy. */
    failingSince(id: number): number | null {
      return failures.get(id)?.since ?? null;
    },
  };
}
