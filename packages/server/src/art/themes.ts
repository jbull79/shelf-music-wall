import sharp from "sharp";
import { PALE_THRESHOLD, extractPalette, fallbackPalette, luminance, type Palette, type Rgb } from "./palette.js";

export const SPINE_THEMES = ["slice", "palette", "jewel", "jewelslice"] as const;

/**
 * Bumped whenever the spine *rendering* changes (not the cover): it is part of the on-disk spine
 * filename and the client's cache-buster, so a change to how a spine looks regenerates the files
 * and refetches them instead of serving a year-old cached image keyed only on the cover hash.
 * Keep the copy in web/src/api.ts (SPINE_RENDER_VERSION) in step. v2: translucent jewel plastic.
 */
export const SPINE_RENDER_VERSION = 2;

/**
 * How an album opens out of the shelf. Purely a presentation choice, but it lives on the
 * server with the theme because the wall and a phone should agree about it -- the setting
 * belongs to the display, not to whichever browser last touched it.
 */
//
// Two left since the WebGL wall became the only one (the owner, 2026-09-27): "swing" is the CD-case turn
// (the id is kept so stored settings stay valid), "instant" opens with no motion. "slide" and
// "fade" were CSS-shelf openings; a stored one reads as the turn (see routes.ts /api/shelf).
export const ALBUM_ANIMATIONS = ["swing", "instant"] as const;
export type AlbumAnimation = (typeof ALBUM_ANIMATIONS)[number];
export type SpineTheme = (typeof SPINE_THEMES)[number];

/**
 * The stored theme if it is still one we draw, else slice. Vinyl was retired (the owner, 2026-09-27: one
 * spine width for every theme on the WebGL wall); a wall left on it must not ask for spines that
 * are no longer rendered.
 */
export function themeOrDefault(stored: string | undefined): SpineTheme {
  return (SPINE_THEMES as readonly string[]).includes(stored ?? "") ? stored as SpineTheme : "slice";
}

/**
 * The board the spines stand on, chosen in Settings to match the room. "none" is the plain
 * ground the wall shipped with; the rest are painted or timber planks drawn entirely in CSS
 * (no image to fetch). A display-wide choice like the spine theme, so it lives here.
 */
export const SHELF_BOARDS = ["none", "white", "oak", "maple", "pine"] as const;
export type ShelfBoard = (typeof SHELF_BOARDS)[number];

export interface SpineSpec { width: number; height: number }

export const SPINE_SIZES: Record<SpineTheme, { small: SpineSpec; large: SpineSpec }> = {
  slice: { small: { width: 46, height: 520 }, large: { width: 92, height: 1040 } },
  palette: { small: { width: 46, height: 520 }, large: { width: 92, height: 1040 } },
  jewel: { small: { width: 46, height: 520 }, large: { width: 92, height: 1040 } },
  jewelslice: { small: { width: 46, height: 520 }, large: { width: 92, height: 1040 } },
};

const css = (c: Rgb): string => `rgb(${c.r},${c.g},${c.b})`;

export type LabelColour = "light" | "dark";

/**
 * Which colour the title drawn over this spine has to be.
 *
 * Measured from the rendered spine rather than from the cover's palette, because that is
 * the surface the label actually sits on: the `slice` theme shows the cover's left edge,
 * which can be pale on an otherwise dark sleeve (or the reverse), and `jewel` adds a light
 * plastic border of its own. Deciding per rendered theme costs one 1x1 resize each and is
 * exact; deciding from the whole cover would get wrong precisely the albums this exists for.
 *
 * An undecodable buffer answers "light", which is what the shelf did before this existed --
 * a failure here must not make anything render worse than it already did.
 */
export async function labelColourOf(spinePng: Buffer): Promise<LabelColour> {
  try {
    const { data } = await sharp(spinePng)
      .resize(1, 1, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const mean = luminance({ r: data[0]!, g: data[1]!, b: data[2]! });
    return mean > PALE_THRESHOLD ? "dark" : "light";
  } catch {
    return "light";
  }
}

async function paletteFor(cover: Buffer | null, seed: string): Promise<Palette> {
  if (!cover) return fallbackPalette(seed);
  try {
    return await extractPalette(cover);
  } catch {
    return fallbackPalette(seed);
  }
}

async function sliceStrip(cover: Buffer, spec: SpineSpec): Promise<Buffer | null> {
  try {
    // Auto-orient first, then read dimensions from the oriented image: metadata()
    // reports the stored dimensions, so on a rotated cover the "left edge" would
    // otherwise be an edge of the buffer rather than an edge of the picture.
    const oriented = await sharp(cover).rotate().toBuffer();
    const meta = await sharp(oriented).metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    if (w < 4 || h < 4) return null;
    const sliceWidth = Math.max(2, Math.round(w * 0.05));
    return await sharp(oriented)
      .extract({ left: 0, top: 0, width: sliceWidth, height: h })
      .resize(spec.width, spec.height, { fit: "fill" })
      .png({ compressionLevel: 9 })
      .toBuffer();
  } catch {
    return null;
  }
}

function gradientSvg(spec: SpineSpec, p: Palette, extra = ""): Buffer {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${spec.width}" height="${spec.height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${css(p.top)}"/>
      <stop offset="100%" stop-color="${css(p.bottom)}"/>
    </linearGradient></defs>
    <rect width="${spec.width}" height="${spec.height}" fill="url(#g)"/>${extra}</svg>`);
}

/**
 * The clear-plastic overlay of a jewel case: a translucent grey tint round the edges you see
 * the insert through (not an opaque border), a bright specular highlight down the left, a soft
 * shadow down the right, and a faint sheen. Composited over a full-bleed insert so the insert
 * shows through the plastic, the way a real case does.
 */
function jewelPlasticSvg(spec: SpineSpec): Buffer {
  const b = Math.max(2, Math.round(spec.width * 0.12)); // plastic band width
  const grey = "rgba(176,178,186,0.5)"; // cool, translucent -- the insert still reads under it
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${spec.width}" height="${spec.height}">
    <defs><linearGradient id="sheen" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="rgba(255,255,255,0.12)"/>
      <stop offset="16%" stop-color="rgba(255,255,255,0)"/>
      <stop offset="86%" stop-color="rgba(0,0,0,0)"/>
      <stop offset="100%" stop-color="rgba(0,0,0,0.10)"/>
    </linearGradient></defs>
    <rect x="0" y="0" width="${spec.width}" height="${b}" fill="${grey}"/>
    <rect x="0" y="${spec.height - b}" width="${spec.width}" height="${b}" fill="${grey}"/>
    <rect x="0" y="0" width="${b}" height="${spec.height}" fill="${grey}"/>
    <rect x="${spec.width - b}" y="0" width="${b}" height="${spec.height}" fill="${grey}"/>
    <rect x="0" y="0" width="${spec.width}" height="${spec.height}" fill="url(#sheen)"/>
    <rect x="0" y="0" width="2" height="${spec.height}" fill="rgba(255,255,255,0.6)"/>
    <rect x="${spec.width - 1.5}" y="0" width="1.5" height="${spec.height}" fill="rgba(0,0,0,0.42)"/>
  </svg>`);
}

/**
 * Renders one spine. Pure: no DB, no network, no clock. Given the same cover, theme,
 * seed and size it returns byte-identical PNG, which is what makes the disk cache safe
 * and the snapshot tests meaningful.
 */
export async function renderSpine(opts: {
  theme: SpineTheme; cover: Buffer | null; seed: string; size: "small" | "large";
}): Promise<Buffer> {
  const spec = SPINE_SIZES[opts.theme][opts.size];
  const p = await paletteFor(opts.cover, opts.seed);
  const png = { compressionLevel: 9, palette: false } as const;

  if (opts.theme === "slice" && opts.cover) {
    const strip = await sliceStrip(opts.cover, spec);
    if (strip) return strip;
  }

  if (opts.theme === "jewel") {
    // The paper insert, full-bleed, seen through the translucent plastic overlay.
    const insert = await sharp(gradientSvg(spec, p)).png().toBuffer();
    return sharp(insert).composite([{ input: jewelPlasticSvg(spec), left: 0, top: 0 }]).png(png).toBuffer();
  }

  if (opts.theme === "jewelslice") {
    // A jewel case whose insert is the cover's edge slice rather than a flat gradient, seen
    // through the same translucent plastic. Full-bleed slice, or the palette gradient when the
    // album has no cover, then the plastic overlay on top.
    const strip = opts.cover ? await sliceStrip(opts.cover, spec) : null;
    const insert = strip ?? await sharp(gradientSvg(spec, p)).png().toBuffer();
    return sharp(insert).composite([{ input: jewelPlasticSvg(spec), left: 0, top: 0 }]).png(png).toBuffer();
  }

  return sharp(gradientSvg(spec, p)).png(png).toBuffer();
}
