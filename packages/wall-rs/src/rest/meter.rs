//! The resting meters (F15.1, F15.3–F15.6; web rest/MeterCanvas.tsx, meters.ts, serverMeter.ts):
//! two VU needles or a 48-bar spectrum, from the server's level feed (ruling 4), drawn with the
//! wall's own quads at up to 30 frames a second and none once still (ruling 8).

use crate::geom::Rect;
use crate::text::Style;

/// One frame of the server's feed: left and right RMS, and 48 bands (0..1).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MeterFrame {
    pub left: f32,
    pub right: f32,
    pub bands: Vec<f32>,
}

/// A frame older than this is silence: the server stopped sending, so the meter rests.
pub const STALE_MS: f64 = 500.0;
/// A VU meter's integration time.
pub const VU_TAU_MS: f32 = 300.0;
pub const BARS: usize = 48;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MeterKind {
    Vu,
    Spectrum,
}

/// One step of the needle toward `target` over `dt_ms`, with VU ballistics (F15.5).
pub fn vu_level(prev: f32, target: f32, dt_ms: f32) -> f32 {
    let k = 1.0 - (-dt_ms / (VU_TAU_MS / 3.0)).exp();
    prev + (target - prev) * k
}

/// The server's bands fitted to `n` bars: averaged when narrowing, repeated when widening.
pub fn resample_bands(bands: &[f32], n: usize) -> Vec<f32> {
    if bands.len() == n {
        return bands.to_vec();
    }
    if bands.is_empty() {
        return vec![0.0; n];
    }
    (0..n)
        .map(|i| {
            let a = i * bands.len() / n;
            let b = ((i + 1) * bands.len() / n).max(a + 1);
            bands[a..b].iter().sum::<f32>() / (b - a) as f32
        })
        .collect()
}

/// Whether the feed should be on: resting with music playing on an output. A Sonos too since
/// 2026-10-28: the server works its frames out from the song's file (server meter/sonosMeter.ts).
/// Only "none", no output at all, has nothing to show.
pub fn wanted(resting_playing: bool, sink_kind: &str) -> bool {
    resting_playing && sink_kind != "none"
}

/// Whether the meter is drawn still: only with no output at all. A Sonos moves (see `wanted`).
pub fn still_for(sink_kind: &str) -> bool {
    sink_kind == "none"
}

/// A meter's moving parts.
#[derive(Clone, Debug, PartialEq)]
pub struct Meter {
    pub kind: MeterKind,
    pub still: bool,
    pub needles: [f32; 2],
    pub bars: Vec<f32>,
    pub peaks: Vec<f32>,
    last: Option<(MeterFrame, f64)>,
    /// The frame it last stepped in, and whether it moved then.
    stepped: Option<(u64, bool)>,
}

impl Meter {
    pub fn new(kind: MeterKind, still: bool) -> Meter {
        Meter { kind, still, needles: [0.0; 2], bars: vec![0.0; BARS], peaks: vec![0.0; BARS], last: None, stepped: None }
    }
    /// Take a frame; true if it differs from the last enough to be worth a frame, or the last had
    /// gone stale (the meter fell to rest under it).
    pub fn push(&mut self, f: MeterFrame, now_ms: f64) -> bool {
        let differs = |a: &MeterFrame, b: &MeterFrame| (a.left - b.left).abs() >= 0.001 || (a.right - b.right).abs() >= 0.001 || a.bands.len() != b.bands.len() || a.bands.iter().zip(&b.bands).any(|(x, y)| (x - y).abs() >= 0.001);
        let worth = self.last.as_ref().is_none_or(|(l, at)| now_ms - at > STALE_MS || differs(l, &f));
        self.last = Some((f, now_ms));
        worth
    }
    /// The latest frame if fresh enough to believe.
    pub fn fresh(&self, now_ms: f64) -> Option<&MeterFrame> {
        self.last.as_ref().filter(|(_, at)| now_ms - at <= STALE_MS).map(|(f, _)| f)
    }
    /// While the meter shows a fresh frame's level, the ms until that frame goes stale (when the
    /// meter must step again to fall to rest, though nothing else moves); None once at rest.
    pub fn stale_in(&self, now_ms: f64) -> Option<f64> {
        if self.still {
            return None;
        }
        let (_, at) = self.last.as_ref()?;
        let up = self.needles.iter().chain(&self.bars).chain(&self.peaks).any(|v| *v > 0.0);
        let left = at + STALE_MS - now_ms;
        (up && left >= 0.0).then_some(left + 1.0)
    }
    /// `step`, once in frame `frame`: a second call in the same frame moves nothing and says
    /// what the first did.
    pub fn step_frame(&mut self, frame: u64, now_ms: f64, dt_ms: f32) -> bool {
        if let Some((_, moved)) = self.stepped.filter(|(f, _)| *f == frame) {
            return moved;
        }
        let moved = self.step(now_ms, dt_ms);
        self.stepped = Some((frame, moved));
        moved
    }
    /// Whether the feed really went stale at `now_ms` with the meter still up: the stale wake
    /// draws only then (a steady level still coming draws nothing, review C).
    pub fn gone_stale(&self, now_ms: f64) -> bool {
        !self.still && self.last.is_some() && self.fresh(now_ms).is_none() && self.needles.iter().chain(&self.bars).chain(&self.peaks).any(|v| *v > 0.0)
    }
    /// Move the needles, bars and peaks on by `dt_ms` at `now_ms`; true while anything still moves.
    pub fn step(&mut self, now_ms: f64, dt_ms: f32) -> bool {
        if self.still {
            return false;
        }
        // less than this is less than a pixel on the panel: silence, and rest
        const EPS: f32 = 0.001;
        let quiet = |v: f32| if v < EPS { 0.0 } else { v };
        let f = self.fresh(now_ms).cloned();
        let target = [f.as_ref().map_or(0.0, |f| quiet(f.left)), f.as_ref().map_or(0.0, |f| quiet(f.right))];
        let mut moved = false;
        for (n, t) in self.needles.iter_mut().zip(target) {
            let next = vu_level(*n, t, dt_ms);
            let next = if (next - t).abs() < EPS { t } else { next };
            moved |= (next - *n).abs() > 0.0;
            *n = next;
        }
        let bars: Vec<f32> = resample_bands(f.as_ref().map_or(&[][..], |f| &f.bands[..]), BARS).into_iter().map(quiet).collect();
        moved |= bars.iter().zip(&self.bars).any(|(a, b)| (a - b).abs() >= EPS);
        self.bars = bars;
        for (p, b) in self.peaks.iter_mut().zip(&self.bars) {
            let next = b.max(*p - dt_ms / 1500.0).max(0.0);
            moved |= (next - *p).abs() > 0.0;
            *p = next;
        }
        moved
    }
}

/// What a meter is drawn with.
#[derive(Clone, Debug, PartialEq)]
pub enum Prim {
    /// A rounded rect of plain colour.
    Rect { r: Rect, radius: f32, colour: [f32; 4] },
    /// A straight stroke from `a` to `b`, `width` wide, its ends rounded (the canvas's round caps).
    Line { a: [f32; 2], b: [f32; 2], width: f32, colour: [f32; 4] },
    /// A stroke along a circle about `c` from angle `from` to `to` (canvas angles), round-capped.
    Arc { c: [f32; 2], r: f32, from: f32, to: f32, width: f32, colour: [f32; 4] },
    /// Words centred across `at[0]`, their baseline on `at[1]` (the canvas's fillText).
    Text { s: String, st: Style, at: [f32; 2] },
}

/// An arc as joined chords, each within a quarter pixel of the circle (finer is not seen).
pub fn arc_chords(c: [f32; 2], r: f32, from: f32, to: f32) -> Vec<([f32; 2], [f32; 2])> {
    let step = 2.0 * (1.0 - 0.25 / r.max(0.25)).acos();
    let n = (((to - from).abs() / step.max(1e-3)).ceil() as usize).max(1);
    let at = |i: usize| {
        let a = from + (to - from) * i as f32 / n as f32;
        [c[0] + a.cos() * r, c[1] + a.sin() * r]
    };
    (0..n).map(|i| (at(i), at(i + 1))).collect()
}

/// One cream VU face in `r` with its needle at `level` (F15.5).
pub fn vu_face(r: Rect, level: f32, label: &str) -> Vec<Prim> {
    use std::f32::consts::PI;
    let ink = [0x2a as f32 / 255.0, 0x26 as f32 / 255.0, 0x22 as f32 / 255.0, 1.0];
    let red = [0xc0 as f32 / 255.0, 0x39 as f32 / 255.0, 0x2b as f32 / 255.0, 1.0];
    let pad = r.w.min(r.h) * 0.06;
    let f = Rect { x: r.x + pad, y: r.y + pad, w: r.w - 2.0 * pad, h: r.h - 2.0 * pad };
    let mut out = vec![Prim::Rect { r: f, radius: 14.0, colour: [0xef as f32 / 255.0, 0xe6 as f32 / 255.0, 0xcf as f32 / 255.0, 1.0] }];
    // the needle sweeps a quarter turn, 45° either side of straight up; the dial is centred
    let rad = (f.w * 0.62).min(f.h * 0.72);
    let (cx, cy) = (f.x + f.w / 2.0, f.y + f.h / 2.0 + rad / 2.0);
    let (from, to) = (PI * 1.25, PI * 1.75);
    let red_at = from + (to - from) * 0.72;
    out.push(Prim::Arc { c: [cx, cy], r: rad, from, to: red_at, width: 3.0, colour: ink });
    out.push(Prim::Arc { c: [cx, cy], r: rad, from: red_at, to, width: 3.0, colour: red });
    for i in 0..=10 {
        let a = from + (to - from) * i as f32 / 10.0;
        let len = if i % 5 == 0 { 16.0 } else { 10.0 };
        let (c, s) = (a.cos(), a.sin());
        out.push(Prim::Line { a: [cx + c * rad, cy + s * rad], b: [cx + c * (rad - len), cy + s * (rad - len)], width: 3.0, colour: if a > red_at { red } else { ink } });
    }
    let st = crate::ui::style((f.h * 0.06).round(), 600, ink);
    out.push(Prim::Text { s: format!("VU  {label}"), st, at: [cx, cy - rad * 0.42] });
    let a = from + (to - from) * level.clamp(0.0, 1.0);
    let black = [0x11 as f32 / 255.0, 0x11 as f32 / 255.0, 0x11 as f32 / 255.0, 1.0];
    out.push(Prim::Line { a: [cx, cy], b: [cx + a.cos() * rad * 1.02, cy + a.sin() * rad * 1.02], width: 2.5, colour: black });
    out.push(Prim::Rect { r: Rect { x: cx - 6.0, y: cy - 6.0, w: 12.0, h: 12.0 }, radius: 6.0, colour: black });
    out
}

/// The spectrum's level colours, by height up the bar (the owner, 2026-10-28): green to 60 %, amber to
/// 85 %, red above -- the red the VU dial's own.
pub const SPECTRUM_GREEN: [f32; 4] = [127.0 / 255.0, 199.0 / 255.0, 154.0 / 255.0, 0.85];
pub const SPECTRUM_AMBER: [f32; 4] = [0xe0 as f32 / 255.0, 0xa8 as f32 / 255.0, 0x48 as f32 / 255.0, 0.9];
pub const SPECTRUM_RED: [f32; 4] = [0xc0 as f32 / 255.0, 0x39 as f32 / 255.0, 0x2b as f32 / 255.0, 0.95];
const SPECTRUM_BANDS: [(f32, f32, [f32; 4]); 3] = [(0.0, 0.6, SPECTRUM_GREEN), (0.6, 0.85, SPECTRUM_AMBER), (0.85, 1.0, SPECTRUM_RED)];

/// The height of the label strip under the spectrum's bars in a box `h` high.
pub fn spectrum_strip(h: f32) -> f32 {
    (h * 0.08).clamp(16.0, 30.0)
}

/// The Hz marks under the spectrum, on the bands' log scale (server meter/levels.ts, 40 Hz-16 kHz).
const SPECTRUM_MARKS: [(&str, f32); 4] = [("125", 125.0), ("500", 500.0), ("2k", 2000.0), ("8k", 8000.0)];

/// The dB marks up the spectrum's side: its bars are -70 to 0 dB (server meter/levels.ts).
const SPECTRUM_DB: [(&str, f32); 4] = [("0 dB", 0.0), ("-20", -20.0), ("-40", -40.0), ("-60", -60.0)];

/// The spectrum's bars, in their level colours, and their peak caps in `r` (F15.6), standing on a
/// strip that says where the bass and treble are: "Bass" and "Treble" at the two ends and Hz marks
/// between (the owner, 2026-10-28); dB marks up the left with faint guides behind the bars (the owner, 2026-10-29).
pub fn spectrum(r: Rect, bars: &[f32], peaks: &[f32]) -> Vec<Prim> {
    let strip = spectrum_strip(r.h);
    let st = crate::ui::style((strip * 0.62).round(), 500, [242.0 / 255.0, 239.0 / 255.0, 232.0 / 255.0, 0.6]);
    // the bars and Hz marks right of a gutter wide enough for "0 dB"
    let gutter = st.size * 2.6;
    let plot = Rect { x: r.x + gutter, w: r.w - gutter, ..r };
    let bw = plot.w / bars.len().max(1) as f32;
    let floor = r.bottom() - strip;
    let full = (r.h - strip) * 0.92;
    let mut out = Vec::with_capacity(bars.len() * 4 + 14);
    for (label, db) in SPECTRUM_DB {
        let y = floor - (db + 70.0) / 70.0 * full;
        out.push(Prim::Line { a: [plot.x + bw * 0.15, y], b: [plot.right(), y], width: 1.0, colour: [242.0 / 255.0, 239.0 / 255.0, 232.0 / 255.0, 0.12] });
        out.push(Prim::Text { s: label.into(), st, at: [r.x + gutter / 2.0, y + st.size * 0.35] });
    }
    for (i, (v, p)) in bars.iter().zip(peaks).enumerate() {
        let x = plot.x + i as f32 * bw + bw * 0.15;
        for (lo, hi, colour) in SPECTRUM_BANDS {
            let h = (v.min(hi) - lo) * full;
            if h > 0.0 {
                out.push(Prim::Rect { r: Rect { x, y: floor - lo * full - h, w: bw * 0.7, h }, radius: 0.0, colour });
            }
        }
        out.push(Prim::Rect { r: Rect { x, y: floor - p * full - 3.0, w: bw * 0.7, h: 2.0 }, radius: 0.0, colour: [242.0 / 255.0, 239.0 / 255.0, 232.0 / 255.0, 0.9] });
    }
    let base = r.bottom() - strip * 0.25;
    // the words are centred like every label, so placed by their rough width to sit inside the ends
    let half = |w: &str| w.len() as f32 * st.size * 0.3;
    out.push(Prim::Text { s: "Bass".into(), st, at: [plot.x + 4.0 + half("Bass"), base] });
    for (label, hz) in SPECTRUM_MARKS {
        out.push(Prim::Text { s: label.into(), st, at: [plot.x + plot.w * (hz / 40.0).ln() / 400f32.ln(), base] });
    }
    out.push(Prim::Text { s: "Treble".into(), st, at: [plot.right() - 4.0 - half("Treble"), base] });
    out
}

/// The left gutter the spectrum keeps for its dB marks in a box `h` high.
#[cfg(test)]
fn spectrum_gutter(h: f32) -> f32 {
    (spectrum_strip(h) * 0.62).round() * 2.6
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f32, b: f32) -> bool {
        (a - b).abs() < 1e-3
    }

    #[test]
    fn vu_ballistics_match_the_web() {
        // meters.test.ts
        let one = vu_level(0.0, 1.0, 16.0);
        assert!(one > 0.0 && one < 0.2);
        let mut v = 0.0;
        for _ in 0..60 {
            v = vu_level(v, 1.0, 16.0);
        }
        assert!(v > 0.99);
        assert!(vu_level(1.0, 0.0, 16.0) < 1.0 && vu_level(1.0, 0.0, 16.0) > 0.8, "falls back the same way");
    }

    #[test]
    fn bands_resample_as_the_web() {
        // serverMeter.test.ts
        assert_eq!(resample_bands(&[0.2, 0.4], 2), vec![0.2, 0.4]);
        let r = resample_bands(&[0.2, 0.4, 0.6, 0.8], 2);
        assert!(close(r[0], 0.3) && close(r[1], 0.7));
        assert_eq!(resample_bands(&[0.5], 3), vec![0.5, 0.5, 0.5]);
        assert_eq!(resample_bands(&[], 2), vec![0.0, 0.0]);
    }

    #[test]
    fn the_vu_face_is_drawn_as_meter_canvas_draws_it() {
        let r = Rect { x: 0.0, y: 0.0, w: 600.0, h: 600.0 };
        let p = vu_face(r, 0.0, "L");
        // the face: 6 % in, cream, radius 14
        let pad = 600.0 * 0.06;
        assert!(matches!(p[0], Prim::Rect { r: f, radius, colour } if f == Rect { x: pad, y: pad, w: 600.0 - 2.0 * pad, h: 600.0 - 2.0 * pad } && radius == 14.0 && colour == [0xef as f32 / 255.0, 0xe6 as f32 / 255.0, 0xcf as f32 / 255.0, 1.0]));
        let fw = 600.0 - 2.0 * pad;
        let rad = (fw * 0.62_f32).min(fw * 0.72);
        let (cx, cy) = (pad + fw / 2.0, pad + fw / 2.0 + rad / 2.0);
        // 11 ticks, long at 0, 5 and 10; red past 72 %
        let ticks: Vec<(f32, [f32; 4])> = p.iter().filter_map(|x| match x { Prim::Line { a, b, width, colour, .. } if *width == 3.0 => Some((((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt(), *colour)), _ => None }).collect();
        assert_eq!(ticks.len(), 11);
        assert!(close(ticks[0].0, 16.0) && close(ticks[1].0, 10.0) && close(ticks[5].0, 16.0) && close(ticks[10].0, 16.0));
        let red = [0xc0 as f32 / 255.0, 0x39 as f32 / 255.0, 0x2b as f32 / 255.0, 1.0];
        assert_eq!(ticks.iter().filter(|t| t.1 == red).count(), 3, "ticks 8, 9 and 10 sit past 72 %");
        // the arc: dark to 72 %, red after, 3 wide, about the pivot
        let arcs: Vec<(f32, f32, [f32; 4])> = p.iter().filter_map(|x| match x { Prim::Arc { c, r: ar, from, to, width, colour } if *width == 3.0 && close(c[0], cx) && close(c[1], cy) && close(*ar, rad) => Some((*from, *to, *colour)), _ => None }).collect();
        let (lo, hi) = (std::f32::consts::PI * 1.25, std::f32::consts::PI * 1.75);
        let mid = lo + (hi - lo) * 0.72;
        assert_eq!(arcs.len(), 2);
        assert!(close(arcs[0].0, lo) && close(arcs[0].1, mid) && arcs[0].2 == [0x2a as f32 / 255.0, 0x26 as f32 / 255.0, 0x22 as f32 / 255.0, 1.0]);
        assert!(close(arcs[1].0, mid) && close(arcs[1].1, hi) && arcs[1].2 == red);
        // the needle: #111, 2.5 wide, 1.02 r long, from the pivot; at 0 it points up-left (1.25 π)
        let needle = |level: f32| -> [f32; 2] {
            let p = vu_face(r, level, "L");
            p.iter().find_map(|x| match x { Prim::Line { b, width, .. } if *width == 2.5 => Some(*b), _ => None }).unwrap()
        };
        let a = std::f32::consts::PI * 1.25;
        let n0 = needle(0.0);
        assert!(close(n0[0], cx + a.cos() * rad * 1.02) && close(n0[1], cy + a.sin() * rad * 1.02));
        let n1 = needle(1.0);
        assert!(close(n1[0], cx + (std::f32::consts::PI * 1.75).cos() * rad * 1.02), "full: up-right");
        assert_eq!(needle(1.7), n1, "clamped");
        // the label and the pivot
        assert!(p.iter().any(|x| matches!(x, Prim::Text { s, st, at } if s == "VU  L" && st.weight == 600 && st.size == (fw * 0.06).round() && close(at[1], cy - 0.42 * rad))));
        assert!(p.iter().any(|x| matches!(x, Prim::Rect { r, radius, .. } if close(r.w, 12.0) && close(*radius, 6.0))));
    }

    #[test]
    fn the_spectrum_says_where_bass_and_treble_are() {
        // The owner, 2026-10-28: "no indication of bass, treble and so on" -- both words and Hz marks
        let r = Rect { x: 100.0, y: 0.0, w: 1000.0, h: 400.0 };
        let p = spectrum(r, &vec![1.0; BARS], &vec![0.0; BARS]);
        let texts: Vec<(&str, [f32; 2])> = p.iter().filter_map(|x| match x { Prim::Text { s, at, .. } => Some((s.as_str(), *at)), _ => None }).skip(4).collect();
        let names: Vec<&str> = texts.iter().map(|t| t.0).collect();
        assert_eq!(names, ["Bass", "125", "500", "2k", "8k", "Treble"], "after the dB marks");
        // each mark under its frequency on the bars' log scale, 40 Hz to 16 kHz, right of the dB gutter
        let g = spectrum_gutter(400.0);
        for (label, hz) in [("125", 125.0f32), ("500", 500.0), ("2k", 2000.0), ("8k", 8000.0)] {
            let x = texts.iter().find(|t| t.0 == label).unwrap().1[0];
            assert!(close(x, 100.0 + g + (1000.0 - g) * (hz / 40.0).ln() / 400f32.ln()), "{label} at {x}");
        }
        // the words inside the bars' span at its two ends, every label on one baseline inside it
        let (bass, treble) = (texts[0].1, texts[5].1);
        assert!(bass[0] > 100.0 + g && bass[0] < 160.0 + g && treble[0] < 1100.0 && treble[0] > 1040.0);
        assert!(texts.iter().all(|t| close(t.1[1], bass[1]) && t.1[1] < 400.0));
        // and the bars stand on the strip above them
        let lowest = p.iter().filter_map(|x| match x { Prim::Rect { r: b, .. } if b.h > 2.0 => Some(b.bottom()), _ => None }).fold(0.0f32, f32::max);
        assert!(lowest < bass[1] - 10.0, "bars end at {lowest}, labels at {}", bass[1]);
    }

    #[test]
    fn the_spectrum_has_a_db_scale_up_its_side() {
        // The owner, 2026-10-29: "the Y axis on the spectrum is missing" -- the bars are dB, -70 to 0
        let r = Rect { x: 100.0, y: 0.0, w: 1000.0, h: 400.0 };
        let p = spectrum(r, &vec![1.0; BARS], &vec![0.0; BARS]);
        let strip = spectrum_strip(400.0);
        let (floor, full) = (400.0 - strip, (400.0 - strip) * 0.92);
        let first_bar = p.iter().filter_map(|x| match x { Prim::Rect { r: b, .. } if b.h > 2.0 => Some(b.x), _ => None }).fold(f32::MAX, f32::min);
        for (label, db) in [("0 dB", 0.0f32), ("-20", -20.0), ("-40", -40.0), ("-60", -60.0)] {
            let y = floor - (db + 70.0) / 70.0 * full;
            let at = p.iter().find_map(|x| match x { Prim::Text { s, at, .. } if s == label => Some(*at), _ => None }).unwrap_or_else(|| panic!("{label}"));
            assert!(at[0] > 100.0 && at[0] < first_bar, "{label} left of the bars, at {}", at[0]);
            assert!((at[1] - y).abs() < 12.0, "{label} beside its level: {} vs {y}", at[1]);
            // a faint guide across behind the bars
            assert!(p.iter().any(|x| matches!(x, Prim::Line { a, b, colour, .. } if close(a[1], y) && close(b[1], y) && a[0] >= first_bar - 1.0 && close(b[0], 1100.0) && colour[3] < 0.2)), "{label}'s guide");
        }
        let first_line = p.iter().position(|x| matches!(x, Prim::Line { .. })).unwrap();
        let first_rect = p.iter().position(|x| matches!(x, Prim::Rect { .. })).unwrap();
        assert!(first_line < first_rect, "the guides under the bars");
    }

    #[test]
    fn a_tall_spectrum_bar_is_green_then_amber_then_red_by_height() {
        // The owner, 2026-10-28: "should it not have level colours" -- an analyser's bands by height
        let r = Rect { x: 0.0, y: 0.0, w: 480.0, h: 1000.0 };
        let strip = spectrum_strip(1000.0);
        let (floor, full) = (1000.0 - strip, (1000.0 - strip) * 0.92);
        let mut bars = vec![0.0; BARS];
        bars[0] = 1.0;
        bars[1] = 0.5;
        let p = spectrum(r, &bars, &vec![0.0; BARS]);
        let of = |x0: f32| -> Vec<(f32, f32, [f32; 4])> {
            p.iter().filter_map(|x| match x { Prim::Rect { r: b, colour, .. } if close(b.x, x0) && b.h > 2.0 => Some((b.y, b.h, *colour)), _ => None }).collect()
        };
        let gut = spectrum_gutter(1000.0);
        let bw = (480.0 - gut) / 48.0;
        let tall = of(gut + 0.15 * bw);
        assert_eq!(tall.len(), 3, "a full bar: three bands {tall:?}");
        let (g, a, red) = (SPECTRUM_GREEN, SPECTRUM_AMBER, SPECTRUM_RED);
        assert!(tall.iter().any(|t| t.2 == g && close(t.1, full * 0.6) && close(t.0 + t.1, floor)));
        assert!(tall.iter().any(|t| t.2 == a && close(t.1, full * 0.25)));
        assert!(tall.iter().any(|t| t.2 == red && close(t.1, full * 0.15) && close(t.0, floor - full)));
        let half = of(gut + bw + 0.15 * bw);
        assert_eq!(half.len(), 1, "a half bar is green only");
        assert_eq!(half[0].2, g);
    }

    #[test]
    fn spectrum_bars_and_falling_peaks() {
        let r = Rect { x: 100.0, y: 60.0, w: 480.0, h: 600.0 };
        let mut bars = vec![0.0; BARS];
        bars[0] = 0.5;
        let peaks = bars.clone();
        let p = spectrum(r, &bars, &peaks);
        let g = spectrum_gutter(600.0);
        let bw = (480.0 - g) / 48.0;
        let strip = spectrum_strip(600.0);
        let (floor, full) = (660.0 - strip, (600.0 - strip) * 0.92);
        assert!(p.iter().any(|x| matches!(x, Prim::Rect { r: b, colour, .. } if close(b.x, 100.0 + g + 0.15 * bw) && close(b.w, 0.7 * bw) && close(b.h, 0.5 * full) && close(b.bottom(), floor) && *colour == SPECTRUM_GREEN)));
        assert!(p.iter().any(|x| matches!(x, Prim::Rect { r: c, colour, .. } if close(c.h, 2.0) && close(c.y, floor - 0.5 * full - 3.0) && *colour == [242.0 / 255.0, 239.0 / 255.0, 232.0 / 255.0, 0.9])));
        // the peak falls 1/1500 per ms
        let mut m = Meter::new(MeterKind::Spectrum, false);
        let mut f = MeterFrame { left: 0.0, right: 0.0, bands: vec![0.0; 48] };
        f.bands[0] = 0.8;
        m.push(f.clone(), 0.0);
        m.step(0.0, 16.0);
        assert!(close(m.peaks[0], 0.8));
        f.bands[0] = 0.0;
        m.push(f, 100.0);
        m.step(100.0, 300.0);
        assert!(close(m.peaks[0], 0.8 - 300.0 / 1500.0));
    }

    #[test]
    fn a_stale_feed_rests_the_needles_and_then_draws_nothing() {
        // ruling 8: frames older than 500 ms read as silence; once settled, no more frames
        let mut m = Meter::new(MeterKind::Vu, false);
        m.push(MeterFrame { left: 0.8, right: 0.6, bands: vec![] }, 0.0);
        assert!(m.fresh(STALE_MS).is_some() && m.fresh(STALE_MS + 1.0).is_none());
        let mut now = 0.0;
        while now < 300.0 {
            assert!(m.step(now, 33.0));
            now += 33.0;
        }
        assert!(m.needles[0] > 0.5);
        now = 600.0; // stale now
        let mut n = 0;
        while m.step(now, 33.0) {
            now += 33.0;
            n += 1;
            assert!(n < 200, "it settles");
        }
        assert!(m.needles[0] < 0.01 && m.needles[1] < 0.01);
        assert!(!m.step(now + 33.0, 33.0), "and stays still");
    }

    #[test]
    fn a_settled_meter_on_a_fresh_frame_wants_a_frame_when_it_goes_stale() {
        // review B: the needles settle within 500 ms and the frames stop; the stale step must still run
        let mut m = Meter::new(MeterKind::Vu, false);
        m.push(MeterFrame { left: 0.1, right: 0.1, bands: vec![] }, 0.0);
        let mut now = 0.0;
        while m.step(now, 33.0) {
            now += 33.0;
        }
        assert!(now < STALE_MS && m.needles[0] > 0.05, "settled on the level while fresh");
        let due = m.stale_in(now).expect("a frame wanted at the stale time");
        assert!((due - (STALE_MS + 1.0 - now)).abs() < 1.0);
        now += due;
        assert!(m.step(now, 33.0), "then the needles fall");
        while m.step(now, 33.0) {
            now += 33.0;
        }
        assert_eq!(m.stale_in(now + STALE_MS), None, "at rest: nothing more");
        assert_eq!(Meter::new(MeterKind::Vu, true).stale_in(0.0), None, "a still meter: nothing");
    }

    #[test]
    fn a_steady_level_still_coming_is_not_stale() {
        // review C: the stale wake draws only when the feed really went stale
        let mut m = Meter::new(MeterKind::Vu, false);
        let f = MeterFrame { left: 0.3, right: 0.3, bands: vec![] };
        m.push(f.clone(), 0.0);
        let mut now = 0.0;
        while m.step(now, 33.0) {
            now += 33.0;
            m.push(f.clone(), now);
        }
        let at = m.stale_in(now).unwrap() + now;
        m.push(f.clone(), at - 10.0); // a steady frame just before
        assert!(!m.gone_stale(at), "fresh again: nothing to draw");
        assert!(m.gone_stale(at - 10.0 + STALE_MS + 1.0));
        assert!(!Meter::new(MeterKind::Vu, false).gone_stale(10_000.0), "at rest: nothing");
    }

    #[test]
    fn a_frame_like_one_gone_stale_is_worth_a_frame() {
        // review B: a steady level that comes back after a gap draws again
        let mut m = Meter::new(MeterKind::Vu, false);
        let f = MeterFrame { left: 0.5, right: 0.5, bands: vec![] };
        m.push(f.clone(), 0.0);
        assert!(!m.push(f.clone(), 100.0));
        assert!(m.push(f, 100.0 + STALE_MS + 1.0), "the last was stale");
    }

    #[test]
    fn the_arc_is_cut_only_as_fine_as_the_eye_sees() {
        // review B: chords within a quarter pixel of the circle, not every 6 px
        use std::f32::consts::PI;
        let (c, r) = ([100.0, 400.0], 300.0);
        let chords = arc_chords(c, r, PI * 1.25, PI * 1.75);
        assert!(chords.len() <= 20, "{}", chords.len());
        let step = PI * 0.5 / chords.len() as f32;
        assert!(r * (1.0 - (step / 2.0).cos()) <= 0.25, "sagitta");
        assert!(close(chords[0].0[0], c[0] + (PI * 1.25).cos() * r) && close(chords.last().unwrap().1[1], c[1] + (PI * 1.75).sin() * r));
        assert!(chords.windows(2).all(|w| w[0].1 == w[1].0), "joined");
    }

    #[test]
    fn a_meter_steps_once_a_frame() {
        // review B: a scene built twice in a frame (the glyph atlas filled) steps it once
        let mut m = Meter::new(MeterKind::Vu, false);
        m.push(MeterFrame { left: 0.8, right: 0.8, bands: vec![] }, 0.0);
        assert!(m.step_frame(1, 0.0, 33.0));
        let once = m.needles;
        assert!(m.step_frame(1, 0.0, 33.0), "still moving");
        assert_eq!(m.needles, once, "not twice");
        m.step_frame(2, 33.0, 33.0);
        assert!(m.needles[0] > once[0]);
    }

    #[test]
    fn a_sonos_meter_asks_for_frames_and_only_no_output_is_still() {
        // a Sonos's frames come from its song's file (2026-10-28); "none" has nothing to show
        assert!(wanted(true, "sonos") && !still_for("sonos"));
        assert!(!wanted(true, "none") && still_for("none"));
        assert!(wanted(true, "local") && !still_for("local"));
        assert!(!wanted(false, "local"), "not resting with music: off");
        let mut m = Meter::new(MeterKind::Vu, true);
        m.push(MeterFrame { left: 1.0, right: 1.0, bands: vec![1.0; 48] }, 0.0);
        assert!(!m.step(0.0, 33.0) && m.needles == [0.0, 0.0], "a still meter never moves");
    }

    #[test]
    fn a_feed_of_silence_draws_nothing() {
        // found on the Mac: a paused output's monitor still sends frames, all zero, 30 a second
        let mut m = Meter::new(MeterKind::Spectrum, false);
        let zero = MeterFrame { left: 0.0, right: 0.0, bands: vec![0.0; 48] };
        let mut now = 0.0;
        m.push(zero.clone(), now);
        assert!(!m.step(now, 33.0), "nothing to move");
        for _ in 0..10 {
            now += 33.0;
            m.push(zero.clone(), now);
            assert!(!m.step(now, 33.0));
        }
        assert!(!m.push(zero.clone(), now + 33.0), "a frame like the last asks for no frame");
        assert!(m.push(MeterFrame { left: 0.5, ..zero.clone() }, now + 66.0), "one that differs does");
        m.push(zero.clone(), now + 99.0);
        // and a hiss far below what can be seen is silence too
        m.push(MeterFrame { left: 0.0004, right: 0.0, bands: vec![0.0003; 48] }, now);
        assert!(!m.step(now, 33.0));
    }
}

