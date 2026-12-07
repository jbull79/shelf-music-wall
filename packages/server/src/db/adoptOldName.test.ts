import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { adoptOldDbName } from "./adoptOldName.js";

describe("a database from before the rename", () => {
  it("is renamed to shelf.db with its WAL and shared-memory files", () => {
    const dir = mkdtempSync(join(tmpdir(), "shelf-adopt-"));
    for (const s of ["", "-wal", "-shm"]) writeFileSync(join(dir, `longbox.db${s}`), `old${s}`);
    expect(adoptOldDbName(join(dir, "shelf.db"))).toBe(true);
    for (const s of ["", "-wal", "-shm"]) {
      expect(readFileSync(join(dir, `shelf.db${s}`), "utf8")).toBe(`old${s}`);
      expect(existsSync(join(dir, `longbox.db${s}`))).toBe(false);
    }
  });

  it("leaves an existing shelf.db alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "shelf-adopt-"));
    writeFileSync(join(dir, "longbox.db"), "old");
    writeFileSync(join(dir, "shelf.db"), "new");
    expect(adoptOldDbName(join(dir, "shelf.db"))).toBe(false);
    expect(readFileSync(join(dir, "shelf.db"), "utf8")).toBe("new");
  });

  it("does nothing on a fresh install", () => {
    const dir = mkdtempSync(join(tmpdir(), "shelf-adopt-"));
    expect(adoptOldDbName(join(dir, "shelf.db"))).toBe(false);
  });
});
