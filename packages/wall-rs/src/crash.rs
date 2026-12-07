//! A panic, on any thread, goes to the log as one error line with the thread, the place and the
//! backtrace -- so the journal says why the wall died, not only that systemd restarted it 3 s later.
//! (The default hook prints the place but no backtrace unless RUST_BACKTRACE is set, which the unit
//! does not, and only to stderr, past the log's levels.)

use std::backtrace::Backtrace;

pub fn install() {
    std::panic::set_hook(Box::new(|info| {
        let thread = std::thread::current();
        log::error!(
            "panic on thread '{}': {info}\nbacktrace:\n{}",
            thread.name().unwrap_or("unnamed"),
            Backtrace::force_capture()
        );
    }));
}
