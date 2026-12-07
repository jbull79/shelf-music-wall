import { describe, expect, it } from "vitest";
import { DISPLAY_SETTINGS, displaySetting, readDisplaySettings, refuseDisplaySetting } from "./display.js";

describe("display settings", () => {
  it("reads the defaults when nothing is stored", () => {
    expect(readDisplaySettings(() => undefined)).toEqual({
      theme: "slice", animation: "swing", richSearch: false, titleDir: "down", trackRows: "compact", board: "none",
      albumTracksOnOpen: "on", albumSort: "artist", bookendStyle: "neon", spineWidth: "auto", wallGraphics: "auto",
      restMode: "off", restAfter: "2", restMeter: "vu", restClock: "on", clockFormat: "24", gapless: "off", volumeLevelling: "auto", weather: "on",
      screenOff: "off", screenOffMethod: "black", screenOffAfter: "30", nightFrom: "23", nightTo: "07", autoUpdate: "off", autoUpdateAt: "04:30",
    });
  });

  it("reads what is stored, and rich search as a boolean", () => {
    const stored: Record<string, string> = {
      spine_theme: "jewel", album_animation: "instant", rich_search: "on",
      spine_title_dir: "up", track_rows: "large", shelf_board: "oak", album_tracks_on_open: "off",
      album_sort: "genre", bookend_style: "walnut", spine_width: "56", wall_graphics: "full",
      rest_mode: "on", rest_after: "5", rest_meter: "spectrum", rest_clock: "off", clock_format: "12", gapless: "on", volume_levelling: "off", weather: "off",
      screen_off: "on", screen_off_method: "power", screen_off_after: "never", night_from: "22", night_to: "06",
    };
    expect(readDisplaySettings((k) => stored[k])).toEqual({
      theme: "jewel", animation: "instant", richSearch: true, titleDir: "up", trackRows: "large", board: "oak",
      albumTracksOnOpen: "off", albumSort: "genre", bookendStyle: "walnut", spineWidth: "56", wallGraphics: "full",
      restMode: "on", restAfter: "5", restMeter: "spectrum", restClock: "off", clockFormat: "12", gapless: "on", volumeLevelling: "off", weather: "off",
      screenOff: "on", screenOffMethod: "power", screenOffAfter: "never", nightFrom: "22", nightTo: "06", autoUpdate: "off", autoUpdateAt: "04:30",
    });
  });

  it("reads a retired or unknown stored value as the fallback", () => {
    expect(displaySetting("spine_theme", "vinyl")).toBe("slice");
    expect(displaySetting("album_animation", "slide")).toBe("swing");
    expect(displaySetting("shelf_board", "walnut")).toBe("none");
    expect(displaySetting("album_sort", "shuffle")).toBe("artist");
    expect(displaySetting("bookend_style", "grey")).toBe("neon");
    expect(displaySetting("wall_graphics", "ultra")).toBe("auto");
    expect(displaySetting("rest_after", "3")).toBe("2");
    expect(displaySetting("clock_format", "am")).toBe("24");
    expect(displaySetting("night_from", "24")).toBe("23");
    expect(displaySetting("night_to", "7")).toBe("07");
    expect(displaySetting("album_tracks_on_open", "maybe")).toBe("on");
  });

  it("refuses unknown keys and values in the setting's own words, and accepts every listed value", () => {
    expect(refuseDisplaySetting("shelf_renderer", "css")).toBe("unknown setting");
    expect(refuseDisplaySetting("spine_theme", "vinyl")).toBe("unknown theme");
    expect(refuseDisplaySetting("album_animation", "fade")).toBe("unknown animation");
    expect(refuseDisplaySetting("spine_title_dir", "sideways")).toBe("unknown direction");
    expect(refuseDisplaySetting("wall_graphics", "ultra")).toBe("unknown graphics setting");
    expect(refuseDisplaySetting("toString", "x")).toBe("unknown setting");
    for (const [key, s] of Object.entries(DISPLAY_SETTINGS)) {
      const accepted = s.kind === "enum"
        ? s.values
        : [...(s.literals ?? []), String(s.min), String(s.max)];
      for (const value of accepted) expect(refuseDisplaySetting(key, value)).toBeNull();
    }
  });

  describe("spine width", () => {
    it("is auto until someone moves the slider", () => {
      expect(displaySetting("spine_width", undefined)).toBe("auto");
    });

    it("reads a width inside the range as itself", () => {
      expect(displaySetting("spine_width", "32")).toBe("32");
      expect(displaySetting("spine_width", "56")).toBe("56");
      expect(displaySetting("spine_width", "84")).toBe("84");
    });

    it("reads a width outside the range, or no number at all, as auto", () => {
      expect(displaySetting("spine_width", "31")).toBe("auto");
      expect(displaySetting("spine_width", "85")).toBe("auto");
      expect(displaySetting("spine_width", "46.5")).toBe("auto");
      expect(displaySetting("spine_width", "fat")).toBe("auto");
      expect(displaySetting("spine_width", "")).toBe("auto");
    });

    it("accepts auto and any whole width in the range", () => {
      expect(refuseDisplaySetting("spine_width", "auto")).toBeNull();
      expect(refuseDisplaySetting("spine_width", "32")).toBeNull();
      expect(refuseDisplaySetting("spine_width", "51")).toBeNull();
      expect(refuseDisplaySetting("spine_width", "84")).toBeNull();
    });

    it("refuses a width off the ends of the slider in its own words", () => {
      expect(refuseDisplaySetting("spine_width", "31")).toBe("spine width must be auto or 32-84");
      expect(refuseDisplaySetting("spine_width", "85")).toBe("spine width must be auto or 32-84");
      expect(refuseDisplaySetting("spine_width", "skinny")).toBe("spine width must be auto or 32-84");
    });
  });
});
