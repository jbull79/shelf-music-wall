import { describe, expect, it } from "vitest";
import { shouldTriggerScan } from "./scanTrigger.js";
import type { SourceState } from "../storage/sources.js";

const src = (state: SourceState, enabled = true, label = "NAS") => ({ label, state, enabled });

describe("when it is safe to scan", () => {
  it("scans when every enabled source is connected", () => {
    const d = shouldTriggerScan({ sources: [src("connected"), src("connected", true, "Local")], scanning: false });
    expect(d.scan).toBe(true);
  });

  /**
   * The whole point. A scan against the single /music tree while the NAS is unmounted flags
   * the NAS's music missing -- the exact restart bug. So one offline source blocks the scan.
   */
  it("refuses to scan while any source is offline, and says which", () => {
    const d = shouldTriggerScan({
      sources: [src("connected", true, "Local"), src("offline", true, "NAS")], scanning: false,
    });
    expect(d.scan).toBe(false);
    expect(d.reason).toMatch(/NAS is offline/);
  });

  it("refuses while a source is still reconnecting or degraded", () => {
    expect(shouldTriggerScan({ sources: [src("reconnecting")], scanning: false }).scan).toBe(false);
    expect(shouldTriggerScan({ sources: [src("degraded")], scanning: false }).scan).toBe(false);
  });

  it("never starts a second scan while one is running", () => {
    expect(shouldTriggerScan({ sources: [src("connected")], scanning: true }).scan).toBe(false);
  });

  it("ignores a disabled source -- it is not expected to be there", () => {
    // A disabled NAS being offline must not block scanning the local source.
    const d = shouldTriggerScan({
      sources: [src("connected", true, "Local"), src("offline", false, "NAS")], scanning: false,
    });
    expect(d.scan).toBe(true);
  });

  it("does not scan when nothing is enabled", () => {
    expect(shouldTriggerScan({ sources: [src("connected", false)], scanning: false }).scan).toBe(false);
  });
});
