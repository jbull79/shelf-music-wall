import { existsSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Shelf was called Longbox until 2026-10-10, and its database longbox.db. A wall carried across
 * the rename (scripts/shelf.sh copies its volume) still holds the old file: take it under the new
 * name, WAL and shared-memory files with it, before SQLite opens anything. Only when there is no
 * database under the new name yet. True when it renamed.
 */
export function adoptOldDbName(dbPath: string): boolean {
  const old = join(dirname(dbPath), "longbox.db");
  if (existsSync(dbPath) || !existsSync(old)) return false;
  for (const s of ["-wal", "-shm", ""]) {
    if (existsSync(old + s)) renameSync(old + s, dbPath + s);
  }
  return true;
}
