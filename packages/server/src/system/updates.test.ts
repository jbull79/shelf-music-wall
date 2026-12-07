import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUpdates, NO_ANSWER_MS, RESULT_SHOWN_MS, STUCK_RUNNING_MS } from "./updates.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "shelf-updates-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const at = (iso: string) => () => new Date(iso);

describe("updates", () => {
  it("has nothing to say before anyone has asked", async () => {
    expect(await createUpdates({ requestPath: join(dir, "update.request") }).status()).toBeNull();
  });

  it("drops the request file the host watches, and says requested until the host answers", async () => {
    const u = createUpdates({ requestPath: join(dir, "update.request"), now: at("2026-09-27T20:00:00.000Z") });
    await u.request();
    expect(await readFile(join(dir, "update.request"), "utf8")).toContain("2026-09-27T20:00:00.000Z");
    expect(await u.status()).toEqual({ state: "requested", at: "2026-09-27T20:00:00.000Z", detail: "" });
  });

  it("reports what the host wrote once it is newer than the request", async () => {
    const u = createUpdates({ requestPath: join(dir, "update.request"), now: at("2026-09-27T20:00:00.000Z") });
    await u.request();
    // A status from an earlier update does not answer this one.
    await writeFile(join(dir, "update.status"), JSON.stringify({ state: "current", at: "2026-09-27T19:00:00+01:00", detail: "" }));
    expect((await u.status())?.state).toBe("requested");
    await writeFile(join(dir, "update.status"), JSON.stringify({ state: "failed", at: "2026-09-27T21:00:05+01:00", detail: "pull failed" }));
    expect(await u.status()).toEqual({ state: "failed", at: "2026-09-27T21:00:05+01:00", detail: "pull failed" });
  });

  it("after a restart (a fresh server), reads the host's word as it stands", async () => {
    await writeFile(join(dir, "update.status"), JSON.stringify({ state: "updated", at: "2026-09-27T21:01:00+01:00", detail: "" }));
    expect((await createUpdates({ requestPath: join(dir, "update.request"), now: at("2026-09-27T20:05:00Z") }).status())?.state).toBe("updated");
  });

  // "Updated." days later is not news; the section goes quiet once the result is old.
  it("lets a finished update's outcome go after a while", async () => {
    const later = (ms: number) => createUpdates({ requestPath: join(dir, "update.request"), now: () => new Date(Date.parse("2026-09-27T20:00:00Z") + ms) });
    await writeFile(join(dir, "update.status"), JSON.stringify({ state: "updated", at: "2026-09-27T20:00:00Z", detail: "" }));
    expect((await later(RESULT_SHOWN_MS - 1).status())?.state).toBe("updated");
    expect(await later(RESULT_SHOWN_MS + 1).status()).toBeNull();
    // A run that died part-way, likewise: failed for a while, then nothing.
    await writeFile(join(dir, "update.status"), JSON.stringify({ state: "running", at: "2026-09-27T20:00:00Z", detail: "" }));
    expect((await later(STUCK_RUNNING_MS + RESULT_SHOWN_MS - 1).status())?.state).toBe("failed");
    expect(await later(STUCK_RUNNING_MS + RESULT_SHOWN_MS + 1).status()).toBeNull();
  });

  // A Pi whose host half was never installed would otherwise say "Updating…" for ever.
  it("says so when no host service picks the request up", async () => {
    let t = new Date("2026-09-27T20:00:00.000Z");
    const u = createUpdates({ requestPath: join(dir, "update.request"), now: () => t });
    await u.request();
    t = new Date(t.getTime() + NO_ANSWER_MS - 1);
    expect((await u.status())?.state).toBe("requested");
    t = new Date(t.getTime() + 2);
    expect(await u.status()).toMatchObject({ state: "failed", detail: "the Pi's update service did not answer" });
    t = new Date(t.getTime() + RESULT_SHOWN_MS);
    expect(await u.status()).toBeNull();
  });

  it("treats a run that died part-way as failed, so it can be tried again", async () => {
    await writeFile(join(dir, "update.status"), JSON.stringify({ state: "running", at: "2026-09-27T20:00:00Z", detail: "" }));
    const later = (ms: number) => createUpdates({ requestPath: join(dir, "update.request"), now: () => new Date(Date.parse("2026-09-27T20:00:00Z") + ms) });
    expect((await later(STUCK_RUNNING_MS - 1).status())?.state).toBe("running");
    expect(await later(STUCK_RUNNING_MS + 1).status()).toMatchObject({ state: "failed", detail: "the update stopped part-way" });
  });

  it("ignores a status file it cannot trust", async () => {
    await writeFile(join(dir, "update.status"), JSON.stringify({ state: "rm -rf", at: "x" }));
    expect(await createUpdates({ requestPath: join(dir, "update.request") }).status()).toBeNull();
    await writeFile(join(dir, "update.status"), "not json");
    expect(await createUpdates({ requestPath: join(dir, "update.request") }).status()).toBeNull();
  });

  describe("the overnight update's last word", () => {
    it("is nothing until the host has run it", async () => {
      expect(await createUpdates({ requestPath: join(dir, "update.request") }).auto()).toBeNull();
    });
    it("is what the host wrote, and it stays (the morning is when someone looks)", async () => {
      await writeFile(join(dir, "autoupdate.status"), JSON.stringify({ state: "skipped", at: "2026-10-10T04:30:01+01:00", detail: "music was playing" }));
      const u = createUpdates({ requestPath: join(dir, "update.request"), now: at("2026-10-12T20:00:00.000Z") });
      expect(await u.auto()).toEqual({ state: "skipped", at: "2026-10-10T04:30:01+01:00", detail: "music was playing" });
    });
    it("ignores a file it cannot trust", async () => {
      await writeFile(join(dir, "autoupdate.status"), JSON.stringify({ state: "exploded", at: "x" }));
      expect(await createUpdates({ requestPath: join(dir, "update.request") }).auto()).toBeNull();
    });
  });
});
