import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryProvider } from "../library/types.js";
import { createArtCache } from "./cache.js";

// Wraps the real implementation so writes still land on disk, but lets the atomicity
// test below observe every rename() call without racing an actual concurrent reader.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "shelf-art-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function coverBuf(): Promise<Buffer> {
  return sharp({ create: { width: 600, height: 600, channels: 3, background: { r: 40, g: 100, b: 70 } } })
    .jpeg().toBuffer();
}

function lib(fetchArt: LibraryProvider["fetchArt"]): LibraryProvider {
  return {
    async *listAlbums() {}, getAlbum: async () => { throw new Error("unused"); },
    streamUrl: () => "", artUrl: () => "", fetchArt, health: async () => ({ ok: true }),
  };
}

describe("art cache", () => {
  const square = async (px: number): Promise<Buffer> =>
    sharp({ create: { width: px, height: px, channels: 3, background: { r: 90, g: 60, b: 120 } } })
      .jpeg().toBuffer();

  // The measurement the whole of P4a turns on: without it a 130px sleeve and a 764px one are
  // indistinguishable on disk, because the cache normalised both to the same file.
  it("reports the shorter side of the source, and does not enlarge it on disk", async () => {
    const cache = createArtCache({ dir, library: lib(async () => square(130)) });
    const result = await cache.ensure("h1:small", "c1");

    expect(result.sourcePx).toBe(130);
    // Both halves matter. Reporting 130 while still writing a 900px file would leave the
    // cache upscaling every album in the library and hiding how bad the source is.
    const large = await sharp(cache.coverPath("h1:small", "large")).metadata();
    expect(large.width).toBe(130);
  });

  it("still downscales a source larger than the target", async () => {
    const cache = createArtCache({ dir, library: lib(async () => square(1600)) });
    const result = await cache.ensure("h1:big", "c1");

    expect(result.sourcePx).toBe(1600);
    expect((await sharp(cache.coverPath("h1:big", "large")).metadata()).width).toBe(900);
    expect((await sharp(cache.coverPath("h1:big", "small")).metadata()).width).toBe(300);
  });

  it("measures the shorter side of an oblong sleeve, not its width", async () => {
    const oblong = await sharp({
      create: { width: 800, height: 400, channels: 3, background: { r: 10, g: 10, b: 10 } },
    }).jpeg().toBuffer();
    const cache = createArtCache({ dir, library: lib(async () => oblong) });
    expect((await cache.ensure("h1:oblong", "c1")).sourcePx).toBe(400);
  });

  // Existing caches hold covers we upscaled to 900px, so the file cannot be measured -- a
  // 130px sleeve would read as 900 and the album would look fine when it is not.
  it("re-fetches once to measure a cover cached before sizes were recorded", async () => {
    const fetchArt = vi.fn(async () => square(130));
    const cache = createArtCache({ dir, library: lib(fetchArt) });
    await cache.ensure("h1:legacy", "c1");

    const metaFile = join(dir, "h1_legacy.meta.json");
    const meta = JSON.parse(await readFile(metaFile, "utf8")) as Record<string, unknown>;
    delete meta.sourcePx;
    await writeFile(metaFile, JSON.stringify(meta));

    const again = await cache.ensure("h1:legacy", "c1");

    expect(again.sourcePx).toBe(130);
    expect(fetchArt).toHaveBeenCalledTimes(2);
  });

  it("reports no measurement for an album with no art", async () => {
    const cache = createArtCache({ dir, library: lib(async () => { throw new Error("none"); }) });
    expect((await cache.ensure("h1:none", null)).sourcePx).toBeNull();
  });

  it("reports null rather than a stale number when the fetch fails", async () => {
    const cache = createArtCache({ dir, library: lib(async () => { throw new Error("offline"); }) });
    const result = await cache.ensure("h1:fails", "c1");
    expect(result.sourcePx).toBeNull();
    expect(result.artHash).toBeNull();
  });

  it("reports a label colour per theme, opposite for opposite covers", async () => {
    const pale = async () => sharp({ create: { width: 600, height: 600, channels: 3, background: { r: 242, g: 240, b: 235 } } }).jpeg().toBuffer();
    const dark = async () => sharp({ create: { width: 600, height: 600, channels: 3, background: { r: 18, g: 16, b: 22 } } }).jpeg().toBuffer();

    const onPale = await createArtCache({ dir, library: lib(pale) }).ensure("h1:pale", "c1");
    const onDark = await createArtCache({ dir, library: lib(dark) }).ensure("h1:dark", "c2");

    expect(onPale.labelColours.slice).toBe("dark");
    expect(onDark.labelColours.slice).toBe("light");
    // Every theme gets an answer, not just the one that shows real art.
    expect(Object.keys(onPale.labelColours).sort()).toEqual(["jewel", "jewelslice", "palette", "slice"]);
  });

  it("fills in label colours for a cache written before they existed, without re-rendering", async () => {
    const fetchArt = vi.fn(async () => coverBuf());
    const cache = createArtCache({ dir, library: lib(fetchArt) });
    await cache.ensure("h1:old", "c1");

    // Strip the answer back out of the sidecar, the way an older build left it.
    const metaFile = join(dir, "h1_old.meta.json");
    const meta = JSON.parse(await readFile(metaFile, "utf8")) as Record<string, unknown>;
    delete meta.labelColours;
    await writeFile(metaFile, JSON.stringify(meta));
    const spineBefore = await stat(cache.spinePath("h1:old", "slice", "small"));

    const again = await cache.ensure("h1:old", "c1");

    expect(again.labelColours.slice).toMatch(/^(light|dark)$/);
    expect(fetchArt).toHaveBeenCalledTimes(1);
    // Recovered by reading the spines, not by regenerating them.
    expect((await stat(cache.spinePath("h1:old", "slice", "small"))).mtimeMs).toBe(spineBefore.mtimeMs);
  });

  it("generates every theme and size once, then reports them present", async () => {
    const cache = createArtCache({ dir, library: lib(async () => coverBuf()) });
    await cache.ensure("h1:abc", "cover-1");
    expect(cache.has("h1:abc", "slice", "small")).toBe(true);
    expect(cache.has("h1:abc", "jewelslice", "large")).toBe(true);
    const f = await stat(cache.spinePath("h1:abc", "slice", "small"));
    expect(f.size).toBeGreaterThan(200);
  });

  it("does not refetch when the cover has not changed", async () => {
    const fetchArt = vi.fn(async () => coverBuf());
    const cache = createArtCache({ dir, library: lib(fetchArt) });
    await cache.ensure("h1:abc", "cover-1");
    const first = fetchArt.mock.calls.length;
    await cache.ensure("h1:abc", "cover-1");
    expect(fetchArt.mock.calls.length).toBe(first);
  });

  it("returns the real art hash, never a sentinel, so the catalog stores a usable value", async () => {
    const cache = createArtCache({ dir, library: lib(async () => coverBuf()) });
    const first = await cache.ensure("h1:abc", "cover-1");
    expect(first.artHash).toMatch(/^[0-9a-f]{16}$/);
    // The cached path must report the same hash, not a placeholder like "cached".
    const second = await cache.ensure("h1:abc", "cover-1");
    expect(second.artHash).toBe(first.artHash);
  });

  it("regenerates when the album's cover art changes", async () => {
    let which = "red";
    const fetchArt = vi.fn(async () =>
      sharp({ create: { width: 600, height: 600, channels: 3,
        background: which === "red" ? { r: 200, g: 30, b: 40 } : { r: 30, g: 60, b: 200 } } })
        .jpeg().toBuffer());
    const cache = createArtCache({ dir, library: lib(fetchArt) });

    const before = await cache.ensure("h1:abc", "cover-1");
    const redSpine = await readFile(cache.spinePath("h1:abc", "slice", "small"));

    which = "blue";
    const after = await cache.ensure("h1:abc", "cover-2");
    const blueSpine = await readFile(cache.spinePath("h1:abc", "slice", "small"));

    expect(after.artHash).not.toBe(before.artHash);
    expect(blueSpine.equals(redSpine)).toBe(false);
    expect(fetchArt).toHaveBeenCalledTimes(2);
  });

  it("survives a corrupt sidecar by regenerating rather than throwing", async () => {
    const cache = createArtCache({ dir, library: lib(async () => coverBuf()) });
    await cache.ensure("h1:abc", "cover-1");
    await writeFile(join(dir, "h_abc.meta.json"), "{ not json");
    const again = await cache.ensure("h1:abc", "cover-1");
    expect(again.artHash).toMatch(/^[0-9a-f]{16}$/);
  });

  it("still produces spines when there is no cover art id", async () => {
    const fetchArt = vi.fn(async () => coverBuf());
    const cache = createArtCache({ dir, library: lib(fetchArt) });
    const r = await cache.ensure("h1:none", null);
    expect(fetchArt).not.toHaveBeenCalled();
    expect(r.artHash).toBeNull();
    expect(cache.has("h1:none", "palette", "small")).toBe(true);
  });

  it("still produces spines when the fetch fails", async () => {
    const cache = createArtCache({
      dir, library: lib(async () => { throw new Error("upstream down"); }),
    });
    const r = await cache.ensure("h1:err", "cover-1");
    expect(r.artHash).toBeNull();
    expect(cache.has("h1:err", "slice", "small")).toBe(true);
  });

  it("does not destroy a good cover while repairing a missing spine", async () => {
    // Repairing one spine must not put the cover at risk: if the cover is already correct,
    // it should be re-used off disk, not re-fetched. A transient upstream failure during an
    // unrelated repair used to delete both cover files and leave palette-only spines.
    let allowFetch = true;
    const fetchArt = vi.fn(async () => {
      if (!allowFetch) throw new Error("upstream is down right now");
      return coverBuf();
    });
    const cache = createArtCache({ dir, library: lib(fetchArt) });

    const first = await cache.ensure("h1:abc", "cover-1");
    const goodCover = await readFile(cache.coverPath("h1:abc", "large"));
    const fetchesAfterFirst = fetchArt.mock.calls.length;

    // Lose one spine, and make any upstream call fail.
    await rm(cache.spinePath("h1:abc", "jewel", "small"), { force: true });
    allowFetch = false;

    const second = await cache.ensure("h1:abc", "cover-1");

    expect(cache.has("h1:abc", "jewel", "small")).toBe(true);
    expect(existsSync(cache.coverPath("h1:abc", "large"))).toBe(true);
    expect((await readFile(cache.coverPath("h1:abc", "large"))).equals(goodCover)).toBe(true);
    expect(second.artHash).toBe(first.artHash);
    // The cover was re-used from disk, so upstream was never called again.
    expect(fetchArt.mock.calls.length).toBe(fetchesAfterFirst);
  });

  it("refuses a workId containing path separators", async () => {
    const cache = createArtCache({ dir, library: lib(async () => coverBuf()) });
    await expect(cache.ensure("../../etc/passwd", null)).rejects.toThrow(/work id/i);
  });

  it("recovers from a cover write that fails part-way, without claiming the cover in the sidecar", async () => {
    const fetchArt = vi.fn(async () => coverBuf());
    const cache = createArtCache({ dir, library: lib(fetchArt) });

    // Put a directory where the "large" cover file needs to go, so sharp's toFile()
    // fails with EISDIR after the "small" size has already landed on disk — a
    // write target unwritable without touching sharp's internals.
    await mkdir(cache.coverPath("h1:abc", "large"));

    const first = await cache.ensure("h1:abc", "cover-1");
    expect(first.artHash).toBeNull();
    // The half-written pair must not be left behind for a future check to trust.
    expect(existsSync(cache.coverPath("h1:abc", "small"))).toBe(false);

    // A second call with the SAME coverArtId must retry rather than reporting done.
    const second = await cache.ensure("h1:abc", "cover-1");
    expect(second.artHash).toMatch(/^[0-9a-f]{16}$/);
    expect(existsSync(cache.coverPath("h1:abc", "small"))).toBe(true);
    expect(existsSync(cache.coverPath("h1:abc", "large"))).toBe(true);
    expect(fetchArt).toHaveBeenCalledTimes(2);
  });

  it("does not regenerate a coverless album's spines on every call", async () => {
    const fetchArt = vi.fn(async () => coverBuf());
    const cache = createArtCache({ dir, library: lib(fetchArt) });
    await cache.ensure("h1:none", null);

    const spine = cache.spinePath("h1:none", "slice", "small");
    await writeFile(spine, "sentinel");

    await cache.ensure("h1:none", null);
    expect(await readFile(spine, "utf8")).toBe("sentinel");
    expect(fetchArt).not.toHaveBeenCalled();
  });

  it("writes spine and cover files via a same-directory rename, never truncating the final name in place", async () => {
    // A reader (index.ts) serves these exact paths concurrently with regeneration.
    // If the final name is ever written to directly, a GET arriving mid-write can
    // read a truncated file. Asserting on the rename call is a direct, non-racy way
    // to confirm the write goes through the temp-then-rename path rather than trying
    // to win an actual timing race in a test.
    const renameMock = vi.mocked(rename);
    renameMock.mockClear();
    const cache = createArtCache({ dir, library: lib(async () => coverBuf()) });
    await cache.ensure("h1:abc", "cover-1");

    const finalSpine = cache.spinePath("h1:abc", "slice", "small");
    const finalCoverSmall = cache.coverPath("h1:abc", "small");

    const renamedTo = renameMock.mock.calls.map((c) => c[1]);
    expect(renamedTo).toContain(finalSpine);
    expect(renamedTo).toContain(finalCoverSmall);
    // Every rename's source must be a sibling temp file, distinct from the final name —
    // i.e. nothing renames a file onto itself, which would defeat the point.
    for (const call of renameMock.mock.calls) {
      const [from, to] = call;
      expect(from).not.toBe(to);
    }

    // No stray temp files left behind once everything has landed.
    const leftover = (await readdir(dir)).filter((f) => f.includes(".tmp-"));
    expect(leftover).toEqual([]);
  });

  it("regenerates when a spine file goes missing even though the sidecar still matches", async () => {
    const cache = createArtCache({ dir, library: lib(async () => coverBuf()) });
    await cache.ensure("h1:abc", "cover-1");

    const spine = cache.spinePath("h1:abc", "jewelslice", "large");
    await rm(spine);
    expect(existsSync(spine)).toBe(false);

    await cache.ensure("h1:abc", "cover-1");
    expect(existsSync(spine)).toBe(true);
  });
});
