import { test as base } from "@playwright/test";
import { DEFAULT_SETTINGS } from "./saved-state.js";

/**
 * The display settings are pinned to their defaults (DEFAULT_SETTINGS) before every test, which is
 * what the specs were written against.
 * global-setup/teardown put the box's own display settings and playback destination back
 * afterwards, so running the suite against the Pi does not leave its wall changed.
 */
export const test = base.extend<{ pinSettings: void }>({
  pinSettings: [async ({ request }, use) => {
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      const res = await request.put(`/api/settings/${key}`, { data: { value } });
      if (!res.ok()) throw new Error(`could not pin ${key}=${value}: ${res.status()}`);
    }
    // And play to the browser destination, never a speaker: against the Pi a remembered Sonos would
    // otherwise play the suite out loud in someone's kitchen.
    const dest = await request.post("/api/player/destination", { data: { id: "browser" } });
    if (!dest.ok()) throw new Error(`could not pin the browser destination: ${dest.status()}`);
    await use();
  }, { auto: true }],
});

export { expect } from "@playwright/test";
