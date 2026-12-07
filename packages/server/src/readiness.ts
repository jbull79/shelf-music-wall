/**
 * Whether the wall is ready to be used, and what it is doing while it is not.
 *
 * A fresh boot could serve the catalogue the instant the process is up -- the shelf reads local
 * SQLite and does not wait for anything. But an appliance on a wall wants a beat first: let the
 * index come up, let one sync settle so nothing shows stale or half-scanned, and hold the
 * startup screen over the top of it rather than flickering a live-but-not-yet-right shelf at
 * whoever just switched it on. This is the state the client's startup gate reads.
 *
 * Deliberately one-way. Readiness is a *boot* concept -- once ready, always ready. The running
 * server does not fall back to "warming up" because a later sync is slow; a client that wants
 * liveness watches the socket or /api/sync, not this. `set` is ignored once ready for exactly
 * that reason: a phase label arriving late must never un-ready a wall in use.
 */
export interface ReadinessSnapshot {
  ready: boolean;
  /** A short human phase for the startup screen. Always "ready" once ready. */
  phase: string;
  /** Milliseconds since warm-up began, so a client can show that time is honestly passing. */
  elapsedMs: number;
}

export interface Readiness {
  snapshot(): ReadinessSnapshot;
  /** Advance the phase shown on the startup screen. A no-op once ready. */
  set(phase: string): void;
  /** Cross the line. Idempotent. */
  markReady(): void;
}

export function createReadiness(now: () => number = Date.now): Readiness {
  const startedAt = now();
  let phase = "starting";
  let ready = false;
  return {
    snapshot: () => ({ ready, phase: ready ? "ready" : phase, elapsedMs: now() - startedAt }),
    set: (p) => { if (!ready) phase = p; },
    markReady: () => { ready = true; },
  };
}

/** What /api/ready reports when nothing is gating startup -- tests, or a server with no warm-up. */
export const ALWAYS_READY: Readiness = {
  snapshot: () => ({ ready: true, phase: "ready", elapsedMs: 0 }),
  set: () => {},
  markReady: () => {},
};
