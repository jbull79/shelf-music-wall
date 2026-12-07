#!/usr/bin/env bash
# The commit whose images a build really is: the newest commit on main's first-parent line, at or
# before REF, that changed anything the images are made from (packages/Dockerfiles COPY these, plus
# the pinned base images). A docs, script or CI change builds byte-for-byte the same images under a
# new sha label, so two such builds are one build as far as testing goes. scripts/e2e-wall.sh files
# its pass under this, and scripts/release.sh asks for it, so they always agree.
#
#   scripts/image-commit.sh [REF]     (default HEAD)
set -euo pipefail
cd "$(dirname "$0")/.."
# Tests are left out: the images run the built code, and a test-only change builds the same images.
# (The e2e lives in e2e/, outside packages/.) The native wall is in: it is the wall, and its image is
# what scripts/e2e-wall.sh runs.
git log -1 --first-parent --format=%h "${1:-HEAD}" -- \
  packages package.json package-lock.json tsconfig.base.json docker/images.lock.env \
  ':(exclude,glob)packages/**/*.test.ts' ':(exclude,glob)packages/**/*.test.tsx' \
  ':(exclude)packages/wall-rs/tests' ':(exclude)packages/wall-rs/target'
