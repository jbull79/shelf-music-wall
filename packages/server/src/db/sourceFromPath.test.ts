import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { migrate, openDb } from "./index.js";

const MIGRATIONS = new URL("./migrations", import.meta.url).pathname;
let dir: string;
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

// shelf, 2026-10-26: every row was filed under the local source (/music), the NAS share's
// songs (/music/nas/2/...) too. 034 files each under the source whose folder holds it.
it("034 files each song under the nearest source folder, and each album under most of its songs", async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-034-"));
  const before = join(dir, "before");
  await mkdir(before);
  for (const f of await readdir(MIGRATIONS)) if (f < "034") await copyFile(join(MIGRATIONS, f), join(before, f));
  const db = openDb(join(dir, "t.db"));
  migrate(db, { dir: before });

  const nas = Number(db.prepare("INSERT INTO sources (kind, label, path) VALUES ('smb', 'Nas', '/music/nas/2/')").run().lastInsertRowid);
  // a share's songs detached when it was removed stay detached, even under a folder still listed
  db.prepare("INSERT INTO sources (kind, label, path) VALUES ('smb', 'Again', '/music/nas/9')").run();
  const album = db.prepare("INSERT INTO albums (work_id, album_artist, title, source_id) VALUES (?, 'A', ?, ?)");
  album.run("nas", "On the share", 1);
  album.run("local", "Local", 1);
  album.run("mixed", "Mostly share", 1);
  album.run("detached", "Of a removed share", null);
  const track = db.prepare("INSERT INTO tracks (work_id, album_work_id, title, artist, path, source_id) VALUES (?, ?, 'T', 'A', ?, ?)");
  track.run("n1", "nas", "/music/nas/2/A/01.flac", 1);
  track.run("l1", "local", "/music/A/01.flac", 1);
  track.run("lookalike", "local", "/music/nas/20/A/01.flac", 1);
  track.run("nopath", "local", null, 1);
  track.run("m1", "mixed", "/music/nas/2/B/01.flac", 1);
  track.run("m2", "mixed", "/music/nas/2/B/02.flac", 1);
  track.run("m3", "mixed", "/music/B/03.flac", 1);
  track.run("d1", "detached", "/music/nas/9/C/01.flac", null);

  migrate(db, { dir: MIGRATIONS });

  const tracks = Object.fromEntries((db.prepare("SELECT work_id, source_id FROM tracks").all() as { work_id: string; source_id: number | null }[])
    .map((r) => [r.work_id, r.source_id]));
  expect(tracks).toEqual({ n1: nas, l1: 1, lookalike: 1, nopath: 1, m1: nas, m2: nas, m3: 1, d1: null });
  const albums = Object.fromEntries((db.prepare("SELECT work_id, source_id FROM albums").all() as { work_id: string; source_id: number | null }[])
    .map((r) => [r.work_id, r.source_id]));
  expect(albums).toEqual({ nas, local: 1, mixed: nas, detached: null });
  db.close();
});
