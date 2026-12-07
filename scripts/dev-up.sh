#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../docker"
set -a; . ./images.lock.env; [ -f .env ] && . ./.env; set +a
# The default has to be an array: "${@:-up --build -d}" expands to a single argument when
# there are none, and docker sees one unknown command called "up --build -d".
args=("$@")
if [ ${#args[@]} -eq 0 ]; then args=(up --build -d); fi
exec docker compose -f compose.yml -f compose.dev.yml "${args[@]}"
