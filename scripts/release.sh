#!/usr/bin/env bash
# Cuts a release: pins every image by digest, checks the tree is clean and the tests pass,
# then tags. Everything it produces is reproducible from the tag alone.
#
#   ./scripts/release.sh v0.3.0-p3
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="${1:-}"
if [ -z "$VERSION" ]; then
  echo "usage: $0 <version>   e.g. $0 v0.3.0-p3" >&2
  exit 2
fi

if ! [[ "$VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.]+)?$ ]]; then
  echo "refusing: '$VERSION' is not a version tag" >&2
  exit 2
fi

if git rev-parse "$VERSION" >/dev/null 2>&1; then
  echo "refusing: $VERSION already exists" >&2
  exit 2
fi

# A release built from a dirty tree cannot be rebuilt from its tag, which makes the tag a lie
# and the rollback a guess.
if [ -n "$(git status --porcelain)" ]; then
  echo "refusing: working tree is dirty. Commit or stash first." >&2
  git status --short >&2
  exit 1
fi

# The release gate (the owner, 2026-10-09): the e2e suite must have passed on the wall itself -- the
# native wall's own GPU, touch and audio -- on THIS build. scripts/e2e-wall.sh leaves a record
# naming the build the Pi was running when a full run passed; tagging anything else would release
# images the wall never ran. "These images" is scripts/image-commit.sh: a docs, script or CI change
# makes the same images under a new label, so it needs no new wall run.
SHA="$(./scripts/image-commit.sh)"
WALL_OK="$HOME/.shelf/release/wall-e2e-${SHA}.ok"
if [ ! -f "$WALL_OK" ]; then
  cat >&2 <<GATE
refusing: no full wall run has passed on these images (${SHA}).
  1. on the Pi, any build of them:      shelf update     (or sha-<commit> of a build since ${SHA})
  2. here (it takes over the wall):     ./scripts/e2e-wall.sh
GATE
  exit 1
fi
echo "==> wall e2e: $(cat "$WALL_OK")"

echo "==> pinning image digests"
./scripts/pin-digests.sh
# The script stamps the file with the time it ran, so compare the pins themselves, not the comment.
if ! git diff --quiet -I '^#' -- docker/images.lock.env; then
  echo "refusing: image digests changed. Review and commit them, then re-run." >&2
  git --no-pager diff docker/images.lock.env >&2
  exit 1
fi
git checkout -- docker/images.lock.env   # same pins: drop the new timestamp, keep the tree clean

echo "==> npm audit"
npm audit --omit=dev

echo "==> typecheck"
npm run --silent typecheck

echo "==> tests"
npm test --silent --workspaces --if-present

echo "==> native wall tests"
command -v cargo >/dev/null || PATH="/opt/homebrew/opt/rustup/bin:$PATH"   # rustup from Homebrew
if command -v cargo >/dev/null; then
  (cd packages/wall-rs && CARGO_HTTP_MULTIPLEXING=false cargo test --locked --quiet)
else
  echo "warning: no cargo here; native wall tests skipped" >&2
fi

echo "==> tagging $VERSION"
git tag -a "$VERSION" -m "Release $VERSION

Images pinned in docker/images.lock.env:
$(grep -v '^#' docker/images.lock.env | sed 's/^/  /')"

cat <<NOTE

Tagged $VERSION.

Not pushed and not deployed -- both are yours to do:
  git push origin main $VERSION     CI builds images labelled $VERSION
  shelf update $VERSION             on the Pi, once that build is done

Rolling back is rehearsed by ./scripts/rollback-drill.sh, which runs against
throwaway volumes and never touches the live stack.
NOTE
