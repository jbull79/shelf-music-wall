import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * The library database's copies, all in one folder (<data>/backups): the one each migration takes
 * (migrate.ts) and the one `shelf update` takes (scripts/db-backup.cjs, which names and prunes them
 * by these same rules -- keep the two in step). `shelf backups` lists them, `shelf restore` puts
 * one back. Only the newest KEEP_BACKUPS stay, so they cannot pile up.
 */
export const KEEP_BACKUPS = 10;

const BACKUP = /^shelf-\d{8}T\d{9}Z-before-[A-Za-z0-9._-]+\.db$/;

/** shelf-<UTC time to the ms>-before-<label>.db: sorts by name in the order they were made. */
export function backupName(label: string, at: Date): string {
  return `shelf-${at.toISOString().replace(/[-:.]/g, "")}-before-${label.replace(/[^A-Za-z0-9._-]/g, "_")}.db`;
}

/** Removes all but the newest `keep` backups; anything else in the folder is left alone. */
export function pruneBackups(dir: string, keep = KEEP_BACKUPS): string[] {
  if (!existsSync(dir)) return [];
  const gone = readdirSync(dir).filter((f) => BACKUP.test(f)).sort().reverse().slice(keep);
  for (const f of gone) rmSync(join(dir, f), { force: true });
  return gone;
}

/**
 * Before 2026-10-25 each migration left shelf.db.pre-NNN beside the live file (longbox.db.pre-NNN
 * before the rename), and nothing ever removed them. They move into the backups folder under the
 * shared naming, stamped with when they were made, so the same pruning covers them. A .partial is
 * an interrupted copy and is dropped.
 */
export function adoptOldSnapshots(dataDir: string, backupsDir: string): string[] {
  const old = readdirSync(dataDir).filter((f) => /^(shelf|longbox)\.db\.pre-.+/.test(f));
  const moved: string[] = [];
  for (const f of old) {
    const from = join(dataDir, f);
    if (f.endsWith(".partial")) {
      rmSync(from, { force: true });
      continue;
    }
    const suffix = f.replace(/^(shelf|longbox)\.db\.pre-/, "");
    const label = /^\d+$/.test(suffix) ? `schema-${suffix}` : suffix;
    mkdirSync(backupsDir, { recursive: true });
    const to = join(backupsDir, backupName(label, statSync(from).mtime));
    renameSync(from, to);
    moved.push(to);
  }
  return moved;
}
