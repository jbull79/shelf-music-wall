# syntax=docker/dockerfile:1
ARG NODE_IMAGE
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/mount/package.json packages/mount/
# No native modules here: the sidecar is argument building, validation and a spawn. That is
# deliberate -- the one container with CAP_SYS_ADMIN should have as little in it as possible.
RUN npm ci --workspace @shelf/mount --include-workspace-root
COPY packages/mount packages/mount
RUN npm --workspace @shelf/mount run build

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app

# The only reason this image is not `node` unmodified. `mount.cifs` is the binary the sidecar
# spawns; without it the container starts happily and fails on the first mount with an error
# that reads like a permissions problem rather than a missing program.
#
# The `cifs` kernel module is a *host* concern and cannot be installed from here -- a container
# does not have its own kernel. See compose.pi.yml.
RUN apt-get update \
 && apt-get install -y --no-install-recommends cifs-utils \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/mount/dist packages/mount/dist
COPY --from=build /app/packages/mount/package.json packages/mount/

# Runs as root, unlike the server image, and this is the whole point of the separation:
# mounting requires it, and nothing else in Shelf gets it. The process reads a Unix socket,
# validates what arrives, and spawns `mount`. It serves no HTTP, opens no port, and talks to
# nothing on the network.
USER root

CMD ["node", "packages/mount/dist/main.js"]
