import { defineConfig } from "@playwright/test";

/**
 * The phone remote (remote.spec.ts). It talks to the companion (:8081) as a phone would, and to the
 * kiosk surface (baseURL) only for admin steps: pairing, revoking, and reading the wall's queue.
 * The native wall's own specs run under playwright.wall-rs.config.ts.
 */
export default defineConfig({
  testDir: ".",
  testMatch: /remote\.spec\.ts/,
  // One server, one player: the specs share its state and never run in parallel.
  workers: 1,
  fullyParallel: false,
  timeout: 30_000,
  use: {
    baseURL: process.env.SHELF_URL ?? "http://localhost:8080",
    launchOptions: { args: ["--mute-audio"] },
  },
  reporter: [["list"]],
  // The fixture pins the display settings to their defaults before every test, and global-teardown
  // restores whatever the target box was using.
  globalSetup: "./global-setup.ts",
  globalTeardown: "./global-teardown.ts",
});
