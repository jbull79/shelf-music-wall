import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import type { UpstreamAlbum, UpstreamTrack } from "../library/types.js";
import { createCorrections, type Correction } from "./corrections.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-corr-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const up = (albumArtist: string): UpstreamAlbum => ({
  upstreamId: "al", mbid: null, albumArtist, title: "Chronicle", year: null, trackCount: 2, durationS: 400, coverArtId: null,
});
const tr = (id: string, artist: string, disc = 1, track = 1): UpstreamTrack => ({
  upstreamId: id, mbid: null, title: `Song ${id}`, artist, disc, track, durationS: 200, path: null, format: "mp3", samplerate: null, bitDepth: null,
});
const c = (upstreamId: string, field: Correction["field"], value: string, was: string, findingId = "f1"): Correction =>
  ({ upstreamId, field, value, was, findingId, madeAt: "2026-10-23T20:00:00.000Z" });

describe("Shelf-side corrections", () => {
  it("applies a track's artist, disc and number", () => {
    const k = createCorrections(db);
    k.add([c("t1", "artist", "Coldplay", "04"), c("t1", "disc", "2", "1"), c("t1", "track", "7", "0")]);
    const out = k.apply(up("Coldplay"), [tr("t1", "04", 1, 0), tr("t2", "Coldplay", 1, 3)]);
    expect(out.tracks.map((t) => [t.artist, t.disc, t.track])).toEqual([["Coldplay", 2, 7], ["Coldplay", 1, 3]]);
  });

  it("applies a title: an iPod's untitled song named from MusicBrainz (2026-12-09)", () => {
    const k = createCorrections(db);
    k.add([c("t1", "title", "Locomotive Breath", "Song t1")]);
    expect(k.apply(up("Jethro Tull"), [tr("t1", "Jethro Tull")]).tracks[0]!.title).toBe("Locomotive Breath");
  });

  it("an album artist applies when the album's corrected tracks agree on it", () => {
    const k = createCorrections(db);
    // a song the fix never saw (hidden, or added later) does not undo it (final review I1)
    k.add([c("t1", "albumArtist", "Creedence Clearwater Revival", "Various Artists")]);
    expect(k.apply(up("Various Artists"), [tr("t1", "CCR"), tr("t2", "CCR")]).up.albumArtist).toBe("Creedence Clearwater Revival");
    // two that disagree: the file's own
    k.add([c("t2", "albumArtist", "CCR", "Various Artists")]);
    expect(k.apply(up("Various Artists"), [tr("t1", "CCR"), tr("t2", "CCR")]).up.albumArtist).toBe("Various Artists");
  });

  it("a file retagged at the source drops its correction", () => {
    const k = createCorrections(db);
    k.add([c("t1", "artist", "Coldplay", "04")]);
    const out = k.apply(up("Coldplay"), [tr("t1", "Coldplay Band")]);
    expect(out.tracks[0]!.artist).toBe("Coldplay Band");
    expect(k.listByFinding().size).toBe(0);
  });

  it("removing a finding's corrections hands them back", () => {
    const k = createCorrections(db);
    k.add([c("t1", "artist", "Coldplay", "04", "artist:a"), c("t9", "artist", "X", "Y", "artist:b")]);
    expect(k.removeFinding("artist:a").map((x) => x.upstreamId)).toEqual(["t1"]);
    expect([...k.listByFinding().keys()]).toEqual(["artist:b"]);
  });

  it("a later fix of the same field keeps the file's own tag as what it replaced", () => {
    const k = createCorrections(db);
    k.add([c("t1", "disc", "2", "1", "discs:a")]);
    k.add([c("t1", "disc", "3", "2", "numbers:a")]);
    expect(k.apply(up("X"), [tr("t1", "X", 1, 1)]).tracks[0]!.disc).toBe(3);
  });
});
