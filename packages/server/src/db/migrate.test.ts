import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { currentVersion, migrate, openDb } from "./index.js";

let dir: string;
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

async function fixtureMigrations(root: string): Promise<string> {
  const d = join(root, "migrations");
  await mkdir(d, { recursive: true });
  await writeFile(join(d, "001_initial.sql"), "CREATE TABLE a (id INTEGER PRIMARY KEY);");
  await writeFile(join(d, "002_more.sql"), "CREATE TABLE b (id INTEGER PRIMARY KEY);");
  return d;
}

describe("migrate", () => {
  it("applies every migration in order and records the version", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const db = openDb(join(dir, "t.db"));
    const result = migrate(db, { dir: await fixtureMigrations(dir) });
    expect(result).toMatchObject({ from: 0, to: 2 });
    expect(currentVersion(db)).toBe(2);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual(expect.arrayContaining(["a", "b"]));
  });

  it("is idempotent — a second run applies nothing", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const mdir = await fixtureMigrations(dir);
    const db = openDb(join(dir, "t.db"));
    migrate(db, { dir: mdir });
    const second = migrate(db, { dir: mdir });
    expect(second).toMatchObject({ from: 2, to: 2 });
  });

  it("snapshots the database before applying anything", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const mdir = await fixtureMigrations(dir);
    const dbPath = join(dir, "t.db");
    const db = openDb(dbPath);
    migrate(db, { dir: mdir, snapshotDir: dir });
    db.close();

    const db2 = openDb(dbPath);
    await writeFile(join(mdir, "003_third.sql"), "CREATE TABLE c (id INTEGER PRIMARY KEY);");
    const r = migrate(db2, { dir: mdir, snapshotDir: dir });
    expect(r.snapshot).toBeDefined();
    expect(existsSync(r.snapshot!)).toBe(true);
  });

  it("takes a snapshot that is a valid, readable database with the prior data and schema", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const mdir = await fixtureMigrations(dir);
    const dbPath = join(dir, "t.db");
    const db = openDb(dbPath);
    migrate(db, { dir: mdir, snapshotDir: dir });
    db.prepare("INSERT INTO a (id) VALUES (1)").run();
    db.prepare("INSERT INTO a (id) VALUES (2)").run();

    await writeFile(join(mdir, "003_third.sql"), "CREATE TABLE c (id INTEGER PRIMARY KEY);");
    const r = migrate(db, { dir: mdir, snapshotDir: dir });
    expect(r.snapshot).toBeDefined();

    const snapDb = openDb(r.snapshot!);
    const tables = snapDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual(expect.arrayContaining(["a", "b"]));
    expect(tables.map((t) => t.name)).not.toContain("c");
    const rows = snapDb.prepare("SELECT id FROM a ORDER BY id").all();
    expect(rows).toEqual([{ id: 1 }, { id: 2 }]);
    snapDb.close();
  });

  it("takes a valid snapshot even while a concurrent reader holds an open read transaction", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const mdir = await fixtureMigrations(dir);
    const dbPath = join(dir, "t.db");
    const db = openDb(dbPath);
    migrate(db, { dir: mdir, snapshotDir: dir });
    db.prepare("INSERT INTO a (id) VALUES (1)").run();

    // A concurrent reader with an open read transaction is normal, expected access in
    // WAL mode. Establishing its snapshot here, then writing again on the main
    // connection afterwards, is exactly what causes wal_checkpoint(TRUNCATE) to report
    // a partial ("busy") checkpoint below — frames written after a reader's snapshot
    // cannot be safely checkpointed into the main db file while that reader is open.
    // On the old implementation this pragma also busy-waits for the full busy_timeout
    // (5s) before giving up, so this test needs a longer-than-default timeout.
    const reader = openDb(dbPath);
    reader.exec("BEGIN");
    reader.prepare("SELECT * FROM a").get();

    db.prepare("INSERT INTO a (id) VALUES (2)").run();

    await writeFile(join(mdir, "003_third.sql"), "CREATE TABLE c (id INTEGER PRIMARY KEY);");
    const r = migrate(db, { dir: mdir, snapshotDir: dir });

    reader.exec("COMMIT");
    reader.close();

    expect(r.snapshot).toBeDefined();
    const snapDb = openDb(r.snapshot!);
    const rows = snapDb.prepare("SELECT id FROM a ORDER BY id").all();
    expect(rows).toEqual([{ id: 1 }, { id: 2 }]);
    snapDb.close();
  }, 10000);

  it("captures data committed just before migrate(), including data still only in the WAL", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const mdir = await fixtureMigrations(dir);
    const dbPath = join(dir, "t.db");
    const db = openDb(dbPath);
    migrate(db, { dir: mdir, snapshotDir: dir });
    db.prepare("INSERT INTO b (id) VALUES (42)").run();
    // No checkpoint here — this row lives only in the WAL file at this point.

    await writeFile(join(mdir, "003_third.sql"), "CREATE TABLE c (id INTEGER PRIMARY KEY);");
    const r = migrate(db, { dir: mdir, snapshotDir: dir });

    expect(r.snapshot).toBeDefined();
    const snapDb = openDb(r.snapshot!);
    const rows = snapDb.prepare("SELECT id FROM b").all();
    expect(rows).toEqual([{ id: 42 }]);
    snapDb.close();
  });

  it("removes a stale snapshot file left at the same path before writing a new one", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const mdir = await fixtureMigrations(dir);
    const dbPath = join(dir, "t.db");
    const db = openDb(dbPath);
    // Simulate a leftover file at the exact path this run's snapshot will use — e.g.
    // left behind by an earlier interrupted or failed run.
    const now = new Date("2026-10-25T12:00:00.000Z");
    const stalePath = join(dir, "shelf-20261025T120000000Z-before-schema-002.db");
    await writeFile(stalePath, "not a real sqlite file");

    const r = migrate(db, { dir: mdir, snapshotDir: dir, now: () => now });
    expect(r.snapshot).toBe(stalePath);
    expect(currentVersion(db)).toBe(2);

    // The snapshot is taken before any migration is applied, so at that point the
    // database has only the bookkeeping table — but it must be a valid, freshly
    // written database, not the stale placeholder content.
    const snapDb = openDb(r.snapshot!);
    const tables = snapDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual(["schema_version"]);
    snapDb.close();
  });

  it("names its copy as shelf update does, and keeps only the newest 10 there", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const mdir = await fixtureMigrations(dir);
    const backups = join(dir, "backups");
    await mkdir(backups);
    for (let i = 0; i < 10; i++) await writeFile(join(backups, `shelf-2026090${i}T000000000Z-before-main.db`), "x");
    const db = openDb(join(dir, "t.db"));

    const r = migrate(db, { dir: mdir, snapshotDir: backups, now: () => new Date("2026-10-25T12:00:00.000Z") });

    expect(r.snapshot).toBe(join(backups, "shelf-20261025T120000000Z-before-schema-002.db"));
    const kept = readdirSync(backups).sort();
    expect(kept).toHaveLength(10);
    expect(kept).not.toContain("shelf-20260900T000000000Z-before-main.db");
    expect(kept).toContain("shelf-20261025T120000000Z-before-schema-002.db");
  });

  it("leaves no partial file behind at the trusted snapshot name", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const mdir = await fixtureMigrations(dir);
    const dbPath = join(dir, "t.db");
    const db = openDb(dbPath);
    migrate(db, { dir: mdir, snapshotDir: dir });
    db.close();

    const db2 = openDb(dbPath);
    await writeFile(join(mdir, "003_third.sql"), "CREATE TABLE c (id INTEGER PRIMARY KEY);");
    const r = migrate(db2, { dir: mdir, snapshotDir: dir });
    db2.close();

    // The vacuum writes to <snapshot>.partial and is renamed into place only on success,
    // so the temporary name must not survive a completed run.
    expect(existsSync(`${r.snapshot!}.partial`)).toBe(false);
    expect(existsSync(r.snapshot!)).toBe(true);
    const snap = openDb(r.snapshot!);
    expect(snap.pragma("integrity_check", { simple: true })).toBe("ok");
    snap.close();
  });

  it("rolls back and rethrows when a migration is invalid", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const mdir = join(dir, "migrations");
    await mkdir(mdir, { recursive: true });
    await writeFile(join(mdir, "001_bad.sql"), "CREATE TABLE ok (id INTEGER); NOT VALID SQL;");
    const db = openDb(join(dir, "t.db"));
    expect(() => migrate(db, { dir: mdir })).toThrow();
    expect(currentVersion(db)).toBe(0);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
    expect(tables.map((t) => t.name)).not.toContain("ok");
  });

  it("refuses to run when the stored schema version is ahead of the migrations on disk", async () => {
    // Exactly what a rollback produces: `git checkout` lands an older binary whose
    // migrations directory only goes up to 001, against a database already stamped 002
    // by the newer binary. Silently proceeding (pending = []) would boot old code
    // against a newer schema instead of telling the operator to restore the snapshot.
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const mdir = await fixtureMigrations(dir); // has 001 and 002
    const dbPath = join(dir, "t.db");
    const db = openDb(dbPath);
    migrate(db, { dir: mdir }); // stamps version 2

    const olderMdir = join(dir, "older-migrations");
    await mkdir(olderMdir, { recursive: true });
    await writeFile(join(olderMdir, "001_initial.sql"), "CREATE TABLE a (id INTEGER PRIMARY KEY);");

    expect(() => migrate(db, { dir: olderMdir })).toThrow(/002|rollback|snapshot|pre-/i);
    // Nothing about the stored version changes — it must still refuse next time too.
    expect(currentVersion(db)).toBe(2);
  });

  it("enables WAL", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const db = openDb(join(dir, "t.db"));
    expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
  });
});

describe("real schema", () => {
  it("applies 001_initial and seeds defaults", async () => {
    dir = await mkdtemp(join(tmpdir(), "shelf-db-"));
    const db = openDb(join(dir, "t.db"));
    migrate(db, { dir: new URL("./migrations", import.meta.url).pathname });
    const theme = db.prepare("SELECT value FROM settings WHERE key='spine_theme'").get() as { value: string };
    expect(theme.value).toBe("slice");
    const src = db.prepare("SELECT kind, state FROM sources").all() as { kind: string; state: string }[];
    expect(src).toEqual([{ kind: "local", state: "connected" }]);
  });
});
