#!/usr/bin/env bash
# Rehearses a restore, and fails loudly if it does not work.
#
# A backup nobody has restored is a rumour. This drills the real procedure -- snapshot, break
# something, restore, verify -- against a THROWAWAY compose project with its own volumes, so
# it can be run any time without risking the live stack or anyone's music.
set -euo pipefail
cd "$(dirname "$0")/../docker"

PROJECT="shelf-drill"
VOLUME="${PROJECT}_shelf-data"
# Deliberately inside the repository, not $TMPDIR. On the Mac the VM only shares $HOME, so a
# backup written to /var/folders by a container lands somewhere the host cannot see -- and the
# drill fails claiming the backup is empty, which is a confusing way to learn about mounts.
WORK="$(cd .. && pwd)/.drill-work"
rm -rf "$WORK"; mkdir -p "$WORK"
trap 'rm -rf "$WORK"; docker volume rm -f "$VOLUME" >/dev/null 2>&1 || true' EXIT

step() { printf '\n==> %s\n' "$1"; }
fail() { printf '\nDRILL FAILED: %s\n' "$1" >&2; exit 1; }

step "creating a throwaway data volume"
docker volume create "$VOLUME" >/dev/null

step "seeding it with a database that has something in it"
docker run --rm -v "$VOLUME":/data alpine sh -c '
  mkdir -p /data
  printf "the-good-database" > /data/shelf.db
  printf "art" > /data/art-marker
  printf "this-pis-own-key" > /data/secret.key
' || fail "could not seed the volume"

step "taking a backup, the way the release procedure says to"
docker run --rm -v "$VOLUME":/data -v "$WORK":/backup alpine \
  tar czf /backup/shelf-backup.tgz --exclude=./secret.key -C /data . || fail "backup failed"
[ -s "$WORK/shelf-backup.tgz" ] || fail "backup is empty"
# The NAS password key must never ride in a backup: with it, the backup gives up the password.
if tar tzf "$WORK/shelf-backup.tgz" | grep -q 'secret.key'; then fail "the backup carries secret.key"; fi

step "breaking it, the way a bad upgrade would"
docker run --rm -v "$VOLUME":/data alpine sh -c '
  printf "corrupted-by-a-bad-migration" > /data/shelf.db
  rm -f /data/art-marker
' || fail "could not simulate the breakage"

BROKEN=$(docker run --rm -v "$VOLUME":/data alpine cat /data/shelf.db)
[ "$BROKEN" = "corrupted-by-a-bad-migration" ] || fail "the breakage did not take, so the drill proves nothing"

step "restoring"
docker run --rm -v "$VOLUME":/data -v "$WORK":/backup alpine sh -c '
  find /data -mindepth 1 -maxdepth 1 ! -name secret.key -exec rm -rf {} + && tar xzf /backup/shelf-backup.tgz -C /data
' || fail "restore failed"

step "verifying"
RESTORED=$(docker run --rm -v "$VOLUME":/data alpine cat /data/shelf.db)
[ "$RESTORED" = "the-good-database" ] || fail "the database did not come back: got '$RESTORED'"
docker run --rm -v "$VOLUME":/data alpine test -f /data/art-marker \
  || fail "the art cache did not come back"
KEY=$(docker run --rm -v "$VOLUME":/data alpine cat /data/secret.key)
[ "$KEY" = "this-pis-own-key" ] || fail "a restore on the same Pi lost its own key: got '$KEY'"

step "checking the images are pinned by digest, so a rollback gets the same bytes"
set -a; . ./images.lock.env; set +a
case "$NAVIDROME_IMAGE" in *@sha256:*) ;; *) fail "NAVIDROME_IMAGE is not pinned by digest" ;; esac
case "$NODE_IMAGE" in *@sha256:*) ;; *) fail "NODE_IMAGE is not pinned by digest" ;; esac

step "checking a previous release exists to roll back to"
TAGS=$(git -C .. tag --list 'v*' --sort=-v:refname | head -2 | wc -l | tr -d ' ')
[ "$TAGS" -ge 2 ] || fail "fewer than two release tags: there is nothing to roll back to"

printf '\nDRILL PASSED: backup, break, restore, verify — and the pieces a rollback needs are in place.\n'
