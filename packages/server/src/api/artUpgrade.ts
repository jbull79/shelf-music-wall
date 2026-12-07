import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { createArtCache } from "../art/cache.js";
import type { createCatalogStore } from "../catalog/store.js";
import type { ArtProvider } from "../artprovider/types.js";
import { discTotals, resolveLookup } from "../artprovider/lookup.js";
import { revertArt } from "../artprovider/revert.js";
import { lockedOut, upgradeArt, type UpgradeReport } from "../artprovider/upgrade.js";
import { hasRealArt, stockArtHashes } from "../artprovider/stockArt.js";

export interface ArtUpgradeDeps {
  store: ReturnType<typeof createCatalogStore>;
  artCache: ReturnType<typeof createArtCache>;
  provider: ArtProvider;
  /**
   * Shared with the sync's art pass. Both write the same files for the same album, and
   * overlapping them lets one overwrite the other's work -- an upgraded cover replaced by a
   * re-fetch of the small original.
   */
  artWork?: { run<T>(fn: () => Promise<T>): Promise<T>; busy(): boolean };
  /** Carefully tagged albums (catalog/trust.ts): never looked up, and counted so it shows. */
  trusted?: () => ReadonlySet<string>;
}

const revertBody = z.object({ workId: z.string().min(1).max(140) });

// Strict, so a caller still sending the retired dryRun or limit is told rather than silently
// given a real run it did not ask for.
const startBody = z.object({
  wantPx: z.number().int().min(100).max(4000).optional(),
}).strict();

const pendingQuery = z.object({ wantPx: z.coerce.number().int().min(100).max(4000).default(900) });
const blankToNull = (v: string | null): string | null => (v === null || v.trim() === "" ? null : v.trim());
const lookupBody = z.object({
  artist: z.string().max(200).nullable(),
  title: z.string().max(200).nullable(),
  disc: z.number().int().min(1).max(20).nullable(),
});

interface RunState {
  running: boolean;
  /** Queued behind the sync's art pass, which at boot walks the whole library. */
  waiting: boolean;
  done: number;
  total: number;
  current: string | null;
  startedAt: string | null;
  report: UpgradeReport | null;
  error: string | null;
}

/**
 * One long-running job, exposed as state to poll rather than a request to wait on.
 *
 * At one lookup every two seconds a library of four hundred albums is a quarter of an hour;
 * no HTTP request should be held open for that, and the wall must stay usable throughout.
 */
export function registerArtUpgradeRoutes(app: FastifyInstance, deps: ArtUpgradeDeps): void {
  const state: RunState = {
    running: false, waiting: false, done: 0, total: 0, current: null,
    startedAt: null, report: null, error: null,
  };
  let stopRequested = false;

  app.get("/api/art/upgrade", async () => {
    const albums = deps.store.listAlbums().filter((a) => a.missingSince === null);
    // The index's stand-in picture is no cover, whatever size it measured (stockArt.ts).
    const stock = stockArtHashes(albums);
    const measured = albums.filter((a) => a.artPx != null);
    const below = (px: number): number =>
      measured.filter((a) => !hasRealArt(a, stock) || (a.artPx ?? 0) < px).length;
    const trusted = deps.trusted?.() ?? new Set<string>();
    return {
      ...state,
      // What a person needs to decide whether to start: how many albums are below each
      // threshold, and how many we simply have not looked at yet.
      library: {
        albums: albums.length,
        measured: measured.length,
        below600: below(600),
        below900: below(900),
        noArt: albums.filter((a) => !hasRealArt(a, stock)).length,
        // tagged with MusicBrainz and left as they are (spec 2026-10-24): shown, not hidden
        trusted: albums.filter((a) => trusted.has(a.workId)).length,
      },
    };
  });

  app.post("/api/art/upgrade", async (req, reply) => {
    const parsed = startBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid request" });
    if (state.running) return reply.code(409).send({ error: "already running" });

    stopRequested = false;
    Object.assign(state, {
      running: true, waiting: true, done: 0, total: 0, current: null,
      startedAt: new Date().toISOString(), report: null, error: null,
    });

    state.waiting = false;

    // Deliberately not awaited: the response returns immediately and the browser polls.
    void (() => {
      return upgradeArt({
      store: deps.store,
      artCache: deps.artCache,
      provider: deps.provider,
      ...(deps.trusted ? { trusted: deps.trusted() } : {}),
      options: {
        wantPx: parsed.data.wantPx ?? 900,
        onProgress: (done, total, title) => {
          state.done = done; state.total = total; state.current = title;
        },
        shouldStop: () => stopRequested,
        // Per album, so a scan in progress delays each write rather than the whole job.
        ...(deps.artWork ? { lock: deps.artWork.run.bind(deps.artWork) } : {}),
      },
        log: (m) => console.log(m),
      });
    })()
      .then((report) => { state.report = report; })
      .catch((e: unknown) => {
        state.error = e instanceof Error ? e.message : String(e);
      })
      .finally(() => { state.running = false; state.waiting = false; state.current = null; });

    return { started: true };
  });

  /**
   * The albums the job has changed, newest first. Shown so a person can check the work rather
   * than take it on trust -- which is the only thing that makes replacing artwork acceptable.
   */
  app.get("/api/art/upgraded", async () => ({
    albums: deps.store.listUpgraded().map((a) => ({
      workId: a.workId,
      title: a.title,
      albumArtist: a.albumArtist,
      artHash: a.artHash,
      artPx: a.artPx ?? null,
      source: a.artSource ?? null,
      upgradedAt: a.artUpgradedAt ?? null,
      matchedAs: a.artMatchedAs ?? null,
    })),
  }));

  app.post("/api/art/revert", async (req, reply) => {
    const parsed = revertBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid request" });

    const album = deps.store.getAlbum(parsed.data.workId);
    if (!album) return reply.code(404).send({ error: "unknown album" });

    const result = await revertArt({
      store: deps.store,
      artCache: deps.artCache,
      workId: parsed.data.workId,
      ...(deps.artWork ? { lock: deps.artWork.run.bind(deps.artWork) } : {}),
    });
    return result;
  });

  /**
   * Accept an upgraded sleeve. Locks it, which keeps the new art and takes it off the review
   * list. The upgrade job reconsiders it only while it is under 900 px, and replaces it with any
   * bigger one (lockedOut; the owner, 2026-10-21 and 2026-10-24) -- which then waits for review afresh.
   * The counterpart to revert: one keeps the found cover, the other puts the original back --
   * both are a person ruling on it.
   */
  app.post("/api/art/keep", async (req, reply) => {
    const parsed = revertBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid request" });
    if (!deps.store.getAlbum(parsed.data.workId)) return reply.code(404).send({ error: "unknown album" });
    deps.store.setArtLocked(parsed.data.workId, true);
    return { kept: true };
  });

  /**
   * What the job has still to find, and the name it will search each one as. Shown so a person
   * can see why an album keeps coming back empty, and correct the search without renaming it.
   */
  app.get("/api/art/pending", async (req, reply) => {
    const parsed = pendingQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid wantPx" });
    const all = deps.store.listAlbums();
    const totals = discTotals(all);
    const stock = stockArtHashes(all);
    const real = (a: (typeof all)[number]): boolean => hasRealArt(a, stock);
    const trusted = deps.trusted?.() ?? new Set<string>();
    const albums = all
      .filter((a) => a.missingSince === null && !lockedOut(a) && !trusted.has(a.workId))
      .filter((a) => !real(a) || (a.artPx != null && a.artPx < parsed.data.wantPx))
      .sort((a, b) => (real(a) ? 0 : -1) - (real(b) ? 0 : -1) || (a.artPx ?? 0) - (b.artPx ?? 0))
      .map((a) => {
        const r = resolveLookup(a, totals);
        return {
          workId: a.workId, title: a.title, albumArtist: a.albumArtist, artPx: a.artPx ?? null, artHash: a.artHash,
          lookup: { artist: r.artist, title: r.album, disc: r.disc ?? null }, auto: r.auto,
        };
      });
    return { albums };
  });

  /** A person's correction to what an album is searched as. The album's own name is untouched. */
  app.put<{ Params: { workId: string } }>("/api/art/lookup/:workId", async (req, reply) => {
    const parsed = lookupBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid lookup" });
    const album = deps.store.getAlbum(req.params.workId);
    if (!album) return reply.code(404).send({ error: "unknown album" });
    const key = { artist: blankToNull(parsed.data.artist), title: blankToNull(parsed.data.title), disc: parsed.data.disc };
    const reset = key.artist === null && key.title === null && key.disc === null;
    deps.store.setArtLookup(album.workId, reset ? null : key);
    const r = resolveLookup(deps.store.getAlbum(album.workId)!, discTotals(deps.store.listAlbums()));
    return { ok: true, lookup: { artist: r.artist, title: r.album, disc: r.disc ?? null }, auto: r.auto };
  });

  app.post("/api/art/upgrade/stop", async () => {
    stopRequested = true;
    return { ok: true };
  });
}
