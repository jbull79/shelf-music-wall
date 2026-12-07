import { randomBytes, createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import type { LibraryProvider } from "../library/types.js";
import { SPINE_RENDER_VERSION, SPINE_SIZES, SPINE_THEMES, labelColourOf, renderSpine, type LabelColour, type SpineTheme } from "./themes.js";

const SIZES = ["small", "large"] as const;
const COVER_PX = { small: 300, large: 900 } as const;
// Prefix must start with a letter (so it can never be mistaken for a bare hex hash)
// but may contain digits after that -- "h1" is an algorithm-generation tag, not a
// pure-alpha scheme name, and a future "h2" must pass this just as readily.
const SAFE_WORK_ID = /^[a-z][a-z0-9]{0,3}:[A-Za-z0-9._-]{1,128}$/;

/** Rejects anything that could escape the cache directory when used as a filename. */
function assertSafe(workId: string): void {
  if (!SAFE_WORK_ID.test(workId)) throw new Error(`unsafe work id: ${workId}`);
}

/**
 * Writes a file by producing it at a same-directory temporary name and renaming it
 * into place, rather than writing (or truncating, for sharp's toFile) the final name
 * directly. `index.ts` serves these same paths from a request handler running
 * concurrently with cache regeneration; a direct write leaves a window where a GET
 * can read a half-written or truncated file and cache it under an ETag computed from
 * those partial bytes. A same-directory rename is atomic, so a reader only ever sees
 * either the previous complete file or the new one, never a partial file at the
 * trusted name. On failure the temp file is cleaned up and the error rethrown so
 * callers' existing failure handling (clearing a half-written pair, retrying next
 * sync) is unaffected.
 */
async function writeAtomic(finalPath: string, write: (tempPath: string) => Promise<void>): Promise<void> {
  const tempPath = `${finalPath}.tmp-${randomBytes(6).toString("hex")}`;
  try {
    await write(tempPath);
    await rename(tempPath, finalPath);
  } catch (e) {
    await rm(tempPath, { force: true });
    throw e;
  }
}

/** The limiting dimension of an image: a sleeve is square in intent but not always in fact. */
async function shorterSide(image: Buffer): Promise<number | null> {
  try {
    const { width, height } = await sharp(image).metadata();
    if (!width || !height) return null;
    return Math.min(width, height);
  } catch {
    return null;
  }
}

function fileKey(workId: string): string {
  return workId.replace(":", "_");
}

export function createArtCache(opts: { dir: string; library: LibraryProvider }) {
  mkdirSync(opts.dir, { recursive: true });

  const spinePath = (workId: string, theme: SpineTheme, size: "small" | "large"): string => {
    assertSafe(workId);
    return join(opts.dir, `${fileKey(workId)}.${theme}.${size}.v${SPINE_RENDER_VERSION}.png`);
  };
  const coverPath = (workId: string, size: "small" | "large"): string => {
    assertSafe(workId);
    return join(opts.dir, `${fileKey(workId)}.cover.${size}.jpg`);
  };
  const has = (workId: string, theme: SpineTheme, size: "small" | "large"): boolean =>
    existsSync(spinePath(workId, theme, size));
  const hasCover = (workId: string): boolean =>
    SIZES.every((s) => existsSync(coverPath(workId, s)));

  const metaPath = (workId: string): string => {
    assertSafe(workId);
    return join(opts.dir, `${fileKey(workId)}.meta.json`);
  };

  interface CacheMeta {
    coverArtId: string | null;
    artHash: string | null;
    /** Shorter side of the source image before any resizing. Null when there is no art. */
    sourcePx?: number | null;
    /** Per theme, because the label sits on a different surface in each. */
    labelColours?: Record<SpineTheme, LabelColour>;
  }

  const DEFAULT_LABEL_COLOURS = Object.fromEntries(
    SPINE_THEMES.map((t) => [t, "light" as LabelColour]),
  ) as Record<SpineTheme, LabelColour>;

  const isLabelColours = (v: unknown): v is Record<SpineTheme, LabelColour> =>
    typeof v === "object" && v !== null
    && SPINE_THEMES.every((t) => (v as Record<string, unknown>)[t] === "light"
      || (v as Record<string, unknown>)[t] === "dark");

  /** Reads the decision back off the small spines already on disk. */
  const labelColoursFromDisk = async (workId: string): Promise<Record<SpineTheme, LabelColour>> => {
    const entries = await Promise.all(SPINE_THEMES.map(async (theme) => {
      try {
        return [theme, await labelColourOf(await readFile(spinePath(workId, theme, "small")))] as const;
      } catch {
        return [theme, "light" as LabelColour] as const;
      }
    }));
    return Object.fromEntries(entries) as Record<SpineTheme, LabelColour>;
  };

  const readMeta = (workId: string): CacheMeta | null => {
    try {
      const raw = readFileSync(metaPath(workId), "utf8");
      const parsed = JSON.parse(raw) as CacheMeta;
      // A hand-edited or truncated sidecar must cause a regeneration, not a crash.
      if (typeof parsed !== "object" || parsed === null) return null;
      return {
        coverArtId: parsed.coverArtId ?? null,
        artHash: parsed.artHash ?? null,
        // Left absent rather than nulled when it is missing: "never measured" has to stay
        // distinguishable from "measured, and there is no art", because only the first one
        // should trigger a re-fetch.
        ...(typeof parsed.sourcePx === "number" || parsed.sourcePx === null
          ? { sourcePx: parsed.sourcePx }
          : {}),
        ...(isLabelColours(parsed.labelColours) ? { labelColours: parsed.labelColours } : {}),
      };
    } catch {
      return null;
    }
  };

  const writeMeta = (workId: string, meta: CacheMeta): void => {
    writeFileSync(metaPath(workId), JSON.stringify(meta));
  };

  return {
    spinePath,
    coverPath,
    has,

    /**
     * Renders one spine on demand from the already-cached cover, if it is missing.
     *
     * Existing albums were rendered before a newly added theme (jewelslice) existed, so their
     * spine files for it do not exist yet -- a full re-`ensure` would regenerate them, but this
     * lets the art route heal a single missing spine on first request instead of 404ing until a
     * rescan. Returns false only when there is no cover to render from (a drawn-spine album).
     */
    async ensureSpine(workId: string, theme: SpineTheme, size: "small" | "large"): Promise<boolean> {
      if (has(workId, theme, size)) return true;
      const large = coverPath(workId, "large");
      if (!existsSync(large)) return false;
      const cover = await readFile(large);
      const png = await renderSpine({ theme, cover, seed: workId, size });
      await writeAtomic(spinePath(workId, theme, size), (tmp) => writeFile(tmp, png));
      return true;
    },

    /**
     * Installs artwork obtained from somewhere other than the library provider, and rebuilds
     * every derived file from it.
     *
     * Kept separate from `ensure` because the two have opposite jobs: `ensure` mirrors what
     * upstream already has, while this overrides it with something better. The sidecar keeps
     * the upstream cover id so a later `ensure` does not treat the album as stale and undo
     * the upgrade on the next sync.
     */
    async replaceCover(workId: string, image: Buffer): Promise<{
      artHash: string;
      sourcePx: number | null;
      labelColours: Record<SpineTheme, LabelColour>;
    }> {
      assertSafe(workId);
      const artHash = createHash("sha1").update(image).digest("hex").slice(0, 16);
      const sourcePx = await shorterSide(image);

      for (const size of SIZES) {
        const px = COVER_PX[size];
        await writeAtomic(coverPath(workId, size), (tmp) =>
          sharp(image).resize(px, px, { fit: "cover", withoutEnlargement: true })
            .jpeg({ quality: 86 }).toFile(tmp).then(() => {}));
      }

      const labelColours = { ...DEFAULT_LABEL_COLOURS };
      for (const theme of SPINE_THEMES) {
        for (const size of SIZES) {
          const png = await renderSpine({ theme, cover: image, seed: workId, size });
          if (size === "small") labelColours[theme] = await labelColourOf(png);
          await writeAtomic(spinePath(workId, theme, size), (tmp) => writeFile(tmp, png));
        }
      }

      const meta = readMeta(workId);
      writeMeta(workId, {
        coverArtId: meta?.coverArtId ?? null, artHash, sourcePx, labelColours,
      });
      return { artHash, sourcePx, labelColours };
    },

    /**
     * Throws away everything derived for this album, so the next `ensure` rebuilds it from
     * whatever the library serves.
     *
     * This is how a wrong replacement is undone: the original was never ours to keep -- it
     * lives upstream and can simply be fetched again -- so putting it back means forgetting
     * what we chose rather than storing a second copy of what we replaced.
     */
    async forget(workId: string): Promise<{ coverArtId: string | null }> {
      assertSafe(workId);
      // Read before deleting: which upstream image this album's art came from is recorded
      // only in the sidecar, and rebuilding needs it. The albums table holds the album's own
      // upstream id, which is a different thing.
      const coverArtId = readMeta(workId)?.coverArtId ?? null;
      const paths = [
        metaPath(workId),
        ...SIZES.map((size) => coverPath(workId, size)),
        ...SPINE_THEMES.flatMap((theme) => SIZES.map((size) => spinePath(workId, theme, size))),
      ];
      await Promise.all(paths.map((path) => rm(path, { force: true })));
      return { coverArtId };
    },

    /**
     * Idempotent. Fetches the cover once, writes both cover sizes and all eight
     * spine variants. A missing or broken cover is not an error: spines fall back
     * to the seeded palette so the wall never shows a hole.
     */
    async ensure(
      workId: string,
      coverArtId: string | null,
    ): Promise<{
      artHash: string | null;
      labelColours: Record<SpineTheme, LabelColour>;
      sourcePx: number | null;
    }> {
      assertSafe(workId);

      // A sidecar records which upstream cover produced the cached files. Presence alone
      // is not enough to skip the work: if the album's cover art changes, every cached
      // spine is stale, and the shelf would keep serving the old one forever. When the
      // album has a coverArtId, the cover files themselves must also be on disk — a
      // sidecar that matches but a missing/half-written cover must not read as done.
      const meta = readMeta(workId);

      // A sidecar written before source sizes were recorded cannot be measured from the files
      // it left behind: those covers were upscaled to 900px, so a 130px sleeve reads as 900.
      // The only honest number comes from the source, so fetch it once more and measure that.
      const needsMeasure = meta !== null && meta.sourcePx === undefined && coverArtId !== null;

      const complete =
        !needsMeasure &&
        meta !== null
        && meta.coverArtId === coverArtId
        && SPINE_THEMES.every((t) => SIZES.every((s) => has(workId, t, s)))
        && (coverArtId === null || hasCover(workId));
      if (complete) {
        // A sidecar written before label colours existed has the spines but not the answer.
        // Reading it back off those spines is far cheaper than re-rendering all eight.
        const labelColours = meta.labelColours ?? await labelColoursFromDisk(workId);
        if (!meta.labelColours) writeMeta(workId, { ...meta, labelColours });
        return { artHash: meta.artHash, labelColours, sourcePx: meta.sourcePx ?? null };
      }

      let cover: Buffer | null = null;
      let artHash: string | null = null;
      let sourcePx: number | null = null;
      // No cover to fetch counts as trivially "ok" so the sidecar can still claim
      // coverArtId: null once spines exist, instead of regenerating every sync.
      let coverOk = coverArtId === null;

      // Repairing a missing spine must not put a good cover at risk. The cover is only
      // re-fetched when the cover itself is what is stale or absent; otherwise the
      // cached copy is read back off disk and re-used as the source for the spines.
      const coverStale =
        coverArtId !== null
        && (meta === null || meta.coverArtId !== coverArtId || !hasCover(workId) || needsMeasure);

      if (coverArtId && !coverStale) {
        try {
          cover = await readFile(coverPath(workId, "large"));
          artHash = meta?.artHash ?? null;
          sourcePx = meta?.sourcePx ?? null;
          coverOk = true;
        } catch {
          // The cached cover turned out to be unreadable after all — fall through and
          // treat it as stale rather than silently rendering palette-only spines.
          cover = null;
          artHash = null;
          sourcePx = null;
          coverOk = false;
        }
      }

      if (coverArtId && !coverOk) {
        try {
          cover = await opts.library.fetchArt(coverArtId, 900);
          artHash = createHash("sha1").update(cover).digest("hex").slice(0, 16);
          sourcePx = await shorterSide(cover);
          for (const size of SIZES) {
            const px = COVER_PX[size];
            await writeAtomic(coverPath(workId, size), (tmp) =>
              sharp(cover!)
                // withoutEnlargement, because upscaling a 130px sleeve to 900 makes it blurry,
                // costs eight times the bytes, and hides how bad the source actually is. The
                // UI scales what it is given; it does not need us to pad the pixels out.
                .resize(px, px, { fit: "cover", withoutEnlargement: true })
                .jpeg({ quality: 86 }).toFile(tmp).then(() => {}));
          }
          coverOk = true;
        } catch {
          cover = null;
          artHash = null;
        }
        if (!coverOk) {
          sourcePx = null;
          // A write that died part-way can leave one size holding the new cover and
          // the other still holding stale (or no) bytes. Clear both so nothing — this
          // run's `writeMeta` below, or a future `ensure`'s `complete` check — can ever
          // mistake the half-written pair for a fully generated cover.
          await Promise.all(
            SIZES.map((size) => rm(coverPath(workId, size), { force: true, recursive: true })),
          );
        }
      }

      const labelColours = { ...DEFAULT_LABEL_COLOURS };
      for (const theme of SPINE_THEMES) {
        for (const size of SIZES) {
          const png = await renderSpine({ theme, cover, seed: workId, size });
          // Decided from the small spine, which is the one the shelf shows. The large is
          // the same image at twice the size, so its answer cannot differ.
          if (size === "small") labelColours[theme] = await labelColourOf(png);
          await writeAtomic(spinePath(workId, theme, size), (tmp) => writeFile(tmp, png));
        }
      }

      // Only claim coverArtId in the sidecar once its art is fully on disk. Otherwise
      // record null so the `complete` check above treats this as unresolved and the
      // next call retries the fetch, rather than persisting a broken pairing forever.
      writeMeta(workId, { coverArtId: coverOk ? coverArtId : null, artHash, sourcePx, labelColours });
      return { artHash, labelColours, sourcePx };
    },
  };
}

export { SPINE_SIZES, SPINE_THEMES };
export type { SpineTheme };
