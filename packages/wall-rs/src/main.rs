/// Log lines to stderr, which the unit sends to the journal (`journalctl -t shelf-wall-rs`).
struct Logger;

impl log::Log for Logger {
    fn enabled(&self, m: &log::Metadata) -> bool {
        // The wall's own lines, and every warning or error from the GPU stack (wgpu, naga) too.
        m.level() <= log::Level::Warn || (m.level() <= log::Level::Info && m.target().starts_with("wall"))
    }
    fn log(&self, r: &log::Record) {
        if self.enabled(r.metadata()) {
            eprintln!("{} {}", r.level().as_str().to_lowercase(), r.args());
        }
    }
    fn flush(&self) {}
}

static LOGGER: Logger = Logger;

fn main() {
    let _ = log::set_logger(&LOGGER).map(|()| log::set_max_level(log::LevelFilter::Info));
    wall::crash::install();
    let cfg = match wall::config::parse(std::env::args().skip(1)) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("wall-rs: {e}");
            std::process::exit(2);
        }
    };
    log::info!("wall-rs {} starting, server {}", env!("CARGO_PKG_VERSION"), cfg.server);
    if let Err(e) = wall::app::run(cfg) {
        log::error!("{e}");
        std::process::exit(1);
    }
}
