#!/usr/bin/env bash
# Build the Pi's images and push them to GHCR.
#
# The Pi used to compile these itself, which took minutes, loaded the machine that is meant to
# be playing music, and twice in one evening left a deploy half-finished when the connection
# dropped. This moves the work to a machine that is good at it: an Apple Silicon Mac is arm64,
# the same architecture as the Pi, so it builds natively with no emulation at all.
#
#   ./scripts/publish.sh              build and push from the current commit
#   ./scripts/publish.sh --dry-run    build only, push nothing
#
# The Pi then pulls (see `shelf update`), which is a download rather than a compile.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."

OWNER="${SHELF_GHCR_OWNER:-jbull79}"
REGISTRY="ghcr.io/${OWNER}"
PLATFORM="linux/arm64"

dry=0
[ "${1:-}" = "--dry-run" ] && dry=1

# The commit is the version. A tag that cannot be traced back to a commit is a tag that cannot
# be rolled back to one, which is the whole reason release.sh refuses a dirty tree.
SHA="$(git rev-parse --short HEAD)"
# A release (CI building a pushed v* tag, or SHELF_RELEASE_TAG by hand): the images are labelled
# with the version as well as the sha, and `main` is left where it is -- a tag can name an older
# commit, and `shelf update` with no tag must keep meaning "the latest main".
RELEASE="${SHELF_RELEASE_TAG:-}"
if [ -n "$RELEASE" ] && ! [[ "$RELEASE" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.]+)?$ ]]; then
  echo "refusing: SHELF_RELEASE_TAG '$RELEASE' is not a version tag" >&2
  exit 2
fi
if [ -n "$RELEASE" ]; then LABELS=("$RELEASE" "sha-${SHA}"); else LABELS=(main "sha-${SHA}"); fi
if [ -n "$(git status --porcelain)" ]; then
  echo "warning: working tree is dirty — the images will not match ${SHA} exactly" >&2
fi

set -a; . ./docker/images.lock.env; set +a

if ! docker info >/dev/null 2>&1; then
  echo "refusing: no Docker daemon. On a Mac with colima: colima start" >&2
  exit 1
fi

# The host must already be arm64, and this checks rather than assumes.
#
# The entire reason this runs here is that an Apple Silicon Mac is the same architecture as the
# Pi, so the build is native. On an x86 machine the same command still works but every layer
# runs under QEMU, and compiling better-sqlite3 that way takes long enough that somebody would
# reasonably think it had hung. Better to say so than to let them find out.
HOST_ARCH="$(docker version --format '{{.Server.Arch}}' 2>/dev/null || echo unknown)"
if [ "$HOST_ARCH" != "arm64" ] && [ "$HOST_ARCH" != "aarch64" ]; then
  echo "warning: this machine is ${HOST_ARCH}; building arm64 here runs under emulation and" >&2
  echo "         will be slow. An Apple Silicon Mac or the Pi itself builds natively." >&2
fi

# Deliberately the plain builder, not a buildx docker-container one.
#
# A container-driver builder was tried first and could not reach the registry at all from
# inside colima's VM -- every build died on "failed to fetch anonymous token ... i/o timeout"
# while the daemon beside it pulled happily. None of what it offers is needed here anyway:
# the host is already arm64, so there is no cross-platform work to do, and a native build plus
# a push is both simpler and one moving part fewer.
build() {
  local name="$1" dockerfile="$2"
  local image="${REGISTRY}/shelf-music-wall-${name}"
  echo "==> ${image}"

  local tags=() label
  for label in "${LABELS[@]}"; do tags+=(-t "${image}:${label}"); done
  docker build --platform "$PLATFORM" \
    --build-arg "NODE_IMAGE=${NODE_IMAGE}" \
    --build-arg "RUST_IMAGE=${RUST_IMAGE}" \
    --build-arg "SHELF_VERSION=${SHA}" \
    --label "org.opencontainers.image.source=https://github.com/${OWNER}/shelf-music-wall" \
    -f "$dockerfile" \
    "${tags[@]}" \
    .

  if [ "$dry" -eq 1 ]; then
    echo "    built ${image}:sha-${SHA} (not pushed)"
    return
  fi
  for label in "${LABELS[@]}"; do docker push "${image}:${label}"; done
}

build server packages/server/Dockerfile
build mount packages/mount/Dockerfile
build bluetooth packages/bluetooth/Dockerfile
build network packages/network/Dockerfile
# The native wall: an image holding only its binary, which `shelf update` copies onto the host.
build wall packages/wall-rs/Dockerfile

if [ "$dry" -eq 1 ]; then
  echo "dry run: built, pushed nothing."
  exit 0
fi

cat <<NOTE

Pushed, labelled ${LABELS[*]}.

On the Pi:
  shelf update ${LABELS[0]}   pull and restart on this build

The sha tag is what makes a rollback possible: 'main' moves, a sha does not.
NOTE
