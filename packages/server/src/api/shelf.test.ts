import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createArtCache } from "../art/cache.js";
import { createCatalogStore } from "../catalog/store.js";
import { createStars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { currentSummary, summaryOpened } from "../catalog/newLibrary.js";
import { createReadiness } from "../readiness.js";
import { buildServer } from "../index.js";
import type { LibraryProvider } from "../library/types.js";

let dir: string; let db: Database; let app: ReturnType<typeof buildServer>;

const library: LibraryProvider = {
  async *listAlbums() {}, getAlbum: async () => { throw new Error("unused"); },
  streamUrl: () => "", artUrl: () => "",
  fetchArt: async () =>
    sharp({ create: { width: 600, height: 600, channels: 3, background: { r: 20, g: 90, b: 60 } } })
      .jpeg().toBuffer(),
  health: async () => ({ ok: true }),
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-api-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });

  const store = createCatalogStore(db);
  store.upsertAlbum({
    workId: "h1:alb", albumArtist: "Radiohead", title: "In Rainbows", year: 2007,
    trackCount: 2, durationS: 400, upstreamId: "u1", artHash: null, sourceId: 1, missingSince: null,
  });
  store.upsertAlbum({
    workId: "h1:gone", albumArtist: "Radiohead", title: "Amnesiac", year: 2001,
    trackCount: 1, durationS: 200, upstreamId: "u2", artHash: null, sourceId: 1,
    missingSince: "2026-08-01T00:00:00Z",
  });
  for (const [i, t] of ["Nude", "Reckoner"].entries()) {
    store.upsertTrack({
      workId: `h1:tr${i}`, albumWorkId: "h1:alb", title: t, artist: "Radiohead",
      disc: 1, track: i + 1, durationS: 200, upstreamId: `s${i}`, missingSince: null,
    });
  }

  app = buildServer({
    store, db, stars: createStars(db),
    artCache: createArtCache({ dir: join(dir, "art"), library }),
  });
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

describe("GET /api/shelf", () => {
  it("leaves the albums out when asked (?albums=none), keeping every setting", async () => {
    const all = (await app.inject({ url: "/api/shelf" })).json();
    const lean = (await app.inject({ url: "/api/shelf?albums=none" })).json();
    expect(lean.albums).toEqual([]);
    expect(all.albums.length).toBeGreaterThan(0);
    const { albums: _a, ...settings } = all;
    const { albums: _b, ...leanSettings } = lean;
    expect(leanSettings).toEqual(settings);
  });

  it("returns albums with the fields the shelf renders", async () => {
    const res = await app.inject({ url: "/api/shelf" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.theme).toBe("slice");
    expect(body.albums).toHaveLength(2);
    expect(body.albums[0]).toMatchObject({
      workId: expect.any(String), title: expect.any(String),
      albumArtist: "Radiohead", starred: false,
    });
    // artHash must be present (null is fine) so the UI can cache-bust its art URLs.
    expect(body.albums[0]).toHaveProperty("artHash");
  });

  it("carries the label colour for the theme being rendered", async () => {
    const workId = (await app.inject({ url: "/api/shelf" })).json().albums[0].workId as string;
    db.prepare("UPDATE albums SET label_colours = ? WHERE work_id = ?")
      .run(JSON.stringify({ slice: "dark", palette: "light", jewel: "dark" }), workId);

    const onSlice = (await app.inject({ url: "/api/shelf" })).json();
    expect(onSlice.albums.find((a: { workId: string }) => a.workId === workId).labelColour).toBe("dark");

    // Switching theme must switch the answer: the label sits on a different surface in each,
    // so one value for all four would be wrong for exactly the albums this exists to fix.
    db.prepare("INSERT INTO settings (key, value) VALUES ('spine_theme', 'palette') "
      + "ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    const onPalette = (await app.inject({ url: "/api/shelf" })).json();
    expect(onPalette.albums.find((a: { workId: string }) => a.workId === workId).labelColour).toBe("light");
  });

  it("defaults an undecided album to light rather than omitting the field", async () => {
    const body = (await app.inject({ url: "/api/shelf" })).json();
    expect(body.albums.every((a: { labelColour: string }) => a.labelColour === "light")).toBe(true);
  });

  it("reports the album animation, defaulting to the swing", async () => {
    expect((await app.inject({ url: "/api/shelf" })).json().animation).toBe("swing");
  });

  it("accepts the turn or instant, and refuses the retired and the unknown", async () => {
    expect((await app.inject({
      method: "PUT", url: "/api/settings/album_animation", payload: { value: "instant" },
    })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/shelf" })).json().animation).toBe("instant");

    for (const value of ["slide", "fade", "explode"]) {
      expect((await app.inject({
        method: "PUT", url: "/api/settings/album_animation", payload: { value },
      })).statusCode).toBe(400);
    }
  });

  it("reads a retired opening (slide, fade) left in the database as the turn", async () => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('album_animation', 'fade') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    expect((await app.inject({ url: "/api/shelf" })).json().animation).toBe("swing");
  });

  it("searches albums, songs and artists", async () => {
    const res = await app.inject({ url: "/api/search?q=nude" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.songs.map((s: { workId: string }) => s.workId)).toEqual(["h1:tr0"]);
    expect(body.songs[0]).toMatchObject({ albumWorkId: "h1:alb", albumTitle: "In Rainbows" });

    const artist = (await app.inject({ url: "/api/search?q=radiohead" })).json();
    // Both Radiohead albums count, including the missing-but-still-catalogued one.
    expect(artist.artists).toEqual([{ name: "Radiohead", albumCount: 2 }]);
    expect(artist.albums.map((a: { workId: string }) => a.workId)).toContain("h1:alb");

    expect((await app.inject({ url: "/api/search?q=" })).json())
      .toEqual({ albums: [], songs: [], artists: [] });
  });

  it("toggles rich search and reports it on the shelf", async () => {
    expect((await app.inject({ url: "/api/shelf" })).json().richSearch).toBe(false);
    expect((await app.inject({
      method: "PUT", url: "/api/settings/rich_search", payload: { value: "on" },
    })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/shelf" })).json().richSearch).toBe(true);
    expect((await app.inject({
      method: "PUT", url: "/api/settings/rich_search", payload: { value: "maybe" },
    })).statusCode).toBe(400);
  });

  it("toggles spine title direction and reports it", async () => {
    expect((await app.inject({ url: "/api/shelf" })).json().titleDir).toBe("down");
    expect((await app.inject({
      method: "PUT", url: "/api/settings/spine_title_dir", payload: { value: "up" },
    })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/shelf" })).json().titleDir).toBe("up");
    expect((await app.inject({
      method: "PUT", url: "/api/settings/spine_title_dir", payload: { value: "sideways" },
    })).statusCode).toBe(400);
  });

  it("sizes the open album's track rows, compact by default", async () => {
    expect((await app.inject({ url: "/api/shelf" })).json().trackRows).toBe("compact");
    expect((await app.inject({
      method: "PUT", url: "/api/settings/track_rows", payload: { value: "large" },
    })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/shelf" })).json().trackRows).toBe("large");
    expect((await app.inject({
      method: "PUT", url: "/api/settings/track_rows", payload: { value: "huge" },
    })).statusCode).toBe(400);
  });

  it("picks a shelf board and reports it, refusing an unknown one", async () => {
    expect((await app.inject({ url: "/api/shelf" })).json().board).toBe("none");
    expect((await app.inject({
      method: "PUT", url: "/api/settings/shelf_board", payload: { value: "oak" },
    })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/shelf" })).json().board).toBe("oak");
    expect((await app.inject({
      method: "PUT", url: "/api/settings/shelf_board", payload: { value: "mahogany" },
    })).statusCode).toBe(400);
  });

  it("sorts the albums shelf by genre with a named bookend before each group, and back again", async () => {
    const store = createCatalogStore(db);
    for (const [i, genre] of ["soul", "soul", "soul", "rock", "rock", "rock"].entries()) {
      store.upsertAlbum({
        workId: `h1:g${i}`, albumArtist: `Artist ${i}`, title: `Album ${i}`, year: 1990 + i,
        trackCount: 1, durationS: 100, upstreamId: `g${i}`, artHash: null, sourceId: 1, missingSince: null, genre,
      });
    }
    expect((await app.inject({ url: "/api/shelf" })).json()).toMatchObject({ albumSort: "artist", bookendStyle: "neon" });
    expect((await app.inject({ url: "/api/shelves/albums" })).json().items.some((i: { bookend?: boolean }) => i.bookend))
      .toBe(false);

    expect((await app.inject({
      method: "PUT", url: "/api/settings/album_sort", payload: { value: "genre" },
    })).statusCode).toBe(200);
    const items = (await app.inject({ url: "/api/shelves/albums" })).json().items as { id: string; title: string; bookend?: boolean; kind: string }[];
    expect(items.filter((i) => i.bookend).map((i) => i.title)).toEqual(["Rock", "Soul", "Unknown genre"]);
    expect(items[0]).toMatchObject({ id: "bookend:genre:rock", kind: "albums", bookend: true });
    expect(items[1]!.id).toBe("h1:g3");

    expect((await app.inject({
      method: "PUT", url: "/api/settings/album_sort", payload: { value: "shuffle" },
    })).statusCode).toBe(400);
    expect((await app.inject({
      method: "PUT", url: "/api/settings/bookend_style", payload: { value: "brass" },
    })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/shelf" })).json().bookendStyle).toBe("brass");
    expect((await app.inject({
      method: "PUT", url: "/api/settings/bookend_style", payload: { value: "grey" },
    })).statusCode).toBe(400);
  });

  it("still refuses a setting that is not on the allowlist", async () => {
    expect((await app.inject({
      method: "PUT", url: "/api/settings/anything_else", payload: { value: "x" },
    })).statusCode).toBe(400);
  });

  it("no longer takes a shelf renderer: the wall is WebGL only", async () => {
    expect((await app.inject({
      method: "PUT", url: "/api/settings/shelf_renderer", payload: { value: "webgl" },
    })).statusCode).toBe(400);
    expect((await app.inject({ url: "/api/shelf" })).json()).not.toHaveProperty("renderer");
  });

  it("flags a missing album rather than hiding it", async () => {
    const body = (await app.inject({ url: "/api/shelf" })).json();
    const gone = body.albums.find((a: { workId: string }) => a.workId === "h1:gone");
    expect(gone.missing).toBe(true);
  });

  it("does not leak upstream ids", async () => {
    const raw = (await app.inject({ url: "/api/shelf" })).body;
    expect(raw).not.toContain("upstreamId");
    expect(raw).not.toContain("u1");
  });

  it("serves the shelf without contacting upstream at all", async () => {
    // library.listAlbums yields nothing; a shelf that queried upstream would be empty.
    const body = (await app.inject({ url: "/api/shelf" })).json();
    expect(body.albums.length).toBe(2);
  });
});

describe("GET /api/album/:workId", () => {
  it("returns tracks in disc/track order with star flags", async () => {
    const res = await app.inject({ url: "/api/album/h1:alb" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.tracks.map((t: { title: string }) => t.title)).toEqual(["Nude", "Reckoner"]);
    expect(body.starredCount).toBe(0);
  });

  it("404s for an unknown album", async () => {
    expect((await app.inject({ url: "/api/album/h1:nope" })).statusCode).toBe(404);
  });
});

describe("POST /api/stars", () => {
  it("stars a track and reflects it in the album detail", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/stars",
      payload: { workId: "h1:tr0", kind: "track", starred: true },
    });
    expect(res.statusCode).toBe(200);
    const body = (await app.inject({ url: "/api/album/h1:alb" })).json();
    expect(body.starredCount).toBe(1);
    expect(body.tracks.find((t: { workId: string }) => t.workId === "h1:tr0").starred).toBe(true);
    expect(body.album.starred).toBe(true);
  });

  it("rejects an invalid kind", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/stars",
      payload: { workId: "h1:tr0", kind: "sandwich", starred: true },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("settings", () => {
  it("reads and writes the spine theme", async () => {
    const put = await app.inject({ method: "PUT", url: "/api/settings/spine_theme", payload: { value: "palette" } });
    expect(put.statusCode).toBe(200);
    expect((await app.inject({ url: "/api/settings" })).json().spine_theme).toBe("palette");
  });

  it("no longer offers vinyl, and a wall left on it draws slice", async () => {
    const put = await app.inject({ method: "PUT", url: "/api/settings/spine_theme", payload: { value: "vinyl" } });
    expect(put.statusCode).toBe(400);
    db.prepare("INSERT INTO settings (key, value) VALUES ('spine_theme', 'vinyl') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    expect((await app.inject({ url: "/api/shelf" })).json().theme).toBe("slice");
  });

  it("rejects a theme that does not exist", async () => {
    const res = await app.inject({ method: "PUT", url: "/api/settings/spine_theme", payload: { value: "sparkles" } });
    expect(res.statusCode).toBe(400);
  });
});

describe("shelves", () => {
  // An empty shelf is still listed: a hidden one tells a person nothing, and looks like a bug
  // when it appears later.
  it("lists every shelf with what is on it, including the empty ones", async () => {
    const body = (await app.inject({ url: "/api/shelves" })).json();
    expect(body.shelves.map((s: { kind: string }) => s.kind))
      .toEqual(["albums", "recent", "playlists", "radio"]);
    expect(body.shelves[0].count).toBeGreaterThan(0); // albums
    expect(body.shelves[1].count).toBe(0); // recent -- nothing played in this fixture
    expect(body.shelves[2].count).toBe(0); // playlists
    expect(body.shelves[3].count).toBe(0); // radio
  });

  it("returns albums in the shape the shelf draws", async () => {
    const body = (await app.inject({ url: "/api/shelves/albums" })).json();
    expect(body.kind).toBe("albums");
    expect(body.items[0]).toMatchObject({
      id: expect.any(String), kind: "albums",
      title: expect.any(String), subtitle: expect.any(String),
      labelColour: expect.stringMatching(/^(light|dark)$/),
      unavailable: expect.any(Boolean),
    });
  });

  it("404s a shelf that does not exist", async () => {
    expect((await app.inject({ url: "/api/shelves/films" })).statusCode).toBe(404);
  });

  it("puts a played album on the recently-played shelf, drawn as an album", async () => {
    // h1:tr0 is a track of h1:alb (seeded in beforeEach). A play of it makes the album recent.
    db.prepare("INSERT INTO play_history (work_id, sink) VALUES ('h1:tr0', 'browser')").run();
    const body = (await app.inject({ url: "/api/shelves/recent" })).json();
    expect(body.kind).toBe("recent");
    expect(body.items.map((i: { id: string }) => i.id)).toContain("h1:alb");
    // kind "albums" so the client renders, opens and marks it exactly like the albums shelf.
    expect(body.items.find((i: { id: string }) => i.id === "h1:alb").kind).toBe("albums");
  });

  it("still flags a missing album as unavailable rather than hiding it", async () => {
    const body = (await app.inject({ url: "/api/shelves/albums" })).json();
    const gone = body.items.find((i: { id: string }) => i.id === "h1:gone");
    expect(gone.unavailable).toBe(true);
  });

  it("does not leak upstream ids", async () => {
    const raw = (await app.inject({ url: "/api/shelves/albums" })).body;
    expect(raw).not.toContain("upstream");
    expect(raw).not.toContain("u1");
  });
});

describe("sync status", () => {
  it("reports no outstanding decline on a healthy mirror", async () => {
    const body = (await app.inject({ url: "/api/sync" })).json();
    expect(body.declined).toBeNull();
    expect(body).toHaveProperty("lastSyncAt");
  });

  it("surfaces a decline in the shape the settings panel renders", async () => {
    db.prepare("INSERT INTO sync_state (key, value) VALUES ('last_declined_sync', ?) "
      + "ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify({ reason: "partial rescan", observed: 3, known: 400, at: "2026-08-31T19:00:00Z" }));

    const body = (await app.inject({ url: "/api/sync" })).json();
    expect(body.declined).toMatchObject({ reason: "partial rescan", observed: 3, known: 400 });
  });

  it("treats an unparseable record as no decline rather than failing the route", async () => {
    db.prepare("INSERT INTO sync_state (key, value) VALUES ('last_declined_sync', 'not json') "
      + "ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    const res = await app.inject({ url: "/api/sync" });
    expect(res.statusCode).toBe(200);
    expect(res.json().declined).toBeNull();
  });

  it("GET /api/sync names the new library until its summary is seen", async () => {
    expect((await app.inject({ url: "/api/sync" })).json().newLibrary).toBeNull();
    // pending: its first sync has not read it yet
    db.prepare("INSERT INTO settings (key, value) VALUES ('library_new:1', 'pending')").run();
    expect((await app.inject({ url: "/api/sync" })).json().newLibrary).toBeNull();
    db.prepare("UPDATE settings SET value = ? WHERE key = 'library_new:1'").run(JSON.stringify({
      sourceId: 1, label: "Local library", songs: 10, mbidShare: 1, albumArtistShare: 1, trustedShare: 1, playlistFiles: 0 }));
    expect((await app.inject({ url: "/api/sync" })).json().newLibrary).toEqual({ sourceId: 1, label: "Local library" });
    db.prepare("DELETE FROM settings WHERE key = 'library_new:1'").run();
    expect((await app.inject({ url: "/api/sync" })).json().newLibrary).toBeNull();
    // a library removed before its summary was seen: never named again (review M3)
    db.prepare("INSERT INTO settings (key, value) VALUES ('library_new:99', ?)").run(JSON.stringify({
      sourceId: 99, label: "Gone", songs: 1, mbidShare: 1, albumArtistShare: 1, trustedShare: 1, playlistFiles: 0 }));
    expect((await app.inject({ url: "/api/sync" })).json().newLibrary).toBeNull();
    expect(db.prepare("SELECT 1 FROM settings WHERE key = 'library_new:99'").get()).toBeUndefined();
  });

  it("GET /api/sync stops naming a new library once the wall has opened for it, though it stays in the check (review M4)", async () => {
    const summary = (id: number, label: string) => JSON.stringify({
      sourceId: id, label, songs: 10, mbidShare: 1, albumArtistShare: 1, trustedShare: 1, playlistFiles: 0 });
    db.prepare("INSERT INTO sources (id, kind, label, path) VALUES (2, 'local', 'Second', '/second') ON CONFLICT DO NOTHING").run();
    db.prepare("INSERT INTO settings (key, value) VALUES ('library_new:1', ?)").run(summary(1, "Local library"));
    db.prepare("INSERT INTO settings (key, value) VALUES ('library_new:2', ?)").run(summary(2, "Second"));
    expect((await app.inject({ url: "/api/sync" })).json().newLibrary).toEqual({ sourceId: 1, label: "Local library" });
    summaryOpened(db, 1);
    expect((await app.inject({ url: "/api/sync" })).json().newLibrary).toEqual({ sourceId: 2, label: "Second" });
    summaryOpened(db, 2);
    expect((await app.inject({ url: "/api/sync" })).json().newLibrary).toBeNull();
    expect(currentSummary(db)?.sourceId).toBe(1);
  });

  it("arms the one-shot override when a person accepts", async () => {
    expect((await app.inject({ method: "POST", url: "/api/sync/accept-expiry" })).statusCode).toBe(200);
    expect((db.prepare("SELECT value FROM sync_state WHERE key = 'expiry_override'").get() as
      { value: string }).value).toBe("1");
  });

  describe("removing an album from the shelf without deleting it", () => {
    it("hides it from /api/shelf and lists it under /api/hidden, then restores", async () => {
      const before = (await app.inject({ url: "/api/shelf" })).json().albums.length;

      const hidden = await app.inject({
        method: "POST", url: "/api/albums/h1:alb/hidden", payload: { hidden: true },
      });
      expect(hidden.statusCode).toBe(200);

      const shelf = (await app.inject({ url: "/api/shelf" })).json();
      expect(shelf.albums.some((a: { workId: string }) => a.workId === "h1:alb")).toBe(false);
      expect(shelf.albums.length).toBe(before - 1);

      const list = (await app.inject({ url: "/api/hidden" })).json();
      expect(list.albums.map((a: { workId: string }) => a.workId)).toContain("h1:alb");

      await app.inject({ method: "POST", url: "/api/albums/h1:alb/hidden", payload: { hidden: false } });
      const back = (await app.inject({ url: "/api/shelf" })).json();
      expect(back.albums.some((a: { workId: string }) => a.workId === "h1:alb")).toBe(true);
    });

    it("404s an album that does not exist", async () => {
      const res = await app.inject({
        method: "POST", url: "/api/albums/h1:nope/hidden", payload: { hidden: true },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("the startup gate", () => {
    it("reports ready when the server is built without a warm-up", async () => {
      // This suite's app passes no readiness, so the gate must never hold the wall.
      const body = (await app.inject({ url: "/api/ready" })).json();
      expect(body).toMatchObject({ ready: true, phase: "ready" });
    });

    it("reflects a readiness that is still warming up, then ready", async () => {
      const store = createCatalogStore(db);
      let t = 0;
      const readiness = createReadiness(() => t);
      readiness.set("syncing your collection");
      const gated = buildServer({
        store, db, stars: createStars(db),
        artCache: createArtCache({ dir: join(dir, "art2"), library }),
        readiness,
      });
      try {
        t = 5000;
        const warming = (await gated.inject({ url: "/api/ready" })).json();
        expect(warming).toMatchObject({ ready: false, phase: "syncing your collection", elapsedMs: 5000 });

        readiness.markReady();
        const done = (await gated.inject({ url: "/api/ready" })).json();
        expect(done.ready).toBe(true);
      } finally {
        await gated.close();
      }
    });
  });
});