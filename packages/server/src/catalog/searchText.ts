/**
 * Text folding for search, server side.
 *
 * A deliberate mirror of the web client's `fold` (web/src/shelf/search.ts): lowercase, strip
 * accents, drop apostrophes so "dont" finds "Don't", reduce other punctuation to spaces. Kept
 * as its own copy because the two live in different packages, but they MUST stay in step --
 * any change here is a change there. Written with \u escapes so the class is unambiguous.
 *
 * Registered as a SQLite function (db/index.ts) so a query can fold a column in SQL --
 * fold(title) LIKE ? -- giving accent-correct matching with no extra stored columns.
 */
export function fold(s: string): string {
  return s.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['\u2018\u2019\u02bc\u00b4\u0060\u0000-\u001f]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The query split into folded words; every word must match somewhere (AND), order-free. */
export function foldWords(query: string): string[] {
  const folded = fold(query);
  return folded === "" ? [] : folded.split(" ");
}

/**
 * Registers `fold` as a SQLite function on a connection, so search can match `fold(col) LIKE ?`
 * with the exact normalisation above. Deterministic: the same input always folds the same.
 * Called by the catalog store, not by openDb, so the db module owes nothing to the catalog.
 */
export function registerSearchSql(db: import("better-sqlite3").Database): void {
  db.function("fold", { deterministic: true }, (s: unknown) => fold(typeof s === "string" ? s : ""));
}
