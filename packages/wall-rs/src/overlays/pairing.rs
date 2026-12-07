//! The pairing QR over the wall (PairButton.tsx, theme.css .pair-overlay): opened by the chrome's
//! 📱 and the welcome's "Pair a phone", the same pairing as Settings > Paired devices, full
//! screen so the code can be scanned from the sofa. Its Cancel, its Back, or a tap outside its box
//! closes it.

use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::scene::{Element, Scene};
use crate::settings::devices::{self, Pairing, CODE_LEAD, REFUSED, SCAN_NOTE};
use crate::text::{Style, Text};
use crate::ui;

/// "normal" line height: the face's own (CSS line-height: normal).
fn lh() -> f32 {
    crate::text::normal_lh()
}

const TITLE: &str = "Control the shelf from your phone";
/// The QR's white box (220, border-box) and its padding (12): the modules in the 196 inside.
const QR: f32 = 220.0;
const QR_PAD: f32 = 12.0;

/// What the overlay asks the server.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ask {
    /// `GET /api/pairing/devices`, before the QR: how many there are now.
    Count,
    /// `POST /api/pairing/start`.
    Start,
    /// `GET /api/pairing/devices`, every 2 s: has a new one come?
    Poll,
}

impl Ask {
    pub fn request(self) -> (&'static str, &'static str) {
        match self {
            Ask::Count | Ask::Poll => ("GET", "/api/pairing/devices"),
            Ask::Start => ("POST", "/api/pairing/start"),
        }
    }
}

/// The open overlay.
#[derive(Clone, Debug, PartialEq)]
pub struct PairOverlay {
    /// From a counter on the app: an answer for an earlier overlay is dropped.
    pub serial: u64,
    /// None until the count is in (nothing but the title shows).
    pairing: Option<Pairing>,
    /// The count could not be read: the refusal, and Back.
    error: bool,
}

/// What a tap on the overlay does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tap {
    /// Cancel, Back, or outside the box.
    Close,
    Inside,
}

impl PairOverlay {
    pub fn open(serial: u64) -> (PairOverlay, Vec<Ask>) {
        (PairOverlay { serial, pairing: None, error: false }, vec![Ask::Count])
    }

    /// An answer at `now` (the app's clock): what to ask next, or None when it closes itself.
    pub fn answer(&mut self, ask: Ask, r: Result<serde_json::Value, crate::server::http::Refusal>, now: f64) -> Option<Vec<Ask>> {
        let count = |r: &Result<serde_json::Value, _>| r.as_ref().ok().and_then(|v: &serde_json::Value| v["devices"].as_array().map(|a| a.len()));
        match ask {
            // a made-up count could close the QR before anything paired: no count, no QR
            Ask::Count => match count(&r) {
                Some(n) => {
                    self.pairing = Some(Pairing::new(n));
                    Some(vec![Ask::Start])
                }
                None => {
                    self.error = true;
                    Some(Vec::new())
                }
            },
            Ask::Start => {
                if let Some(p) = &mut self.pairing {
                    p.started(&r, now);
                }
                Some(Vec::new())
            }
            Ask::Poll => match (count(&r), &self.pairing) {
                (Some(n), Some(p)) if p.done(n, chrono::Utc::now().timestamp_millis() as f64) => None,
                _ => Some(Vec::new()),
            },
        }
    }

    pub fn next_poll(&self) -> Option<f64> {
        self.pairing.as_ref().and_then(|p| p.poll_at)
    }

    /// The look due at `now` (the app's clock); None when the code has run out by `epoch_ms`
    /// (it closes, server or no server, final review).
    pub fn poll(&mut self, now: f64, epoch_ms: f64) -> Option<Vec<Ask>> {
        if self.pairing.as_ref().and_then(|p| p.start.as_ref()).is_some_and(|s| epoch_ms > s.expires_at) {
            return None;
        }
        if self.pairing.as_mut().is_some_and(|p| p.due(now)) {
            return Some(vec![Ask::Poll]);
        }
        Some(Vec::new())
    }

    /// Where everything goes on a screen `m`.
    pub fn layout(&self, text: &mut Text, m: &Metrics) -> Layout {
        let h2 = ui::style(24.0, 700, ui::FG);
        let p = ui::style(16.0, 400, ui::FG);
        let note = ui::style(12.0, 400, [1.0, 1.0, 1.0, 0.6]);
        let code_st = Style { letter_spacing_em: 0.08, ..ui::style(25.6, 700, ui::FG) };
        let btn = crate::settings::kit::native_style(ui::FG);
        let btn_h = 13.333 * lh() + 2.0 + 4.0;
        // the pieces top to bottom, each with its margins (collapsing between them)
        let mut rows: Vec<(f32, f32, f32, Piece)> = vec![(19.92, 24.0 * lh(), 19.92, Piece::Text { s: TITLE.into(), st: h2, y: 0.0 })];
        let mut button = None;
        let refused = self.error || self.pairing.as_ref().is_some_and(|p| p.error);
        if refused {
            // .settings-note: at most 60ch, line height 1.5 (review C)
            let max = (60.0 * ui::width(text, "0", &note)).min(m.w - 64.0 - 32.0);
            let lines = if ui::width(text, REFUSED, &note) <= max { vec![REFUSED.to_string()] } else { crate::panels::kit::lines(text, REFUSED, &note, max) };
            for (i, l) in lines.into_iter().enumerate() {
                rows.push((if i == 0 { 8.0 } else { 0.0 }, 12.0 * 1.5, 0.0, Piece::Text { s: l, st: note, y: (12.0 * 1.5 - 12.0 * lh()) / 2.0 }));
            }
            rows.push((0.0, 16.0 * lh().max(btn_h / 16.0), 0.0, Piece::Button("Back")));
            button = Some("pairing-back");
        } else if let Some(pr) = &self.pairing {
            if let Some(s) = &pr.start {
                rows.push((0.0, QR + 4.0, 0.0, Piece::Qr(s.url.clone())));
            }
            rows.push((16.0, 16.0 * lh(), 16.0, Piece::Text { s: SCAN_NOTE.into(), st: p, y: 0.0 }));
            if let Some(s) = &pr.start {
                rows.push((16.0, 25.6 * lh(), 16.0, Piece::Code(devices::split_code(&s.code))));
            }
            rows.push((0.0, 16.0 * lh().max(btn_h / 16.0), 0.0, Piece::Button("Cancel")));
            button = Some("pairing-cancel");
        }
        // the box is as wide as its widest line
        let lead_w = ui::width(text, CODE_LEAD, &p);
        let widest = rows
            .iter()
            .map(|(_, _, _, pc)| match pc {
                Piece::Text { s, st, .. } => ui::width(text, s, st),
                Piece::Qr(_) => QR,
                Piece::Code(c) => lead_w + ui::width(text, c, &code_st),
                Piece::Button(l) => ui::width(text, l, &btn) + 16.0,
            })
            .fold(0.0, f32::max)
            .min(m.w - 64.0 - 32.0);
        // the box's padding stops the first and last margins collapsing out of it
        let mut y = 32.0;
        let mut prev_bottom = 0.0f32;
        let mut placed = Vec::new();
        for (i, (top, h, bottom, pc)) in rows.into_iter().enumerate() {
            y += if i == 0 { top } else { top.max(prev_bottom) };
            placed.push((y, h, pc));
            y += h;
            prev_bottom = bottom;
        }
        let bh = y + prev_bottom + 32.0;
        let bw = widest + 64.0;
        let bx = Rect { x: ((m.w - bw) / 2.0).round(), y: ((m.h - bh) / 2.0).round(), w: bw, h: bh };
        let cx = bx.x + bw / 2.0;
        let mut pieces = Vec::new();
        let mut hit = None;
        // the pairing's own box: the rows under the title, once there is something in it
        let section = (placed.len() > 1).then(|| {
            let (y0, _, _) = &placed[1];
            let (yl, hl, _) = placed.last().unwrap();
            Rect { x: bx.x + 32.0, y: bx.y + y0, w: bw - 64.0, h: yl + hl - y0 }
        });
        for (y, h, pc) in placed {
            let y = bx.y + y;
            match pc {
                Piece::Text { s, st, y: dy } => {
                    let x = cx - ui::width(text, &s, &st) / 2.0;
                    pieces.push(Drawn::Text { s, st, x, y: y + dy });
                }
                Piece::Qr(url) => pieces.push(Drawn::Qr(url, Rect { x: (cx - QR / 2.0).round(), y, w: QR, h: QR })),
                Piece::Code(c) => {
                    let cw = ui::width(text, &c, &code_st);
                    let x = cx - (lead_w + cw) / 2.0;
                    pieces.push(Drawn::Text { s: CODE_LEAD.into(), st: p, x, y: y + (25.6 - 16.0) * 0.9 });
                    pieces.push(Drawn::Code(c, code_st, Rect { x: x + lead_w, y, w: cw, h }));
                }
                Piece::Button(l) => {
                    let w = ui::width(text, l, &btn) + 16.0;
                    let r = Rect { x: cx - w / 2.0, y: y + (h - btn_h) / 2.0, w, h: btn_h };
                    pieces.push(Drawn::Button(l, r));
                    hit = Some(r);
                }
            }
        }
        Layout { full: Rect { x: 0.0, y: 0.0, w: m.w, h: m.h }, bx, pieces, button: hit.zip(button), qr: !refused, section }
    }
}

/// A piece before it is placed.
enum Piece {
    Text { s: String, st: Style, y: f32 },
    Qr(String),
    Code(String),
    Button(&'static str),
}

/// A piece placed.
#[derive(Clone, Debug, PartialEq)]
pub enum Drawn {
    Text { s: String, st: Style, x: f32, y: f32 },
    /// The QR's white box (its padding in it).
    Qr(String, Rect),
    Code(String, Style, Rect),
    /// A classless button (Chromium's own grey).
    Button(&'static str, Rect),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Layout {
    full: Rect,
    pub bx: Rect,
    pub pieces: Vec<Drawn>,
    /// The Cancel (or Back) and its test id.
    pub button: Option<(Rect, &'static str)>,
    /// Not the refusal (its box's test id).
    qr: bool,
    /// The pairing's box (pairing-qr or pairing-qr-error); none while counting.
    pub section: Option<Rect>,
}

impl Layout {
    /// Whether a press at `down` lifted at `up` closes it: a click lands on what holds both, so
    /// outside the box (either end) or on the button (both ends); a drag is no click.
    pub fn click(&self, down: (f32, f32), up: (f32, f32)) -> bool {
        if (up.0 - down.0).hypot(up.1 - down.1) > 10.0 {
            return false;
        }
        let on_button = |p: (f32, f32)| self.button.is_some_and(|(r, _)| r.contains(p.0, p.1));
        !self.bx.contains(down.0, down.1) || !self.bx.contains(up.0, up.1) || (on_button(down) && on_button(up))
    }

    pub fn tap(&self, x: f32, y: f32) -> Tap {
        match self.button {
            Some((r, _)) if r.contains(x, y) => Tap::Close,
            _ if self.bx.contains(x, y) => Tap::Inside,
            _ => Tap::Close,
        }
    }

    pub fn draw(&self, scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>) {
        ui::fill(scene, self.full, 0.0, [0.0, 0.0, 0.0, 0.85]);
        ui::fill(scene, self.bx, 16.0, [0x1a as f32 / 255.0, 0x1a as f32 / 255.0, 0x1a as f32 / 255.0, 1.0]);
        for p in &self.pieces {
            match p {
                // set in line boxes of the face's own height, as Chromium does
                Drawn::Text { s, st, x, y } => ui::line(scene, text, gpu.as_deref_mut(), s, st, *x, *y - crate::text::normal_lift(st.size)),
                Drawn::Code(c, st, r) => ui::line(scene, text, gpu.as_deref_mut(), c, st, r.x, r.y - crate::text::normal_lift(st.size)),
                Drawn::Qr(url, r) => {
                    ui::fill(scene, *r, 8.0, [1.0; 4]);
                    let inner = Rect { x: r.x + QR_PAD, y: r.y + QR_PAD, w: QR - 2.0 * QR_PAD, h: QR - 2.0 * QR_PAD };
                    let mut laid = crate::panels::kit::Laid::default();
                    crate::settings::kit::draw_qr(&mut laid, url, inner);
                    for o in &laid.ops {
                        if let crate::panels::kit::Op::Fill { r, colour, .. } = o {
                            ui::fill(scene, *r, 0.0, *colour);
                        }
                    }
                }
                Drawn::Button(l, r) => {
                    ui::fill(scene, *r, 3.0, [107.0 / 255.0, 107.0 / 255.0, 107.0 / 255.0, 1.0]);
                    ui::centred(scene, text, gpu.as_deref_mut(), l, &crate::settings::kit::native_style(ui::FG), r.x + r.w / 2.0, r.y + r.h / 2.0);
                }
            }
        }
        if scene.tracking() {
            let el = |testid: &'static str, rect: Rect, text: String| Element { testid, key: String::new(), rect, text, state: Default::default() };
            scene.element(el("pair-overlay", self.full, TITLE.into()));
            if let Some(r) = self.section {
                scene.element(el(if self.qr { "pairing-qr" } else { "pairing-qr-error" }, r, String::new()));
            }
            for p in &self.pieces {
                match p {
                    Drawn::Code(c, _, r) => scene.element(el("pairing-code", *r, c.clone())),
                    Drawn::Qr(url, r) => scene.element(el("pairing-qr-code", *r, url.clone())),
                    _ => {}
                }
            }
            if let Some((r, id)) = self.button {
                scene.element(el(id, r, if id == "pairing-back" { "Back" } else { "Cancel" }.into()));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;
    use serde_json::json;

    #[test]
    fn the_overlay_counts_first_then_shows_the_qr_and_closes_on_a_new_device() {
        let (mut o, asks) = PairOverlay::open(1);
        assert_eq!(asks, vec![Ask::Count]);
        assert_eq!(o.answer(Ask::Count, Ok(json!({ "devices": [{ "id": "a" }] })), 0.0), Some(vec![Ask::Start]));
        o.answer(Ask::Start, Ok(json!({ "code": "123456", "url": "http://x/pair", "expiresAt": 9e15 })), 0.0);
        assert_eq!(o.next_poll(), Some(2000.0));
        assert_eq!(o.poll(2000.0, 0.0), Some(vec![Ask::Poll]));
        assert_eq!(o.answer(Ask::Poll, Ok(json!({ "devices": [{ "id": "a" }] })), 2100.0), Some(vec![]));
        assert_eq!(o.answer(Ask::Poll, Ok(json!({ "devices": [{ "id": "a" }, { "id": "b" }] })), 4100.0), None, "a new device: it closes");
        let mut text = Text::new(1.0);
        let l = o.layout(&mut text, &metrics(1600.0, 720.0, 1.0, "auto"));
        assert!(l.pieces.iter().any(|p| matches!(p, Drawn::Code(c, ..) if c == "123 456")));
        assert!(l.pieces.iter().any(|p| matches!(p, Drawn::Qr(u, r) if u == "http://x/pair" && r.w == 220.0)), "a 220 border-box (review C)");
        let qr = l.pieces.iter().find_map(|p| if let Drawn::Qr(_, r) = p { Some(*r) } else { None }).unwrap();
        let mut laid = crate::panels::kit::Laid::default();
        crate::settings::kit::draw_qr(&mut laid, "http://x/pair", Rect { x: qr.x + QR_PAD, y: qr.y + QR_PAD, w: QR - 2.0 * QR_PAD, h: QR - 2.0 * QR_PAD });
        assert!(laid.ops.iter().all(|o| match o { crate::panels::kit::Op::Fill { r, .. } => r.x >= qr.x + 12.0 - 0.01 && r.right() <= qr.right() - 12.0 + 0.6, _ => true }), "the modules in the 196 inside");
        assert!(l.section.is_some_and(|s| s.y > l.bx.y + 32.0), "pairing-qr is the rows under the title");
        // a click: both ends outside, or both on the button; a press inside lifted outside closes too
        let (b, _) = l.button.unwrap();
        let inside = (l.bx.x + 40.0, l.bx.y + 40.0);
        assert!(l.click((2.0, 2.0), (3.0, 3.0)));
        assert!(l.click((b.x + 2.0, b.y + 2.0), (b.x + 3.0, b.y + 2.0)));
        assert!(!l.click(inside, inside));
        assert!(!l.click(inside, (b.x + 2.0, b.y + 2.0)), "pressed off the button");
        assert!(!l.click((2.0, 2.0), (40.0, 2.0)), "a drag is no click");
        let (r, id) = l.button.unwrap();
        assert_eq!(id, "pairing-cancel");
        assert_eq!(l.tap(r.x + 2.0, r.y + 2.0), Tap::Close);
        assert_eq!(l.tap(l.bx.x + 4.0, l.bx.y + 4.0), Tap::Inside);
        assert_eq!(l.tap(2.0, 2.0), Tap::Close, "outside the box");
        assert!(l.bx.w < 1600.0 && l.bx.h < 720.0, "{:?}", l.bx);
    }

    #[test]
    fn final_review_the_overlay_closes_when_its_code_runs_out_with_no_answer() {
        let (mut o, _) = PairOverlay::open(1);
        o.answer(Ask::Count, Ok(json!({ "devices": [] })), 0.0);
        o.answer(Ask::Start, Ok(json!({ "code": "123456", "url": "http://x/pair", "expiresAt": 10_000.0 })), 0.0);
        assert_eq!(o.poll(2000.0, 9_000.0), Some(vec![Ask::Poll]));
        assert_eq!(o.poll(4000.0, 10_001.0), None, "run out: it closes without the server");
    }

    #[test]
    fn the_overlay_refused_says_so_with_back() {
        let (mut o, _) = PairOverlay::open(1);
        assert_eq!(o.answer(Ask::Count, Err(Default::default()), 0.0), Some(vec![]));
        assert_eq!(o.next_poll(), None);
        let mut text = Text::new(1.0);
        let l = o.layout(&mut text, &metrics(1600.0, 720.0, 1.0, "auto"));
        let words: Vec<&str> = l.pieces.iter().filter_map(|p| if let Drawn::Text { s, st, .. } = p { (st.size == 12.0).then_some(s.as_str()) } else { None }).collect();
        assert_eq!(words.join(" "), REFUSED);
        assert_eq!(l.button.unwrap().1, "pairing-back");
        let lines = l.pieces.iter().filter(|p| matches!(p, Drawn::Text { st, .. } if st.size == 12.0)).count();
        assert!(lines >= 2, "the refusal wraps at 60ch (review C): {lines}");
        // counting: no pairing box yet
        let (o, _) = PairOverlay::open(3);
        assert!(o.layout(&mut text, &metrics(1600.0, 720.0, 1.0, "auto")).section.is_none());
        // a refused start shows the words without a QR or a code
        let (mut o, _) = PairOverlay::open(2);
        o.answer(Ask::Count, Ok(json!({ "devices": [] })), 0.0);
        o.answer(Ask::Start, Err(Default::default()), 0.0);
        assert_eq!(o.next_poll(), None);
        let l = o.layout(&mut text, &metrics(1600.0, 720.0, 1.0, "auto"));
        assert_eq!(l.button.unwrap().1, "pairing-back");
        assert!(!l.pieces.iter().any(|p| matches!(p, Drawn::Qr(..) | Drawn::Code(..))));
    }
}
