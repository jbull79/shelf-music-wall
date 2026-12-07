import { request, type FullConfig } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { STATE_FILE, type SavedState } from "./saved-state.js";

/** Remember the target box's display settings and playback destination, for global-teardown. */
export default async function globalSetup(config: FullConfig): Promise<void> {
  const ctx = await request.newContext({ baseURL: config.projects[0]?.use.baseURL });
  const shelf = await (await ctx.get("/api/shelf")).json() as {
    theme: string; animation: string; richSearch: boolean; titleDir: string; board: string;
    trackRows: string;
  };
  const dests = await (await ctx.get("/api/destinations")).json() as { selected?: string };
  const saved: SavedState = {
    settings: {
      spine_theme: shelf.theme,
      album_animation: shelf.animation,
      rich_search: shelf.richSearch ? "on" : "off",
      spine_title_dir: shelf.titleDir,
      shelf_board: shelf.board,
      track_rows: shelf.trackRows,
    },
    destination: dests.selected ?? "browser",
  };
  await writeFile(STATE_FILE, JSON.stringify(saved));

  // shelves.spec and remote.spec make throwaway playlists ("Spine <digits>", "Rows <digits>", "Phone <digits>") and delete
  // them afterwards -- which never happens if the run is killed mid-test, leaving a stray spine on a
  // real shelf (a "Rows" one turned up on 2026-09-27). Sweep any such leftover before starting.
  // Empty ones only: a playlist with songs in it is somebody's.
  const { playlists } = await (await ctx.get("/api/playlists")).json() as
    { playlists: { id: number; name: string; itemCount: number }[] };
  for (const p of playlists) {
    if (/^(Spine|Rows|Phone) \d+( renamed)?$/.test(p.name) && p.itemCount === 0) await ctx.delete(`/api/playlists/${p.id}`);
  }
  await ctx.dispose();
}
