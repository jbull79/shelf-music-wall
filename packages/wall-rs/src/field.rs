//! A single-line text field: its value, caret and selection, the edits the wall keyboard makes
//! (web keyboard/keys.ts `applyKey`), a tap placing the caret, and its drawing (ruling 3: a
//! steady caret, never a blink, so a focused box at rest draws nothing).

use crate::geom::Rect;
use crate::gpu::Gpu;
use crate::scene::Scene;
use crate::text::{Laid, Rotate, Stop, Style, Text};
use crate::ui;
use std::cell::Cell;
use unicode_segmentation::UnicodeSegmentation;

/// The caret's width, logical px.
pub const CARET_W: f32 = 2.0;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Field {
    pub value: String,
    /// Byte offset, on a grapheme boundary.
    pub caret: usize,
    /// A selection (start, end), bytes: what is typed replaces it.
    pub sel: Option<(usize, usize)>,
    /// How far the line is scrolled left to keep the caret in the box, logical px.
    scroll: Cell<f32>,
    /// A password: shown as one • per character.
    pub password: bool,
}

impl Field {
    pub fn new(value: &str) -> Field {
        Field { value: value.to_string(), caret: value.len(), ..Default::default() }
    }

    /// A password field.
    pub fn password() -> Field {
        Field { password: true, ..Default::default() }
    }

    /// As it is drawn: a password as one • per character (grapheme), the caret and selection
    /// moved to match.
    pub fn shown(&self) -> Field {
        if !self.password {
            return self.clone();
        }
        let dots = |b: usize| self.value[..b.min(self.value.len())].graphemes(true).count() * '\u{2022}'.len_utf8();
        Field { value: "\u{2022}".repeat(self.value.graphemes(true).count()), caret: dots(self.caret), sel: self.sel.map(|(a, b)| (dots(a), dots(b))), scroll: self.scroll.clone(), password: false }
    }

    /// The caret for a tap on the drawn line at `shown_caret` (a byte offset into `shown()`):
    /// for a password, the same count of graphemes into the real value.
    pub fn caret_from_shown(&self, shown_caret: usize) -> usize {
        if !self.password {
            return shown_caret;
        }
        let n = shown_caret / '\u{2022}'.len_utf8();
        self.value.grapheme_indices(true).nth(n).map_or(self.value.len(), |(i, _)| i)
    }

    /// Type `s` at the caret, over the selection; the caret goes after it.
    pub fn insert(&mut self, s: &str) {
        let (a, b) = self.span();
        self.value.replace_range(a..b, s);
        self.caret = a + s.len();
        self.sel = None;
    }

    /// The selection, else the caret, clamped to the value and its boundaries.
    fn span(&self) -> (usize, usize) {
        let fix = |p: usize| {
            let p = p.min(self.value.len());
            (0..=p).rev().find(|&i| self.value.is_char_boundary(i)).unwrap_or(0)
        };
        match self.sel {
            Some((a, b)) => (fix(a.min(b)), fix(a.max(b))),
            None => (fix(self.caret), fix(self.caret)),
        }
    }

    /// Delete the selection, else the grapheme before the caret; nothing at the start.
    pub fn backspace(&mut self) {
        let (a, b) = self.span();
        let from = if a != b {
            a
        } else {
            match self.value[..a].grapheme_indices(true).next_back() {
                Some((i, _)) => i,
                None => a, // at the start: nothing before it
            }
        };
        self.value.replace_range(from..b, "");
        self.caret = from;
        self.sel = None;
    }

    pub fn clear(&mut self) {
        self.value.clear();
        self.caret = 0;
        self.sel = None;
        self.scroll.set(0.0);
    }

    /// A new value, the caret at its end.
    pub fn set_value(&mut self, s: &str) {
        self.value = s.to_string();
        self.caret = s.len();
        self.sel = None;
    }

    /// The grapheme boundary nearest `x` (logical px from the line's start), by the laid line's
    /// letter positions.
    pub fn caret_at(&self, laid: &Laid, x: f32) -> usize {
        let stops = laid.stops();
        self.value
            .grapheme_indices(true)
            .map(|(i, _)| i)
            .chain(std::iter::once(self.value.len()))
            .min_by(|&a, &b| (x_at(&stops, laid.width, &self.value, a) - x).abs().total_cmp(&(x_at(&stops, laid.width, &self.value, b) - x).abs()))
            .unwrap_or(0)
    }

    /// Where the caret sits along the laid line, logical px from its start.
    pub fn caret_x(&self, laid: &Laid) -> f32 {
        self.caret_x_of(laid, self.caret.min(self.value.len()))
    }

    /// Where byte `pos` sits along the laid line, logical px from its start.
    pub fn caret_x_of(&self, laid: &Laid, pos: usize) -> f32 {
        x_at(&laid.stops(), laid.width, &self.value, pos)
    }

    pub fn scroll(&self) -> f32 {
        self.scroll.get()
    }
}

/// Chromium's focus ring on a focused text box: white, this wide, on its edge.
pub const FOCUS_RING: f32 = 2.0;

pub fn focus_ring(scene: &mut Scene, r: Rect, radius: f32) {
    scene.push(crate::scene::Tex::White, crate::scene::Quad { stroke: FOCUS_RING, ..crate::scene::Quad::rounded(r, radius, [1.0, 1.0, 1.0, 1.0]) });
}

/// Placeholder text is white at this alpha (F-08: `::placeholder` .35).
pub const PLACEHOLDER_ALPHA: f32 = 0.35;

/// Draw the field's line in `r`, `pad` in from each side: the value (or the placeholder, faint)
/// centred in its height, clipped to the box and scrolled to keep the caret in it, and while
/// `focused` a steady caret in the text's colour.
#[allow(clippy::too_many_arguments)]
pub fn draw_field(scene: &mut Scene, text: &mut Text, gpu: Option<&mut Gpu>, r: Rect, pad: f32, f: &Field, st: &Style, placeholder: &str, focused: bool) {
    if f.password {
        // drawn as dots; the line's scroll is kept on the field itself (review A)
        let masked = f.shown();
        draw_field(scene, text, gpu, r, pad, &masked, st, placeholder, focused);
        f.scroll.set(masked.scroll.get());
        return;
    }
    let inner = Rect { x: r.x + pad, y: r.y, w: (r.w - 2.0 * pad).max(0.0), h: r.h };
    let (shown, faint) = if f.value.is_empty() { (placeholder, true) } else { (f.value.as_str(), false) };
    let style = if faint { Style { colour: [st.colour[0], st.colour[1], st.colour[2], st.colour[3] * PLACEHOLDER_ALPHA], ..*st } } else { *st };
    let laid = text.layout(shown, &style, None);
    let caret_x = if faint { 0.0 } else { f.caret_x(&laid) };
    let line_w = if faint { 0.0 } else { laid.width };
    // the caret's own width stays inside the box too
    // by the caret's right edge going right, its left edge going left (review A minor)
    let scroll = scrolled(f.scroll.get(), caret_x + CARET_W, line_w + CARET_W, inner.w).min(caret_x);
    f.scroll.set(scroll);
    let top = r.y + (r.h - laid.height) / 2.0;
    if !shown.is_empty() {
        text.draw(scene, gpu, &laid, [inner.x - scroll, top], Rotate::None, Some(inner));
    }
    if focused {
        let x = (inner.x + caret_x - scroll).min(inner.right() - CARET_W);
        let before = scene.clip_now();
        scene.clip_within(inner);
        ui::fill(scene, Rect { x, y: top, w: CARET_W, h: laid.height }, 0.0, [st.colour[0], st.colour[1], st.colour[2], 1.0]);
        scene.restore_clip(before);
    }
}

/// The scroll that keeps the caret inside a box `inner` wide, moving as little as it can from
/// `prev` (as a browser's input does), and never past the line's end.
pub fn scrolled(prev: f32, caret_x: f32, line_w: f32, inner: f32) -> f32 {
    let most = (line_w - inner).max(0.0);
    let s = if caret_x - prev > inner {
        caret_x - inner
    } else if caret_x < prev {
        caret_x
    } else {
        prev
    };
    s.clamp(0.0, most)
}

/// The x of byte `pos` along a line of `value` with these letter stops and width: by the letter
/// starting there, on its left edge (its right, reading right to left); inside a glyph that draws
/// several graphemes (a ligature, "fi"), that glyph's width split evenly between them, as a browser
/// places the caret; after the last letter, the line's end (its left edge, right to left).
fn x_at(stops: &[Stop], width: f32, value: &str, pos: usize) -> f32 {
    // one stop per cluster, in the text's order (a letter's marks share its start)
    let mut sorted: Vec<Stop> = Vec::new();
    let mut all = stops.to_vec();
    all.sort_by_key(|s| s.start);
    for s in all {
        match sorted.last_mut() {
            Some(l) if l.start == s.start => {
                l.left = l.left.min(s.left);
                l.right = l.right.max(s.right);
            }
            _ => sorted.push(s),
        }
    }
    let entry = |s: &Stop| if s.rtl { s.right } else { s.left };
    let exit = |s: &Stop| if s.rtl { s.left } else { s.right };
    let Some(i) = sorted.iter().rposition(|s| s.start <= pos) else {
        return sorted.first().map(entry).unwrap_or(width);
    };
    let st = sorted[i];
    if st.start == pos {
        return entry(&st);
    }
    let end = sorted.get(i + 1).map_or(value.len(), |n| n.start);
    let (x0, x1) = match sorted.get(i + 1) {
        Some(n) if !st.rtl && !n.rtl => (st.left, n.left),
        None if !st.rtl => (st.left, width),
        _ => (entry(&st), exit(&st)),
    };
    let cut = |a: usize, b: usize| value.get(a..b).map(|t| t.graphemes(true).count()).unwrap_or(0) as f32;
    let (done, n) = (cut(st.start, pos.min(end)), cut(st.start, end));
    if n <= 0.0 { x0 } else { x0 + (x1 - x0) * done / n }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(value: &str, caret: usize) -> Field {
        Field { value: value.into(), caret, ..Default::default() }
    }

    #[test]
    fn a_tap_on_a_password_places_the_caret_by_its_dots() {
        // review A: the n-th dot is the n-th grapheme of the real value
        let mut f = Field::password();
        f.insert("ab\u{0301}cd");
        let dot = '\u{2022}'.len_utf8();
        assert_eq!(f.caret_from_shown(0), 0);
        assert_eq!(f.caret_from_shown(2 * dot), "ab\u{0301}".len(), "after the second grapheme");
        assert_eq!(f.caret_from_shown(9 * dot), f.value.len(), "past the end: the end");
        assert_eq!(Field::new("abc").caret_from_shown(2), 2, "a plain field as it is");
    }

    #[test]
    fn a_password_field_shows_one_dot_per_character() {
        let mut f = Field::password();
        f.insert("pa\u{0301}ss");
        let shown = f.shown();
        assert_eq!(shown.value, "\u{2022}\u{2022}\u{2022}\u{2022}", "one per grapheme (a + accent is one)");
        assert_eq!(shown.caret, shown.value.len(), "the caret at the end of the dots");
        assert_eq!(Field::new("abc").shown().value, "abc", "a plain field as it is");
    }

    #[test]
    fn insert_at_the_caret_and_replace_a_selection() {
        let mut f = at("ac", 1);
        f.insert("b");
        assert_eq!((f.value.as_str(), f.caret), ("abc", 2));
        let mut f = Field { value: "hello".into(), caret: 4, sel: Some((1, 4)), ..Default::default() };
        f.insert("X");
        assert_eq!((f.value.as_str(), f.caret, f.sel), ("hXo", 2, None));
    }

    #[test]
    fn backspace_deletes_the_selection_else_the_char_before() {
        let mut f = Field::new("abc");
        f.backspace();
        assert_eq!((f.value.as_str(), f.caret), ("ab", 2));
        let mut f = Field { value: "abcd".into(), caret: 3, sel: Some((1, 3)), ..Default::default() };
        f.backspace();
        assert_eq!((f.value.as_str(), f.caret, f.sel), ("ad", 1, None));
    }

    #[test]
    fn backspace_at_the_start_does_nothing() {
        let mut f = at("abc", 0);
        f.backspace();
        assert_eq!((f.value.as_str(), f.caret), ("abc", 0));
        let mut f = Field::new("");
        f.backspace();
        assert_eq!((f.value.as_str(), f.caret), ("", 0));
    }

    #[test]
    fn multibyte_text_keeps_char_boundaries() {
        let mut f = Field::new("café");
        assert_eq!(f.caret, 5);
        f.backspace();
        assert_eq!(f.value, "caf");
        // a decomposed é and a flag are one grapheme each
        let mut f = Field::new("e\u{301}🇬🇧");
        f.backspace();
        assert_eq!(f.value, "e\u{301}");
        f.backspace();
        assert_eq!(f.value, "");
        let mut f = Field::new("ab");
        f.set_value("😀x");
        assert_eq!(f.caret, "😀x".len());
        f.caret = 4;
        f.insert("é");
        assert_eq!((f.value.as_str(), f.caret), ("😀éx", 6));
        f.clear();
        assert_eq!((f.value.as_str(), f.caret, f.sel), ("", 0, None));
    }

    #[test]
    fn a_tap_puts_the_caret_at_the_nearest_boundary() {
        let mut t = Text::new(1.0);
        let st = ui::style(19.0, 400, ui::FG);
        let laid = t.layout("hello", &st, None);
        let f = Field::new("hello");
        assert_eq!(f.caret_at(&laid, -10.0), 0);
        assert_eq!(f.caret_at(&laid, laid.width + 30.0), 5);
        let mid = (f.caret_x_of(&laid, 2) + f.caret_x_of(&laid, 3)) / 2.0;
        assert_eq!(f.caret_at(&laid, mid - 1.0), 2);
        assert_eq!(f.caret_at(&laid, mid + 1.0), 3);
        assert_eq!(f.caret_x(&laid), laid.width);
        assert_eq!(at("hello", 0).caret_x(&laid), 0.0);
        // a decomposed é is one stop: the caret never lands between e and its accent
        let laid = t.layout("e\u{301}x", &st, None);
        let f = Field::new("e\u{301}x");
        for x in [0.0, 1.0, 3.0, 5.0, 7.0, 9.0, 11.0, 30.0] {
            assert_ne!(f.caret_at(&laid, x), 1);
        }
    }

    #[test]
    fn the_field_draws_its_placeholder_text_and_a_steady_caret() {
        let mut t = Text::new(1.0);
        let st = ui::style(19.0, 400, ui::FG);
        let r = Rect { x: 100.0, y: 10.0, w: 340.0, h: 58.0 };
        let mut s = Scene::new([0.0; 4]);
        draw_field(&mut s, &mut t, None, r, 22.0, &Field::new(""), &st, "Search the shelf", false);
        assert!(!s.quads().is_empty());
        assert!(s.quads().iter().all(|q| (q.colour[3] - PLACEHOLDER_ALPHA).abs() < 1e-6), "the placeholder is faint");
        assert!(s.quads().iter().all(|q| q.size[0] != CARET_W), "no caret unfocused");
        let mut s = Scene::new([0.0; 4]);
        draw_field(&mut s, &mut t, None, r, 22.0, &Field::new(""), &st, "Search the shelf", true);
        let caret: Vec<_> = s.quads().iter().filter(|q| q.size[0] == CARET_W).collect();
        assert_eq!(caret.len(), 1);
        assert_eq!(caret[0].corners[0][0], 122.0, "at the padding when empty");
        // a long value: clipped to the box, the caret at its right edge
        let long = Field::new(&"abcdefghij".repeat(8));
        let mut s = Scene::new([0.0; 4]);
        draw_field(&mut s, &mut t, None, r, 22.0, &long, &st, "", true);
        assert!(long.scroll() > 0.0);
        let caret = s.quads().iter().find(|q| q.size[0] == CARET_W).unwrap();
        assert!(caret.corners[0][0] <= r.right() - 22.0 && caret.corners[0][0] > r.right() - 30.0);
        assert!(s.batches().iter().filter(|b| b.tex == crate::scene::Tex::Glyphs).all(|b| b.clip.is_some_and(|c| c.x >= r.x && c.right() <= r.right())));
    }

    #[test]
    fn a_caret_inside_a_ligature_splits_its_width() {
        // review A: "fi" drawn as one glyph; the boundary between f and i is half way across it
        let st = |v: &[(usize, f32, f32)]| v.iter().map(|&(start, left, right)| Stop { start, left, right, rtl: false }).collect::<Vec<_>>();
        let stops = st(&[(0, 0.0, 9.0), (2, 9.0, 14.0)]);
        assert_eq!(x_at(&stops, 14.0, "fix", 0), 0.0);
        assert_eq!(x_at(&stops, 14.0, "fix", 1), 4.5);
        assert_eq!(x_at(&stops, 14.0, "fix", 2), 9.0);
        assert_eq!(x_at(&stops, 14.0, "fix", 3), 14.0);
        // "office": "ffi" is one glyph from byte 1 to 4
        let stops = st(&[(0, 0.0, 8.0), (1, 8.0, 26.0), (4, 26.0, 32.0), (5, 32.0, 38.0)]);
        assert_eq!(x_at(&stops, 38.0, "office", 2), 14.0);
        assert_eq!(x_at(&stops, 38.0, "office", 3), 20.0);
    }

    #[test]
    fn the_caret_at_the_end_of_a_long_line_sits_after_its_last_letter() {
        // review A minor: it was drawn over the last letter's right 2 px
        let mut t = Text::new(1.0);
        let st = ui::style(19.0, 400, ui::FG);
        let r = Rect { x: 100.0, y: 10.0, w: 340.0, h: 58.0 };
        let long = Field::new(&"abcdefghij".repeat(8));
        let mut s = Scene::new([0.0; 4]);
        draw_field(&mut s, &mut t, None, r, 22.0, &long, &st, "", true);
        let laid = t.layout(&long.value, &st, None);
        let end = r.x + 22.0 + laid.width - long.scroll();
        let caret = s.quads().iter().find(|q| q.size[0] == CARET_W).unwrap();
        assert!(caret.corners[0][0] >= end - 1e-3, "caret {} line end {end}", caret.corners[0][0]);
        assert!(caret.corners[1][0] <= r.right() - 22.0 + 1e-3);
    }

    #[test]
    fn a_caret_in_right_to_left_text_sits_on_the_right_edge_of_its_letter() {
        // review A minor: every position in "שלום" resolved to x = 0. Four letters, laid right
        // to left: the first (bytes 0-2) at the right end, 30-40; the last (6-8) at 0-10.
        let stops: Vec<Stop> = [(0, 30.0, 40.0), (2, 20.0, 30.0), (4, 10.0, 20.0), (6, 0.0, 10.0)].iter().map(|&(start, left, right)| Stop { start, left, right, rtl: true }).collect();
        let v = "\u{5e9}\u{5dc}\u{5d5}\u{5dd}";
        assert_eq!(x_at(&stops, 40.0, v, 0), 40.0, "before the first letter: its right edge");
        assert_eq!(x_at(&stops, 40.0, v, 2), 30.0);
        assert_eq!(x_at(&stops, 40.0, v, 6), 10.0);
        assert_eq!(x_at(&stops, 40.0, v, 8), 0.0, "after the last: its left edge");
    }

    #[test]
    fn a_focused_box_has_the_browsers_focus_ring() {
        // the side by side: Chromium rings a focused text box in white
        let mut s = Scene::new([0.0; 4]);
        focus_ring(&mut s, Rect { x: 10.0, y: 10.0, w: 340.0, h: 58.0 }, 29.0);
        let q = s.quads()[0];
        assert_eq!((q.stroke, q.colour[..3].to_vec()), (FOCUS_RING, vec![1.0, 1.0, 1.0]));
    }

    #[test]
    fn the_placeholder_fades_with_its_text() {
        // review B minor: the chrome fading out took the box but left "Search the shelf"
        let mut t = Text::new(1.0);
        let st = ui::style(19.0, 400, [1.0, 1.0, 1.0, 0.5]);
        let mut s = Scene::new([0.0; 4]);
        draw_field(&mut s, &mut t, None, Rect { x: 0.0, y: 0.0, w: 340.0, h: 58.0 }, 22.0, &Field::default(), &st, "Search the shelf", false);
        assert!(s.quads().iter().all(|q| (q.colour[3] - PLACEHOLDER_ALPHA * 0.5).abs() < 1e-6));
    }

    #[test]
    fn a_long_value_scrolls_to_keep_the_caret_in_view() {
        // the caret at the end of a long line: scrolled so it sits at the box's right edge
        assert_eq!(scrolled(0.0, 500.0, 500.0, 296.0), 204.0);
        // the caret moved back inside the shown part: no move
        assert_eq!(scrolled(204.0, 300.0, 500.0, 296.0), 204.0);
        // the caret left of the shown part: scrolled just enough
        assert_eq!(scrolled(204.0, 100.0, 500.0, 296.0), 100.0);
        // a short line never scrolls, and a shortened one comes back
        assert_eq!(scrolled(0.0, 50.0, 50.0, 296.0), 0.0);
        assert_eq!(scrolled(204.0, 260.0, 260.0, 296.0), 0.0);
    }
}
