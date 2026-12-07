//! The undo toast for a removed album (F2.6, F-14): "Removed <title>" with Undo, at the bottom,
//! rising in over 180 ms and gone after 6 s.

use crate::calls::{Call, CallTag};
use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::scene::{Element, Scene};
use crate::text::Text;
use crate::ui;

const SHOWN_MS: f64 = 6000.0;
const RISE_MS: f64 = 180.0;
const RISE_PX: f32 = 8.0;
/// theme.css .undo-toast: bottom 96, padding 12 14 12 20, gap 18, radius 14, 17 px; its button
/// 16/700, padding 8×16, radius 9, accent on #10120e.
const BOTTOM: f32 = 96.0;
const PAD: [f32; 4] = [12.0, 14.0, 12.0, 20.0];
const GAP: f32 = 18.0;
const FONT: f32 = 17.0;
const BUTTON_FONT: f32 = 16.0;
const BUTTON_PAD: [f32; 2] = [8.0, 16.0];

pub struct Undo {
    work_id: String,
    title: String,
    shown_ms: f64,
    button: Rect,
    /// The whole toast as last drawn: it takes every touch on it.
    area: Rect,
}

impl Undo {
    pub fn new(work_id: &str, title: &str, now_ms: f64) -> Undo {
        Undo { work_id: work_id.into(), title: title.into(), shown_ms: now_ms, button: Rect::default(), area: Rect::default() }
    }
    pub fn alive(&self, now_ms: f64) -> bool {
        now_ms < self.expires_at()
    }
    /// When it goes: the loop wakes once for it.
    pub fn expires_at(&self) -> f64 {
        self.shown_ms + SHOWN_MS
    }
    pub fn rising(&self, now_ms: f64) -> bool {
        now_ms - self.shown_ms < RISE_MS
    }

    pub fn draw(&mut self, scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, m: &Metrics, now_ms: f64) {
        let p = crate::anim::cubic_bezier(0.25, 0.1, 0.25, 1.0, ((now_ms - self.shown_ms) / RISE_MS).clamp(0.0, 1.0) as f32);
        let lead = ui::style(FONT, 400, ui::FG);
        let bold = ui::style(FONT, 700, ui::FG);
        let bs = ui::style(BUTTON_FONT, 700, [0x10 as f32 / 255.0, 0x12 as f32 / 255.0, 0x0e as f32 / 255.0, 1.0]);
        let bw = ui::width(text, "Undo", &bs);
        let button = (bw + 2.0 * BUTTON_PAD[1], BUTTON_FONT * 1.2 + 2.0 * BUTTON_PAD[0]);
        // at most half the screen wide (left: 50%), the words wrapping (final review: a long title
        // pushed Undo off screen)
        let max_text = (m.w / 2.0 - PAD[3] - GAP - button.0 - PAD[1]).max(FONT);
        let lines = ui::wrap(text, &[("Removed", lead), (&self.title, bold)], max_text);
        let text_w = lines.iter().filter_map(|l| l.last().map(|(s, st, x)| x + ui::width(text, s, st))).fold(0.0, f32::max);
        let text_h = FONT * 1.2 * lines.len().max(1) as f32;
        let inner_h = button.1.max(text_h);
        let (w, h) = (PAD[3] + text_w + GAP + button.0 + PAD[1], PAD[0] + inner_h + PAD[2]);
        let r = Rect { x: (m.w - w) / 2.0, y: m.h - BOTTOM - h + RISE_PX * (1.0 - p), w, h };
        self.area = r;
        scene.layer(0.0, p);
        ui::fill(scene, r, 14.0, [28.0 / 255.0, 28.0 / 255.0, 32.0 / 255.0, 0.96]);
        ui::border(scene, r, 14.0, ui::LINE);
        let ty = r.y + (h - text_h) / 2.0;
        for (n, line) in lines.iter().enumerate() {
            for (word, st, x) in line {
                ui::line(scene, text, gpu.as_deref_mut(), word, st, r.x + PAD[3] + x, ty + n as f32 * FONT * 1.2);
            }
        }
        self.button = Rect { x: r.right() - PAD[1] - button.0, y: r.y + (h - button.1) / 2.0, w: button.0, h: button.1 };
        ui::fill(scene, self.button, 9.0, ui::ACCENT);
        ui::centred(scene, text, gpu, "Undo", &bs, self.button.x + self.button.w / 2.0, self.button.y + self.button.h / 2.0);
        scene.end_layer();
        scene.element(Element { testid: "undo-toast", key: String::new(), rect: r, text: format!("Removed {}", self.title), state: Default::default() });
        scene.element(Element { testid: "undo-hide", key: String::new(), rect: self.button, text: "Undo".into(), state: Default::default() });
    }

    /// A touch on the toast is the toast's, Undo or not (it sits over the wall, z-sheet).
    pub fn covers(&self, x: f32, y: f32) -> bool {
        self.area.contains(x, y)
    }

    /// Undo: the album goes back on the shelf, and the shelf is fetched again.
    pub fn hit(&self, x: f32, y: f32) -> Option<(CallTag, Vec<Call>)> {
        self.button.contains(x, y).then(|| (CallTag::RefreshShelf, vec![Call::Hide { work_id: self.work_id.clone(), hidden: false }]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;
    use crate::scene::Scene;
    use crate::text::Text;

    #[test]
    fn the_toast_goes_after_6s_on_one_wake() {
        let u = Undo::new("h1:a", "The Best Of", 1000.0);
        assert!(u.alive(6999.0) && !u.alive(7000.0));
        assert_eq!(u.expires_at(), 7000.0);
        assert!(u.rising(1100.0) && !u.rising(1180.0), "180 ms up");
    }

    #[test]
    fn the_toast_takes_every_touch_on_it() {
        // review D: a tap beside Undo went through to the spine underneath (the web's toast is a
        // z-sheet box over the wall)
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut u = Undo::new("h1:a", "The Best Of", 0.0);
        assert!(!u.covers(1280.0, 600.0), "nothing before it is drawn");
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        u.draw(&mut s, &mut Text::new(1.0), None, &m, 500.0);
        let r = s.elements().iter().find(|e| e.testid == "undo-toast").unwrap().rect;
        assert!(u.covers(r.x + 5.0, r.y + 5.0) && u.hit(r.x + 5.0, r.y + 5.0).is_none(), "on it, off Undo");
        assert!(!u.covers(r.x - 5.0, r.y + 5.0));
    }

    #[test]
    fn a_long_title_wraps_and_undo_stays_on_screen() {
        // final review: a long title pushed Undo off screen; the web's toast is at most half the
        // screen wide (left: 50%), its title wrapping
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let title = "A Very Long Album Title That Goes On ".repeat(10);
        let mut u = Undo::new("h1:a", &title, 0.0);
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        u.draw(&mut s, &mut Text::new(1.0), None, &m, 500.0);
        let r = s.elements().iter().find(|e| e.testid == "undo-toast").unwrap().rect;
        let b = s.elements().iter().find(|e| e.testid == "undo-hide").unwrap().rect;
        assert!(r.w <= m.w / 2.0 + 0.5, "at most half the screen: {}", r.w);
        assert!(b.right() <= r.right() && b.x >= r.x && r.right() <= m.w, "Undo inside it: {b:?} in {r:?}");
        assert!(r.h > 17.0 * 1.2 * 2.0, "the title on more than one line: {}", r.h);
        assert!((r.bottom() - (720.0 - 96.0)).abs() < 0.5, "still 96 px up");
    }

    #[test]
    fn undo_puts_the_album_back() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut u = Undo::new("h1:a", "The Best Of", 0.0);
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        u.draw(&mut s, &mut t, None, &m, 500.0);
        let toast = s.elements().iter().find(|e| e.testid == "undo-toast").unwrap();
        assert_eq!(toast.text, "Removed The Best Of");
        assert!((toast.rect.bottom() - (720.0 - 96.0)).abs() < 0.5 && (toast.rect.x + toast.rect.w / 2.0 - 1280.0).abs() < 0.5, "96 px up, centred: {:?}", toast.rect);
        let b = s.elements().iter().find(|e| e.testid == "undo-hide").unwrap().rect;
        assert_eq!(u.hit(b.x + 2.0, b.y + 2.0), Some((CallTag::RefreshShelf, vec![Call::Hide { work_id: "h1:a".into(), hidden: false }])));
        assert_eq!(u.hit(toast.rect.x + 2.0, toast.rect.y + 2.0), None, "only the button");
    }
}
