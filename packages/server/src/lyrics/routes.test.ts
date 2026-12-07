import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { buildServer } from "../index.js";

let dir: string; let db: Database; let app: ReturnType<typeof buildServer>;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-lyrroute-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { await app.close(); db.close(); await rm(dir, { recursive: true, force: true }); });

describe("GET /api/lyrics/:workId", () => {
  it("answers with the track's lyrics when the feature is on", async () => {
    const lines = [{ t: 1, text: "hello" }];
    app = buildServer({ db, lyrics: { forTrack: async () => ({ synced: true, lines }) } });
    expect((await app.inject({ url: "/api/lyrics/h1:t" })).json()).toEqual({ lyrics: { synced: true, lines } });
  });

  it("does not exist when the feature is off (SHELF_LYRICS=0), so the wall shows no button", async () => {
    app = buildServer({ db });
    expect((await app.inject({ url: "/api/lyrics/h1:t" })).statusCode).toBe(404);
  });
});
