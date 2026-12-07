import { request, type FullConfig } from "@playwright/test";
import { readFile, rm } from "node:fs/promises";
import { STATE_FILE, type SavedState } from "./saved-state.js";

/** Stop the suite's playback and put the box back on the settings and destination it had. */
export default async function globalTeardown(config: FullConfig): Promise<void> {
  let saved: SavedState;
  try { saved = JSON.parse(await readFile(STATE_FILE, "utf8")) as SavedState; } catch { return; }
  const ctx = await request.newContext({ baseURL: config.projects[0]?.use.baseURL });
  await ctx.post("/api/player/stop");
  for (const [key, value] of Object.entries(saved.settings)) {
    await ctx.put(`/api/settings/${key}`, { data: { value } });
  }
  // Best effort: a remembered speaker that has gone quiet answers 409, and that is not a failure
  // of the suite. The wall's own restore/reconcile picks it up again when it answers.
  await ctx.post("/api/player/destination", { data: { id: saved.destination } });
  await ctx.dispose();
  await rm(STATE_FILE, { force: true });
}
