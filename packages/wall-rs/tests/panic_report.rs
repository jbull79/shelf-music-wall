//! A panic anywhere in the wall reaches the log -- and so the journal -- with where it happened and
//! how it got there. Its own test binary: it installs a process-wide logger and panic hook.

use std::sync::Mutex;

static LINES: Mutex<Vec<String>> = Mutex::new(Vec::new());

struct Capture;
impl log::Log for Capture {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }
    fn log(&self, r: &log::Record) {
        LINES.lock().unwrap().push(format!("{} {}", r.level(), r.args()));
    }
    fn flush(&self) {}
}
static CAPTURE: Capture = Capture;

#[test]
fn a_panic_on_any_thread_is_logged_with_its_place_and_backtrace() {
    log::set_logger(&CAPTURE).unwrap();
    log::set_max_level(log::LevelFilter::Trace);
    wall::crash::install();

    let worker = std::thread::Builder::new()
        .name("art-worker".into())
        .spawn(|| panic!("cover decode went wrong"))
        .unwrap();
    assert!(worker.join().is_err());

    let lines = LINES.lock().unwrap();
    let report = lines.iter().find(|l| l.contains("cover decode went wrong")).expect("the panic was logged");
    assert!(report.starts_with("ERROR panic"), "logged as an error: {report}");
    assert!(report.contains("art-worker"), "names the thread: {report}");
    assert!(report.contains("tests/panic_report.rs"), "names the place: {report}");
    assert!(report.contains("backtrace"), "carries a backtrace: {report}");
}
