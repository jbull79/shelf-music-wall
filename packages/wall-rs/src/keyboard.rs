//! The wall's own keyboard (inventory §12; web keyboard/keys.ts, WallKeyboard.tsx,
//! keyboard.css): UK QWERTY with a number row and a symbols layer, one-shot shift, keys that act
//! as the finger goes down, sliding up over the bottom of the screen while a field has focus.

use crate::field::Field;
use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::scene::{Element, Scene};
use crate::text::Text;
use crate::ui;

/// The panel is at most this wide, centred (`width: min(1100px, 100vw)`).
pub const MAX_W: f32 = 1100.0;
/// Its padding: sides, top, bottom; its 1 px border (none at the bottom).
const PAD_X: f32 = 10.0;
const PAD_TOP: f32 = 10.0;
const PAD_BOTTOM: f32 = 12.0;
const BORDER: f32 = 1.0;
/// Rows and keys: 50 tall, 8 apart both ways.
pub const KEY_H: f32 = 50.0;
const GAP: f32 = 8.0;
/// A button's own side padding, both sides (Chromium's 1px 6px), outside its flex share.
const BUTTON_PAD: f32 = 12.0;
/// It slides up over this long, ease-out (`wall-kb-in`).
pub const SLIDE_MS: f64 = 160.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum KeyKind {
    Char(char),
    Space,
    Shift,
    Backspace,
    Layer,
    Clear,
    Enter,
    Hide,
}

/// A key and its share of its row (`flex-grow`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Key {
    pub kind: KeyKind,
    pub wide: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Layer {
    #[default]
    Letters,
    Symbols,
}

/// What a press means beyond the field: Go, or hide the keyboard; or the field's value changed.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum KeyOut {
    None,
    Edited,
    Enter,
    Hide,
}

/// The layer's rows (F12.2).
pub fn rows(layer: Layer) -> Vec<Vec<Key>> {
    let k = |kind, wide| Key { kind, wide };
    let chars = |s: &str| s.chars().map(|c| k(KeyKind::Char(c), 1.0)).collect::<Vec<_>>();
    let with = |first: Key, mid: &str, last: Key| std::iter::once(first).chain(chars(mid)).chain(std::iter::once(last)).collect::<Vec<_>>();
    let bottom = vec![k(KeyKind::Layer, 1.5), k(KeyKind::Space, 5.0), k(KeyKind::Char('.'), 1.0), k(KeyKind::Clear, 1.25), k(KeyKind::Enter, 1.5), k(KeyKind::Hide, 1.25)];
    match layer {
        Layer::Letters => vec![
            chars("1234567890"),
            chars("qwertyuiop"),
            chars("asdfghjkl"),
            with(k(KeyKind::Shift, 1.5), "zxcvbnm", k(KeyKind::Backspace, 1.5)),
            bottom,
        ],
        Layer::Symbols => vec![
            chars("1234567890"),
            chars("-_@/:;()&\""),
            chars(".,?!'#+=%"),
            with(k(KeyKind::Layer, 1.5), "*£$~<>|", k(KeyKind::Backspace, 1.5)),
            bottom,
        ],
    }
}

#[derive(Clone, Debug, Default)]
pub struct Keyboard {
    pub layer: Layer,
    pub shift: bool,
    /// When it began to show, ms; None while hidden.
    shown_at: Option<f64>,
}

impl Keyboard {
    /// Show while a field has focus, hide when none has (F12.1). The layer is kept across shows.
    pub fn follow(&mut self, focused: bool, now: f64) {
        match (focused, self.shown_at) {
            (true, None) => self.shown_at = Some(now),
            (false, Some(_)) => {
                self.shown_at = None;
                self.shift = false;
            }
            _ => {}
        }
    }

    pub fn shown(&self) -> bool {
        self.shown_at.is_some()
    }

    /// How far up it has slid, 0..1, `now` ms.
    pub fn slide(&self, now: f64) -> f32 {
        match self.shown_at {
            // ease-out: cubic-bezier(0, 0, .58, 1)
            Some(t) => crate::anim::cubic_bezier(0.0, 0.0, 0.58, 1.0, ((now - t) / SLIDE_MS).clamp(0.0, 1.0) as f32),
            None => 0.0,
        }
    }

    /// Still sliding: frames are wanted.
    pub fn moving(&self, now: f64) -> bool {
        self.shown_at.is_some_and(|t| now - t < SLIDE_MS)
    }

    /// A key pressed with `field` focused (None: its field is gone, and nothing is typed).
    pub fn press(&mut self, key: KeyKind, field: Option<&mut Field>) -> KeyOut {
        let Some(f) = field else { return KeyOut::Hide };
        match key {
            KeyKind::Shift => self.shift = !self.shift,
            KeyKind::Layer => self.layer = if self.layer == Layer::Letters { Layer::Symbols } else { Layer::Letters },
            KeyKind::Hide => return KeyOut::Hide,
            KeyKind::Enter => return KeyOut::Enter,
            // an edit only when the value changed (the web's onChange)
            KeyKind::Backspace | KeyKind::Clear => {
                let was = f.value.clone();
                if key == KeyKind::Backspace { f.backspace() } else { f.clear() }
                return if f.value != was { KeyOut::Edited } else { KeyOut::None };
            }
            KeyKind::Char(_) | KeyKind::Space => {
                let c = if let KeyKind::Char(c) = key { c } else { ' ' };
                if self.shift {
                    f.insert(&c.to_uppercase().to_string());
                    self.shift = false; // a shifted letter, then back to lower case
                } else {
                    f.insert(c.encode_utf8(&mut [0; 4]));
                }
                return KeyOut::Edited;
            }
        }
        KeyOut::None
    }
}

/// Where a pointer reading goes while the keyboard is up.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Route {
    /// Not the keyboard's: on to the rest of the wall.
    Pass,
    /// The keyboard's, and nothing to do.
    Taken,
    /// The keyboard's: this key acts now (ruling 6, as the finger goes down).
    Press(KeyKind),
}

/// The fingers on the keyboard, each with the key it went down on: every finger that comes down
/// on the panel is its own (WallKeyboard.tsx: each key acts on its own pointerdown), so a fast
/// typist's next finger types before the last one lifts (review B).
#[derive(Clone, Debug, Default)]
pub struct Touches {
    held: Vec<((u8, u64), Option<KeyKind>)>,
}

impl Touches {
    /// A reading from pointer `who` (source, id): `on_panel` whether it is over the keyboard,
    /// `shown` whether the keyboard is up, `key` the key under it.
    pub fn route(&mut self, phase: crate::input::Phase, who: (u8, u64), on_panel: bool, shown: bool, key: Option<KeyKind>) -> Route {
        use crate::input::Phase;
        let held = self.held.iter().position(|(w, _)| *w == who);
        match phase {
            Phase::Down => {
                if let Some(i) = held {
                    self.held.remove(i); // its lift was lost: this is a new touch
                }
                if !shown || !on_panel {
                    return Route::Pass;
                }
                self.held.push((who, key));
                key.map(Route::Press).unwrap_or(Route::Taken)
            }
            Phase::Move if held.is_some() => Route::Taken,
            Phase::Up | Phase::Cancel if held.is_some() => {
                self.held.retain(|(w, _)| *w != who);
                Route::Taken
            }
            _ => Route::Pass,
        }
    }

    /// The key lit as pressed: the latest finger's.
    pub fn pressed(&self) -> Option<KeyKind> {
        self.held.last().and_then(|(_, k)| *k)
    }

    pub fn clear(&mut self) {
        self.held.clear();
    }
}

/// Where its top is now, sliding (None while hidden).
pub fn top_now(m: &Metrics, kb: &Keyboard, now: f64) -> Option<f32> {
    let p = panel(m);
    kb.shown().then(|| p.y + (1.0 - kb.slide(now)) * p.h)
}

/// The panel at rest (fully up).
pub fn panel(m: &Metrics) -> Rect {
    let w = MAX_W.min(m.w);
    let h = BORDER + PAD_TOP + 5.0 * KEY_H + 4.0 * GAP + PAD_BOTTOM;
    Rect { x: (m.w - w) / 2.0, y: m.h - h, w, h }
}

/// Each key's box, at rest, row by row.
pub fn keys(m: &Metrics, layer: Layer) -> Vec<(Rect, Key)> {
    let p = panel(m);
    let (x0, inner) = (p.x + BORDER + PAD_X, p.w - 2.0 * (BORDER + PAD_X));
    let mut out = Vec::new();
    for (r, row) in rows(layer).into_iter().enumerate() {
        let y = p.y + BORDER + PAD_TOP + r as f32 * (KEY_H + GAP);
        let share = (inner - GAP * (row.len() - 1) as f32 - BUTTON_PAD * row.len() as f32) / row.iter().map(|k| k.wide).sum::<f32>();
        let mut x = x0;
        for k in row {
            let w = BUTTON_PAD + share * k.wide;
            out.push((Rect { x, y, w, h: KEY_H }, k));
            x += w + GAP;
        }
    }
    out
}

/// The key under (x, y), at rest.
pub fn hit(m: &Metrics, layer: Layer, x: f32, y: f32) -> Option<Key> {
    keys(m, layer).into_iter().find(|(r, _)| r.contains(x, y)).map(|(_, k)| k)
}

/// Draw it, `now` ms (sliding up after `follow` showed it), `pressed` lit as `:active`.
pub fn draw(scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, m: &Metrics, kb: &Keyboard, pressed: Option<KeyKind>, now: f64) {
    let p = panel(m);
    let dy = (1.0 - kb.slide(now)) * p.h;
    let at = |r: Rect| Rect { y: r.y + dy, ..r };
    let pr = at(p);
    // box-shadow 0 -12px 40px rgba(0,0,0,.6): what shows of it is a soft band above the panel,
    // drawn as thin strips there only (rings the panel's size blended two screens' worth of
    // pixels a frame: the Pi's GPU could not keep up, stage 4 bench)
    let band = 52.0;
    let n = 13;
    for i in 0..n {
        let d = band * (i as f32 + 0.5) / n as f32; // distance above the panel's top
        let a = 0.6 * 0.5 * (-(d / 24.0).powi(2)).exp();
        let h = band / n as f32;
        // spreading past the sides as it rises, as a blur does
        let spread = 0.8 * d;
        ui::fill(scene, Rect { x: pr.x + RADIUS / 2.0 - spread, y: pr.y - d - h / 2.0, w: pr.w - RADIUS + 2.0 * spread, h }, 0.0, [0.0, 0.0, 0.0, a * 0.8]);
    }
    // radius 14 at the top only: the bottom corners are off the screen
    let body = Rect { h: pr.h + RADIUS, ..pr };
    ui::fill(scene, body, RADIUS, [22.0 / 255.0, 22.0 / 255.0, 26.0 / 255.0, 0.97]);
    // the 1 px border (none at the bottom) as lines: an outline quad the panel's size shaded
    // every pixel of it again
    for r in [Rect { x: pr.x + RADIUS, y: pr.y, w: pr.w - 2.0 * RADIUS, h: BORDER }, Rect { x: pr.x, y: pr.y + RADIUS, w: BORDER, h: pr.h - RADIUS }, Rect { x: pr.right() - BORDER, y: pr.y + RADIUS, w: BORDER, h: pr.h - RADIUS }] {
        ui::fill(scene, r, 0.0, ui::LINE);
    }
    // and its rounded top corners, each a small outline clipped to its own corner
    let before = scene.clip_now();
    for cx in [pr.x, pr.right() - RADIUS] {
        scene.clip(before);
        scene.clip_within(Rect { x: cx, y: pr.y, w: RADIUS, h: RADIUS });
        let corner = Rect { x: if cx == pr.x { pr.x } else { pr.right() - 2.0 * RADIUS }, y: pr.y, w: 2.0 * RADIUS, h: 2.0 * RADIUS };
        ui::border(scene, corner, RADIUS, ui::LINE);
    }
    scene.restore_clip(before);
    if scene.tracking() {
        scene.element(Element { testid: "wall-keyboard", key: String::new(), rect: pr, text: String::new(), state: Default::default() });
    }
    // every key's shape first, then every label: two textures, not one switch a key
    let laid: Vec<(Rect, Key)> = keys(m, kb.layer).into_iter().map(|(r, k)| {
        let r = at(r);
        (if pressed == Some(k.kind) { shrink(r, 0.96) } else { r }, k)
    }).collect();
    for (shown, k) in &laid {
        let down = pressed == Some(k.kind);
        let func = matches!(k.kind, KeyKind::Shift | KeyKind::Backspace | KeyKind::Layer | KeyKind::Clear | KeyKind::Hide);
        let bg = match k.kind {
            KeyKind::Enter => ui::ACCENT,
            KeyKind::Shift if kb.shift => [1.0, 1.0, 1.0, 0.3],
            _ if func => [1.0, 1.0, 1.0, 0.05],
            _ if down => [1.0, 1.0, 1.0, 0.28],
            _ => [1.0, 1.0, 1.0, 0.1],
        };
        ui::fill(scene, *shown, 8.0, bg);
    }
    for ((shown, k), (r, _)) in laid.iter().zip(keys(m, kb.layer)) {
        let r = at(r);
        let label = label(k.kind, kb);
        let st = key_style(k.kind);
        ui::centred(scene, text, gpu.as_deref_mut(), &label, &st, shown.x + shown.w / 2.0, shown.y + shown.h / 2.0);
        if scene.tracking() {
            let (testid, key) = match k.kind {
                KeyKind::Char(c) => ("kb-char", c.to_string()),
                KeyKind::Space => ("kb-space", String::new()),
                KeyKind::Shift => ("kb-shift", String::new()),
                KeyKind::Backspace => ("kb-backspace", String::new()),
                KeyKind::Layer => ("kb-layer", String::new()),
                KeyKind::Clear => ("kb-clear", String::new()),
                KeyKind::Enter => ("kb-enter", String::new()),
                KeyKind::Hide => ("kb-hide", String::new()),
            };
            let mut state = serde_json::Map::new();
            if k.kind == KeyKind::Shift {
                state.insert("on".into(), kb.shift.into());
            }
            scene.element(Element { testid, key, rect: r, text: label, state });
        }
    }
}

/// A key's label style.
/// (keyboard.css asks 22/500, but its `font: 500 22px/1 inherit` is invalid CSS and Chromium
/// drops it: the web's letters draw at a button's own 13.33 px regular. The owner, 2026-10-19: that is a
/// little small and 22 too big, so the letters are 18 px regular, as the function keys; Go 18 bold.)
fn key_style(k: KeyKind) -> crate::text::Style {
    match k {
        KeyKind::Enter => ui::style(18.0, 700, [11.0 / 255.0, 11.0 / 255.0, 13.0 / 255.0, 1.0]),
        KeyKind::Shift | KeyKind::Backspace | KeyKind::Layer | KeyKind::Clear | KeyKind::Hide => ui::style(18.0, 400, ui::FG),
        _ => ui::style(18.0, 400, ui::FG),
    }
}

/// Every label the keyboard can show, in its style: for the prewarm (the first slide up should
/// not rasterise them, ruling 9).
pub fn every_label() -> Vec<(String, crate::text::Style)> {
    let mut out: Vec<(String, crate::text::Style)> = Vec::new();
    for layer in [Layer::Letters, Layer::Symbols] {
        for shift in [false, true] {
            let kb = Keyboard { layer, shift, ..Default::default() };
            for k in rows(layer).into_iter().flatten() {
                let l = (label(k.kind, &kb), key_style(k.kind));
                if !out.contains(&l) {
                    out.push(l);
                }
            }
        }
    }
    out
}

/// The top corners' radius.
pub const RADIUS: f32 = 14.0;

/// What a key says (WallKeyboard.tsx `label`).
fn label(k: KeyKind, kb: &Keyboard) -> String {
    match k {
        KeyKind::Char(c) if kb.shift => c.to_uppercase().to_string(),
        KeyKind::Char(c) => c.to_string(),
        KeyKind::Space => "space".into(),
        KeyKind::Shift => "\u{21e7}".into(),
        KeyKind::Backspace => "\u{232b}".into(),
        KeyKind::Hide => "\u{2304}".into(),
        KeyKind::Layer => if kb.layer == Layer::Letters { "?123" } else { "ABC" }.into(),
        KeyKind::Clear => "Clear".into(),
        KeyKind::Enter => "Go".into(),
    }
}

/// `r` scaled about its centre (`:active` scale(.96)).
fn shrink(r: Rect, k: f32) -> Rect {
    Rect { x: r.x + r.w * (1.0 - k) / 2.0, y: r.y + r.h * (1.0 - k) / 2.0, w: r.w * k, h: r.h * k }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;

    use crate::input::Phase as TouchPhase;

    fn edge() -> Metrics {
        metrics(2560.0, 720.0, 1.0, "auto")
    }

    fn typed(kb: &mut Keyboard, f: &mut Field, keys: &[KeyKind]) {
        for k in keys {
            kb.press(*k, Some(f));
        }
    }

    #[test]
    fn the_layouts_hold_every_char_of_the_web() {
        let chars: Vec<char> = [Layer::Letters, Layer::Symbols]
            .iter()
            .flat_map(|l| rows(*l).into_iter().flatten())
            .filter_map(|k| match k.kind {
                KeyKind::Char(c) => Some(c),
                KeyKind::Space => Some(' '),
                _ => None,
            })
            .collect();
        for c in "qwertyuiopasdfghjklzxcvbnm0123456789 ./:-_@&?=".chars() {
            assert!(chars.contains(&c), "{c}");
        }
        let l = rows(Layer::Letters);
        assert_eq!(l.len(), 5);
        let row = |r: &[Key]| r.iter().map(|k| match k.kind { KeyKind::Char(c) => c, _ => '#' }).collect::<String>();
        assert_eq!(row(&l[0]), "1234567890");
        assert_eq!(row(&l[1]), "qwertyuiop");
        assert_eq!(row(&l[2]), "asdfghjkl");
        assert_eq!(row(&l[3]), "#zxcvbnm#");
        assert_eq!(l[4].iter().map(|k| (k.kind, k.wide)).collect::<Vec<_>>(), vec![
            (KeyKind::Layer, 1.5), (KeyKind::Space, 5.0), (KeyKind::Char('.'), 1.0), (KeyKind::Clear, 1.25), (KeyKind::Enter, 1.5), (KeyKind::Hide, 1.25)
        ]);
        let s = rows(Layer::Symbols);
        assert_eq!(row(&s[1]), "-_@/:;()&\"");
        assert_eq!(row(&s[2]), ".,?!'#+=%");
        assert_eq!(row(&s[3]), "#*£$~<>|#");
        assert_eq!((s[3][0].kind, s[3][0].wide), (KeyKind::Layer, 1.5));
    }

    #[test]
    fn typing_a_b_space_1_backspace_gives_ab_space() {
        let (mut kb, mut f) = (Keyboard::default(), Field::default());
        typed(&mut kb, &mut f, &[KeyKind::Char('a'), KeyKind::Char('b'), KeyKind::Space, KeyKind::Char('1')]);
        assert_eq!(kb.press(KeyKind::Backspace, Some(&mut f)), KeyOut::Edited);
        assert_eq!(f.value, "ab ");
    }

    #[test]
    fn shift_is_one_shot() {
        let (mut kb, mut f) = (Keyboard::default(), Field::default());
        assert_eq!(kb.press(KeyKind::Shift, Some(&mut f)), KeyOut::None);
        assert!(kb.shift);
        typed(&mut kb, &mut f, &[KeyKind::Char('a'), KeyKind::Char('b')]);
        assert_eq!(f.value, "Ab");
        assert!(!kb.shift);
        // a second press turns it off again
        kb.press(KeyKind::Shift, Some(&mut f));
        kb.press(KeyKind::Shift, Some(&mut f));
        kb.press(KeyKind::Char('c'), Some(&mut f));
        assert_eq!(f.value, "Abc");
    }

    #[test]
    fn the_symbol_layer_types_slash_colon_and_abc_returns() {
        let (mut kb, mut f) = (Keyboard::default(), Field::default());
        kb.press(KeyKind::Layer, Some(&mut f));
        assert_eq!(kb.layer, Layer::Symbols);
        typed(&mut kb, &mut f, &[KeyKind::Char('/'), KeyKind::Char(':')]);
        assert_eq!(f.value, "/:");
        kb.press(KeyKind::Layer, Some(&mut f));
        assert_eq!(kb.layer, Layer::Letters);
        // the layer is kept across a hide and show
        kb.press(KeyKind::Layer, Some(&mut f));
        kb.follow(false, 0.0);
        kb.follow(true, 10.0);
        assert_eq!(kb.layer, Layer::Symbols);
    }

    #[test]
    fn clear_empties_the_field() {
        let (mut kb, mut f) = (Keyboard::default(), Field::new("hello"));
        assert_eq!(kb.press(KeyKind::Clear, Some(&mut f)), KeyOut::Edited);
        assert_eq!((f.value.as_str(), f.caret), ("", 0));
    }

    #[test]
    fn delete_or_clear_that_changes_nothing_is_no_edit() {
        // review B minor: on the web no onChange fires, so an open album stays open
        let mut kb = Keyboard::default();
        assert_eq!(kb.press(KeyKind::Backspace, Some(&mut Field::default())), KeyOut::None);
        assert_eq!(kb.press(KeyKind::Clear, Some(&mut Field::default())), KeyOut::None);
        let mut f = Field::new("ab");
        f.caret = 0;
        assert_eq!(kb.press(KeyKind::Backspace, Some(&mut f)), KeyOut::None, "at the start");
        assert_eq!(kb.press(KeyKind::Clear, Some(&mut f)), KeyOut::Edited);
    }

    #[test]
    fn enter_and_hide_are_reported() {
        let (mut kb, mut f) = (Keyboard::default(), Field::new("x"));
        assert_eq!(kb.press(KeyKind::Enter, Some(&mut f)), KeyOut::Enter);
        assert_eq!(kb.press(KeyKind::Hide, Some(&mut f)), KeyOut::Hide);
        assert_eq!(f.value, "x");
    }

    #[test]
    fn the_keys_fill_their_rows_by_their_widths() {
        let m = edge();
        let p = panel(&m);
        assert_eq!((p.x, p.w), (730.0, 1100.0));
        assert_eq!(p.bottom(), 720.0);
        assert_eq!(p.h, BORDER + PAD_TOP + 5.0 * KEY_H + 4.0 * GAP + PAD_BOTTOM);
        let ks = keys(&m, Layer::Letters);
        assert_eq!(ks.len(), 10 + 10 + 9 + 9 + 6);
        let inner = MAX_W - 2.0 * (PAD_X + BORDER);
        // the number row: ten equal keys and nine gaps across the inner width
        let one = (inner - 9.0 * GAP) / 10.0;
        assert!((ks[0].0.w - one).abs() < 1e-3);
        assert!((ks[0].0.x - (730.0 + BORDER + PAD_X)).abs() < 1e-3);
        assert!((ks[9].0.right() - (730.0 + MAX_W - BORDER - PAD_X)).abs() < 1e-3);
        assert_eq!(ks[0].0.y, p.y + BORDER + PAD_TOP);
        // the bottom row: each key is the browser's button padding (6 px a side, outside the flex
        // share) plus its share by `wide` — space is not five "."s (the side by side, stage 4)
        let last: Vec<_> = ks[38..].to_vec();
        let share = (inner - 5.0 * GAP - 6.0 * BUTTON_PAD) / 11.5;
        assert!((last[1].0.w - (BUTTON_PAD + 5.0 * share)).abs() < 1e-3, "{}", last[1].0.w);
        assert!((last[2].0.w - (BUTTON_PAD + share)).abs() < 1e-3);
        assert!((last[5].0.right() - (730.0 + MAX_W - BORDER - PAD_X)).abs() < 1e-3);
        assert_eq!(last[0].0.bottom(), 720.0 - PAD_BOTTOM);
        // hit
        let c = last[4].0;
        assert_eq!(hit(&m, Layer::Letters, c.x + 5.0, c.y + 5.0).map(|k| k.kind), Some(KeyKind::Enter));
        assert_eq!(hit(&m, Layer::Letters, c.x - GAP / 2.0, c.y + 5.0), None, "the gap between keys");
        assert_eq!(hit(&m, Layer::Letters, 100.0, 700.0), None);
        // a narrow screen: the whole width
        let ipad = metrics(1024.0, 768.0, 1.0, "auto");
        assert_eq!((panel(&ipad).x, panel(&ipad).w), (0.0, 1024.0));
    }

    #[test]
    fn the_keyboard_goes_when_its_field_goes() {
        let mut kb = Keyboard::default();
        kb.follow(true, 0.0);
        assert!(kb.shown());
        assert!(kb.moving(100.0) && !kb.moving(200.0));
        assert_eq!(kb.slide(0.0), 0.0);
        assert_eq!(kb.slide(SLIDE_MS), 1.0);
        // focus moving to another field keeps it up, without sliding again
        kb.follow(true, 500.0);
        assert!(!kb.moving(500.0));
        // the field gone: a key typed into nothing changes nothing, and it hides
        assert_eq!(kb.press(KeyKind::Char('a'), None), KeyOut::Hide);
        kb.follow(false, 600.0);
        assert!(!kb.shown());
        assert_eq!(kb.slide(600.0), 0.0);
    }

    #[test]
    fn two_fingers_on_the_keys_type_both() {
        // review B: fast typing puts the next finger down before the last one lifts
        let mut t = Touches::default();
        let q = Some(KeyKind::Char('q'));
        let w = Some(KeyKind::Char('w'));
        assert_eq!(t.route(TouchPhase::Down, (1, 5), true, true, q), Route::Press(KeyKind::Char('q')));
        assert_eq!(t.route(TouchPhase::Down, (1, 6), true, true, w), Route::Press(KeyKind::Char('w')));
        assert_eq!(t.pressed(), w, "the latest key lights");
        assert_eq!(t.route(TouchPhase::Move, (1, 5), false, true, None), Route::Taken, "moves off the panel stay the keyboard's");
        assert_eq!(t.route(TouchPhase::Up, (1, 5), false, true, None), Route::Taken);
        assert_eq!(t.pressed(), w);
        assert_eq!(t.route(TouchPhase::Up, (1, 6), true, true, None), Route::Taken);
        assert_eq!(t.pressed(), None);
        // a touch elsewhere is not the keyboard's; a gap between keys is, and presses nothing
        assert_eq!(t.route(TouchPhase::Down, (1, 7), false, true, None), Route::Pass);
        assert_eq!(t.route(TouchPhase::Down, (1, 8), true, true, None), Route::Taken);
        // hidden: nothing is the keyboard's
        let mut t = Touches::default();
        assert_eq!(t.route(TouchPhase::Down, (1, 5), true, false, q), Route::Pass);
        // a held finger whose lift was lost: its id going down again is a new touch
        let mut t = Touches::default();
        t.route(TouchPhase::Down, (1, 5), true, true, q);
        assert_eq!(t.route(TouchPhase::Down, (1, 5), false, true, None), Route::Pass);
        assert_eq!(t.pressed(), None);
    }

    #[test]
    fn every_label_is_prewarmed_in_the_style_it_is_drawn_in() {
        // review B minor: ⌫ ⇧ ⌄ were warmed at 400 and drawn at 500
        let warm = every_label();
        for layer in [Layer::Letters, Layer::Symbols] {
            for shift in [false, true] {
                let kb = Keyboard { layer, shift, ..Default::default() };
                for (_, k) in keys(&edge(), layer) {
                    let l = (label(k.kind, &kb), key_style(k.kind));
                    assert!(warm.contains(&l), "{l:?}");
                }
            }
        }
    }

    #[test]
    fn the_labels_are_as_the_web_draws_them() {
        // keyboard.css's `font: 500 22px/1 inherit` is not valid CSS, so Chromium drops it: the
        // keys draw at the button's own 13.33 px regular; the function keys' 18 px holds, at the
        // regular weight; Go is 18 px bold (the side by side, stage 4)
        // The owner (2026-10-19): the web's 13.33 px letters a little small, 22 too big: 18, as the
        // function keys
        assert_eq!((key_style(KeyKind::Char('q')).size, key_style(KeyKind::Char('q')).weight), (18.0, 400));
        assert_eq!((key_style(KeyKind::Space).size, key_style(KeyKind::Space).weight), (18.0, 400));
        assert_eq!((key_style(KeyKind::Clear).size, key_style(KeyKind::Clear).weight), (18.0, 400));
        assert_eq!((key_style(KeyKind::Enter).size, key_style(KeyKind::Enter).weight), (18.0, 700));
    }

    #[test]
    fn the_keyboard_is_a_few_draws_and_little_blending() {
        // the Pi bench: 8 shadow rings the panel's size and a texture switch per key made its
        // frames GPU-bound (33 ms); the shapes come first, then every label, and the shadow is
        // a band above the panel only
        let m = edge();
        let mut kb = Keyboard::default();
        kb.follow(true, 0.0);
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut Text::new(1.0), None, &m, &kb, None, 1000.0);
        assert!(s.batches().len() <= 6, "{} batches", s.batches().len()); // the two corner strokes clip on their own
        let p = panel(&m);
        let shadow: f32 = s.quads().iter().filter(|q| q.colour[..3] == [0.0, 0.0, 0.0]).map(|q| q.size[0] * q.size[1]).sum();
        assert!(shadow > 0.0 && shadow < p.w * 120.0, "shadow area {shadow}");
        // its 1 px border as lines, not an outline quad the panel's size: only its two rounded
        // top corners are stroked, small (final review: the lines left gaps there)
        let strokes: Vec<_> = s.quads().iter().filter(|q| q.stroke > 0.0).collect();
        assert_eq!(strokes.len(), 2);
        assert!(strokes.iter().all(|q| q.size[0] <= 2.0 * 14.0 + 1.0));
    }

    #[test]
    fn a_pressed_function_key_only_shrinks() {
        // keyboard.css: the function keys' .05 outranks :active's .28 (same specificity, later)
        let m = edge();
        let mut kb = Keyboard::default();
        kb.follow(true, 0.0);
        let lit = |pressed| {
            let mut s = Scene::new([0.0; 4]);
            draw(&mut s, &mut Text::new(1.0), None, &m, &kb, Some(pressed), 1000.0);
            s.quads().iter().filter(|q| (q.colour[3] - 0.28).abs() < 1e-6).count()
        };
        assert_eq!(lit(KeyKind::Char('q')), 1);
        assert_eq!(lit(KeyKind::Space), 1);
        for k in [KeyKind::Backspace, KeyKind::Shift, KeyKind::Layer, KeyKind::Clear, KeyKind::Hide] {
            assert_eq!(lit(k), 0, "{k:?}");
        }
    }

    #[test]
    fn it_draws_its_keys_with_their_test_ids() {
        let m = edge();
        let mut kb = Keyboard { shift: true, ..Default::default() };
        kb.follow(true, 0.0);
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut Text::new(1.0), None, &m, &kb, Some(KeyKind::Char('q')), 1000.0);
        // a character key's id is kb-<char>: "kb-char" keyed by the char, as the test port names it
        let ids: Vec<String> = s.elements().iter().map(|e| if e.testid == "kb-char" { format!("kb-{}", e.key) } else { e.testid.to_string() }).collect();
        assert!(ids.iter().any(|i| i == "wall-keyboard"));
        let q = s.elements().iter().find(|e| e.testid == "kb-char" && e.key == "q").unwrap();
        assert_eq!(q.text, "Q", "shift shows capitals");
        let sh = s.elements().iter().find(|e| e.testid == "kb-shift").unwrap();
        assert_eq!(sh.state["on"], true);
        for id in ["kb-space", "kb-backspace", "kb-layer", "kb-clear", "kb-enter", "kb-hide", "kb-."] {
            assert!(ids.iter().any(|i| i == id), "{id}");
        }
        assert_eq!(s.elements().iter().find(|e| e.testid == "kb-layer").unwrap().text, "?123");
        // halfway through the slide it is lower down
        let mut s2 = Scene::new([0.0; 4]);
        draw(&mut s2, &mut Text::new(1.0), None, &m, &kb, None, SLIDE_MS / 4.0);
        let y = |s: &Scene| s.elements().iter().find(|e| e.testid == "wall-keyboard").unwrap().rect.y;
        assert!(y(&s2) > y(&s));
    }
}
