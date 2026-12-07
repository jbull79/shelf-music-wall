import { describe, expect, it, vi } from "vitest";
import { createPodcastRefresher } from "./refresher.js";

const fakePodcasts = (enabled: boolean, ids: number[]) => ({
  enabled: () => enabled,
  listShows: () => ids.map((id) => ({ id })),
});

describe("podcast refresher", () => {
  it("refreshes every show in turn while podcasts are on", async () => {
    const refresh = vi.fn(async () => "updated" as const);
    await createPodcastRefresher({ podcasts: fakePodcasts(true, [1, 2]), refresh }).runOnce();
    expect(refresh.mock.calls).toEqual([[1], [2]]);
  });

  it("does nothing while podcasts are off", async () => {
    const refresh = vi.fn(async () => "updated" as const);
    await createPodcastRefresher({ podcasts: fakePodcasts(false, [1]), refresh }).runOnce();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("never runs two passes at once, and survives a throwing refresh", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const refresh = vi.fn(async (id: number) => { if (id === 1) await gate; throw new Error("boom"); });
    const r = createPodcastRefresher({ podcasts: fakePodcasts(true, [1, 2]), refresh });
    const first = r.runOnce();
    await r.runOnce();                 // overlapping call is a no-op
    release();
    await first;
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
