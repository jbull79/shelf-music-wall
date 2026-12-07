import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { SPINE_SIZES, SPINE_THEMES, renderSpine } from "./themes.js";

async function cover(): Promise<Buffer> {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600">
    <rect width="600" height="600" fill="#2f6b4f"/>
    <rect width="120" height="600" fill="#c8452e"/></svg>`);
  return sharp(svg).jpeg().toBuffer();
}

describe("renderSpine", () => {
  it.each(SPINE_THEMES)("renders a %s spine at the declared size", async (theme) => {
    const out = await renderSpine({ theme, cover: await cover(), seed: "h1:abc", size: "large" });
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(SPINE_SIZES[theme].large.width);
    expect(meta.height).toBe(SPINE_SIZES[theme].large.height);
  });

  it.each(SPINE_THEMES)("renders %s without a cover using the seeded fallback", async (theme) => {
    const out = await renderSpine({ theme, cover: null, seed: "h1:abc", size: "small" });
    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(SPINE_SIZES[theme].small.width);
    expect(out.byteLength).toBeGreaterThan(200);
  });

  it("is deterministic — the same inputs give byte-identical output", async () => {
    const c = await cover();
    const a = await renderSpine({ theme: "slice", cover: c, seed: "h1:abc", size: "large" });
    const b = await renderSpine({ theme: "slice", cover: c, seed: "h1:abc", size: "large" });
    expect(a.equals(b)).toBe(true);
  });

  it("takes its colour from the left edge of the cover in slice theme", async () => {
    const out = await renderSpine({ theme: "slice", cover: await cover(), seed: "h1:abc", size: "large" });
    const { data } = await sharp(out).resize(1, 1, { fit: "fill" }).removeAlpha().raw()
      .toBuffer({ resolveWithObject: true });
    // The left edge of the fixture cover is red (#c8452e), not the green field.
    expect(data[0]!).toBeGreaterThan(data[1]!);
  });

  it("falls back to the seeded palette rather than throwing on a corrupt cover", async () => {
    const junk = Buffer.from("this is not an image");
    const out = await renderSpine({ theme: "slice", cover: junk, seed: "h1:abc", size: "small" });
    expect((await sharp(out).metadata()).width).toBe(SPINE_SIZES.slice.small.width);
  });

  it("reads the left edge of the picture, not of the stored buffer, on a rotated cover", async () => {
    // A cover with EXIF orientation 6 is stored rotated 90 degrees clockwise. The left
    // edge of the picture as anyone sees it is a different strip of pixels from the left
    // edge of the buffer, so sampling without honouring the tag picks the wrong colour.
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600">
      <rect width="600" height="600" fill="#2f6b4f"/>
      <rect y="480" width="600" height="120" fill="#c8452e"/></svg>`);
    // Orientation 6 displays the image rotated 90 degrees clockwise, which moves the
    // stored bottom edge to the displayed left edge. So the red band is stored along the
    // bottom and must come out on the left once the tag is honoured.
    const rotated = await sharp(svg).jpeg().withMetadata({ orientation: 6 }).toBuffer();

    const out = await renderSpine({ theme: "slice", cover: rotated, seed: "h1:abc", size: "large" });
    const { data } = await sharp(out).resize(1, 1, { fit: "fill" }).removeAlpha().raw()
      .toBuffer({ resolveWithObject: true });
    // Red band dominates once the orientation is honoured; green would mean it was ignored.
    expect(data[0]!).toBeGreaterThan(data[1]!);
  });

  it("draws the jewel case edging, not just a plain gradient", async () => {
    const c = await cover();
    const jewel = await renderSpine({ theme: "jewel", cover: c, seed: "h1:abc", size: "large" });
    const spec = SPINE_SIZES.jewel.large;
    const { data: jewelPx } = await sharp(jewel).removeAlpha().raw()
      .toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number): number[] => {
      const i = (y * spec.width + x) * 3;
      return [jewelPx[i]!, jewelPx[i + 1]!, jewelPx[i + 2]!];
    };
    const mid = Math.floor(spec.height / 2);
    // The case is a light plastic shell around a darker paper insert.
    const edge = at(0, mid);
    const centre = at(Math.floor(spec.width / 2), mid);
    expect(Math.min(...edge)).toBeGreaterThan(Math.max(...centre));
  });

  it("draws every theme at one spine width (the WebGL wall has one)", () => {
    const widths = new Set(Object.values(SPINE_SIZES).map((s) => s.large.width));
    expect([...widths]).toEqual([SPINE_SIZES.slice.large.width]);
  });
});
