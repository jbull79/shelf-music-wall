import { describe, expect, it } from "vitest";
import {
  albumDirectory, filingArtist, publishPlan, safeSegment, stagingIsSafe, trackFilename,
} from "./paths.js";
import type { RipAlbum } from "./naming.js";

const album = (over: Partial<RipAlbum> = {}): RipAlbum => ({
  title: "In Rainbows", albumArtist: "Radiohead", year: 2007, compilation: false,
  tracks: [{ number: 1, title: "Nude" }, { number: 2, title: "Reckoner" }],
  ...over,
});

const ctrl = (n: number): string => String.fromCharCode(n);

describe("where a finished rip goes", () => {
  describe("making a name safe without mangling it", () => {
    it("leaves a real name alone, accents and all", () => {
      // Not a slug. An accented album title should keep its accents, not become ascii mush.
      expect(safeSegment("Café Bleu")).toBe("Café Bleu");
      expect(safeSegment("Bigger, Better, Faster, More!")).toBe("Bigger, Better, Faster, More!");
    });

    it("removes only what actually breaks a path", () => {
      expect(safeSegment("AC/DC")).toBe("AC DC");
      expect(safeSegment('Where? "Here": Now|Then')).toBe("Where Here Now Then");
    });

    it("strips control characters, which every tool mishandles", () => {
      expect(safeSegment("Nude" + ctrl(7))).toBe("Nude");
      expect(safeSegment("A" + ctrl(0) + "B")).toBe("AB");
    });

    it("refuses a leading dot, which would hide the album", () => {
      expect(safeSegment(".hidden")).toBe("hidden");
    });

    /**
     * Some filesystems silently drop a trailing dot or space, which turns two different albums
     * into one path and merges them.
     */
    it("refuses a trailing dot or space", () => {
      expect(safeSegment("Album.")).toBe("Album");
      expect(safeSegment("Album ")).toBe("Album");
    });

    it("never returns an empty segment, which would publish into the parent", () => {
      expect(safeSegment("")).toBe("Unknown");
      expect(safeSegment("...")).toBe("Unknown");
      expect(safeSegment("///")).toBe("Unknown");
    });
  });

  it("files an album under artist and title", () => {
    expect(albumDirectory(album())).toBe("Radiohead/In Rainbows");
  });

  it("files a compilation under Various Artists whatever the tags say", () => {
    const various = album({ compilation: true, albumArtist: "Fatboy Slim" });
    expect(filingArtist(various)).toBe("Various Artists");
    expect(albumDirectory(various)).toBe("Various Artists/In Rainbows");
  });

  describe("track filenames", () => {
    it("pads so the files sort in play order", () => {
      expect(trackFilename({ number: 1, title: "Nude" }, 12)).toBe("01 Nude.flac");
    });

    it("pads to the width the disc needs and no further", () => {
      // A nine-track album has no business being padded to three digits.
      expect(trackFilename({ number: 9, title: "X" }, 9)).toBe("09 X.flac");
      expect(trackFilename({ number: 9, title: "X" }, 120)).toBe("009 X.flac");
    });

    it("makes the title safe too", () => {
      expect(trackFilename({ number: 3, title: "Hey/Ho" }, 10)).toBe("03 Hey Ho.flac");
    });
  });

  it("plans every file before anything moves", () => {
    // Computed up front so a collision is found before the album is half-published.
    const plan = publishPlan(album());
    expect(plan.directory).toBe("Radiohead/In Rainbows");
    expect(plan.files).toEqual([
      "Radiohead/In Rainbows/01 Nude.flac",
      "Radiohead/In Rainbows/02 Reckoner.flac",
    ]);
  });

  /**
   * Getting this wrong is silent: a rip/ inside music/ works perfectly until the first scan
   * catches a half-written FLAC, and then produces a broken album nobody connects back to the
   * directory layout.
   */
  describe("staging must be a sibling of the library, never a child", () => {
    it("accepts the layout the plan specifies", () => {
      expect(stagingIsSafe("/srv/shelf/rip", "/srv/shelf/music")).toBe(true);
    });

    it("refuses staging inside the library", () => {
      expect(stagingIsSafe("/srv/shelf/music/rip", "/srv/shelf/music")).toBe(false);
      expect(stagingIsSafe("/srv/shelf/music/staging/rip", "/srv/shelf/music")).toBe(false);
    });

    it("refuses staging that is the library", () => {
      expect(stagingIsSafe("/srv/shelf/music", "/srv/shelf/music")).toBe(false);
    });

    it("is not fooled by a trailing slash", () => {
      expect(stagingIsSafe("/srv/shelf/music/rip/", "/srv/shelf/music/")).toBe(false);
    });

    it("does not mistake a similarly named sibling for a child", () => {
      // music-rip is not inside music, however much it looks like it.
      expect(stagingIsSafe("/srv/shelf/music-rip", "/srv/shelf/music")).toBe(true);
    });
  });
});
