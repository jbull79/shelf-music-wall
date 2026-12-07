import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { extractPalette, fallbackPalette } from "./palette.js";

async function solid(r: number, g: number, b: number): Promise<Buffer> {
  return sharp({ create: { width: 64, height: 64, channels: 3, background: { r, g, b } } })
    .png().toBuffer();
}

describe("extractPalette", () => {
  it("returns the dominant colour of a solid image top and bottom", async () => {
    const p = await extractPalette(await solid(200, 30, 40));
    expect(p.top.r).toBeGreaterThan(150);
    expect(p.top.g).toBeLessThan(90);
  });

  it("picks light text on a dark cover and dark text on a light cover", async () => {
    const dark = await extractPalette(await solid(12, 12, 14));
    const light = await extractPalette(await solid(240, 236, 220));
    expect(dark.text.r).toBeGreaterThan(200);
    expect(light.text.r).toBeLessThan(80);
  });

  it("distinguishes top and bottom of a gradient", async () => {
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">
      <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#ff0000"/><stop offset="100%" stop-color="#0000ff"/>
      </linearGradient></defs><rect width="64" height="64" fill="url(#g)"/></svg>`);
    const p = await extractPalette(await sharp(svg).png().toBuffer());
    expect(p.top.r).toBeGreaterThan(p.bottom.r);
    expect(p.bottom.b).toBeGreaterThan(p.top.b);
  });
});

describe("fallbackPalette", () => {
  it("is deterministic for a given seed", () => {
    expect(fallbackPalette("h1:abc")).toEqual(fallbackPalette("h1:abc"));
  });
  it("differs between seeds", () => {
    expect(fallbackPalette("h1:abc")).not.toEqual(fallbackPalette("h1:def"));
  });
});
