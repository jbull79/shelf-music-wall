import { createHash } from "node:crypto";
import sharp from "sharp";

export interface Rgb { r: number; g: number; b: number }
export interface Palette { top: Rgb; bottom: Rgb; text: Rgb }

/** Relative luminance, used only to choose readable text — not colour science. */
export function luminance(c: Rgb): number {
  return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
}

/**
 * Above this, a surface is pale enough that white text on it stops being readable.
 * Shared by the palette's own text colour and by the spine label the UI draws on top,
 * so the two cannot drift apart.
 */
export const PALE_THRESHOLD = 0.55;

function textFor(top: Rgb, bottom: Rgb): Rgb {
  const mean = (luminance(top) + luminance(bottom)) / 2;
  return mean > PALE_THRESHOLD ? { r: 26, g: 20, b: 8 } : { r: 255, g: 255, b: 255 };
}

/**
 * Squashes the cover to 1x2 pixels: one average for the top half, one for the bottom.
 * Cheap, stable, and good enough for a 46px-wide gradient.
 */
export async function extractPalette(cover: Buffer): Promise<Palette> {
  const { data } = await sharp(cover)
    // Honour EXIF orientation before sampling: a photographed or rescanned cover can
    // carry a rotation tag, and without this the "top" and "bottom" halves would be
    // read from the stored buffer rather than from the image as anyone actually sees it.
    .rotate()
    .resize(1, 2, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const top: Rgb = { r: data[0]!, g: data[1]!, b: data[2]! };
  const bottom: Rgb = { r: data[3]!, g: data[4]!, b: data[5]! };
  return { top, bottom, text: textFor(top, bottom) };
}

/** Used when a cover is missing or undecodable. Never leaves a spine blank. */
export function fallbackPalette(seed: string): Palette {
  const h = createHash("sha1").update(seed).digest();
  const hue = h[0]! * 360 / 256;
  const hsl = (l: number, shift: number): Rgb => {
    const c = (1 - Math.abs(2 * l - 1)) * 0.5;
    const hp = (((hue + shift) % 360) + 360) % 360 / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    const [r1, g1, b1] = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x]
      : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
    const m = l - c / 2;
    return {
      r: Math.round((r1! + m) * 255),
      g: Math.round((g1! + m) * 255),
      b: Math.round((b1! + m) * 255),
    };
  };
  const top = hsl(0.42, 0);
  const bottom = hsl(0.16, 35);
  return { top, bottom, text: textFor(top, bottom) };
}
