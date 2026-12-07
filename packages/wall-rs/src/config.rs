//! The command line. The Pi's unit passes `--fullscreen`; shelf adds `--automation-port`.

#[derive(Clone, Debug, PartialEq)]
pub struct Config {
    /// Where the Shelf server is: the kiosk side, loopback on the Pi.
    pub server: String,
    pub fullscreen: bool,
    /// The dev-only test port (automation.rs); off unless given.
    pub automation_port: Option<u16>,
    /// Run the scripted performance run, print it, and exit.
    pub bench: bool,
    /// Show a line of live figures on the wall.
    pub hud: bool,
    /// Pictures fetched at once, for measuring (app::PICTURES_IN_FLIGHT when not given).
    pub pictures_in_flight: Option<usize>,
    /// The window's size when not full screen, logical px (a desk's test window).
    pub window: Option<(f64, f64)>,
}

pub fn parse(mut args: impl Iterator<Item = String>) -> Result<Config, String> {
    let mut c = Config { server: "http://127.0.0.1:8080".into(), fullscreen: false, automation_port: None, bench: false, hud: false, pictures_in_flight: None, window: None };
    while let Some(a) = args.next() {
        match a.as_str() {
            "--server" => c.server = args.next().ok_or("--server needs a URL")?.trim_end_matches('/').to_string(),
            "--fullscreen" => c.fullscreen = true,
            "--bench" => c.bench = true,
            "--hud" => c.hud = true,
            "--automation-port" => {
                let v = args.next().ok_or("--automation-port needs a port")?;
                c.automation_port = Some(v.parse().map_err(|_| format!("--automation-port: not a port: {v}"))?);
            }
            "--pictures-in-flight" => {
                let v = args.next().ok_or("--pictures-in-flight needs a number")?;
                let n: usize = v.parse().map_err(|_| format!("--pictures-in-flight: not a number: {v}"))?;
                if !(1..=16).contains(&n) {
                    return Err(format!("--pictures-in-flight: {n} is not 1 to 16"));
                }
                c.pictures_in_flight = Some(n);
            }
            "--window" => {
                let v = args.next().ok_or("--window needs WxH")?;
                let wh: Option<(f64, f64)> = v.split_once('x').and_then(|(w, h)| Some((w.parse().ok()?, h.parse().ok()?)));
                match wh {
                    Some((w, h)) if w > 0.0 && h > 0.0 => c.window = Some((w, h)),
                    _ => return Err(format!("--window: not WxH: {v}")),
                }
            }
            other => return Err(format!("unknown argument {other}")),
        }
    }
    Ok(c)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn args(a: &[&str]) -> impl Iterator<Item = String> {
        a.iter().map(|s| s.to_string()).collect::<Vec<_>>().into_iter()
    }

    #[test]
    fn defaults() {
        let c = parse(args(&[])).unwrap();
        assert_eq!(c.server, "http://127.0.0.1:8080");
        assert!(!c.fullscreen && !c.bench && !c.hud && c.automation_port.is_none());
    }

    #[test]
    fn flags() {
        let c = parse(args(&["--fullscreen", "--automation-port", "9223", "--bench", "--hud"])).unwrap();
        assert!(c.fullscreen && c.bench && c.hud);
        assert_eq!(c.automation_port, Some(9223));
    }

    #[test]
    fn server_loses_its_trailing_slash() {
        assert_eq!(parse(args(&["--server", "http://x:1/"])).unwrap().server, "http://x:1");
    }

    #[test]
    fn unknown_or_incomplete_flags_are_refused() {
        assert!(parse(args(&["--bogus"])).is_err());
        assert!(parse(args(&["--automation-port"])).is_err());
        assert!(parse(args(&["--automation-port", "x"])).is_err());
    }

    #[test]
    fn pictures_in_flight_can_be_set_for_the_bench() {
        assert_eq!(parse(args(&[])).unwrap().pictures_in_flight, None);
        assert_eq!(parse(args(&["--pictures-in-flight", "6"])).unwrap().pictures_in_flight, Some(6));
        assert!(parse(args(&["--pictures-in-flight", "0"])).is_err());
        assert!(parse(args(&["--pictures-in-flight", "17"])).is_err());
    }

    #[test]
    fn a_window_size_for_testing_on_a_desk() {
        assert_eq!(parse(args(&[])).unwrap().window, None);
        assert_eq!(parse(args(&["--window", "1600x720"])).unwrap().window, Some((1600.0, 720.0)));
        assert!(parse(args(&["--window", "big"])).is_err());
        assert!(parse(args(&["--window", "0x720"])).is_err());
    }
}

