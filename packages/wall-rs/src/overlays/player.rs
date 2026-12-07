//! The player bar on screen (stage 3): the handle while it is tucked (F8.3), and the bar itself.

use crate::bar::{bar_rect, handle_rect, Bar};
use crate::format::mmss;
use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::scene::{Element, Quad, Scene, Tex};
use crate::server::model::PlayerState;
use crate::text::{Style, Text};
use crate::ui;

/// The handle's grabber: 48 × 5, radius 3, 8 px from the bottom, `.3` (`.55` while pressed).
const GRABBER: (f32, f32) = (48.0, 5.0);

/// The tucked bar's handle, while there is a current track and the bar is down.
pub fn draw_handle(scene: &mut Scene, m: &Metrics, bar: &Bar, pressed: bool, now: f64) {
    let strip = handle_rect(m);
    let shown = bar.shown(now);
    if !shown {
        let g = Rect { x: (m.w - GRABBER.0) / 2.0, y: m.h - 8.0 - GRABBER.1, w: GRABBER.0, h: GRABBER.1 };
        // its shadow (0 -1px 4px rgba(0,0,0,.5)), as the chrome's grabber: a dark pad 1 px up
        ui::fill(scene, Rect { y: g.y - 1.0, ..g }, 3.0, [0.0, 0.0, 0.0, 0.5]);
        ui::fill(scene, g, 3.0, [1.0, 1.0, 1.0, if pressed { 0.55 } else { 0.3 }]);
    }
    let mut state = serde_json::Map::new();
    state.insert("expanded".into(), shown.into());
    scene.element(Element { testid: "bar-handle", key: String::new(), rect: strip, text: String::new(), state });
}

/// What the bar holds this frame (F3.3), from the player state.
#[derive(Clone, Debug, PartialEq)]
pub struct BarParts {
    pub art: bool,
    pub title: String,
    pub sub: String,
    pub readout: Readout,
    pub lyrics: bool,
    /// The destination button's label, when the picker is worth showing (F6.3, F6.4).
    pub destination: Option<String>,
    pub volume_fixed: bool,
    /// A podcast episode: the 15 and 30 s skips (F4.6).
    pub skips: bool,
    /// The scrub, absent for a live stream (F4.3).
    pub scrub: bool,
    /// Shuffle and repeat: for music (not a station or an episode).
    pub modes: bool,
}

/// The time, the Live badge, or the error in their place (F3.6–F3.8).
#[derive(Clone, Debug, PartialEq)]
pub enum Readout {
    Time(String),
    Live,
    Error(String),
}

/// Where each item is, by its web testid.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct BarLayout {
    pub items: Vec<(&'static str, Rect)>,
}

impl BarLayout {
    pub fn get(&self, testid: &str) -> Option<Rect> {
        self.items.iter().find(|(t, _)| *t == testid).map(|(_, r)| *r)
    }
}

/// `.now-playing`: padding 0 40, gap 22, a 1 px top border, 19 px (F3.2).
const PAD: f32 = 40.0;
const GAP: f32 = 22.0;
pub const ROUND: f32 = 54.0;
const ART: f32 = 50.0;
/// The volume group: the mute, 12, the 130 px range with Chrome's 2 px margins (F5.1).
const VOL_GAP: f32 = 12.0;
const VOL_BAR: f32 = 130.0;
const VOL_MARGIN: f32 = 2.0;
/// The destination pill: 44 high, padding 0 14, gap 8, at most 220 wide (F6.4).
const DEST_H: f32 = 44.0;
const DEST_PAD: f32 = 14.0;
const DEST_GAP: f32 = 8.0;
const DEST_MAX: f32 = 220.0;

pub fn title_style() -> crate::text::Style {
    ui::style(19.0, 700, ui::FG)
}
pub fn sub_style() -> crate::text::Style {
    ui::style(19.0, 400, [1.0, 1.0, 1.0, 0.5])
}
pub fn time_style() -> crate::text::Style {
    ui::style(18.0, 400, [1.0, 1.0, 1.0, 0.45])
}
pub fn error_style() -> crate::text::Style {
    ui::style(17.0, 400, [0xe0 as f32 / 255.0, 0xa1 as f32 / 255.0, 0x5a as f32 / 255.0, 1.0])
}
pub fn live_style() -> crate::text::Style {
    crate::text::Style { letter_spacing_em: 0.08, uppercase: true, ..ui::style(15.0, 700, ui::ACCENT) }
}
pub fn dest_style() -> crate::text::Style {
    ui::style(15.0, 400, ui::FG)
}
pub fn dest_icon_style() -> crate::text::Style {
    ui::style(15.0, 400, ui::FG) // the button's own 15 px (.np-dest-icon's 20 px is the menu rows')
}
pub fn note_style() -> crate::text::Style {
    ui::style(19.0 * 0.8, 400, [1.0, 1.0, 1.0, 0.7])
}

/// The bar's items, `up` of the way up, in F3.3's order: art, title, sub and the readout from the
/// left; next, the skips, play/pause, previous, the volume, the destination and lyrics from the
/// right. Text is measured by `measure`; the title and sub give way (ellipsised when drawn) before
/// they would run into the right-hand group.
/// A readout's width in figures of one width (tabular, as .np-time's), so what is beside it
/// stays put as the seconds tick (F3.6). The digits draw at their own widths inside it, as the
/// rest clock's do.
fn tabular_width(t: &str, st: &crate::text::Style, measure: &mut dyn FnMut(&str, &crate::text::Style) -> f32) -> f32 {
    let figure = (0..10).map(|d| measure(&d.to_string(), st)).fold(0.0, f32::max);
    t.chars().map(|c| if c.is_ascii_digit() { figure } else { measure(&c.to_string(), st) }).sum()
}

pub fn layout(m: &Metrics, up: f32, parts: &BarParts, measure: &mut dyn FnMut(&str, &crate::text::Style) -> f32) -> BarLayout {
    let bar = bar_rect(m, up);
    let mid = bar.y + 1.0 + (bar.h - 1.0) / 2.0;
    let at = |x: f32, w: f32, h: f32| Rect { x, y: mid - h / 2.0, w, h };
    let mut items: Vec<(&'static str, Rect)> = vec![("now-playing", bar)];
    if parts.scrub {
        items.push(("scrub", Rect { x: 0.0, y: bar.y - 13.0, w: m.w, h: 30.0 }));
    }
    // the right-hand group, from the right edge
    let mut x = m.w - PAD;
    let right = |id: &'static str, w: f32, h: f32, x: &mut f32, items: &mut Vec<(&'static str, Rect)>| {
        *x -= w;
        items.push((id, at(*x, w, h)));
        *x -= GAP;
    };
    right("transport-next", ROUND, ROUND, &mut x, &mut items);
    if parts.skips {
        right("skip-forward", ROUND, ROUND, &mut x, &mut items);
    }
    right("transport-pause", ROUND, ROUND, &mut x, &mut items);
    if parts.skips {
        right("skip-back", ROUND, ROUND, &mut x, &mut items);
    }
    right("transport-previous", ROUND, ROUND, &mut x, &mut items);
    if parts.modes {
        right("np-repeat", ROUND, ROUND, &mut x, &mut items);
        right("np-shuffle", ROUND, ROUND, &mut x, &mut items);
    }
    // the volume group: mute, the range, and the note while fixed (F5.4)
    let note_w = if parts.volume_fixed { measure("Volume is set on the speaker", &note_style()) } else { 0.0 };
    let group = ROUND + VOL_GAP + VOL_MARGIN + VOL_BAR + VOL_MARGIN + if parts.volume_fixed { VOL_GAP + note_w } else { 0.0 };
    let gx = x - group;
    items.push(("np-mute", at(gx, ROUND, ROUND)));
    items.push(("np-volume-bar", at(gx + ROUND + VOL_GAP + VOL_MARGIN, VOL_BAR, 30.0)));
    if parts.volume_fixed {
        items.push(("np-volume-note", at(gx + ROUND + VOL_GAP + VOL_MARGIN + VOL_BAR + VOL_MARGIN + VOL_GAP, note_w, 19.0 * 0.8 * 1.2)));
    }
    x = gx - GAP;
    if let Some(label) = &parts.destination {
        let w = (DEST_PAD + measure("🔈", &dest_icon_style()) + DEST_GAP + measure(label, &dest_style()) + DEST_PAD).min(DEST_MAX);
        right("np-destination-button", w, DEST_H, &mut x, &mut items);
    }
    if parts.lyrics {
        right("np-lyrics", ROUND, ROUND, &mut x, &mut items);
    }
    let limit = x + GAP; // where the left-hand group must stop (the spacer at 0)
    // the left-hand group
    let mut lx = PAD;
    if parts.art {
        items.push(("np-art", at(lx, ART, ART)));
        lx += ART - 12.0 + GAP;
    }
    let (rw, rh, rid) = match &parts.readout {
        Readout::Time(t) => (tabular_width(t, &time_style(), measure), 18.0 * 1.2, "np-time"),
        Readout::Live => (measure("LIVE", &live_style()) + 20.0 + 2.0, 15.0 * 1.2 + 10.0, "np-live"),
        Readout::Error(e) => (measure(e, &error_style()), 17.0 * 1.2, "np-error"),
    };
    // a long error is cut too (Review B), leaving the title and sub at least 40 % of the row
    let free = (limit - GAP - lx - GAP - GAP - 4.0).max(0.0);
    let rw = rw.min(free * 0.6);
    let room = (free - rw).max(0.0);
    let (mut tw, mut sw) = (measure(&parts.title, &title_style()), measure(&parts.sub, &sub_style()));
    if tw + sw > room {
        // the sub gives way first, then the title
        sw = sw.min((room - tw).max(room * 0.35));
        tw = tw.min(room - sw);
    }
    items.push(("now-playing-title", at(lx, tw, 19.0 * 1.2)));
    lx += tw + GAP;
    items.push(("now-playing-sub", at(lx, sw, 19.0 * 1.2)));
    lx += sw + GAP + 4.0;
    items.push((rid, at(lx, rw, rh)));
    BarLayout { items }
}

/// The bar's word while "This screen" has no output on the Pi (the remote's "The shelf isn't
/// playing sound", NowPlayingScreen.tsx).
pub const NO_OUTPUT: &str = "The shelf isn't playing sound. Pick a speaker.";

/// What the bar holds, from the player state (F3.4–F3.8, F4.3, F4.6): the title is the live title
/// while a station announces one, the sub then the station's name, else "artist · album"; the
/// error before the Live badge before the time. `position`: the one to show (the scrub's own while
/// a finger is on it).
pub fn parts_of(p: &PlayerState, position: f64, lyrics: bool, destination: Option<String>) -> BarParts {
    let (title, sub) = match p.live_title() {
        Some(live) => (live.to_string(), p.current_title().to_string()),
        None => (p.current_title().to_string(), format!("{} · {}", p.current_artist(), p.current_album_title())),
    };
    let readout = match p.last_error() {
        Some(e) => Readout::Error(e.to_string()),
        None if p.no_output() => Readout::Error(NO_OUTPUT.into()),
        None if p.is_live() => Readout::Live,
        None => Readout::Time(format!("{} / {}", mmss(position), mmss(p.duration_s().unwrap_or(0.0)))),
    };
    BarParts { art: p.live_art().is_some(), title, sub, readout, lyrics, destination, volume_fixed: p.volume_fixed(), skips: p.is_episode(), scrub: !p.is_live(), modes: !p.is_live() && !p.is_episode() }
}

/// `s`, cut with an ellipsis to `w` wide.
pub(crate) fn fit(text: &mut Text, s: &str, st: &Style, w: f32) -> String {
    if text.estimate_width(s, st) <= w + 0.5 {
        return s.to_string();
    }
    let chars: Vec<char> = s.chars().collect();
    let (mut lo, mut hi) = (0usize, chars.len());
    while lo < hi {
        let mid = (lo + hi).div_ceil(2);
        let t: String = chars[..mid].iter().collect::<String>() + "…";
        if text.estimate_width(&t, st) <= w { lo = mid } else { hi = mid - 1 }
    }
    chars[..lo].iter().collect::<String>().trim_end().to_string() + "…"
}

/// The bar as drawn this frame.
pub struct BarDraw<'a> {
    pub player: &'a PlayerState,
    pub parts: BarParts,
    /// How far up it is (0 tucked .. 1).
    pub up: f32,
    pub position: f64,
    pub scrubbing: bool,
    /// The fill's share of the line, as it glides (F4.3), and the knob's opacity.
    pub fill: f32,
    pub knob: f32,
    /// The level to show (the drag's own while dragging).
    pub volume: f32,
    pub lyrics_on: bool,
    /// The baked transport icons are on the GPU (`ICONS`).
    pub icons: bool,
    /// The control a finger pressed, easing down and back up (F3.9).
    pub pressed: Option<Press>,
    /// The frame's clock (ms), for the squash.
    pub now_ms: f64,
    /// The live art's picture, once here (F3.5).
    pub art: Option<Tex>,
}

const ACCENT: [f32; 4] = ui::ACCENT;

/// A bar control under a finger: when it went down and came up. It squashes to .9 and back over
/// 120 ms each way, as the chrome's buttons (F3.9).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Press {
    pub id: &'static str,
    down: f64,
    up: Option<f64>,
}

impl Press {
    pub fn new(id: &'static str, now_ms: f64) -> Press {
        Press { id, down: now_ms, up: None }
    }
    pub fn release(&mut self, now_ms: f64) {
        self.up.get_or_insert(now_ms);
    }
    pub fn scale(&self, id: &str, now_ms: f64) -> f32 {
        if id == self.id { crate::chrome::press_scale(self.down, self.up, now_ms) } else { 1.0 }
    }
    /// Easing: frames are needed (a finger resting after the squash changes nothing).
    pub fn animating(&self, now_ms: f64) -> bool {
        match self.up {
            None => now_ms - self.down < crate::chrome::PRESS_MS,
            Some(u) => now_ms - u < crate::chrome::PRESS_MS,
        }
    }
    /// Let go and back to its size: nothing left to draw.
    pub fn done(&self, now_ms: f64) -> bool {
        self.up.is_some_and(|u| now_ms - u >= crate::chrome::PRESS_MS)
    }
}

/// A triangle (a quad with two corners together) in a 24-unit icon box at `o`, `k` px a unit.
fn tri(scene: &mut Scene, o: (f32, f32), k: f32, a: (f32, f32), b: (f32, f32), c: (f32, f32), colour: [f32; 4]) {
    let p = |q: (f32, f32)| [o.0 + q.0 * k, o.1 + q.1 * k];
    scene.push(Tex::White, Quad { corners: [p(a), p(b), p(c), p(b)], w: [1.0; 4], uv: [0.0, 0.0, 1.0, 1.0], colour, radii: [0.0; 4], size: [1.0, 1.0], mask: None, stroke: 0.0 });
}
fn bar_shape(scene: &mut Scene, o: (f32, f32), k: f32, x: f32, y: f32, w: f32, h: f32, colour: [f32; 4]) {
    ui::fill(scene, Rect { x: o.0 + x * k, y: o.1 + y * k, w: w * k, h: h * k }, 0.0, colour);
}

/// A transport icon baked for this screen's density, `22 × scale` px square, white with its
/// coverage in alpha (4 × 4 samples a pixel): the GPU's quads cannot soften a triangle's slope.
pub fn icon_picture(which: &str, scale: f32) -> image::RgbaImage {
    type Tri = [(f32, f32); 3];
    // the SVG paths (F3.10) in their 24-unit box: triangles and bars
    let (tris, bars): (Vec<Tri>, Vec<[f32; 4]>) = match which {
        "previous" => (vec![[(20.0, 5.0), (20.0, 19.0), (8.0, 12.0)]], vec![[4.0, 5.0, 2.5, 14.0]]),
        "next" => (vec![[(4.0, 5.0), (16.0, 12.0), (4.0, 19.0)]], vec![[17.5, 5.0, 2.5, 14.0]]),
        "play" => (vec![[(7.0, 4.0), (20.0, 12.0), (7.0, 20.0)]], vec![]),
        _ => (vec![], vec![[6.0, 5.0, 4.0, 14.0], [14.0, 5.0, 4.0, 14.0]]),
    };
    let side = (22.0 * scale).round().max(1.0) as u32;
    let unit = side as f32 / 24.0; // px a unit (22 px = 24 units)
    let edge = |a: (f32, f32), b: (f32, f32), p: (f32, f32)| (b.0 - a.0) * (p.1 - a.1) - (b.1 - a.1) * (p.0 - a.0);
    let inside = |p: (f32, f32)| {
        tris.iter().any(|t| {
            let (d0, d1, d2) = (edge(t[0], t[1], p), edge(t[1], t[2], p), edge(t[2], t[0], p));
            (d0 >= 0.0 && d1 >= 0.0 && d2 >= 0.0) || (d0 <= 0.0 && d1 <= 0.0 && d2 <= 0.0)
        }) || bars.iter().any(|b| p.0 >= b[0] && p.0 <= b[0] + b[2] && p.1 >= b[1] && p.1 <= b[1] + b[3])
    };
    image::RgbaImage::from_fn(side, side, |x, y| {
        let mut n = 0u32;
        for j in 0..4 {
            for i in 0..4 {
                let p = ((x as f32 + (i as f32 + 0.5) / 4.0) / unit, (y as f32 + (j as f32 + 0.5) / 4.0) / unit);
                n += inside(p) as u32;
            }
        }
        image::Rgba([255, 255, 255, (n * 255 / 16) as u8])
    })
}

/// The baked transport icons' picture ids (`icon_picture`), uploaded once a screen density.
pub const ICONS: [(&str, u64); 4] = [("play", 0x5348_454c_4600_0101), ("pause", 0x5348_454c_4600_0102), ("previous", 0x5348_454c_4600_0103), ("next", 0x5348_454c_4600_0104)];

/// The transport icons (F3.10), 1em (22 px) in a 54 button: the baked pictures once they are up,
/// else drawn as shapes from their SVG paths.
pub fn icon(scene: &mut Scene, r: Rect, which: &str, baked: bool) {
    let k = 22.0 / 24.0;
    let o = (r.x + (r.w - 22.0) / 2.0, r.y + (r.h - 22.0) / 2.0);
    let c = ui::FG;
    if let Some((_, id)) = ICONS.iter().find(|(n, _)| *n == which).filter(|_| baked) {
        scene.push(Tex::Image(*id), Quad::rect(Rect { x: o.0, y: o.1, w: 22.0, h: 22.0 }, c));
        return;
    }
    match which {
        "previous" => {
            bar_shape(scene, o, k, 4.0, 5.0, 2.5, 14.0, c);
            tri(scene, o, k, (20.0, 5.0), (20.0, 19.0), (8.0, 12.0), c);
        }
        "next" => {
            bar_shape(scene, o, k, 17.5, 5.0, 2.5, 14.0, c);
            tri(scene, o, k, (4.0, 5.0), (16.0, 12.0), (4.0, 19.0), c);
        }
        "play" => tri(scene, o, k, (7.0, 4.0), (20.0, 12.0), (7.0, 20.0), c),
        _ => {
            bar_shape(scene, o, k, 6.0, 5.0, 4.0, 14.0, c);
            bar_shape(scene, o, k, 14.0, 5.0, 4.0, 14.0, c);
        }
    }
}

fn element(scene: &mut Scene, testid: &'static str, rect: Rect, text: &str, state: serde_json::Value) {
    let state = state.as_object().cloned().unwrap_or_default();
    scene.element(Element { testid, key: String::new(), rect, text: text.into(), state });
}

/// Draw the bar (F3, F4.3, F5) and say where everything is, for the taps.
pub fn draw(scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, m: &Metrics, d: &BarDraw) -> BarLayout {
    let l = layout(m, d.up, &d.parts, &mut |s, st| text.estimate_width(s, st));
    let bar = l.get("now-playing").unwrap_or_default();
    ui::fill(scene, bar, 0.0, [20.0 / 255.0, 20.0 / 255.0, 24.0 / 255.0, 0.96]);
    ui::fill(scene, Rect { h: 1.0, ..bar }, 0.0, ui::LINE);
    element(scene, "now-playing", bar, "", serde_json::json!({ "status": d.player.status, "tucked": d.up <= 0.0 }));
    // the scrub: a 3 px line on the top edge (5 px while scrubbing), its accent fill and the knob
    if let Some(sr) = l.get("scrub") {
        let dur = d.player.duration_s().unwrap_or(0.0);
        let pct = d.fill;
        let (ty, th) = if d.scrubbing { (sr.y + 13.0, 5.0) } else { (sr.y + 14.0, 3.0) };
        ui::fill(scene, Rect { x: 0.0, y: ty, w: m.w, h: th }, 0.0, [1.0, 1.0, 1.0, 0.08]);
        ui::fill(scene, Rect { x: 0.0, y: ty, w: m.w * pct, h: th }, 0.0, ACCENT);
        if d.knob > 0.0 {
            ui::fill(scene, Rect { x: m.w * pct - 7.0, y: sr.y + 15.0 - 7.0, w: 14.0, h: 14.0 }, 7.0, [ACCENT[0], ACCENT[1], ACCENT[2], ACCENT[3] * d.knob]);
        }
        element(scene, "scrub", sr, "", serde_json::json!({ "valueNow": d.position.round(), "valueMax": dur.round(), "scrubbing": d.scrubbing }));
    }
    if let Some(r) = l.get("np-art") {
        ui::fill(scene, r, 6.0, [1.0, 1.0, 1.0, 0.06]);
        if let Some(t) = d.art {
            scene.push(t, Quad::rounded(r, 6.0, [1.0; 4]));
        }
        element(scene, "np-art", r, "", serde_json::json!({}));
    }
    let line = |scene: &mut Scene, text: &mut Text, gpu: Option<&mut Gpu>, id: &'static str, s: &str, st: &Style, r: Rect| {
        let shown = fit(text, s, st, r.w);
        ui::line(scene, text, gpu, &shown, st, r.x, r.y);
        element(scene, id, r, s, serde_json::json!({}));
    };
    if let Some(r) = l.get("now-playing-title") {
        line(scene, text, gpu.as_deref_mut(), "now-playing-title", &d.parts.title, &title_style(), r);
    }
    if let Some(r) = l.get("now-playing-sub") {
        line(scene, text, gpu.as_deref_mut(), "now-playing-sub", &d.parts.sub, &sub_style(), r);
    }
    match &d.parts.readout {
        Readout::Time(t) => {
            if let Some(r) = l.get("np-time") {
                line(scene, text, gpu.as_deref_mut(), "np-time", t, &time_style(), r);
            }
        }
        Readout::Error(e) => {
            if let Some(r) = l.get("np-error") {
                line(scene, text, gpu.as_deref_mut(), "np-error", e, &error_style(), r);
            }
        }
        Readout::Live => {
            if let Some(r) = l.get("np-live") {
                ui::border(scene, r, r.h / 2.0, ACCENT);
                ui::line(scene, text, gpu.as_deref_mut(), "Live", &live_style(), r.x + 11.0, r.y + 5.0);
                element(scene, "np-live", r, "Live", serde_json::json!({}));
            }
        }
    }
    // the round buttons: .08, squashed to .9 under a finger (F3.9)
    let squashed = |id: &str| d.pressed.map_or(1.0, |p| p.scale(id, d.now_ms));
    let squash = |scene: &mut Scene, r: Rect, id: &str| {
        let k = squashed(id);
        if k < 1.0 {
            scene.squash(r.x + r.w / 2.0, r.y + r.h / 2.0, k);
        }
    };
    let round = |scene: &mut Scene, r: Rect, id: &'static str| {
        squash(scene, r, id);
        ui::fill(scene, r, r.w / 2.0, [1.0, 1.0, 1.0, 0.08]);
    };
    let unsquash = |scene: &mut Scene, id: &'static str| {
        if squashed(id) < 1.0 {
            scene.end_squash();
        }
    };
    for (id, glyph) in [("transport-previous", "previous"), ("transport-next", "next")] {
        if let Some(r) = l.get(id) {
            round(scene, r, id);
            icon(scene, r, glyph, d.icons);
            unsquash(scene, id);
            element(scene, id, r, "", serde_json::json!({}));
        }
    }
    if let Some(r) = l.get("transport-pause") {
        let playing = d.player.status == "playing";
        round(scene, r, "transport-pause");
        icon(scene, r, if playing { "pause" } else { "play" }, d.icons);
        unsquash(scene, "transport-pause");
        element(scene, "transport-pause", r, if playing { "Pause" } else { "Play" }, serde_json::json!({}));
    }
    // shuffle and repeat: in the accent while on; repeat one says so with a small 1
    for id in ["np-shuffle", "np-repeat"] {
        if let Some(r) = l.get(id) {
            let (on, glyph) = if id == "np-shuffle" { (d.player.shuffle(), "⇄") } else { (d.player.repeat() != "off", if d.player.repeat() == "one" { "↻1" } else { "↻" }) };
            round(scene, r, id);
            let c = if on { ACCENT } else { [1.0, 1.0, 1.0, 0.75] };
            ui::centred(scene, text, gpu.as_deref_mut(), glyph, &ui::style(22.0, 600, c), r.x + r.w / 2.0, r.y + r.h / 2.0);
            unsquash(scene, id);
            let state = if id == "np-shuffle" { serde_json::json!({ "pressed": on }) } else { serde_json::json!({ "mode": d.player.repeat() }) };
            element(scene, id, r, "", state);
        }
    }
    let skip_st = Style { letter_spacing_em: -0.02, ..ui::style(15.0, 600, ui::FG) };
    for (id, label) in [("skip-back", "↺15"), ("skip-forward", "30↻")] {
        if let Some(r) = l.get(id) {
            round(scene, r, id);
            ui::centred(scene, text, gpu.as_deref_mut(), label, &skip_st, r.x + r.w / 2.0, r.y + r.h / 2.0);
            unsquash(scene, id);
            element(scene, id, r, label, serde_json::json!({}));
        }
    }
    if let Some(r) = l.get("np-lyrics") {
        // resting, the whole button is at .75 (.np-lyrics); on, at 1 in the accent
        squash(scene, r, "np-lyrics");
        ui::fill(scene, r, r.w / 2.0, [1.0, 1.0, 1.0, if d.lyrics_on { 0.08 } else { 0.08 * 0.75 }]);
        let c = if d.lyrics_on { ACCENT } else { [1.0, 1.0, 1.0, 0.75] };
        ui::centred(scene, text, gpu.as_deref_mut(), "≡", &ui::style(22.0, 400, c), r.x + r.w / 2.0, r.y + r.h / 2.0);
        unsquash(scene, "np-lyrics");
        element(scene, "np-lyrics", r, "", serde_json::json!({ "pressed": d.lyrics_on }));
    }
    if let (Some(r), Some(label)) = (l.get("np-destination-button"), d.parts.destination.as_ref()) {
        squash(scene, r, "np-destination-button");
        ui::fill(scene, r, r.h / 2.0, [1.0, 1.0, 1.0, 0.08]);
        let icon_w = text.estimate_width("🔈", &dest_icon_style());
        ui::centred(scene, text, gpu.as_deref_mut(), "🔈", &dest_icon_style(), r.x + DEST_PAD + icon_w / 2.0, r.y + r.h / 2.0);
        let lx = r.x + DEST_PAD + icon_w + DEST_GAP;
        let shown = fit(text, label, &dest_style(), r.right() - DEST_PAD - lx);
        ui::line(scene, text, gpu.as_deref_mut(), &shown, &dest_style(), lx, r.y + (r.h - 15.0 * 1.2) / 2.0);
        unsquash(scene, "np-destination-button");
        element(scene, "np-destination-button", r, &format!("🔈{label}"), serde_json::json!({}));
    }
    // the volume: mute, the range (disabled at .4 while fixed) and the note (F5)
    if let Some(r) = l.get("np-mute") {
        round(scene, r, "np-mute");
        let muted = d.volume <= 0.0;
        ui::centred(scene, text, gpu.as_deref_mut(), if muted { "🔇" } else { "🔊" }, &ui::style(20.0, 400, ui::FG), r.x + r.w / 2.0, r.y + r.h / 2.0);
        unsquash(scene, "np-mute");
        element(scene, "np-mute", r, if muted { "Unmute" } else { "Mute" }, serde_json::json!({}));
    }
    if let Some(r) = l.get("np-volume-bar") {
        let fixed = d.parts.volume_fixed;
        let a = if fixed { 0.4 } else { 1.0 };
        let mid = r.y + r.h / 2.0;
        ui::fill(scene, Rect { x: r.x, y: mid - 2.0, w: r.w, h: 4.0 }, 2.0, [1.0, 1.0, 1.0, 0.14 * a]);
        // the thumb's centre runs from 9 to w − 9 (an 18 px thumb inside the range)
        let cx = r.x + 9.0 + (r.w - 18.0) * d.volume.clamp(0.0, 1.0);
        ui::fill(scene, Rect { x: cx - 9.0, y: mid - 9.0, w: 18.0, h: 18.0 }, 9.0, [ACCENT[0], ACCENT[1], ACCENT[2], a]);
        element(scene, "np-volume-bar", r, "", serde_json::json!({ "value": (d.volume * 100.0).round() / 100.0, "disabled": fixed }));
    }
    if let Some(r) = l.get("np-volume-note") {
        ui::line(scene, text, gpu.as_deref_mut(), "Volume is set on the speaker", &note_style(), r.x, r.y);
        element(scene, "np-volume-note", r, "Volume is set on the speaker", serde_json::json!({}));
    }
    l
}

/// The button under the finger, to squash (F3.9).
pub fn pressed_at(l: &BarLayout, x: f32, y: f32) -> Option<&'static str> {
    const BUTTONS: [&str; 10] = ["transport-previous", "transport-next", "transport-pause", "skip-back", "skip-forward", "np-mute", "np-lyrics", "np-destination-button", "np-shuffle", "np-repeat"];
    BUTTONS.into_iter().find(|id| l.get(id).is_some_and(|r| r.contains(x, y)))
}

/// What a touch on the shown bar lands on.
#[derive(Clone, Debug, PartialEq)]
pub enum BarHit {
    Call(crate::calls::Call),
    /// The scrub, and its track (the whole width).
    Scrub(Rect),
    /// The volume range, and its track.
    Volume(Rect),
    Mute,
    Lyrics,
    Destination,
    /// The bar itself: its own, nothing happens.
    Nothing,
}

/// The touch at (x, y) on the bar as last laid out (F4, F5): the buttons first (they paint over the
/// scrub's hit area, which straddles the top edge), then the scrub, then the bar itself.
pub fn hit(l: &BarLayout, x: f32, y: f32, p: &PlayerState) -> Option<BarHit> {
    use crate::calls::Call;
    let on = |id: &str| l.get(id).is_some_and(|r| r.contains(x, y));
    let pos = p.position_s();
    let dur = p.duration_s();
    let found = if on("transport-previous") {
        BarHit::Call(Call::Previous)
    } else if on("transport-next") {
        BarHit::Call(Call::Next)
    } else if on("transport-pause") {
        BarHit::Call(if p.status == "playing" { Call::Pause } else { Call::Resume })
    } else if on("skip-back") {
        BarHit::Call(Call::Seek { position_s: crate::bar::skip(pos, -15.0, dur) })
    } else if on("skip-forward") {
        BarHit::Call(Call::Seek { position_s: crate::bar::skip(pos, 30.0, dur) })
    } else if on("np-shuffle") {
        BarHit::Call(Call::Shuffle { on: !p.shuffle() })
    } else if on("np-repeat") {
        let mode = match p.repeat() { "off" => "all", "all" => "one", _ => "off" };
        BarHit::Call(Call::Repeat { mode: mode.into() })
    } else if on("np-mute") {
        BarHit::Mute
    } else if on("np-volume-bar") {
        BarHit::Volume(l.get("np-volume-bar").unwrap_or_default())
    } else if on("np-lyrics") {
        BarHit::Lyrics
    } else if on("np-destination-button") {
        BarHit::Destination
    } else if on("scrub") {
        BarHit::Scrub(l.get("scrub").unwrap_or_default())
    } else if on("now-playing") {
        BarHit::Nothing
    } else {
        return None;
    };
    Some(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_destination_pill_s_speaker_is_the_button_s_15_px() {
        // stage 3 minor (review B): drawn at the menu rows' 20 px, the pill was wider than the web's
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut by_size = |s: &str, st: &Style| s.chars().count() as f32 * st.size;
        let l = layout(&m, 1.0, &parts(), &mut by_size);
        let pill = l.get("np-destination-button").unwrap();
        assert_eq!(pill.w, 14.0 + 15.0 + 8.0 + "This screen".len() as f32 * 15.0 + 14.0);
    }

    #[test]
    fn the_transport_icons_are_baked_with_soft_edges() {
        // stage 3 minor (review B): drawn as quads, the triangles' slopes were jagged
        for which in ["play", "previous", "next"] {
            let img = icon_picture(which, 2.0);
            assert_eq!(img.dimensions(), (44, 44));
            let alphas: Vec<u8> = img.pixels().map(|p| p.0[3]).collect();
            assert!(alphas.iter().any(|a| *a == 255), "{which}: a solid inside");
            assert!(alphas.iter().filter(|a| **a > 0 && **a < 255).count() > 20, "{which}: soft edges");
            assert!(img.pixels().all(|p| p.0[0] == 255 && p.0[1] == 255 && p.0[2] == 255), "{which}: white, coloured by the quad");
        }
        let play = icon_picture("play", 1.0);
        assert_eq!(play.get_pixel(1, 11).0[3], 0, "outside the triangle");
        assert_eq!(play.get_pixel(10, 11).0[3], 255, "inside");
    }
    use crate::geom::metrics;

    fn web(size: &str) -> serde_json::Value {
        let s = match size {
            "2560x720" => include_str!("../../tests/fixtures/web-bar-rects-2560x720.json"),
            _ => include_str!("../../tests/fixtures/web-bar-rects-1920x1080.json"),
        };
        serde_json::from_str(s).unwrap()
    }
    fn rect(v: &serde_json::Value) -> Rect {
        let n = |k: &str| v[k].as_f64().unwrap() as f32;
        Rect { x: n("x"), y: n("y"), w: n("w"), h: n("h") }
    }
    fn parts() -> BarParts {
        BarParts {
            art: false, title: "Rockin' Rocks".into(), sub: "Powderfinger · Vulture Street".into(), readout: Readout::Time("0:00 / 3:04".into()),
            lyrics: true, destination: Some("This screen".into()), volume_fixed: false, skips: false, scrub: true, modes: false,
        }
    }

    #[test]
    fn shuffle_and_repeat_sit_left_of_previous_for_music_only() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut by_size = |s: &str, st: &Style| s.chars().count() as f32 * st.size;
        let l = layout(&m, 1.0, &BarParts { modes: true, ..parts() }, &mut by_size);
        let (prev, rep, shu) = (l.get("transport-previous").unwrap(), l.get("np-repeat").unwrap(), l.get("np-shuffle").unwrap());
        assert!(rep.right() < prev.x && shu.right() < rep.x, "shuffle, repeat, then previous");
        assert!(l.get("np-mute").unwrap().right() < shu.x);
        let none = layout(&m, 1.0, &parts(), &mut by_size);
        assert!(none.get("np-shuffle").is_none() && none.get("np-repeat").is_none());
        let music = state(serde_json::json!({ "status": "playing", "current": { "workId": "h1:t", "title": "T", "durationS": 184 } }));
        assert!(parts_of(&music, 0.0, false, None).modes);
        let station = state(serde_json::json!({ "status": "playing", "current": { "workId": "station:3", "title": "R", "live": true, "durationS": null } }));
        assert!(!parts_of(&station, 0.0, false, None).modes);
        let episode = state(serde_json::json!({ "status": "playing", "current": { "workId": "episode:3", "title": "E", "durationS": 900 } }));
        assert!(!parts_of(&episode, 0.0, false, None).modes);
    }

    #[test]
    fn shuffle_toggles_and_repeat_goes_off_all_one_off() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut by_size = |s: &str, st: &Style| s.chars().count() as f32 * st.size;
        let l = layout(&m, 1.0, &BarParts { modes: true, ..parts() }, &mut by_size);
        let mid = |r: Rect| (r.x + r.w / 2.0, r.y + r.h / 2.0);
        let (sx, sy) = mid(l.get("np-shuffle").unwrap());
        let (rx, ry) = mid(l.get("np-repeat").unwrap());
        let with = |shuffle: bool, repeat: &str| state(serde_json::json!({ "status": "playing", "shuffle": shuffle, "repeat": repeat, "current": { "workId": "h1:t", "durationS": 184 } }));
        use crate::calls::Call;
        assert_eq!(hit(&l, sx, sy, &with(false, "off")), Some(BarHit::Call(Call::Shuffle { on: true })));
        assert_eq!(hit(&l, sx, sy, &with(true, "off")), Some(BarHit::Call(Call::Shuffle { on: false })));
        assert_eq!(hit(&l, rx, ry, &with(false, "off")), Some(BarHit::Call(Call::Repeat { mode: "all".into() })));
        assert_eq!(hit(&l, rx, ry, &with(false, "all")), Some(BarHit::Call(Call::Repeat { mode: "one".into() })));
        assert_eq!(hit(&l, rx, ry, &with(false, "one")), Some(BarHit::Call(Call::Repeat { mode: "off".into() })));
        assert_eq!(pressed_at(&l, sx, sy), Some("np-shuffle"));
    }

    #[test]
    fn the_bar_lays_out_in_the_web_walls_order() {
        for (size, w, h) in [("2560x720", 2560.0, 720.0), ("1920x1080", 1920.0, 1080.0)] {
            let d = web(size);
            let m = metrics(w, h, 1.0, "auto");
            let mut t = crate::text::Text::new(1.0);
            let l = layout(&m, 1.0, &parts(), &mut |s, st| t.estimate_width(s, st));
            // the round buttons, the pill and the range: exactly where the web puts them
            for id in ["now-playing", "scrub", "transport-next", "transport-pause", "transport-previous", "np-mute", "np-volume-bar"] {
                let (a, b) = (l.get(id).unwrap_or_else(|| panic!("{id}")), rect(&d["rects"][id]));
                assert!((a.x - b.x).abs() < 0.6 && (a.y - b.y).abs() < 0.6 && (a.w - b.w).abs() < 0.6 && (a.h - b.h).abs() < 0.6, "{size} {id}: {a:?} vs {b:?}");
            }
            // the text and the pill: within a few px (the fonts' own widths differ from Chromium's)
            // (the lyrics button sits left of the pill, so its x follows the label's measured width)
            for id in ["np-destination-button", "np-lyrics", "now-playing-title", "now-playing-sub", "np-time"] {
                let (a, b) = (l.get(id).unwrap(), rect(&d["rects"][id]));
                assert!((a.x - b.x).abs() < 8.0 && (a.y + a.h / 2.0 - (b.y + b.h / 2.0)).abs() < 1.5 && (a.w - b.w).abs() < 10.0, "{size} {id}: {a:?} vs {b:?}");
            }
        }
    }

    fn state(v: serde_json::Value) -> PlayerState {
        PlayerState::from_value(&v)
    }

    #[test]
    fn no_sound_output_on_the_pi_says_so_on_the_bar() {
        // stage 3 minor (review A): This screen with no output played silently with no word
        let p = state(serde_json::json!({ "status": "playing", "sink": "This screen", "audioOutput": "none", "current": { "workId": "h1:t", "title": "T", "durationS": 184 } }));
        assert_eq!(parts_of(&p, 0.0, false, None).readout, Readout::Error(NO_OUTPUT.into()));
        let p = state(serde_json::json!({ "status": "playing", "audioOutput": "none", "lastError": "Can't reach the speaker", "current": { "workId": "h1:t", "title": "T", "durationS": 184 } }));
        assert_eq!(parts_of(&p, 0.0, false, None).readout, Readout::Error("Can't reach the speaker".into()), "the server's own error first");
        let p = state(serde_json::json!({ "status": "playing", "audioOutput": "ok", "current": { "workId": "h1:t", "title": "T", "durationS": 184 } }));
        assert!(matches!(parts_of(&p, 0.0, false, None).readout, Readout::Time(_)));
    }

    #[test]
    fn the_sub_is_the_station_while_a_live_title_shows() {
        // F3.4
        let p = state(serde_json::json!({ "status": "playing", "liveTitle": "Souvenir - Josh Baker", "current": { "workId": "station:2", "title": "BBC Radio 1", "live": true, "durationS": null } }));
        let parts = parts_of(&p, 0.0, false, None);
        assert_eq!((parts.title.as_str(), parts.sub.as_str(), &parts.readout, parts.scrub), ("Souvenir - Josh Baker", "BBC Radio 1", &Readout::Live, false));
        let p = state(serde_json::json!({ "status": "paused", "positionS": 61.0, "current": { "workId": "h1:t", "title": "Rockin' Rocks", "artist": "Powderfinger", "album": "Vulture Street", "durationS": 184 } }));
        let parts = parts_of(&p, 61.0, false, None);
        assert_eq!((parts.title.as_str(), parts.sub.as_str(), &parts.readout), ("Rockin' Rocks", "Powderfinger · Vulture Street", &Readout::Time("1:01 / 3:04".into())));
        let p = state(serde_json::json!({ "status": "stopped", "lastError": "Can't reach the speaker", "current": { "workId": "h1:t", "title": "T", "durationS": 184 } }));
        assert_eq!(parts_of(&p, 0.0, false, None).readout, Readout::Error("Can't reach the speaker".into()), "F3.8: before the time");
    }

    #[test]
    fn the_button_under_the_finger_is_the_one_that_squashes() {
        // stage 3 minor (review C): at an episode's start ↺15 seeks to 0, which read as the
        // forward skip, so the wrong button squashed
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut p = parts();
        p.skips = true;
        let l = layout(&m, 1.0, &p, &mut |s, _| s.len() as f32 * 9.0);
        for id in ["skip-back", "skip-forward", "transport-pause", "transport-previous", "transport-next", "np-mute", "np-lyrics", "np-destination-button"] {
            let r = l.get(id).unwrap();
            assert_eq!(pressed_at(&l, r.x + r.w / 2.0, r.y + r.h / 2.0), Some(id));
        }
        let t = l.get("now-playing-title").unwrap();
        assert_eq!(pressed_at(&l, t.x + 2.0, t.y + 2.0), None);
    }

    #[test]
    fn the_bar_says_whether_it_is_tucked() {
        // stage 3 minor (review B): the web keeps the bar's test ids while tucked (class tucked)
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let p = state(serde_json::json!({ "status": "paused", "current": { "workId": "h1:t", "title": "T", "durationS": 120 } }));
        for (up, tucked) in [(0.0, true), (1.0, false)] {
            let mut scene = Scene::new([0.0; 4]);
            scene.set_tracking(true);
            let mut text = crate::text::Text::new(1.0);
            let d = BarDraw { player: &p, parts: parts_of(&p, 0.0, false, None), up, position: 0.0, scrubbing: false, fill: 0.0, knob: 0.0, volume: 1.0, lyrics_on: false, pressed: None, now_ms: 0.0, art: None, icons: false };
            draw(&mut scene, &mut text, None, &m, &d);
            let np = scene.elements().iter().find(|e| e.testid == "now-playing").cloned().unwrap();
            assert_eq!(np.state["tucked"], tucked, "up {up}");
            assert!(scene.elements().iter().any(|e| e.testid == "transport-pause"));
        }
    }

    #[test]
    fn the_lyrics_button_rests_at_three_quarters() {
        // stage 3 minor (review B): the web's .np-lyrics is opacity .75 as a whole, its ground too
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let p = state(serde_json::json!({ "status": "playing", "positionS": 30.0, "current": { "workId": "h1:t", "title": "T", "durationS": 120 } }));
        let ground = |on: bool| {
            let mut scene = Scene::new([0.0; 4]);
            let mut text = crate::text::Text::new(1.0);
            let d = BarDraw { player: &p, parts: parts_of(&p, 30.0, true, None), up: 1.0, position: 30.0, scrubbing: false, fill: 0.0, knob: 0.0, volume: 1.0, lyrics_on: on, pressed: None, now_ms: 0.0, art: None, icons: false };
            let l = draw(&mut scene, &mut text, None, &m, &d);
            let r = l.get("np-lyrics").unwrap();
            scene.quads().iter().find(|q| q.size == [r.w, r.h] && (q.corners[0][0] - r.x).abs() < 0.5).map(|q| q.colour[3]).unwrap()
        };
        assert!((ground(false) - 0.08 * 0.75).abs() < 1e-4, "{}", ground(false));
        assert!((ground(true) - 0.08).abs() < 1e-4);
    }

    #[test]
    fn the_bar_draws_its_controls_with_their_states() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let p = state(serde_json::json!({ "status": "playing", "positionS": 30.0, "volume": 0.0, "current": { "workId": "h1:t", "title": "T", "artist": "A", "album": "B", "durationS": 120 } }));
        let mut scene = Scene::new([0.0; 4]);
        scene.set_tracking(true);
        let mut text = crate::text::Text::new(1.0);
        let d = BarDraw { player: &p, parts: parts_of(&p, 30.0, true, Some("This screen".into())), up: 1.0, position: 30.0, scrubbing: false, fill: 0.0, knob: 0.0, volume: 0.0, lyrics_on: true, pressed: None, now_ms: 0.0, art: None, icons: false };
        draw(&mut scene, &mut text, None, &m, &d);
        let el = |id: &str| scene.elements().iter().find(|e| e.testid == id).cloned().unwrap_or_else(|| panic!("{id}"));
        assert_eq!(el("now-playing").state["status"], "playing");
        assert_eq!(el("transport-pause").text, "Pause");
        assert_eq!(el("np-mute").text, "Unmute");
        assert_eq!(el("np-lyrics").state["pressed"], true);
        assert_eq!((el("scrub").state["valueNow"].clone(), el("scrub").state["valueMax"].clone()), (serde_json::json!(30.0), serde_json::json!(120.0)));
        assert_eq!(el("np-time").text, "0:30 / 2:00");
        assert_eq!(el("np-destination-button").text, "🔈This screen");
    }

    fn laid(p: &PlayerState) -> BarLayout {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        layout(&m, 1.0, &parts_of(p, p.position_s(), true, Some("This screen".into())), &mut |s, _| s.len() as f32 * 9.0)
    }
    fn mid(r: Rect) -> (f32, f32) {
        (r.x + r.w / 2.0, r.y + r.h / 2.0)
    }

    #[test]
    fn transport_taps_send_the_web_walls_calls() {
        // F4.1, F4.2: previous and next; pause while playing, else resume
        use crate::calls::Call;
        let playing = state(serde_json::json!({ "status": "playing", "positionS": 40.0, "current": { "workId": "h1:t", "title": "T", "durationS": 200 } }));
        let l = laid(&playing);
        let at = |id: &str, p: &PlayerState| { let (x, y) = mid(l.get(id).unwrap()); hit(&l, x, y, p) };
        assert_eq!(at("transport-previous", &playing), Some(BarHit::Call(Call::Previous)));
        assert_eq!(at("transport-next", &playing), Some(BarHit::Call(Call::Next)));
        assert_eq!(at("transport-pause", &playing), Some(BarHit::Call(Call::Pause)));
        let paused = state(serde_json::json!({ "status": "paused", "positionS": 40.0, "current": { "workId": "h1:t", "title": "T", "durationS": 200 } }));
        assert_eq!(at("transport-pause", &paused), Some(BarHit::Call(Call::Resume)));
        assert_eq!(at("np-mute", &playing), Some(BarHit::Mute));
        assert_eq!(at("np-lyrics", &playing), Some(BarHit::Lyrics));
        assert_eq!(at("np-destination-button", &playing), Some(BarHit::Destination));
        assert!(matches!(at("np-volume-bar", &playing), Some(BarHit::Volume(_))));
        let s = l.get("scrub").unwrap();
        assert!(matches!(hit(&l, 900.0, s.y + 3.0, &playing), Some(BarHit::Scrub(_))), "the scrub's 30 px, straddling the top edge");
        assert_eq!(hit(&l, 900.0, l.get("now-playing").unwrap().y + 40.0, &playing), Some(BarHit::Nothing), "the bar itself: its own, nothing");
    }

    #[test]
    fn skips_seek_back_15_and_on_30() {
        use crate::calls::Call;
        let ep = state(serde_json::json!({ "status": "playing", "positionS": 100.0, "current": { "workId": "episode:9", "title": "E", "durationS": 120 } }));
        let l = laid(&ep);
        let at = |id: &str| { let (x, y) = mid(l.get(id).unwrap()); hit(&l, x, y, &ep) };
        assert_eq!(at("skip-back"), Some(BarHit::Call(Call::Seek { position_s: 85.0 })));
        assert_eq!(at("skip-forward"), Some(BarHit::Call(Call::Seek { position_s: 119.0 })), "never to the end");
    }

    #[test]
    fn a_fixed_volume_disables_the_slider_and_says_so() {
        // F5.4: .4 and aria-disabled, and "Volume is set on the speaker"
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let p = state(serde_json::json!({ "status": "playing", "volume": 0.5, "volumeFixed": true, "current": { "workId": "h1:t", "title": "T", "durationS": 120 } }));
        let mut scene = Scene::new([0.0; 4]);
        scene.set_tracking(true);
        let mut text = crate::text::Text::new(1.0);
        let d = BarDraw { player: &p, parts: parts_of(&p, 0.0, false, None), up: 1.0, position: 0.0, scrubbing: false, fill: 0.0, knob: 0.0, volume: 0.5, lyrics_on: false, pressed: None, now_ms: 0.0, art: None, icons: false };
        let l = draw(&mut scene, &mut text, None, &m, &d);
        let el = |id: &str| scene.elements().iter().find(|e| e.testid == id).cloned().unwrap();
        assert_eq!(el("np-volume-bar").state["disabled"], true);
        assert_eq!(el("np-volume-note").text, "Volume is set on the speaker");
        let (x, y) = mid(l.get("np-volume-bar").unwrap());
        assert!(matches!(hit(&l, x, y, &p), Some(BarHit::Volume(_))), "a hit, which the app ignores while fixed");
    }

    #[test]
    fn live_shows_the_badge_and_no_scrub_or_time() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut p = parts();
        p.readout = Readout::Live;
        p.scrub = false;
        let l = layout(&m, 1.0, &p, &mut |s, _| s.len() as f32 * 9.0);
        assert!(l.get("np-live").is_some() && l.get("np-time").is_none() && l.get("scrub").is_none());
    }

    #[test]
    fn an_error_replaces_time_and_live() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut p = parts();
        p.readout = Readout::Error("Can't reach the speaker".into());
        let l = layout(&m, 1.0, &p, &mut |s, _| s.len() as f32 * 9.0);
        assert!(l.get("np-error").is_some() && l.get("np-time").is_none() && l.get("np-live").is_none());
    }

    #[test]
    fn episodes_get_the_skips() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut p = parts();
        p.skips = true;
        let l = layout(&m, 1.0, &p, &mut |s, _| s.len() as f32 * 9.0);
        let x = |id: &str| l.get(id).unwrap().x;
        assert!(x("transport-previous") < x("skip-back") && x("skip-back") < x("transport-pause") && x("transport-pause") < x("skip-forward") && x("skip-forward") < x("transport-next"), "F3.3's order");
    }

    #[test]
    fn a_bar_button_eases_its_squash_over_120_ms() {
        // F3.9: scale(.9) eased 120 ms each way, as the chrome's buttons
        let mut p = Press::new("transport-pause", 1000.0);
        assert_eq!(p.scale("transport-pause", 1000.0), 1.0);
        let mid = p.scale("transport-pause", 1060.0);
        assert!(mid < 1.0 && mid > 0.9, "{mid}");
        assert!((p.scale("transport-pause", 1120.0) - 0.9).abs() < 1e-6);
        assert_eq!(p.scale("skip-back", 1120.0), 1.0, "only its own button");
        assert!(p.animating(1100.0) && !p.animating(1500.0), "held still: no frames");
        p.release(2000.0);
        assert!(p.scale("transport-pause", 2060.0) > 0.9 && p.scale("transport-pause", 2060.0) < 1.0);
        assert_eq!(p.scale("transport-pause", 2120.0), 1.0);
        assert!(p.animating(2100.0) && !p.animating(2120.0));
        assert!(p.done(2120.0));
    }

    #[test]
    fn the_time_readout_keeps_its_width_as_digits_change() {
        // F3.6: tabular figures (.np-time font-variant-numeric) -- the title beside it stays put
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        // a face whose 1 is narrow, as most are
        let mut measure = |s: &str, _: &crate::text::Style| s.chars().map(|c| if c == '1' { 4.0 } else { 10.0 }).sum::<f32>();
        let mut p = parts();
        p.readout = Readout::Time("1:11 / 4:11".into());
        let a = layout(&m, 1.0, &p, &mut measure);
        p.readout = Readout::Time("8:08 / 4:08".into());
        let b = layout(&m, 1.0, &p, &mut measure);
        assert_eq!(a.get("np-time").unwrap().w, b.get("np-time").unwrap().w);
        assert_eq!(a.get("now-playing-title").unwrap(), b.get("now-playing-title").unwrap());
    }

    #[test]
    fn a_long_title_gives_way_before_the_buttons() {
        let m = metrics(1280.0, 400.0, 1.0, "auto");
        let mut p = parts();
        p.title = "A".repeat(200);
        p.sub = "B".repeat(200);
        let l = layout(&m, 1.0, &p, &mut |s, _| s.len() as f32 * 10.0);
        let readout = l.get("np-time").unwrap();
        assert!(readout.right() <= l.get("np-lyrics").unwrap().x - 22.0 + 0.5, "the time stays clear of the buttons: {readout:?}");
    }

    #[test]
    fn a_long_error_is_cut_before_the_buttons() {
        // Review B: PLAY_FAILED.track at 1280 wide with the pill and lyrics up ran over both
        let m = metrics(1280.0, 400.0, 1.0, "auto");
        let mut p = parts();
        p.readout = Readout::Error("This song couldn't be played. The music library may be offline.".into());
        let l = layout(&m, 1.0, &p, &mut |s, _| s.chars().count() as f32 * 8.5);
        let e = l.get("np-error").unwrap();
        assert!(e.right() <= l.get("np-lyrics").unwrap().x - 22.0 + 0.5, "the error stays clear of the buttons: {e:?}");
        assert!(l.get("now-playing-title").unwrap().w >= 60.0, "the title keeps a share");
    }

    #[test]
    fn a_fixed_volume_adds_its_note() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut p = parts();
        p.volume_fixed = true;
        let l = layout(&m, 1.0, &p, &mut |s, _| s.len() as f32 * 9.0);
        let (bar, note) = (l.get("np-volume-bar").unwrap(), l.get("np-volume-note").unwrap());
        assert!(note.x > bar.right() && note.right() <= l.get("transport-previous").unwrap().x - 22.0 + 0.5);
    }
}
