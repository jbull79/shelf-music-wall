//! The A–Z rail: a fingertip runs down it and the albums shelf jumps to that letter; the letter
//! under the finger swells like the Dock and shows big beside it (F-29; Shelves.tsx, azRail.ts,
//! theme.css .az-rail / .az-bubble).

use super::Action;
use crate::geom::{Metrics, Rect};
use crate::input::Phase;
use crate::gpu::Gpu;
use crate::scene::{Element, Scene};
use crate::server::model::Item;
use crate::text::Text;
use crate::ui;

pub const LETTERS: [char; 27] = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '#'];
/// The rail shows past this many albums (Shelves.tsx `n > 30`).
const MIN_ALBUMS: usize = 30;
const SPREAD: f32 = 3.0;
const PEAK: f32 = 1.9;
const SHIFT: f32 = 14.0;
const RIGHT: f32 = 2.0;
/// The swell eases back over this once the finger lifts.
const SETTLE_MS: f64 = 90.0;
const BUBBLE: f32 = 96.0;
const BUBBLE_RIGHT: f32 = 92.0;
const BUBBLE_POP_MS: f64 = 120.0;

/// The letter a name files under: its first letter with a leading "The " skipped, or # for
/// anything not A–Z.
pub fn initial_of(name: &str) -> char {
    let t = name.trim();
    let t = match t.get(..4) {
        Some(p) if p.eq_ignore_ascii_case("the ") => t[4..].trim_start(),
        _ => t,
    };
    let c = t.chars().next().map(|c| c.to_uppercase().next().unwrap_or(c)).unwrap_or('#');
    if c.is_ascii_uppercase() { c } else { '#' }
}

/// Each letter's first spine on the albums shelf, if the rail shows at all: sorted by artist or by
/// title, with more than 30 albums (bookends are not albums).
pub fn first_spines(items: &[Item], sort: &str) -> Option<[Option<usize>; 27]> {
    if sort != "artist" && sort != "title" {
        return None;
    }
    let mut first = [None; 27];
    let mut n = 0;
    for (i, it) in items.iter().enumerate() {
        if it.bookend {
            continue;
        }
        n += 1;
        let k = initial_of(if sort == "title" { &it.title } else { &it.subtitle });
        let li = LETTERS.iter().position(|l| *l == k).unwrap_or(26);
        first[li].get_or_insert(i);
    }
    (n > MIN_ALBUMS).then_some(first)
}

/// The rail's swell for letter `i` with the finger on `active` (azRail.ts railScale).
pub fn swell(i: usize, active: Option<usize>) -> f32 {
    let Some(a) = active else { return 1.0 };
    let d = (i as f32 - a as f32).abs();
    if d >= SPREAD {
        return 1.0;
    }
    let t = 1.0 - d / SPREAD;
    1.0 + (PEAK - 1.0) * t * t
}

/// The rail's type for this screen: 17 px marks, or 9 px on a screen no taller than 480.
struct Size {
    font: f32,
    pad: [f32; 4], // top right bottom left
    span_w: f32,
    line: f32,
}

fn size(m: &Metrics) -> Size {
    if m.h <= 480.0 {
        Size { font: 9.0, pad: [4.0; 4], span_w: 14.0, line: 9.0 * 1.18 }
    } else {
        Size { font: 17.0, pad: [10.0, 8.0, 10.0, 14.0], span_w: 26.0, line: 17.0 * 1.25 }
    }
}

/// Where the rail is: at the right edge, centred down it.
pub fn rect(m: &Metrics) -> Rect {
    let s = size(m);
    let w = s.pad[3] + s.span_w + s.pad[1];
    let h = s.pad[0] + s.line * 27.0 + s.pad[2];
    Rect { x: m.w - RIGHT - w, y: ((m.h - h) / 2.0).round(), w, h }
}

/// Where a pointer event goes while a finger may be on the rail.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Route {
    /// The rail's finger: it scrubs.
    Rail,
    /// The rail's finger lifted.
    Release,
    /// Anyone else's: the wall's.
    Pass,
    /// A new finger came down while the rail held one whose lift never came: the scrub ends, and
    /// this finger goes on to the wall.
    Lost,
}

/// The rail's pointer capture: the one finger (or the mouse) that came down on it.
#[derive(Clone, Copy, Debug, Default)]
pub struct Capture {
    held: Option<(crate::input::Source, u64)>,
    /// When the held finger last said anything (ms): a quiet one may have lost its lift.
    seen: f64,
}

/// A held finger silent this long when another comes down is taken to have lost its lift.
const LOST_MS: f64 = 1000.0;

impl Capture {
    pub fn held(&self) -> bool {
        self.held.is_some()
    }
    pub fn route(&mut self, phase: Phase, source: crate::input::Source, id: u64, on_rail: bool, now_ms: f64) -> Route {
        match self.held {
            // the held finger coming down again: its lift was lost, and this is a new touch
            Some(h) if h == (source, id) && phase == Phase::Down => {
                self.held = None;
                if on_rail {
                    self.held = Some((source, id));
                    self.seen = now_ms;
                    Route::Rail
                } else {
                    Route::Lost // the scrub ends; this touch goes to the wall
                }
            }
            Some(h) if h == (source, id) => match phase {
                Phase::Up | Phase::Cancel => {
                    self.held = None;
                    Route::Release
                }
                _ => {
                    self.seen = now_ms;
                    Route::Rail
                }
            },
            // another finger while the held one is still about: a second finger, not a lost lift
            Some(_) if phase == Phase::Down && now_ms - self.seen < LOST_MS && !on_rail => Route::Pass,
            Some(_) if phase == Phase::Down => {
                self.held = None;
                if on_rail {
                    self.held = Some((source, id));
                    self.seen = now_ms;
                    Route::Rail
                } else {
                    Route::Lost
                }
            }
            Some(_) => Route::Pass,
            None if phase == Phase::Down && on_rail => {
                self.held = Some((source, id));
                self.seen = now_ms;
                Route::Rail
            }
            None => Route::Pass,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Rail {
    /// The letter under the finger, the finger's y, and when the bubble first showed.
    scrub: Option<(usize, f32, f64)>,
    /// The letter the finger lifted from, and when.
    released: Option<(usize, f64)>,
}

impl Rail {
    pub fn scrubbing(&self) -> bool {
        self.scrub.is_some()
    }

    /// The finger down or moving at `y`: the letter under it (clamped to A and #), and the jump to
    /// its first album if it has one.
    pub fn touch(&mut self, m: &Metrics, first: &[Option<usize>; 27], y: f32, now_ms: f64) -> Option<Action> {
        let r = rect(m);
        let i = (((y - r.y) / r.h) * 27.0).floor().clamp(0.0, 26.0) as usize;
        let since = self.scrub.map(|s| s.2).unwrap_or(now_ms);
        self.scrub = Some((i, y, since));
        self.released = None;
        first[i].map(Action::JumpAlbums)
    }

    pub fn release(&mut self, now_ms: f64) {
        if let Some((i, _, _)) = self.scrub.take() {
            self.released = Some((i, now_ms));
        }
    }

    /// Each letter's scale now: the swell while scrubbing, easing back after.
    pub fn scale(&self, i: usize, now_ms: f64) -> f32 {
        match (self.scrub, self.released) {
            (Some((a, _, _)), _) => swell(i, Some(a)),
            (None, Some((a, at))) => {
                let p = ((now_ms - at) / SETTLE_MS).clamp(0.0, 1.0) as f32;
                1.0 + (swell(i, Some(a)) - 1.0) * (1.0 - crate::anim::cubic_bezier(0.0, 0.0, 0.58, 1.0, p))
            }
            _ => 1.0,
        }
    }

    /// Still easing or popping: frames are needed.
    pub fn animating(&self, now_ms: f64) -> bool {
        self.released.is_some_and(|(_, at)| now_ms - at < SETTLE_MS) || self.scrub.is_some_and(|(_, _, since)| now_ms - since < BUBBLE_POP_MS)
    }

    pub fn draw(&self, scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, m: &Metrics, first: &[Option<usize>; 27], now_ms: f64) {
        let s = size(m);
        let r = rect(m);
        let now = self.scrub.map(|x| x.0);
        for (i, l) in LETTERS.iter().enumerate() {
            let sc = self.scale(i, now_ms);
            let right = r.x + s.pad[3] + s.span_w - (sc - 1.0) * SHIFT;
            let cy = r.y + s.pad[0] + (i as f32 + 0.5) * s.line;
            // scaled about the span's right centre
            let cx = right - s.span_w * sc / 2.0;
            let base = if now == Some(i) { ui::FG } else { ui::DIM };
            let a = if first[i].is_some() { 1.0 } else { 0.22 };
            // sizes in half-pixel steps, so an easing swell reuses its glyphs
            let size = (s.font * sc * 2.0).round() / 2.0;
            let st = ui::style(size, 700, [base[0], base[1], base[2], base[3] * a]);
            // text-shadow 0 1px 3px rgba(0,0,0,.85), as a dark copy a pixel down
            let sh = ui::style(size, 700, [0.0, 0.0, 0.0, 0.5 * a]);
            let l = l.to_string();
            ui::centred(scene, text, gpu.as_deref_mut(), &l, &sh, cx, cy + 1.0);
            ui::centred(scene, text, gpu.as_deref_mut(), &l, &st, cx, cy);
            if scene.tracking() {
                let mut state = serde_json::Map::new();
                state.insert("letter".into(), l.clone().into());
                state.insert("empty".into(), first[i].is_none().into());
                let lr = Rect { x: r.x + s.pad[3], y: cy - s.line / 2.0, w: s.span_w, h: s.line };
                scene.element(Element { testid: "az-letter", key: l.clone(), rect: lr, text: l.clone(), state });
            }
        }
        if scene.tracking() {
            scene.element(Element { testid: "az-rail", key: String::new(), rect: r, text: LETTERS.iter().collect(), state: Default::default() });
        }
        if let Some((i, y, since)) = self.scrub {
            let p = ((now_ms - since) / BUBBLE_POP_MS).clamp(0.0, 1.0) as f32;
            let e = crate::anim::cubic_bezier(0.0, 0.0, 0.58, 1.0, p);
            let d = BUBBLE * (0.7 + 0.3 * e);
            let (cx, cy) = (m.w - BUBBLE_RIGHT - BUBBLE / 2.0, y);
            let b = Rect { x: cx - d / 2.0, y: cy - d / 2.0, w: d, h: d };
            ui::fill(scene, b, d / 2.0, [20.0 / 255.0, 20.0 / 255.0, 24.0 / 255.0, 0.92 * e]);
            ui::border(scene, b, d / 2.0, [1.0, 1.0, 1.0, 0.14 * e]);
            let ink = if first[i].is_some() { ui::FG } else { ui::DIM };
            ui::centred(scene, text, gpu, &LETTERS[i].to_string(), &ui::style((54.0 * (0.7 + 0.3 * e) * 2.0).round() / 2.0, 800, [ink[0], ink[1], ink[2], ink[3] * e]), cx, cy);
            if scene.tracking() {
                let mut state = serde_json::Map::new();
                state.insert("empty".into(), first[i].is_none().into());
                scene.element(Element { testid: "az-bubble", key: LETTERS[i].to_string(), rect: b, text: LETTERS[i].to_string(), state });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_new_finger_on_a_captured_rail_ends_the_lost_capture() {
        use crate::input::Source;
        // finger 1's lift never came: a new finger elsewhere ends the scrub and goes to the wall
        let mut c = Capture::default();
        assert_eq!(c.route(Phase::Down, Source::Touch, 1, true, 0.0), Route::Rail);
        assert_eq!(c.route(Phase::Down, Source::Touch, 2, false, 2000.0), Route::Lost, "nothing from finger 1 for 2 s");
        assert!(!c.held());
        assert_eq!(c.route(Phase::Move, Source::Touch, 2, false, 2010.0), Route::Pass);
        // a new finger on the rail takes it over
        let mut c = Capture::default();
        c.route(Phase::Down, Source::Touch, 1, true, 0.0);
        assert_eq!(c.route(Phase::Down, Source::Touch, 3, true, 2000.0), Route::Rail);
        assert_eq!(c.route(Phase::Up, Source::Touch, 3, true, 2010.0), Route::Release);
    }

    #[test]
    fn a_real_second_finger_leaves_a_live_scrub_alone() {
        use crate::input::Source;
        // review A: a second finger on the wall while the first still scrubs ended the scrub
        let mut c = Capture::default();
        c.route(Phase::Down, Source::Touch, 1, true, 0.0);
        assert_eq!(c.route(Phase::Move, Source::Touch, 1, true, 50.0), Route::Rail);
        assert_eq!(c.route(Phase::Down, Source::Touch, 2, false, 100.0), Route::Pass, "finger 1 moved 50 ms ago: it is still there");
        assert_eq!(c.route(Phase::Move, Source::Touch, 1, true, 120.0), Route::Rail, "and still scrubs");
    }

    #[test]
    fn a_lost_lift_whose_id_comes_back_is_a_new_touch() {
        use crate::input::Source;
        // review A: the next touch reused the lost finger's id and was taken as the scrub going on
        let mut c = Capture::default();
        c.route(Phase::Down, Source::Touch, 1, true, 0.0);
        assert_eq!(c.route(Phase::Down, Source::Touch, 1, false, 3000.0), Route::Lost, "off the rail: the wall's");
        assert!(!c.held());
        c.route(Phase::Down, Source::Touch, 1, true, 4000.0);
        assert_eq!(c.route(Phase::Down, Source::Touch, 1, true, 6000.0), Route::Rail, "on the rail again: a new scrub");
    }

    use super::*;
    use crate::geom::metrics;

    fn item(artist: &str, title: &str) -> Item {
        Item { id: format!("{artist}/{title}"), kind: "albums".into(), title: title.into(), subtitle: artist.into(), ..Item::default() }
    }

    fn library(n: usize) -> Vec<Item> {
        (0..n).map(|i| item(&format!("{}rtist {i}", ['A', 'C', 'M'][i * 3 / n]), &format!("Title {i}"))).collect()
    }

    #[test]
    fn the_rail_files_the_beatles_under_b_and_digits_under_hash() {
        assert_eq!(initial_of("The Beatles"), 'B');
        assert_eq!(initial_of("  the who"), 'W');
        assert_eq!(initial_of("Theme Park"), 'T');
        assert_eq!(initial_of("10cc"), '#');
        assert_eq!(initial_of("björk"), 'B');
        assert_eq!(initial_of("Édith Piaf"), '#', "only A–Z, as the web compares 'A'..'Z'");
        assert_eq!(initial_of(""), '#');
        // a multi-byte letter in the first four bytes (a real library's Dvořák crashed the wall)
        assert_eq!(initial_of("Dvořák"), 'D');
        assert_eq!(initial_of("Thé Dansant"), 'T');
        assert_eq!(initial_of("日本"), '#');
    }

    #[test]
    fn the_rail_shows_only_for_artist_or_title_sorts_over_30_albums() {
        assert!(first_spines(&library(31), "artist").is_some());
        assert!(first_spines(&library(30), "artist").is_none());
        assert!(first_spines(&library(31), "title").is_some());
        assert!(first_spines(&library(100), "year").is_none());
        assert!(first_spines(&library(100), "added").is_none());
        let mut with_ends = library(30);
        with_ends.insert(0, Item { bookend: true, title: "1970s".into(), ..Item::default() });
        assert!(first_spines(&with_ends, "artist").is_none(), "bookends are not albums");
        let f = first_spines(&library(60), "artist").unwrap();
        assert_eq!((f[0], f[1], f[2], f[12]), (Some(0), None, Some(20), Some(40)));
        let t = first_spines(&library(60), "title").unwrap();
        assert_eq!(t[19], Some(0), "by title: T");
    }

    #[test]
    fn scrubbing_past_the_ends_clamps_to_a_and_hash() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let f = first_spines(&library(60), "artist").unwrap();
        let mut r = Rail::default();
        let rr = rect(&m);
        assert_eq!(r.touch(&m, &f, -500.0, 0.0), Some(Action::JumpAlbums(0)));
        assert_eq!(r.scrub.unwrap().0, 0);
        r.touch(&m, &f, 5000.0, 10.0);
        assert_eq!(r.scrub.unwrap().0, 26, "#");
        r.touch(&m, &f, rr.y + rr.h * (12.5 / 27.0), 20.0);
        assert_eq!(r.scrub.unwrap().0, 12, "M");
    }

    #[test]
    fn an_empty_letter_does_not_jump() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let f = first_spines(&library(60), "artist").unwrap();
        let mut r = Rail::default();
        let rr = rect(&m);
        assert_eq!(r.touch(&m, &f, rr.y + rr.h * (1.5 / 27.0), 0.0), None, "nobody under B");
        assert_eq!(r.scrub.unwrap().0, 1, "but the bubble shows B");
        let mut s = Scene::new([0.0; 4]);
        r.draw(&mut s, &mut Text::new(1.0), None, &m, &f, 500.0);
        let b = s.elements().iter().find(|e| e.testid == "az-bubble").unwrap();
        assert_eq!((b.key.as_str(), b.state["empty"].as_bool()), ("B", Some(true)));
    }

    #[test]
    fn the_swell_peaks_at_1_9_and_spans_three_letters() {
        assert_eq!(swell(5, Some(5)), 1.9);
        assert!((swell(6, Some(5)) - (1.0 + 0.9 * (2.0f32 / 3.0).powi(2))).abs() < 1e-6);
        assert!((swell(3, Some(5)) - (1.0 + 0.9 / 9.0)).abs() < 1e-6);
        assert_eq!(swell(8, Some(5)), 1.0);
        assert_eq!(swell(2, Some(5)), 1.0);
        assert_eq!(swell(5, None), 1.0);
        // and eases back over 90 ms once the finger lifts
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let f = first_spines(&library(60), "artist").unwrap();
        let mut r = Rail::default();
        r.touch(&m, &f, rect(&m).y + 1.0, 0.0);
        r.release(1000.0);
        assert!(r.scale(0, 1030.0) > 1.0 && r.scale(0, 1030.0) < 1.9);
        assert!(r.animating(1050.0));
        assert_eq!(r.scale(0, 1090.0), 1.0);
        assert!(!r.animating(1100.0));
    }

    #[test]
    fn the_rail_sits_at_the_right_edge_and_fits_a_short_screen() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let r = rect(&m);
        assert_eq!((r.right(), r.w), (2558.0, 48.0));
        assert!((r.h - (20.0 + 27.0 * 21.25)).abs() < 1e-3);
        let small = rect(&metrics(1600.0, 450.0, 1.0, "auto"));
        assert!(small.h < 450.0 && small.w == 22.0);
    }

    #[test]
    fn the_rail_holds_only_the_finger_that_came_down_on_it() {
        use crate::input::Source;
        let mut c = Capture::default();
        // finger 1 is on the shelf; finger 2 lands on the rail
        assert_eq!(c.route(Phase::Down, Source::Touch, 1, false, 0.0), Route::Pass);
        assert_eq!(c.route(Phase::Down, Source::Touch, 2, true, 0.0), Route::Rail);
        assert_eq!(c.route(Phase::Move, Source::Touch, 1, false, 0.0), Route::Pass, "finger 1 still drags the wall");
        assert_eq!(c.route(Phase::Move, Source::Touch, 2, false, 0.0), Route::Rail, "finger 2 scrubs, even off the rail");
        assert_eq!(c.route(Phase::Up, Source::Touch, 1, false, 0.0), Route::Pass, "finger 1's lift ends its drag");
        assert_eq!(c.route(Phase::Up, Source::Touch, 2, false, 0.0), Route::Release);
        assert_eq!(c.route(Phase::Move, Source::Touch, 2, false, 0.0), Route::Pass);
        // a mouse on the rail is captured too, and released by its own lift
        assert_eq!(c.route(Phase::Down, Source::Mouse, 0, true, 0.0), Route::Rail);
        assert_eq!(c.route(Phase::Cancel, Source::Mouse, 0, false, 0.0), Route::Release);
        assert!(!c.held());
    }
}
