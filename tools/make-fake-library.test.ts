import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateLibrary } from "./make-fake-library.js";

let dir: string;
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

describe("generateLibrary", () => {
  it("creates one folder per album with tracks and a cover", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-fx-"));
    const albums = await generateLibrary({ outDir: dir, albums: 3, seed: 42 });

    expect(albums).toHaveLength(3);
    for (const a of albums) {
      const files = await readdir(a.dir);
      expect(files).toContain("cover.jpg");
      expect(files.filter((f) => f.endsWith(".mp3")).length).toBe(a.tracks.length);
      const cover = await stat(join(a.dir, "cover.jpg"));
      expect(cover.size).toBeGreaterThan(1000);
    }
  }, 120_000);

  it("is deterministic for a given seed", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-fx-"));
    const a = await generateLibrary({ outDir: join(dir, "a"), albums: 2, seed: 7 });
    const b = await generateLibrary({ outDir: join(dir, "b"), albums: 2, seed: 7 });
    expect(a.map((x) => x.album)).toEqual(b.map((x) => x.album));
    expect(a.map((x) => x.tracks.map((t) => t.title))).toEqual(b.map((x) => x.tracks.map((t) => t.title)));
  }, 120_000);

  it("disambiguates colliding (artist, album) name draws so every album gets its own directory", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-fx-"));
    // seed=105 with 8 albums is known to redraw the same (artist, base album
    // name) pair — "The Mordant" / "Slow Water 9" — at album index 0 and
    // again at index 4. That's the exact scenario that used to make the
    // second album's mkdir a silent no-op and overwrite the first album's
    // files on disk.
    const albums = await generateLibrary({ outDir: dir, albums: 8, seed: 105 });

    expect(albums).toHaveLength(8);

    // The collision actually happened: two returned entries share an artist
    // but were disambiguated into distinct album names.
    const byArtist = new Map<string, string[]>();
    for (const a of albums) {
      byArtist.set(a.artist, [...(byArtist.get(a.artist) ?? []), a.album]);
    }
    const sameArtistAlbumNames = byArtist.get("The Mordant");
    expect(sameArtistAlbumNames).toBeDefined();
    expect(sameArtistAlbumNames!.length).toBeGreaterThan(1);
    expect(new Set(sameArtistAlbumNames)).toHaveLength(sameArtistAlbumNames!.length);

    // Every returned album has its own directory, all distinct, and every
    // directory on disk matches a returned entry exactly.
    const dirs = new Set(albums.map((a) => a.dir));
    expect(dirs.size).toBe(albums.length);

    let dirsOnDisk = 0;
    for (const artistName of await readdir(dir)) {
      const artistDir = join(dir, artistName);
      dirsOnDisk += (await readdir(artistDir)).length;
    }
    expect(dirsOnDisk).toBe(albums.length);

    for (const a of albums) {
      const files = await readdir(a.dir);
      const mp3s = files.filter((f) => f.endsWith(".mp3"));
      expect(mp3s.length).toBe(a.tracks.length);
      expect(files).toContain("cover.jpg");
    }
  }, 120_000);
});
