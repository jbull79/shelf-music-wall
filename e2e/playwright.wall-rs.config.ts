import { defineConfig } from "@playwright/test";

/** The native wall's specs (wall-rs*.spec.ts): no browser, no server setup, just its test port. */
export default defineConfig({
  testDir: ".",
  testMatch: /wall-rs.*\.spec\.ts/,
  workers: 1,
  timeout: 30_000,
  reporter: [["list"]],
});
