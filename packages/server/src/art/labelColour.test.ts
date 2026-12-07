import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { labelColourOf } from "./themes.js";

const solid = async (r: number, g: number, b: number): Promise<Buffer> =>
  sharp({ create: { width: 46, height: 520, channels: 3, background: { r, g, b } } })
    .png().toBuffer();

describe("labelColourOf", () => {
  it("asks for dark text over a pale spine", async () => {
    expect(await labelColourOf(await solid(238, 236, 230))).toBe("dark");
  });

  it("asks for light text over a dark spine", async () => {
    expect(await labelColourOf(await solid(24, 22, 30))).toBe("light");
  });

  // The point of the whole task: the two must disagree. A hardcoded return value would
  // satisfy either test above on its own.
  it("gives opposite answers for opposite spines", async () => {
    const pale = await labelColourOf(await solid(245, 245, 245));
    const dark = await labelColourOf(await solid(10, 10, 10));
    expect(pale).not.toBe(dark);
  });

  // Yellow is bright to the eye but only middling in raw RGB average; luminance weights
  // green heavily, which is what makes this come out "dark" rather than "light".
  it("weights luminance rather than averaging channels", async () => {
    expect(await labelColourOf(await solid(255, 230, 40))).toBe("dark");
  });

  it("falls back to light rather than throwing on an undecodable buffer", async () => {
    expect(await labelColourOf(Buffer.from("not an image"))).toBe("light");
  });
});
