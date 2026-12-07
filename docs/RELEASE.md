# Releasing, deploying, and getting back

Shelf holds someone's music collection and runs on a wall. Both mean the same thing: an
upgrade that goes wrong has to be undoable in minutes, by someone who is not enjoying
themselves. That is what this file is for.

Everything here is rehearsed by `./scripts/rollback-drill.sh`, which runs against throwaway
volumes and never touches the live stack. **A backup nobody has restored is a rumour.** Run it
whenever any of this changes.

## Cutting a release

**1. The build is the wall's first.** Every push to main builds images (`.github/workflows/images.yml`)
labelled `main` and `sha-<commit>`. Put the build to be released on the dev wall:

```bash
shelf update sha-<commit>        # on the Pi
```

**2. The e2e suite on the wall itself** (the owner, 2026-10-09). Before a release the native wall's specs
run against the Pi's own wall through its test port -- its GPU, screen and touch -- with playback
through the Pi's own audio into a silent output:

```bash
./scripts/e2e-wall.sh
```

It takes over the wall for the run (ask whoever is at it), and needs the wall's test port (9223),
which only a dev wall has open. A full run that passes leaves a record naming the build the wall was
running (`~/.shelf/release/wall-e2e-<images>.ok`); naming specs or filtering tests makes a run
partial, and a partial run does not count (output options like `--reporter` are fine).

**3. Tag it:**

```bash
./scripts/release.sh v0.3.0
```

It refuses rather than guesses. No passing wall run for this build, a dirty tree, image digests
that have moved since they were last committed, a failing test, an audit finding, or a tag that
already exists all stop it -- because a release nobody tested on the wall, or built from a tree
nobody can reconstruct, makes the tag a lie and the rollback a guess. "This build" means these
images: `scripts/image-commit.sh` names the newest commit that changed anything they are made from
(`packages/`, the root package files, the pinned base images). A docs, script or CI change after
it makes the same images under a new label, so it needs no new wall run.

It does not push and does not deploy. Both are deliberate.

**4. Publish and deploy:**

```bash
git push origin main v0.3.0      # CI builds images labelled v0.3.0 (main is left alone)
shelf update v0.3.0              # on the Pi, once that build is done
```

## What makes a release reproducible

**Images are pinned by digest, never by tag.** `docker/images.lock.env` holds
`deluan/navidrome@sha256:…`, not `deluan/navidrome:latest`. A tag can be moved under you;
a digest cannot. Rolling back to a release therefore gets the same bytes it was built from,
which is the whole point of rolling back.

Upgrading an image is a deliberate act: `./scripts/pin-digests.sh`, then read the diff, then
commit it. Never automatic.

## Deploying to the Pi

Always through the `shelf` command on the Pi, never raw `docker compose`:

```bash
shelf update             # the latest main
shelf update v0.3.0      # a release
shelf update sha-1a2b3c4 # exactly one build
```

It pulls the images CI built (the Pi never compiles), records what it deployed in
`~/.shelf/deployed.env` so a later `shelf up` brings back the same build, and restarts the stack.
A raw `docker compose up` would fall back to stale local image tags without saying so.

`compose.pi.yml` is the Pi's alone. It adds the privileged mount sidecar, the NVMe library
mount and the mount propagation, and closes Navidrome's published port so the LAN reaches it
only through Shelf. It is not used on the development Mac, and the file explains why.

## Backing up

Everything worth keeping is in one Docker volume: the catalogue, stars, playlists, merge and
relink decisions, and the art cache.

```bash
docker run --rm -v shelf_shelf-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/shelf-backup.tgz --exclude=./secret.key -C /data .
```

**The key stays out of backups (decided with the owner 2026-09-27).** `secret.key` unlocks the NAS
password stored in the database; with both, anyone holding the backup could read the password.
Without the key a backup is harmless to lose. The cost: restored onto a *different* machine (or
after the key is gone), the NAS shows offline with "stored password could not be read" and the
password is typed once in Settings. A restore onto the same Pi keeps that Pi's key (below), so it
just works.

On the Mac, write the backup somewhere under `$HOME` — the VM shares nothing else, and a
backup written elsewhere silently lands where the host cannot see it.

**The database also copies itself.** Every migration that will change anything takes a
`VACUUM INTO` copy first, and so does every `shelf update` before it moves anything. Both land in
`/data/backups` in the server's volume, named `shelf-<time>-before-schema-029.db` (a migration)
or `shelf-<time>-before-main.db` (an update), and only the newest 10 are kept -- pruned on every
start and after every copy. `shelf backups` lists them; `shelf restore <name>` puts one back
(it stops the server, keeps what was there as another copy, drops the stale `-wal`/`-shm`).
Copies from before 2026-10-25, `shelf.db.pre-NNN` beside the live file, are moved in on the
next start.

## Rolling back

```bash
# 1. Stop.
cd docker && docker compose -f compose.yml -f compose.pi.yml down

# 2. Restore the data -- everything but this Pi's own key, which the backup does not carry.
docker run --rm -v shelf_shelf-data:/data -v "$PWD":/backup alpine \
  sh -c 'find /data -mindepth 1 -maxdepth 1 ! -name secret.key -exec rm -rf {} + && tar xzf /backup/shelf-backup.tgz -C /data'

# 3. Go back to the release that worked, digests and all.
git checkout v0.2.0-p2

# 4. Start it.
docker compose -f compose.yml -f compose.pi.yml up -d --build
```

For a bad migration or a bad update, step 2 can be one of those copies instead:

```bash
shelf backups
shelf restore shelf-20261025T153511549Z-before-schema-033.db
```

`shelf restore` deletes the `-wal` and `-shm` with it. SQLite finds them by name, and a WAL left
beside a restored database is a WAL describing a different database.

**`shelf update` will not go backwards past a migration by itself.** Before it moves anything it
reads the new build's highest migration and the live database's version, and refuses a build that
knows less: that server would not start against the newer schema. This is what stops "Update now"
on a wall running `main` from installing the last release over a database `main` has already
moved on. To roll back across a migration on purpose, put the database back first -- stop the
stack, restore the copy taken before the first migration the older build does not know (v0.3.0
knows up to 028, so the `before-schema-029` one, as above), then `shelf update v0.3.0`. Everything changed since
that snapshot is lost; that is the price of going back. `scripts/shelf-update-guard.test.sh`
proves the guard.

## What a rollback does not undo

Worth knowing before you need it.

**Navidrome's own index** lives in its own volume and is not restored by any of the above. It
does not need to be: it rebuilds by scanning, and nothing a person authored lives there.

**The art cache** is restored with the data volume, but it also rebuilds itself. If it is
missing or stale the next sync fills it in.

**Rolling back across the rename to Shelf (2026-10-10).** Releases before it ran as the compose
project `longbox`, on volumes `longbox_longbox-data` and `longbox_navidrome-data`. The first
`shelf update` after the rename copied those to `shelf_shelf-data` and `shelf_navidrome-data` and
left the originals as a backup. A rollback to an older release starts the old project on those old
volumes -- the library as it was on the day of the rename, not as it is now. To roll back across
it, restore a recent backup into `longbox_longbox-data` first (the restore above, with the old
volume name). Its `.env` still works: the `LONGBOX_` lines were kept beside the new `SHELF_` ones.

**Your music is never touched by any of this.** Shares are mounted read-only and Shelf never
writes to the library. That is a property of how it mounts, not a habit it keeps.

## Upgrading a dependency

1. `./scripts/pin-digests.sh` for images, or `npm update <package>` for code.
2. Read the diff. Do not skip this.
3. `npm audit --omit=dev` must find nothing.
4. Full tests, then `./scripts/rollback-drill.sh`.
5. Cut a release. If it goes wrong on the Pi, the section above is the way back and it has
   been rehearsed.

## The NAS password key

`/data/secret.key` (0600, made on first use) encrypts the NAS password so a share reconnects
after a reboot. The real guarantee that a leaked password is survivable is the NAS account being
**read-only** (set on the NAS itself, confirmed 2026-09-06); the encryption protects a copied
database, nothing more. Decided with the owner 2026-09-27:

- **Backups leave the key out** (above).
- **No automatic rotation.** If the NAS password changes, type the new one in Settings -> where the
  music lives. If the key may have leaked: change the password on the NAS, delete `secret.key`
  from the data volume, restart (a fresh key is made), and type the new password in Settings.
