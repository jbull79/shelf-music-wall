//! One chart on the health panel (TrendChart.tsx): the head (its latest value and drift in
//! words), low/avg/high, a round scale on the left, the time along the bottom, restarts dashed,
//! gaps kept, and a finger on it reading off the values at that moment (plan ruling 9).

use super::series::{self, Direction, Point};
use super::Level;
use crate::geom::Rect;
use crate::panels::kit::{Align, Laid, Op};
use crate::panels::PanelTap;
use crate::text::{Style, Text};
use crate::ui;

/// "normal" line height: the face's own (CSS line-height: normal).
fn lh() -> f32 {
    crate::text::normal_lh()
}

/// The plot's height, and the scale's column.
const PLOT_H: f32 = 120.0;
const AXIS_W: f32 = 74.0;
const XAXIS_H: f32 = 18.0;

/// How a chart writes its values.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Fmt {
    /// "48.3°C".
    Temp,
    /// "12%".
    Pct,
    /// "1.12 GB", from GB.
    Gb,
    /// "10.00 Mbit/s", from Mbit/s.
    Mbit,
}

impl Fmt {
    pub fn show(self, v: f64) -> String {
        match self {
            Fmt::Temp => format!("{v:.1}°C"),
            Fmt::Pct => format!("{}%", v.round()),
            Fmt::Gb => super::gb(v * 1024f64.powi(3)),
            Fmt::Mbit => super::bitrate(v * 1e6 / 8.0),
        }
    }
}

/// A line's colour: the chart's level for a single line, download/upload for a pair.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Tone {
    Level(Level),
    Rx,
    Tx,
}

impl Tone {
    pub fn colour(self) -> [f32; 4] {
        match self {
            Tone::Level(Level::Ok) => hex(0x7fc79a),
            Tone::Level(Level::Warn) => hex(0xe8b04b),
            Tone::Level(Level::Bad) => hex(0xff6b5e),
            Tone::Rx => hex(0x6fb6ff),
            Tone::Tx => hex(0xc79bff),
        }
    }
}

fn hex(rgb: u32) -> [f32; 4] {
    [((rgb >> 16) & 255) as f32 / 255.0, ((rgb >> 8) & 255) as f32 / 255.0, (rgb & 255) as f32 / 255.0, 1.0]
}

/// A line on a chart.
#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub label: String,
    pub points: Vec<Point>,
    pub tone: Tone,
}

/// What a chart is made from (TrendChart's props).
#[derive(Clone, Debug, PartialEq)]
pub struct Spec {
    pub title: String,
    pub unit: &'static str,
    pub noise_floor: f64,
    pub min_span: f64,
    pub floor: Option<f64>,
    pub fmt: Fmt,
    /// The single line's tone (its level).
    pub tone: Level,
    pub lines: Vec<Line>,
    pub reboots: Vec<f64>,
    /// The samples whose network a read-out splits by interface (the network chart's).
    pub network: Option<std::sync::Arc<Vec<super::Sample>>>,
}

/// A chart's data, worked out once per answer: its scale, its head, and its lines thinned to
/// what a plot can show (the web's SVG path is drawn once; these are drawn every frame).
#[derive(Debug)]
pub struct ChartData {
    /// `trend-<title, lower case, dashed>`.
    pub testid: &'static str,
    pub spec: Spec,
    pub extent: Option<series::Extent>,
    pub ticks: Vec<f64>,
    pub now: Vec<String>,
    pub drift: (Direction, String),
    pub stats: Option<String>,
    /// Each line's runs, as fractions across and down the plot (0..1), thinned.
    pub runs: Vec<Vec<Vec<[f32; 2]>>>,
}

/// Columns a run is thinned to: the lowest and highest reading in each (spikes kept).
const COLS: f32 = 1024.0;

/// A run thinned to the first and last reading, and the lowest and highest in each column,
/// in time order.
pub fn thin(run: &[[f32; 2]]) -> Vec<[f32; 2]> {
    if run.len() <= 4 {
        return run.to_vec();
    }
    let mut out = vec![run[0]];
    let mut i = 1;
    while i < run.len() - 1 {
        let col = (run[i][0] * COLS).floor();
        let mut j = i;
        let (mut lo, mut hi) = (i, i);
        while j < run.len() - 1 && (run[j][0] * COLS).floor() == col {
            // y grows downward: the highest reading is the smallest y
            if run[j][1] > run[lo][1] {
                lo = j;
            }
            if run[j][1] < run[hi][1] {
                hi = j;
            }
            j += 1;
        }
        let (a, b) = if lo < hi { (lo, hi) } else { (hi, lo) };
        out.push(run[a]);
        if b != a {
            out.push(run[b]);
        }
        i = j;
    }
    out.push(run[run.len() - 1]);
    out
}

impl ChartData {
    pub fn new(spec: Spec) -> ChartData {
        let all: Vec<Point> = spec.lines.iter().flat_map(|l| l.points.iter().copied()).collect();
        let raw = series::extent(&all, spec.min_span, spec.floor);
        let scale = raw.map(|r| series::nice_ticks(r.min, r.max, 4));
        let extent = raw.zip(scale.as_ref()).map(|(r, s)| series::Extent { min: s.0, max: s.1, ..r });
        let pair = spec.lines.len() > 1;
        let primary: &[Point] = spec.lines.first().map_or(&[], |l| &l.points);
        let latest = |p: &[Point]| p.iter().rev().find_map(|p| p.value);
        let now = if pair {
            spec.lines.iter().map(|l| format!("{} {}", l.label, latest(&l.points).map_or("—".to_string(), |v| spec.fmt.show(v)))).collect()
        } else {
            vec![latest(primary).map_or("—".to_string(), |v| spec.fmt.show(v))]
        };
        let drift = series::describe_trend(series::drift(primary), spec.unit, spec.noise_floor);
        let stats = series::stats(primary).map(|(lo, avg, hi)| format!("low {} avg {} high {}", spec.fmt.show(lo), spec.fmt.show(avg), spec.fmt.show(hi)));
        let runs = extent.map_or_else(Vec::new, |e| spec.lines.iter().map(|l| series::segments(&l.points, &e, 1.0, 1.0).iter().map(|r| thin(r)).collect()).collect());
        ChartData { testid: testid_for(&spec.title), spec, extent, ticks: scale.map(|s| s.2).unwrap_or_default(), now, drift, stats, runs }
    }
}

/// A shared chart's data: cloned and compared by its pointer (it changes only with an answer).
#[derive(Clone, Debug)]
pub struct Shared(pub std::sync::Arc<ChartData>);

impl PartialEq for Shared {
    fn eq(&self, o: &Shared) -> bool {
        std::sync::Arc::ptr_eq(&self.0, &o.0)
    }
}

/// A chart on the page: its data, and the finger as a fraction across its plot.
#[derive(Clone, Debug, PartialEq)]
pub struct Chart {
    pub data: Shared,
    pub hover: Option<f32>,
}

/// The chart's test id for a title (`trend-` and the title, lower case, its spaces dashes).
pub fn testid_for(title: &str) -> &'static str {
    crate::settings::leak(format!("trend-{}", title.to_lowercase().split_whitespace().collect::<Vec<_>>().join("-")))
}

/// The finger's read-out: the moment it snapped to, and the tip's lines (each with its look).
#[derive(Clone, Debug, PartialEq)]
pub struct Readout {
    pub snap: Option<f64>,
    pub tip: Vec<String>,
}

impl Chart {
    pub fn new(spec: Spec) -> Chart {
        Chart { data: Shared(std::sync::Arc::new(ChartData::new(spec))), hover: None }
    }

    pub fn testid(&self) -> &'static str {
        self.data.0.testid
    }

    pub fn title(&self) -> &str {
        &self.data.0.spec.title
    }

    fn pair(&self) -> bool {
        self.data.0.spec.lines.len() > 1
    }

    /// Each line's reading nearest the finger, snapped to the first one's time, and the tip.
    pub fn readout(&self) -> Readout {
        let d = &self.data.0;
        let (Some(e), Some(f)) = (d.extent, self.hover) else { return Readout { snap: None, tip: Vec::new() } };
        let at = e.min_ms + f.clamp(0.0, 1.0) as f64 * (e.max_ms - e.min_ms);
        let found: Vec<Option<Point>> = d.spec.lines.iter().map(|l| series::nearest(&l.points, at, series::GAP_MS)).collect();
        let Some(snap) = found.iter().flatten().next().map(|p| p.at_ms) else { return Readout { snap: None, tip: Vec::new() } };
        let mut tip = vec![tip_time(snap)];
        for (l, p) in d.spec.lines.iter().zip(&found) {
            let v = p.and_then(|p| p.value).map_or("no reading".to_string(), |v| d.spec.fmt.show(v));
            tip.push(if self.pair() { format!("{} {v}", l.label) } else { v });
        }
        // the split by interface: that one sample's, worked out only now
        if let Some(samples) = &d.spec.network {
            if let Some(s) = samples.iter().find(|s| s.at_ms == snap) {
                tip.extend(s.network.iter().filter(|n| n.1.is_some() || n.2.is_some()).map(|n| format!("{}: ↓ {} · ↑ {}", n.0, super::bitrate(n.1.unwrap_or(0.0)), super::bitrate(n.2.unwrap_or(0.0)))));
            }
        }
        Readout { snap: Some(snap), tip }
    }
}

/// A tip's time as the Pi's en-GB toLocaleString({weekday: short, hour, minute}) writes it.
fn tip_time(ms: f64) -> String {
    local(ms).map_or(String::new(), |t| t.format("%a %H:%M").to_string())
}

fn local(ms: f64) -> Option<chrono::DateTime<chrono::Local>> {
    chrono::DateTime::from_timestamp_millis(ms as i64).map(|t| t.with_timezone(&chrono::Local))
}

/// The time axis's label: "14:00", or "Mon 12" over a window of 36 h.
pub fn time_label(ms: f64, span_ms: f64) -> String {
    local(ms).map_or(String::new(), |t| if span_ms > 36.0 * 3_600_000.0 { t.format("%a %-d").to_string() } else { t.format("%H:%M").to_string() })
}

/// minutes behind UTC at `ms` (getTimezoneOffset).
fn offset_min(ms: f64) -> f64 {
    local(ms).map_or(0.0, |t| -(t.offset().local_minus_utc() as f64) / 60.0)
}

/// What a finger on a chart does as it moves (touch-action: pan-y): across, it scrubs; down
/// first, the page has it and the read-out goes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Scrub {
    /// Not yet past the slop: it reads where it is.
    Undecided,
    Across,
    Page,
}

impl Scrub {
    /// The finger `dx`, `dy` from where it came down.
    pub fn moved(self, dx: f32, dy: f32) -> Scrub {
        match self {
            // the gesture recogniser's own rule, so the two never disagree (review C)
            Scrub::Undecided if dx.abs() > crate::input::AXIS_LOCK_PX || dy.abs() > crate::input::AXIS_LOCK_PX => {
                if dx.abs() > dy.abs() {
                    Scrub::Across
                } else {
                    Scrub::Page
                }
            }
            s => s,
        }
    }
}

/// The chart's height in the page (without its 22 below).
pub fn height(c: &Chart) -> f32 {
    15.0 * lh() + 6.0 + if c.data.0.stats.is_some() { -2.0 + 12.0 * lh() + 6.0 } else { 0.0 } + PLOT_H + XAXIS_H
}

/// Lay `c` out at `y`, `w` wide from `x0`.
pub fn place(out: &mut Laid, text: &mut Text, c: &Chart, x0: f32, y: f32, w: f32) {
    let d = &c.data.0;
    let spec = &d.spec;
    let top = y;
    let fg = ui::FG;
    let fade = |a: f32| [fg[0], fg[1], fg[2], a];
    let line_colour = |i: usize| if c.pair() { spec.lines[i].tone.colour() } else { Tone::Level(spec.tone).colour() };
    // the head: the title, its value(s), the drift pushed right; baselines one
    let hst = ui::style(15.0, 400, fg);
    let head_h = 15.0 * lh();
    let base = |size: f32| y + (15.0 - size) * 0.9;
    out.ops.push(Op::Text { s: spec.title.clone(), st: hst, at: [x0, y], align: Align::Left, clip: None });
    let mut x = x0 + ui::width(text, &spec.title, &hst) + 10.0;
    for (i, n) in d.now.iter().enumerate() {
        let colour = if c.pair() {
            spec.lines[i].tone.colour()
        } else {
            match spec.tone {
                Level::Ok => fg,
                l => Tone::Level(l).colour(),
            }
        };
        let st = ui::style(14.0, 400, colour);
        out.ops.push(Op::Text { s: n.clone(), st, at: [x, base(14.0)], align: Align::Left, clip: None });
        x += ui::width(text, n, &st) + 10.0;
    }
    let dcol = |rgb: u32| {
        let h = hex(rgb);
        [h[0], h[1], h[2], 0.9]
    };
    let dst = ui::style(13.0, 400, match d.drift.0 {
        Direction::Up => dcol(0xe8b04b),
        Direction::Down => dcol(0x7fc79a),
        Direction::Flat => fade(0.6),
    });
    let dw = ui::width(text, &d.drift.1, &dst);
    out.ops.push(Op::Text { s: d.drift.1.clone(), st: dst, at: [x0 + w - dw, base(13.0)], align: Align::Left, clip: None });
    let mut y = y + head_h + 6.0;
    // low, avg, high (of the first line), 14 apart, the figures at 500 under the row's .6
    if let Some(s) = &d.stats {
        y -= 2.0;
        let lab = ui::style(12.0, 400, fade(0.6));
        let num = ui::style(12.0, 500, fade(0.6));
        let mut x = x0;
        let parts: Vec<&str> = s.split(' ').collect();
        let mut i = 0;
        while i + 1 < parts.len() {
            // a label and its figure (a figure may hold a space: "1.12 GB")
            let label = parts[i];
            let mut j = i + 1;
            let mut fig = parts[j].to_string();
            while j + 1 < parts.len() && !["low", "avg", "high"].contains(&parts[j + 1]) {
                j += 1;
                fig = format!("{fig} {}", parts[j]);
            }
            let lw = ui::width(text, &format!("{label} "), &lab);
            out.ops.push(Op::Text { s: format!("{label} "), st: lab, at: [x, y], align: Align::Left, clip: None });
            out.ops.push(Op::Text { s: fig.clone(), st: num, at: [x + lw, y], align: Align::Left, clip: None });
            x += lw + ui::width(text, &fig, &num) + 14.0;
            i = j + 1;
        }
        if c.pair() {
            let of = format!("({})", spec.lines[0].label.to_lowercase());
            out.ops.push(Op::Text { s: of, st: lab, at: [x, y], align: Align::Left, clip: None });
        }
        y += 12.0 * lh() + 6.0;
    }
    // the plot: the scale's column, then the area
    let area = Rect { x: x0 + AXIS_W, y, w: (w - AXIS_W).max(10.0), h: PLOT_H };
    out.ops.push(Op::Fill { r: area, radius: 8.0, colour: fade(0.03) });
    let axis = ui::style(11.0, 400, fade(0.5));
    if let Some(e) = d.extent {
        let ypx = |v: f64| area.y + (1.0 - ((v - e.min) / (e.max - e.min)) as f32) * PLOT_H;
        let xpx = |ms: f64| area.x + series::x_for(ms, &e, area.w);
        for t in &d.ticks {
            let ty = ypx(*t);
            out.ops.push(Op::Fill { r: Rect { x: area.x, y: ty - 0.5, w: area.w, h: 1.0 }, radius: 0.0, colour: fade(0.07) });
            out.ops.push(Op::Text { s: spec.fmt.show(*t), st: axis, at: [x0 + AXIS_W - 8.0, ty], align: Align::Right, clip: None });
        }
        // restarts, dashed 3 and 3
        for ms in &spec.reboots {
            let rx = xpx(*ms);
            let mut dy = 0.0;
            while dy < PLOT_H {
                out.ops.push(Op::Fill { r: Rect { x: rx - 0.5, y: area.y + dy, w: 1.0, h: 3.0f32.min(PLOT_H - dy) }, radius: 0.0, colour: [1.0, 107.0 / 255.0, 94.0 / 255.0, 0.55] });
                dy += 6.0;
            }
        }
        for (i, runs) in d.runs.iter().enumerate() {
            for run in runs {
                out.ops.push(Op::Stroke { pts: run.iter().map(|p| [area.x + p[0] * area.w, area.y + p[1] * PLOT_H]).collect(), width: 1.6, colour: line_colour(i), miter: false });
            }
        }
        // the time along the bottom, on whole local hours (or days)
        for t in series::time_ticks(e.min_ms, e.max_ms, 4, offset_min(e.max_ms)) {
            out.ops.push(Op::Text { s: time_label(t, e.max_ms - e.min_ms), st: axis, at: [xpx(t), area.bottom() + 4.0 + 11.0 * lh() / 2.0], align: Align::Centre, clip: None });
        }
        // the read-out: a cursor, a dot on each line, the tip beside it (left of it past 60 %)
        let r = c.readout();
        if let Some(s) = r.snap {
            let cx = xpx(s);
            out.ops.push(Op::Fill { r: Rect { x: cx - 0.5, y: area.y, w: 1.0, h: PLOT_H }, radius: 0.0, colour: fade(0.35) });
            let at = e.min_ms + c.hover.unwrap_or(0.0).clamp(0.0, 1.0) as f64 * (e.max_ms - e.min_ms);
            for (i, l) in spec.lines.iter().enumerate() {
                if let Some(p) = series::nearest(&l.points, at, series::GAP_MS) {
                    let (dx, dy) = (xpx(p.at_ms), ypx(p.value.unwrap_or(0.0)));
                    out.ops.push(Op::Fill { r: Rect { x: dx - 6.0, y: dy - 6.0, w: 12.0, h: 12.0 }, radius: 6.0, colour: [0.0, 0.0, 0.0, 0.6] });
                    out.ops.push(Op::Fill { r: Rect { x: dx - 4.0, y: dy - 4.0, w: 8.0, h: 8.0 }, radius: 4.0, colour: line_colour(i) });
                }
            }
            // each tip line in the style it is drawn in: the time faint, values bold (a pair's
            // key regular in its colour), the split smaller and faint (review C)
            let n = spec.lines.len();
            let looks: Vec<(Style, f32)> = (0..r.tip.len())
                .map(|i| match i {
                    0 => (ui::style(12.0, 400, fade(0.6)), 12.0 * 1.45),
                    i if i <= n => (ui::style(12.0, 700, fg), 12.0 * 1.45),
                    _ => (ui::style(11.0, 400, fade(0.6)), 11.0 * 1.45),
                })
                .collect();
            let key_of = |i: usize| (c.pair() && i >= 1 && i <= n).then(|| format!("{} ", spec.lines[i - 1].label));
            let kst = |i: usize| ui::style(12.0, 400, spec.lines[i - 1].tone.colour());
            let widths: Vec<f32> = r
                .tip
                .iter()
                .enumerate()
                .map(|(i, t)| match key_of(i) {
                    Some(k) => ui::width(text, &k, &kst(i)) + ui::width(text, &t[k.len()..], &looks[i].0),
                    None => ui::width(text, t, &looks[i].0),
                })
                .collect();
            let tw = widths.iter().cloned().fold(0.0, f32::max) + 18.0 + 2.0;
            let th = looks.iter().map(|l| l.1).sum::<f32>() + 12.0 + 2.0;
            let left = (cx - area.x) / area.w > 0.6;
            let bx = if left { cx - 10.0 - tw } else { cx + 10.0 };
            let tip = Rect { x: bx, y: area.y + 4.0, w: tw, h: th };
            out.ops.push(Op::Fill { r: tip, radius: 6.0, colour: [20.0 / 255.0, 20.0 / 255.0, 22.0 / 255.0, 0.94] });
            out.ops.push(Op::Border { r: tip, radius: 6.0, colour: ui::LINE });
            let mut ty = tip.y + 7.0;
            for (i, t) in r.tip.iter().enumerate() {
                let (st, row_h) = looks[i];
                let y = ty + (row_h - st.size * lh()) / 2.0;
                match key_of(i) {
                    Some(k) => {
                        out.ops.push(Op::Text { s: k.clone(), st: kst(i), at: [tip.x + 10.0, y], align: Align::Left, clip: None });
                        out.ops.push(Op::Text { s: t[k.len()..].to_string(), st, at: [tip.x + 10.0 + ui::width(text, &k, &kst(i)), y], align: Align::Left, clip: None });
                    }
                    None => out.ops.push(Op::Text { s: t.clone(), st, at: [tip.x + 10.0, y], align: Align::Left, clip: None }),
                }
                ty += row_h;
            }
            out.ops.push(Op::El { testid: "trend-tip", key: d.testid.into(), r: tip, text: r.tip.join("\n"), state: Vec::new() });
        }
    }
    out.ops.push(Op::El { testid: d.testid, key: String::new(), r: Rect { x: x0, y: top, w, h: area.bottom() + XAXIS_H - top }, text: d.drift.1.clone(), state: Vec::new() });
    out.hits.push((area, PanelTap::Settings(crate::settings::SetTap::ScrubAt { chart: d.testid, x0: area.x, w: area.w })));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn minutes(m: f64) -> f64 {
        m * 60_000.0
    }

    fn net_spec() -> Spec {
        let sample = |at: f64, rx: f64, tx: f64| super::super::Sample { at_ms: at, network: vec![("eth0".into(), Some(rx * 1e6 / 8.0), Some(tx * 1e6 / 8.0))], ..Default::default() };
        Spec {
            title: "Network".into(),
            unit: " Mbit/s",
            noise_floor: 0.5,
            min_span: 1.0,
            floor: Some(0.0),
            fmt: Fmt::Mbit,
            tone: Level::Ok,
            lines: vec![
                Line { label: "Down".into(), tone: Tone::Rx, points: vec![Point { at_ms: 0.0, value: Some(4.0) }, Point { at_ms: minutes(1.0), value: Some(8.0) }] },
                Line { label: "Up".into(), tone: Tone::Tx, points: vec![Point { at_ms: 0.0, value: Some(0.5) }, Point { at_ms: minutes(1.0), value: Some(1.0) }] },
            ],
            reboots: Vec::new(),
            network: Some(std::sync::Arc::new(vec![sample(0.0, 4.0, 0.5), sample(minutes(1.0), 8.0, 1.0)])),
        }
    }

    fn laid(c: &Chart) -> Laid {
        let mut l = Laid::default();
        place(&mut l, &mut Text::new(1.0), c, 0.0, 0.0, 600.0);
        l
    }

    // TrendChart.test.tsx, the numbers
    #[test]
    fn the_network_chart_draws_two_lines_with_their_latest_values() {
        let c = Chart::new(net_spec());
        assert_eq!(c.testid(), "trend-network");
        assert_eq!(c.data.0.now, vec!["Down 8.00 Mbit/s".to_string(), "Up 1.00 Mbit/s".to_string()]);
        let strokes: Vec<[f32; 4]> = laid(&c).ops.iter().filter_map(|o| if let Op::Stroke { colour, .. } = o { Some(*colour) } else { None }).collect();
        assert_eq!(strokes, vec![Tone::Rx.colour(), Tone::Tx.colour()]);
        assert!(c.readout().tip.is_empty(), "no finger, no tip");
    }

    #[test]
    fn a_chart_s_scrub_snaps_to_the_nearest_reading_within_5_min() {
        let c = Chart { hover: Some(0.0), ..Chart::new(net_spec()) };
        let r = c.readout();
        assert_eq!(r.snap, Some(0.0));
        assert!(r.tip[1].contains("4.00 Mbit/s") && r.tip[2].contains("500 kbit/s") && r.tip[3].starts_with("eth0: ↓ 4.00 Mbit/s"), "{:?}", r.tip);
        // a gap: the finger inside an outage reads nothing
        let mut s = net_spec();
        s.lines.truncate(1);
        s.network = None;
        s.lines[0].points = vec![Point { at_ms: 0.0, value: Some(1.0) }, Point { at_ms: minutes(60.0), value: Some(2.0) }];
        let base = Chart::new(s);
        assert_eq!(Chart { hover: Some(0.5), ..base.clone() }.readout().snap, None, "30 min from either reading");
        let c = Chart { hover: Some(0.95), ..base };
        assert_eq!(c.readout().snap, Some(minutes(60.0)), "3 min from the last");
        let l = laid(&c);
        let tip = l.ops.iter().find_map(|o| if let Op::El { testid: "trend-tip", r, .. } = o { Some(*r) } else { None }).unwrap();
        assert!((tip.right() - (600.0 - 10.0)).abs() < 0.01, "flipped to the left past 60 %: {tip:?}");
        // the chart's own element spans it from its head (review C)
        let el = l.ops.iter().find_map(|o| if let Op::El { testid: "trend-network", r, .. } = o { Some(*r) } else { None }).unwrap();
        assert_eq!(el.y, 0.0);
        assert!((el.h - height(&c)).abs() < 0.01, "{el:?} {}", height(&c));
    }

    #[test]
    fn a_vertical_drag_on_a_chart_scrolls_the_page() {
        assert_eq!(Scrub::Undecided.moved(3.0, 2.0), Scrub::Undecided, "within the slop");
        assert_eq!(Scrub::Undecided.moved(2.0, 12.0), Scrub::Page);
        assert_eq!(Scrub::Undecided.moved(12.0, 2.0), Scrub::Across);
        assert_eq!(Scrub::Undecided.moved(7.0, 0.0), Scrub::Across, "the recogniser's 6 px");
        assert_eq!(Scrub::Undecided.moved(5.0, 5.0), Scrub::Undecided);
        assert_eq!(Scrub::Across.moved(0.0, 40.0), Scrub::Across, "decided once");
    }

    #[test]
    fn the_axes_are_round_and_the_stats_read_low_avg_high() {
        let s = Spec { lines: vec![Line { label: "T".into(), tone: Tone::Level(Level::Ok), points: vec![Point { at_ms: 0.0, value: Some(41.3) }, Point { at_ms: minutes(60.0), value: Some(63.8) }] }], fmt: Fmt::Temp, unit: "°C", noise_floor: 0.5, min_span: 10.0, floor: None, network: None, ..net_spec() };
        let c = Chart::new(s);
        assert_eq!(c.data.0.ticks, vec![40.0, 50.0, 60.0, 70.0]);
        assert_eq!(c.data.0.stats.as_deref(), Some("low 41.3°C avg 52.5°C high 63.8°C"));
        assert_eq!(c.data.0.now, vec!["63.8°C".to_string()]);
        assert_eq!(time_label(0.0, 48.0 * 3_600_000.0).split(' ').count(), 2, "a day and its date over 36 h");
    }

    #[test]
    fn review_c_a_week_of_readings_is_thinned_to_what_a_plot_shows() {
        // 7 days at 30 s: 20,160 readings, a spike kept
        let pts: Vec<Point> = (0..20_160).map(|i| Point { at_ms: i as f64 * 30_000.0, value: Some(if i == 10_000 { 99.0 } else { 40.0 + (i % 7) as f64 }) }).collect();
        let s = Spec { lines: vec![Line { label: "T".into(), tone: Tone::Level(Level::Ok), points: pts }], fmt: Fmt::Temp, unit: "°C", min_span: 10.0, floor: None, network: None, ..net_spec() };
        let c = Chart::new(s);
        let n: usize = c.data.0.runs[0].iter().map(|r| r.len()).sum();
        assert!(n <= 2 * 1024 + 2, "{n} points");
        let top = c.data.0.runs[0][0].iter().map(|p| p[1]).fold(f32::MAX, f32::min);
        let spike = 1.0 - ((99.0 - c.data.0.extent.unwrap().min) / (c.data.0.extent.unwrap().max - c.data.0.extent.unwrap().min)) as f32;
        assert!((top - spike).abs() < 1e-4, "the spike survives: {top} {spike}");
        // the tip is measured in the bold it is drawn in
        let c = Chart { hover: Some(0.5), ..c };
        let l = laid(&c);
        let tip = l.ops.iter().find_map(|o| if let Op::El { testid: "trend-tip", r, .. } = o { Some(*r) } else { None }).unwrap();
        let value = c.readout().tip[1].clone();
        let bold = ui::width(&mut Text::new(1.0), &value, &ui::style(12.0, 700, ui::FG));
        assert!(tip.w >= bold + 20.0 - 0.01);
    }
}
