import type { SourceState } from "../storage/sources.js";

/**
 * Whether it is safe to ask the library index to scan.
 *
 * The rule the whole readiness design turns on: never scan storage that is not up. Navidrome
 * scans one `/music` tree that holds every source, and a scan while any source is unmounted
 * flags that source's music missing -- which is exactly how a restart wiped the index. So a
 * scan is triggered only when **every enabled source is connected** (the prober's word for
 * mounted and non-empty), and never while a scan is already running.
 *
 * Pure and separate so the decision is testable without a timer or a network: given the source
 * states and whether a scan is in flight, should we start one.
 */

export interface ScanDecision {
  scan: boolean;
  reason: string;
}

export function shouldTriggerScan(input: {
  sources: { label: string; state: SourceState; enabled: boolean }[];
  scanning: boolean;
}): ScanDecision {
  if (input.scanning) return { scan: false, reason: "a scan is already running" };

  const enabled = input.sources.filter((s) => s.enabled);
  if (enabled.length === 0) return { scan: false, reason: "no sources are enabled" };

  const notReady = enabled.filter((s) => s.state !== "connected");
  if (notReady.length > 0) {
    // Named, because "why won't it scan" has a concrete answer a person can act on: turn the
    // NAS back on, check the cable. Scanning anyway would corrupt that source's index.
    return {
      scan: false,
      reason: `${notReady.map((s) => `${s.label} is ${s.state}`).join(", ")} — not scanning`,
    };
  }

  return { scan: true, reason: "all sources connected" };
}
