import { describe, expect, it } from "vitest";
import {
  displayTitle, isPlaceholder, playable, publishProblems, publishable, type RipAlbum,
} from "./naming.js";

const album = (over: Partial<RipAlbum> = {}): RipAlbum => ({
  title: "In Rainbows", albumArtist: "Radiohead", year: 2007, compilation: false,
  tracks: [{ number: 1, title: "Nude" }, { number: 2, title: "Reckoner" }],
  ...over,
});

describe("what may enter the library", () => {
  /**
   * The acceptance criterion for the whole plan, in the owner's words: an album imported as
   * New_album with songs song_1, song_2 is "no go to us". Not a partial success -- a failure.
   */
  it("refuses the exact case the requirement names", () => {
    const bad = album({
      title: "New_album",
      tracks: [{ number: 1, title: "song_1" }, { number: 2, title: "song_2" }],
    });
    expect(publishable(bad)).toBe(false);
    const fields = publishProblems(bad).map((p) => p.field);
    expect(fields).toContain("title");
    expect(fields).toContain("track:1");
    expect(fields).toContain("track:2");
  });

  it("allows a properly named album through", () => {
    expect(publishable(album())).toBe(true);
    expect(publishProblems(album())).toEqual([]);
  });

  describe("recognising a stand-in", () => {
    it("knows the names a ripper gives when it knows nothing", () => {
      for (const n of [
        "New_album", "new album", "song_1", "Song 12", "Track 1", "track-03",
        "Audio Track 01", "CD Track 5", "Unknown", "Unknown Album", "Unknown Artist",
        "Untitled", "Untitled 2", "No Title", "Disc 1 Track 4", "7", "",
        "   ",
      ]) {
        expect(isPlaceholder(n), `${JSON.stringify(n)} should be a placeholder`).toBe(true);
      }
    });

    /**
     * Anchored patterns, not substrings. A real album called "Unknown Pleasures" and a real
     * song called "Track of Time" must survive a rule aimed at "Unknown Album" and "Track 1" --
     * a gate that rejects real names is a gate people learn to work around.
     */
    it("does not catch real names that merely look like one", () => {
      for (const n of [
        "Unknown Pleasures", "Track of Time", "Songbird", "Song to the Siren",
        "New Album Blues", "Untitled Love", "Discipline", "1979", "Album",
      ]) {
        expect(isPlaceholder(n), `${JSON.stringify(n)} is a real name`).toBe(false);
      }
    });
  });

  describe("the problems it reports", () => {
    it("reports every problem at once, not the first", () => {
      // Somebody fixing names on a wall should see all of them, not discover a new one after
      // each correction.
      const problems = publishProblems(album({
        title: "", albumArtist: "Unknown Artist",
        tracks: [{ number: 1, title: "song_1" }, { number: 2, title: "" }],
      }));
      expect(problems.length).toBe(4);
    });

    it("does not demand an artist for a compilation, which is Various by definition", () => {
      const various = album({ compilation: true, albumArtist: "" });
      expect(publishable(various)).toBe(true);
    });

    it("still demands an album title on a compilation", () => {
      expect(publishable(album({ compilation: true, albumArtist: "", title: "" }))).toBe(false);
    });

    it("refuses a disc with no tracks at all", () => {
      expect(publishable(album({ tracks: [] }))).toBe(false);
    });

    /**
     * Two tracks with one name land in one file and silently lose an entire song. The library
     * would look complete and be wrong, which is the worst shape of bug here.
     */
    it("refuses two tracks with the same title", () => {
      const clash = album({
        tracks: [
          { number: 1, title: "Reprise" }, { number: 2, title: "Nude" },
          { number: 3, title: "reprise" },
        ],
      });
      expect(publishable(clash)).toBe(false);
      expect(publishProblems(clash).some((p) => /same title as track 1/.test(p.message))).toBe(true);
    });

    it("does not report two empty titles as a clash on top of being empty", () => {
      // They are already reported as missing; saying they also duplicate each other is noise.
      const empties = album({ tracks: [{ number: 1, title: "" }, { number: 2, title: "" }] });
      expect(publishProblems(empties).filter((p) => /same title/.test(p.message))).toEqual([]);
    });
  });
});

/**
 * Playing is a different question and a deliberately easier one. The obvious mistake is to
 * reuse one validation path for both, and end up either refusing to play unknown discs or
 * publishing unnamed ones.
 */
describe("what may be played", () => {
  it("plays a disc nothing could identify", () => {
    const unknown = album({
      title: "Unknown", albumArtist: "",
      tracks: [{ number: 1, title: "" }, { number: 2, title: "" }],
    });
    expect(playable(unknown)).toBe(true);
    // ...and the very same disc must not reach the library.
    expect(publishable(unknown)).toBe(false);
  });

  it("cannot play a disc with no tracks", () => {
    expect(playable(album({ tracks: [] }))).toBe(false);
  });

  it("shows a numbered stand-in for a track with no name", () => {
    expect(displayTitle({ number: 3, title: "" })).toBe("Track 3");
    expect(displayTitle({ number: 3, title: "song_3" })).toBe("Track 3");
    expect(displayTitle({ number: 3, title: "  Videotape " })).toBe("Videotape");
  });

  /**
   * The stand-in shown while playing is the same string the publish gate refuses. That is
   * deliberate: it cannot leak into the library by being copied through the review screen.
   */
  it("shows a name that the publish gate would itself reject", () => {
    expect(isPlaceholder(displayTitle({ number: 3, title: "" }))).toBe(true);
  });
});
