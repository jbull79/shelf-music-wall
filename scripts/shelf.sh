#!/usr/bin/env bash
# Start and stop the Shelf stack on the Pi, cleanly.
#
# The stack is five containers -- navidrome, shelf-mount, shelf-bluetooth, shelf-network and
# shelf-server -- driven by compose.yml + compose.pi.yml, with image digests pinned in
# images.lock.env. This wraps the
# invocation so a person, or a boot service, need not remember the two -f files and the two env
# files each time.
#
#   shelf up            bring the stack up (detached)
#   shelf down          bring it down gracefully
#   shelf restart       down, then up
#   shelf status        show what is running
#   shelf logs [svc]    follow logs -- all services, or one
#   shelf update        install the newest finished release (vX.Y.Z)
#   shelf update <tag>  install that build: v0.3.0, sha-1a2b3c4, or main (the latest build)
#   shelf autoupdate    the overnight update, when Settings turns it on (shelf-autoupdate.timer)
#   shelf update-from-wall   what the wall's "Update now" runs (via shelf-update.path)
#   shelf backups       the library database copies `shelf update` takes, newest first
#   shelf restore <b>   put one back (the server stops for it; what was there is kept too)
#   shelf wall          how the wall (native, packages/wall-rs) is: enabled, running
#   shelf down -p       bring it down, then power the Pi off
#   shelf -p            the same: a clean shutdown, then power off
#
# -p powers off only AFTER the stack is down, so SQLite flushes its WAL and Navidrome closes
# its index rather than being killed underneath the shutdown. That ordering is the entire reason
# to power off through this script instead of running poweroff on a live stack.
#
# It does not rebuild. up uses the images already built and pinned; rebuilding is the deploy
# flow (see docs/RELEASE.md), not something a reboot should do.
set -euo pipefail

# readlink -f, not a bare $0: this is meant to be symlinked onto PATH (/usr/local/bin/shelf),
# and through a symlink $0 is the link's own path -- ../docker from there is nonsense. Resolving
# the link first lands us in the real scripts/ dir wherever the repo lives.
cd "$(dirname "$(readlink -f "$0")")/../docker"
set -a; . ./images.lock.env; [ -f .env ] && . ./.env
# What `shelf update` last deployed. Sourced before every command, so a plain `shelf up` after
# an update brings back the image that was pulled rather than silently reverting to whatever
# was last built on this machine -- which would undo the update without saying so.
[ -f "$HOME/.shelf/deployed.env" ] && . "$HOME/.shelf/deployed.env"
set +a
compose=(docker compose -f compose.yml -f compose.pi.yml)

# Shelf was called Longbox until 2026-10-10: compose project "longbox", volumes longbox_*, .env
# keys LONGBOX_*. Carry a wall from then across, once, before anything starts:
#   - .env: a SHELF_ copy of each LONGBOX_ line (the old lines stay, so a rollback to an older
#     release still finds them; the original is kept as .env.pre-shelf)
#   - the library database/artwork and Navidrome volumes are COPIED to the new names -- the old
#     ones stay as a backup until someone deletes them by hand
#   - the old stack is stopped (same ports)
# The server takes longbox.db as shelf.db itself (db/adoptOldName.ts).
adopt_old_name() {
  if [ -f .env ] && grep -q '^LONGBOX_' .env; then
    local added=0
    while IFS= read -r line; do
      local key="${line%%=*}"; local new="SHELF_${key#LONGBOX_}"
      if ! grep -q "^${new}=" .env; then
        [ "$added" -eq 0 ] && cp -n .env .env.pre-shelf
        printf '%s=%s\n' "$new" "${line#*=}" >> .env
        added=1
      fi
    done < <(grep '^LONGBOX_' .env)
    if [ "$added" -eq 1 ]; then
      echo "shelf: .env -- added SHELF_ names for the LONGBOX_ ones (old lines kept; was .env.pre-shelf)"
      set -a; . ./.env; set +a
    fi
  fi

  docker volume inspect longbox_longbox-data >/dev/null 2>&1 || return 0
  docker volume inspect shelf_shelf-data >/dev/null 2>&1 && return 0
  echo "shelf: moving from the old 'longbox' stack (its volumes stay as a backup)"
  docker compose -p longbox down || true
  local pair from to
  for pair in longbox_longbox-data:shelf-data longbox_navidrome-data:navidrome-data; do
    from="${pair%%:*}"; to="${pair##*:}"
    docker volume inspect "$from" >/dev/null 2>&1 || continue
    docker volume create --label com.docker.compose.project=shelf \
      --label "com.docker.compose.volume=${to}" "shelf_${to}" >/dev/null
    docker run --rm --user 0:0 -v "${from}:/from:ro" -v "shelf_${to}:/to" --entrypoint sh "${SHELF_SERVER_IMAGE:-alpine:3.20}" \
      -c 'cp -a /from/. /to/'
    echo "shelf: copied ${from} -> shelf_${to}"
  done
}
case "${1:-}" in -p|--poweroff|down|stop|status|ps|logs|wall) ;; *) adopt_old_name ;; esac

# The native wall's binary, from the release's shelf-wall image (it holds nothing else), copied onto
# the host where its unit runs it. A build from before the native wall has no such image: say so
# and leave whatever binary is there -- never fail an update over it.
# WALL_CHANGED=1 when the binary on disk is now a different one (only then is the wall restarted).
install_wall() {
  local image="ghcr.io/$1/shelf-music-wall-wall:$2" bin="$HOME/.shelf/bin/wall-rs" c err
  if ! err="$(docker pull -q "$image" 2>&1 >/dev/null)"; then
    echo "shelf: no shelf-wall:$2 ($(printf '%s' "$err" | tail -n 1)); native wall left as it is" >&2
    return 0
  fi
  mkdir -p "$HOME/.shelf/bin"
  c="$(docker create "$image" /wall-rs 2>/dev/null)" || { echo "shelf: could not open ${image}; native wall left as it is" >&2; return 0; }
  if docker cp "$c:/wall-rs" "$bin.new" >/dev/null && chmod 755 "$bin.new"; then
    SHELF_WALL_IMAGE="$image"
    if cmp -s "$bin.new" "$bin"; then
      rm -f "$bin.new"
    else
      mv -f "$bin.new" "$bin" && WALL_CHANGED=1
    fi
  else
    echo "shelf: could not copy the native wall out of ${image}" >&2
    rm -f "$bin.new"
  fi
  docker rm "$c" >/dev/null 2>&1 || true
}

# The newest finished release: a vX.Y.Z tag (no suffix -- v0.2.0-p2 and the like are not finished
# releases), from the repository this script lives in. Empty when there is none or it can't fetch.
latest_release() {
  git -C .. fetch -q --tags origin 2>/dev/null || true
  git -C .. tag -l 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1
}

# Refuse a build that knows less of the database than this wall already has. The server will not
# start against a newer schema (db/migrate.ts), so installing one -- "Update now" taking a dev wall
# on main back to the last release, or a rollback past a migration -- would leave the wall with no
# server until someone restored a snapshot by hand (final review, 2026-10-21: shelf at 030,
# v0.3.0 at 028). Pulls the build's server image to read its migrations; says nothing and lets the
# update go on when either number cannot be read (no server running, an image without the list).
schema_guard() {
  local image="$1" ceiling live
  docker pull -q "$image" >/dev/null 2>&1 || return 0
  ceiling="$(docker run --rm --entrypoint sh "$image" -c 'ls /app/packages/server/dist/db/migrations' 2>/dev/null \
    | sed -n 's/^\([0-9][0-9]*\)_.*\.sql$/\1/p' | sort -n | tail -n 1)"
  live="$("${compose[@]}" exec -T shelf-server node -e '
    const D = require(require.resolve("better-sqlite3", { paths: ["/app"] }));
    const db = new D(process.env.SHELF_DB_PATH || "/data/shelf.db", { readonly: true });
    console.log(db.prepare("SELECT MAX(version) AS v FROM schema_version").get().v);' 2>/dev/null)"
  [[ "$ceiling" =~ ^[0-9]+$ && "$live" =~ ^[0-9]+$ ]] || return 0
  if [ "$((10#$ceiling))" -lt "$((10#$live))" ]; then
    echo "shelf: ${image##*:} knows the database up to version $((10#$ceiling)), and this wall's is at $((10#$live)): its server would not start. Use a newer build (shelf update main)." >&2
    return 1
  fi
}

# The library database's copies (scripts/db-backup.cjs), run with the server image's own node: into
# the running server when there is one, otherwise in a one-off container of the image deployed here,
# so a wall whose server will not start can still be backed up or restored. No image here at all is
# a wall that has never been deployed, so it has no database to back up either.
db_tool() {
  local js=../scripts/db-backup.cjs
  if [ -n "$("${compose[@]}" ps -q --status running shelf-server 2>/dev/null)" ]; then
    "${compose[@]}" exec -T shelf-server node - "$@" < "$js"
  elif docker image inspect "${SHELF_SERVER_IMAGE:-shelf-server:pi}" >/dev/null 2>&1; then
    "${compose[@]}" run --rm --no-deps -T --entrypoint node shelf-server - "$@" < "$js"
  else
    echo "shelf: no server image here yet, so no database to back up"
  fi
}

# The wall on the screen: the native one (packages/wall-rs, shelf-wall-rs.service), the only wall
# since the Chromium kiosk was retired (2026-10-25). `shelf wall` says how it is; the old rust/web
# switch has nothing left to switch between. docs/RUST-WALL.md.
wall_cmd() {
  case "${1:-status}" in
    status)
      local u en
      for u in shelf-wall-rs shelf-kiosk; do
        en="$(systemctl is-enabled "$u" 2>/dev/null)" || true
        { [ -n "$en" ] && [ "$en" != not-found ]; } || en="not installed"
        # The kiosk is only worth a line while its unit is still here to retire.
        [ "$u" = shelf-kiosk ] && [ "$en" = "not installed" ] && continue
        printf '%-14s %s, %s\n' "$u" "$en" "$(systemctl is-active "$u" 2>/dev/null || true)"
        [ "$u" = shelf-kiosk ] && echo "shelf: the Chromium kiosk is retired; scripts/install.sh removes its unit"
      done
      ;;
    rust|web)
      echo "shelf: the native wall is the only wall now (shelf wall status)" >&2
      exit 2
      ;;
    *)
      echo "usage: shelf wall [status]" >&2
      exit 2
      ;;
  esac
}

# A Pi still showing the Chromium kiosk when an update lands: the new server gives Chromium no page
# (the web wall was retired 2026-10-25), so the native wall takes the screen at once -- what
# install.sh step 8c does -- once its binary is here and its unit installed. Otherwise left alone,
# with a word, for install.sh.
move_to_native_wall() {
  [ "$(systemctl is-enabled shelf-kiosk 2>/dev/null)" = enabled ] || return 0
  if [ ! -x "$HOME/.shelf/bin/wall-rs" ] || ! systemctl cat shelf-wall-rs >/dev/null 2>&1; then
    echo "shelf: the Chromium kiosk cannot show this build; run scripts/install.sh to put the native wall on the screen" >&2
    return 0
  fi
  sudo -n systemctl disable --now shelf-kiosk && sudo -n systemctl enable --now shelf-wall-rs \
    && echo "shelf: the native wall is on the screen now (the Chromium kiosk is retired)"
}

# -p may sit anywhere in the arguments; everything else is the command and its own arguments.
poweroff=0
rest=()
for a in "$@"; do
  case "$a" in
    -p|--poweroff) poweroff=1 ;;
    *) rest+=("$a") ;;
  esac
done

# -p on its own is a shutdown: down the stack, then power off.
cmd="${rest[0]:-}"
# Everything here belongs to the wall's own user (~/.shelf, the native wall's binary): never root.
if [ "${EUID:-$(id -u)}" -eq 0 ] && [ "$cmd" = update ]; then
  echo "shelf: run shelf update as the wall's user, not as root (it writes to ~/.shelf)" >&2
  exit 1
fi
if [ "$poweroff" -eq 1 ] && [ -z "$cmd" ]; then cmd="down"; fi
cmd="${cmd:-up}"

# Powering off after anything but a shutdown is a mistake worth catching rather than obeying.
if [ "$poweroff" -eq 1 ] && [ "$cmd" != "down" ] && [ "$cmd" != "stop" ]; then
  echo "shelf: -p powers off after a clean shutdown; it goes only with 'down'." >&2
  exit 2
fi

case "$cmd" in
  up|start)
    "${compose[@]}" up -d
    "${compose[@]}" ps
    ;;
  update)
    # Take a build made somewhere else, rather than compiling here.
    #
    # The Pi used to build its own images: minutes of compiling on the machine that is supposed
    # to be playing music, and a deploy that dies with the connection if it drops. This pulls
    # instead, which is a download.
    #
    # With no tag it installs the newest finished release (vX.Y.Z): what a wall runs, and what
    # "Update now" and the overnight update ask for. A tag may be given -- `shelf update v0.3.0`,
    # `shelf update sha-a1b2c3d`, or `shelf update main` for the latest build of main -- and that
    # is how a dev wall is put on any build, and how a rollback works: 'main' moves with every
    # push, a sha or version never does.
    tag="${rest[1]:-}"
    if [ -z "$tag" ]; then
      tag="$(latest_release)"
      if [ -z "$tag" ]; then
        echo "shelf: no finished release found (vX.Y.Z tags). For the latest build: shelf update main" >&2
        exit 1
      fi
    fi
    # before anything moves: a build whose server could not open this wall's database goes no further
    schema_guard "ghcr.io/${SHELF_GHCR_OWNER:-jbull79}/shelf-music-wall-server:${tag}" || exit 1
    # and a copy of the library database, taken from the build running now: migrations only go
    # forwards, and stars, merges, corrections and pairings all live in that one file. The newest 10
    # are kept (shelf backups); shelf restore puts one back. No copy, no update.
    if [ "${SHELF_SKIP_BACKUP:-0}" != 1 ] && ! db_tool backup "$tag"; then
      echo "shelf: could not back up the database, so nothing was updated. To update without a copy: SHELF_SKIP_BACKUP=1 shelf update ${tag}" >&2
      exit 1
    fi
    # A release brings its own compose files and pinned base images: put the checkout on its tag,
    # so they match the images. Only a checkout without local edits is moved (untracked files are
    # fine) -- a dev wall with local changes
    # keeps them, and is told. (Safe while this script runs: bash has read the whole case already.)
    if [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+ ]]; then
      if [ -z "$(git -C .. status --porcelain --untracked-files=no 2>/dev/null)" ]; then
        git -C .. fetch -q --tags origin 2>/dev/null || true
        if git -C .. checkout -q "$tag" 2>/dev/null; then
          set -a; . ./images.lock.env; set +a
        else
          echo "shelf: could not check out ${tag}; using the compose files already here" >&2
        fi
      else
        echo "shelf: local changes in $(cd .. && pwd); compose files left as they are for ${tag}" >&2
      fi
    fi
    owner="${SHELF_GHCR_OWNER:-jbull79}"
    export SHELF_SERVER_IMAGE="ghcr.io/${owner}/shelf-music-wall-server:${tag}"
    export SHELF_MOUNT_IMAGE="ghcr.io/${owner}/shelf-music-wall-mount:${tag}"
    export SHELF_BLUETOOTH_IMAGE="ghcr.io/${owner}/shelf-music-wall-bluetooth:${tag}"
    export SHELF_NETWORK_IMAGE="ghcr.io/${owner}/shelf-music-wall-network:${tag}"

    echo "shelf: pulling ${tag}"
    pull_failed() {
      echo "shelf: pull failed. If this is a private registry, log in first:" >&2
      echo "  docker login ghcr.io -u <your-github-username>" >&2
      exit 1
    }
    "${compose[@]}" pull shelf-server shelf-mount || pull_failed
    # The Bluetooth helper has no image before the commit that added it, so rolling back to an
    # older sha finds no shelf-bluetooth tag. That container is independent of the server's
    # version: take main's rather than refuse the rollback. Server and mount stay exact.
    bt_fallback=""
    if ! "${compose[@]}" pull shelf-bluetooth; then
      [ "${tag}" = "main" ] && pull_failed
      echo "shelf: no shelf-bluetooth:${tag}; using shelf-bluetooth:main" >&2
      export SHELF_BLUETOOTH_IMAGE="ghcr.io/${owner}/shelf-music-wall-bluetooth:main"
      bt_fallback="main"
      "${compose[@]}" pull shelf-bluetooth || pull_failed
    fi
    # The network helper, the same way: an older sha has no shelf-network, and main's serves it.
    net_fallback=""
    if ! "${compose[@]}" pull shelf-network; then
      [ "${tag}" = "main" ] && pull_failed
      echo "shelf: no shelf-network:${tag}; using shelf-network:main" >&2
      export SHELF_NETWORK_IMAGE="ghcr.io/${owner}/shelf-music-wall-network:main"
      net_fallback="main"
      "${compose[@]}" pull shelf-network || pull_failed
    fi

    # The native wall's binary is put in place once the server is up on the same build (below).
    SHELF_WALL_IMAGE="${SHELF_WALL_IMAGE:-}"
    WALL_CHANGED=0

    # Recorded so `shelf status` can say what is actually running, and so the exact build can
    # be named again later. A tag is a moving target; a digest is not.
    mkdir -p "$HOME/.shelf"
    {
      echo "# Written by 'shelf update' on $(date -Iseconds)"
      echo "SHELF_SERVER_IMAGE=${SHELF_SERVER_IMAGE}"
      echo "SHELF_MOUNT_IMAGE=${SHELF_MOUNT_IMAGE}"
      echo "SHELF_BLUETOOTH_IMAGE=${SHELF_BLUETOOTH_IMAGE}"
      echo "SHELF_NETWORK_IMAGE=${SHELF_NETWORK_IMAGE}"
      [ -z "${SHELF_WALL_IMAGE}" ] || echo "SHELF_WALL_IMAGE=${SHELF_WALL_IMAGE}"
      [ -n "${bt_fallback}" ] && echo "# shelf-bluetooth:${tag} did not exist; fell back to :${bt_fallback}"
      [ -n "${net_fallback}" ] && echo "# shelf-network:${tag} did not exist; fell back to :${net_fallback}"
      docker image inspect "${SHELF_SERVER_IMAGE}" --format 'SHELF_SERVER_DIGEST={{index .RepoDigests 0}}' 2>/dev/null || true
    } > "$HOME/.shelf/deployed.env"

    "${compose[@]}" up -d
    "${compose[@]}" ps
    install_wall "$owner" "$tag"
    if command -v systemctl >/dev/null && ! move_to_native_wall; then echo "shelf: could not put the native wall on the screen; run scripts/install.sh" >&2; fi
    if [ -n "${SHELF_WALL_IMAGE}" ]; then
      sed -i '/^SHELF_WALL_IMAGE=/d' "$HOME/.shelf/deployed.env" && echo "SHELF_WALL_IMAGE=${SHELF_WALL_IMAGE}" >> "$HOME/.shelf/deployed.env"
    fi
    # The native wall, if it is the one on the screen and its binary changed, starts on the new one.
    if [ "$WALL_CHANGED" = 1 ] && command -v systemctl >/dev/null && systemctl cat shelf-wall-rs >/dev/null 2>&1; then
      sudo -n systemctl try-restart shelf-wall-rs || true
    fi
    # Settings -> Network needs its host side (polkit, the Tailscale operator, the cable dispatcher),
    # which an update cannot put in place: say so rather than let the fold refuse things unexplained.
    if [ -d /etc/NetworkManager ] && [ ! -e /etc/NetworkManager/dispatcher.d/90-shelf-wifi-follow-cable ]; then
      echo "shelf: Settings -> Network needs its host side; run scripts/install.sh once" >&2
    fi
    echo "shelf: running ${tag}"
    ;;
  wall)
    wall_cmd "${rest[1]:-status}"
    ;;
  autoupdate)
    # The overnight update (shelf-autoupdate.timer, every half hour). It acts only when the wall's
    # Settings -> Updates says so: "Update automatically" on, within half an hour of the chosen
    # time (default 04:30), nothing playing, and a finished release newer than the one running.
    # Its last word goes to /run/shelf/autoupdate.status for Settings to show in the morning.
    status_file=/run/shelf/autoupdate.status
    say() { printf '{"state":"%s","at":"%s","detail":"%s"}\n' "$1" "$(date -Iseconds)" "$2" > "${status_file}.tmp" \
              && mv "${status_file}.tmp" "$status_file"; }
    shelf_json="$(curl -fsS --max-time 5 http://127.0.0.1:8080/api/shelf 2>/dev/null || true)"
    [ -n "$shelf_json" ] || exit 0                                  # the wall is not up: nothing to do
    grep -q '"autoUpdate":"on"' <<<"$shelf_json" || exit 0
    at="$(sed -n 's/.*"autoUpdateAt":"\([0-9][0-9]:[0-9][0-9]\)".*/\1/p' <<<"$shelf_json")"; at="${at:-04:30}"
    now_m=$(( 10#$(date +%H) * 60 + 10#$(date +%M) )); at_m=$(( 10#${at%:*} * 60 + 10#${at#*:} ))
    [ $(( (now_m - at_m + 1440) % 1440 )) -lt 30 ] || exit 0
    if curl -fsS --max-time 5 http://127.0.0.1:8080/api/player 2>/dev/null | grep -q '"status":"playing"'; then
      say skipped "music was playing"; exit 0
    fi
    latest="$(latest_release)"
    if [ -z "$latest" ]; then say failed "no release found"; exit 1; fi
    if [ "${SHELF_SERVER_IMAGE##*:}" = "$latest" ]; then say current "$latest"; exit 0; fi
    if out="$("$(readlink -f "$0")" update "$latest" 2>&1)"; then
      say updated "$latest"
    else
      say failed "$(printf '%s' "$out" | tail -n 1 | tr -d '"\\' | cut -c1-160)"; exit 1
    fi
    ;;
  update-from-wall)
    # The wall's Settings -> Updates -> "Update now". The server (unprivileged, in a container)
    # cannot update itself, so it drops /run/shelf/update.request; shelf-update.path runs this.
    # It reports back through /run/shelf/update.status, which the server reads, so the button can
    # say "already up to date" or "failed" instead of waiting forever for a restart that will
    # never come. Recursing into `shelf update` keeps one way of deploying.
    run_dir=/run/shelf
    status_file="${run_dir}/update.status"
    rm -f "${run_dir}/update.request"
    say() { printf '{"state":"%s","at":"%s","detail":"%s"}\n' "$1" "$(date -Iseconds)" "$2" > "${status_file}.tmp" \
              && mv "${status_file}.tmp" "$status_file"; }
    running_image() { docker inspect -f '{{.Image}}' shelf-shelf-server-1 2>/dev/null || true; }
    say running ""
    before="$(running_image)"
    if ! out="$("$(readlink -f "$0")" update 2>&1)"; then
      say failed "$(printf '%s' "$out" | tail -n 1 | tr -d '"\\' | cut -c1-160)"
      exit 1
    fi
    if [ "$(running_image)" = "$before" ]; then say current ""; else say updated ""; fi
    ;;
  backups)
    db_tool list
    ;;
  restore)
    # Undoing an update: restore the copy taken before it, then `shelf update <the build before>`
    # (in that order -- the older build refuses a database newer than it knows).
    name="${rest[1]:-}"
    if [ -z "$name" ]; then
      echo "usage: shelf restore <backup>. These are kept, newest first:" >&2
      db_tool list >&2
      exit 2
    fi
    "${compose[@]}" stop shelf-server
    db_tool restore "$name" || { "${compose[@]}" up -d; exit 1; }
    "${compose[@]}" up -d
    ;;
  down|stop)
    "${compose[@]}" down
    if [ "$poweroff" -eq 1 ]; then
      echo "shelf: stack down. Powering off."
      sudo systemctl poweroff
    fi
    ;;
  restart)
    "${compose[@]}" down
    "${compose[@]}" up -d
    "${compose[@]}" ps
    ;;
  status|ps)
    "${compose[@]}" ps
    ;;
  logs)
    if [ -n "${rest[1]:-}" ]; then "${compose[@]}" logs -f "${rest[1]}"; else "${compose[@]}" logs -f; fi
    ;;
  *)
    cat >&2 <<'USAGE'
usage: shelf {up|down|restart|status|logs [service]} [-p]
  up        bring the stack up (detached)
  update    pull a build from the registry and restart (update <tag> for an exact one)
  update-from-wall  the wall's "Update now": update, reporting to /run/shelf/update.status
  backups   the database copies taken before each update, newest first
  restore   restore <backup>: put one back (the server stops for it)
  wall      how the wall is (the native one, the only wall)
  down      bring it down gracefully
  restart   down, then up
  status    show what is running
  logs      follow logs, all services or one named
  -p        after 'down', power the Pi off cleanly (the stack flushes first)
USAGE
    exit 2
    ;;
esac
