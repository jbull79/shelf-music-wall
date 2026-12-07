import { existsSync, readdirSync, statSync, utimesSync, writeFileSync, mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adoptOldSnapshots, backupName, KEEP_BACKUPS, pruneBackups } from "./backups.js";
import { openDb, WAL_LIMIT_BYTES } from "./index.js";

let dir: string;
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

describe("backupName", () => {
  it("is the name shelf update gives its copies (scripts/db-backup.cjs), so one list holds both", () => {
    expect(backupName("schema-033", new Date("2026-10-25T15:35:11.549Z")))
      .toBe("shelf-20261025T153511549Z-before-schema-033.db");
  });
});

describe("pruneBackups", () => {
  it("keeps the newest 10 and leaves anything that is not a backup alone", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-bk-"));
    for (let i = 0; i < 13; i++) writeFileSync(join(dir, backupName(`t${i}`, new Date(Date.UTC(2026, 9, 1 + i)))), "x");
    writeFileSync(join(dir, "notes.txt"), "mine");

    const gone = pruneBackups(dir);

    expect(KEEP_BACKUPS).toBe(10);
    expect(gone).toHaveLength(3);
    expect(gone.every((f) => /before-t[012]\.db$/.test(f))).toBe(true);
    expect(readdirSync(dir)).toHaveLength(11);
    expect(existsSync(join(dir, "notes.txt"))).toBe(true);
  });

  it("is quiet when there is no backups folder yet", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-bk-"));
    expect(pruneBackups(join(dir, "backups"))).toEqual([]);
  });
});

describe("adoptOldSnapshots", () => {
  it("moves the old pre-migration copies into backups, named by when they were made", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-bk-"));
    const backups = join(dir, "backups");
    const made = new Date("2026-10-21T16:17:00.000Z");
    for (const f of ["shelf.db.pre-029", "longbox.db.pre-012", "shelf.db.pre-disc-tidy"]) {
      writeFileSync(join(dir, f), f);
      utimesSync(join(dir, f), made, made);
    }
    writeFileSync(join(dir, "shelf.db.pre-030.partial"), "half");
    for (const keep of ["shelf.db", "shelf.db-wal", "secret.key"]) writeFileSync(join(dir, keep), keep);
    mkdirSync(join(dir, "art"));

    adoptOldSnapshots(dir, backups);

    expect(readdirSync(backups).sort()).toEqual([
      "shelf-20261021T161700000Z-before-disc-tidy.db",
      "shelf-20261021T161700000Z-before-schema-012.db",
      "shelf-20261021T161700000Z-before-schema-029.db",
    ]);
    expect(readdirSync(dir).sort()).toEqual(["art", "backups", "secret.key", "shelf.db", "shelf.db-wal"]);
    expect(statSync(join(backups, "shelf-20261021T161700000Z-before-schema-029.db")).size).toBe("shelf.db.pre-029".length);
  });
});

describe("openDb", () => {
  it("cuts the WAL back after a big write, instead of keeping its high-water mark for good", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-wal-"));
    const path = join(dir, "t.db");
    const db = openDb(path);
    db.exec("CREATE TABLE blob (b BLOB)");
    const big = db.transaction(() => {
      const ins = db.prepare("INSERT INTO blob VALUES (?)");
      for (let i = 0; i < 6000; i++) ins.run(Buffer.alloc(4096, i % 251));
    });
    big();
    expect(statSync(`${path}-wal`).size).toBeGreaterThan(WAL_LIMIT_BYTES);

    db.pragma("wal_checkpoint(PASSIVE)");
    db.prepare("INSERT INTO blob VALUES (?)").run(Buffer.alloc(10)); // the write that restarts the WAL

    expect(statSync(`${path}-wal`).size).toBeLessThanOrEqual(WAL_LIMIT_BYTES);
    db.close();
  });
});
