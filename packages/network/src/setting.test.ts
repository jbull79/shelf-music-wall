import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createOffWhenCabled } from "./setting.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "shelf-net-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it("is on when nothing has been written, as the spec's default", () => {
  expect(createOffWhenCabled(join(dir, "wifi-off-when-cabled")).get()).toBe(true);
});

it("writes on or off for the host's dispatcher, and reads it back", async () => {
  const path = join(dir, "wifi-off-when-cabled");
  const s = createOffWhenCabled(path);
  await s.set(false);
  expect(await readFile(path, "utf8")).toBe("off\n");
  expect(s.get()).toBe(false);
  expect(createOffWhenCabled(path).get()).toBe(false);
  await s.set(true);
  expect(await readFile(path, "utf8")).toBe("on\n");
});

it("reads anything but off as on", async () => {
  const path = join(dir, "x");
  await writeFile(path, "garbage");
  expect(createOffWhenCabled(path).get()).toBe(true);
});
