import type { Database, Statement } from "better-sqlite3";

/**
 * The `settings` table: one string value per key. Every reader and writer goes through these so
 * the SQL lives once. Statements are prepared on first use and kept per database.
 */
const statements = new WeakMap<Database, { read: Statement; write: Statement }>();

function prepared(db: Database): { read: Statement; write: Statement } {
  let s = statements.get(db);
  if (!s) {
    s = {
      read: db.prepare("SELECT value FROM settings WHERE key = ?"),
      write: db.prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ),
    };
    statements.set(db, s);
  }
  return s;
}

/** The value stored under `key`, or undefined when there is none. */
export function readSetting(db: Database, key: string): string | undefined {
  return (prepared(db).read.get(key) as { value: string } | undefined)?.value;
}

/** Stores `value` under `key`, replacing whatever was there. */
export function writeSetting(db: Database, key: string, value: string): void {
  prepared(db).write.run(key, value);
}
