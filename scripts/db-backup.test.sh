#!/usr/bin/env bash
# Proves scripts/db-backup.cjs -- the snapshot `shelf update` takes before anything moves, and what
# `shelf restore` puts back -- against a real SQLite file, with the repo's own better-sqlite3.
set -euo pipefail
cd "$(dirname "$0")/.."
dir="$(mktemp -d)"; trap 'rm -rf "$dir"' EXIT
export SHELF_DB_PATH="$dir/shelf.db"
tool() { node - "$@" < scripts/db-backup.cjs; }
sql() { node -e '
  const D = require("better-sqlite3"); const db = new D(process.argv[1]);
  const r = db.prepare(process.argv[2]); console.log(r.reader ? JSON.stringify(r.all()) : (r.run(), ""));' "$@"; }

failures=0
check() { # name, actual, wanted substring
  if [[ "$2" == *"$3"* ]]; then echo "ok: $1"; else echo "FAIL: $1 -- got \"$2\", wanted \"$3\""; failures=$((failures + 1)); fi
}

check "no database yet: nothing to back up, not an error" "$(tool backup main 2>&1)" "no database yet"

sql "$SHELF_DB_PATH" "CREATE TABLE stars (id TEXT)" >/dev/null
sql "$SHELF_DB_PATH" "INSERT INTO stars VALUES ('a')" >/dev/null
out="$(tool backup main)"
check "a backup names the file it wrote" "$out" "backups/shelf-"
check "the file says which build it came before" "$out" "-before-main.db"
snap="$(ls "$dir"/backups/shelf-*-before-main.db)"
check "the backup holds the data" "$(sql "$snap" "SELECT id FROM stars")" '"id":"a"'

# keeps the newest 10, oldest dropped
for i in $(seq 1 11); do tool backup "t$i" >/dev/null; sleep 0.01; done
check "only the newest 10 are kept" "$(ls "$dir"/backups | wc -l | tr -d ' ')" "10"
check "the oldest went first" "$(ls "$dir"/backups)" "before-t11.db"
[ -e "$snap" ] && check "the first backup was dropped" "still there" "gone" || echo "ok: the first backup was dropped"

check "list shows the backups, newest first" "$(tool list | head -n 1)" "before-t11.db"

# restore: the current database is kept as a backup first, then the chosen one goes in
sql "$SHELF_DB_PATH" "INSERT INTO stars VALUES ('b')" >/dev/null
first="$(tool list | tail -n 1)"
sql "$dir/backups/$first" "DELETE FROM stars" >/dev/null
sql "$dir/backups/$first" "INSERT INTO stars VALUES ('old')" >/dev/null
touch "$SHELF_DB_PATH-wal" "$SHELF_DB_PATH-shm"
out="$(tool restore "$first")"
check "restore says what it put back" "$out" "restored $first"
check "the restored database is the backup's" "$(sql "$SHELF_DB_PATH" "SELECT id FROM stars")" '"id":"old"'
check "the stale WAL is gone with the old database" "$(ls "$dir")" "shelf.db"
[ -e "$SHELF_DB_PATH-wal" ] && check "no -wal left" "left" "gone" || echo "ok: no -wal left"
newest="$(tool list | head -n 1)"
check "what was there before the restore is itself a backup" "$newest" "before-restore.db"
check "...holding the data restore replaced" "$(sql "$dir/backups/$newest" "SELECT id FROM stars")" '"id":"b"'

check "restoring a name that is not a backup is refused" "$(tool restore ../shelf.db 2>&1 || true)" "no backup called"
check "restoring a missing backup is refused" "$(tool restore shelf-nope.db 2>&1 || true)" "no backup called"

# shelf.sh's db_tool: which container runs the script. Lifted out and run against a stand-in docker.
eval "$(sed -n '/^db_tool() {/,/^}/p' scripts/shelf.sh)"
compose=(docker compose -f compose.yml -f compose.pi.yml)
docker() {
  case "$*" in
    *"ps -q --status running shelf-server"*) [ "${RUNNING:-no}" = yes ] && echo abc123 || true ;;
    "image inspect"*) [ "${IMAGE:-no}" = yes ] ;;
    *" exec -T shelf-server node - "*) echo "exec $(head -c 20)" ;;
    *" run --rm --no-deps -T --entrypoint node shelf-server - "*) echo "run $(head -c 20)" ;;
    *) echo "unexpected docker $*" >&2; return 2 ;;
  esac
}
cd docker
check "a running server: into it" "$(RUNNING=yes db_tool backup main)" "exec // Snapshots"
check "server stopped: a one-off container of the deployed image" "$(IMAGE=yes db_tool backup main)" "run // Snapshots"
check "nothing deployed: nothing to back up" "$(db_tool backup main)" "no server image here yet"
cd ..
unset -f docker

[ "$failures" -eq 0 ] && echo "all passed" || { echo "$failures failed"; exit 1; }
