//! The first-run welcome on an empty Albums shelf: three steps and the radio (F-27;
//! welcome/Welcome.tsx, theme.css .welcome). "Go to Radio" and the speaker step work; the music
//! and pairing buttons are drawn and wait for their stages (plan ruling 5).

use super::Action;
use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::scene::{Element, Scene};
use crate::text::{Style, Text};
use crate::ui;

const MAX_W: f32 = 760.0;
const PAD_X: f32 = 40.0;
const STEP_PAD: [f32; 2] = [18.0, 16.0];
const STEP_GAP: f32 = 14.0;
const BADGE: f32 = 40.0;
const ROW_GAP: f32 = 18.0;
const BUTTON_H: f32 = 50.0;
const BUTTON_PAD: f32 = 20.0;
const TEXT: f32 = 18.0;
const LINE_H: f32 = TEXT * 1.35;

/// Shown when the shelf in view is Albums and it has nothing on it, with no search filtering it
/// (`query` is what the shelves are filtered by: search::shelf_query).
pub fn shown(kind: Option<&str>, count: usize, query: &str) -> bool {
    kind == Some("albums") && count == 0 && query.is_empty()
}

struct Step {
    n: &'static str,
    bold: &'static str,
    rest: &'static str,
    button: &'static str,
    action: Action,
    testid: &'static str,
}

const STEPS: [Step; 3] = [
    Step { n: "1", bold: "Connect your music.", rest: "Point the shelf at the share on your NAS where your albums live.", button: "Connect music", action: Action::OpenPanel(crate::panels::PanelKind::Settings), testid: "welcome-music" },
    Step { n: "2", bold: "Pick a speaker.", rest: "Choose where the sound comes out.", button: "", action: Action::Destinations, testid: "welcome-speaker" },
    Step { n: "3", bold: "Pair your phone.", rest: "Play, skip and turn it down from anywhere in the room.", button: "Pair a phone", action: Action::Pairing, testid: "welcome-pair" },
];

/// Where everything goes, and the buttons' rects and actions.
pub struct Layout {
    pieces: Vec<Piece>,
    pub buttons: Vec<(Rect, Action, &'static str)>,
}

enum Piece {
    Text { s: String, st: Style, x: f32, y: f32 },
    Card(Rect),
    Badge(Rect, &'static str),
    Button(Rect, String),
}

fn button_style() -> Style {
    ui::style(17.0, 400, ui::FG)
}
fn button_w(text: &mut Text, label: &str) -> f32 {
    ui::width(text, label, &button_style()) + 2.0 * BUTTON_PAD
}
/// The picker's button is at most this wide (theme.css .np-dest-button max-width).
const DEST_MAX: f32 = 220.0;

/// `speaker`: the destination picker's label, `None` when there is nothing to choose (the web's
/// picker draws nothing then, F6.3).
pub fn layout(text: &mut Text, m: &Metrics, speaker: Option<&str>) -> Layout {
    let w = (MAX_W.min(m.w) - 2.0 * PAD_X).max(200.0);
    let x0 = ((m.w - w) / 2.0).round();
    let mut pieces = Vec::new();
    let mut buttons = Vec::new();
    let mut y = 0.0;
    let h1 = ui::style(40.0, 700, ui::FG);
    pieces.push(Piece::Text { s: "Welcome to Shelf".into(), st: h1, x: x0, y });
    y += 40.0 * 1.2 + 6.0;
    let lede = ui::style(20.0, 400, [1.0, 1.0, 1.0, 0.7]);
    pieces.push(Piece::Text { s: "Your music isn't here yet. Three steps and the wall is yours.".into(), st: lede, x: x0, y });
    y += 20.0 * 1.2 + 24.0;
    for (i, s) in STEPS.iter().enumerate() {
        let label = match s.action {
            // the picker's button: at most 220 px, its label cut to fit (.np-dest-button)
            Action::Destinations => speaker.map(|l| {
                let full = format!("🔈 {l}");
                if button_w(text, &full) <= DEST_MAX { full } else { crate::overlays::player::fit(text, &full, &button_style(), DEST_MAX - 2.0 * BUTTON_PAD) }
            }),
            _ => Some(s.button.to_string()),
        };
        // a cut label leaves the button at its 220 px, as the web's overflowing one is
        let cut = label.as_deref().is_some_and(|l| l.ends_with('…')) && s.action == Action::Destinations;
        let bw = label.as_deref().map(|l| if cut { DEST_MAX } else { button_w(text, l) }).unwrap_or(0.0);
        let tw = w - 2.0 * STEP_PAD[0] - BADGE - bw - 2.0 * ROW_GAP;
        let bold = ui::style(TEXT, 700, ui::FG);
        let plain = ui::style(TEXT, 400, ui::FG);
        let lines = ui::wrap(text, &[(s.bold, bold), (s.rest, plain)], tw);
        let inner = (lines.len() as f32 * LINE_H).max(BUTTON_H).max(BADGE);
        let card = Rect { x: x0, y, w, h: inner + 2.0 * STEP_PAD[1] };
        pieces.push(Piece::Card(card));
        let cy = card.y + card.h / 2.0;
        let bx = x0 + STEP_PAD[0];
        pieces.push(Piece::Badge(Rect { x: bx, y: cy - BADGE / 2.0, w: BADGE, h: BADGE }, s.n));
        let tx = bx + BADGE + ROW_GAP;
        let ty = cy - lines.len() as f32 * LINE_H / 2.0;
        for (li, l) in lines.iter().enumerate() {
            for (word, st, wx) in l {
                pieces.push(Piece::Text { s: word.clone(), st: *st, x: tx + wx, y: ty + li as f32 * LINE_H + (LINE_H - TEXT * 1.2) / 2.0 });
            }
        }
        if let Some(label) = label {
            let br = Rect { x: card.right() - STEP_PAD[0] - bw, y: cy - BUTTON_H / 2.0, w: bw, h: BUTTON_H };
            pieces.push(Piece::Button(br, label));
            buttons.push((br, s.action.clone(), s.testid));
        }
        y += card.h + if i < 2 { STEP_GAP } else { 0.0 };
    }
    y += 22.0;
    let radio = ui::style(TEXT, 400, ui::FG);
    let said = "The radio works already.";
    let sw = ui::width(text, said, &radio);
    pieces.push(Piece::Text { s: said.into(), st: radio, x: x0, y: y + (BUTTON_H - TEXT * 1.2) / 2.0 });
    let rb = Rect { x: x0 + sw + 16.0, y, w: button_w(text, "Go to Radio"), h: BUTTON_H };
    pieces.push(Piece::Button(rb, "Go to Radio".into()));
    buttons.push((rb, Action::GoToRadio, "welcome-radio"));
    y += BUTTON_H + 14.0;
    let note = ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.5]);
    pieces.push(Piece::Text { s: "Artwork is made as albums arrive, so a big library fills in over the first hour.".into(), st: note, x: x0, y });
    y += 15.0 * 1.2;
    // centred down the screen, inside its 32 px padding
    let dy = (((m.h - y) / 2.0).max(32.0)).round();
    for p in &mut pieces {
        match p {
            Piece::Text { y, .. } => *y += dy,
            Piece::Card(r) | Piece::Badge(r, _) | Piece::Button(r, _) => r.y += dy,
        }
    }
    for b in &mut buttons {
        b.0.y += dy;
    }
    Layout { pieces, buttons }
}

impl Layout {
    pub fn draw(&self, scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>) {
        for p in &self.pieces {
            match p {
                Piece::Card(r) => {
                    ui::fill(scene, *r, 16.0, [1.0, 1.0, 1.0, 0.05]);
                    ui::border(scene, *r, 16.0, ui::LINE);
                }
                Piece::Badge(r, n) => {
                    ui::fill(scene, *r, BADGE / 2.0, [ui::ACCENT[0], ui::ACCENT[1], ui::ACCENT[2], 0.16]);
                    ui::centred(scene, text, gpu.as_deref_mut(), n, &ui::style(19.0, 700, ui::ACCENT), r.x + r.w / 2.0, r.y + r.h / 2.0);
                }
                Piece::Button(r, label) => {
                    ui::fill(scene, *r, BUTTON_H / 2.0, [1.0, 1.0, 1.0, 0.08]);
                    ui::border(scene, *r, BUTTON_H / 2.0, ui::LINE);
                    ui::centred(scene, text, gpu.as_deref_mut(), label, &ui::style(17.0, 400, ui::FG), r.x + r.w / 2.0, r.y + r.h / 2.0);
                }
                Piece::Text { s, st, x, y } => ui::line(scene, text, gpu.as_deref_mut(), s, st, *x, *y),
            }
        }
        if scene.tracking() {
            if let (Some(a), Some(b)) = (self.buttons.first(), self.buttons.last()) {
                let r = Rect { x: a.0.x - 400.0, y: a.0.y - 120.0, w: 760.0, h: b.0.bottom() - a.0.y + 200.0 };
                scene.element(Element { testid: "welcome", key: String::new(), rect: r, text: "Welcome to Shelf".into(), state: Default::default() });
            }
            // each step's card, by its number (the web's list items)
            let cards = self.pieces.iter().filter_map(|p| if let Piece::Card(r) = p { Some(*r) } else { None });
            let numbers = self.pieces.iter().filter_map(|p| if let Piece::Badge(_, n) = p { Some(*n) } else { None });
            for (r, n) in cards.zip(numbers) {
                scene.element(Element { testid: "welcome-step", key: n.into(), rect: r, text: String::new(), state: Default::default() });
            }
            for (r, _, id) in &self.buttons {
                scene.element(Element { testid: id, key: String::new(), rect: *r, text: String::new(), state: Default::default() });
            }
        }
    }

    /// The buttons' words, in order.
    pub fn labels(&self) -> impl Iterator<Item = &str> {
        self.pieces.iter().filter_map(|p| match p {
            Piece::Button(_, l) => Some(l.as_str()),
            _ => None,
        })
    }

    /// Where the speaker button is, for the picker to hang from.
    pub fn speaker(&self) -> Option<Rect> {
        self.buttons.iter().find(|b| b.1 == Action::Destinations).map(|b| b.0)
    }

    pub fn hit(&self, x: f32, y: f32) -> Option<Action> {
        self.buttons.iter().find(|b| b.0.contains(x, y)).map(|b| b.1.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;

    #[test]
    fn welcome_only_on_an_empty_albums_shelf() {
        assert!(shown(Some("albums"), 0, ""));
        assert!(!shown(Some("albums"), 3, ""));
        assert!(!shown(Some("radio"), 0, ""));
        assert!(!shown(None, 0, ""));
        // a search that leaves Albums empty says nothing matches, not how to start (Shelves.tsx !query)
        assert!(!shown(Some("albums"), 0, "zz"));
    }

    #[test]
    fn go_to_radio_works_and_the_rest_wait_for_their_stages() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut t = Text::new(1.0);
        let l = layout(&mut t, &m, Some("This screen"));
        let acts: Vec<Action> = l.buttons.iter().map(|b| b.1.clone()).collect();
        assert_eq!(acts, vec![Action::OpenPanel(crate::panels::PanelKind::Settings), Action::Destinations, Action::Pairing, Action::GoToRadio]);
        let r = l.buttons[3].0;
        assert_eq!(l.hit(r.x + 3.0, r.y + 3.0), Some(Action::GoToRadio));
        assert_eq!(l.hit(1.0, 1.0), None);
        // it fits, centred, inside the 760 px column
        let all: Vec<Rect> = l.buttons.iter().map(|b| b.0).collect();
        assert!(all.iter().all(|r| r.x >= (2560.0 - 760.0) / 2.0 && r.right() <= (2560.0 + 760.0) / 2.0 && r.y > 0.0 && r.bottom() < 720.0), "{all:?}");
        let mut s = Scene::new([0.0; 4]);
        l.draw(&mut s, &mut t, None);
        assert!(s.elements().iter().any(|e| e.testid == "welcome-radio"));
    }

    #[test]
    fn each_of_the_three_steps_is_listed_for_the_test_port() {
        // welcome.spec's three list items
        let m = metrics(1600.0, 720.0, 1.0, "auto");
        let mut t = Text::new(1.0);
        let l = layout(&mut t, &m, None);
        let mut s = Scene::new([0.0; 4]);
        l.draw(&mut s, &mut t, None);
        let steps: Vec<&str> = s.elements().iter().filter(|e| e.testid == "welcome-step").map(|e| e.key.as_str()).collect();
        assert_eq!(steps, ["1", "2", "3"]);
    }

    #[test]
    fn a_long_speaker_name_is_cut_at_the_buttons_220_px() {
        // stage 3 minor (review C): .np-dest-button's max-width 220 px, its label ellipsised
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut t = Text::new(1.0);
        let l = layout(&mut t, &m, Some("The Very Long Name Of A Sonos Speaker In The Kitchen"));
        let (r, _, _) = l.buttons.iter().find(|b| b.2 == "welcome-speaker").cloned().unwrap();
        assert_eq!(r.w, 220.0);
        assert!(l.labels().any(|s| s.starts_with("🔈 The Very") && s.ends_with('…')), "{:?}", l.labels().collect::<Vec<_>>());
    }

    #[test]
    fn the_welcome_speaker_step_opens_the_picker() {
        // F6.10: the step holds the same picker as the bar: its label, and nothing with one destination
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut t = Text::new(1.0);
        let l = layout(&mut t, &m, Some("Kitchen"));
        let (r, a, id) = l.buttons.iter().find(|b| b.2 == "welcome-speaker").cloned().unwrap();
        assert_eq!(a, Action::Destinations);
        assert_eq!(l.hit(r.x + 3.0, r.y + 3.0), Some(Action::Destinations));
        assert_eq!(id, "welcome-speaker");
        assert!(l.labels().any(|s| s == "🔈 Kitchen"));
        let none = layout(&mut t, &m, None);
        assert!(none.buttons.iter().all(|b| b.2 != "welcome-speaker"), "one destination is not a choice");
    }
}
