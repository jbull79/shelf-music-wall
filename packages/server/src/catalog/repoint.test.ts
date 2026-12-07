import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { repointWorkId } from "./repoint.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-repoint-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const lyric = (db0: Database) => (id: string, body: string) =>
  db0.prepare("INSERT INTO lyrics (work_id, found, synced, source, body, checked_at) VALUES (?, 1, 0, 'test', ?, '2026-10-23')").run(id, body);

describe("repointWorkId", () => {
  it("moves lyrics, keeping the destination's when both exist", () => {
    lyric(db)("old", "old words"); lyric(db)("gone", "gone words"); lyric(db)("kept", "kept words");
    repointWorkId(db, "old", "new");
    repointWorkId(db, "gone", "kept");
    const rows = db.prepare("SELECT work_id, body FROM lyrics ORDER BY work_id").all();
    expect(rows).toEqual([{ work_id: "kept", body: "kept words" }, { work_id: "new", body: "old words" }]);
  });
});
