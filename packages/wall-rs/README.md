# wall-rs — the native Shelf wall

The wall: a native rewrite of the retired Chromium wall, and the only wall since 2026-10-25
(design: `docs/superpowers/specs/2026-10-16-rust-wall-design.md`; how to run, switch and roll
back on the Pi: `docs/RUST-WALL.md`).

```bash
cargo test                                   # the logic, on the laptop
cargo run --release -- --server http://127.0.0.1:18080   # windowed, against shelf through a tunnel
```

On the owner's Mac cargo needs `CARGO_HTTP_MULTIPLEXING=false` (NordVPN stalls its HTTP/2 downloads).

Flags: `--server URL` (default `http://127.0.0.1:8080`), `--fullscreen`, `--automation-port N`
(dev-only test port), `--bench` (scripted performance run), `--hud`.
