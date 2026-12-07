# Building and deploying Shelf

The one-page version, for picking this up after time away. Fuller from-scratch
provisioning is in [docs/PI-SETUP.md](docs/PI-SETUP.md); this is the day-to-day loop.

## The mental model

Three machines, one direction of travel:

```
   YOUR MAC (M4 Pro, arm64)          GitHub / GHCR              THE PI (arm64)
   ────────────────────────         ──────────────             ──────────────
   edit code
      │
      │  git push  ───────────────►  main branch
      │                                  │ triggers images.yml
      │                                  │ (runs ON your Mac's runner)
      │                                  ▼
      │                          build arm64 images
      │                                  │ push
      │                                  ▼
      │                          ghcr.io/jbull79/shelf-server
      │                          ghcr.io/jbull79/shelf-mount
      │                                  │
      │                                  │   shelf update  ──►  pull + restart
      └── ./scripts/publish.sh ─────────┘   (you run this on the Pi)
          (does the same by hand)
```

The Pi **never compiles**. It downloads pre-built images. That is the whole point —
compiling on the Pi took minutes, loaded the machine that plays music, and twice
died with the connection mid-build.

The Mac is the builder because it is arm64, the same as the Pi, so it builds
**natively with no emulation**. GitHub's free arm64 runners are public-repo only, and
this repo is private, so we run the build on a self-hosted runner: the Mac itself.

## Everyday loop

On the Mac, after making and committing a change:

```bash
./scripts/publish.sh          # build both images, push to GHCR (native arm64, seconds)
```

Then on the Pi:

```bash
shelf update                  # pull :main and restart
shelf update sha-<7hex>       # or pull one exact build (rollback: main moves, a sha never does)
```

That is the entire loop. `publish.sh --dry-run` builds without pushing, to check it compiles.

### Or from the wall itself

Settings → Maintenance → **Updates → Update now** does the Pi half without an ssh session: the
server drops `/run/shelf/update.request`, the host's `shelf-update.path` runs
`shelf update-from-wall`, and the button reports "Already up to date", "Updated" or why it failed.
Installed by `install.sh` (step 9); the wall restarts to the new build and reloads itself.

### Or let a push do it

If the runner is running (see below), `git push` to `main` builds and pushes on its own via
`.github/workflows/images.yml`. You still run `shelf update` on the Pi — deploying is never
automatic, so a build reaching the registry is never the same event as the wall changing
under someone's nose. (An opt-in nightly `shelf update` timer exists but ships disabled —
`scripts/shelf-autoupdate.{timer,service}`.)

## The runner (needed only for push-triggered builds)

Lives in `~/actions-runner` on the Mac (not in this repo). Registered as **M4-Pro** with labels
`self-hosted,macOS,ARM64` — which `images.yml` targets, so they must match.

```bash
cd ~/actions-runner && ./run.sh              # foreground; stops when the terminal closes
cd ~/actions-runner && ./svc.sh install && ./svc.sh start   # or as a permanent service
```

**Prefer the service.** `run.sh` dies with its terminal, so the runner drifts offline and pushes
pile up queued with nobody to build them (that is the usual cause of a build "stuck" for hours).
`svc.sh install && svc.sh start` registers a per-user LaunchAgent that comes back on login — no sudo.
Check registration from anywhere: `gh api repos/jbull79/shelf/actions/runners --jq '.runners[]|{name,status,busy}'` — want `status:"online"`.

Two things must also be true when a build fires, or the job fails/queues rather than hanging:
- **colima must be running** (`colima start`) — that is the Docker daemon the build uses.
- The **Mac must be awake**. Asleep → the job queues until it wakes, which is correct behaviour.

`publish.sh` by hand does not need the runner — only push-triggered builds do.

**A job stuck `queued` while the runner shows `online` and idle:** the push happened *before* the
runner was up, and GitHub does not always back-fill an already-queued job to a runner that appears
afterwards. Re-dispatch so it targets the live runner — `gh workflow run images.yml --ref main` (or
cancel with `gh run cancel <id>` and push again). Starting the runner does **not** retro-claim the
old job.

## Building without the runner or registry

Two escape hatches when a `git push` can't build (runner offline, GHCR unreachable) but you still
need the change out:

**1. Build by hand on the Mac (the right one).** Same native arm64 build the runner would do, no
runner needed:

```bash
./scripts/publish.sh              # build both images + push to GHCR
./scripts/publish.sh --dry-run    # build only, prove it compiles, push nothing
```

Then `shelf update` on the Pi as usual. This keeps the Pi on registry images.

**2. Build on the Pi itself (last resort).** Only when the Mac and GHCR are both out of reach and
the wall needs the fix now. This is the thing the whole setup exists to avoid — it loads the machine
that is playing music and is slow on a Pi 4 — so it is a deliberate exception, not a habit:

```bash
ssh <pi> 'cd ~/shelf && git pull --ff-only && cd docker && \
  set -a; . ./images.lock.env; . ./.env; set +a; \
  docker compose -f compose.yml -f compose.pi.yml build shelf-server && \
  docker compose -f compose.yml -f compose.pi.yml up -d --force-recreate shelf-server'
```

This builds and runs `shelf-server:pi` — a **local** image tag, not in any registry. It does not
touch `~/.shelf/deployed.env`, so the box now runs a build that `shelf status` still reports by the
old pinned name. Get back onto the sanctioned registry image as soon as CI is healthy: a plain
`shelf update` pulls `:main` and overwrites the local build.

### Don't `docker compose pull` the server by hand

`SHELF_SERVER_IMAGE` is set nowhere in `.env`/`images.lock.env`; it is exported only by `shelf
update` (and `publish.sh` uses its own name). So a bare `docker compose ... pull shelf-server`
resolves the compose default `shelf-server:pi` and dies with:

```
shelf-server:pi  pull access denied for shelf-server, repository does not exist
```

That image is **build-only** and never in a registry. Pull with `shelf update` (registry) or build
it with the escape hatches above — never `docker compose pull` it directly.

## Credentials (one-time, per machine)

Both machines pull/push from a **private** registry, so Docker must be logged in:

```bash
docker login ghcr.io -u jbull79      # paste a classic PAT (not fine-grained) at the password prompt
```

- **Mac** (pushes): PAT scope `write:packages` (includes read).
- **Pi** (only pulls): PAT scope `read:packages` — a narrower token, because a wall-mounted
  appliance should not hold a credential that can push code or images.

Make classic PATs at https://github.com/settings/tokens/new. Stored in `~/.docker/config.json`;
survives reboots, so it is a one-time job.

## What lives where

| | |
|---|---|
| `scripts/publish.sh` | build + push the two Pi images (native arm64 on the Mac) |
| `scripts/shelf.sh` → `shelf` on the Pi | `up` / `down` / `restart` / `status` / `logs` / `update` / `-p` |
| `scripts/install.sh` | provision a blank Pi; `--check` reports without changing anything |
| `.github/workflows/images.yml` | the push-triggered build, on the self-hosted Mac runner |
| `docker/compose.yml` + `compose.pi.yml` | the stack; Pi image names come from `SHELF_*_IMAGE` env |
| `docker/images.lock.env` | base image digests, pinned |
| `~/.shelf/deployed.env` (on the Pi) | what `shelf update` last pulled — read by every `shelf up` |

## After a reboot: the wall looks empty for ~4 minutes — this is expected

A power cycle (including a PoE cable swap) restarts Navidrome, which does a **full library
rescan** — about 3–4 minutes on this collection. **While it scans, its API returns zero
albums and the wall can look empty.** Our catalog is the system of record and is never wiped
during this — a guard refuses to mark everything missing when the index reports zero
("declined ... refusing mass deletion" in the log) — but the wall can still look bare until the
scan finishes.

**So after a restart: wait ~4 minutes before concluding anything is wrong.** A manual rescan
does not shortcut this — it restarts the same 4-minute scan. Confirm the scan finished with:

```bash
docker logs shelf-navidrome-1 2>&1 | grep -i "Finished scanning" | tail -1
```

Then the shelf repopulates on its own within a sync cycle.

## Quick health checks

```bash
curl -s http://<pi>:8080/api/ready                         # {"ready":true} once warmed up
curl -s "http://<pi>:8080/api/shelf?kind=albums" | head    # albums actually served
# Settings → "How the wall is doing" shows CPU/memory/temp/disk over time, and — crucially —
# per-interface network link drops, which is how a failing (PoE) cable is told from overheating.
```

The Pi may hold two addresses (wired **and** wireless). Reach it by IP if `shelf.local`
does not resolve — mDNS gets flaky while a link is unstable.
