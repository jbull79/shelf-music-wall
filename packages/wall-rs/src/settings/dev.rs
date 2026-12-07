//! Settings > Rest screen and Screen off (once the Dev fold's rest-mode spikes, inventory 5; web
//! DevFold.tsx; settings since 2026-10-28): one row per option, the weather's place, the night's
//! hours, and Show it now. The rows' test ids keep their dev- prefix.

/// A row of pills: its setting, label, hint, and each value with its label.
pub struct Row {
    pub key: &'static str,
    pub label: &'static str,
    pub hint: Option<&'static str>,
    pub options: &'static [(&'static str, &'static str)],
}

pub const ONOFF: &[(&str, &str)] = &[("on", "On"), ("off", "Off")];

pub const REST_ROWS: [Row; 6] = [
    Row { key: "rest_mode", label: "Rest view", hint: Some("After a while untouched, show the album and a meter, or a clock"), options: ONOFF },
    Row { key: "rest_after", label: "Rest after", hint: None, options: &[("1", "1 min"), ("2", "2 min"), ("5", "5 min"), ("10", "10 min"), ("never", "Never")] },
    Row { key: "rest_meter", label: "Meter while playing", hint: None, options: &[("vu", "VU needles"), ("spectrum", "Spectrum")] },
    Row { key: "rest_clock", label: "Clock when nothing plays", hint: Some("Off: the wall rests only while music plays"), options: ONOFF },
    Row { key: "clock_format", label: "Clock", hint: None, options: &[("24", "24 hour"), ("12", "12 hour")] },
    Row { key: "weather", label: "Weather and air quality", hint: Some("Asks ipapi.co once for the town, then Open-Meteo every 30 min with a ~1 km position"), options: ONOFF },
];

pub const PLAYBACK_ROWS: [Row; 2] = [
    Row { key: "gapless", label: "Gapless", hint: Some("One song runs straight into the next: live albums, mixes. This screen and Bluetooth; a Sonos as before"), options: ONOFF },
    Row { key: "volume_levelling", label: "Volume levelling", hint: Some("Evens out loud and quiet songs (ReplayGain tags). Auto: by album when an album plays"), options: &[("auto", "Auto"), ("album", "By album"), ("track", "By song"), ("off", "Off")] },
];

pub const SCREEN_ROWS: [Row; 3] = [
    Row { key: "screen_off", label: "Screen off", hint: Some("At night, and after a long idle in the day; never while music plays"), options: ONOFF },
    Row { key: "screen_off_method", label: "Screen off method", hint: Some("Black keeps the display on; power down switches it off"), options: &[("black", "Black screen"), ("power", "Power the display down")] },
    Row { key: "screen_off_after", label: "Off after (daytime)", hint: None, options: &[("15", "15 min"), ("30", "30 min"), ("60", "60 min"), ("never", "Never")] },
];

/// "00".."23" as "00:00".."23:00" (the night's pickers).
pub fn hours() -> Vec<(String, String)> {
    (0..24).map(|h| (format!("{h:02}"), format!("{h:02}:00"))).collect()
}

/// A place the weather is for (api WeatherPlace).
#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub lat: f64,
    pub lon: f64,
    pub name: String,
    /// "guess" or "chosen".
    pub source: String,
}

impl Place {
    pub fn from(v: &serde_json::Value) -> Option<Place> {
        Some(Place { lat: v["lat"].as_f64()?, lon: v["lon"].as_f64()?, name: v["name"].as_str()?.to_string(), source: v["source"].as_str().unwrap_or("chosen").to_string() })
    }
}

/// "Weather for …": loading, nowhere yet, or the place and how it was found.
pub fn place_line(place: Option<&Option<Place>>) -> String {
    match place {
        None => "Weather for …".into(),
        Some(None) => "Weather for nowhere yet".into(),
        Some(Some(p)) => format!("Weather for {} ({})", p.name, if p.source == "guess" { "guessed" } else { "chosen" }),
    }
}

/// A town search goes only with more than one character that is not a space (DevFold.tsx).
pub fn town_query(q: &str) -> Option<String> {
    let t = q.trim();
    (t.chars().count() > 1).then(|| t.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_place_line_says_loading_nowhere_or_the_place() {
        assert_eq!(place_line(None), "Weather for …");
        assert_eq!(place_line(Some(&None)), "Weather for nowhere yet");
        let p = Place { lat: 1.0, lon: 2.0, name: "Slough".into(), source: "guess".into() };
        assert_eq!(place_line(Some(&Some(p.clone()))), "Weather for Slough (guessed)");
        assert_eq!(place_line(Some(&Some(Place { source: "chosen".into(), ..p }))), "Weather for Slough (chosen)");
    }

    #[test]
    fn town_search_needs_two_characters() {
        assert_eq!(town_query(" a "), None);
        assert_eq!(town_query("  "), None);
        assert_eq!(town_query(" Ox "), Some("Ox".into()));
    }

    #[test]
    fn the_night_hours_are_the_web_s() {
        let h = hours();
        assert_eq!(h.len(), 24);
        assert_eq!(h[0], ("00".into(), "00:00".into()));
        assert_eq!(h[23], ("23".into(), "23:00".into()));
    }
}
