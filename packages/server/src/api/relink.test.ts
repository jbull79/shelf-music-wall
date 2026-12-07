import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCatalogStore } from "../catalog/store.js";
import { createRelink } from "../collection/relink.js";
import { createStars } from "../collection/stars.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { buildServer } from "../index.js";

let dir: string; let db: Database; let app: ReturnType<typeof buildServer>;
let store: ReturnType<typeof createCatalogStore>;
let relink: ReturnType<typeof createRelink>;

function seed(
  workId: string, title: string, missingSince: string | null, durations = [201, 202, 203],
): void {
  store.upsertAlbum({
    workId, albumArtist: "Radiohead", title, year: 2007, trackCount: 3, durationS: 600,
    upstreamId: `u-${workId}`, artHash: null, sourceId: 1, missingSince,
  });
  durations.forEach((d, i) => store.upsertTrack({
    workId: `${workId}-t${i}`, albumWorkId: workId, title: `T${i}`, artist: "Radiohead",
    disc: 1, track: i + 1, durationS: d, upstreamId: `s-${workId}-${i}`, missingSince,
  }));
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-relinkapi-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  store = createCatalogStore(db);
  relink = createRelink({ db, store });
  app = buildServer({ store, db, stars: createStars(db), relink });
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

describe("relink API", () => {
  it("reports nothing when nothing is missing", async () => {
    seed("h1:here", "In Rainbows", null);
    const res = await app.inject({ url: "/api/relink" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ candidates: [] });
  });

  it("offers a proposal with both albums named", async () => {
    seed("h1:old", "In Rainbows", "2026-01-01");
    seed("h1:new", "In Rainbows (Remaster)", null);
    relink.detect();

    const body = (await app.inject({ url: "/api/relink" })).json();
    expect(body.candidates).toHaveLength(1);
    expect(body.candidates[0]).toMatchObject({
      missing: { workId: "h1:old", title: "In Rainbows" },
      candidate: { workId: "h1:new", title: "In Rainbows (Remaster)" },
    });
    expect(body.candidates[0].score).toBeGreaterThan(0.72);
  });

  it("does not leak upstream ids", async () => {
    seed("h1:old", "In Rainbows", "2026-01-01");
    seed("h1:new", "In Rainbows (Remaster)", null);
    relink.detect();
    const raw = (await app.inject({ url: "/api/relink" })).body;
    expect(raw).not.toContain("upstream");
    expect(raw).not.toContain("u-h1:old");
  });

  it("confirming moves the star and closes the proposal", async () => {
    seed("h1:old", "In Rainbows", "2026-01-01");
    seed("h1:new", "In Rainbows (Remaster)", null);
    createStars(db).set("h1:old", "album", true);
    const id = relink.detect()[0]!.id;

    expect((await app.inject({ method: "POST", url: `/api/relink/${id}/confirm` })).statusCode).toBe(200);
    expect(createStars(db).isStarred("h1:new")).toBe(true);
    expect((await app.inject({ url: "/api/relink" })).json().candidates).toEqual([]);
  });

  it("409s a second confirm rather than reporting success twice", async () => {
    seed("h1:old", "In Rainbows", "2026-01-01");
    seed("h1:new", "In Rainbows (Remaster)", null);
    const id = relink.detect()[0]!.id;

    await app.inject({ method: "POST", url: `/api/relink/${id}/confirm` });
    const again = await app.inject({ method: "POST", url: `/api/relink/${id}/confirm` });
    expect(again.statusCode).toBe(409);
  });

  it("rejecting leaves both albums exactly as they were", async () => {
    seed("h1:old", "In Rainbows", "2026-01-01");
    seed("h1:new", "In Rainbows (Remaster)", null);
    createStars(db).set("h1:old", "album", true);
    const id = relink.detect()[0]!.id;

    await app.inject({ method: "POST", url: `/api/relink/${id}/reject` });
    expect(createStars(db).isStarred("h1:old")).toBe(true);
    expect(store.getAlbum("h1:old")).toBeDefined();
  });

  // The one route that deletes anything. It must refuse everything else.
  it("purges a missing album, and refuses a present one", async () => {
    seed("h1:gone", "Kid A", "2026-01-01");
    seed("h1:here", "In Rainbows", null);

    expect((await app.inject({ method: "DELETE", url: "/api/relink/cleanup/h1:here" })).statusCode).toBe(404);
    expect(store.getAlbum("h1:here")).toBeDefined();

    expect((await app.inject({ method: "DELETE", url: "/api/relink/cleanup/h1:gone" })).statusCode).toBe(200);
    expect(store.getAlbum("h1:gone")).toBeUndefined();
  });

  it("closes the rival proposal when one is confirmed, so one album cannot take two histories", async () => {
    seed("h1:old", "In Rainbows", "2026-01-01");
    seed("h1:also-old", "In Rainbows Disc 1", "2026-01-01");
    seed("h1:new", "In Rainbows (Remaster)", null);
    const open = relink.detect();
    expect(open.length).toBe(2);

    await app.inject({ method: "POST", url: `/api/relink/${open[0]!.id}/confirm` });
    expect((await app.inject({ url: "/api/relink" })).json().candidates).toEqual([]);
  });

  it("lists a missing album for cleanup only while no proposal is open for it", async () => {
    seed("h1:old", "In Rainbows", "2026-01-01");
    seed("h1:new", "In Rainbows (Remaster)", null);
    // Distinct durations, or this scores as a match for h1:new too -- which is correct
    // behaviour, and not what this test is about.
    seed("h1:orphan", "Amnesiac", "2026-01-01", [95, 410, 133]);
    relink.detect();

    const body = (await app.inject({ url: "/api/relink/cleanup" })).json();
    expect(body.albums.map((a: { workId: string }) => a.workId)).toEqual(["h1:orphan"]);
  });
});
