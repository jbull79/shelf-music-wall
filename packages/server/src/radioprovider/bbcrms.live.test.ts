import { describe, expect, it } from "vitest";
import { createBbcRms } from "./bbcrms.js";

// Off by default: hits the real BBC RMS API. Run with SHELF_LIVE=1 to catch upstream schema
// drift -- the same guard as the Navidrome live contract test.
const live = process.env.SHELF_LIVE === "1";

describe.skipIf(!live)("BBC RMS live contract", () => {
  it("returns a shaped now-playing (or null for talk) for Radio 2", async () => {
    const rms = createBbcRms({ contact: "jwbull@gmail.com" });
    const np = await rms.nowPlaying("bbc_radio_two");
    rms.stop();
    // Either a music segment with a title, or null when talk is on air. Both are valid; what
    // must hold is the shape, which is what drift would break.
    if (np !== null) {
      expect(typeof np.title).toBe("string");
      expect(np.title.length).toBeGreaterThan(0);
      expect(np.artist === null || typeof np.artist === "string").toBe(true);
      expect(np.imageUrl === null || np.imageUrl.startsWith("https://ichef.bbci.co.uk/")).toBe(true);
    }
  });

  it("returns a shaped day schedule for Radio 2", async () => {
    const rms = createBbcRms({ contact: "jwbull@gmail.com" });
    const sched = await rms.schedule("bbc_radio_two");
    rms.stop();
    // A day always has programmes; drift in the inline-schedules shape would empty this.
    expect(sched.length).toBeGreaterThan(0);
    const p = sched[0]!;
    expect(typeof p.title).toBe("string");
    expect(p.title.length).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(p.start))).toBe(false);
    expect(Number.isNaN(Date.parse(p.end))).toBe(false);
  });
});
