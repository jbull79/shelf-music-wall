import { describe, expect, it, vi } from "vitest";
import { consumeExpiryOverride, createMutex, guardReentry, oneJobPerAlbum, processArtJobs, type ArtCacheLike, type ArtStoreLike } from "./syncCycle.js";

describe("processArtJobs", () => {
  it("tells onEach about every album it deals with, failed ones included", async () => {
    const seen: string[] = [];
    const artCache: ArtCacheLike = {
      ensure: async (workId) => { if (workId === "h1:bad") throw new Error("no"); return { artHash: "h", labelColours: {} as never, sourcePx: 600 }; },
    } as ArtCacheLike;
    const store = { setArtHash() {}, setLabelColours() {}, setArtPx() {}, hasReplacedArt: () => false } as unknown as ArtStoreLike;
    await processArtJobs([{ workId: "h1:a", coverArtId: null }, { workId: "h1:bad", coverArtId: null }], artCache, store,
      () => {}, (fn) => fn(), (id) => seen.push(id));
    expect(seen).toEqual(["h1:a", "h1:bad"]);
  });

  it("does not let one album's failure stop the albums queued after it", async () => {
    const artCache: ArtCacheLike = {
      ensure: vi.fn(async (workId: string) => {
        if (workId === "h1:bad") throw new Error("disk full");
        return { artHash: `hash-${workId}`, labelColours: { slice: "light" as const }, sourcePx: 500 };
      }),
    };
    const store: ArtStoreLike = {
      setArtHash: vi.fn(), setLabelColours: vi.fn(), setArtPx: vi.fn(),
      hasReplacedArt: () => false,
    };
    const log = vi.fn();

    await processArtJobs(
      [
        { workId: "h1:one", coverArtId: "c1" },
        { workId: "h1:bad", coverArtId: "c2" },
        { workId: "h1:three", coverArtId: "c3" },
      ],
      artCache,
      store,
      log,
    );

    expect(store.setArtHash).toHaveBeenCalledWith("h1:one", "hash-h1:one");
    expect(store.setArtHash).toHaveBeenCalledWith("h1:three", "hash-h1:three");
    expect(store.setArtHash).not.toHaveBeenCalledWith("h1:bad", expect.anything());
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain("h1:bad");
    // The label colour comes from the same pass and must be persisted with the hash,
    // not left for a later cycle that has no reason to run.
    expect(store.setLabelColours).toHaveBeenCalledWith("h1:one", JSON.stringify({ slice: "light" }));
    // The measurement travels with the hash: one pass produces both, so they cannot disagree.
    expect(store.setArtPx).toHaveBeenCalledWith("h1:one", 500);
  });

  it("logs a setArtHash failure with its work_id and continues", async () => {
    const artCache: ArtCacheLike = { ensure: async () => ({ artHash: "abc", labelColours: { slice: "dark" as const }, sourcePx: null }) };
    const store: ArtStoreLike = {
      setArtHash: vi.fn((workId: string) => {
        if (workId === "h1:bad") throw new Error("db locked");
      }),
      setLabelColours: vi.fn(),
      setArtPx: vi.fn(),
      hasReplacedArt: () => false,
    };
    const log = vi.fn();

    await processArtJobs(
      [
        { workId: "h1:bad", coverArtId: null },
        { workId: "h1:ok", coverArtId: null },
      ],
      artCache,
      store,
      log,
    );

    expect(store.setArtHash).toHaveBeenCalledWith("h1:ok", "abc");
    expect(log.mock.calls[0]?.[0]).toContain("h1:bad");
  });
});

describe("guardReentry", () => {
  it("skips a call that arrives while the previous one is still running", async () => {
    let resolveFirst!: () => void;
    const first = new Promise<void>((res) => { resolveFirst = res; });
    const fn = vi.fn(() => first);
    const onSkip = vi.fn();
    const guarded = guardReentry(fn, onSkip);

    const call1 = guarded();
    const call2 = guarded(); // arrives while call1 is in flight

    resolveFirst();
    await call1;
    await call2;

    expect(fn).toHaveBeenCalledTimes(1);
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it("runs normally again once the previous call has finished", async () => {
    const fn = vi.fn(async () => {});
    const onSkip = vi.fn();
    const guarded = guardReentry(fn, onSkip);

    await guarded();
    await guarded();

    expect(fn).toHaveBeenCalledTimes(2);
    expect(onSkip).not.toHaveBeenCalled();
  });

  it("clears the running flag even when the wrapped function throws", async () => {
    const fn = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(undefined);
    const guarded = guardReentry(fn);

    await expect(guarded()).rejects.toThrow("boom");
    await guarded();

    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("join runs the function when nothing is in flight, and returns its result", async () => {
    const guarded = guardReentry(async () => {});
    // A joinable run resolves to whatever the wrapped work produced -- here, a sentinel via a
    // side effect, since the wrapped fn is void. The point is it actually ran.
    let ran = false;
    const g2 = guardReentry(async () => { ran = true; });
    await g2.join();
    expect(ran).toBe(true);
    void guarded;
  });

  it("join waits for an in-flight run started by a skip-call, and both see one execution", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const guarded = guardReentry(async () => { calls++; await gate; });

    void guarded();            // interval-style call starts the run
    const joined = guarded.join();  // repair joins the same run
    release();
    await joined;

    // One execution, shared by both callers -- repair did not start a second sync.
    expect(calls).toBe(1);
  });

  // Undoing a merge needs a sync that reads the rules after the undo: one already running read
  // them before, and would put the merged album straight back.
  it("fresh waits out a run already in flight, then gets one that starts after the call", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const started: number[] = [];
    const guarded = guardReentry(async () => { calls++; started.push(calls); if (calls === 1) await gate; });

    void guarded();
    const fresh = guarded.fresh();
    release();
    await fresh;
    expect(calls).toBe(2);
  });

  it("fresh starts one run when nothing is in flight", async () => {
    let calls = 0;
    const guarded = guardReentry(async () => { calls++; });
    await guarded.fresh();
    expect(calls).toBe(1);
  });

  it("coalesces two join calls onto a single run", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const guarded = guardReentry(async () => { calls++; await gate; });

    const a = guarded.join();
    const b = guarded.join();
    release();
    await Promise.all([a, b]);
    expect(calls).toBe(1);
  });

  it("runs a fresh execution once the previous run has finished", async () => {
    let calls = 0;
    const guarded = guardReentry(async () => { calls++; });
    await guarded.join();
    await guarded.join();
    expect(calls).toBe(2);
  });

  it("releases the flight when the run throws, so the next call is not wedged", async () => {
    let calls = 0;
    const guarded = guardReentry(async () => { calls++; if (calls === 1) throw new Error("boom"); });
    await expect(guarded.join()).rejects.toThrow("boom");
    await guarded.join();   // must run again, not stay stuck behind the failed one
    expect(calls).toBe(2);
  });

});

describe("consumeExpiryOverride", () => {
  const fakeStore = (initial: Record<string, string> = {}) => {
    const state = { ...initial };
    return {
      getSyncState: (k: string) => state[k],
      setSyncState: (k: string, v: string) => { state[k] = v; },
      read: () => state,
    };
  };

  it("is false when nobody has confirmed anything", () => {
    expect(consumeExpiryOverride(fakeStore())).toBe(false);
  });

  // One shot by construction. A flag that survives its cycle is the guard deleted, and
  // someone will leave it on.
  it("is true exactly once, then false again", () => {
    const store = fakeStore({ expiry_override: "1" });
    expect(consumeExpiryOverride(store)).toBe(true);
    expect(consumeExpiryOverride(store)).toBe(false);
    expect(consumeExpiryOverride(store)).toBe(false);
  });

  it("clears the flag even before the cycle it unblocks has run", () => {
    const store = fakeStore({ expiry_override: "1" });
    consumeExpiryOverride(store);
    expect(store.read().expiry_override).toBe("");
  });

  it("ignores a value that is not the flag", () => {
    expect(consumeExpiryOverride(fakeStore({ expiry_override: "yes please" }))).toBe(false);
  });
});


describe("art work mutex", () => {
  // The sync's art pass and the upgrade job write the same files for the same album. Run
  // together they corrupt each other: the upgrade replaces a cover, the art pass sees the
  // files in flux, calls them stale and re-fetches the small original over the top.
  it("runs one job at a time, in order", async () => {
    const m = createMutex();
    const events: string[] = [];
    const job = (name: string, ms: number) => async () => {
      events.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      events.push(`${name}:end`);
    };

    await Promise.all([m.run(job("sync", 20)), m.run(job("upgrade", 1))]);

    expect(events).toEqual(["sync:start", "sync:end", "upgrade:start", "upgrade:end"]);
  });

  it("reports whether something is running", async () => {
    const m = createMutex();
    expect(m.busy()).toBe(false);
    const running = m.run(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(m.busy()).toBe(true);
    await running;
    expect(m.busy()).toBe(false);
  });

  // One job throwing must not wedge the queue, or a single bad album stops all art work.
  it("keeps going after a job throws", async () => {
    const m = createMutex();
    await expect(m.run(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await expect(m.run(async () => "fine")).resolves.toBe("fine");
    expect(m.busy()).toBe(false);
  });

  it("returns each job's own result", async () => {
    const m = createMutex();
    expect(await Promise.all([m.run(async () => 1), m.run(async () => 2)])).toEqual([1, 2]);
  });
});

describe("art the upgrade job has replaced", () => {
  // Rebuilding it from the library's copy undoes the upgrade while leaving its provenance
  // behind: the record says replaced, the wall shows the old sleeve. Seen in the wild.
  it("is left alone by the routine art pass", async () => {
    const ensure = vi.fn(async () => ({
      artHash: "new", labelColours: { slice: "light" as const }, sourcePx: 1200,
    }));
    const store: ArtStoreLike = {
      setArtHash: vi.fn(), setLabelColours: vi.fn(), setArtPx: vi.fn(),
      hasReplacedArt: (workId) => workId === "h1:upgraded",
    };

    await processArtJobs(
      [{ workId: "h1:upgraded", coverArtId: "c1" }, { workId: "h1:ordinary", coverArtId: "c2" }],
      { ensure },
      store,
      () => {},
    );

    expect(ensure).toHaveBeenCalledTimes(1);
    expect(store.setArtHash).toHaveBeenCalledWith("h1:ordinary", "new");
    expect(store.setArtHash).not.toHaveBeenCalledWith("h1:upgraded", expect.anything());
  });
});

describe("one art job per album", () => {
  // Navidrome hands a compilation over as one piece per artist, each with its own cover id.
  const now80 = [
    { workId: "h1:now80", coverArtId: "al-7loz_5ef5b2fe" },
    { workId: "h1:now80", coverArtId: "al-01l9_5ef5be45" },
    { workId: "h1:other", coverArtId: null },
    { workId: "h1:now80", coverArtId: "al-362V_5ef5beea" },
  ];

  it("collapses an album's pieces into one job", () => {
    expect(oneJobPerAlbum(now80)).toEqual([
      { workId: "h1:now80", coverArtId: "al-01l9_5ef5be45" },
      { workId: "h1:other", coverArtId: null },
    ]);
  });

  it("picks the same cover whatever order the pieces arrive in, so a built album stays built", () => {
    const pick = (jobs: typeof now80) => oneJobPerAlbum(jobs).find((j) => j.workId === "h1:now80")!.coverArtId;
    expect(pick([...now80].reverse())).toBe(pick(now80));
  });

  it("prefers a real cover over a piece with none", () => {
    expect(oneJobPerAlbum([{ workId: "a", coverArtId: null }, { workId: "a", coverArtId: "al-x" }]))
      .toEqual([{ workId: "a", coverArtId: "al-x" }]);
  });

  it("builds a split album's art once, not once per piece, and not at all on the next pass", async () => {
    const built = new Map<string, string | null>();
    let renders = 0;
    const artCache: ArtCacheLike = {
      ensure: vi.fn(async (workId: string, coverArtId: string | null) => {
        if (built.get(workId) !== coverArtId) { renders++; built.set(workId, coverArtId); }
        return { artHash: "h", labelColours: {} as never, sourcePx: 500 };
      }),
    } as unknown as ArtCacheLike;
    const store = { hasReplacedArt: () => false, setArtHash: vi.fn(), setLabelColours: vi.fn(), setArtPx: vi.fn() } as unknown as ArtStoreLike;
    await processArtJobs(oneJobPerAlbum(now80), artCache, store);
    await processArtJobs(oneJobPerAlbum([...now80].reverse()), artCache, store);
    expect(renders).toBe(2); // now80 once, other once -- then nothing on the second pass
  });
});
