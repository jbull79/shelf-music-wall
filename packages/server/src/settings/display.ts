import { ALBUM_ANIMATIONS, SHELF_BOARDS, SPINE_THEMES } from "../art/themes.js";
import { ALBUM_SORTS, type AlbumSort } from "../catalog/albumSort.js";

/** How every bookend on the wall is drawn (spec 2026-09-30). Neon by the owner's choice. */
export const BOOKEND_STYLES = ["walnut", "divider", "brass", "marble", "neon", "colour", "none"] as const;

/**
 * The ends of the spine-width slider, in CSS px, and what it moves by. The step is for the
 * fingertip: 2px gives 27 stops between the two ends, which can be hit on the panel, where 1px
 * cannot. Settings > Appearance > Spine width labels six of those stops (skinny .. fat fat).
 */
export const SPINE_WIDTH_MIN = 32;
export const SPINE_WIDTH_MAX = 84;
export const SPINE_WIDTH_STEP = 2;

/**
 * The wall's display settings, in one table (code-health 2c).
 *
 * Each setting used to touch three places -- the PUT allowlist, its value guard, and its field in
 * /api/shelf -- and they drifted. Now a setting is one entry: the values it may take, the value a
 * missing or retired one reads as, the /api/shelf field it appears as, and the words a refused
 * value gets. Adding one is adding a row.
 */
interface SettingShape {
  /** What an unset, unknown or retired stored value reads as. */
  fallback: string;
  /** Its name in /api/shelf. */
  field: string;
  /** The 400's words for a value it does not take. */
  refusal: string;
}

/** A setting that takes one of a listed set of words. Most of them. */
interface EnumSetting extends SettingShape {
  kind: "enum";
  values: readonly string[];
}

/**
 * A setting that takes a whole number between two bounds -- a slider. `step` is what the slider
 * moves by and is the UI's business only: a stored width off the step is still a width, so the
 * guard takes any whole number in range. `literals` are the words it takes beside a number.
 */
interface RangeSetting extends SettingShape {
  kind: "range";
  min: number;
  max: number;
  step: number;
  literals?: readonly string[];
}

type DisplaySetting = EnumSetting | RangeSetting;

/** "00:00".."23:30", for the overnight update. */
const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

/** "00".."23", for the night window. */
const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));

export const DISPLAY_SETTINGS = {
  // A theme no longer drawn (vinyl, retired 2026-09-27) reads as slice.
  spine_theme: { kind: "enum", values: SPINE_THEMES, fallback: "slice", field: "theme", refusal: "unknown theme" },
  // Only the turn ("swing") or "instant"; a retired CSS-shelf opening still stored reads as the turn.
  album_animation: { kind: "enum", values: ALBUM_ANIMATIONS, fallback: "swing", field: "animation", refusal: "unknown animation" },
  // Rich search (albums + songs + artists); off by default so the wall keeps its calm in-place
  // album filter until someone opts in. Stored as on/off, served as a boolean.
  rich_search: { kind: "enum", values: ["on", "off"], fallback: "off", field: "richSearch", refusal: "unknown value" },
  // Which way spine titles read: top-to-bottom (default) or bottom-to-top.
  spine_title_dir: { kind: "enum", values: ["down", "up"], fallback: "down", field: "titleDir", refusal: "unknown direction" },
  // How tall the open album's track rows are: compact (default, more tracks on the short panel) or
  // large (a roomier touch target).
  track_rows: { kind: "enum", values: ["compact", "large"], fallback: "compact", field: "trackRows", refusal: "unknown row size" },
  // Whether an album opens with its buttons and track list (on, as it always has) or to its cover
  // alone, with play on the cover and ☰ to bring the rest (the owner, 2026-10-27).
  album_tracks_on_open: { kind: "enum", values: ["on", "off"], fallback: "on", field: "albumTracksOnOpen", refusal: "unknown choice" },
  // The board the spines stand on. "none" (default) keeps the plain ground.
  shelf_board: { kind: "enum", values: SHELF_BOARDS, fallback: "none", field: "board", refusal: "unknown board" },
  // The albums shelf's order (catalog/albumSort.ts). Artist A-Z is the order it always had.
  album_sort: { kind: "enum", values: ALBUM_SORTS, fallback: "artist", field: "albumSort", refusal: "unknown sort" },
  // How every bookend is drawn: the albums shelf's groups, the podcasts' and the playlists'.
  bookend_style: { kind: "enum", values: BOOKEND_STYLES, fallback: "neon", field: "bookendStyle", refusal: "unknown bookend style" },
  // How wide a spine is drawn, in CSS px. "auto" (the default) scales with the viewport so the
  // number of spines across the wall stays the same on any screen; a number overrides it, because
  // px is not a physical size and a dense panel needs a fatter spine to stay tappable.
  // How the wall draws itself (only the screen on the Pi; phones and computers always get full).
  // "smooth" (default) trades a little sharpness and the turning cover's live shadow for frame
  // rate on the Pi 4's GPU; "full" draws everything, for the Pi 5 to be tried at.
  // "auto" (default) measures the wall and picks smooth or full itself (web shelf/gl/autoQuality.ts).
  wall_graphics: { kind: "enum", values: ["auto", "smooth", "full"], fallback: "auto", field: "wallGraphics", refusal: "unknown graphics setting" },
  // --- Settings > Dev: the rest-mode spikes (spec 2026-10-04-wall-rest-mode-design.md). Options
  // to try on the Edge, not decisions; the master switches default off so nothing changes until
  // someone turns one on.
  rest_mode: { kind: "enum", values: ["on", "off"], fallback: "off", field: "restMode", refusal: "unknown value" },
  // Minutes without a touch before the wall rests.
  rest_after: { kind: "enum", values: ["1", "2", "5", "10", "never"], fallback: "2", field: "restAfter", refusal: "unknown rest time" },
  rest_meter: { kind: "enum", values: ["vu", "spectrum"], fallback: "vu", field: "restMeter", refusal: "unknown meter" },
  // The clock (and weather) while resting with nothing playing; off rests only while playing.
  rest_clock: { kind: "enum", values: ["on", "off"], fallback: "on", field: "restClock", refusal: "unknown value" },
  // One song runs into the next with no gap (the local output only; a Sonos plays as before).
  gapless: { kind: "enum", values: ["on", "off"], fallback: "off", field: "gapless", refusal: "unknown value" },
  // ReplayGain: auto evens out by album when an album plays and by song otherwise.
  volume_levelling: { kind: "enum", values: ["auto", "album", "track", "off"], fallback: "auto", field: "volumeLevelling", refusal: "unknown levelling" },
  // The resting clock as 24 hour ("09:15") or 12 hour ("9:15 am").
  clock_format: { kind: "enum", values: ["24", "12"], fallback: "24", field: "clockFormat", refusal: "unknown clock format" },
  weather: { kind: "enum", values: ["on", "off"], fallback: "on", field: "weather", refusal: "unknown value" },
  screen_off: { kind: "enum", values: ["on", "off"], fallback: "off", field: "screenOff", refusal: "unknown value" },
  // "power" asks the Pi to power the display down; "black" covers it. Black until touch-while-off
  // is proven on the Edge (the spec's open question).
  screen_off_method: { kind: "enum", values: ["power", "black"], fallback: "black", field: "screenOffMethod", refusal: "unknown method" },
  screen_off_after: { kind: "enum", values: ["15", "30", "60", "never"], fallback: "30", field: "screenOffAfter", refusal: "unknown idle time" },
  // Settings > Updates: install finished releases overnight (scripts/shelf.sh autoupdate, run by
  // shelf-autoupdate.timer). Off until someone turns it on; the time is when nobody is listening.
  auto_update: { kind: "enum", values: ["on", "off"], fallback: "off", field: "autoUpdate", refusal: "unknown value" },
  auto_update_at: { kind: "enum", values: HALF_HOURS, fallback: "04:30", field: "autoUpdateAt", refusal: "unknown time" },
  night_from: { kind: "enum", values: HOURS, fallback: "23", field: "nightFrom", refusal: "unknown hour" },
  night_to: { kind: "enum", values: HOURS, fallback: "07", field: "nightTo", refusal: "unknown hour" },
  spine_width: {
    kind: "range", min: SPINE_WIDTH_MIN, max: SPINE_WIDTH_MAX, step: SPINE_WIDTH_STEP,
    literals: ["auto"], fallback: "auto", field: "spineWidth",
    refusal: `spine width must be auto or ${SPINE_WIDTH_MIN}-${SPINE_WIDTH_MAX}`,
  },
} as const satisfies Record<string, DisplaySetting>;

export type DisplaySettingKey = keyof typeof DISPLAY_SETTINGS;

const isKey = (key: string): key is DisplaySettingKey => Object.hasOwn(DISPLAY_SETTINGS, key);

/** Whether this setting takes `value`: one of its words, or a whole number between its bounds. */
function takesValue(s: DisplaySetting, value: string): boolean {
  if (s.kind === "enum") return s.values.includes(value);
  if (s.literals?.includes(value)) return true;
  // A whole number only: "46.5" and "" are not widths, and neither is "0x20".
  if (!/^\d+$/.test(value)) return false;
  const n = Number(value);
  return n >= s.min && n <= s.max;
}

/** The stored value if the setting still takes it, else its fallback. */
export function displaySetting(key: DisplaySettingKey, stored: string | undefined): string {
  const s: DisplaySetting = DISPLAY_SETTINGS[key];
  return stored !== undefined && takesValue(s, stored) ? stored : s.fallback;
}

/** Why a PUT of this key and value is refused, or null to accept it. Unknown keys are refused. */
export function refuseDisplaySetting(key: string, value: string): string | null {
  if (!isKey(key)) return "unknown setting";
  const s: DisplaySetting = DISPLAY_SETTINGS[key];
  return takesValue(s, value) ? null : s.refusal;
}

/** Every display setting as /api/shelf serves it. */
export function readDisplaySettings(read: (key: string) => string | undefined) {
  const v = (key: DisplaySettingKey): string => displaySetting(key, read(key));
  return {
    theme: v("spine_theme") as (typeof SPINE_THEMES)[number],
    animation: v("album_animation") as (typeof ALBUM_ANIMATIONS)[number],
    richSearch: v("rich_search") === "on",
    titleDir: v("spine_title_dir") as "down" | "up",
    trackRows: v("track_rows") as "compact" | "large",
    board: v("shelf_board") as (typeof SHELF_BOARDS)[number],
    albumTracksOnOpen: v("album_tracks_on_open") as "on" | "off",
    albumSort: v("album_sort") as AlbumSort,
    bookendStyle: v("bookend_style") as (typeof BOOKEND_STYLES)[number],
    spineWidth: v("spine_width"),
    wallGraphics: v("wall_graphics") as "auto" | "smooth" | "full",
    restMode: v("rest_mode") as "on" | "off",
    restAfter: v("rest_after"),
    restMeter: v("rest_meter") as "vu" | "spectrum",
    restClock: v("rest_clock") as "on" | "off",
    clockFormat: v("clock_format") as "24" | "12",
    gapless: v("gapless") as "on" | "off",
    volumeLevelling: v("volume_levelling") as "auto" | "album" | "track" | "off",
    weather: v("weather") as "on" | "off",
    screenOff: v("screen_off") as "on" | "off",
    screenOffMethod: v("screen_off_method") as "power" | "black",
    screenOffAfter: v("screen_off_after"),
    nightFrom: v("night_from"),
    nightTo: v("night_to"),
    autoUpdate: v("auto_update") as "on" | "off",
    autoUpdateAt: v("auto_update_at"),
  };
}
