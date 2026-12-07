import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createSources } from "./sources.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-src-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const build = () => createSources(db);

describe("sources", () => {
  it("starts with the seeded local source", () => {
    expect(build().list()).toEqual([
      expect.objectContaining({ kind: "local", state: "connected" }),
    ]);
  });

  // Nothing has proved the share is reachable yet. A source that claimed to be connected
  // before being probed would let the very first sync mark a whole library missing.
  it("adds a share as reconnecting, not connected", () => {
    const made = build().addSmb({ label: "NAS", host: "nas.local", share: "music", user: "pi" });
    expect(made).toMatchObject({ kind: "smb", label: "NAS", state: "reconnecting" });
    expect(build().list()).toHaveLength(2);
  });

  // A stolen SQLite file must not be a stolen NAS.
  it("never stores a password, and has nowhere to put one", () => {
    const s = build();
    s.addSmb({ label: "NAS", host: "nas.local", share: "music", user: "pi" });

    const columns = (db.prepare("PRAGMA table_info(sources)").all() as { name: string }[])
      .map((c) => c.name);
    expect(columns).not.toContain("smb_password");
    expect(JSON.stringify(db.prepare("SELECT * FROM sources").all())).not.toMatch(/password/i);
  });

  // A path supplied from outside would be a way to point the mounter anywhere on the filesystem.
  it("chooses the mount point itself", () => {
    const made = build().addSmb({ label: "NAS", host: "nas.local", share: "music", user: "pi" });
    expect(made.path).toBe(`/mnt/shelf/${made.id}`);
  });

  it("refuses a share with no label, host or share name", () => {
    const s = build();
    expect(() => s.addSmb({ label: " ", host: "h", share: "s", user: "u" })).toThrow(/label/);
    expect(() => s.addSmb({ label: "NAS", host: " ", share: "s", user: "u" })).toThrow(/host/);
    expect(() => s.addSmb({ label: "NAS", host: "h", share: " ", user: "u" })).toThrow(/share/);
  });

  it("records when a source was last seen, and keeps it through a later failure", () => {
    const s = build();
    const made = s.addSmb({ label: "NAS", host: "nas.local", share: "music", user: "pi" });

    s.setState(made.id, "connected");
    const seenAt = s.get(made.id)!.lastOkAt;
    expect(seenAt).not.toBeNull();

    s.setState(made.id, "offline", "host unreachable");
    const after = s.get(made.id)!;
    expect(after.state).toBe("offline");
    expect(after.lastError).toBe("host unreachable");
    // Still the time it was last working, which is the useful thing to show someone.
    expect(after.lastOkAt).toBe(seenAt);
  });

  describe("what the sync is allowed to treat as evidence", () => {
    // The distinction this module exists for: a source we cannot see is not a source whose
    // music has been deleted.
    it("counts only sources that are connected and enabled", () => {
      const s = build();
      const nas = s.addSmb({ label: "NAS", host: "nas.local", share: "music", user: "pi" });
      const usb = s.addSmb({ label: "USB", host: "other", share: "m", user: "pi" });

      expect(s.connectedIds()).toEqual([1]);

      s.setState(nas.id, "connected");
      expect(s.connectedIds()).toEqual([1, nas.id]);

      for (const state of ["degraded", "reconnecting", "offline"] as const) {
        s.setState(nas.id, state);
        expect(s.connectedIds()).not.toContain(nas.id);
      }

      s.setState(usb.id, "connected");
      s.setEnabled(usb.id, false);
      expect(s.connectedIds()).not.toContain(usb.id);
    });
  });

  it("removes a share but refuses to remove the local source", () => {
    const s = build();
    const made = s.addSmb({ label: "NAS", host: "nas.local", share: "music", user: "pi" });
    s.remove(made.id);
    expect(s.list()).toHaveLength(1);
    expect(() => s.remove(1)).toThrow(/local/);
  });

  // A person removing a source is saying "this music is not available here any more", which
  // is what missing_since means -- not "delete my records of it".
  it("keeps the albums of a removed source, marked offline", () => {
    const s = build();
    const made = s.addSmb({ label: "NAS", host: "nas.local", share: "music", user: "pi" });
    db.prepare(
      "INSERT INTO albums (work_id, album_artist, title, track_count, duration_s, source_id) "
      + "VALUES ('h1:a', 'A', 'B', 1, 1, ?)",
    ).run(made.id);

    s.remove(made.id);

    const album = db.prepare("SELECT source_id, missing_since FROM albums WHERE work_id = 'h1:a'")
      .get() as { source_id: number | null; missing_since: string | null };
    expect(album.missing_since).not.toBeNull();
    // Detached, so nothing points at a source that no longer exists.
    expect(album.source_id).toBeNull();
  });

  // Songs are filed under the share whose folder holds them (2026-10-26), each row its own: a
  // song on the share in an album filed elsewhere goes too, and none is left pointing at it.
  it("keeps the songs of a removed source, marked missing and detached", () => {
    const s = build();
    const made = s.addSmb({ label: "NAS", host: "nas.local", share: "music", user: "pi" });
    const album = db.prepare(
      "INSERT INTO albums (work_id, album_artist, title, track_count, duration_s, source_id) VALUES (?, 'A', ?, 1, 1, ?)");
    album.run("h1:on-share", "On the share", made.id);
    album.run("h1:mixed", "Mostly local", 1);
    const track = db.prepare(
      "INSERT INTO tracks (work_id, album_work_id, title, artist, source_id) VALUES (?, ?, 'T', 'A', ?)");
    track.run("h1:t1", "h1:on-share", made.id);
    track.run("h1:t2", "h1:mixed", made.id);
    track.run("h1:t3", "h1:mixed", 1);

    s.remove(made.id);

    const rows = db.prepare("SELECT work_id, source_id, missing_since FROM tracks ORDER BY work_id")
      .all() as { work_id: string; source_id: number | null; missing_since: string | null }[];
    expect(rows.map((r) => [r.work_id, r.source_id, r.missing_since !== null])).toEqual([
      ["h1:t1", null, true], ["h1:t2", null, true], ["h1:t3", 1, false],
    ]);
  });

  it("does not overwrite when an album was already missing", () => {
    const s = build();
    const made = s.addSmb({ label: "NAS", host: "nas.local", share: "music", user: "pi" });
    db.prepare(
      "INSERT INTO albums (work_id, album_artist, title, track_count, duration_s, source_id, "
      + "missing_since) VALUES ('h1:a', 'A', 'B', 1, 1, ?, '2020-01-01')",
    ).run(made.id);

    s.remove(made.id);
    expect((db.prepare("SELECT missing_since FROM albums WHERE work_id = 'h1:a'")
      .get() as { missing_since: string }).missing_since).toBe("2020-01-01");
  });
});
