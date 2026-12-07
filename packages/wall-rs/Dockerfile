# syntax=docker/dockerfile:1
# The native wall's binary, built for the Pi (arm64 Linux; Debian bookworm's glibc runs on the Pi's
# bookworm or newer). The image holds only /wall-rs: `shelf update` copies it out onto the host,
# where it runs in cage on the panel (scripts/shelf-wall-rs.service), not in a container.
ARG RUST_IMAGE
FROM ${RUST_IMAGE} AS build
WORKDIR /src
# The owner's Mac (the CI runner) reaches crates.io through NordVPN, which stalls HTTP/2 multiplexing.
ENV CARGO_HTTP_MULTIPLEXING=false
COPY packages/wall-rs/ ./
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked && cp target/release/wall-rs /wall-rs

FROM scratch
COPY --from=build /wall-rs /wall-rs
