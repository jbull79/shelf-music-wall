/**
 * The repair action: drain the false-missing marks a partial-scan sync left behind.
 *
 * It writes nothing itself. The heavy lifting is already done by an ordinary clean sync --
 * upsert clears `missing_since` for every album Navidrome reports present, and relink prunes
 * the proposals whose missing side is no longer missing. So repair is just "run one clean sync
 * at a safe moment and report what came back", and its whole job is the *safe moment* part:
 * never run the sync while Navidrome is mid-scan, or it would re-poison exactly what it is
 * meant to fix.
 */

export interface RepairResult {
  /** Albums that were missing before and are present after -- the false-missing, recovered. */
  recovered: number;
  /** Still missing after the clean sync: genuine absences, or a scan that had not finished. */
  stillMissing: number;
  /** Whether it had to wait for a scan to finish before running. */
  waitedForScan: boolean;
  /** Whether the wait gave up on a *stalled* scan -- count frozen, no progress -- and proceeded. */
  scanStalled: boolean;
}

export function createRepair(deps: {
  /** How many albums are marked missing right now. */
  countMissing: () => number;
  /** Run (or join) one clean sync -- typically guardedSyncOnce.join. */
  runClean: () => Promise<void>;
  /** Optional: the upstream's scan state, so repair can wait for a scan to finish. */
  scanStatus?: () => Promise<{ scanning: boolean; count: number | null }>;
  /** Injectable for tests; defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  /**
   * How many consecutive no-progress polls mean the scan is wedged rather than slow.
   *
   * This is the only escape from the wait, and it is deliberately progress-based, not a clock.
   * A time limit was the original mistake: a big library scans for a long time, and cutting it
   * off at N minutes runs the repair against a partial index -- the exact bug. As long as the
   * scanned count keeps climbing, the counter resets and repair keeps waiting, however large
   * the library. Only a frozen count -- a genuinely stuck scan -- gives up. Default ~2 minutes
   * of no movement at the default poll interval.
   */
  stallPolls?: number;
}): () => Promise<RepairResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = deps.pollMs ?? 1000;
  const stallPolls = deps.stallPolls ?? 120;

  return async (): Promise<RepairResult> => {
    let waitedForScan = false;
    let scanStalled = false;

    if (deps.scanStatus) {
      // Poll until the scan finishes. No time limit on purpose -- see stallPolls. The only
      // escape is a stall: the scanned count frozen across stallPolls polls means the scan is
      // stuck, not slow, and runSync's own scan gate is the backstop if we proceed while it is
      // somehow still going.
      let lastCount: number | null = null;
      let idle = 0;
      for (;;) {
        let scanning = false;
        let count: number | null = null;
        try {
          const status = await deps.scanStatus();
          scanning = status.scanning === true;
          count = status.count;
        } catch {
          scanning = false;   // cannot tell -> treat as not scanning, same as runSync does
        }
        if (!scanning) break;
        waitedForScan = true;

        // Progress resets the stall counter; a frozen (or unreadable) count advances it. A
        // library that is genuinely scanning keeps count climbing, so it never stalls out.
        if (count !== null && count !== lastCount) {
          lastCount = count;
          idle = 0;
        } else {
          idle++;
          if (idle >= stallPolls) { scanStalled = true; break; }
        }
        await sleep(pollMs);
      }
    }

    const before = deps.countMissing();
    await deps.runClean();
    const after = deps.countMissing();

    return {
      recovered: Math.max(0, before - after),
      stillMissing: after,
      waitedForScan,
      scanStalled,
    };
  };
}
