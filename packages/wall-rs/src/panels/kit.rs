//! The panels' shared kit (theme.css .playlists, .sheet-row, .directory-panel): a panel is a flow
//! of items (headings, field rows, buttons, an error or empty line, rows), laid out down the page
//! in its own coordinates as the browser lays out blocks, margins collapsing, and drawn in two
//! passes (every shape, then every line of text) as stage 4's results are.
//!
//! Where the CSS sets no value the browser's own is used (ruling 8): 16 px text, an h3 at 18.72 px
//! bold with 18.72 px margins, and a button's own padding of 1 px and 6 px.

use super::{FieldId, PanelTap};
use crate::art::{job_id, Job};
use crate::field::Field;
use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::scene::{Element, Quad, Scene, Tex};
use crate::text::{Rotate, Style, Text};
use crate::ui;

/// The panel's padding (44px 56px), and the ✕ (.album-close: 58 round at top 26, right 30).
pub const PAD_TOP: f32 = 44.0;
pub const PAD_X: f32 = 56.0;
pub const CLOSE: f32 = 58.0;
/// "normal" line height: the face's own (CSS line-height: normal).
fn lh() -> f32 {
    crate::text::normal_lh()
}

/// .playlists .rows max-width; .empty max-width.
const ROWS_MAX: f32 = 1100.0;
const EMPTY_MAX: f32 = 700.0;
/// The background (.playlists: #121215).
pub const BG: [f32; 4] = crate::overlays::search_results::BG;
const ERROR: [f32; 4] = crate::views::ERROR;
const FAINT_BG: [f32; 4] = [1.0, 1.0, 1.0, 0.06];
/// An h3: the browser's 1.17em of 16 px, bold, 1em margins.
const H3: f32 = 16.0 * 1.17;

/// The two sizes of row: the Playlists panel's, and the smaller one of Radio and Podcasts
/// (.directory-panel), so a screenful holds more.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Density {
    Normal,
    Directory,
}

/// A density's numbers (theme.css .sheet-row and its .directory-panel overrides).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Dims {
    pub row_min: f32,
    pub gap: f32,
    pub glyph: f32,
    pub glyph_font: f32,
    pub title: f32,
    pub sub: f32,
    /// A row's action (Keep, Subscribe, ▶): its least height and its text.
    pub pill_h: f32,
    pub pill_font: f32,
    /// The search row's field and button.
    pub input_h: f32,
    pub input_font: f32,
    pub go_h: f32,
    pub go_font: f32,
    /// The Top 10s' jump buttons.
    pub cat_h: f32,
    pub cat_font: f32,
    pub rank_font: f32,
}

pub fn dims(d: Density) -> Dims {
    match d {
        Density::Normal => Dims { row_min: 84.0, gap: 22.0, glyph: 56.0, glyph_font: 26.0, title: 24.0, sub: 19.0, pill_h: 52.0, pill_font: 17.0, input_h: 56.0, input_font: 19.0, go_h: 56.0, go_font: 18.0, cat_h: 48.0, cat_font: 17.0, rank_font: 20.0 },
        Density::Directory => Dims { row_min: 72.0, gap: 18.0, glyph: 46.0, glyph_font: 22.0, title: 20.0, sub: 16.0, pill_h: 46.0, pill_font: 15.0, input_h: 50.0, input_font: 17.0, go_h: 50.0, go_font: 16.0, cat_h: 42.0, cat_font: 15.0, rank_font: 17.0 },
    }
}

/// How a button looks.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum BtnStyle {
    /// A row's action (Keep, Subscribe, ▶, Cancel): a pill.
    Pill,
    /// A row's ✕ or − (.row-remove): a faint circle.
    Remove,
    /// .playlist-actions (Rename, Delete…, Cancel).
    Action,
    /// .playlist-actions .danger (Delete “…”).
    Danger,
    /// ‹ Playlists: accent text.
    Back,
    /// A search row's button (Search, Subscribe).
    Go,
    /// The rename form's Save: white.
    Save,
    /// The results' Top 10s.
    Head,
    /// A Top 10s jump.
    Cat,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Btn {
    pub label: String,
    pub tap: PanelTap,
    pub testid: &'static str,
    pub key: String,
    pub style: BtnStyle,
    pub disabled: bool,
}

impl Btn {
    pub fn new(label: &str, tap: PanelTap, testid: &'static str, style: BtnStyle) -> Btn {
        Btn { label: label.into(), tap, testid, key: String::new(), style, disabled: false }
    }
    pub fn key(mut self, key: impl Into<String>) -> Btn {
        self.key = key.into();
        self
    }
    pub fn disabled(mut self, d: bool) -> Btn {
        self.disabled = d;
        self
    }
}

/// What starts a row: a glyph in a faint circle, a small cover (its picture's path), or nothing.
#[derive(Clone, Debug, PartialEq)]
pub enum Lead {
    Glyph(String),
    Cover(String),
    /// Nothing before the title (a Settings list row).
    None,
}

/// One .sheet-row.
#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub lead: Lead,
    pub title: String,
    pub sub: String,
    /// The sub is a .count (fainter, 19 px), not a .sub.
    pub count: bool,
    pub right: Vec<Btn>,
    /// .missing: the whole row at .42.
    pub missing: bool,
    /// Its place in a ranked list (.rows.ranked).
    pub rank: Option<u32>,
    pub key: String,
    pub testid: Option<&'static str>,
    /// A row that is a button (a playlist on the list): tapping it anywhere does this.
    pub tap: Option<PanelTap>,
}

impl Row {
    pub fn new(glyph: &str, title: &str, sub: &str) -> Row {
        Row { lead: Lead::Glyph(glyph.into()), title: title.into(), sub: sub.into(), count: false, right: Vec::new(), missing: false, rank: None, key: String::new(), testid: None, tap: None }
    }
}

/// Which field row: a search row (.radio-search) or the rename form (.new-playlist-form).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Form {
    Search,
    Rename,
}

/// One piece of a panel, top to bottom.
#[derive(Clone, Debug, PartialEq)]
pub enum Item {
    H2 { text: String, testid: Option<&'static str> },
    H3(String),
    /// A group's heading (.podcast-group).
    H4(String),
    Back(Btn),
    /// .playlist-actions.
    Actions(Vec<Btn>),
    Field { id: FieldId, testid: &'static str, placeholder: &'static str, button: Btn, form: Form },
    Error { text: String, testid: Option<&'static str> },
    Empty { text: String, testid: Option<&'static str> },
    /// A .rows box of rows.
    Rows { testid: Option<&'static str>, rows: Vec<Row>, ranked: bool },
    /// A wrapping row of buttons (.podcast-cats).
    Buttons { testid: &'static str, btns: Vec<Btn> },
    /// An h3 with a button at its right (.podcast-results-head).
    Head { title: String, button: Btn },
    /// A box around what follows, to `End`, for its test id (a section); its first h4 is its
    /// heading, where a jump goes.
    Begin { testid: &'static str, key: String, state: Vec<(&'static str, String)> },
    End,
    /// Settings' own pieces (src/settings/kit.rs).
    Set(crate::settings::kit::SetItem),
}

/// Where a line's `at` is: its top-left, its centre, or the middle of its right end.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Align {
    Left,
    Centre,
    Right,
}

/// What to draw, in the panel's own coordinates.
#[derive(Clone, Debug, PartialEq)]
pub enum Op {
    Fill { r: Rect, radius: f32, colour: [f32; 4] },
    Border { r: Rect, radius: f32, colour: [f32; 4] },
    /// A border `width` wide (a card's 2 px).
    Border2 { r: Rect, radius: f32, width: f32, colour: [f32; 4] },
    /// A line through `pts`, `width` wide, its ends and joints round (an icon's or a chart's).
    Stroke { pts: Vec<[f32; 2]>, width: f32, colour: [f32; 4], miter: bool },
    /// A Settings picture (a spine preview, a board's wood), `uv` into it.
    Picture { r: Rect, pic: crate::settings::kit::Pic, uv: [f32; 4], radius: f32 },
    /// A fill whose opacity pulses (rescan-pulse), drawn at the frame's time.
    Pulse { r: Rect, radius: f32, colour: [f32; 4] },
    /// A four-cornered shape (a bookend's face).
    Quad { corners: [[f32; 2]; 4], colour: [f32; 4] },
    /// A line of text read top to bottom (vertical-rl), centred on `centre`.
    VText { s: String, st: Style, centre: [f32; 2] },
    /// A picture, at `fade` (a .missing row's .42).
    Cover { r: Rect, path: String, fade: f32 },
    /// A line of text at `at` (as `align` says), clipped to `clip`.
    Text { s: String, st: Style, at: [f32; 2], align: Align, clip: Option<Rect> },
    /// A field's line, in its box `pad` in from each side.
    Field { id: FieldId, r: Rect, pad: f32, st: Style, placeholder: &'static str, testid: &'static str },
    El { testid: &'static str, key: String, r: Rect, text: String, state: Vec<(&'static str, String)> },
}

/// Whether a pulsing op is on screen at scroll `off` (it wants frames).
pub fn pulsing(laid: &Laid, off: f32, h: f32) -> bool {
    laid.ops.iter().any(|o| matches!(o, Op::Pulse { r, .. } if r.bottom() - off > 0.0 && r.y - off < h))
}

/// A panel laid out.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Laid {
    pub ops: Vec<Op>,
    /// What a tap does, topmost last.
    pub hits: Vec<(Rect, PanelTap)>,
    /// Each field's box, its padding and its text style (for the caret's tap).
    pub fields: Vec<(FieldId, Rect, f32, Style)>,
    /// Each section's heading: its key and its top.
    pub anchors: Vec<(String, f32)>,
    pub content_h: f32,
    /// The ✕, drawn over everything else (it is absolute on the web, so above the h2).
    pub close: Rect,
}

impl Laid {
    pub fn field(&self, id: FieldId) -> Option<(Rect, f32, Style)> {
        self.fields.iter().find(|f| f.0 == id).map(|f| (f.1, f.2, f.3))
    }
    pub fn anchor(&self, key: &str) -> Option<f32> {
        self.anchors.iter().find(|a| a.0 == key).map(|a| a.1)
    }
}

/// The ✕'s box, in the panel's coordinates: it scrolls with the panel (.album-close is absolute
/// in the scrolling panel).
pub fn close_rect(m: &Metrics) -> Rect {
    Rect { x: m.w - 30.0 - CLOSE, y: 26.0, w: CLOSE, h: CLOSE }
}

fn alpha(c: [f32; 4], a: f32) -> [f32; 4] {
    [c[0], c[1], c[2], c[3] * a]
}

/// A button's look: its text style, least height, side padding, radius, fill, border.
struct Look {
    st: Style,
    min_h: f32,
    pad_x: f32,
    pad_y: f32,
    radius: f32,
    fill: Option<[f32; 4]>,
    border: Option<[f32; 4]>,
    /// A fixed size (the ✕ and − circles).
    fixed: Option<f32>,
}

fn look(b: &Btn, d: &Dims) -> Look {
    let plain = |size: f32, min_h: f32, pad_x: f32, radius: f32| Look { st: ui::style(size, 400, ui::FG), min_h, pad_x, pad_y: 0.0, radius, fill: Some(FAINT_BG), border: Some(ui::LINE), fixed: None };
    let mut l = match b.style {
        BtnStyle::Pill => plain(d.pill_font, d.pill_h, 20.0, 26.0),
        BtnStyle::Remove => Look { st: ui::style(22.0, 400, [1.0, 1.0, 1.0, 0.4]), min_h: 56.0, pad_x: 0.0, pad_y: 0.0, radius: 28.0, fill: Some(FAINT_BG), border: None, fixed: Some(56.0) },
        BtnStyle::Action => plain(20.0, 60.0, 26.0, 12.0),
        BtnStyle::Danger => Look { st: ui::style(20.0, 400, ERROR), border: Some(ERROR), ..plain(20.0, 60.0, 26.0, 12.0) },
        BtnStyle::Back => Look { st: ui::style(20.0, 400, ui::ACCENT), min_h: 0.0, pad_x: 0.0, pad_y: 0.0, radius: 0.0, fill: None, border: None, fixed: None },
        BtnStyle::Go => plain(d.go_font, d.go_h, 22.0, 12.0),
        BtnStyle::Save => Look { st: ui::style(22.0, 700, [0x11 as f32 / 255.0, 0x11 as f32 / 255.0, 0x11 as f32 / 255.0, 1.0]), min_h: 0.0, pad_x: 30.0, pad_y: 18.0, radius: 12.0, fill: Some([1.0; 4]), border: None, fixed: None },
        BtnStyle::Head => plain(16.0, 44.0, 18.0, 12.0),
        BtnStyle::Cat => plain(d.cat_font, d.cat_h, 18.0, 24.0),
    };
    if b.disabled {
        l.st.colour = alpha(l.st.colour, 0.45);
        l.fill = l.fill.map(|c| alpha(c, 0.45));
        l.border = l.border.map(|c| alpha(c, 0.45));
    }
    l
}

/// A button's size (border-box: its text, its padding and its 1 px border).
fn btn_size(text: &mut Text, b: &Btn, d: &Dims) -> (f32, f32) {
    let l = look(b, d);
    if let Some(s) = l.fixed {
        return (s, s);
    }
    let bw = if l.border.is_some() { 2.0 } else { 0.0 };
    let w = ui::width(text, &b.label, &l.st) + 2.0 * l.pad_x + bw;
    let h = (l.st.size * lh() + 2.0 * l.pad_y + bw).max(l.min_h);
    (w, h)
}

/// A button at `r`: its shapes, its label centred, its id and its hit.
fn put_btn(out: &mut Laid, b: &Btn, r: Rect, d: &Dims, fade: f32) {
    put_btn_lines(out, b, std::slice::from_ref(&b.label), r, d, fade, None);
}

/// A button whose label is on these lines, centred as a block (`label_w`: the label's width, for a
/// round button it may not fit).
fn put_btn_lines(out: &mut Laid, b: &Btn, label: &[String], r: Rect, d: &Dims, fade: f32, label_w: Option<f32>) {
    let l = look(b, d);
    let radius = l.radius.min(r.h / 2.0);
    if let Some(c) = l.fill {
        out.ops.push(Op::Fill { r, radius, colour: alpha(c, fade) });
    }
    if let Some(c) = l.border {
        out.ops.push(Op::Border { r, radius, colour: alpha(c, fade) });
    }
    let st = Style { colour: alpha(l.st.colour, fade), ..l.st };
    if b.style == BtnStyle::Back {
        out.ops.push(Op::Text { s: b.label.clone(), st, at: [r.x, r.y], align: Align::Left, clip: None });
    } else if label_w.is_some_and(|w| w > r.w - 12.0) && l.fixed.is_some() {
        // wider than a round button's content box: Chromium starts it at the 6 px padding and
        // lets it run on to the right
        let row_h = st.size * lh();
        out.ops.push(Op::Text { s: b.label.clone(), st, at: [r.x + 6.0, r.y + (r.h - row_h) / 2.0], align: Align::Left, clip: None });
    } else {
        let row_h = st.size * lh();
        let top = r.y + r.h / 2.0 - row_h * label.len() as f32 / 2.0;
        for (i, l) in label.iter().enumerate() {
            out.ops.push(Op::Text { s: l.clone(), st, at: [r.x + r.w / 2.0, top + row_h * (i as f32 + 0.5)], align: Align::Centre, clip: None });
        }
    }
    let mut state = Vec::new();
    if b.disabled {
        state.push(("disabled", "true".to_string()));
    }
    out.ops.push(Op::El { testid: b.testid, key: b.key.clone(), r, text: b.label.clone(), state });
    if !b.disabled {
        out.hits.push((r, b.tap.clone()));
    }
}

/// Flex items `bases` wide sharing `avail`: when they do not fit, each gives up room in proportion
/// to its base (flex-shrink 1), but never below its `mins` (its longest word).
fn shrink(bases: &[f32], mins: &[f32], avail: f32) -> Vec<f32> {
    let mut w: Vec<f32> = bases.to_vec();
    let mut frozen = vec![false; w.len()];
    for _ in 0..w.len() + 1 {
        let over = w.iter().sum::<f32>() - avail;
        let share: f32 = (0..w.len()).filter(|i| !frozen[*i]).map(|i| bases[i]).sum();
        if over <= 0.01 || share <= 0.0 {
            break;
        }
        for i in 0..w.len() {
            if !frozen[i] {
                w[i] -= over * bases[i] / share;
                if w[i] <= mins[i] {
                    w[i] = mins[i];
                    frozen[i] = true;
                }
            }
        }
    }
    w
}

/// The widest word of `s`.
fn longest_word(text: &mut Text, s: &str, st: &Style) -> f32 {
    s.split_whitespace().map(|w| ui::width(text, w, st)).fold(0.0, f32::max)
}

/// Words wrapped into lines no wider than `w`.
pub(crate) fn lines(text: &mut Text, s: &str, st: &Style, w: f32) -> Vec<String> {
    let l: Vec<String> = ui::wrap(text, &[(s, *st)], w.max(1.0)).into_iter().map(|l| l.into_iter().map(|(w, _, _)| w).collect::<Vec<_>>().join(" ")).collect();
    if l.is_empty() {
        vec![String::new()]
    } else {
        l
    }
}

/// The flow down the page: each block's top margin collapses with the last one's bottom margin.
/// An open section: its test id, key, state and top (once something is in it).
type Section = (&'static str, String, Vec<(&'static str, String)>, Option<f32>);

pub(crate) struct Flow {
    pub(crate) y: f32,
    pub(crate) pending: f32,
    open: Vec<Section>,
    /// The section whose heading is still to come.
    anchor_for: Option<String>,
    /// A Settings group's title was the last thing placed (its first fold sits 20 below it).
    pub(crate) group_top: bool,
}

impl Flow {
    /// Open a section (its test id's box) whose top is `y`.
    pub(crate) fn open_section(&mut self, testid: &'static str, key: String, state: Vec<(&'static str, String)>, y: f32) {
        self.open.push((testid, key, state, Some(y)));
    }
    /// Close the innermost section: its box down to here.
    pub(crate) fn close_section(&mut self, out: &mut Laid, x0: f32, w: f32) {
        if let Some((testid, key, state, top)) = self.open.pop() {
            let top = top.unwrap_or(self.y);
            out.ops.push(Op::El { testid, key, r: Rect { x: x0, y: top, w, h: self.y - top }, text: String::new(), state });
        }
    }
    /// A block `h` tall with these margins: its top.
    pub(crate) fn place(&mut self, top: f32, h: f32, bottom: f32) -> f32 {
        self.y += self.pending.max(top);
        let at = self.y;
        self.y += h;
        self.pending = bottom;
        for s in self.open.iter_mut() {
            s.3.get_or_insert(at);
        }
        at
    }
}

/// Lay `items` out for the screen `m`, the panel's ✕ (`close_id`) at its corner.
pub fn layout(m: &Metrics, items: &[Item], density: Density, text: &mut Text, close_id: &'static str) -> Laid {
    let d = dims(density);
    let mut cols = crate::settings::kit::Cols { x0: PAD_X, w: (m.w - 2.0 * PAD_X).max(100.0), held: Vec::new() };
    let mut out = Laid::default();
    let mut f = Flow { y: PAD_TOP, pending: 0.0, open: Vec::new(), anchor_for: None, group_top: false };
    for item in items {
        let (x0, w) = (cols.x0, cols.w);
        match item {
            Item::H2 { text: s, testid } => {
                let st = ui::style(34.0, 700, ui::FG);
                let ls = lines(text, s, &st, w);
                let h = ls.len() as f32 * 34.0 * lh();
                let y = f.place(0.0, h, 6.0);
                for (i, l) in ls.iter().enumerate() {
                    out.ops.push(Op::Text { s: l.clone(), st, at: [x0, y + i as f32 * 34.0 * lh()], align: Align::Left, clip: None });
                }
                if let Some(t) = testid {
                    out.ops.push(Op::El { testid: t, key: String::new(), r: Rect { x: x0, y, w, h }, text: s.clone(), state: Vec::new() });
                }
            }
            Item::H3(s) => {
                let st = ui::style(H3, 700, ui::FG);
                let y = f.place(H3, H3 * lh(), H3);
                out.ops.push(Op::Text { s: s.clone(), st, at: [x0, y], align: Align::Left, clip: None });
            }
            Item::H4(s) => {
                let st = Style { letter_spacing_em: 0.12, uppercase: true, ..ui::style(15.0, 700, [1.0, 1.0, 1.0, 0.6]) };
                let y = f.place(26.0, 15.0 * lh(), 8.0);
                out.ops.push(Op::Text { s: s.clone(), st, at: [x0, y], align: Align::Left, clip: None });
                if let Some(k) = f.anchor_for.take() {
                    out.anchors.push((k, y));
                }
            }
            Item::Back(b) => {
                // a button with no padding but 14 below, its text in the accent
                let tw = ui::width(text, &b.label, &look(b, &d).st);
                let y = f.place(0.0, 20.0 * lh() + 14.0, 0.0);
                put_btn(&mut out, b, Rect { x: x0, y, w: tw, h: 20.0 * lh() + 14.0 }, &d, 1.0);
            }
            Item::Actions(bs) => {
                // a row that does not wrap: too wide, its buttons shrink and their labels wrap
                let sizes: Vec<(f32, f32)> = bs.iter().map(|b| btn_size(text, b, &d)).collect();
                let pads: Vec<f32> = sizes.iter().zip(bs).map(|(s, b)| s.0 - ui::width(text, &b.label, &look(b, &d).st)).collect();
                let mins: Vec<f32> = bs.iter().zip(&pads).map(|(b, p)| longest_word(text, &b.label, &look(b, &d).st) + p).collect();
                let gaps = 14.0 * bs.len().saturating_sub(1) as f32;
                let widths = shrink(&sizes.iter().map(|s| s.0).collect::<Vec<_>>(), &mins, w - gaps);
                let labels: Vec<Vec<String>> = bs.iter().zip(&widths).zip(&pads).map(|((b, bw), p)| if *bw + 0.5 < ui::width(text, &b.label, &look(b, &d).st) + p { lines(text, &b.label, &look(b, &d).st, bw - p) } else { vec![b.label.clone()] }).collect();
                let h = bs.iter().zip(&labels).zip(&sizes).map(|((b, l), s)| (l.len() as f32 * look(b, &d).st.size * lh() + 2.0).max(s.1)).fold(0.0, f32::max);
                let y = f.place(16.0, h, 0.0);
                let mut x = x0;
                for ((b, bw), l) in bs.iter().zip(widths).zip(labels) {
                    put_btn_lines(&mut out, b, &l, Rect { x, y, w: bw, h }, &d, 1.0, None);
                    x += bw + 14.0;
                }
            }
            Item::Field { id, testid, placeholder, button, form } => {
                let (bw, bh) = btn_size(text, button, &d);
                let (st, pad, gap, field_h, top, bottom, inner_pad_y) = match form {
                    Form::Search => {
                        let st = ui::style(d.input_font, 400, ui::FG);
                        (st, 18.0, 12.0, (d.input_font * lh() + 2.0).max(d.input_h), 0.0, 18.0, 0.0)
                    }
                    // .new-playlist-form: padding 20 0 (not a margin), the input 24 px padded 18 22
                    Form::Rename => (ui::style(24.0, 400, ui::FG), 22.0, 16.0, 24.0 * lh() + 36.0 + 2.0, 0.0, 0.0, 20.0),
                };
                let h = field_h.max(bh); // the row stretches both to the taller
                let y = f.place(top, h + 2.0 * inner_pad_y, bottom) + inner_pad_y;
                let fr = Rect { x: x0, y, w: (w - bw - gap).max(0.0), h };
                out.ops.push(Op::Fill { r: fr, radius: 12.0, colour: FAINT_BG });
                out.ops.push(Op::Border { r: fr, radius: 12.0, colour: ui::LINE });
                out.ops.push(Op::Field { id: *id, r: fr, pad, st, placeholder, testid });
                out.fields.push((*id, fr, pad, st));
                out.hits.push((fr, PanelTap::Field(*id, 0.0)));
                put_btn(&mut out, button, Rect { x: fr.right() + gap, y, w: bw, h }, &d, 1.0);
            }
            Item::Error { text: s, testid } => {
                let st = ui::style(19.0, 400, ERROR);
                let ls = lines(text, s, &st, w);
                let h = ls.len() as f32 * 19.0 * lh();
                let y = f.place(16.0, h, 0.0);
                for (i, l) in ls.iter().enumerate() {
                    out.ops.push(Op::Text { s: l.clone(), st, at: [x0, y + i as f32 * 19.0 * lh()], align: Align::Left, clip: None });
                }
                if let Some(t) = testid {
                    out.ops.push(Op::El { testid: t, key: String::new(), r: Rect { x: x0, y, w, h }, text: s.clone(), state: Vec::new() });
                }
            }
            Item::Empty { text: s, testid } => {
                let st = ui::style(20.0, 400, [1.0, 1.0, 1.0, 0.45]);
                let ew = w.min(EMPTY_MAX);
                let ls = lines(text, s, &st, ew);
                let h = ls.len() as f32 * 20.0 * lh();
                let y = f.place(22.0, h, 0.0);
                for (i, l) in ls.iter().enumerate() {
                    out.ops.push(Op::Text { s: l.clone(), st, at: [x0, y + i as f32 * 20.0 * lh()], align: Align::Left, clip: None });
                }
                if let Some(t) = testid {
                    out.ops.push(Op::El { testid: t, key: String::new(), r: Rect { x: x0, y, w: ew, h }, text: s.clone(), state: Vec::new() });
                }
            }
            Item::Rows { testid, rows, ranked } => {
                let rw = w.min(ROWS_MAX);
                let heights: Vec<(f32, RowPlan)> = rows.iter().map(|r| row_plan(text, r, &d, rw, *ranked)).collect();
                let total: f32 = heights.iter().map(|h| h.0).sum();
                let y = f.place(18.0, total, 0.0);
                let mut ry = y;
                for (r, (h, plan)) in rows.iter().zip(heights) {
                    put_row(&mut out, r, plan, Rect { x: x0, y: ry, w: rw, h }, &d);
                    ry += h;
                }
                if let Some(t) = testid {
                    out.ops.push(Op::El { testid: t, key: String::new(), r: Rect { x: x0, y, w: rw, h: total }, text: String::new(), state: Vec::new() });
                }
            }
            Item::Buttons { testid, btns } => {
                let sizes: Vec<(f32, f32)> = btns.iter().map(|b| btn_size(text, b, &d)).collect();
                // wrapped into lines, each as tall as its tallest
                let mut lines_of: Vec<Vec<usize>> = vec![Vec::new()];
                let mut x = 0.0;
                for (i, (bw, _)) in sizes.iter().enumerate() {
                    if x > 0.0 && x + bw > w {
                        lines_of.push(Vec::new());
                        x = 0.0;
                    }
                    lines_of.last_mut().unwrap().push(i);
                    x += bw + 10.0;
                }
                let line_h: Vec<f32> = lines_of.iter().map(|l| l.iter().map(|i| sizes[*i].1).fold(0.0, f32::max)).collect();
                let total = line_h.iter().sum::<f32>() + 10.0 * (lines_of.len().saturating_sub(1)) as f32;
                let y = f.place(0.0, total, 8.0);
                let mut ly = y;
                for (l, row_h) in lines_of.iter().zip(&line_h) {
                    let mut x = x0;
                    for i in l {
                        put_btn(&mut out, &btns[*i], Rect { x, y: ly, w: sizes[*i].0, h: *row_h }, &d, 1.0);
                        x += sizes[*i].0 + 10.0;
                    }
                    ly += row_h + 10.0;
                }
                out.ops.push(Op::El { testid, key: String::new(), r: Rect { x: x0, y, w, h: total }, text: String::new(), state: Vec::new() });
            }
            Item::Head { title, button } => {
                // a flex row: the h3 keeps its margins inside it, the button centred at the right
                let h = 2.0 * H3 + H3 * lh();
                let y = f.place(0.0, h, 0.0);
                out.ops.push(Op::Text { s: title.clone(), st: ui::style(H3, 700, ui::FG), at: [x0, y + H3], align: Align::Left, clip: None });
                let (bw, bh) = btn_size(text, button, &d);
                put_btn(&mut out, button, Rect { x: x0 + w - bw, y: y + (h - bh) / 2.0, w: bw, h: bh }, &d, 1.0);
            }
            Item::Begin { testid, key, state } => {
                f.open.push((testid, key.clone(), state.clone(), None));
                f.anchor_for = Some(key.clone());
            }
            Item::Set(s) => crate::settings::kit::place(&mut out, &mut f, &mut cols, s, text, close_rect(m)),
            Item::End => {
                if let Some((testid, key, state, top)) = f.open.pop() {
                    let top = top.unwrap_or(f.y);
                    out.ops.push(Op::El { testid, key, r: Rect { x: x0, y: top, w, h: f.y - top }, text: String::new(), state });
                }
            }
        }
    }
    out.content_h = f.y + f.pending + PAD_TOP;
    // the ✕ over the content (drawn last)
    let c = close_rect(m);
    out.close = c;
    out.ops.push(Op::El { testid: close_id, key: String::new(), r: c, text: "\u{2715}".into(), state: Vec::new() });
    out.hits.push((c, PanelTap::Close));
    out
}

/// A row worked out: its title's lines, and where its pieces go across it.
struct RowPlan {
    pad: [f32; 2],
    rank_w: f32,
    /// A tabular figure's width at the rank's size.
    figure: f32,
    lead: f32,
    title_x: f32,
    title_lines: Vec<String>,
    title_w: f32,
    sub_x: f32,
    sub_lines: Vec<String>,
    /// Each button's label width.
    label_ws: Vec<f32>,
    btns: Vec<(f32, f32, f32)>,
}

fn title_style(d: &Dims) -> Style {
    ui::style(d.title, 600, ui::FG)
}
fn sub_style(r: &Row, d: &Dims) -> Style {
    if r.count {
        ui::style(19.0, 400, [1.0, 1.0, 1.0, 0.35])
    } else {
        ui::style(d.sub, 400, [1.0, 1.0, 1.0, 0.45])
    }
}

/// A tabular figure's width at `size`: the widest digit's.
pub fn figure_w(text: &mut Text, size: f32) -> f32 {
    let st = ui::style(size, 400, ui::FG);
    (0..10).map(|d| ui::width(text, &d.to_string(), &st)).fold(0.0, f32::max)
}

/// A row's height and plan, `w` wide (a flex row: the rank, the lead, the title, the sub pushed to
/// the right, then the buttons, each `gap` apart, a button 22 more).
fn row_plan(text: &mut Text, r: &Row, d: &Dims, w: f32, ranked: bool) -> (f32, RowPlan) {
    // a row that is a button has the browser's padding, 1 px and 6 px
    let pad = if r.tap.is_some() { [6.0, 1.0] } else { [0.0, 0.0] };
    let (left, right) = (pad[0], w - pad[0]);
    let mut x = left;
    let rank_w = if ranked { 1.4 * d.rank_font } else { 0.0 };
    if ranked {
        x += rank_w - 10.0 + d.gap;
    }
    let lead = match r.lead {
        Lead::Glyph(_) => d.glyph,
        Lead::Cover(_) => 56.0,
        Lead::None => 0.0,
    };
    if lead > 0.0 {
        x += lead + d.gap;
    }
    let mut rx = right;
    let mut btns = Vec::new();
    for b in r.right.iter().rev() {
        let (bw, bh) = btn_size(text, b, d);
        rx -= bw;
        btns.push((rx, bw, bh));
        rx -= 22.0 + d.gap;
    }
    btns.reverse();
    // the title and the sub share what is left, both shrinking (flex-shrink 1) to their longest
    // word when they do not fit, and wrapping
    let (tst, sst) = (title_style(d), sub_style(r, d));
    let bases = [ui::width(text, &r.title, &tst), if r.sub.is_empty() { 0.0 } else { ui::width(text, &r.sub, &sst) }];
    let mins = [longest_word(text, &r.title, &tst), longest_word(text, &r.sub, &sst)];
    let ws = shrink(&bases, &mins, (rx - x - d.gap).max(0.0));
    // a piece that did not shrink is one line (wrapping at its exact width split the last word
    // on float error); one that did wraps at its share
    let fit = |text: &mut Text, s: &str, st: &Style, w: f32, base: f32| if w + 0.5 >= base { vec![s.to_string()] } else { lines(text, s, st, w + 0.5) };
    let title_lines = fit(text, &r.title, &tst, ws[0], bases[0]);
    let sub_lines = if r.sub.is_empty() { Vec::new() } else { fit(text, &r.sub, &sst, ws[1], bases[1]) };
    let sub_x = rx - ws[1];
    let content = [lead, title_lines.len() as f32 * d.title * lh(), sub_lines.len() as f32 * sst.size * lh()].into_iter().chain(btns.iter().map(|b| b.2)).fold(0.0, f32::max);
    let h = (content + 2.0 * pad[1] + 1.0).max(d.row_min);
    let figure = if ranked { figure_w(text, d.rank_font) } else { 0.0 };
    let label_ws = r.right.iter().map(|b| ui::width(text, &b.label, &look(b, d).st)).collect();
    (h, RowPlan { pad, rank_w, figure, lead, title_x: x, title_lines, title_w: ws[0], sub_x, sub_lines, label_ws, btns })
}

/// A row at `r`: its pieces centred down its middle, its bottom border, its id and hits.
fn put_row(out: &mut Laid, row: &Row, p: RowPlan, r: Rect, d: &Dims) {
    let fade = if row.missing { 0.42 } else { 1.0 };
    let cy = r.y + p.pad[1] + (r.h - 2.0 * p.pad[1] - 1.0) / 2.0;
    if let Some(t) = &row.tap {
        out.hits.push((r, t.clone()));
    }
    let mut x = r.x + p.pad[0];
    if let Some(n) = row.rank {
        let st = ui::style(d.rank_font, 400, alpha([1.0, 1.0, 1.0, 0.45], fade));
        // right-aligned in its column, in figures of one width (tabular-nums): each digit
        // right-aligned in its own cell
        let digits: Vec<char> = n.to_string().chars().collect();
        for (i, c) in digits.iter().rev().enumerate() {
            out.ops.push(Op::Text { s: c.to_string(), st, at: [x + p.rank_w - i as f32 * p.figure, cy], align: Align::Right, clip: None });
        }
        x += p.rank_w - 10.0 + d.gap;
    }
    let lead = Rect { x, y: cy - p.lead / 2.0, w: p.lead, h: p.lead };
    match &row.lead {
        Lead::Glyph(g) => {
            out.ops.push(Op::Fill { r: lead, radius: p.lead / 2.0, colour: alpha([1.0, 1.0, 1.0, 0.08], fade) });
            out.ops.push(Op::Text { s: g.clone(), st: ui::style(d.glyph_font, 400, alpha(ui::FG, fade)), at: [lead.x + lead.w / 2.0, cy], align: Align::Centre, clip: None });
        }
        Lead::Cover(path) => {
            out.ops.push(Op::Fill { r: lead, radius: 4.0, colour: alpha(FAINT_BG, fade) });
            out.ops.push(Op::Cover { r: lead, path: path.clone(), fade });
        }
        Lead::None => {}
    }
    let tst = Style { colour: alpha(ui::FG, fade), ..title_style(d) };
    let n = p.title_lines.len() as f32;
    let clip = Rect { x: r.x + p.title_x, y: r.y, w: p.title_w.max(1.0) + 1.0, h: r.h };
    for (i, l) in p.title_lines.iter().enumerate() {
        out.ops.push(Op::Text { s: l.clone(), st: tst, at: [r.x + p.title_x, cy - n * d.title * lh() / 2.0 + i as f32 * d.title * lh()], align: Align::Left, clip: Some(clip) });
    }
    let st = sub_style(row, d);
    let st = Style { colour: alpha(st.colour, fade), ..st };
    let n = p.sub_lines.len() as f32;
    for (i, l) in p.sub_lines.iter().enumerate() {
        // each line at the right, as the web's text in a box pushed right (text-align start: the
        // box's left); a one-line sub ends at the box's right edge
        out.ops.push(Op::Text { s: l.clone(), st, at: [r.x + p.sub_x, cy - n * st.size * lh() / 2.0 + i as f32 * st.size * lh()], align: Align::Left, clip: None });
    }
    for ((b, (bx, bw, bh)), lw) in row.right.iter().zip(&p.btns).zip(&p.label_ws) {
        put_btn_lines(out, b, std::slice::from_ref(&b.label), Rect { x: r.x + bx, y: cy - bh / 2.0, w: *bw, h: *bh }, d, fade, Some(*lw));
    }
    out.ops.push(Op::Fill { r: Rect { x: r.x, y: r.bottom() - 1.0, w: r.w, h: 1.0 }, radius: 0.0, colour: alpha(ui::LINE, fade) });
    if let Some(t) = row.testid {
        let mut state = Vec::new();
        if row.missing {
            state.push(("missing", "true".to_string()));
        }
        out.ops.push(Op::El { testid: t, key: row.key.clone(), r, text: row.title.clone(), state });
    }
}

/// Where a cover is fetched for a 56 px box at this scale.
pub fn cover_job(path: &str, scale: f32) -> Job {
    let px = (56.0 * scale).round() as u32;
    Job { id: job_id(&format!("{path}#panel{px}")), path: path.to_string(), w: px, h: px }
}

/// The covers on screen, scrolled by `off`.
pub fn pictures(m: &Metrics, laid: &Laid, off: f32) -> Vec<Job> {
    laid.ops
        .iter()
        .filter_map(|o| match o {
            Op::Cover { r, path, .. } if r.bottom() - off > 0.0 && r.y - off < m.h => Some(cover_job(path, m.scale)),
            Op::Picture { r, pic, .. } if r.bottom() - off > 0.0 && r.y - off < m.h => Some(crate::settings::kit::pic_job(pic, m.scale)),
            _ => None,
        })
        .collect()
}

/// What a tap at (x, y) on screen does, the panel scrolled by `off`.
pub fn hit(laid: &Laid, off: f32, x: f32, y: f32) -> Option<PanelTap> {
    let y = y + off;
    laid.hits.iter().rev().find(|(r, _)| r.contains(x, y)).map(|(_, t)| match t {
        PanelTap::Field(id, _) => PanelTap::Field(*id, x),
        t => t.clone(),
    })
}

fn shifted(r: Rect, off: f32) -> Rect {
    Rect { y: r.y - off, ..r }
}

/// Draw the panel scrolled by `off`, as `testid`; its fields as they are, `focused` the one with
/// focus. With nothing drawn under it, its background is the clear colour.
#[allow(clippy::too_many_arguments)]
#[allow(clippy::too_many_arguments)]
pub fn draw(scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, m: &Metrics, laid: &Laid, off: f32, testid: &'static str, fields: &[(FieldId, &Field)], focused: Option<FieldId>, has: &dyn Fn(u64) -> bool, t: f64) {
    let full = Rect { x: 0.0, y: 0.0, w: m.w, h: m.h };
    if scene.quads().is_empty() {
        scene.clear = BG;
    } else {
        ui::fill(scene, full, 0.0, BG);
    }
    let shows = |r: &Rect| r.bottom() - off > 0.0 && r.y - off < m.h;
    // the shapes first, then the text, so the GPU switches texture as little as it can
    for o in &laid.ops {
        match o {
            Op::Fill { r, radius, colour } if shows(r) => ui::fill(scene, shifted(*r, off), *radius, *colour),
            Op::Pulse { r, radius, colour } if shows(r) => ui::fill(scene, shifted(*r, off), *radius, [colour[0], colour[1], colour[2], colour[3] * crate::settings::kit::pulse_alpha(t)]),
            Op::Border { r, radius, colour } if shows(r) => ui::border(scene, shifted(*r, off), *radius, *colour),
            Op::Border2 { r, radius, width, colour } if shows(r) => scene.push(Tex::White, Quad { stroke: *width, ..Quad::rounded(shifted(*r, off), *radius, *colour) }),
            Op::Picture { r, pic, uv, radius } if shows(r) => {
                let id = crate::settings::kit::pic_job(pic, m.scale).id;
                if has(id) {
                    scene.push(Tex::Image(id), Quad { radii: [*radius; 4], ..Quad::rect_uv(shifted(*r, off), *uv, [1.0; 4]) });
                }
            }
            Op::Quad { corners, colour } => {
                let c = corners.map(|p| [p[0], p[1] - off]);
                let (x0, x1) = (c.iter().map(|p| p[0]).fold(f32::MAX, f32::min), c.iter().map(|p| p[0]).fold(f32::MIN, f32::max));
                let (y0, y1) = (c.iter().map(|p| p[1]).fold(f32::MAX, f32::min), c.iter().map(|p| p[1]).fold(f32::MIN, f32::max));
                scene.push(Tex::White, Quad { corners: c, size: [x1 - x0, y1 - y0], ..Quad::rect(Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, *colour) });
            }
            // a line off the screen costs nothing (review C: a week's chart on every frame)
            Op::Stroke { pts, .. } if !pts.iter().any(|p| p[1] - off > -4.0 && p[1] - off < m.h + 4.0) => {}
            Op::Stroke { pts, width, colour, miter } => {
                let pts: Vec<[f32; 2]> = pts.iter().map(|p| [p[0], p[1] - off]).collect();
                if *miter {
                    ui::polyline_mitred(scene, &pts, *width, *colour);
                } else {
                    ui::polyline(scene, &pts, *width, *colour);
                }
            }
            Op::Cover { r, path, fade } if shows(r) => {
                let id = cover_job(path, m.scale).id;
                if has(id) {
                    scene.push(Tex::Image(id), Quad::rounded(shifted(*r, off), 4.0, [1.0, 1.0, 1.0, *fade]));
                }
            }
            _ => {}
        }
    }
    let track = scene.tracking();
    if track {
        let mut state = serde_json::Map::new();
        state.insert("scroll".into(), off.into());
        state.insert("height".into(), laid.content_h.into());
        scene.element(Element { testid, key: String::new(), rect: full, text: String::new(), state });
    }
    for o in &laid.ops {
        match o {
            Op::Text { s, st, at, align, clip } => {
                // a line is at most a few rows tall: cull by a generous box around its anchor
                let probe = Rect { x: at[0], y: at[1] - st.size * 2.0, w: 1.0, h: st.size * 4.0 };
                if !shows(&probe) {
                    continue;
                }
                let l = text.layout(s, st, None);
                let at = [at[0], at[1] - off];
                match align {
                    Align::Centre => text.draw_centred(scene, gpu.as_deref_mut(), &l, at, Rotate::None, None),
                    Align::Right => text.draw(scene, gpu.as_deref_mut(), &l, [at[0] - l.width, at[1] - l.height / 2.0], Rotate::None, None),
                    // the words set in a line box of the face's own height, as Chromium does
                    Align::Left => text.draw(scene, gpu.as_deref_mut(), &l, [at[0], at[1] - crate::text::normal_lift(st.size)], Rotate::None, clip.map(|c| shifted(c, off))),
                }
            }
            Op::VText { s, st, centre } => {
                let l = text.layout(s, st, None);
                text.draw_centred(scene, gpu.as_deref_mut(), &l, [centre[0], centre[1] - off], Rotate::Cw90, None);
            }
            Op::Field { id, r, pad, st, placeholder, testid } => {
                let Some(fd) = fields.iter().find(|f| f.0 == *id).map(|f| f.1) else { continue };
                let on = focused == Some(*id);
                let sr = shifted(*r, off);
                if shows(r) {
                    crate::field::draw_field(scene, text, gpu.as_deref_mut(), sr, *pad, fd, st, placeholder, on);
                    if on {
                        crate::field::focus_ring(scene, sr, 12.0);
                    }
                }
                if track {
                    let mut state = serde_json::Map::new();
                    state.insert("focused".into(), on.into());
                    // a password as its dots, here too (final review)
                    let seen = fd.shown().value;
                    state.insert("value".into(), seen.clone().into());
                    scene.element(Element { testid, key: String::new(), rect: sr, text: seen, state });
                }
            }
            Op::El { testid, key, r, text: t, state } if track => {
                let mut st = serde_json::Map::new();
                for (k, v) in state {
                    st.insert((*k).into(), match v.as_str() {
                        "true" => true.into(),
                        "false" => false.into(),
                        _ => v.clone().into(),
                    });
                }
                scene.element(Element { testid, key: key.clone(), rect: shifted(*r, off), text: t.clone(), state: st });
            }
            _ => {}
        }
    }
    // the ✕ last, over the h2 (it is absolute on the web)
    let c = shifted(laid.close, off);
    if c.bottom() > 0.0 {
        ui::fill(scene, c, CLOSE / 2.0, [1.0, 1.0, 1.0, 0.08]);
        ui::centred(scene, text, gpu, "\u{2715}", &ui::style(26.0, 400, ui::FG), c.x + c.w / 2.0, c.y + c.h / 2.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;

    fn edge() -> Metrics {
        metrics(2560.0, 720.0, 1.0, "auto")
    }

    #[test]
    fn a_password_reaches_the_test_port_as_dots() {
        let id = FieldId::Settings(crate::settings::SetField::SharePassword);
        let mut fd = crate::field::Field::password();
        fd.insert("s3cret");
        let mut l = Laid::default();
        let r = Rect { x: 10.0, y: 10.0, w: 300.0, h: 56.0 };
        l.ops.push(Op::Field { id, r, pad: 19.0, st: ui::style(19.0, 400, ui::FG), placeholder: "", testid: "share-password" });
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut Text::new(1.0), None, &edge(), &l, 0.0, "settings", &[(id, &fd)], None, &|_| false, 0.0);
        let e = s.elements().iter().find(|e| e.testid == "share-password").unwrap();
        assert!(!e.text.contains("s3cret") && e.text.chars().count() == 6, "{:?}", e.text);
    }

    fn laid(items: &[Item], d: Density) -> Laid {
        layout(&edge(), items, d, &mut Text::new(1.0), "playlists-close")
    }

    fn el<'a>(l: &'a Laid, id: &str) -> Vec<(&'a Rect, &'a str)> {
        l.ops.iter().filter_map(|o| match o {
            Op::El { testid, r, key, .. } if *testid == id => Some((r, key.as_str())),
            _ => None,
        }).collect()
    }

    fn fills_at(l: &Laid, r: Rect) -> Vec<(f32, [f32; 4])> {
        l.ops.iter().filter_map(|o| match o {
            Op::Fill { r: f, radius, colour } if *f == r => Some((*radius, *colour)),
            _ => None,
        }).collect()
    }

    fn one_row(d: Density, tap: bool) -> Laid {
        let mut r = Row::new("♫", "Road trip", "12");
        r.count = true;
        r.key = "7".into();
        r.testid = Some("playlist-entry");
        if tap {
            r.tap = Some(PanelTap::OpenList(7));
        }
        laid(&[Item::H2 { text: "Playlists".into(), testid: None }, Item::Rows { testid: None, rows: vec![r], ranked: false }], d)
    }

    #[test]
    fn a_row_lays_out_as_the_web_s_sheet_row() {
        // .playlists h2 34 px with 6 below; .rows 18 above; a row at least 84 tall (72 for the
        // directory), a 56 (46) glyph circle at .08, 22 (18) apart; a bottom border of 1 px --line
        for (d, min_h, glyph, gap) in [(Density::Normal, 84.0, 56.0, 22.0), (Density::Directory, 72.0, 46.0, 18.0)] {
            let l = one_row(d, false);
            let (r, key) = el(&l, "playlist-entry")[0];
            assert_eq!(key, "7");
            let top = PAD_TOP + 34.0 * lh() + 18.0; // h2's 6 below collapses into the rows' 18
            assert_eq!((r.x, r.y, r.h), (PAD_X, top, min_h), "{d:?}");
            assert_eq!(r.w, (2560.0 - 2.0 * PAD_X).min(1100.0), "at most 1100 wide");
            let g = Rect { x: PAD_X, y: top + (min_h - 1.0 - glyph) / 2.0, w: glyph, h: glyph };
            assert_eq!(fills_at(&l, g), vec![(glyph / 2.0, [1.0, 1.0, 1.0, 0.08])], "{d:?}");
            let line = Rect { x: PAD_X, y: top + min_h - 1.0, w: r.w, h: 1.0 };
            assert_eq!(fills_at(&l, line), vec![(0.0, ui::LINE)]);
            // the title at 600 one gap after the glyph; the count right-aligned at .35, 19 px
            let title = l.ops.iter().find_map(|o| match o { Op::Text { s, st, at, .. } if s == "Road trip" => Some((*st, *at)), _ => None }).unwrap();
            assert_eq!(title.0.weight, 600);
            assert_eq!(title.0.size, dims(d).title);
            assert_eq!(title.1[0], PAD_X + glyph + gap);
            let count = l.ops.iter().find_map(|o| match o { Op::Text { s, st, at, .. } if s == "12" => Some((*st, *at)), _ => None }).unwrap();
            assert_eq!((count.0.size, count.0.colour[3]), (19.0, 0.35));
            let cw = ui::width(&mut Text::new(1.0), "12", &count.0);
            assert!((count.1[0] + cw - r.right()).abs() < 0.01, "the count at the row's right");
        }
        // a row that is a button: the browser's padding (1 px, 6 px), and the whole row taps
        let l = one_row(Density::Normal, true);
        let r = *el(&l, "playlist-entry")[0].0;
        let g = Rect { x: PAD_X + 6.0, y: r.y + 1.0 + (84.0 - 2.0 - 1.0 - 56.0) / 2.0, w: 56.0, h: 56.0 };
        assert_eq!(fills_at(&l, g).len(), 1);
        assert_eq!(hit(&l, 0.0, r.x + 300.0, r.y + 40.0), Some(PanelTap::OpenList(7)));
        assert_eq!(hit(&one_row(Density::Normal, false), 0.0, r.x + 300.0, r.y + 40.0), None);
    }

    #[test]
    fn the_close_sits_in_the_corner_and_scrolls_with_the_panel() {
        let l = one_row(Density::Normal, true);
        let c = close_rect(&edge());
        assert_eq!(c, Rect { x: 2560.0 - 30.0 - 58.0, y: 26.0, w: 58.0, h: 58.0 });
        assert_eq!(el(&l, "playlists-close")[0].0, &c);
        assert_eq!(hit(&l, 0.0, c.x + 29.0, c.y + 29.0), Some(PanelTap::Close));
        assert_eq!(hit(&l, 100.0, c.x + 29.0, c.y + 29.0), None, "scrolled away with the content");
    }

    #[test]
    fn a_row_s_buttons_sit_at_its_right_and_a_missing_row_is_faint() {
        let mut r = Row::new("📻", "BBC Radio 6 Music", "Alternative · GB");
        r.right = vec![Btn::new("▶", PanelTap::Play(4), "radio-play", BtnStyle::Pill).key("4"), Btn::new("−", PanelTap::Forget(4), "radio-forget", BtnStyle::Remove).key("4")];
        r.missing = true;
        let l = laid(&[Item::Rows { testid: Some("radio-kept"), rows: vec![r], ranked: false }], Density::Directory);
        let row = *el(&l, "radio-kept")[0].0;
        let (minus, _) = el(&l, "radio-forget")[0];
        assert_eq!((minus.w, minus.h), (56.0, 56.0), ".row-remove is 56 round");
        assert!((minus.right() - row.right()).abs() < 0.01);
        let (play, key) = el(&l, "radio-play")[0];
        assert_eq!(key, "4");
        assert_eq!(play.h, 46.0, "a directory pill is at least 46 tall");
        assert!((minus.x - play.right() - (22.0 + 18.0)).abs() < 0.01, "margin-left 22 and the gap");
        assert_eq!(hit(&l, 0.0, play.x + 5.0, play.y + 5.0), Some(PanelTap::Play(4)));
        // .missing: the row at .42
        let glyph = l.ops.iter().find_map(|o| match o { Op::Fill { colour, radius, .. } if *radius == 23.0 => Some(*colour), _ => None }).unwrap();
        assert!((glyph[3] - 0.08 * 0.42).abs() < 1e-6);
        // a disabled button takes no tap
        let mut k = Row::new("📻", "X", "");
        k.right = vec![Btn::new("Kept", PanelTap::Keep { station_ref: "r".into(), name: "X".into() }, "radio-keep", BtnStyle::Pill).disabled(true)];
        let l = laid(&[Item::Rows { testid: None, rows: vec![k], ranked: false }], Density::Directory);
        let (b, _) = el(&l, "radio-keep")[0];
        assert_eq!(hit(&l, 0.0, b.x + 5.0, b.y + 5.0), None);
    }

    #[test]
    fn margins_collapse_down_the_flow() {
        // h3 (18.72 margins), then .empty (22 above): 22 between them, not 40.72
        let l = laid(&[Item::H2 { text: "Radio".into(), testid: None }, Item::H3("On the shelf".into()), Item::Empty { text: "No stations yet.".into(), testid: Some("radio-empty") }], Density::Directory);
        let h3_top = PAD_TOP + 34.0 * lh() + H3; // h2's 6 below, h3's 18.72 above
        let e = el(&l, "radio-empty")[0].0;
        assert!((e.y - (h3_top + H3 * lh() + 22.0)).abs() < 0.01, "{}", e.y);
        assert!((l.content_h - (e.bottom() + PAD_TOP)).abs() < 0.01);
    }

    #[test]
    fn with_nothing_under_it_the_background_is_the_clear_colour() {
        let l = one_row(Density::Normal, true);
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        draw(&mut s, &mut Text::new(1.0), None, &edge(), &l, 0.0, "playlists", &[], None, &|_| false, 0.0);
        assert_eq!(s.clear, BG);
        assert!(s.quads().iter().all(|q| q.size != [2560.0, 720.0]));
        let ids: Vec<&str> = s.elements().iter().map(|e| e.testid).collect();
        assert!(ids.contains(&"playlists") && ids.contains(&"playlists-close") && ids.contains(&"playlist-entry"));
    }

    #[test]
    fn a_missing_row_fades_its_cover_and_its_line_too() {
        // review A: .sheet-row.missing { opacity: .42 } takes the img and the border with it
        let mut r = Row::new("", "Gone", "Album \u{b7} 3 tracks");
        r.lead = Lead::Cover("/api/art/cover/x/small.jpg?v=0".into());
        r.missing = true;
        let l = laid(&[Item::Rows { testid: None, rows: vec![r], ranked: false }], Density::Normal);
        let fade = l.ops.iter().find_map(|o| if let Op::Cover { fade, .. } = o { Some(*fade) } else { None }).unwrap();
        assert_eq!(fade, 0.42);
        let line = l.ops.iter().find_map(|o| match o { Op::Fill { r, colour, .. } if r.h == 1.0 => Some(*colour), _ => None }).unwrap();
        assert!((line[3] - ui::LINE[3] * 0.42).abs() < 1e-6);
    }

    #[test]
    fn the_close_is_drawn_over_a_long_heading() {
        // review A: the absolute ✕ paints over the in-flow h2 on the web
        let l = laid(&[Item::H2 { text: "Road trip ".repeat(40), testid: None }], Density::Normal);
        let mut s = Scene::new([0.0; 4]);
        let mut t = Text::new(1.0);
        draw(&mut s, &mut t, None, &edge(), &l, 0.0, "playlists", &[], None, &|_| false, 0.0);
        let c = close_rect(&edge());
        let last = s.quads().last().unwrap();
        let (x, y) = (last.corners[0][0], last.corners[0][1]);
        assert!(c.contains(x + 1.0, y + 1.0), "the last thing drawn is the ✕'s");
    }

    #[test]
    fn a_long_sub_and_a_long_title_share_the_row() {
        // review A: the sub never shrank, so a long one ran over the title (flex-shrink 1 for both)
        let mut r = Row::new("\u{266b}", &"Symphony No. 9 in D minor ".repeat(4), &"Berliner Philharmoniker, Herbert von Karajan ".repeat(3));
        r.right = vec![Btn::new("\u{2715}", PanelTap::Close, "playlist-item-remove", BtnStyle::Remove)];
        let l = laid(&[Item::Rows { testid: Some("rows"), rows: vec![r], ranked: false }], Density::Normal);
        let texts: Vec<(String, [f32; 2], Style)> = l.ops.iter().filter_map(|o| if let Op::Text { s, at, st, .. } = o { Some((s.clone(), *at, *st)) } else { None }).collect();
        let mut t = Text::new(1.0);
        let title_right = texts.iter().filter(|x| x.2.size == 24.0).map(|x| x.1[0] + ui::width(&mut t, &x.0, &x.2)).fold(0.0, f32::max);
        let sub_left = texts.iter().filter(|x| x.2.size == 19.0).map(|x| x.1[0]).fold(f32::MAX, f32::min);
        assert!(title_right <= sub_left - 22.0 + 0.5, "{title_right} {sub_left}");
        assert!(texts.iter().filter(|x| x.2.size == 19.0).count() >= 2, "the sub wraps");
        let row = *el(&l, "rows")[0].0;
        // holds every line: past its 84 minimum where the face needs it (Helvetica on a Mac), within
        // it where the face is shorter (Liberation Sans, the Pi's and CI's)
        let bottom = texts.iter().map(|x| x.1[1] + x.2.size * lh()).fold(0.0, f32::max);
        assert!(bottom <= row.y + row.h + 0.5, "the row holds them: {bottom} > {}", row.y + row.h);
        let (minus, _) = el(&l, "playlist-item-remove")[0];
        assert!(texts.iter().filter(|x| x.2.size == 19.0).all(|x| x.1[0] + ui::width(&mut t, &x.0, &x.2) <= minus.x - 22.0 - 22.0 + 0.5));
    }

    #[test]
    fn action_buttons_shrink_and_wrap_rather_than_leave_the_panel() {
        // review A: a long name made Delete “…” run off the panel, Cancel with it
        let name = "A very long playlist name ".repeat(14);
        let b = vec![
            Btn::new("Rename", PanelTap::Rename, "playlist-rename", BtnStyle::Action),
            Btn::new(&format!("Delete \u{201c}{name}\u{201d}"), PanelTap::DeleteConfirm, "playlist-delete-confirm", BtnStyle::Danger),
            Btn::new("Cancel", PanelTap::DeleteCancel, "playlist-delete-cancel", BtnStyle::Action),
        ];
        let l = laid(&[Item::Actions(b)], Density::Normal);
        let cancel = el(&l, "playlist-delete-cancel")[0].0;
        assert!(cancel.right() <= 2560.0 - PAD_X + 0.5, "{}", cancel.right());
        let danger = *el(&l, "playlist-delete-confirm")[0].0;
        let lines: Vec<f32> = l.ops.iter().filter_map(|o| match o { Op::Text { st, at, .. } if st.colour == crate::views::ERROR => Some(at[0]), _ => None }).collect();
        assert!(lines.len() >= 2, "its label wraps inside it");
        assert!(lines.iter().all(|x| (x - (danger.x + danger.w / 2.0)).abs() < 0.01), "each line centred in it");
        assert_eq!(el(&l, "playlist-rename")[0].0.w, ui::width(&mut Text::new(1.0), "Rename", &ui::style(20.0, 400, ui::FG)) + 54.0, "short ones keep their width");
    }

    #[test]
    fn each_item_has_the_web_s_numbers() {
        // review A/B: the values from theme.css, as literals
        let mut t = Text::new(1.0);
        let back = Btn::new("\u{2039} Playlists", PanelTap::Back, "playlist-back", BtnStyle::Back);
        let save = Btn::new("Save", PanelTap::Go(FieldId::PlaylistRename), "playlist-rename-save", BtnStyle::Save);
        let acts = vec![Btn::new("Rename", PanelTap::Rename, "playlist-rename", BtnStyle::Action), Btn::new("Delete \u{201c}x\u{201d}", PanelTap::DeleteConfirm, "danger", BtnStyle::Danger)];
        let l = laid(&[Item::Back(back), Item::Field { id: FieldId::PlaylistRename, testid: "playlist-rename-name", placeholder: "", button: save, form: Form::Rename }, Item::Actions(acts), Item::Error { text: "e".into(), testid: Some("err") }, Item::Empty { text: "x".into(), testid: Some("empty") }], Density::Normal);
        let b = *el(&l, "playlist-back")[0].0;
        assert_eq!((b.y, b.h), (PAD_TOP, 20.0 * lh() + 14.0), "‹ Playlists: 20 px with 14 below");
        let f = l.field(FieldId::PlaylistRename).unwrap();
        assert_eq!((f.0.y, f.0.h, f.1, f.2.size), (b.bottom() + 20.0, 24.0 * lh() + 36.0 + 2.0, 22.0, 24.0), "the form: padding 20 0; input 24 px, 18 22");
        let sv = *el(&l, "playlist-rename-save")[0].0;
        assert_eq!((sv.x - f.0.right(), sv.w), (16.0, ui::width(&mut t, "Save", &ui::style(22.0, 700, ui::FG)) + 60.0));
        assert!(l.ops.iter().any(|o| matches!(o, Op::Fill { r, colour, radius } if *r == sv && *colour == [1.0; 4] && *radius == 12.0)), "Save on white");
        let rn = *el(&l, "playlist-rename")[0].0;
        assert_eq!((rn.y, rn.h), (f.0.bottom() + 20.0 + 16.0, 60.0), ".playlist-actions: 16 above, at least 60");
        let dg = *el(&l, "danger")[0].0;
        assert_eq!(dg.x - rn.right(), 14.0);
        assert!(l.ops.iter().any(|o| matches!(o, Op::Border { r, colour, .. } if *r == dg && *colour == crate::views::ERROR)), ".danger's border");
        let e = *el(&l, "err")[0].0;
        assert_eq!(e.y, rn.bottom() + 16.0);
        let em = *el(&l, "empty")[0].0;
        assert_eq!((em.y, em.w), (e.bottom() + 22.0, 700.0));
        // the directory's search row: 50 tall, 18 below; its button 16 px padded 22; the head's
        // h3 inside it with its button 44 tall; an h4 26 above and 8 below
        let go = Btn::new("Search", PanelTap::Go(FieldId::RadioSearch), "go", BtnStyle::Go);
        let head = Btn::new("Top 10s", PanelTap::ShowCharts, "head", BtnStyle::Head);
        let l = laid(&[Item::Field { id: FieldId::RadioSearch, testid: "f", placeholder: "p", button: go, form: Form::Search }, Item::Head { title: "Results".into(), button: head }, Item::H4("Comedy".into()), Item::Empty { text: "e".into(), testid: Some("e") }], Density::Directory);
        let f = l.field(FieldId::RadioSearch).unwrap();
        assert_eq!((f.0.y, f.0.h, f.1, f.2.size), (PAD_TOP, 50.0, 18.0, 17.0));
        let g = *el(&l, "go")[0].0;
        assert_eq!((g.x - f.0.right(), g.w, g.h), (12.0, ui::width(&mut t, "Search", &ui::style(16.0, 400, ui::FG)) + 46.0, 50.0));
        let h = *el(&l, "head")[0].0;
        let head_top = f.0.bottom() + 18.0;
        assert_eq!((h.h, h.y), (44.0, head_top + (2.0 * H3 + H3 * lh() - 44.0) / 2.0));
        let h4 = l.ops.iter().find_map(|o| match o { Op::Text { s, at, st, .. } if s == "Comedy" => Some((*at, *st)), _ => None }).unwrap();
        assert!((h4.0[1] - (head_top + 2.0 * H3 + H3 * lh() + 26.0)).abs() < 0.01);
        assert_eq!((h4.1.size, h4.1.weight, h4.1.uppercase, h4.1.letter_spacing_em), (15.0, 700, true, 0.12));
        assert!((el(&l, "e")[0].0.y - (h4.0[1] + 15.0 * lh() + 22.0)).abs() < 0.01, "the h4's 8 below collapses into the empty line's 22");
    }

    #[test]
    fn a_title_and_sub_that_fit_stay_on_one_line() {
        // review C: the shrink fix wrapped at the exact width, and float error split the last word
        for (title, sub) in [("The Rest Is History", "Goalhanger"), ("Symphony No. 9 in D minor", "Road trip"), ("A Love Supreme", "BBC Radio 4"), ("Sunday morning", "Sunday morning")] {
            for d in [Density::Normal, Density::Directory] {
                let l = laid(&[Item::Rows { testid: None, rows: vec![Row::new("x", title, sub)], ranked: false }], d);
                let lines: Vec<&str> = l.ops.iter().filter_map(|o| if let Op::Text { s, .. } = o { Some(s.as_str()) } else { None }).collect();
                assert!(lines.contains(&title) && lines.contains(&sub), "{lines:?}");
            }
        }
    }

    #[test]
    fn ranks_are_set_in_figures_of_one_width() {
        // review C: .rows.ranked ::before is tabular-nums: every digit in a cell as wide as the widest
        let mut rows = Vec::new();
        for n in 1..=10 {
            rows.push(Row { rank: Some(n), ..Row::new("x", "t", "") });
        }
        let l = laid(&[Item::Rows { testid: None, rows, ranked: true }], Density::Directory);
        let digits: Vec<(String, f32)> = l.ops.iter().filter_map(|o| match o { Op::Text { s, at, align: Align::Right, .. } => Some((s.clone(), at[0])), _ => None }).collect();
        // one op per digit, right edges on a fixed grid from the column's right
        let right = PAD_X + 1.4 * 17.0;
        let one = digits.iter().find(|d| d.0 == "1").unwrap().1;
        assert!((one - right).abs() < 0.01);
        // 10: its 0 at the column's right, its 1 one figure to the left
        let (zero, one_of_ten) = (digits.iter().rev().find(|d| d.0 == "0").unwrap().1, digits.iter().rev().find(|d| d.0 == "1").unwrap().1);
        assert!((zero - right).abs() < 0.01 && (zero - one_of_ten - figure_w(&mut Text::new(1.0), 17.0)).abs() < 0.01, "{zero} {one_of_ten}");
    }

    #[test]
    fn a_wide_label_in_a_round_button_starts_at_its_padding() {
        // final review: Chromium start-aligns overflowing content at the button's 6 px padding
        let mut r = Row::new("x", "Planet Money", "NPR");
        r.right = vec![Btn::new("Unsubscribe?", PanelTap::UnsubscribeConfirm(1), "c", BtnStyle::Remove)];
        let l = laid(&[Item::Rows { testid: None, rows: vec![r], ranked: false }], Density::Directory);
        let b = *el(&l, "c")[0].0;
        let t = l.ops.iter().find_map(|o| match o { Op::Text { s, at, align, .. } if s == "Unsubscribe?" => Some((*at, *align)), _ => None }).unwrap();
        assert_eq!((t.0[0], t.1), (b.x + 6.0, Align::Left));
        // a glyph that fits stays centred
        let mut r = Row::new("x", "Planet Money", "NPR");
        r.right = vec![Btn::new("\u{2212}", PanelTap::Unsubscribe(1), "m", BtnStyle::Remove)];
        let l = laid(&[Item::Rows { testid: None, rows: vec![r], ranked: false }], Density::Directory);
        assert!(l.ops.iter().any(|o| matches!(o, Op::Text { s, align: Align::Centre, .. } if s == "\u{2212}")));
    }
}
