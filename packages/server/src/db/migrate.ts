import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "better-sqlite3";
import { backupName, pruneBackups } from "./backups.js";

const FILENAME = /^(\d{3})_[a-z0-9_]+\.sql$/;

export interface MigrateResult { from: number; to: number; snapshot?: string }

function ensureVersionTable(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
}

export function currentVersion(db: Database): number {
  ensureVersionTable(db);
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_version").get() as { v: number | null };
  return row.v ?? 0;
}

/**
 * Forward-only migrations. Every run that will actually change something snapshots
 * the database first, so a rollback to a previous release can restore it.
 *
 * The snapshot uses `VACUUM INTO` rather than a WAL checkpoint followed by a file
 * copy. A concurrent reader with an open transaction is normal, expected access in
 * WAL mode, and while one is open `wal_checkpoint(TRUNCATE)` can return only a
 * partial checkpoint — leaving a plain file copy missing committed data, or in some
 * cases too internally inconsistent to open at all. `VACUUM INTO` writes a
 * transactionally consistent copy in a single statement regardless of concurrent
 * readers, so it cannot silently produce a corrupt snapshot the way the checkpoint-
 * and-copy approach could.
 */
export function migrate(
  db: Database,
  opts: { dir: string; snapshotDir?: string; now?: () => Date },
): MigrateResult {
  ensureVersionTable(db);
  const from = currentVersion(db);

  const migrations = readdirSync(opts.dir)
    .filter((f) => FILENAME.test(f))
    .sort()
    .map((f) => ({ version: Number(FILENAME.exec(f)![1]), file: join(opts.dir, f) }));

  // A rollback (`git checkout <older tag>`) lands an older binary — with an older,
  // shorter migrations directory — against a database a newer binary already
  // migrated further. `pending` would be empty in that case and migrate() would
  // return happily, letting the old code boot straight against the newer schema
  // instead of the operator restoring the matching snapshot. The highest version
  // number on disk is the code's ceiling; the stored version must never exceed it.
  const highestOnDisk = migrations.reduce((max, m) => Math.max(max, m.version), 0);
  if (from > highestOnDisk) {
    const label = `before-schema-${String(highestOnDisk + 1).padStart(3, "0")}`;
    throw new Error(
      `database schema is at version ${from}, but this build only knows migrations up to `
      + `${highestOnDisk}. This looks like a rollback to older code against a newer schema. `
      + `Restore the matching copy (shelf backups: the newest ${label}) rather than running against this database.`,
    );
  }

  const pending = migrations.filter((m) => m.version > from);

  if (pending.length === 0) return { from, to: from };

  let snapshot: string | undefined;
  const dbFile = db.name;
  if (opts.snapshotDir && dbFile && dbFile !== ":memory:") {
    mkdirSync(opts.snapshotDir, { recursive: true });
    const target = String(pending[pending.length - 1]!.version).padStart(3, "0");
    // Named and pruned as shelf update's own copies are (backups.ts), in the same folder.
    snapshot = join(opts.snapshotDir, backupName(`schema-${target}`, (opts.now ?? (() => new Date()))()));
    // Written to a temporary name and renamed into place only once VACUUM INTO has
    // returned. A same-directory rename is atomic, so the trusted filename either does
    // not exist or holds a complete snapshot — a crash or power loss part-way through
    // the vacuum can never leave a truncated file sitting at the name a restore trusts.
    //
    // VACUUM INTO also refuses to write to a path that already exists, so both the
    // temporary file and any leftover snapshot from an earlier interrupted run are
    // cleared first. A failure to clear them throws here, before VACUUM INTO runs and
    // before any migration is applied.
    const partial = `${snapshot}.partial`;
    rmSync(partial, { force: true });
    rmSync(snapshot, { force: true });
    db.prepare("VACUUM INTO ?").run(partial);
    renameSync(partial, snapshot);
    pruneBackups(opts.snapshotDir);
  }

  const apply = db.transaction(() => {
    for (const m of pending) {
      db.exec(readFileSync(m.file, "utf8"));
      db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(m.version);
    }
  });
  apply();

  const result: MigrateResult = { from, to: currentVersion(db) };
  if (snapshot) result.snapshot = snapshot;
  return result;
}
