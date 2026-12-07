import { describe, expect, it, vi } from "vitest";
import { createNowPlayingArt } from "./nowPlayingArt.js";
import type { FetchedLogo } from "./logo.js";

const logo = (byte: number): FetchedLogo => ({
  image: Buffer.from([byte]),
  contentType: "image/jpeg",
});

const URL_A = "https://ichef.bbci.co.uk/images/ic/320x320/p04wyqr4.jpg";
const URL_B = "https://ichef.bbci.co.uk/images/ic/320x320/p0abc123.jpg";

describe("nowPlayingArt", () => {
  it("fetches on first refresh and serves the bytes from a stable path", async () => {
    const fetchLogo = vi.fn().mockResolvedValue(logo(1));
    const art = createNowPlayingArt({ fetchLogo });

    const path = await art.refresh(7, URL_A);

    expect(fetchLogo).toHaveBeenCalledTimes(1);
    expect(path).toMatch(/^\/api\/radio\/nowplaying-art\/7\?v=[a-f0-9]+$/);
    expect(art.get(7)).toEqual(logo(1));
  });

  it("does not refetch when the same url comes round again", async () => {
    const fetchLogo = vi.fn().mockResolvedValue(logo(1));
    const art = createNowPlayingArt({ fetchLogo });

    const first = await art.refresh(7, URL_A);
    const again = await art.refresh(7, URL_A);

    expect(fetchLogo).toHaveBeenCalledTimes(1);
    expect(again).toBe(first);
  });

  it("refetches and changes the path token when the track image changes", async () => {
    const fetchLogo = vi
      .fn()
      .mockResolvedValueOnce(logo(1))
      .mockResolvedValueOnce(logo(2));
    const art = createNowPlayingArt({ fetchLogo });

    const first = await art.refresh(7, URL_A);
    const second = await art.refresh(7, URL_B);

    expect(fetchLogo).toHaveBeenCalledTimes(2);
    expect(second).not.toBe(first);
    expect(art.get(7)).toEqual(logo(2));
  });

  it("returns null and holds nothing when the image cannot be fetched", async () => {
    const fetchLogo = vi.fn().mockResolvedValue(null);
    const art = createNowPlayingArt({ fetchLogo });

    expect(await art.refresh(7, URL_A)).toBeNull();
    expect(art.get(7)).toBeNull();
  });

  it("drops a previously held image when a later fetch fails", async () => {
    const fetchLogo = vi
      .fn()
      .mockResolvedValueOnce(logo(1))
      .mockResolvedValueOnce(null);
    const art = createNowPlayingArt({ fetchLogo });

    await art.refresh(7, URL_A);
    expect(await art.refresh(7, URL_B)).toBeNull();
    expect(art.get(7)).toBeNull();
  });

  it("null url clears without fetching", async () => {
    const fetchLogo = vi.fn().mockResolvedValue(logo(1));
    const art = createNowPlayingArt({ fetchLogo });

    await art.refresh(7, URL_A);
    expect(await art.refresh(7, null)).toBeNull();
    expect(art.get(7)).toBeNull();
    expect(fetchLogo).toHaveBeenCalledTimes(1);
  });

  it("clear drops the held image", async () => {
    const fetchLogo = vi.fn().mockResolvedValue(logo(1));
    const art = createNowPlayingArt({ fetchLogo });

    await art.refresh(7, URL_A);
    art.clear(7);
    expect(art.get(7)).toBeNull();
  });
});
