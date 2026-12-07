import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createAlbumMerges } from "./albumMerges.js";
import { createCatalogStore } from "./store.js";
import { cachedTrusted, isTrusted, trustedAlbums } from "./trust.js";

const REL = "6d5e3f1a-0b2c-4d3e-8f9a-1b2c3d4e5f60";
const rec = (i: number): string => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

/** n songs, all with recording ids, in one folder. */
const songs = (n: number, dir = "/music/Band/Album"): { mbid: string | null; path: string | null; upstreamId: string | null }[] =>
  Array.from({ length: n }, (_, i) => ({ mbid: rec(i), path: `${dir}/${String(i + 1).padStart(2, "0")} Song.flac`, upstreamId: `f${i}` }));
const none = (): number => 0;

describe("isTrusted", () => {
  it("an album with a release id, recording ids, an artist and its own folder is trusted", () => {
    expect(isTrusted({ mbid: REL, albumArtist: "Radiohead" }, songs(10), none)).toBe(true);
  });

  it("not without a release id", () => {
    expect(isTrusted({ mbid: null, albumArtist: "Radiohead" }, songs(10), none)).toBe(false);
    expect(isTrusted({ mbid: "not-an-id", albumArtist: "Radiohead" }, songs(10), none)).toBe(false);
  });

  it("not when fewer than 9 in 10 songs carry a recording id", () => {
    const ts = songs(10);
    ts[0]!.mbid = null;
    expect(isTrusted({ mbid: REL, albumArtist: "Radiohead" }, ts, none)).toBe(true);
    ts[1]!.mbid = null;
    expect(isTrusted({ mbid: REL, albumArtist: "Radiohead" }, ts, none)).toBe(false);
  });

  it("not for [Unknown Artist]", () => {
    expect(isTrusted({ mbid: REL, albumArtist: "[Unknown Artist]" }, songs(10), none)).toBe(false);
    expect(isTrusted({ mbid: REL, albumArtist: "  " }, songs(10), none)).toBe(false);
  });

  it("a two-disc album in Disc1/ and Disc2/ is trusted", () => {
    const ts = [...songs(5, "/music/Band/Album/Disc1"), ...songs(5, "/music/Band/Album/CD 2")];
    expect(isTrusted({ mbid: REL, albumArtist: "Band" }, ts, none)).toBe(true);
    // two unrelated folders are not one album's
    const split = [...songs(5, "/music/Band/Album"), ...songs(5, "/music/Band/Other")];
    expect(isTrusted({ mbid: REL, albumArtist: "Band" }, split, none)).toBe(false);
  });

  it("not when another album's songs share its folder", () => {
    const asked: string[] = [];
    const mates = (dir: string): number => { asked.push(dir); return 3; };
    expect(isTrusted({ mbid: REL, albumArtist: "Band" }, songs(10), mates)).toBe(false);
    expect(asked).toEqual(["/music/Band/Album"]);
  });

  it("not with no songs, or a song with no path", () => {
    expect(isTrusted({ mbid: REL, albumArtist: "Band" }, [], none)).toBe(false);
    const ts = songs(10);
    ts[3]!.path = null;
    expect(isTrusted({ mbid: REL, albumArtist: "Band" }, ts, none)).toBe(false);
  });
});

describe("trustedAlbums", () => {
  let dir: string; let db: Database;
  let store: ReturnType<typeof createCatalogStore>;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-trust-"));
    db = openDb(join(dir, "t.db"));
    migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
    store = createCatalogStore(db);
  });
  afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

  function album(workId: string, artist: string, title: string, folder: string, opts: { mbid?: string | null; n?: number; missing?: boolean } = {}): void {
    const n = opts.n ?? 4;
    store.upsertAlbum({
      workId, albumArtist: artist, title, year: 2000, trackCount: n, durationS: 0, upstreamId: `u-${workId}`,
      artHash: null, sourceId: 1, missingSince: opts.missing ? "2026-01-01" : null, mbid: opts.mbid === undefined ? REL : opts.mbid,
    });
    for (let i = 0; i < n; i++) {
      store.upsertTrack({
        workId: `${workId}-t${i}`, albumWorkId: workId, title: `S${i}`, artist, disc: 1, track: i + 1, durationS: 0,
        upstreamId: `${workId}-f${i}`, missingSince: null, mbid: rec(i), path: `${folder}/${i}.flac`,
      });
    }
  }

  it("counts the live albums that pass, and not those sharing a folder", () => {
    album("a", "Radiohead", "OK Computer", "/music/Radiohead/OK Computer");
    album("b", "Blur", "Parklife", "/music/Loose");
    album("c", "Oasis", "Definitely Maybe", "/music/Loose");
    album("d", "Pulp", "Different Class", "/music/Pulp/DC", { missing: true });
    album("e", "Suede", "Suede", "/music/Suede/Suede", { mbid: null });
    expect([...trustedAlbums(db)].sort()).toEqual(["a"]);
  });

  it("trustedAlbums leaves out an album a merge rule built", () => {
    // two pieces of one title, merged by a confirmed rule; the merged album keeps a release id
    album("m1", "Various Artists", "Now 42", "/music/Now 42/Disc 1");
    album("a", "Radiohead", "OK Computer", "/music/Radiohead/OK Computer");
    createAlbumMerges({ db, store }).confirm("Now 42", "Various Artists");
    // the rule's pieces are gone into the merged album; whatever stands under the title is not trusted
    album("m1", "Various Artists", "Now 42", "/music/Now 42/Disc 1");
    expect(trustedAlbums(db).has("m1")).toBe(false);
    expect(trustedAlbums(db).has("a")).toBe(true);
  });

  it("is worked out at most once a minute on the Settings poll (review I3)", () => {
    album("h1:a", "Band", "Album", "/music/Band/Album");
    let t = 0;
    const cache = cachedTrusted(db, () => t);
    const first = cache();
    expect(first.has("h1:a")).toBe(true);
    db.prepare("UPDATE albums SET mbid = NULL").run();
    t = 59_000;
    expect(cache()).toBe(first);
    t = 61_000;
    expect(cache().has("h1:a")).toBe(false);
  });
});
