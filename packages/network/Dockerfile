# syntax=docker/dockerfile:1
ARG NODE_IMAGE
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/network/package.json packages/network/
# --omit=optional: dbus-next's optional `usocket` dependency pulls a vulnerable node-gyp/request/tar
# chain. It is only a faster transport; dbus-next falls back to pure JS, so it never enters the image.
RUN npm ci --workspace @shelf/network --include-workspace-root --omit=optional
COPY packages/network packages/network
RUN npm --workspace @shelf/network run build

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/network/dist packages/network/dist
COPY --from=build /app/packages/network/package.json packages/network/
# Starts as root for one job: creating the control socket and handing it to the server's uid (1000).
# It then drops to uid/gid 1000 before it touches D-Bus or tailscaled -- the host's polkit rule and
# tailscale's operator setting let that user make changes -- so there is no D-Bus as root. Compose also drops every capability but the three the
# drop needs, and makes the root filesystem read-only.
USER root
CMD ["node", "packages/network/dist/main.js"]
