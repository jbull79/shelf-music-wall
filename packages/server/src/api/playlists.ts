import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { createCatalogStore } from "../catalog/store.js";
import type { createPlaylists } from "../collection/playlists.js";

// Playlist routes. Split out of routes.ts (was one 800-line file); see the code-health spec.

export interface PlaylistDeps {
  playlists: ReturnType<typeof createPlaylists>;
  store: ReturnType<typeof createCatalogStore>;
}

const nameBody = z.object({ name: z.string().min(1).max(120) });
const itemBody = z.object({
  workId: z.string().min(1).max(140),
  kind: z.enum(["album", "track"]),
});

/** A playlist with every entry resolved, or null for an unknown id. */
export function playlistContents(deps: PlaylistDeps, id: number) {
  const { playlists, store } = deps;
  const playlist = playlists.get(id);
  if (!playlist) return null;
  const items = playlists.items(id).map((item) => {
    if (item.kind === "album") {
      const album = store.getAlbum(item.workId);
      return {
        position: item.position, workId: item.workId, kind: item.kind,
        title: album?.title ?? null, artist: album?.albumArtist ?? null,
        albumWorkId: album ? album.workId : null,
        artHash: album?.artHash ?? null,
        trackCount: album?.trackCount ?? null,
        durationS: album?.durationS ?? null,
        // An entry we cannot resolve at all is reported missing rather than dropped: a row
        // that silently vanishes is how someone loses a playlist without ever being told.
        missing: album === undefined || album.missingSince !== null,
        // what plays when this row does (the player's own expansion: player/service.ts)
        songs: album === undefined ? [] : store.listTracks(album.workId).filter((t) => t.missingSince === null)
          .map((t) => ({ workId: t.workId, title: t.title, artist: t.artist, durationS: t.durationS })),
      };
    }
    const track = store.getTrack(item.workId);
    const album = track ? store.getAlbum(track.albumWorkId) : undefined;
    return {
      position: item.position, workId: item.workId, kind: item.kind,
      title: track?.title ?? null, artist: track?.artist ?? null,
      albumWorkId: track?.albumWorkId ?? null,
      artHash: album?.artHash ?? null,
      trackCount: null,
      durationS: track?.durationS ?? null,
      missing: track === undefined || track.missingSince !== null,
    };
  });
  return { id: playlist.id, name: playlist.name, auto: playlist.auto, items };
}

/** The words for an edit to one of Shelf's own playlists (collection/moods.ts): it refills them. */
export const SHELF_FILLS_IT = "Shelf fills this playlist itself";

export function registerPlaylistRoutes(app: FastifyInstance, deps: PlaylistDeps): void {
  const { playlists, store } = deps;
  const shelfs = (id: string): boolean => (playlists.get(Number(id))?.auto ?? null) !== null;

  app.get("/api/playlists", async () => ({ playlists: playlists.list() }));

  app.post("/api/playlists", async (req, reply) => {
    const parsed = nameBody.safeParse(req.body);
    if (!parsed.success || parsed.data.name.trim() === "") {
      return reply.code(400).send({ error: "invalid playlist name" });
    }
    try {
      return playlists.create(parsed.data.name);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/already exists/i.test(msg)) return reply.code(409).send({ error: msg });
      throw e;
    }
  });

  app.post<{ Params: { id: string } }>("/api/playlists/:id/items", async (req, reply) => {
    if (shelfs(req.params.id)) return reply.code(409).send({ error: SHELF_FILLS_IT });
    const parsed = itemBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid item" });

    const id = Number(req.params.id);
    if (!playlists.list().some((p) => p.id === id)) {
      return reply.code(404).send({ error: "unknown playlist" });
    }

    // Validate before inserting: doing it the other way round leaves an orphan row behind
    // alongside the 404, which the caller has no way to discover or undo. Both kinds are
    // checked -- an unvalidated track id is just as permanently unresolvable as an album one.
    const exists = parsed.data.kind === "album"
      ? store.getAlbum(parsed.data.workId) !== undefined
      : store.getTrack(parsed.data.workId) !== undefined;
    if (!exists) {
      return reply.code(404).send({ error: `unknown ${parsed.data.kind}` });
    }

    // Album scope is stored as one album row, expanded at play time. Storing the album
    // rather than a snapshot of its tracks means a later resync picks up added tracks.
    const added = playlists.addItems(id, [parsed.data]);
    return { added };
  });

  // Contents, resolved here rather than in the browser: every entry is a bare work_id, and
  // leaving the lookup to the client means one fetch per row to render a list.
  app.get<{ Params: { id: string } }>("/api/playlists/:id", async (req, reply) =>
    playlistContents(deps, Number(req.params.id)) ?? reply.code(404).send({ error: "unknown playlist" }));

  app.patch<{ Params: { id: string } }>("/api/playlists/:id", async (req, reply) => {
    if (shelfs(req.params.id)) return reply.code(409).send({ error: SHELF_FILLS_IT });
    const parsed = nameBody.safeParse(req.body);
    if (!parsed.success || parsed.data.name.trim() === "") {
      return reply.code(400).send({ error: "invalid playlist name" });
    }
    try {
      if (!playlists.rename(Number(req.params.id), parsed.data.name)) {
        return reply.code(404).send({ error: "unknown playlist" });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/already exists/i.test(msg)) return reply.code(409).send({ error: msg });
      throw e;
    }
    return { ok: true };
  });

  // The body is not ceremony: removing an item renumbers every position after it, so a caller
  // working from a stale list would otherwise delete a row it never saw. Naming the work_id it
  // believes is there turns that into a refusal.
  app.delete<{ Params: { id: string; position: string } }>(
    "/api/playlists/:id/items/:position",
    async (req, reply) => {
      if (shelfs(req.params.id)) return reply.code(409).send({ error: SHELF_FILLS_IT });
      const parsed = z.object({ workId: z.string().min(1).max(140) }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: "expected workId" });

      const id = Number(req.params.id);
      if (!playlists.get(id)) return reply.code(404).send({ error: "unknown playlist" });

      const position = Number(req.params.position);
      if (!Number.isInteger(position) || position < 0) {
        return reply.code(400).send({ error: "invalid position" });
      }
      if (!playlists.removeItem(id, position, parsed.data.workId)) {
        return reply.code(409).send({ error: "playlist changed, refetch it" });
      }
      return { ok: true };
    },
  );

  app.delete<{ Params: { id: string } }>("/api/playlists/:id", async (req, reply) => {
    if (shelfs(req.params.id)) return reply.code(409).send({ error: SHELF_FILLS_IT });
    playlists.remove(Number(req.params.id));
    return { ok: true };
  });
}
