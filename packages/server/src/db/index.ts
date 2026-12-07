import Database from "better-sqlite3";
export type { Database } from "better-sqlite3";
export { migrate, currentVersion } from "./migrate.js";

/**
 * The WAL file is cut back to this after each checkpoint. SQLite reuses the file but never shrinks
 * it on its own, so one big write (a library sync, a tidy) left shelf's at 114 MB for a 22 MB
 * database (2026-10-25), with only ~1 MB of it live. Checkpoints were keeping up; it was only disk.
 */
export const WAL_LIMIT_BYTES = 16 * 1024 * 1024;

export function openDb(path: string): Database.Database {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.pragma("synchronous = NORMAL");
  db.pragma(`journal_size_limit = ${WAL_LIMIT_BYTES}`);
  return db;
}
