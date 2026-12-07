import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The display settings every spec assumes: the server's own defaults. The target box (the Pi test
 * box especially) is usually left on something else -- rich search on, a board, titles reading up
 * -- and the specs were written against the defaults, so the fixture pins these before each test.
 */
export const DEFAULT_SETTINGS: Record<string, string> = {
  spine_theme: "slice",
  album_animation: "swing",
  rich_search: "off",
  spine_title_dir: "down",
  shelf_board: "none",
  track_rows: "compact",
};

/** What global-setup found on the target box, for global-teardown to put back. */
export interface SavedState { settings: Record<string, string>; destination: string }

export const STATE_FILE = join(tmpdir(), "shelf-e2e-saved-state.json");
