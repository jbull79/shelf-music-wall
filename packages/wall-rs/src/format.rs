//! How the views write times and counts (the web wall's format.ts, podcasts/format.ts).

/// Seconds as m:ss — whole seconds, never below 0:00.
pub fn mmss(seconds: f64) -> String {
    let whole = seconds.max(0.0).floor() as u64;
    format!("{}:{:02}", whole / 60, whole % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mmss_is_whole_minutes_and_seconds() {
        assert_eq!(mmss(165.0), "2:45");
        assert_eq!(mmss(59.9), "0:59");
        assert_eq!(mmss(-3.0), "0:00");
        assert_eq!(mmss(3600.0), "60:00");
    }
}
