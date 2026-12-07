import type { createArtCache } from "../art/cache.js";
import type { createAlbumMerges } from "../catalog/albumMerges.js";
import type { createCorrections } from "../catalog/corrections.js";
import { createRepair } from "../catalog/repair.js";
import { shouldTriggerScan } from "../catalog/scanTrigger.js";
import type { createCatalogStore } from "../catalog/store.js";
import { runSync } from "../catalog/sync.js";
import type { createRelink } from "../collection/relink.js";
import type { LibraryProvider } from "../library/types.js";
import { createProber, type ProbeResult } from "../storage/prober.js";
import type { Source } from "../storage/sources.js";
import { createSourceProbe } from "../storage/probe.js";
import type { createSources } from "../storage/sources.js";
import type { SyncResult } from "../catalog/sync.js";
import { consumeExpiryOverride, createMutex, guardReentry, oneJobPerAlbum, processArtJobs } from "../syncCycle.js";

/**
 * The catalogue's heartbeat: probe the storage, mirror the library, retire merged fragments, make
 * the sleeves, propose relinks -- plus the readiness-gated scan trigger and the repair action that
 * shares the sync's single flight. Moved out of main.ts unchanged (code-health 2b).
 */
export function createCatalogCycle(deps: {
  store: ReturnType<typeof createCatalogStore>;
  library: LibraryProvider;
  sources: ReturnType<typeof createSources>;
  merges: ReturnType<typeof createAlbumMerges>;
  /** The Shelf's own corrections, applied as each album is read (catalog/corrections.ts). */
  corrections?: ReturnType<typeof createCorrections>;
  /** Songs confirmed to be on their tagged album though another act is credited (catalog/albumMembers.ts). */
  albumMembers?: () => ReadonlySet<string>;
  relink: ReturnType<typeof createRelink>;
  artCache: ReturnType<typeof createArtCache>;
  artWork: ReturnType<typeof createMutex>;
  musicPath: string;
  /** Whether a source answers, shared with the player so one share has one read at a time. */
  sourceProbe?: (source: Source) => Promise<ProbeResult>;
  /** After a sync that read the library (not skipped, not declined), under the catalogue
   *  lock, with the sources it could read: the library check. */
  afterSync?: (result: SyncResult, connectedSourceIds: number[]) => void | Promise<void>;
}) {
  const { store, library, sources, merges, relink, artCache, artWork } = deps;

  // The catalogue lock: the sync phase holds it, and so does each library check fix, so a sync
  // never lands half-way through a fix. Separate from artWork, so a long fix run does not hold up
  // the sleeves.
  const lock = createMutex();

  // Where the music lives, and whether we can currently see it. The local source is seeded by
  // 001_initial.sql; shares are added by a person.
  const localSource = sources.list().find((s) => s.kind === "local");
  if (!localSource) throw new Error("no local source row found — 001_initial.sql did not seed one");
  const sourceId = localSource.id;

  /**
   * Whether a source can actually be read, right now.
   *
   * Deliberately the cheapest question that distinguishes the cases that matter: can we list
   * the directory the music is supposed to be in. A share that has dropped fails this while the
   * files are still perfectly safe on the NAS, which is exactly the difference the sync needs
   * and could not previously tell.
   */
  const prober = createProber({
    sources,
    probe: deps.sourceProbe ?? createSourceProbe({ musicPath: deps.musicPath }),
    log: (m) => console.log(m),
  });

  // Resolves the first time a sync leaves the catalogue reflecting the library -- the moment the
  // wall is showing the right shelf rather than whatever it booted with. warmup() waits on this.
  // Resolving again on later cycles is a harmless no-op; a first sync that throws never resolves
  // it, and warmup falls back to its own ceiling.
  // Artwork still being made for albums that had none when this pass began -- newly added music.
  // Albums whose art is already cached pass through in an instant and are not counted, so a
  // routine cycle over a settled library reports nothing. Null between passes.
  let artProgress: { done: number; total: number } | null = null;

  let markCatalogSettled: () => void = () => {};
  const firstCatalogSettled = new Promise<void>((resolve) => { markCatalogSettled = resolve; });

  async function syncOnce(): Promise<void> {
    // Probed before every cycle, so what the sync believes about the storage is at most one
    // cycle old rather than whatever it was at boot.
    await prober.tick();
    const connected = sources.connectedIds();

    // Read and cleared here, before the run, so a cycle that throws part-way does not leave
    // the override armed for an unattended one later.
    const accepted = consumeExpiryOverride(store);
    if (accepted) console.log("sync: expiry confirmed by hand for this cycle only");

    try {
      const pieces: { workId: string; coverArtId: string | null }[] = [];
      const result = await lock.run(async () => {
        const r = await runSync({
          store, library, sourceId, connectedSourceIds: connected,
          // read every cycle: a share added, or its path corrected, files its songs from then on
          sources: sources.list(),
          // Read every cycle rather than captured once: a rule confirmed while the server is
          // running has to take effect on the next sync, not the next restart.
          mergeRules: merges.rulesMap(),
          ...(deps.corrections ? { corrections: deps.corrections } : {}),
          ...(deps.albumMembers ? { albumMembers: deps.albumMembers() } : {}),
          ...(accepted ? { minObservedFraction: 0 } : {}),
          onAlbum: (workId, coverArtId) => pieces.push({ workId, coverArtId }),
        });
        const { seenTracks: _seen, ...logged } = r;
        console.log(`sync: ${JSON.stringify(logged)}`);

        // Before the art pass, not after. Art generation walks thousands of albums and takes
        // minutes; the shelf should not go on showing retired fragments for the whole of it.
        const swept = merges.retireMergedFragments();
        if (swept.retired > 0) console.log(`merges: retired ${swept.retired} fragment row(s)`);
        // A skipped or declined sync has not seen the library, so it cannot say which copy is real.
        if (!r.declined && !r.skipped) {
          try { await deps.afterSync?.(r, connected); } catch (e) { console.error(`library check failed: ${e instanceof Error ? e.message : String(e)}`); }
        }
        return r;
      });
      const pending = oneJobPerAlbum(pieces);

      // The catalogue now reflects the library; the art pass below only makes the sleeves nicer
      // and can take minutes. This is where the shelf is "right", so this is what warm-up waits
      // for -- not the art.
      markCatalogSettled();
      if (result.declined) {
        console.warn(`sync: declined to mark anything missing — ${result.declinedReason ?? "unknown reason"}`);
      }
      // Persisted so the UI can append ?v=<artHash> and safely cache art immutably.
      // One album's failure here is logged and skipped, not fatal to the rest.
      const fresh = new Set(pending.filter((j) => store.getAlbum(j.workId)?.artHash == null).map((j) => j.workId));
      artProgress = fresh.size > 0 ? { done: 0, total: fresh.size } : null;
      try {
        await processArtJobs(pending, artCache, store, (msg) => console.error(msg), artWork.run.bind(artWork),
          (workId) => { if (artProgress && fresh.has(workId)) artProgress = { ...artProgress, done: artProgress.done + 1 }; });
      } finally {
        artProgress = null;
      }

      // Only worth scoring when something is actually missing, and only after the mirror has
      // settled -- a declined sync has not established that anything is gone at all.
      if (!result.declined) {
        const proposed = relink.detect();
        if (proposed.length > 0) console.log(`relink: ${proposed.length} proposal(s) awaiting a decision`);
      }
    } catch (e) {
      console.error(`sync failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // A sync can outlast the interval; without this guard two overlapping runs would
  // race each other's writes to the same cache entries.
  const sync = guardReentry(syncOnce, () => console.log("sync: skipped, previous cycle still running"));

  /**
   * Ask the library index to scan -- but only when it is safe to.
   *
   * Navidrome no longer scans on its own (scan-on-startup off, no schedule); Shelf owns the
   * timing so a scan never runs against storage that is not mounted. The gate is the prober's
   * verdict: every enabled source connected (mounted and non-empty), and no scan already running.
   * A scan while any source is offline would flag that source's music missing inside the index,
   * which is the restart bug this whole change exists to end.
   */
  let lastScanReason = "";
  async function maybeScan(): Promise<void> {
    if (!library.startScan || !library.scanStatus) return;
    await prober.tick();

    let scanning = false;
    try { scanning = (await library.scanStatus()).scanning === true; } catch { scanning = false; }

    const decision = shouldTriggerScan({
      sources: sources.list().map((x) => ({ label: x.label, state: x.state, enabled: x.enabled })),
      scanning,
    });

    if (decision.scan) {
      console.log(`scan: triggering — ${decision.reason}`);
      lastScanReason = "";
      try { await library.startScan(); } catch (e) { console.error(`scan: trigger failed — ${e}`); }
    } else if (decision.reason !== lastScanReason) {
      // Logged once per change of reason, not every cycle: a NAS left off should say so once, not
      // fill the log with the same line every fifteen minutes.
      console.log(`scan: held off — ${decision.reason}`);
      lastScanReason = decision.reason;
    }
  }

  /**
   * The repair action behind POST /api/catalog/repair.
   *
   * It joins the same single-flight as the interval, so it can never run a sync concurrently with
   * one -- two writers on the catalog corrupt each other. It waits for any Navidrome scan to
   * finish first (bounded by the warm-up ceiling), because a clean sync run mid-scan would
   * re-poison exactly what it is meant to fix. Recovered = albums missing before minus after.
   */
  const repair = createRepair({
    countMissing: () => store.listAlbums().filter((a) => a.missingSince !== null).length,
    runClean: () => sync.join(),
    ...(library.scanStatus ? { scanStatus: () => library.scanStatus!() } : {}),
  });

  return { sync, lock, maybeScan, repair, firstCatalogSettled, artProgress: () => artProgress };
}
