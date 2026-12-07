import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { mergeEvidence, type createAlbumMerges } from "../catalog/albumMerges.js";
import type { createCatalogStore } from "../catalog/store.js";
import type { createRelink } from "../collection/relink.js";

export interface RelinkDeps {
  relink: ReturnType<typeof createRelink>;
}

export interface MergeDeps {
  merges: ReturnType<typeof createAlbumMerges>;
  /** For the evidence beside each suggestion: the pieces' tracks (folders, numbers). */
  store?: Pick<ReturnType<typeof createCatalogStore>, "listTracks">;
  /**
   * Asks the entrypoint to sync now. Confirming retires the fragment rows immediately, so
   * without this the album is absent from the shelf until the next scheduled cycle -- up to
   * five minutes of a hole where the record used to be.
   */
  requestSync?: () => void;
}

const mergeBody = z.object({
  title: z.string().min(1).max(300),
  albumArtist: z.string().min(1).max(200).optional(),
});

/**
 * Album merges. Same shape as guided relink and for the same reason: the system proposes,
 * a person decides, and nothing in the catalog moves until they do.
 */
export function registerMergeRoutes(app: FastifyInstance, deps: MergeDeps): void {
  const { merges } = deps;

  app.get("/api/merges", async () => ({
    rules: merges.rules(),
    proposals: merges.propose().map((p) => ({
      title: p.title,
      suggestedArtist: p.suggestedArtist,
      distinctCovers: p.distinctCovers,
      artistChoices: p.artistChoices,
      fragmentCount: p.fragments.length,
      ...(deps.store ? { evidence: (() => {
        const pieces = p.fragments.map((f) => ({ albumArtist: f.albumArtist, tracks: deps.store!.listTracks(f.workId) }));
        return mergeEvidence(pieces.flatMap((x) => x.tracks), pieces);
      })() } : {}),
      // Enough to recognise the album without shipping every fragment to the wall.
      sample: p.fragments.slice(0, 6).map((f) => ({
        workId: f.workId, albumArtist: f.albumArtist, trackCount: f.trackCount, artHash: f.artHash,
      })),
    })),
  }));

  /** Every piece of one suggestion, with its songs, for "What's in it". */
  app.get<{ Querystring: { title?: string } }>("/api/merges/detail", async (req, reply) => {
    const title = req.query.title ?? "";
    const p = merges.propose(Number.MAX_SAFE_INTEGER).find((x) => x.title === title);
    if (!p) return reply.code(404).send({ error: "no such suggestion" });
    return {
      title: p.title,
      pieces: p.fragments.map((f) => {
        const tracks = deps.store?.listTracks(f.workId) ?? [];
        return {
          workId: f.workId, albumArtist: f.albumArtist, year: f.year, artHash: f.artHash,
          folder: mergeEvidence(tracks).folders[0] ?? null,
          tracks: tracks.slice(0, 40).map((t) => ({
            disc: t.disc, track: t.track, title: t.title, artist: t.artist, durationS: t.durationS,
          })),
        };
      }),
    };
  });

  app.post("/api/merges/confirm", async (req, reply) => {
    const parsed = mergeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid merge" });
    const result = merges.confirm(parsed.data.title, parsed.data.albumArtist ?? "Various Artists");
    deps.requestSync?.();
    return result;
  });

  app.post("/api/merges/dismiss", async (req, reply) => {
    const parsed = mergeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid merge" });
    merges.dismiss(parsed.data.title);
    return { ok: true };
  });

  app.post("/api/merges/reopen", async (req, reply) => {
    const parsed = mergeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid merge" });
    merges.reopen(parsed.data.title);
    return { ok: true };
  });
}

/**
 * The guided-relink surface. Nothing here acts on its own: every route either reports what
 * the system has proposed or carries out a decision a person has just made. See spec §5.2.
 */
export function registerRelinkRoutes(app: FastifyInstance, deps: RelinkDeps): void {
  const { relink } = deps;

  app.get("/api/relink", async () => ({
    candidates: relink.list().map((c) => ({
      id: c.id,
      score: c.score,
      detectedAt: c.detectedAt,
      missing: c.missing
        ? { workId: c.missing.workId, title: c.missing.title, albumArtist: c.missing.albumArtist,
            trackCount: c.missing.trackCount, artHash: c.missing.artHash }
        : null,
      candidate: c.candidate
        ? { workId: c.candidate.workId, title: c.candidate.title, albumArtist: c.candidate.albumArtist,
            trackCount: c.candidate.trackCount, artHash: c.candidate.artHash }
        : null,
    })),
  }));

  app.post<{ Params: { id: string } }>("/api/relink/:id/confirm", async (req, reply) => {
    const { moved } = relink.confirm(Number(req.params.id));
    // Nothing moved means the proposal was already answered, or one of its two albums has
    // since gone. Either way the caller's view is stale; say so rather than reporting success.
    if (moved === 0) return reply.code(409).send({ error: "proposal is no longer open" });
    return { moved };
  });

  app.post<{ Params: { id: string } }>("/api/relink/:id/reject", async (req) => {
    relink.reject(Number(req.params.id));
    return { ok: true };
  });

  app.get("/api/relink/cleanup", async () => ({
    albums: relink.cleanupList().map((a) => ({
      workId: a.workId, title: a.title, albumArtist: a.albumArtist,
      trackCount: a.trackCount, artHash: a.artHash, missingSince: a.missingSince,
    })),
  }));

  /**
   * The only route in the system that deletes an album. Guarded twice: the store must
   * already have it marked missing, and a human has to have asked for this specific one.
   */
  app.delete<{ Params: { workId: string } }>("/api/relink/cleanup/:workId", async (req, reply) => {
    const { deleted } = relink.purge(req.params.workId);
    if (!deleted) return reply.code(404).send({ error: "no missing album with that id" });
    return { ok: true };
  });
}
