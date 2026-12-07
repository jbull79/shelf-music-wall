// Snapshots of the library database, run by `shelf update` and `shelf restore` (scripts/shelf.sh).
//
//   node - backup <label>   copy the database to backups/shelf-<time>-before-<label>.db
//   node - list             the backups, newest first
//   node - restore <name>   put a backup back (the server must be stopped); what was there is kept
//                           as a backup first
//
// Fed on stdin into the shelf-server container (`node - ... < db-backup.cjs`), so it uses the
// image's own better-sqlite3 and needs nothing installed on the Pi. Stars, merges, corrections,
// pairings and playlists all live in this one file, and migrations only go forwards: an update
// that goes wrong is undone by putting the file back, and only if a copy was taken first.
//
// VACUUM INTO, not a file copy: it reads through SQLite, so the copy is consistent even while the
// server is writing (WAL), and comes out as one file with no -wal beside it.
const fs = require("fs");
const path = require("path");
const D = require(require.resolve("better-sqlite3", { paths: ["/app", process.cwd()] }));

const KEEP = 10;
const src = process.env.SHELF_DB_PATH || "/data/shelf.db";
const dir = path.join(path.dirname(src), "backups");
const BACKUP = /^shelf-\d{8}T\d{9}Z-before-[A-Za-z0-9._-]+\.db$/;

const list = () =>
  (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => BACKUP.test(f)).sort().reverse();

function backup(label) {
  if (!fs.existsSync(src)) return console.log("shelf: no database yet, nothing to back up");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:.]/g, "");
  const name = `shelf-${stamp}-before-${String(label || "update").replace(/[^A-Za-z0-9._-]/g, "_")}.db`;
  const db = new D(src, { readonly: true });
  try {
    db.prepare("VACUUM INTO ?").run(path.join(dir, name));
  } finally {
    db.close();
  }
  for (const old of list().slice(KEEP)) fs.unlinkSync(path.join(dir, old));
  console.log(`shelf: database backed up to ${path.join(dir, name)}`);
}

function restore(name) {
  if (!BACKUP.test(name || "") || !fs.existsSync(path.join(dir, name))) {
    console.error(`shelf: no backup called ${name}. These are kept:\n${list().join("\n")}`);
    process.exit(1);
  }
  // Taken aside first: the backup of what is there now may prune the oldest, which can be this one.
  const incoming = `${src}.restoring`;
  fs.copyFileSync(path.join(dir, name), incoming);
  backup("restore");
  for (const f of [`${src}-wal`, `${src}-shm`]) fs.rmSync(f, { force: true });
  fs.renameSync(incoming, src);
  console.log(`shelf: restored ${name}`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "backup") backup(arg);
else if (cmd === "list") console.log(list().join("\n"));
else if (cmd === "restore") restore(arg);
else {
  console.error("usage: node - backup <label> | list | restore <name>");
  process.exit(2);
}
