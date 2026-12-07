//! The resting clock (F14.4, F14.5; web rest/RestView.tsx `Clock`, rest.css `.rest-clock`): the
//! time and the date, and the weather beside them when it is on and the server has a reading.

use crate::geom::{Metrics, Rect};
use crate::server::model::Weather;
use crate::text::{Style, Text};
use chrono::NaiveDateTime;

/// The weather block's words (F14.4).
#[derive(Clone, Debug, PartialEq)]
pub struct WeatherLines {
    pub icon: String,
    pub temp: String,
    pub line: String,
    pub air: Option<String>,
    pub place: Option<String>,
}

/// The time and the date as the Pi's en-GB locale writes them (ruling 6).
pub fn clock_text(t: NaiveDateTime, format: &str) -> (String, String) {
    let time = if format == "12" { t.format("%-I:%M %P") } else { t.format("%H:%M") };
    (time.to_string(), t.format("%A %-d %B").to_string())
}

/// How long until the minute changes (the clock's one frame a minute).
pub fn ms_to_next_minute(t: NaiveDateTime) -> u64 {
    use chrono::Timelike;
    let into = t.second() as u64 * 1000 + (t.nanosecond() / 1_000_000) as u64;
    60_000 - into
}

/// JavaScript's Math.round, printed as a template string prints it (−0 is "0").
fn js_round(x: f64) -> String {
    let r = (x + 0.5).floor();
    if r == 0.0 {
        "0".into()
    } else {
        format!("{r}")
    }
}

/// The weather's lines, or nothing when there is no reading (F14.5: the block is hidden).
pub fn weather_lines(w: &Weather) -> Option<WeatherLines> {
    let r = w.reading.as_ref()?;
    let icon = match r.icon.as_str() {
        "sun" => "\u{2600}\u{fe0f}",
        "cloud" => "\u{2601}\u{fe0f}",
        "rain" => "\u{1f327}\u{fe0f}",
        "snow" => "\u{2744}\u{fe0f}",
        "fog" => "\u{1f32b}\u{fe0f}",
        "storm" => "\u{26c8}\u{fe0f}",
        _ => "",
    };
    Some(WeatherLines {
        icon: icon.into(),
        temp: format!("{}°", js_round(r.temp_c)),
        line: format!("{} \u{b7} wind {} km/h", r.word, js_round(r.wind_kph)),
        air: r.aqi.map(|a| format!("Air: {} ({})", r.aqi_band.clone().unwrap_or_default(), js_round(a))),
        place: w.place.as_ref().map(|p| p.name.clone()).filter(|n| !n.is_empty()),
    })
}

/// One line of the clock: its words, its style, the top-left of its line box, and the box's
/// height (the words are centred down it, as a browser centres a line's glyphs).
#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub s: String,
    pub st: Style,
    pub at: [f32; 2],
    pub h: f32,
    pub testid: Option<&'static str>,
}

/// The clock laid out: its lines, the weather block's left border, and each block's box.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ClockLaid {
    pub lines: Vec<Line>,
    pub border: Option<Rect>,
    pub time_block: Rect,
    pub weather_block: Option<Rect>,
}


fn st(size: f32, weight: u16, alpha: f32) -> Style {
    crate::ui::style(size, weight, [1.0, 1.0, 1.0, alpha])
}

/// The clock and its weather, a row centred on the screen (rest.css .rest-clock, gap 120).
pub fn layout_clock(m: &Metrics, text: &mut Text, clock: &(String, String), wx: Option<&WeatherLines>) -> ClockLaid {
    // CSS line-height: normal, from the face (review C side by side: 1.2 made the weather 9 px taller)
    let lh = text.normal_line_height();
    let w = |text: &mut Text, s: &str, st: &Style| crate::ui::width(text, s, st);
    // the time: 220 px, weight 200, line height 1, -0.02 em, in figures of one width (tabular):
    // the block is as wide as the widest time, so it never moves as the minutes change
    let time_st = Style { letter_spacing_em: -0.02, ..st(220.0, 200, 1.0) };
    let figure = (0..10).map(|d| w(text, &d.to_string(), &time_st)).fold(0.0, f32::max);
    let time_w = clock.0.chars().map(|c| if c.is_ascii_digit() { figure } else { w(text, &c.to_string(), &time_st) }).sum::<f32>();
    let date_st = st(34.0, 400, 0.6);
    let time_bw = time_w.max(w(text, &clock.1, &date_st));
    let time_bh = 220.0 + 10.0 + 34.0 * lh;
    // the weather: a 1 px border, 80 in; the icon (90 px) and the temperature (110 px, 300) a
    // row 24 apart; then 28 px lines 8 apart, the place 22 px 16 below
    let weather = wx.map(|wx| {
        let icon_st = st(90.0, 400, 1.0);
        let temp_st = st(110.0, 300, 1.0);
        let line_st = st(28.0, 400, 0.7);
        let place_st = st(22.0, 400, 0.45);
        let icon_w = w(text, &wx.icon, &icon_st);
        let main_w = icon_w + 24.0 + w(text, &wx.temp, &temp_st);
        let main_h = (90.0 * lh).max(110.0 * lh);
        let mut rows: Vec<(String, Style, f32)> = vec![(wx.line.clone(), line_st, 8.0)];
        if let Some(a) = &wx.air {
            rows.push((a.clone(), line_st, 8.0));
        }
        if let Some(p) = &wx.place {
            rows.push((p.clone(), place_st, 16.0));
        }
        let inner_w = rows.iter().map(|r| w(text, &r.0, &r.1)).fold(main_w, f32::max);
        let h = main_h + rows.iter().map(|r| r.2 + r.1.size * lh).sum::<f32>();
        (wx, icon_st, temp_st, icon_w, main_h, rows, 1.0 + 80.0 + inner_w, h)
    });
    let total = time_bw + weather.as_ref().map_or(0.0, |x| 120.0 + x.6);
    let x0 = (m.w - total) / 2.0;
    let mut out = ClockLaid { time_block: Rect { x: x0, y: (m.h - time_bh) / 2.0, w: time_bw, h: time_bh }, ..Default::default() };
    let tb = out.time_block;
    out.lines.push(Line { s: clock.0.clone(), st: time_st, at: [tb.x, tb.y], h: 220.0, testid: Some("rest-time") });
    out.lines.push(Line { s: clock.1.clone(), st: date_st, at: [tb.x, tb.y + 230.0], h: 34.0 * lh, testid: Some("rest-date") });
    if let Some((wx, icon_st, temp_st, icon_w, main_h, rows, bw, bh)) = weather {
        let b = Rect { x: tb.right() + 120.0, y: (m.h - bh) / 2.0, w: bw, h: bh };
        out.border = Some(Rect { x: b.x, y: b.y, w: 1.0, h: b.h });
        let x = b.x + 1.0 + 80.0;
        out.lines.push(Line { s: wx.icon.clone(), st: icon_st, at: [x, b.y], h: main_h, testid: None });
        out.lines.push(Line { s: wx.temp.clone(), st: temp_st, at: [x + icon_w + 24.0, b.y], h: main_h, testid: None });
        let mut y = b.y + main_h;
        for (s, st, gap) in rows {
            y += gap;
            out.lines.push(Line { s, st, at: [x, y], h: st.size * lh, testid: None });
            y += st.size * lh;
        }
        out.weather_block = Some(b);
    }
    out
}

/// Draw the clock (its ids: rest-time, rest-date, rest-weather).
pub fn draw_clock(scene: &mut crate::scene::Scene, text: &mut Text, mut gpu: Option<&mut crate::gpu::Gpu>, laid: &ClockLaid) {
    if let Some(b) = laid.border {
        crate::ui::fill(scene, b, 0.0, [1.0, 1.0, 1.0, 0.12]);
    }
    for l in &laid.lines {
        let t = text.layout(&l.s, &l.st, None);
        text.draw(scene, gpu.as_deref_mut(), &t, [l.at[0], l.at[1] + (l.h - t.height) / 2.0], crate::text::Rotate::None, None);
        if let (Some(id), true) = (l.testid, scene.tracking()) {
            scene.element(crate::scene::Element { testid: id, key: String::new(), rect: Rect { x: l.at[0], y: l.at[1], w: t.width, h: l.h }, text: l.s.clone(), state: Default::default() });
        }
    }
    if let (Some(b), true) = (laid.weather_block, scene.tracking()) {
        let words: Vec<String> = laid.lines.iter().filter(|l| l.testid.is_none()).map(|l| l.s.clone()).collect();
        scene.element(crate::scene::Element { testid: "rest-weather", key: String::new(), rect: b, text: words.join(" "), state: Default::default() });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;
    use crate::server::model::{WeatherPlace, WeatherReading};

    fn at(h: u32, m: u32) -> NaiveDateTime {
        chrono::NaiveDate::from_ymd_opt(2026, 10, 20).unwrap().and_hms_opt(h, m, 0).unwrap()
    }
    fn reading(temp: f64, aqi: Option<f64>) -> Weather {
        Weather {
            place: Some(WeatherPlace { name: "Slough, United Kingdom".into() }),
            reading: Some(WeatherReading { temp_c: temp, wind_kph: 15.5, aqi, word: "Drizzle".into(), icon: "rain".into(), aqi_band: aqi.map(|_| "Moderate".into()) }),
        }
    }

    #[test]
    fn the_time_and_date_read_as_the_pi_writes_them() {
        assert_eq!(clock_text(at(0, 5), "24"), ("00:05".to_string(), "Tuesday 20 October".to_string()));
        assert_eq!(clock_text(at(12, 0), "24").0, "12:00");
        assert_eq!(clock_text(at(23, 59), "24").0, "23:59");
        let d = chrono::NaiveDate::from_ymd_opt(2026, 11, 2).unwrap().and_hms_opt(9, 15, 0).unwrap();
        assert_eq!(clock_text(d, "24"), ("09:15".to_string(), "Monday 2 November".to_string()), "no leading zero on the day");
    }

    #[test]
    fn the_twelve_hour_clock_has_no_leading_zero_and_says_am_or_pm() {
        assert_eq!(clock_text(at(0, 5), "12").0, "12:05 am");
        assert_eq!(clock_text(at(9, 15), "12").0, "9:15 am");
        assert_eq!(clock_text(at(12, 0), "12").0, "12:00 pm");
        assert_eq!(clock_text(at(23, 59), "12").0, "11:59 pm");
        assert_eq!(clock_text(at(9, 15), "anything else").0, "09:15", "unknown: 24 hour");
    }

    #[test]
    fn the_weather_lines_are_the_web_s() {
        let w = weather_lines(&reading(12.1, Some(45.4))).unwrap();
        assert_eq!(w, WeatherLines { icon: "\u{1f327}\u{fe0f}".into(), temp: "12°".into(), line: "Drizzle \u{b7} wind 16 km/h".into(), air: Some("Air: Moderate (45)".into()), place: Some("Slough, United Kingdom".into()) });
        assert_eq!(weather_lines(&reading(12.1, None)).unwrap().air, None, "no AQI, no air line");
        // Math.round(-0.4) is -0, which a template string prints as "0"
        assert_eq!(weather_lines(&reading(-0.4, None)).unwrap().temp, "0°");
        assert_eq!(weather_lines(&reading(-2.5, None)).unwrap().temp, "-2°", "Math.round rounds .5 up");
    }

    #[test]
    fn a_failed_or_empty_reading_hides_the_weather() {
        assert_eq!(weather_lines(&Weather { place: None, reading: None }), None);
    }

    #[test]
    fn the_clock_lays_out_as_rest_css() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut t = Text::new(1.0);
        let wx = weather_lines(&reading(12.1, Some(45.0))).unwrap();
        let l = layout_clock(&m, &mut t, &("09:15".into(), "Tuesday 20 October".into()), Some(&wx));
        let wb = l.weather_block.unwrap();
        // the row centred on the screen, 120 between the blocks
        assert!((wb.x - l.time_block.right() - 120.0).abs() < 0.01);
        assert!(((l.time_block.x + wb.right()) / 2.0 - 1280.0).abs() < 0.5, "centred across");
        assert!(((l.time_block.y + l.time_block.bottom()) / 2.0 - 360.0).abs() < 0.5, "time block centred down");
        // the 1 px border at the weather block's left, and 80 in to its words
        assert_eq!(l.border, Some(Rect { x: wb.x, y: wb.y, w: 1.0, h: wb.h }));
        let line = |id: &str| l.lines.iter().find(|x| x.testid == Some(id) || x.s == id).cloned().unwrap();
        let time = line("rest-time");
        assert_eq!((time.st.size, time.st.letter_spacing_em, time.at[1]), (220.0, -0.02, l.time_block.y));
        let date = line("rest-date");
        assert_eq!((date.st.size, date.st.colour[3]), (34.0, 0.6));
        assert!((date.at[1] - (l.time_block.y + 220.0 + 10.0)).abs() < 0.01, "10 below a 220 line");
        let temp = line("12°");
        assert_eq!(temp.st.size, 110.0);
        assert!(temp.at[0] > wb.x + 80.0, "after the icon, 24 apart");
        let icon = line("\u{1f327}\u{fe0f}");
        assert_eq!((icon.st.size, icon.at[0]), (90.0, wb.x + 1.0 + 80.0));
        let wind = line("Drizzle \u{b7} wind 16 km/h");
        assert_eq!((wind.st.size, wind.st.colour[3]), (28.0, 0.7));
        let place = line("Slough, United Kingdom");
        assert_eq!((place.st.size, place.st.colour[3]), (22.0, 0.45));
        // without weather, the time block alone, centred
        let l = layout_clock(&m, &mut t, &("09:15".into(), "Tuesday 20 October".into()), None);
        assert!(l.weather_block.is_none() && l.border.is_none());
        assert!(((l.time_block.x + l.time_block.right()) / 2.0 - 1280.0).abs() < 0.5);
    }

    #[test]
    fn the_clock_wakes_once_a_minute() {
        // a frame when the minute changes and none between (Global Constraints: idle)
        let t = chrono::NaiveDate::from_ymd_opt(2026, 10, 20).unwrap().and_hms_milli_opt(9, 15, 42, 250).unwrap();
        assert_eq!(ms_to_next_minute(t), 17_750);
        assert_eq!(ms_to_next_minute(at(9, 16)), 60_000);
    }
}

