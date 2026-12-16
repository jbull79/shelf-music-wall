import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCatalogStore } from "../catalog/store.js";
import { createPlaylists } from "../collection/playlists.js";
import { createStars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { buildServer } from "../index.js";

let dir: string; let db: Database; let app: ReturnType<typeof buildServer>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-plapi-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  const store = createCatalogStore(db);
  store.upsertAlbum({
    workId: "h1:alb", albumArtist: "R", title: "A", year: 2007, trackCount: 1,
    durationS: 200, upstreamId: "u", artHash: null, sourceId: 1, missingSince: null,
  });
  store.upsertTrack({
    workId: "h1:tr0", albumWorkId: "h1:alb", title: "T", artist: "R", disc: 1, track: 1,
    durationS: 200, upstreamId: "s", missingSince: null,
  });
  store.upsertTrack({
    workId: "h1:tr1", albumWorkId: "h1:alb", title: "T2", artist: "R", disc: 1, track: 2,
    durationS: 200, upstreamId: "s2", missingSince: null,
  });
  app = buildServer({ store, db, stars: createStars(db), playlists: createPlaylists(db) });
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

describe("playlist API", () => {
  it("refuses to edit one of Shelf's own playlists, and says it is Shelf's", async () => {
    const playlists = createPlaylists(db);
    const id = playlists.ensureAuto("sunday", "Sunday music");
    playlists.replaceItems(id, [{ workId: "h1:alb", kind: "album" }]);
    const shelfs = { statusCode: 409 };
    expect(await app.inject({ method: "PATCH", url: `/api/playlists/${id}`, payload: { name: "X" } })).toMatchObject(shelfs);
    expect(await app.inject({ method: "POST", url: `/api/playlists/${id}/items`, payload: { workId: "h1:tr0", kind: "track" } })).toMatchObject(shelfs);
    expect(await app.inject({ method: "DELETE", url: `/api/playlists/${id}/items/0`, payload: { workId: "h1:alb" } })).toMatchObject(shelfs);
    expect(await app.inject({ method: "DELETE", url: `/api/playlists/${id}` })).toMatchObject(shelfs);
    expect(playlists.items(id)).toHaveLength(1);
    expect((await app.inject({ url: `/api/playlists/${id}` })).json()).toMatchObject({ name: "Sunday music", auto: "sunday" });
  });

  it("creates and lists", async () => {
    const made = await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } });
    expect(made.statusCode).toBe(200);
    const list = (await app.inject({ url: "/api/playlists" })).json();
    expect(list.playlists).toEqual([{ id: expect.any(Number), name: "Mix", itemCount: 0, auto: null }]);
  });

  it("409s on a duplicate name instead of a 500", async () => {
    await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } });
    const dup = await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } });
    expect(dup.statusCode).toBe(409);
  });

  it("rejects an empty name", async () => {
    const res = await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "   " } });
    expect(res.statusCode).toBe(400);
  });

  it("adds a single track", async () => {
    const id = (await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } })).json().id;
    const res = await app.inject({
      method: "POST", url: `/api/playlists/${id}/items`,
      payload: { workId: "h1:tr0", kind: "track" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().added).toBe(1);
  });

  it("stores album-scope as the album itself, not a snapshot of its tracks", async () => {
    // The album has two tracks. Storing the album keeps one row; expanding would store two.
    // With a one-track fixture these two behaviours are indistinguishable, which is why the
    // fixture has a second track.
    const id = (await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } })).json().id;
    const res = await app.inject({
      method: "POST", url: `/api/playlists/${id}/items`,
      payload: { workId: "h1:alb", kind: "album" },
    });
    expect(res.json().added).toBe(1);
    const list = (await app.inject({ url: "/api/playlists" })).json();
    expect(list.playlists[0].itemCount).toBe(1);
    // Storing the album rather than its tracks is what lets a later resync pick up tracks
    // added to that album.
    const items = createPlaylists(db).items(id);
    expect(items).toEqual([{ workId: "h1:alb", kind: "album", position: 0 }]);
  });

  it("404s for a track that is not in the catalogue, writing nothing", async () => {
    const id = (await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } })).json().id;
    const res = await app.inject({
      method: "POST", url: `/api/playlists/${id}/items`,
      payload: { workId: "h1:nosuchtrack", kind: "track" },
    });
    expect(res.statusCode).toBe(404);
    const list = (await app.inject({ url: "/api/playlists" })).json();
    expect(list.playlists[0].itemCount).toBe(0);
  });

  it("404s when adding to a playlist that does not exist", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/playlists/999/items", payload: { workId: "h1:tr0", kind: "track" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("leaves no orphan item behind when the album does not exist", async () => {
    const id = (await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } })).json().id;
    const res = await app.inject({
      method: "POST", url: `/api/playlists/${id}/items`,
      payload: { workId: "h1:nosuchalbum", kind: "album" },
    });
    expect(res.statusCode).toBe(404);
    // The 404 must be the whole story: nothing was written.
    const list = (await app.inject({ url: "/api/playlists" })).json();
    expect(list.playlists[0].itemCount).toBe(0);
  });

  it("deletes a playlist", async () => {
    const id = (await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } })).json().id;
    expect((await app.inject({ method: "DELETE", url: `/api/playlists/${id}` })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/playlists" })).json().playlists).toHaveLength(0);
  });

  describe("reading a playlist's contents", () => {
    const makeMix = async (): Promise<number> =>
      (await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } })).json().id;

    it("resolves each entry to something renderable", async () => {
      const id = await makeMix();
      await app.inject({ method: "POST", url: `/api/playlists/${id}/items`, payload: { workId: "h1:tr0", kind: "track" } });
      await app.inject({ method: "POST", url: `/api/playlists/${id}/items`, payload: { workId: "h1:alb", kind: "album" } });

      const res = await app.inject({ url: `/api/playlists/${id}` });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        id, name: "Mix", auto: null,
        items: [
          {
            position: 0, workId: "h1:tr0", kind: "track", title: "T", artist: "R",
            albumWorkId: "h1:alb", artHash: null, trackCount: null, durationS: 200, missing: false,
          },
          {
            position: 1, workId: "h1:alb", kind: "album", title: "A", artist: "R",
            albumWorkId: "h1:alb", artHash: null, trackCount: 1, durationS: 200, missing: false,
            songs: [
              { workId: "h1:tr0", title: "T", artist: "R", durationS: 200 },
              { workId: "h1:tr1", title: "T2", artist: "R", durationS: 200 },
            ],
          },
        ],
      });
    });

    it("404s for a playlist that does not exist", async () => {
      expect((await app.inject({ url: "/api/playlists/999" })).statusCode).toBe(404);
    });

    it("keeps an entry whose album has gone missing, flagged rather than dropped", async () => {
      const id = await makeMix();
      await app.inject({ method: "POST", url: `/api/playlists/${id}/items`, payload: { workId: "h1:alb", kind: "album" } });
      db.prepare("UPDATE albums SET missing_since = ? WHERE work_id = ?").run("2026-01-01T00:00:00Z", "h1:alb");

      const items = (await app.inject({ url: `/api/playlists/${id}` })).json().items;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ workId: "h1:alb", title: "A", missing: true });
    });

    it("keeps an entry that resolves to nothing at all", async () => {
      const id = await makeMix();
      // Only a botched rehash can produce this, and the route cannot create it -- but a row
      // that silently vanishes is how someone loses a playlist without being told.
      db.prepare("INSERT INTO playlist_items (playlist_id, position, work_id, kind) VALUES (?, 0, ?, 'track')")
        .run(id, "h1:vanished");

      const items = (await app.inject({ url: `/api/playlists/${id}` })).json().items;
      expect(items).toEqual([{
        position: 0, workId: "h1:vanished", kind: "track", title: null, artist: null,
        albumWorkId: null, artHash: null, trackCount: null, durationS: null, missing: true,
      }]);
    });
  });

  describe("removing an item", () => {
    const twoTracks = async (): Promise<number> => {
      const id = (await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } })).json().id;
      for (const workId of ["h1:tr0", "h1:tr1"]) {
        await app.inject({ method: "POST", url: `/api/playlists/${id}/items`, payload: { workId, kind: "track" } });
      }
      return id;
    };

    it("removes the addressed item and renumbers the rest", async () => {
      const id = await twoTracks();
      const res = await app.inject({
        method: "DELETE", url: `/api/playlists/${id}/items/0`, payload: { workId: "h1:tr0" },
      });
      expect(res.statusCode).toBe(200);
      const items = (await app.inject({ url: `/api/playlists/${id}` })).json().items;
      expect(items).toEqual([expect.objectContaining({ position: 0, workId: "h1:tr1" })]);
    });

    it("409s rather than deleting the wrong row when the caller's positions are stale", async () => {
      const id = await twoTracks();
      // Someone else removes item 0, so h1:tr1 slides from position 1 to position 0. A client
      // still showing the old list now asks to delete position 1 -- which no longer exists --
      // or position 0 believing it is h1:tr0.
      await app.inject({ method: "DELETE", url: `/api/playlists/${id}/items/0`, payload: { workId: "h1:tr0" } });

      const stale = await app.inject({
        method: "DELETE", url: `/api/playlists/${id}/items/0`, payload: { workId: "h1:tr0" },
      });
      expect(stale.statusCode).toBe(409);
      const items = (await app.inject({ url: `/api/playlists/${id}` })).json().items;
      expect(items).toEqual([expect.objectContaining({ workId: "h1:tr1" })]);
    });

    it("requires the caller to say what it thinks it is deleting", async () => {
      const id = await twoTracks();
      const res = await app.inject({ method: "DELETE", url: `/api/playlists/${id}/items/0` });
      expect(res.statusCode).toBe(400);
    });
  });

  describe("renaming", () => {
    it("renames a playlist", async () => {
      const id = (await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } })).json().id;
      const res = await app.inject({ method: "PATCH", url: `/api/playlists/${id}`, payload: { name: "Driving" } });
      expect(res.statusCode).toBe(200);
      expect((await app.inject({ url: "/api/playlists" })).json().playlists[0].name).toBe("Driving");
    });

    it("rejects an empty name and 404s an unknown playlist", async () => {
      const id = (await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } })).json().id;
      expect((await app.inject({ method: "PATCH", url: `/api/playlists/${id}`, payload: { name: "  " } })).statusCode).toBe(400);
      expect((await app.inject({ method: "PATCH", url: "/api/playlists/999", payload: { name: "X" } })).statusCode).toBe(404);
    });

    it("409s when the new name is already taken", async () => {
      const id = (await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } })).json().id;
      await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Driving" } });
      const res = await app.inject({ method: "PATCH", url: `/api/playlists/${id}`, payload: { name: "Driving" } });
      expect(res.statusCode).toBe(409);
    });
  });

  it("lists an album's songs under it, in play order, leaving out a missing one; none under a song", async () => {
    const store = createCatalogStore(db);
    store.upsertTrack({
      workId: "h1:gone", albumWorkId: "h1:alb", title: "Gone", artist: "R", disc: 1, track: 3,
      durationS: 9, upstreamId: "s3", missingSince: "2026-12-01",
    });
    const id = (await app.inject({ method: "POST", url: "/api/playlists", payload: { name: "Mix" } })).json().id;
    for (const payload of [{ workId: "h1:alb", kind: "album" }, { workId: "h1:tr1", kind: "track" }]) {
      await app.inject({ method: "POST", url: `/api/playlists/${id}/items`, payload });
    }
    const { items } = (await app.inject({ url: `/api/playlists/${id}` })).json();
    expect(items[0].songs).toEqual([
      { workId: "h1:tr0", title: "T", artist: "R", durationS: 200 },
      { workId: "h1:tr1", title: "T2", artist: "R", durationS: 200 },
    ]);
    expect(items[1].songs).toBeUndefined();
  });
});
