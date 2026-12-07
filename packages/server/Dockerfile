# syntax=docker/dockerfile:1
ARG NODE_IMAGE
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/server/package.json packages/server/
# better-sqlite3 has no prebuilt binary for this platform/Node combination and compiles
# via node-gyp on install. No purge here: this stage is discarded wholesale, only its
# dist/ output is copied forward, so the toolchain never reaches the final image anyway.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && npm ci --workspace @shelf/server --include-workspace-root
COPY packages/server packages/server
RUN npm --workspace @shelf/server run build
COPY packages/remote/package.json packages/remote/
# npm ci resets node_modules to match the workspaces named on the command line, so scoping
# this to @shelf/remote alone would prune the server's already-installed deps (sharp,
# better-sqlite3, ...) from the previous npm ci above. Naming both keeps them.
RUN npm ci --workspace @shelf/server --workspace @shelf/remote --include-workspace-root
COPY packages/remote packages/remote
RUN npm --workspace @shelf/remote run build

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
# The git commit this image was built from, passed by scripts/publish.sh. Surfaced at
# /api/version and shown in Settings so what is running is legible without guessing. Late in the
# stage on purpose -- it changes every build, and placing it here keeps every layer above it
# cached so a version bump alone does not trigger a full rebuild.
ARG SHELF_VERSION=dev
ENV SHELF_VERSION=$SHELF_VERSION
COPY package.json package-lock.json ./
COPY packages/server/package.json packages/server/
# Same native-compile requirement as the build stage above, for the production install.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && npm ci --workspace @shelf/server --include-workspace-root --omit=dev \
 && npm cache clean --force \
 && apt-get purge -y --auto-remove python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/packages/server/dist packages/server/dist
# The phone remote, served by the companion surface. The wall is native (packages/wall-rs).
COPY --from=build /app/packages/remote/dist packages/remote/dist
# The local sink: mpv decodes and plays to a named PipeWire output; pactl lists outputs and parec
# reads an output's monitor for the meters. Both reach the host's PipeWire through its
# PulseAudio-compatible socket, mounted at /run/pulse (compose.pi.yml).
RUN apt-get update \
 && apt-get install -y --no-install-recommends mpv pulseaudio-utils \
 && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /data/art && chown -R node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=4 \
  CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "packages/server/dist/main.js"]
