//! The top chrome: a row of round buttons that slides down when reached for and hides itself 4 s
//! later, the handle that reveals it, and the rescanning pill (F-06, F-07, F-25; App.tsx,
//! theme.css .chrome / .chrome-handle / .rescanning). The search field arrives with the keyboard
//! (stage 4); of the buttons, 🎲 works now and the rest wait for their stages (plan ruling 4).

use crate::anim::cubic_bezier;
use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::overlays::Action;
use crate::scene::{Element, Quad, Scene, Tex};
use crate::server::model::SyncStatus;
use crate::text::Text;
use crate::field::Field;
use crate::ui;

pub const HIDE_MS: f64 = 4000.0;
const SLIDE_MS: f64 = 340.0;
const FADE_MS: f64 = 240.0;
pub const PRESS_MS: f64 = 120.0;

/// A pressed button's scale: down to .9 over 120 ms from `down`, back to 1 over 120 ms from `up`
/// (transform .12s ease, the web's buttons; the chrome's and the bar's).
pub fn press_scale(down: f64, up: Option<f64>, now_ms: f64) -> f32 {
    let p_in = ((now_ms - down) / PRESS_MS).clamp(0.0, 1.0) as f32;
    let held = 1.0 - 0.1 * cubic_bezier(0.25, 0.1, 0.25, 1.0, p_in);
    match up {
        None => held,
        Some(u) => {
            let p_out = ((now_ms - u) / PRESS_MS).clamp(0.0, 1.0) as f32;
            held + (1.0 - held) * cubic_bezier(0.25, 0.1, 0.25, 1.0, p_out)
        }
    }
}
const PAD: [f32; 3] = [26.0, 30.0, 22.0]; // top, sides, bottom
const GAP: f32 = 16.0;
const BUTTON: f32 = 58.0;
pub const HEIGHT: f32 = PAD[0] + BUTTON + PAD[2];
const HANDLE_H: f32 = 44.0;
/// How far a finger must move up on the chrome to swipe it away.
pub const SWIPE_PX: f32 = 24.0;
/// How often the wall asks whether the library is being re-read, ms.
pub const SYNC_POLL_MS: u64 = 5000;
const PULSE_MS: f64 = 1600.0;

/// One button: its glyph, what it does and its test id.
#[derive(Clone, Debug, PartialEq)]
pub struct Button {
    pub glyph: &'static str,
    pub action: Action,
    pub testid: &'static str,
    pub rect: Rect,
}

/// The buttons in order (App.tsx); 🎙️ only with podcasts on.
pub fn buttons(podcasts: bool) -> Vec<Button> {
    let all: [(&str, Action, &str, bool); 6] = [
        ("⚙", Action::OpenPanel(crate::panels::PanelKind::Settings), "settings-open", true),
        ("♫", Action::OpenPanel(crate::panels::PanelKind::Playlists), "playlists-open", true),
        ("📻", Action::OpenPanel(crate::panels::PanelKind::Radio), "radio-open", true),
        ("🎙️", Action::OpenPanel(crate::panels::PanelKind::Podcasts), "podcasts-open", podcasts),
        ("🎲", Action::Surprise, "surprise", true),
        ("📱", Action::Pairing, "pair-open", true),
    ];
    all.into_iter()
        .filter(|b| b.3)
        .enumerate()
        .map(|(i, (glyph, action, testid, _))| Button { glyph, action, testid, rect: Rect { x: PAD[1] + i as f32 * (BUTTON + GAP), y: PAD[0], w: BUTTON, h: BUTTON } })
        .collect()
}

/// The search box after the buttons (theme.css .search input: 340 × 58, radius 29).
pub const SEARCH_W: f32 = 340.0;
const SEARCH_PAD: f32 = 22.0;
const SEARCH_GAP: f32 = 10.0;

pub fn search_rect(podcasts: bool) -> Rect {
    Rect { x: PAD[1] + buttons(podcasts).len() as f32 * (BUTTON + GAP), y: PAD[0], w: SEARCH_W, h: BUTTON }
}

/// The ✕ beside it (shown only with a query).
pub fn clear_rect(podcasts: bool) -> Rect {
    Rect { x: search_rect(podcasts).right() + SEARCH_GAP, w: BUTTON, ..search_rect(podcasts) }
}

/// Where the rescanning pill starts: after the search, and its ✕ if shown.
pub fn pill_x(podcasts: bool, clear_shown: bool) -> f32 {
    if clear_shown { clear_rect(podcasts).right() + GAP } else { search_rect(podcasts).right() + GAP }
}

/// The search box's text style (19 px) and its padding from each side.
pub fn search_style(alpha: f32) -> crate::text::Style {
    ui::style(19.0, 400, [1.0, 1.0, 1.0, alpha])
}
pub const SEARCH_TEXT_PAD: f32 = SEARCH_PAD;

/// The rescanning pill's words: what, and how far (F-25); None when not scanning.
pub fn rescanning_text(s: Option<&SyncStatus>) -> Option<(String, String)> {
    let s = s.filter(|s| s.scan.scanning)?;
    let n = match s.scan.count {
        None => "counting\u{2026}".to_string(),
        Some(c) => format!("{} tracks found", thousands(c)),
    };
    Some(("Re-reading the library".into(), format!("{n} \u{b7} {} albums on the shelf so far", thousands(s.albums))))
}

/// As toLocaleString in en-GB: 12,345.
fn thousands(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

#[derive(Clone, Debug, Default)]
pub struct Chrome {
    /// When it last came down, and when its timer hides it (None: never shown).
    down_at: f64,
    hide_at: Option<f64>,
    /// A finger on a button: which, when it went down, when it came up.
    press: Option<(usize, f64, Option<f64>)>,
    /// Held down with no timer while the search box has focus.
    held: bool,
    /// Where a finger came down on the shown chrome, for a swipe up that hides it; and, once it
    /// has, that the rest of the touch is the swipe's (the owner, 2026-10-27).
    swipe: Option<f32>,
    swallow: bool,
}

impl Chrome {
    /// Show it (the handle, or the shelf coming up for the first time) and restart its timer.
    pub fn reveal(&mut self, now_ms: f64) {
        if !self.shown(now_ms) {
            self.down_at = now_ms;
        }
        self.hide_at = Some(now_ms + HIDE_MS);
    }

    /// Down: on the screen now (the timer has not run out).
    pub fn shown(&self, now_ms: f64) -> bool {
        self.held || self.hide_at.is_some_and(|t| now_ms < t)
    }

    /// Never out from under someone typing: while the search box has focus the timer re-arms
    /// each time it runs out, as the web's does (App.tsx showChrome).
    /// Held, it needs no timer and so no wake (review B: a wake every 4 s drew a frame); let go,
    /// it hides 4 s later.
    pub fn keep_while(&mut self, focused: bool, now_ms: f64) {
        if focused && !self.held && self.shown(now_ms) {
            self.held = true;
        } else if !focused && self.held {
            self.held = false;
            self.hide_at = Some(now_ms + HIDE_MS);
        }
    }

    /// A finger on the chrome now at `y`: moved up `SWIPE_PX` from where it came down, the chrome
    /// goes at once, rather than waiting for its timer. True when this move did it.
    pub fn swipe_to(&mut self, y: f32, now_ms: f64) -> bool {
        match self.swipe {
            Some(y0) if y0 - y >= SWIPE_PX => {
                self.swipe = None;
                self.swallow = true;
                self.press = None;
                self.hide_at = Some(now_ms);
                true
            }
            _ => false,
        }
    }

    /// The touch that swiped the chrome away: the rest of it is the swipe's, not the shelf's.
    pub fn swallowing(&self) -> bool {
        self.swallow
    }

    /// When the timer will hide it.
    pub fn hides_at(&self) -> Option<f64> {
        if self.held { None } else { self.hide_at }
    }

    /// How far down it is (0 up and away, 1 down) and its opacity, now.
    pub fn slide(&self, now_ms: f64) -> (f32, f32) {
        let Some(hide) = self.hide_at else { return (0.0, 0.0) };
        // held: down (and still sliding in, if it only just came)
        let hide = if self.held { f64::INFINITY } else { hide };
        let (since, down) = if now_ms < hide { (now_ms - self.down_at, true) } else { (now_ms - hide, false) };
        let p = cubic_bezier(0.22, 1.0, 0.36, 1.0, (since / SLIDE_MS).clamp(0.0, 1.0) as f32);
        let o = cubic_bezier(0.25, 0.1, 0.25, 1.0, (since / FADE_MS).clamp(0.0, 1.0) as f32);
        if down { (p, o) } else { (1.0 - p, 1.0 - o) }
    }

    /// How far above its resting place it is drawn now, px (0 once down): a finger lands on it
    /// where it is drawn, as on the web's translated .chrome (a tap mid-slide on the box focuses it).
    fn lift(&self, now_ms: f64) -> f32 {
        (1.0 - self.slide(now_ms).0) * HEIGHT
    }

    /// Sliding or fading, or a button easing: frames are needed.
    pub fn animating(&self, now_ms: f64) -> bool {
        let moving = self.hide_at.is_some_and(|h| (0.0..SLIDE_MS).contains(&(now_ms - self.down_at)) || (!self.held && (0.0..SLIDE_MS).contains(&(now_ms - h))));
        // the squash takes 120 ms each way; a finger resting there afterwards changes nothing
        let pressing = self.press.is_some_and(|(_, down, up)| match up {
            None => now_ms - down < PRESS_MS,
            Some(u) => now_ms - u < PRESS_MS,
        });
        moving || pressing
    }

    /// The handle, the strip that reveals the chrome while it is away.
    pub fn handle(m: &Metrics) -> Rect {
        Rect { x: 0.0, y: 0.0, w: m.w, h: HANDLE_H }
    }

    /// A finger down at (x, y): on a button, it squashes.
    pub fn press(&mut self, x: f32, y: f32, podcasts: bool, query: bool, now_ms: f64) {
        let finger = y; // the swipe measures the finger, not the chrome's slide
        let y = y + self.lift(now_ms);
        if !self.shown(now_ms) || y > HEIGHT {
            return;
        }
        // pointerdown anywhere on the chrome re-shows it and restarts the timer (F-06)
        self.reveal(now_ms);
        // a swipe up from here hides it; never while someone types in its box
        self.swipe = (!self.held).then_some(finger);
        let bs = buttons(podcasts);
        // the ✕ (while there is a query) is a chrome button too, after the round ones
        let clear = (query && clear_rect(podcasts).contains(x, y)).then_some(bs.len());
        self.press = bs.iter().position(|b| b.rect.contains(x, y)).or(clear).map(|i| (i, now_ms, None));
    }

    pub fn release(&mut self, now_ms: f64) {
        self.swipe = None;
        self.swallow = false;
        if let Some(p) = &mut self.press {
            p.2.get_or_insert(now_ms);
        }
    }

    /// A tap at (x, y): the handle reveals; a tap anywhere on the chrome restarts its timer, and
    /// a button does what it does. None: not the chrome's.
    pub fn hit(&mut self, x: f32, y: f32, m: &Metrics, podcasts: bool, query: bool, now_ms: f64) -> Option<Action> {
        if !self.shown(now_ms) {
            return Chrome::handle(m).contains(x, y).then_some(Action::RevealChrome);
        }
        let y = y + self.lift(now_ms);
        if y > HEIGHT {
            return None;
        }
        self.reveal(now_ms);
        if search_rect(podcasts).contains(x, y) {
            return Some(Action::FocusSearch(x));
        }
        if query && clear_rect(podcasts).contains(x, y) {
            return Some(Action::ClearSearch);
        }
        buttons(podcasts).into_iter().find(|b| b.rect.contains(x, y)).map(|b| b.action).or(Some(Action::RevealChrome))
    }

    fn scale(&self, i: usize, now_ms: f64) -> f32 {
        match self.press {
            Some((b, down, up)) if b == i => press_scale(down, up, now_ms),
            _ => 1.0,
        }
    }

    /// Draw it as far down as it is, with the backdrop picture `fade` (a vertical gradient).
    #[allow(clippy::too_many_arguments)]
    pub fn draw(&self, scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, m: &Metrics, fade: Tex, podcasts: bool, sync: Option<&SyncStatus>, search: Option<(&Field, bool)>, now_ms: f64) {
        let (p, o) = self.slide(now_ms);
        if !self.shown(now_ms) {
            // away (or going): the grabber on the handle, a hint that it is up here (F-07 .peek)
            let g = Rect { x: m.w / 2.0 - 24.0, y: 7.0, w: 48.0, h: 5.0 };
            ui::fill(scene, Rect { y: g.y + 1.0, ..g }, 3.0, [0.0, 0.0, 0.0, 0.25]);
            ui::fill(scene, g, 3.0, [1.0, 1.0, 1.0, 0.3]);
            if scene.tracking() {
                scene.element(Element { testid: "chrome-handle", key: String::new(), rect: Chrome::handle(m), text: String::new(), state: Default::default() });
            }
        }
        if o <= 0.0 && p <= 0.0 {
            return;
        }
        let dy = -(1.0 - p) * HEIGHT;
        if scene.tracking() && self.shown(now_ms) {
            scene.element(Element { testid: "chrome", key: String::new(), rect: Rect { x: 0.0, y: dy, w: m.w, h: HEIGHT }, text: String::new(), state: Default::default() });
        }
        scene.push(fade, Quad::rect(Rect { x: 0.0, y: dy, w: m.w, h: HEIGHT }, [1.0, 1.0, 1.0, o]));
        let bs = buttons(podcasts);
        let rects: Vec<(Rect, (f32, f32), f32)> = bs
            .iter()
            .enumerate()
            .map(|(i, b)| {
                let s = self.scale(i, now_ms);
                let c = (b.rect.x + BUTTON / 2.0, b.rect.y + BUTTON / 2.0 + dy);
                (Rect { x: c.0 - BUTTON * s / 2.0, y: c.1 - BUTTON * s / 2.0, w: BUTTON * s, h: BUTTON * s }, c, s)
            })
            .collect();
        let ws = ui::style(17.0, 600, [1.0, 1.0, 1.0, o]);
        let ds = ui::style(17.0, 400, [1.0, 1.0, 1.0, 0.45 * o]);
        let pill = rescanning_text(sync).map(|(what, detail)| {
            let (ww, dw) = (ui::width(text, &what, &ws), ui::width(text, &detail, &ds));
            let x = pill_x(podcasts, search.is_some_and(|(f, _)| !f.value.is_empty()));
            let r = Rect { x, y: PAD[0] + dy, w: 24.0 + 10.0 + 14.0 + ww + 14.0 + dw + 24.0, h: BUTTON };
            (what, detail, ww, dw, r)
        });
        // every shape first, then every glyph: a few draws, not two a button
        for (r, _, _) in &rects {
            ui::fill(scene, *r, r.w / 2.0, [1.0, 1.0, 1.0, 0.08 * o]);
        }
        if let Some((_, _, _, _, r)) = &pill {
            ui::fill(scene, *r, 29.0, [1.0, 1.0, 1.0, 0.05 * o]);
            ui::border(scene, *r, 29.0, [ui::LINE[0], ui::LINE[1], ui::LINE[2], ui::LINE[3] * o]);
            let pulse = 0.25 + 0.75 * crate::anim::ease_in_out({
                let q = (now_ms % PULSE_MS / PULSE_MS) as f32;
                if q < 0.5 { q * 2.0 } else { 2.0 - q * 2.0 }
            });
            ui::fill(scene, Rect { x: r.x + 24.0, y: r.y + BUTTON / 2.0 - 5.0, w: 10.0, h: 10.0 }, 5.0, [ui::ACCENT[0], ui::ACCENT[1], ui::ACCENT[2], pulse * o]);
        }
        if let Some((f, focused)) = search {
            let b = Rect { y: PAD[0] + dy, ..search_rect(podcasts) };
            ui::fill(scene, b, 29.0, [1.0, 1.0, 1.0, 0.07 * o]);
            ui::border(scene, b, 29.0, [ui::LINE[0], ui::LINE[1], ui::LINE[2], ui::LINE[3] * o]);
            crate::field::draw_field(scene, text, gpu.as_deref_mut(), b, SEARCH_PAD, f, &search_style(o), "Search the shelf", focused);
            if focused {
                crate::field::focus_ring(scene, b, 29.0);
            }
            if scene.tracking() {
                let mut st = serde_json::Map::new();
                st.insert("focused".into(), focused.into());
                st.insert("value".into(), f.value.clone().into());
                scene.element(Element { testid: "search", key: String::new(), rect: b, text: f.value.clone(), state: st });
            }
            if !f.value.is_empty() {
                let k = self.scale(bs.len(), now_ms);
                let c0 = Rect { y: PAD[0] + dy, ..clear_rect(podcasts) };
                let c = Rect { x: c0.x + c0.w * (1.0 - k) / 2.0, y: c0.y + c0.h * (1.0 - k) / 2.0, w: c0.w * k, h: c0.h * k };
                ui::fill(scene, c, c.w / 2.0, [1.0, 1.0, 1.0, 0.08 * o]);
                ui::centred(scene, text, gpu.as_deref_mut(), "\u{2715}", &ui::style((22.0 * k * 2.0).round() / 2.0, 400, [1.0, 1.0, 1.0, o]), c.x + c.w / 2.0, c.y + c.h / 2.0);
                if scene.tracking() {
                    scene.element(Element { testid: "search-clear", key: String::new(), rect: c, text: "\u{2715}".into(), state: Default::default() });
                }
            }
        }
        for (b, (r, c, s)) in bs.iter().zip(&rects) {
            ui::centred(scene, text, gpu.as_deref_mut(), b.glyph, &ui::style((24.0 * s * 2.0).round() / 2.0, 400, [1.0, 1.0, 1.0, o]), c.0, c.1);
            if scene.tracking() {
                scene.element(Element { testid: b.testid, key: String::new(), rect: *r, text: b.glyph.into(), state: Default::default() });
            }
        }
        if let Some((what, detail, ww, dw, r)) = pill {
            let cy = r.y + BUTTON / 2.0;
            ui::centred(scene, text, gpu.as_deref_mut(), &what, &ws, r.x + 48.0 + ww / 2.0, cy);
            ui::centred(scene, text, gpu, &detail, &ds, r.x + 48.0 + ww + 14.0 + dw / 2.0, cy);
            if scene.tracking() {
                scene.element(Element { testid: "rescanning", key: String::new(), rect: r, text: format!("{what} {detail}"), state: Default::default() });
            }
        }
    }
}

/// The chrome's backdrop: `rgba(10,10,12,.94)` down to 40 %, then to clear.
pub fn fade_image() -> image::RgbaImage {
    image::RgbaImage::from_fn(4, 64, |_, y| {
        let t = (y as f32 + 0.5) / 64.0;
        let a = if t <= 0.4 { 0.94 } else { 0.94 * (1.0 - (t - 0.4) / 0.6) };
        image::Rgba([10, 10, 12, (a * 255.0).round() as u8])
    })
}

#[cfg(test)]
mod tests {

    #[test]
    fn a_swipe_up_on_the_chrome_hides_it_at_once() {
        // The owner 2026-10-27: swipe the bars away rather than wait for their time-out
        let mut c = Chrome::default();
        c.reveal(0.0);
        c.press(1200.0, 60.0, false, false, 100.0);
        assert!(!c.swipe_to(50.0, 120.0), "a small move is not a swipe");
        assert!(c.shown(130.0));
        assert!(c.swipe_to(60.0 - SWIPE_PX, 140.0), "up far enough: swiped");
        assert!(!c.shown(150.0), "hidden at once");
        assert!(c.swallowing(), "the rest of that touch is the swipe's");
        c.release(200.0);
        assert!(!c.swallowing());
    }

    #[test]
    fn a_swipe_down_or_one_begun_off_the_chrome_does_nothing() {
        let mut c = Chrome::default();
        c.reveal(0.0);
        c.press(1200.0, 60.0, false, false, 100.0);
        assert!(!c.swipe_to(160.0, 120.0), "down is not away");
        let mut c = Chrome::default();
        c.reveal(0.0);
        c.press(1200.0, 400.0, false, false, 100.0); // below the chrome
        assert!(!c.swipe_to(100.0, 120.0));
        assert!(c.shown(130.0));
    }

    #[test]
    fn the_chrome_stays_while_someone_types() {
        let mut c = Chrome::default();
        c.reveal(0.0);
        c.keep_while(true, 10.0);
        c.press(1200.0, 60.0, false, false, 100.0);
        assert!(!c.swipe_to(0.0, 120.0));
        assert!(c.shown(130.0));
    }

    use super::*;
    use crate::geom::metrics;
    use crate::server::model::Scan;

    fn edge() -> Metrics {
        metrics(2560.0, 720.0, 1.0, "auto")
    }

    #[test]
    fn the_chrome_buttons_open_their_panels() {
        use crate::panels::PanelKind;
        let acts = |podcasts: bool| buttons(podcasts).into_iter().map(|b| (b.testid, b.action)).collect::<Vec<_>>();
        let on = acts(true);
        assert!(on.contains(&("playlists-open", Action::OpenPanel(PanelKind::Playlists))));
        assert!(on.contains(&("radio-open", Action::OpenPanel(PanelKind::Radio))));
        assert!(on.contains(&("podcasts-open", Action::OpenPanel(PanelKind::Podcasts))));
        assert!(!acts(false).iter().any(|a| a.0 == "podcasts-open"), "🎙️ only with podcasts on");
    }

    #[test]
    fn the_box_sits_after_the_buttons_and_the_clear_shows_only_with_a_query() {
        let m = edge();
        let b = search_rect(true);
        assert_eq!(b, Rect { x: 30.0 + 6.0 * 74.0, y: 26.0, w: 340.0, h: 58.0 });
        assert_eq!(search_rect(false).x, 30.0 + 5.0 * 74.0);
        assert_eq!(clear_rect(true), Rect { x: b.right() + 10.0, y: 26.0, w: 58.0, h: 58.0 });
        let mut c = Chrome::default();
        c.reveal(0.0);
        assert_eq!(c.hit(b.x + 100.0, 50.0, &m, true, false, 400.0), Some(Action::FocusSearch(b.x + 100.0)));
        let cl = clear_rect(true);
        assert_eq!(c.hit(cl.x + 29.0, 50.0, &m, true, true, 410.0), Some(Action::ClearSearch));
        assert_eq!(c.hit(cl.x + 29.0, 50.0, &m, true, false, 420.0), Some(Action::RevealChrome), "no ✕ without a query");
        // drawn: the box always, the ✕ only with a query, and the pill after them
        let draw = |f: &Field| {
            let mut s = Scene::new([0.0; 4]);
            c.draw(&mut s, &mut Text::new(1.0), None, &m, Tex::White, true, None, Some((f, false)), 400.0);
            s
        };
        let s = draw(&Field::default());
        let e = s.elements().iter().find(|e| e.testid == "search").unwrap();
        assert_eq!(e.rect, b);
        assert_eq!(e.state["focused"], false);
        assert!(!s.elements().iter().any(|e| e.testid == "search-clear"));
        let s = draw(&Field::new("abba"));
        assert_eq!(s.elements().iter().find(|e| e.testid == "search").unwrap().state["value"], "abba");
        assert_eq!(s.elements().iter().find(|e| e.testid == "search-clear").unwrap().rect, cl);
    }

    #[test]
    fn a_tap_mid_slide_lands_where_the_box_is_drawn() {
        // the web's .chrome slides by transform, so the box takes a tap where it is drawn
        let m = edge();
        let mut c = Chrome::default();
        c.reveal(0.0);
        let mut s = Scene::new([0.0; 4]);
        c.draw(&mut s, &mut Text::new(1.0), None, &m, Tex::White, true, None, Some((&Field::default(), false)), 30.0);
        let drawn = s.elements().iter().find(|e| e.testid == "search").unwrap().rect;
        assert!(drawn.y + drawn.h / 2.0 < search_rect(true).y, "still well up: {drawn:?}");
        let (x, y) = (drawn.x + 100.0, drawn.y + drawn.h / 2.0);
        assert_eq!(c.hit(x, y, &m, true, false, 30.0), Some(Action::FocusSearch(x)));
        // and the resting place, not yet reached, is the wall's
        assert_eq!(c.hit(x, search_rect(true).bottom() - 2.0, &m, true, false, 30.0), None);
    }

    #[test]
    fn the_clear_squashes_as_the_buttons_do() {
        // review B minor: .chrome button:active { scale(.9) } takes in the ✕ too
        let m = edge();
        let mut c = Chrome::default();
        c.reveal(0.0);
        let cl = clear_rect(true);
        c.press(cl.x + 29.0, cl.y + 29.0, true, true, 1000.0);
        assert!(c.animating(1050.0));
        let mut s = Scene::new([0.0; 4]);
        c.draw(&mut s, &mut Text::new(1.0), None, &m, Tex::White, true, None, Some((&Field::new("ab"), false)), 1200.0);
        let r = s.elements().iter().find(|e| e.testid == "search-clear").unwrap().rect;
        assert!((r.w - 58.0 * 0.9).abs() < 0.5, "{}", r.w);
        // no query, no ✕: a press there squashes nothing
        let mut c = Chrome::default();
        c.reveal(0.0);
        c.press(cl.x + 29.0, cl.y + 29.0, true, false, 1000.0);
        assert!(!c.animating(1050.0));
    }

    #[test]
    fn the_rescanning_pill_follows_the_search() {
        assert_eq!(pill_x(true, false), search_rect(true).right() + GAP);
        assert_eq!(pill_x(true, true), clear_rect(true).right() + GAP);
    }

    #[test]
    fn the_chrome_stays_down_while_the_box_has_focus() {
        let mut c = Chrome::default();
        c.reveal(0.0);
        c.keep_while(true, 1000.0);
        // held with no timer: no wake, no frame while the box sits focused (review B)
        assert_eq!(c.hides_at(), None);
        assert!(c.shown(4000.0) && c.shown(60_000.0));
        assert_eq!(c.slide(60_000.0), (1.0, 1.0));
        assert!(!c.animating(60_000.0));
        // focus gone: it hides 4 s later, as the web's re-armed timer does
        c.keep_while(false, 60_000.0);
        assert_eq!(c.hides_at(), Some(64_000.0));
        assert!(c.shown(63_999.0) && !c.shown(64_000.0));
        // and unfocused it never holds
        let mut c = Chrome::default();
        c.reveal(0.0);
        c.keep_while(false, 4500.0);
        assert!(!c.shown(4500.0));
    }

    #[test]
    fn the_chrome_hides_4_seconds_after_it_was_shown() {
        let mut c = Chrome::default();
        assert!(!c.shown(0.0), "hidden at first");
        c.reveal(1000.0);
        assert!(c.shown(4999.0));
        assert!(!c.shown(5000.0));
        assert_eq!(c.hides_at(), Some(5000.0));
        assert_eq!(c.slide(1000.0 + 340.0), (1.0, 1.0));
        assert_eq!(c.slide(5000.0 + 340.0), (0.0, 0.0));
        assert!(c.animating(1100.0) && c.animating(5100.0) && !c.animating(3000.0) && !c.animating(6000.0));
    }

    #[test]
    fn a_tap_on_the_handle_shows_it_and_restarts_the_timer() {
        let m = edge();
        let mut c = Chrome::default();
        assert_eq!(c.hit(1280.0, 20.0, &m, true, false, 0.0), Some(Action::RevealChrome));
        assert_eq!(c.hit(1280.0, 300.0, &m, true, false, 0.0), None, "below the handle: the wall's");
        c.reveal(0.0);
        // a tap on the chrome (not a button) keeps it down another 4 s
        assert_eq!(c.hit(2000.0, 50.0, &m, true, false, 3000.0), Some(Action::RevealChrome));
        assert!(c.shown(6500.0));
        assert_eq!(c.hit(2000.0, 300.0, &m, true, false, 3500.0), None);
    }

    #[test]
    fn only_working_buttons_act() {
        let m = edge();
        let mut c = Chrome::default();
        c.reveal(0.0);
        let at = |b: &Button| (b.rect.x + 29.0, b.rect.y + 29.0);
        let bs = buttons(true);
        let (x, y) = at(bs.iter().find(|b| b.glyph == "🎲").unwrap());
        assert_eq!(c.hit(x, y, &m, true, false, 400.0), Some(Action::Surprise));
        let (x, y) = at(&bs[0]);
        assert_eq!(c.hit(x, y, &m, true, false, 410.0), Some(Action::OpenPanel(crate::panels::PanelKind::Settings)));
        assert_eq!(bs.iter().map(|b| b.rect.x).collect::<Vec<_>>(), vec![30.0, 104.0, 178.0, 252.0, 326.0, 400.0]);
    }

    #[test]
    fn the_podcasts_button_only_with_podcasts_on() {
        assert!(buttons(true).iter().any(|b| b.testid == "podcasts-open"));
        assert!(!buttons(false).iter().any(|b| b.testid == "podcasts-open"));
        assert_eq!(buttons(false).len(), 5);
    }

    #[test]
    fn a_pressed_button_squashes_to_nine_tenths_and_back() {
        let mut c = Chrome::default();
        c.reveal(0.0);
        c.press(59.0, 55.0, true, false, 100.0);
        assert!((c.scale(0, 220.0) - 0.9).abs() < 1e-4);
        c.release(300.0);
        assert!((c.scale(0, 420.0) - 1.0).abs() < 1e-4);
        assert_eq!(c.scale(1, 220.0), 1.0);
    }

    #[test]
    fn rescanning_text_counts_tracks_and_albums() {
        let s = |scanning, count| SyncStatus { scan: Scan { scanning, count }, albums: 1387, new_library: None };
        assert_eq!(rescanning_text(None), None);
        assert_eq!(rescanning_text(Some(&s(false, Some(5)))), None);
        assert_eq!(rescanning_text(Some(&s(true, None))), Some(("Re-reading the library".into(), "counting\u{2026} \u{b7} 1,387 albums on the shelf so far".into())));
        assert_eq!(rescanning_text(Some(&s(true, Some(12345)))).unwrap().1, "12,345 tracks found \u{b7} 1,387 albums on the shelf so far");
        assert_eq!(thousands(999), "999");
        assert_eq!(thousands(1_000_000), "1,000,000");
    }

    #[test]
    fn hidden_it_is_only_the_grabber() {
        let c = Chrome::default();
        let mut s = Scene::new([0.0; 4]);
        c.draw(&mut s, &mut Text::new(1.0), None, &edge(), Tex::Image(9), true, None, None, 0.0);
        assert_eq!(s.quads().len(), 2, "the pill and its shadow");
        assert_eq!(s.elements()[0].testid, "chrome-handle");
    }

    #[test]
    fn a_finger_resting_on_a_button_draws_nothing_once_it_has_squashed() {
        let mut c = Chrome::default();
        c.reveal(0.0);
        c.press(59.0, 55.0, true, false, 1000.0);
        assert!(c.animating(1050.0));
        assert!(!c.animating(1200.0), "squashed: still, though the finger is down");
        // a lift that never comes, the chrome long gone: still nothing
        assert!(!c.animating(60_000.0));
    }

    #[test]
    fn a_finger_down_on_the_chrome_keeps_it_down() {
        let mut c = Chrome::default();
        c.reveal(0.0);
        c.press(2000.0, 50.0, true, false, 3500.0);
        assert!(c.shown(7000.0), "pointerdown anywhere on it restarts its 4 s");
    }

    #[test]
    fn the_grabber_is_back_the_moment_the_chrome_starts_to_go() {
        let mut c = Chrome::default();
        c.reveal(0.0);
        let mut s = Scene::new([0.0; 4]);
        c.draw(&mut s, &mut Text::new(1.0), None, &edge(), Tex::Image(9), true, None, None, HIDE_MS + 100.0);
        assert!(s.elements().iter().any(|e| e.testid == "chrome-handle"));
    }

    #[test]
    fn the_chrome_is_a_few_draws_not_two_a_button() {
        let mut c = Chrome::default();
        c.reveal(0.0);
        let mut s = Scene::new([0.0; 4]);
        c.draw(&mut s, &mut Text::new(1.0), None, &edge(), Tex::Image(9), true, None, None, 1000.0);
        assert!(s.batches().len() <= 3, "{} batches", s.batches().len());
    }
}
