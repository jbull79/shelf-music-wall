//! Settings' own pieces for the panels' kit (theme.css .settings, .settings-group, .health-toggle,
//! .theme-grid/.theme-card, .settings-note, .settings-sub, .settings-corner): laid out down the page
//! in the kit's flow, margins collapsing as the browser's do.

use super::SetTap;
use crate::geom::Rect;
use crate::panels::kit::{Align, Flow, Laid, Op};
use crate::panels::PanelTap;
use crate::text::{Style, Text};
use crate::ui;

/// "normal" line height: the face's own (CSS line-height: normal).
fn lh() -> f32 {
    crate::text::normal_lh()
}

/// --accent.
const ACCENT: [f32; 4] = ui::ACCENT;
/// A row's range track (Ctl::Range).
const RANGE_W: f32 = 320.0;
const FAINT: [f32; 4] = [1.0, 1.0, 1.0, 0.05];
/// --dim.
const DIM: [f32; 4] = ui::DIM;

/// A colour from its hex, at `a`.
fn c(rgb: u32, a: f32) -> [f32; 4] {
    [((rgb >> 16) & 255) as f32 / 255.0, ((rgb >> 8) & 255) as f32 / 255.0, (rgb & 255) as f32 / 255.0, a]
}

/// A ChoiceGrid card (Settings.tsx ChoiceGrid, .theme-card).
#[derive(Clone, Debug, PartialEq)]
pub struct Card {
    pub name: String,
    pub desc: String,
    pub testid: &'static str,
    pub active: bool,
    pub tap: SetTap,
    pub extra: CardExtra,
    /// Off: it says so, and takes no tap.
    pub disabled: bool,
}

/// What a card shows under its words.
#[derive(Clone, Debug, PartialEq)]
pub enum CardExtra {
    None,
    /// Spine pictures, 120 tall, 4 apart (.theme-card .preview).
    Previews(Vec<String>),
    /// The board's swatch (ruling 5): the shelf's own wood and shade, 26 tall.
    Board(String),
    /// A bookend between two spines (ruling 5): the shelf's own face, 92 tall.
    Bookend(String),
}

/// A picture on the page, made into a job at the screen's scale.
#[derive(Clone, Debug, PartialEq)]
pub enum Pic {
    /// A small spine picture (its path), drawn `h` tall.
    Spine(String),
    /// A board's wood (its material).
    Board(String),
}

/// A small spine picture's size (the server's SPINE_SIZES small: 46×520).
const SPINE_W: f32 = 46.0;
const SPINE_H: f32 = 520.0;
/// The preview's height.
const PREVIEW_H: f32 = 120.0;

/// The job for a page's picture at `scale`.
pub fn pic_job(p: &Pic, scale: f32) -> crate::art::Job {
    match p {
        Pic::Spine(path) => {
            let (w, h) = ((PREVIEW_H * SPINE_W / SPINE_H * scale).round() as u32, (PREVIEW_H * scale).round() as u32);
            crate::art::Job { id: crate::art::job_id(&format!("{path}#preview{h}")), path: path.clone(), w, h }
        }
        // the shelf's own board job (app.rs board_job): the same picture
        // its own id, not the shelf's board's: the swatch's going never takes the shelf's wood
        // (review A)
        Pic::Board(m) => {
            let path = format!("board:{}", crate::paint::board_wood(m).unwrap_or("oak"));
            crate::art::Job { id: crate::art::job_id(&format!("{path}#swatch")), path, w: 0, h: 0 }
        }
    }
}

/// A wood's picture size (assets/boards).
fn wood_size(m: &str) -> [f32; 2] {
    match crate::paint::board_wood(m) {
        Some("pine") => [1024.0, 512.0],
        _ => [1024.0, 1024.0],
    }
}

/// Which corner button.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CornerKind {
    Restart,
    Power,
}

/// A corner button (.settings-power): its icon, or its armed words.
#[derive(Clone, Debug, PartialEq)]
pub struct CornerBtn {
    pub kind: CornerKind,
    pub armed: bool,
    pub tap: SetTap,
}

impl CornerKind {
    pub fn testid(self) -> &'static str {
        match self {
            CornerKind::Restart => "settings-restart",
            CornerKind::Power => "settings-power",
        }
    }
    /// Its armed text (Settings.tsx ArmedButton armedText).
    pub fn armed_text(self) -> &'static str {
        match self {
            CornerKind::Restart => "Restart?",
            CornerKind::Power => "Power off?",
        }
    }
}

/// Settings' items, in the kit's flow.
#[derive(Clone, Debug, PartialEq)]
pub enum SetItem {
    /// The build line under the h1 (.settings-build); none drawn without one.
    Build(Option<String>),
    /// A group's section and title (.settings-group, .settings-group-title).
    Group { title: &'static str, testid: &'static str, first: bool },
    GroupEnd,
    /// A fold's toggle row (.health-toggle), and its body's start when open (.health-body).
    Fold { testid: &'static str, toggle: &'static str, title: String, open: bool, pip: Option<[f32; 4]>, tap: SetTap },
    /// The end of a fold (its body's, when open).
    FoldEnd { open: bool },
    /// A row of cards (.theme-grid).
    Cards(Vec<Card>),
    /// Cards inside a list row, which takes `.relink-row button` over `.theme-card`: 1 px
    /// outline, radius 12, padding 0 22, at least 56 tall.
    RowCards(Vec<Card>),
    /// Cards that share their line (.rip-actions: flex 1 1 240px, 14 apart).
    GrowCards(Vec<Card>),
    /// Hold what follows to `Some(px)` wide (a max-width block), until `None`.
    Cap(Option<f32>),
    /// A plain .sheet-row (Hidden): 24 px title and artist 22 apart, a classless button, at
    /// least 84 tall, a hairline under it.
    SheetRow { testid: &'static str, key: String, title: String, sub: String, btn: Act },
    /// A quiet aside (.settings-note).
    Note { text: String, testid: Option<&'static str> },
    /// A small heading (.settings-sub, which .settings h3 outranks: 15 px, uppercase, at .4);
    /// `first` in its fold, no margin above.
    Sub { text: String, first: bool },
    /// The spine width's slider (.spine-width): its value, the readout under it.
    Slider { testid: &'static str, value: f32, readout: String },
    /// A Dev-style row (.dev-row): a label (and hint) in a 300 px column, controls beside it.
    Row { testid: Option<&'static str>, label: String, hint: Option<String>, ctls: Vec<Ctl> },
    /// A paragraph in one of the page's quiet styles.
    Para { text: String, testid: Option<&'static str>, look: ParaLook },
    /// A .repair-button.
    Button { label: String, testid: &'static str, disabled: bool, tap: SetTap },
    /// A block's bottom margin (.repair's 28) that the next margin collapses with.
    Gap(f32),
    /// A list row (.relink-row): a lead (a state dot), its words, a fainter score pushed right,
    /// its buttons; 76 tall at least, a hairline under it.
    /// A merge row (.merge-row) wraps its buttons onto a line of their own when they do not fit,
    /// and leaves its hairline to a Rule after what it holds (its hint, its pieces).
    Line { testid: Option<&'static str>, key: String, lead: Lead, title: String, sub: Option<String>, now: Option<String>, score: Option<(String, Option<&'static str>)>, btns: Vec<Act>, merge: Merge },
    /// A row's hairline, under what it holds.
    Rule,
    /// One piece of a merge (.merge-piece): its sleeve, its head, its tracks.
    Piece { cover: String, artist: String, rest: String, tracks: Vec<PieceTrack> },
    /// A row of buttons (.share-actions, gap 12), `top` and `bottom` its margins.
    Acts { btns: Vec<Act>, top: f32, bottom: f32 },
    /// A share form's input (.share-form input: 56 tall, 19 px, 12 below, at most 640 wide).
    Input { id: crate::panels::FieldId, placeholder: &'static str, testid: &'static str },
    /// A field and its buttons in a row (.new-playlist-form: 24 px input, white buttons), `pad`
    /// above and below it, and a note after the buttons (a .relink-note in the row).
    Form { id: crate::panels::FieldId, placeholder: &'static str, testid: &'static str, btns: Vec<Act>, pad: [f32; 2], note: Option<String> },
    /// A check box and its label (.share-login).
    Check { testid: &'static str, label: String, on: bool, tap: SetTap },
    /// A form's heading (.share-form h4: 22 px, 8 below).
    Heading(String),
    /// A plain h4 (Chromium's own: 16 px bold, 1.33em above and below).
    H4(String),
    /// Move the page's left edge in (and back out): an indented block.
    Indent(f32),
    /// The corner's buttons, left of the ✕ (.settings-corner).
    Corner(Vec<CornerBtn>),
    /// A QR code of `url`, `size` px square, dark modules on white (ruling 10).
    Qr { url: String, size: f32 },
    /// The pairing code's line (.pairing-code): its words, then the code at 1.6em, .08em apart.
    Code { lead: String, code: String },
    /// The paired devices (.device-list, a plain list): each name and its Remove (keyed by id).
    Devices(Vec<(String, Act)>),
    /// A list of Bluetooth speakers (.bt-list).
    BtList(Vec<BtRow>),
    /// A health chart (.trend).
    Chart(Box<super::health::chart::Chart>),
    /// The history windows (.trend-windows: 6 apart, 18 below).
    Windows(Vec<Act>),
    /// The health facts (.health-facts): each term, its value, and whether it is bad.
    Facts(Vec<(String, String, bool)>),
    /// The log's head (.logs-head): how many lines, and Refresh at the right.
    LogsHead { note: String, refresh: Act },
    /// A log line (.log-row): its level, time and message (monospace, wrapped, shown whole).
    LogRow { level: String, when: String, message: String, first: bool },
}

/// Whether a list row is a merge row (.merge-row), and whether more of it follows its line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Merge {
    No,
    /// A merge row with nothing under its line.
    Alone,
    /// A merge row with its File under, hint or pieces under its line (18 apart).
    Holds,
}

/// A Bluetooth speaker's row (.bt-row): its name and state, its buttons, its codec line.
#[derive(Clone, Debug, PartialEq)]
pub struct BtRow {
    pub testid: &'static str,
    pub key: String,
    pub name: String,
    /// " · Connected" / " · Not connected", at .7.
    pub state: Option<String>,
    pub btns: Vec<Act>,
    pub codecs: Option<Codecs>,
}

/// A connected speaker's codec line (.bt-codecs), under its buttons.
#[derive(Clone, Debug, PartialEq)]
pub enum Codecs {
    /// "No codec to choose".
    Nothing,
    /// A tick box per codec; `other` when the active one is not offered.
    Boxes { testid: &'static str, boxes: Vec<CodecBox>, other: bool },
}

/// A codec's tick box (.bt-codec), "(default)" after it when it is the default in use.
#[derive(Clone, Debug, PartialEq)]
pub struct CodecBox {
    pub label: &'static str,
    pub testid: &'static str,
    pub on: bool,
    pub default: bool,
    pub disabled: bool,
    pub tap: SetTap,
}

/// A control in a Dev-style row (.dev-choices).
#[derive(Clone, Debug, PartialEq)]
pub enum Ctl {
    /// A pill button, lit when `active`.
    Pill { label: String, testid: Option<&'static str>, active: bool, tap: SetTap },
    /// A `<select>` (ruling 2): its current label and value, every option's label (it is as
    /// wide as the widest), and the picker it opens.
    Picker { label: String, value: String, widest: Vec<String>, testid: Option<&'static str>, key: String, tap: SetTap },
    /// A plain word ("to").
    Word(String),
    /// A text field (.dev-input, 180 wide).
    Field { id: crate::panels::FieldId, placeholder: &'static str, testid: &'static str },
    /// A range (a Sonos's bass or treble): its track and thumb at `value` of `min..max`, the
    /// readout after it; a press holds the finger as the spine width's does.
    Range { testid: &'static str, value: f32, min: f32, max: f32, readout: String, slider: super::Slider },
}

/// What starts a list row.
#[derive(Clone, Debug, PartialEq)]
pub enum Lead {
    None,
    /// A state dot (.storage-dot).
    Dot([f32; 4]),
    /// A state dot that pulses (.storage-dot.reconnecting: rescan-pulse).
    Pulse([f32; 4]),
    /// A 56 px cover (.art-thumb), or its empty box; tapped, it does `tap` (with its test id).
    Thumb { path: Option<String>, tap: Option<(SetTap, &'static str)> },
    /// A tick box (the library check's, `lc-tick`): the 22 px check box Settings draws elsewhere.
    Tick { on: bool, tap: SetTap },
}

/// A track of a merge piece: its number, title, artist (when it is not the album's), length.
#[derive(Clone, Debug, PartialEq)]
pub struct PieceTrack {
    pub n: String,
    pub title: String,
    pub artist: Option<String>,
    pub dur: String,
}

/// A paragraph's look.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ParaLook {
    /// .repair-desc: 14 px at .7, at most 56ch, 12 below.
    Desc,
    /// .repair-result: 14 px, 10 above.
    Result,
    /// .relink-note: 17 px at .5, line height 1.5, at most 900 wide, 14 below.
    Note,
    /// .share-hint: 13 px at .62, line height 1.45, 6 above.
    Hint,
    /// .share-hint with its first "read-only" in bold (its <b>, at .92).
    HintBold,
    /// .share-tested: 17 px at .7, 14 above.
    Tested,
    /// .playlist-error: 19 px, orange, 16 above.
    Error,
    /// .rip-disc: 15 px, 14 below.
    Disc,
    /// .rip-note: 13 px at .55, at most 52ch.
    Small,
    /// .merge-hint: 16 px at .75, 14 below.
    Hint16,
    /// A plain p (.health-line): 16 px, 1em above and below.
    Plain,
    /// .bt .health-bad: a plain p in #ff8478.
    Bad,
    /// .health-note: 14 px at .6, 12 below.
    HealthNote,
    /// .health-verdict: 16 px in its level's colour, 18 below.
    Verdict(super::health::Level),
    /// .health-warning: 14 px red, 6 above.
    HealthWarning,
}

/// A button in a row: its words, test id, what it does, its look, and whether it is off.
#[derive(Clone, Debug, PartialEq)]
pub struct Act {
    pub label: String,
    pub testid: Option<&'static str>,
    pub key: String,
    pub tap: SetTap,
    pub look: ActLook,
    pub disabled: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ActLook {
    /// .relink-row button / .share-actions button: 56 tall, 22-24 padding, radius 12, 18 px.
    Plain,
    /// .relink-row button.pri: the accent's border and words.
    Pri,
    /// .share-actions button: as Plain, 24 across.
    Share,
    /// .share-actions button.pri: white, black words.
    White,
    /// .relink-row button.danger.
    Danger,
    /// .new-playlist-form button: white, 22 px bold, 18/30 padding.
    Form,
    /// A button with no class: Chromium's own, in the dark scheme (13.33 px, 1/6 padding, grey).
    Native,
    /// A row form's button (.new-playlist-form button under .relink-row button): the row's grey
    /// outlined button, its words bold, as tall as the field.
    RowBold,
    /// .trend-windows button: 34 tall, 14 across, radius 17, 14 px, its words dim.
    Window,
    /// The chosen window: its words white, its border .3.
    WindowOn,
    /// .logs-refresh: radius 8, 6/14 padding, 14 px.
    LogsRefresh,
    /// .bt button: 40 tall, 14 across, radius 20, 14 px, faint; .5 when off.
    Bt,
    /// .bt button.armed: red, white bold words.
    BtArmed,
}

impl Act {
    pub fn new(label: &str, testid: Option<&'static str>, tap: SetTap) -> Act {
        Act { label: label.into(), testid, key: String::new(), tap, look: ActLook::Plain, disabled: false }
    }
    pub fn look(mut self, l: ActLook) -> Act {
        self.look = l;
        self
    }
    pub fn disabled(mut self, d: bool) -> Act {
        self.disabled = d;
        self
    }
    pub fn key(mut self, k: impl Into<String>) -> Act {
        self.key = k.into();
        self
    }
}

/// An act's size and look: its text style, padding across, height, fill, border.
fn act_look(a: &Act) -> (Style, f32, f32, [f32; 4], Option<[f32; 4]>) {
    // faded only where the web has a :disabled rule (.share-actions .45; a row's buttons keep
    // their colours, review C)
    let faded = matches!(a.look, ActLook::Share | ActLook::White | ActLook::Native);
    let fade = if a.disabled && faded { 0.45 } else { 1.0 };
    let dim = |c: [f32; 4]| [c[0], c[1], c[2], c[3] * fade];
    let plain_fill = [1.0, 1.0, 1.0, 0.06];
    match a.look {
        ActLook::Plain => (ui::style(18.0, 400, dim(ui::FG)), 22.0, 56.0, dim(plain_fill), Some(dim(ui::LINE))),
        ActLook::RowBold => (ui::style(18.0, 700, dim(ui::FG)), 22.0, 56.0, dim(plain_fill), Some(dim(ui::LINE))),
        ActLook::Pri => (ui::style(18.0, 400, dim(ACCENT)), 22.0, 56.0, dim(plain_fill), Some(dim(ACCENT))),
        ActLook::Danger => {
            let o = [0xe0 as f32 / 255.0, 0x89 as f32 / 255.0, 0x4a as f32 / 255.0, 1.0];
            (ui::style(18.0, 400, dim(o)), 22.0, 56.0, dim(plain_fill), Some(dim(o)))
        }
        ActLook::Share => (ui::style(18.0, 400, dim(ui::FG)), 24.0, 56.0, dim(plain_fill), Some(dim(ui::LINE))),
        // its border is there, transparent: 1 px each side
        ActLook::White => (ui::style(18.0, 400, dim([0.0, 0.0, 0.0, 1.0])), 24.0, 56.0, dim(ui::FG), Some([0.0; 4])),
        ActLook::Form => (ui::style(22.0, 700, dim([0x11 as f32 / 255.0, 0x11 as f32 / 255.0, 0x11 as f32 / 255.0, 1.0])), 30.0, 22.0 * lh() + 36.0, dim([1.0; 4]), None),
        // -webkit-small-control: the wall's sans (Chromium's control face has its widths); padding 6 and
        // Chromium's 2 px border, drawn in the button's own grey (side by side)
        ActLook::Native => (native_style(dim(ui::FG)), 6.0 + 2.0, 13.333 * lh() + 2.0 + 4.0, dim([107.0 / 255.0, 107.0 / 255.0, 107.0 / 255.0, 1.0]), None),
        ActLook::Window => (ui::style(14.0, 400, dim(DIM)), 14.0, 34.0, dim([1.0, 1.0, 1.0, 0.05]), Some(dim(ui::LINE))),
        ActLook::WindowOn => (ui::style(14.0, 400, dim(ui::FG)), 14.0, 34.0, dim([1.0, 1.0, 1.0, 0.05]), Some(dim([1.0, 1.0, 1.0, 0.3]))),
        ActLook::LogsRefresh => (ui::style(14.0, 400, dim(ui::FG)), 14.0, 14.0 * lh() + 12.0 + 2.0, dim(plain_fill), Some(dim(ui::LINE))),
        ActLook::Bt | ActLook::BtArmed => {
            // .bt button:disabled is .5, not the row buttons' .45
            let f = if a.disabled { 0.5 } else { 1.0 };
            let dim = |c: [f32; 4]| [c[0], c[1], c[2], c[3] * f];
            if a.look == ActLook::BtArmed {
                let red = c(0xe0382c, 1.0);
                (ui::style(14.0, 700, dim(ui::FG)), 14.0, 40.0, dim(red), Some(dim(red)))
            } else {
                (ui::style(14.0, 400, dim(ui::FG)), 14.0, 40.0, dim([1.0, 1.0, 1.0, 0.05]), Some(dim(ui::LINE)))
            }
        }
    }
}

/// A classless button's words: 13.33 px in the face Chromium's kiosk gives controls, which has
/// Arial's widths: the wall's own sans (side by side, 2026-10-21).
pub fn native_style(colour: [f32; 4]) -> Style {
    ui::style(13.333, 400, colour)
}

/// Chromium's 22 px check box in the dark scheme: blue with a dark tick, or grey outlined.
fn tick_box(out: &mut Laid, bx: Rect, on: bool) {
    if on {
        out.ops.push(Op::Fill { r: bx, radius: 2.0, colour: c(0x99c8ff, 1.0) });
        out.ops.push(Op::Stroke { pts: vec![[bx.x + 5.0, bx.y + 11.5], [bx.x + 9.5, bx.y + 16.0], [bx.x + 17.0, bx.y + 6.5]], width: 2.6, colour: c(0x3b3b3b, 1.0), miter: false });
    } else {
        out.ops.push(Op::Fill { r: bx, radius: 2.0, colour: c(0x3b3b3b, 1.0) });
        out.ops.push(Op::Border { r: bx, radius: 2.0, colour: c(0x858585, 1.0) });
    }
}

/// An act's box size.
fn act_size(text: &mut Text, a: &Act) -> (f32, f32) {
    let (st, pad, h, _, border) = act_look(a);
    (ui::width(text, &a.label, &st) + 2.0 * pad + if border.is_some() { 2.0 } else { 0.0 }, h)
}

/// Draw an act in `r`, its element and hit.
fn put_act(out: &mut Laid, a: &Act, r: Rect) {
    let (st, _, _, fill, border) = act_look(a);
    let radius = match a.look {
        ActLook::Native => 3.0,
        ActLook::Bt | ActLook::BtArmed => 20.0,
        ActLook::Window | ActLook::WindowOn => 17.0,
        ActLook::LogsRefresh => 8.0,
        _ => 12.0,
    };
    out.ops.push(Op::Fill { r, radius, colour: fill });
    if let Some(b) = border {
        out.ops.push(Op::Border { r, radius, colour: b });
    }
    out.ops.push(Op::Text { s: a.label.clone(), st, at: [r.x + r.w / 2.0, r.y + r.h / 2.0], align: Align::Centre, clip: None });
    if let Some(t) = a.testid {
        let mut state = Vec::new();
        if a.disabled {
            state.push(("disabled", "true".to_string()));
        }
        out.ops.push(Op::El { testid: t, key: a.key.clone(), r, text: a.label.clone(), state });
    }
    if !a.disabled {
        out.hits.push((r, PanelTap::Settings(a.tap.clone())));
    }
}

/// The fold's chevron.
pub fn chevron(open: bool) -> &'static str {
    if open {
        "\u{25BE}"
    } else {
        "\u{25B8}"
    }
}

/// A card's content width: its widest line of words, or its extra.
fn card_content_w(text: &mut Text, c: &Card) -> f32 {
    ui::width(text, &c.name, &name_style()).max(ui::width(text, &c.desc, &desc_style(1.0))).max(extra_w(&c.extra))
}

/// A card's size: as wide as its words on one line (at least 210, at most `w`), the words wrapped
/// to fit when it is capped.
fn card_box(text: &mut Text, c: &Card, w: f32) -> (f32, Vec<String>) {
    let (name, desc) = (name_style(), desc_style(1.0));
    let content = ui::width(text, &c.name, &name).max(ui::width(text, &c.desc, &desc)).max(extra_w(&c.extra));
    let cw = (content + 2.0 * 22.0 + 4.0).max(210.0).min(w);
    let inner = cw - 2.0 * 22.0 - 4.0;
    // at its natural width the words are on one line (the kit's wrap measures by estimate)
    let desc_lines = if ui::width(text, &c.desc, &desc) <= inner + 0.5 { vec![c.desc.clone()] } else { crate::panels::kit::lines(text, &c.desc, &desc, inner) };
    (cw, desc_lines)
}

fn name_style() -> Style {
    ui::style(22.0, 700, ui::FG)
}
fn desc_style(fade: f32) -> Style {
    ui::style(16.0, 400, [1.0, 1.0, 1.0, 0.5 * fade])
}

/// A card's height for its description's lines and what is under them.
fn card_h(desc_lines: usize, extra: &CardExtra) -> f32 {
    2.0 + 18.0 + 22.0 * lh() + 6.0 + desc_lines as f32 * 16.0 * 1.5 + extra_h(extra) + 18.0 + 2.0
}

/// What a card's extra adds below its words (its margin and box).
fn extra_h(e: &CardExtra) -> f32 {
    match e {
        CardExtra::None => 0.0,
        CardExtra::Previews(_) => 16.0 + PREVIEW_H,
        // a wood swatch has a 1 px top border; "none" a 1 px dashed one all round
        // box-sizing: border-box: the 26 holds its borders
        CardExtra::Board(_) => 12.0 + 26.0,
        CardExtra::Bookend(_) => 10.0 + 92.0,
    }
}

/// The least width a card's extra needs.
fn extra_w(e: &CardExtra) -> f32 {
    match e {
        CardExtra::Previews(p) => p.len() as f32 * PREVIEW_H * SPINE_W / SPINE_H + 4.0 * p.len().saturating_sub(1) as f32,
        CardExtra::Bookend(_) => 18.0 + 4.0 + 26.0 + 4.0 + 18.0,
        _ => 0.0,
    }
}

/// A bookend swatch's end: its width (.bs-end per style).
fn bookend_w(style: &str) -> f32 {
    match style {
        "brass" => 16.0,
        "marble" => 26.0,
        _ => 22.0,
    }
}

/// Draw a card's extra in the box `r` (its own margin already taken).
fn put_extra(out: &mut Laid, e: &CardExtra, r: Rect) {
    match e {
        CardExtra::None => {}
        CardExtra::Previews(paths) => {
            let iw = PREVIEW_H * SPINE_W / SPINE_H;
            for (i, p) in paths.iter().enumerate() {
                let pr = Rect { x: r.x + i as f32 * (iw + 4.0), y: r.y, w: iw, h: PREVIEW_H };
                out.ops.push(Op::Picture { r: pr, pic: Pic::Spine(p.clone()), uv: [0.0, 0.0, 1.0, 1.0], radius: 2.0 });
            }
        }
        CardExtra::Board(m) if m == "none" => {
            out.ops.push(Op::Fill { r, radius: 4.0, colour: FAINT });
            dashed(out, r, ui::LINE);
        }
        CardExtra::Board(m) => {
            // the wood tiled as the shelf tiles it, then the shelf's shade over it
            let [tw, th] = wood_size(m);
            let k = crate::paint::BOARD_TILE_SCALE;
            out.ops.push(Op::Picture { r, pic: Pic::Board(m.clone()), uv: [0.0, 0.0, r.w / (tw * k), r.h / (th * k)], radius: 4.0 });
            for sh in crate::paint::board_shade(m, r.w, r.h) {
                out.ops.push(Op::Quad { corners: sh.corners.map(|p| [r.x + p[0], r.y + p[1]]), colour: [sh.colour[0] as f32 / 255.0, sh.colour[1] as f32 / 255.0, sh.colour[2] as f32 / 255.0, sh.alpha] });
            }
        }
        CardExtra::Bookend(style) => {
            // a spine, the bookend, a spine, 4 apart, standing on the box's foot
            let ew = bookend_w(style);
            out.ops.push(Op::Fill { r: Rect { x: r.x, y: r.y, w: 18.0, h: 92.0 }, radius: 2.0, colour: c(0x3a3a46, 1.0) });
            let foot = [r.x + 18.0 + 4.0 + ew / 2.0, r.y + 92.0];
            let face = crate::paint::bookend_face(style, 92.0, "SOUL", 46.0);
            if style != "none" {
                for (corners, colour) in swatch_face(style, ew, foot) {
                    out.ops.push(Op::Quad { corners, colour });
                }
            }
            // the shelf's lettering ink for the style (review A); "none" stands on the foot, as
            // tall as its own word
            let (ink, alpha) = crate::titles::bookend_ink(style);
            let st = Style { letter_spacing_em: 0.14, uppercase: true, ..ui::style(if style == "marble" { 11.0 } else { 10.0 }, 700, [ink[0] as f32 / 255.0, ink[1] as f32 / 255.0, ink[2] as f32 / 255.0, alpha]) };
            // "SOUL" read down at 10 px bold, .14em apart: about 36 long
            let label_h = if style == "none" { 36.0 } else { face.label_h };
            let centre = [foot[0], foot[1] - label_h / 2.0];
            if style == "neon" {
                // #ffe3f2 glowing pink (text-shadow 0 0 6px / 12px #ff3fa4): the glow as the
                // label drawn round it in pink, fading out
                for (d, a) in [(2.0, 0.35), (1.0, 0.6)] {
                    for (dx, dy) in [(-d, 0.0), (d, 0.0), (0.0, -d), (0.0, d)] {
                        out.ops.push(Op::VText { s: "Soul".into(), st: Style { colour: c(0xff3fa4, a), ..st }, centre: [centre[0] + dx, centre[1] + dy] });
                    }
                }
                out.ops.push(Op::VText { s: "Soul".into(), st: Style { colour: c(0xffe3f2, 1.0), ..st }, centre });
            } else {
                out.ops.push(Op::VText { s: "Soul".into(), st, centre });
            }
            out.ops.push(Op::Fill { r: Rect { x: r.x + 18.0 + 4.0 + ew + 4.0, y: r.y, w: 18.0, h: 92.0 }, radius: 2.0, colour: c(0x4b4553, 1.0) });
        }
    }
}

/// A bookend face for a swatch end `ew` wide standing on `foot`: the shelf's face made at its
/// usual 46 px spine and scaled across to `ew` (made at `ew` itself, a narrow style's plate
/// shrinks to nothing, review A).
pub fn swatch_face(style: &str, ew: f32, foot: [f32; 2]) -> Vec<([[f32; 2]; 4], [f32; 4])> {
    let face = crate::paint::bookend_face(style, 92.0, "SOUL", 46.0);
    let xs: Vec<f32> = face.shapes.first().map(|s| s.corners.iter().map(|p| p[0]).collect()).unwrap_or_default();
    let w = xs.iter().cloned().fold(f32::MIN, f32::max) - xs.iter().cloned().fold(f32::MAX, f32::min);
    let k = if w > 0.0 { ew / w } else { 1.0 };
    face.shapes
        .iter()
        .map(|sh| {
            // the swatch's own colour block is the web's crimson, not a group's (side by side)
            let colour = if style == "colour" { c(0xc2185b, sh.alpha) } else { [sh.colour[0] as f32 / 255.0, sh.colour[1] as f32 / 255.0, sh.colour[2] as f32 / 255.0, sh.alpha] };
            (sh.corners.map(|p| [foot[0] + p[0] * k, foot[1] + p[1]]), colour)
        })
        .collect()
}

/// A 1 px dashed outline (3 on, 3 off), as Chromium draws `border: 1px dashed`.
fn dashed(out: &mut Laid, r: Rect, colour: [f32; 4]) {
    let mut x = r.x;
    while x < r.right() {
        let w = 3.0f32.min(r.right() - x);
        out.ops.push(Op::Fill { r: Rect { x, y: r.y, w, h: 1.0 }, radius: 0.0, colour });
        out.ops.push(Op::Fill { r: Rect { x, y: r.bottom() - 1.0, w, h: 1.0 }, radius: 0.0, colour });
        x += 6.0;
    }
    let mut y = r.y;
    while y < r.bottom() {
        let h = 3.0f32.min(r.bottom() - y);
        out.ops.push(Op::Fill { r: Rect { x: r.x, y, w: 1.0, h }, radius: 0.0, colour });
        out.ops.push(Op::Fill { r: Rect { x: r.right() - 1.0, y, w: 1.0, h }, radius: 0.0, colour });
        y += 6.0;
    }
}

/// How a row of cards is drawn.
#[derive(Clone, Copy, PartialEq)]
enum CardLook {
    /// .theme-grid: each as wide as its words, 22 apart, wrapping.
    Grid,
    /// Inside a list row: flat and outlined.
    Row,
    /// .rip-actions: 240 each at least, growing alike to fill the line, 14 apart.
    Grow,
}

/// A row of cards at the flow's place.
#[allow(clippy::too_many_arguments)]
fn place_cards(out: &mut Laid, f: &mut Flow, text: &mut Text, cards: &[Card], x0: f32, w: f32, look: CardLook) {
    let gap = if look == CardLook::Grow { 14.0 } else { 22.0 };
    // each card's width first (its natural one, or its basis), then the lines they wrap into
    // a row card's borders are 1 px, not the grid card's 2 (review C)
    let natural: Vec<f32> = cards
        .iter()
        .map(|c| match look {
            CardLook::Grow => 240.0f32.min(w),
            CardLook::Row => (card_content_w(text, c) + 2.0 * 22.0 + 2.0).max(210.0).min(w),
            CardLook::Grid => card_box(text, c, w).0,
        })
        .collect();
    let mut rows: Vec<Vec<usize>> = vec![Vec::new()];
    let mut x = 0.0;
    for (i, cw) in natural.iter().enumerate() {
        if x > 0.0 && x + cw > w + 0.01 {
            rows.push(Vec::new());
            x = 0.0;
        }
        rows.last_mut().unwrap().push(i);
        x += cw + gap;
    }
    // growing cards share what their line leaves
    let mut widths = natural.clone();
    if look == CardLook::Grow {
        for r in &rows {
            let free = w - r.iter().map(|i| natural[*i]).sum::<f32>() - gap * (r.len() - 1) as f32;
            for i in r {
                widths[*i] += free / r.len() as f32;
            }
        }
    }
    let inner = |cw: f32| cw - 2.0 * 22.0 - if look == CardLook::Row { 2.0 } else { 4.0 };
    let descs: Vec<Vec<String>> = cards
        .iter()
        .zip(&widths)
        .map(|(c, cw)| if ui::width(text, &c.desc, &desc_style(1.0)) <= inner(*cw) + 0.5 { vec![c.desc.clone()] } else { crate::panels::kit::lines(text, &c.desc, &desc_style(1.0), inner(*cw)) })
        .collect();
    let card_h_of = |i: usize| match look {
        // padding 0, a 1 px border, at least 56
        CardLook::Row => (1.0 + 22.0 * lh() + 6.0 + descs[i].len() as f32 * 24.0 + 1.0).max(56.0),
        _ => card_h(descs[i].len(), &cards[i].extra),
    };
    let heights: Vec<f32> = rows.iter().map(|r| r.iter().map(|i| card_h_of(*i)).fold(0.0, f32::max)).collect();
    let total = heights.iter().sum::<f32>() + gap * rows.len().saturating_sub(1) as f32;
    let y = f.place(0.0, total, 0.0);
    let mut ry = y;
    for (row, h) in rows.iter().zip(&heights) {
        let mut x = x0;
        for i in row {
            let c = &cards[*i];
            let cw = widths[*i];
            let r = Rect { x, y: ry, w: cw, h: *h };
            let fade = if c.disabled { 0.5 } else { 1.0 };
            let (tx, ty) = match look {
                CardLook::Row => {
                    out.ops.push(Op::Fill { r, radius: 12.0, colour: [1.0, 1.0, 1.0, 0.06] });
                    out.ops.push(Op::Border { r, radius: 12.0, colour: if c.active { ACCENT } else { ui::LINE } });
                    // a button centres its content down its height
                    let content = 22.0 * lh() + 6.0 + descs[*i].len() as f32 * 24.0;
                    (x + 1.0 + 22.0, ry + (h - content) / 2.0)
                }
                _ => {
                    out.ops.push(Op::Fill { r, radius: 10.0, colour: FAINT });
                    if c.active {
                        out.ops.push(Op::Border2 { r, radius: 10.0, width: 2.0, colour: ACCENT });
                    }
                    // a <button> centres its content down a line stretched by a taller card
                    (x + 2.0 + 22.0, ry + (h - card_h_of(*i)) / 2.0 + 2.0 + 18.0)
                }
            };
            let nst = Style { colour: [1.0, 1.0, 1.0, fade], ..name_style() };
            out.ops.push(Op::Text { s: c.name.clone(), st: nst, at: [tx, ty], align: Align::Left, clip: None });
            for (j, l) in descs[*i].iter().enumerate() {
                // line-height 1.5: the glyphs centred in their 24 px line
                let dy = ty + 22.0 * lh() + 6.0 + j as f32 * 24.0 + (24.0 - 16.0 * lh()) / 2.0;
                out.ops.push(Op::Text { s: l.clone(), st: desc_style(fade), at: [tx, dy], align: Align::Left, clip: None });
            }
            let ey = ty + 22.0 * lh() + 6.0 + descs[*i].len() as f32 * 24.0;
            let iw = inner(cw);
            match &c.extra {
                CardExtra::None => {}
                CardExtra::Previews(_) => put_extra(out, &c.extra, Rect { x: tx, y: ey + 16.0, w: iw, h: PREVIEW_H }),
                CardExtra::Board(_) => put_extra(out, &c.extra, Rect { x: tx, y: ey + 12.0, w: iw, h: 26.0 }),
                CardExtra::Bookend(_) => put_extra(out, &c.extra, Rect { x: tx, y: ey + 10.0, w: iw, h: 92.0 }),
            }
            let mut state = vec![("pressed", c.active.to_string())];
            if c.disabled {
                state.push(("disabled", "true".to_string()));
            } else {
                out.hits.push((r, PanelTap::Settings(c.tap.clone())));
            }
            out.ops.push(Op::El { testid: c.testid, key: String::new(), r, text: c.name.clone(), state });
            x += cw + gap;
        }
        ry += h + gap;
    }
}

/// rescan-pulse's opacity `t` seconds in: .25 to 1 and back over 1.6 s, easing in and out.
pub fn pulse_alpha(t: f64) -> f32 {
    let ph = (t.rem_euclid(1.6) / 0.8) as f32;
    let x = if ph <= 1.0 { ph } else { 2.0 - ph };
    let ease = 0.5 - 0.5 * (std::f32::consts::PI * x).cos();
    0.25 + 0.75 * ease
}

/// The artwork lightbox's cover on a `w`×`h` screen (.art-lightbox img: min(80vw, 80vh) square,
/// centred both ways).
pub fn lightbox_rect(w: f32, h: f32) -> Rect {
    let side = (0.8 * w).min(0.8 * h).max(1.0);
    Rect { x: (w - side) / 2.0, y: (h - side) / 2.0, w: side, h: side }
}

/// box-shadow 0 20px 60px rgba(0,0,0,.6) under `r`, as rings of fading fills (a blur of 60).
pub fn lightbox_shadow(r: Rect) -> Vec<(Rect, f32, [f32; 4])> {
    (1..=6)
        .rev()
        .map(|i| {
            let grow = i as f32 * 10.0 - 30.0;
            (Rect { x: r.x - grow, y: r.y + 20.0 - grow, w: r.w + 2.0 * grow, h: r.h + 2.0 * grow }, 6.0 + grow.max(0.0), [0.0, 0.0, 0.0, 0.1])
        })
        .collect()
}

/// A log line: a 3 px edge in its level's colour, the level as a badge and its time on the first
/// line, the message under them in monospace, wrapped, shown whole (review C: the web's box
/// scrolls inside at 260; the wall has no inner scroll).
#[allow(clippy::too_many_arguments)]
fn place_log_row(out: &mut Laid, f: &mut Flow, text: &mut Text, x0: f32, w: f32, level: &str, when: &str, message: &str, first: bool) {
    let edge = match level {
        "error" => c(0xff6a5a, 1.0),
        "warn" => c(0xffd35c, 1.0),
        _ => ui::LINE,
    };
    let mono = Style { family: text.mono(), ..ui::style(14.0, 400, [1.0, 1.0, 1.0, 0.9]) };
    let inner = (w - 3.0 - 24.0).max(40.0);
    // a monospace face: as many columns as its advance fits
    let cols = (inner / ui::width(text, "0", &mono).max(1.0)).floor() as usize;
    let lines = pre_wrap(message, cols);
    let line = 14.0 * 1.4;
    // the whole message (ruling, review C: the web's 260 box scrolls inside; the wall has no
    // inner scroll, so nothing is cut off instead)
    let msg_h = lines.len() as f32 * line;
    let badge = ui::style(11.0, 700, edge);
    let badge = Style { letter_spacing_em: 0.08, uppercase: true, ..badge };
    let head = (13.0 * lh()).max(11.0 * lh() + 4.0);
    let h = 10.0 + head + if msg_h > 0.0 { 6.0 + msg_h } else { 0.0 } + 10.0;
    let y = f.place(if first { 0.0 } else { 8.0 }, h, 0.0);
    let r = Rect { x: x0, y, w, h };
    out.ops.push(Op::Fill { r, radius: 8.0, colour: [1.0, 1.0, 1.0, 0.04] });
    out.ops.push(Op::Fill { r: Rect { x: x0, y, w: 3.0, h }, radius: 0.0, colour: edge });
    let (lx, ly) = (x0 + 3.0 + 12.0, y + 10.0);
    let lw = ui::width(text, level, &badge) + 16.0;
    let bg = match level {
        "error" => [1.0, 90.0 / 255.0, 80.0 / 255.0, 0.14],
        "warn" => [1.0, 211.0 / 255.0, 92.0 / 255.0, 0.13],
        _ => [0.0; 4],
    };
    out.ops.push(Op::Fill { r: Rect { x: lx, y: ly + (head - 11.0 * lh() - 4.0) / 2.0, w: lw, h: 11.0 * lh() + 4.0 }, radius: 6.0, colour: bg });
    out.ops.push(Op::Text { s: level.to_string(), st: badge, at: [lx + 8.0, ly + (head - 11.0 * lh()) / 2.0], align: Align::Left, clip: None });
    out.ops.push(Op::Text { s: when.to_string(), st: ui::style(13.0, 400, [1.0, 1.0, 1.0, 0.5]), at: [lx + lw + 12.0, ly + (head - 13.0 * lh()) / 2.0], align: Align::Left, clip: None });
    let my = ly + head + 6.0;
    for (i, l) in lines.iter().enumerate() {
        let ty = my + i as f32 * line + (line - 14.0 * lh()) / 2.0;
        out.ops.push(Op::Text { s: l.clone(), st: mono, at: [lx, ty], align: Align::Left, clip: None });
    }
    out.ops.push(Op::El { testid: "log-row", key: String::new(), r, text: message.to_string(), state: vec![("level", level.to_string())] });
}

/// A monospace message wrapped at `cols` (white-space: pre-wrap; word-break: break-word): its
/// own line breaks and spaces kept, a line broken after its last space that fits, a word longer
/// than a line broken anywhere; a trailing newline adds no line.
pub fn pre_wrap(message: &str, cols: usize) -> Vec<String> {
    let cols = cols.max(1);
    let body = message.strip_suffix('\n').unwrap_or(message);
    if body.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for line in body.split('\n') {
        let mut rest: Vec<char> = line.chars().collect();
        while rest.len() > cols {
            // after the last space that fits (its spaces kept), else anywhere
            let cut = rest[..cols].iter().rposition(|c| *c == ' ').map(|i| i + 1).filter(|i| *i > 0 && rest[..*i].iter().any(|c| *c != ' ')).unwrap_or(cols);
            out.push(rest[..cut].iter().collect());
            rest = rest[cut..].to_vec();
        }
        out.push(rest.into_iter().collect());
    }
    out
}

/// The words a HintBold paragraph sets in bold.
const BOLD: &str = "read-only";

/// The page's x and width, which a fold's body narrows by its 4 px padding; `held` the widths a
/// Cap set aside.
pub struct Cols {
    pub x0: f32,
    pub w: f32,
    pub held: Vec<f32>,
}

/// Lay `item` out at the flow's place.
pub(crate) fn place(out: &mut Laid, f: &mut Flow, cols: &mut Cols, item: &SetItem, text: &mut Text, close: Rect) {
    let (x0, w) = (cols.x0, cols.w);
    match item {
        SetItem::Build(b) => {
            if let Some(b) = b {
                // margin -8 0 20: it tucks up under the h1's 6
                let st = ui::style(12.0, 400, [1.0, 1.0, 1.0, 0.4]);
                let s = format!("Build {b}");
                f.y += f.pending - 8.0;
                f.pending = 0.0;
                let y = f.place(0.0, 12.0 * lh(), 20.0);
                // tabular figures: each digit in a cell as wide as the widest (review A)
                let fig = crate::panels::kit::figure_w(text, 12.0);
                let mut x = x0;
                for ch in s.chars() {
                    let c = ch.to_string();
                    let cw = if ch.is_ascii_digit() { fig } else { ui::width(text, &c, &st) };
                    let gx = if ch.is_ascii_digit() { x + (fig - ui::width(text, &c, &st)) / 2.0 } else { x };
                    out.ops.push(Op::Text { s: c, st, at: [gx, y], align: Align::Left, clip: None });
                    x += cw;
                }
                out.ops.push(Op::El { testid: "settings-build", key: String::new(), r: Rect { x: x0, y, w, h: 12.0 * lh() }, text: s, state: Vec::new() });
            }
        }
        SetItem::Group { title, testid, first } => {
            // the section's margin, then the title: 24/600, 12 below it to a hairline, margin 4
            let st = Style { letter_spacing_em: -0.01, ..ui::style(24.0, 600, ui::FG) };
            let h = 24.0 * lh() + 12.0 + 1.0;
            let y = f.place(if *first { 20.0 } else { 56.0 }, h, 4.0);
            f.open_section(testid, String::new(), Vec::new(), y);
            f.group_top = true;
            out.ops.push(Op::Text { s: title.to_string(), st, at: [x0, y], align: Align::Left, clip: None });
            out.ops.push(Op::Fill { r: Rect { x: x0, y: y + h - 1.0, w, h: 1.0 }, radius: 0.0, colour: [1.0, 1.0, 1.0, 0.1] });
        }
        SetItem::GroupEnd => f.close_section(out, x0, w),
        SetItem::Fold { testid, toggle, title, open, pip, tap } => {
            // the first fold under a group's title sits 20 below it (collapsing with its 4)
            let h = (17.0 * lh()).max(48.0);
            let top = if std::mem::take(&mut f.group_top) { 20.0 } else { 0.0 };
            let y = f.place(top, h, 0.0);
            f.open_section(testid, String::new(), Vec::new(), y);
            let r = Rect { x: x0, y, w, h };
            out.ops.push(Op::Fill { r, radius: 12.0, colour: FAINT });
            out.ops.push(Op::Border { r, radius: 12.0, colour: ui::LINE });
            let st = ui::style(17.0, 400, ui::FG);
            out.ops.push(Op::Text { s: title.clone(), st, at: [x0 + 17.0, y + (h - 17.0 * lh()) / 2.0], align: Align::Left, clip: None });
            let mut tx = x0 + 17.0 + ui::width(text, title, &st) + 10.0;
            if let Some(c) = pip {
                out.ops.push(Op::Fill { r: Rect { x: tx, y: y + h / 2.0 - 4.5, w: 9.0, h: 9.0 }, radius: 4.5, colour: *c });
                tx += 9.0 + 10.0;
            }
            let _ = tx;
            let cst = ui::style(17.0, 400, [1.0, 1.0, 1.0, 0.5]);
            let cw = ui::width(text, chevron(*open), &cst);
            out.ops.push(Op::Text { s: chevron(*open).into(), st: cst, at: [x0 + w - 17.0 - cw, y + (h - 17.0 * lh()) / 2.0], align: Align::Left, clip: None });
            out.ops.push(Op::El { testid: toggle, key: String::new(), r, text: title.clone(), state: vec![("expanded", open.to_string())] });
            out.hits.push((r, PanelTap::Settings(tap.clone())));
            if *open {
                // the body: 18 above (a padding, so nothing collapses through it), 4 at the sides
                f.y += 18.0;
                cols.x0 += 4.0;
                cols.w -= 8.0;
            } else {
                f.pending = 10.0;
            }
        }
        SetItem::FoldEnd { open } => {
            if *open {
                f.y += f.pending + 4.0;
                f.pending = 10.0;
                cols.x0 -= 4.0;
                cols.w += 8.0;
            }
            f.close_section(out, cols.x0, cols.w);
        }
        SetItem::Cards(cards) => place_cards(out, f, text, cards, x0, w, CardLook::Grid),
        SetItem::Note { text: s, testid } => {
            // 12 px, line-height 1.5, at .6, at most 60ch (60 zeros) wide; margin 8 2 0
            let st = ui::style(12.0, 400, [1.0, 1.0, 1.0, 0.6]);
            let nw = (w - 4.0).min(60.0 * ui::width(text, "0", &st));
            let ls = crate::panels::kit::lines(text, s, &st, nw);
            let h = ls.len() as f32 * 18.0;
            let y = f.place(8.0, h, 0.0);
            for (i, l) in ls.iter().enumerate() {
                out.ops.push(Op::Text { s: l.clone(), st, at: [x0 + 2.0, y + i as f32 * 18.0 + (18.0 - 12.0 * lh()) / 2.0], align: Align::Left, clip: None });
            }
            if let Some(t) = testid {
                out.ops.push(Op::El { testid: t, key: String::new(), r: Rect { x: x0 + 2.0, y, w: nw, h }, text: s.clone(), state: Vec::new() });
            }
        }
        SetItem::Sub { text: s, first } => {
            let st = Style { letter_spacing_em: 0.14, uppercase: true, ..ui::style(15.0, 600, [1.0, 1.0, 1.0, 0.4]) };
            let y = f.place(if *first { 0.0 } else { 34.0 }, 15.0 * lh(), 16.0);
            out.ops.push(Op::Text { s: s.clone(), st, at: [x0, y], align: Align::Left, clip: None });
        }
        SetItem::Slider { testid, value, readout } => {
            // .spine-width: margin 14 2 2; the input 34 tall (track 4, thumb 22); the stops 30
            // tall 2 below it; the readout 2 below them
            let (sx, sw) = (x0 + 2.0, w - 4.0);
            let readout_h = 13.0 * lh();
            let h = 34.0 + 2.0 + 30.0 + 2.0 + readout_h;
            let y = f.place(14.0, h, 2.0);
            // the range holds the value on its steps (the readout keeps the width as it is)
            let held = super::appearance::snap(*value);
            let frac = (held - super::appearance::WIDTH_MIN) / (super::appearance::WIDTH_MAX - super::appearance::WIDTH_MIN);
            let track = Rect { x: sx, y: y + 15.0, w: sw, h: 4.0 };
            out.ops.push(Op::Fill { r: track, radius: 2.0, colour: [1.0, 1.0, 1.0, 0.14] });
            let cx = sx + 11.0 + frac * (sw - 22.0);
            out.ops.push(Op::Fill { r: Rect { x: cx - 11.0, y: y + 6.0, w: 22.0, h: 22.0 }, radius: 11.0, colour: ACCENT });
            let input = Rect { x: sx, y, w: sw, h: 34.0 };
            out.ops.push(Op::El { testid, key: String::new(), r: input, text: readout.clone(), state: vec![("value", held.to_string()), ("valuetext", readout.clone())] });
            out.hits.push((input, PanelTap::Settings(SetTap::SlideAt { x0: sx + 11.0, w: sw - 22.0, slider: super::Slider::SpineWidth })));
            // the stops: each label centred under its width, the ends tucked inside; a 1×5 tick 7
            // above its text
            let top = y + 34.0 + 2.0;
            let n = super::appearance::STOPS.len();
            for (i, (id, name, px)) in super::appearance::STOPS.iter().enumerate() {
                let on = *px == *value;
                let st = ui::style(11.5, 400, if on { ACCENT } else { [1.0, 1.0, 1.0, 0.42] });
                let lw = ui::width(text, name, &st);
                let left = sx + (px - super::appearance::WIDTH_MIN) / (super::appearance::WIDTH_MAX - super::appearance::WIDTH_MIN) * sw;
                let lx = if i == 0 { left } else if i == n - 1 { left - lw } else { left - lw / 2.0 };
                let tick_x = if i == 0 { lx } else if i == n - 1 { lx + lw - 1.0 } else { lx + lw / 2.0 - 0.5 };
                out.ops.push(Op::Fill { r: Rect { x: tick_x, y: top - 7.0, w: 1.0, h: 5.0 }, radius: 0.0, colour: if on { ACCENT } else { [1.0, 1.0, 1.0, 0.22] } });
                let ty = top + 1.0 + (11.5 * 1.15 - 11.5 * lh()) / 2.0;
                out.ops.push(Op::Text { s: (*name).into(), st, at: [lx, ty], align: Align::Left, clip: None });
                out.ops.push(Op::El { testid: super::leak(format!("spine-width-stop-{id}")), key: String::new(), r: Rect { x: lx, y: top + 1.0, w: lw, h: 11.5 * 1.15 }, text: (*name).into(), state: vec![("on", on.to_string())] });
            }
            let ry = top + 30.0 + 2.0;
            let rst = ui::style(13.0, 400, [1.0, 1.0, 1.0, 0.62]);
            out.ops.push(Op::Text { s: readout.clone(), st: rst, at: [sx, ry], align: Align::Left, clip: None });
            out.ops.push(Op::El { testid: "spine-width-label", key: String::new(), r: Rect { x: sx, y: ry, w: sw, h: readout_h }, text: readout.clone(), state: Vec::new() });
        }
        SetItem::Gap(g) => f.pending = f.pending.max(*g),
        SetItem::Para { text: t, testid, look } => {
            let orange = [0xe0 as f32 / 255.0, 0x89 as f32 / 255.0, 0x4a as f32 / 255.0, 1.0];
            // its style, the widest it may be (ch, or px), its margins, its line height
            let (st, max_w, top, bottom, row_h) = match look {
                ParaLook::Desc => (ui::style(14.0, 400, [1.0, 1.0, 1.0, 0.7]), Some(-56.0), 0.0, 12.0, lh()),
                ParaLook::Result => (ui::style(14.0, 400, ui::FG), None, 10.0, 0.0, lh()),
                ParaLook::Note => (ui::style(17.0, 400, [1.0, 1.0, 1.0, 0.5]), Some(900.0), 0.0, 14.0, 1.5),
                ParaLook::Hint | ParaLook::HintBold => (ui::style(13.0, 400, [1.0, 1.0, 1.0, 0.62]), None, 6.0, 0.0, 1.45),
                ParaLook::Tested => (ui::style(17.0, 400, [1.0, 1.0, 1.0, 0.7]), None, 14.0, 0.0, lh()),
                ParaLook::Error => (ui::style(19.0, 400, orange), None, 16.0, 0.0, lh()),
                ParaLook::Disc => (ui::style(15.0, 400, ui::FG), None, 0.0, 14.0, lh()),
                ParaLook::Small => (ui::style(13.0, 400, [1.0, 1.0, 1.0, 0.55]), Some(-52.0), 0.0, 0.0, lh()),
                ParaLook::Hint16 => (ui::style(16.0, 400, [1.0, 1.0, 1.0, 0.75]), None, 0.0, 14.0, lh()),
                ParaLook::Plain => (ui::style(16.0, 400, ui::FG), None, 16.0, 16.0, lh()),
                ParaLook::Bad => (ui::style(16.0, 400, c(0xff8478, 1.0)), None, 16.0, 16.0, lh()),
                ParaLook::HealthNote => (ui::style(14.0, 400, [1.0, 1.0, 1.0, 0.6]), None, 0.0, 12.0, lh()),
                ParaLook::Verdict(l) => (ui::style(16.0, 400, super::health::level_colour(*l)), None, 0.0, 18.0, lh()),
                ParaLook::HealthWarning => (ui::style(14.0, 400, c(0xff6b5e, 1.0)), None, 6.0, 0.0, lh()),
            };
            // a negative width is in ch (zeros of the style)
            let pw = match max_w {
                Some(c) if c < 0.0 => w.min(-c * ui::width(text, "0", &st)),
                Some(px) => w.min(px),
                None => w,
            };
            let ls = if ui::width(text, t, &st) <= pw { vec![t.clone()] } else { crate::panels::kit::lines(text, t, &st, pw) };
            let line = st.size * row_h;
            let h = ls.len() as f32 * line;
            let y = f.place(top, h, bottom);
            let mut bold = *look == ParaLook::HintBold;
            for (i, l) in ls.iter().enumerate() {
                let ly = y + i as f32 * line + (line - st.size * lh()) / 2.0;
                match l.find(BOLD).filter(|_| bold) {
                    Some(at) => {
                        // before it, it, after it
                        bold = false;
                        let bst = Style { weight: 700, colour: [1.0, 1.0, 1.0, 0.62 * 0.92], ..st };
                        let mut x = x0;
                        for (piece, pst) in [(&l[..at], st), (BOLD, bst), (&l[at + BOLD.len()..], st)] {
                            if !piece.is_empty() {
                                out.ops.push(Op::Text { s: piece.to_string(), st: pst, at: [x, ly], align: Align::Left, clip: None });
                                x += ui::width(text, piece, &pst);
                            }
                        }
                    }
                    None => out.ops.push(Op::Text { s: l.clone(), st, at: [x0, ly], align: Align::Left, clip: None }),
                }
            }
            if let Some(id) = testid {
                out.ops.push(Op::El { testid: id, key: String::new(), r: Rect { x: x0, y, w: pw, h }, text: t.clone(), state: Vec::new() });
            }
        }
        SetItem::Button { label, testid, disabled, tap } => {
            // min 44 tall, 20 padding, radius 22, 15 px, faint fill and a hairline; .5 disabled
            let fade = if *disabled { 0.5 } else { 1.0 };
            let st = ui::style(15.0, 400, [1.0, 1.0, 1.0, fade]);
            let bw = ui::width(text, label, &st) + 40.0 + 2.0;
            let y = f.place(0.0, 44.0, 0.0);
            let r = Rect { x: x0, y, w: bw, h: 44.0 };
            out.ops.push(Op::Fill { r, radius: 22.0, colour: [1.0, 1.0, 1.0, 0.08 * fade] });
            out.ops.push(Op::Border { r, radius: 22.0, colour: [ui::LINE[0], ui::LINE[1], ui::LINE[2], ui::LINE[3] * fade] });
            out.ops.push(Op::Text { s: label.clone(), st, at: [r.x + r.w / 2.0, r.y + r.h / 2.0], align: Align::Centre, clip: None });
            let mut state = vec![];
            if *disabled {
                state.push(("disabled", "true".to_string()));
            }
            out.ops.push(Op::El { testid, key: String::new(), r, text: label.clone(), state });
            if !*disabled {
                out.hits.push((r, PanelTap::Settings(tap.clone())));
            }
        }
        SetItem::Row { testid, label, hint, ctls } => place_row(out, f, x0, w, text, *testid, label, hint.as_deref(), ctls),
        SetItem::Indent(dx) => {
            cols.x0 += dx;
            cols.w -= dx;
        }
        SetItem::Cap(Some(px)) => {
            cols.held.push(cols.w);
            cols.w = cols.w.min(*px);
        }
        SetItem::Cap(None) => {
            if let Some(w) = cols.held.pop() {
                cols.w = w;
            }
        }
        SetItem::RowCards(cards) => place_cards(out, f, text, cards, x0, w, CardLook::Row),
        SetItem::GrowCards(cards) => place_cards(out, f, text, cards, x0, w, CardLook::Grow),
        SetItem::SheetRow { testid, key, title, sub, btn } => {
            // a flex row 22 apart, centred down an 84-tall line (its hairline inside)
            let st = ui::style(24.0, 400, ui::FG);
            let (bw, bh) = act_size(text, btn);
            let h = 83.0f32.max(bh);
            let y = f.place(0.0, h + 1.0, 0.0);
            let ty = y + (h - 24.0 * lh()) / 2.0;
            let tw = ui::width(text, title, &st);
            out.ops.push(Op::Text { s: title.clone(), st, at: [x0, ty], align: Align::Left, clip: None });
            let sx = x0 + tw + 22.0;
            out.ops.push(Op::Text { s: sub.clone(), st, at: [sx, ty], align: Align::Left, clip: None });
            let bx = sx + ui::width(text, sub, &st) + 22.0;
            put_act(out, btn, Rect { x: bx, y: y + (h - bh) / 2.0, w: bw, h: bh });
            out.ops.push(Op::Fill { r: Rect { x: x0, y: y + h, w, h: 1.0 }, radius: 0.0, colour: ui::LINE });
            out.ops.push(Op::El { testid, key: key.clone(), r: Rect { x: x0, y, w, h: h + 1.0 }, text: title.clone(), state: Vec::new() });
        }
        SetItem::H4(s) => {
            let y = f.place(21.28, 16.0 * lh(), 21.28);
            out.ops.push(Op::Text { s: s.clone(), st: ui::style(16.0, 700, ui::FG), at: [x0, y], align: Align::Left, clip: None });
        }
        SetItem::Heading(s) => {
            let y = f.place(0.0, 22.0 * lh(), 8.0);
            out.ops.push(Op::Text { s: s.clone(), st: ui::style(22.0, 700, ui::FG), at: [x0, y], align: Align::Left, clip: None });
        }
        SetItem::Check { testid, label, on, tap } => {
            // a flex row, 12 apart, 18 px words; the 22 px box with the UA's margins (3, 4 on the
            // left) in Chromium's dark scheme; margin 6 0 16; the label taps it too
            let st = ui::style(18.0, 400, ui::FG);
            let lw = ui::width(text, label, &st);
            let h = (18.0 * lh()).max(22.0 + 6.0);
            let y = f.place(6.0, h, 16.0);
            let bx = Rect { x: x0 + 4.0, y: y + (h - 22.0) / 2.0, w: 22.0, h: 22.0 };
            tick_box(out, bx, *on);
            let lx = bx.right() + 3.0 + 12.0;
            out.ops.push(Op::Text { s: label.clone(), st, at: [lx, y + (h - 18.0 * lh()) / 2.0], align: Align::Left, clip: None });
            let r = Rect { x: x0, y, w: lx - x0 + lw, h };
            out.ops.push(Op::El { testid, key: String::new(), r: bx, text: label.clone(), state: vec![("checked", on.to_string())] });
            out.hits.push((r, PanelTap::Settings(tap.clone())));
        }
        SetItem::Acts { btns, top, bottom } => {
            let sizes: Vec<(f32, f32)> = btns.iter().map(|b| act_size(text, b)).collect();
            let h = sizes.iter().map(|s| s.1).fold(0.0, f32::max);
            let y = f.place(*top, h, *bottom);
            let mut x = x0;
            for (b, (bw, _)) in btns.iter().zip(sizes) {
                put_act(out, b, Rect { x, y, w: bw, h });
                x += bw + 12.0;
            }
        }
        SetItem::Input { id, placeholder, testid } => {
            let iw = w.min(640.0);
            let st = ui::style(19.0, 400, ui::FG);
            let y = f.place(0.0, 56.0, 12.0);
            let r = Rect { x: x0, y, w: iw, h: 56.0 };
            out.ops.push(Op::Fill { r, radius: 12.0, colour: [1.0, 1.0, 1.0, 0.06] });
            out.ops.push(Op::Border { r, radius: 12.0, colour: ui::LINE });
            out.ops.push(Op::Field { id: *id, r, pad: 19.0, st, placeholder, testid });
            out.fields.push((*id, r, 19.0, st));
            out.hits.push((r, PanelTap::Field(*id, 0.0)));
        }
        SetItem::Form { id, placeholder, testid, btns, pad, note } => {
            // the input takes what the buttons (and the note) leave (flex 1), 16 apart
            let sizes: Vec<(f32, f32)> = btns.iter().map(|b| act_size(text, b)).collect();
            let h = (24.0 * lh() + 36.0 + 2.0).max(sizes.iter().map(|s| s.1).fold(0.0, f32::max));
            let nst = ui::style(17.0, 400, [1.0, 1.0, 1.0, 0.5]);
            let btns_w: f32 = sizes.iter().map(|s| s.0 + 16.0).sum::<f32>();
            // the field keeps its intrinsic size (about 20 characters at 24 px, review C); the
            // note takes what is left, and wraps in it
            // (Chromium sizes a text field at 20 of the face's average characters, ~.46em)
            let field_min = 20.0 * 0.46 * 24.0 + 2.0 * 23.0 + 2.0;
            let room = (w - field_min - btns_w - 16.0).max(60.0);
            let nlines: Vec<String> = note.as_ref().map(|n| if ui::width(text, n, &nst) <= room.min(900.0) { vec![n.clone()] } else { crate::panels::kit::lines(text, n, &nst, room.min(900.0)) }).unwrap_or_default();
            let nw = if nlines.is_empty() { 0.0 } else { nlines.iter().map(|l| ui::width(text, l, &nst)).fold(0.0, f32::max) + 16.0 };
            let note_h = nlines.len() as f32 * 17.0 * 1.5 + if nlines.is_empty() { 0.0 } else { 14.0 };
            let bw: f32 = btns_w + nw;
            let y = f.place(0.0, h.max(note_h) + pad[0] + pad[1], 0.0) + pad[0];
            let r = Rect { x: x0, y, w: (w - bw).max(80.0), h };
            let st = ui::style(24.0, 400, ui::FG);
            out.ops.push(Op::Fill { r, radius: 12.0, colour: [1.0, 1.0, 1.0, 0.06] });
            out.ops.push(Op::Border { r, radius: 12.0, colour: ui::LINE });
            out.ops.push(Op::Field { id: *id, r, pad: 23.0, st, placeholder, testid });
            out.fields.push((*id, r, 23.0, st));
            out.hits.push((r, PanelTap::Field(*id, 0.0)));
            let mut x = r.right() + 16.0;
            for (b, (bw, _)) in btns.iter().zip(sizes) {
                put_act(out, b, Rect { x, y, w: bw, h });
                x += bw + 16.0;
            }
            // the note at the row's top (its 14 px margin below; align-items is stretch)
            for (i, l) in nlines.iter().enumerate() {
                out.ops.push(Op::Text { s: l.clone(), st: nst, at: [x, y + i as f32 * 17.0 * 1.5 + (17.0 * 1.5 - 17.0 * lh()) / 2.0], align: Align::Left, clip: None });
            }
            let _ = note;
        }
        SetItem::Piece { cover, artist, rest, tracks } => {
            // the sleeve 72, 16 beside it; the head (artist bold · year · folder faint), then the
            // tracks at 16 px: number (34, right, .55), title (— artist at .6), length (.55)
            let st = ui::style(16.0, 400, ui::FG);
            let line = 16.0 * lh();
            let rows = tracks.len() as f32 * (line + 4.0);
            let h = (line + 6.0 + rows).max(72.0);
            let y = f.place(0.0, h, 14.0);
            out.ops.push(Op::Fill { r: Rect { x: x0, y, w: 72.0, h: 72.0 }, radius: 4.0, colour: [0x22 as f32 / 255.0, 0x22 as f32 / 255.0, 0x22 as f32 / 255.0, 1.0] });
            out.ops.push(Op::Cover { r: Rect { x: x0, y, w: 72.0, h: 72.0 }, path: cover.clone(), fade: 1.0 });
            let bx = x0 + 72.0 + 16.0;
            let bw = (w - 88.0).max(0.0);
            let aw = ui::width(text, artist, &ui::style(16.0, 700, ui::FG));
            out.ops.push(Op::Text { s: artist.clone(), st: ui::style(16.0, 700, ui::FG), at: [bx, y], align: Align::Left, clip: None });
            out.ops.push(Op::Text { s: rest.clone(), st: ui::style(16.0, 400, [1.0, 1.0, 1.0, 0.8]), at: [bx + aw, y], align: Align::Left, clip: Some(Rect { x: bx, y, w: bw, h: line }) });
            let mut ty = y + line + 6.0;
            for t in tracks {
                let fst = ui::style(16.0, 400, [1.0, 1.0, 1.0, 0.55]);
                let nw = ui::width(text, &t.n, &fst);
                out.ops.push(Op::Text { s: t.n.clone(), st: fst, at: [bx + 34.0 - nw, ty + 2.0], align: Align::Left, clip: None });
                let dw = ui::width(text, &t.dur, &fst);
                out.ops.push(Op::Text { s: t.dur.clone(), st: fst, at: [bx + bw - dw, ty + 2.0], align: Align::Left, clip: None });
                let tx = bx + 34.0 + 10.0;
                let clip = Rect { x: tx, y: ty, w: (bw - 44.0 - dw - 10.0).max(0.0), h: line + 4.0 };
                out.ops.push(Op::Text { s: t.title.clone(), st, at: [tx, ty + 2.0], align: Align::Left, clip: Some(clip) });
                if let Some(a) = &t.artist {
                    let tw = ui::width(text, &t.title, &st);
                    out.ops.push(Op::Text { s: format!(" — {a}"), st: ui::style(16.0, 400, [1.0, 1.0, 1.0, 0.6]), at: [tx + tw, ty + 2.0], align: Align::Left, clip: Some(clip) });
                }
                ty += line + 4.0;
            }
            out.ops.push(Op::El { testid: "merge-piece", key: artist.clone(), r: Rect { x: x0, y, w, h }, text: artist.clone(), state: Vec::new() });
        }
        SetItem::Line { testid, key, lead, title, sub, now, score, btns, merge } => {
            // a flex row, 18 apart, centred down a 76-tall line, 19 px words; the score pushed right
            let st = ui::style(19.0, 400, ui::FG);
            let sst = ui::style(17.0, 400, [1.0, 1.0, 1.0, 0.45]);
            let small = ui::style(19.0 * 0.83, 400, ui::FG);
            let sizes: Vec<(f32, f32)> = btns.iter().map(|b| act_size(text, b)).collect();
            let bh = sizes.iter().map(|s| s.1).fold(0.0, f32::max);
            let btns_w: f32 = sizes.iter().map(|s| s.0 + 18.0).sum();
            let lead_w = match lead {
                Lead::None => 0.0,
                Lead::Dot(_) | Lead::Pulse(_) => 12.0 + 18.0,
                Lead::Thumb { .. } => 56.0 + 18.0,
                Lead::Tick { .. } => 22.0 + 18.0,
            };
            let score_w = score.as_ref().map_or(0.0, |(s, _)| ui::width(text, s, &sst) + 18.0);
            let arrow = "\u{2192}";
            let words_w = ui::width(text, title, &st) + now.as_ref().map_or(0.0, |n| 18.0 + ui::width(text, arrow, &st) + 18.0 + ui::width(text, n, &st));
            // a merge row's buttons go to a line of their own when the first cannot hold them
            let wrapped = *merge != Merge::No && lead_w + words_w + score_w + btns_w > w;
            // the words take what is left, and wrap in it (review B)
            let room = (w - lead_w - score_w - if wrapped { 0.0 } else { btns_w }).max(60.0);
            let tlines = if now.is_none() && ui::width(text, title, &st) > room + 0.5 { crate::panels::kit::lines(text, title, &st, room) } else { vec![title.clone()] };
            // the small line under it wraps too (a finding's detail, final review; the web's
            // <small> in its span does)
            let slines = match sub {
                Some(sb) if ui::width(text, sb, &small) > room + 0.5 => crate::panels::kit::lines(text, sb, &small, room),
                Some(sb) => vec![sb.clone()],
                None => Vec::new(),
            };
            let th = tlines.len() as f32 * 19.0 * lh() + slines.len() as f32 * small.size * lh();
            let l1 = if wrapped { th.max(17.0 * lh()) } else { th.max(bh) };
            // 76 at least, its hairline inside (box-sizing: border-box); a merge row holding more
            // has the 76 over it all, its first line only as tall as it is (review C)
            let min = if *merge == Merge::Holds { 0.0 } else { 75.0 };
            let h = if wrapped { (l1 + 18.0 + bh).max(min) } else { min.max(l1) };
            let y = f.place(0.0, h + if *merge != Merge::No { 0.0 } else { 1.0 }, if *merge == Merge::Holds { 18.0 } else { 0.0 });
            let mid = if wrapped { y + l1 / 2.0 } else { y + h / 2.0 };
            let mut x = x0;
            match lead {
                Lead::None => {}
                Lead::Dot(c) => out.ops.push(Op::Fill { r: Rect { x, y: mid - 6.0, w: 12.0, h: 12.0 }, radius: 6.0, colour: *c }),
                Lead::Pulse(c) => out.ops.push(Op::Pulse { r: Rect { x, y: mid - 6.0, w: 12.0, h: 12.0 }, radius: 6.0, colour: *c }),
                Lead::Thumb { path, tap } => {
                    let r = Rect { x, y: mid - 28.0, w: 56.0, h: 56.0 };
                    out.ops.push(Op::Fill { r, radius: 4.0, colour: [1.0, 1.0, 1.0, 0.06] });
                    if let Some(p) = path {
                        out.ops.push(Op::Cover { r, path: p.clone(), fade: 1.0 });
                    }
                    if let Some((t, id)) = tap {
                        out.ops.push(Op::El { testid: id, key: key.clone(), r, text: String::new(), state: Vec::new() });
                        out.hits.push((r, PanelTap::Settings(t.clone())));
                    }
                }
                Lead::Tick { on, tap } => {
                    let bx = Rect { x, y: mid - 11.0, w: 22.0, h: 22.0 };
                    tick_box(out, bx, *on);
                    out.ops.push(Op::El { testid: "lc-tick", key: key.clone(), r: bx, text: String::new(), state: vec![("checked", on.to_string())] });
                    // a finger-sized target round the box
                    out.hits.push((Rect { x: bx.x - 9.0, y: mid - 20.0, w: 40.0, h: 40.0 }, PanelTap::Settings(tap.clone())));
                }
            }
            x += lead_w;
            // the words: a title (and a small line under it), or a was → now pair
            let ty = mid - th / 2.0;
            let clip = Rect { x, y, w: room, h };
            for (i, l) in tlines.iter().enumerate() {
                out.ops.push(Op::Text { s: l.clone(), st, at: [x, ty + i as f32 * 19.0 * lh()], align: Align::Left, clip: Some(clip) });
            }
            for (i, l) in slines.iter().enumerate() {
                out.ops.push(Op::Text { s: l.clone(), st: small, at: [x, ty + tlines.len() as f32 * 19.0 * lh() + i as f32 * small.size * lh()], align: Align::Left, clip: Some(clip) });
            }
            if let Some(n) = now {
                let tw = ui::width(text, title, &st);
                let ax = x + tw + 18.0;
                out.ops.push(Op::Text { s: arrow.into(), st: ui::style(19.0, 400, [1.0, 1.0, 1.0, 0.4]), at: [ax, ty], align: Align::Left, clip: None });
                let aw = ui::width(text, arrow, &st);
                out.ops.push(Op::Text { s: n.clone(), st, at: [ax + aw + 18.0, ty], align: Align::Left, clip: None });
            }
            // the buttons: at the right end, or wrapped onto their own line from the left
            let mut right = x0 + w;
            if wrapped {
                let by = y + l1 + 18.0;
                let mut bx = x0;
                for (b, (bw, bhh)) in btns.iter().zip(&sizes) {
                    put_act(out, b, Rect { x: bx, y: by + (bh - bhh) / 2.0, w: *bw, h: *bhh });
                    bx += bw + 18.0;
                }
            } else {
                for (b, (bw, bhh)) in btns.iter().zip(&sizes).rev() {
                    let r = Rect { x: right - bw, y: mid - bhh / 2.0, w: *bw, h: *bhh };
                    put_act(out, b, r);
                    right = r.x - 18.0;
                }
            }
            if let Some((s, sid)) = score {
                let sw = ui::width(text, s, &sst);
                out.ops.push(Op::Text { s: s.clone(), st: sst, at: [right - sw, mid - 17.0 * lh() / 2.0], align: Align::Left, clip: None });
                if let Some(id) = sid {
                    out.ops.push(Op::El { testid: id, key: key.clone(), r: Rect { x: right - sw, y: mid - 17.0 * lh() / 2.0, w: sw, h: 17.0 * lh() }, text: s.clone(), state: Vec::new() });
                }
            }
            if *merge == Merge::No {
                out.ops.push(Op::Fill { r: Rect { x: x0, y: y + h, w, h: 1.0 }, radius: 0.0, colour: ui::LINE });
            }
            if let Some(t) = testid {
                out.ops.push(Op::El { testid: t, key: key.clone(), r: Rect { x: x0, y, w, h }, text: title.clone(), state: Vec::new() });
            }
        }
        SetItem::Chart(chart) => {
            let y = f.place(0.0, super::health::chart::height(chart), 22.0);
            super::health::chart::place(out, text, chart, x0, y, w);
        }
        SetItem::Windows(btns) => {
            let y = f.place(0.0, 34.0, 18.0);
            let mut x = x0;
            for b in btns {
                let (bw, bh) = act_size(text, b);
                put_act(out, b, Rect { x, y, w: bw, h: bh });
                x += bw + 6.0;
            }
        }
        SetItem::Facts(rows) => {
            // a grid: the terms' column as wide as the widest, 16 apart; rows 6 apart, 14 px
            let dt = ui::style(14.0, 400, [1.0, 1.0, 1.0, 0.55]);
            let col = rows.iter().map(|r| ui::width(text, &r.0, &dt)).fold(0.0, f32::max);
            let line = 14.0 * lh();
            let h = rows.len() as f32 * line + 6.0 * rows.len().saturating_sub(1) as f32;
            let y = f.place(0.0, h, 14.0);
            for (i, (term, value, bad)) in rows.iter().enumerate() {
                let ry = y + i as f32 * (line + 6.0);
                out.ops.push(Op::Text { s: term.clone(), st: dt, at: [x0, ry], align: Align::Left, clip: None });
                out.ops.push(Op::Text { s: value.clone(), st: ui::style(14.0, 400, if *bad { c(0xff6b5e, 1.0) } else { ui::FG }), at: [x0 + col + 16.0, ry], align: Align::Left, clip: None });
            }
            out.ops.push(Op::El { testid: "health-facts", key: String::new(), r: Rect { x: x0, y, w, h }, text: String::new(), state: Vec::new() });
        }
        SetItem::LogsHead { note, refresh } => {
            let (bw, bh) = act_size(text, refresh);
            let y = f.place(0.0, bh, 12.0);
            out.ops.push(Op::Text { s: note.clone(), st: ui::style(14.0, 400, [1.0, 1.0, 1.0, 0.6]), at: [x0, y + (bh - 14.0 * lh()) / 2.0], align: Align::Left, clip: None });
            put_act(out, refresh, Rect { x: x0 + w - bw, y, w: bw, h: bh });
        }
        SetItem::LogRow { level, when, message, first } => place_log_row(out, f, text, x0, w, level, when, message, *first),
        SetItem::Rule => {
            let y = f.place(0.0, 1.0, 0.0);
            out.ops.push(Op::Fill { r: Rect { x: x0, y, w, h: 1.0 }, radius: 0.0, colour: ui::LINE });
        }
        SetItem::Qr { url, size } => {
            // an inline svg: it sits on the line's baseline, the strut's descent under it
            let y = f.place(0.0, size + QR_DESCENT, 0.0);
            draw_qr(out, url, Rect { x: x0, y, w: *size, h: *size });
        }
        SetItem::Code { lead, code } => {
            // a p: the words at 16, the code bold at 1.6em, .08em apart, their baselines one
            let st = ui::style(16.0, 400, ui::FG);
            let cst = Style { letter_spacing_em: 0.08, ..ui::style(25.6, 700, ui::FG) };
            let h = 25.6 * lh();
            let y = f.place(16.0, h, 16.0);
            let lw = ui::width(text, lead, &st);
            let ly = y + (25.6 - 16.0) * BASELINE;
            out.ops.push(Op::Text { s: lead.clone(), st, at: [x0, ly], align: Align::Left, clip: None });
            let cw = ui::width(text, code, &cst);
            out.ops.push(Op::Text { s: code.clone(), st: cst, at: [x0 + lw, y], align: Align::Left, clip: None });
            out.ops.push(Op::El { testid: "pairing-code", key: String::new(), r: Rect { x: x0 + lw, y, w: cw, h }, text: code.clone(), state: Vec::new() });
        }
        SetItem::Devices(list) => {
            // a ul (16 above and below, 40 in, a disc each): the name, the button straight after it
            let st = ui::style(16.0, 400, ui::FG);
            let row_h = list.iter().map(|(_, a)| act_size(text, a).1).fold(16.0 * lh(), f32::max);
            let y = f.place(16.0, row_h * list.len() as f32, 16.0);
            for (i, (name, a)) in list.iter().enumerate() {
                let ly = y + i as f32 * row_h;
                let lx = x0 + 40.0;
                out.ops.push(Op::Fill { r: Rect { x: lx - 15.0, y: ly + row_h / 2.0 - 2.5, w: 5.0, h: 5.0 }, radius: 2.5, colour: ui::FG });
                let nw = ui::width(text, name, &st);
                out.ops.push(Op::Text { s: name.clone(), st, at: [lx, ly + (row_h - 16.0 * lh()) / 2.0], align: Align::Left, clip: None });
                let (bw, bh) = act_size(text, a);
                put_act(out, a, Rect { x: lx + nw, y: ly + (row_h - bh) / 2.0, w: bw, h: bh });
            }
        }
        SetItem::BtList(rows) => {
            // a grid 6 apart, 8 above and below; each row a wrapping flex line 8 apart: the
            // name taking what is left, its buttons at the right, its codecs on a line under them
            let hs: Vec<f32> = rows.iter().map(|r| 40.0 + codec_h(&r.codecs)).collect();
            let total = hs.iter().sum::<f32>() + 6.0 * (rows.len().max(1) - 1) as f32;
            let mut y = f.place(8.0, total, 8.0);
            for (r, h) in rows.iter().zip(hs) {
                place_bt_row(out, text, r, x0, y, w);
                y += h + 6.0;
            }
        }
        SetItem::Corner(btns) => {
            // a row ending at the ✕, 12 apart: 58 tall, at least 58 wide, 16 padding, radius 29
            let mut right = close.x - 12.0;
            for b in btns.iter().rev() {
                let (fill, fg) = corner_colours(b);
                let bw = if b.armed { (ui::width(text, b.kind.armed_text(), &ui::style(18.0, 700, fg)) + 32.0).max(58.0) } else { 58.0 };
                let r = Rect { x: right - bw, y: close.y, w: bw, h: 58.0 };
                out.ops.push(Op::Fill { r, radius: 29.0, colour: fill });
                if b.armed {
                    out.ops.push(Op::Text { s: b.kind.armed_text().into(), st: ui::style(18.0, 700, fg), at: [r.x + r.w / 2.0, r.y + r.h / 2.0], align: Align::Centre, clip: None });
                } else {
                    for (i, p) in power_icon(b.kind, [r.x + r.w / 2.0, r.y + r.h / 2.0], 24.0).into_iter().enumerate() {
                        // the arrow's corner is mitred (SVG's default join); the arc's are round
                        out.ops.push(Op::Stroke { pts: p, width: 2.4, colour: fg, miter: i == 1 });
                    }
                }
                out.ops.push(Op::El { testid: b.kind.testid(), key: String::new(), r, text: if b.armed { b.kind.armed_text().into() } else { String::new() }, state: vec![("armed", b.armed.to_string())] });
                out.hits.push((r, PanelTap::Settings(b.tap.clone())));
                right = r.x - 12.0;
            }
        }
    }
}

/// The strut's descent under an inline picture on a 16 px line.
const QR_DESCENT: f32 = 4.0;
/// How far down a 16 px line's words sit on a taller line with the same baseline, per px taller.
const BASELINE: f32 = 0.9;
/// A codec line's height (.bt-codec min-height).
const CODEC_H: f32 = 44.0;

/// A QR of `url` in `r`: white, its dark modules on it, each row's runs as one box, snapped to
/// whole pixels (shape-rendering: crispEdges).
pub fn draw_qr(out: &mut Laid, url: &str, r: Rect) {
    out.ops.push(Op::Fill { r, radius: 0.0, colour: [1.0; 4] });
    let Some((side, m)) = super::devices::qr_modules(url) else { return };
    let k = r.w / side as f32;
    let at = |i: usize| (i as f32 * k).round();
    for y in 0..side {
        let mut x = 0;
        while x < side {
            if !m[y * side + x] {
                x += 1;
                continue;
            }
            let x1 = (x..side).find(|&e| !m[y * side + e]).unwrap_or(side);
            out.ops.push(Op::Fill { r: Rect { x: r.x + at(x), y: r.y + at(y), w: at(x1) - at(x), h: at(y + 1) - at(y) }, radius: 0.0, colour: [0.0, 0.0, 0.0, 1.0] });
            x = x1;
        }
    }
    out.ops.push(Op::El { testid: "pairing-qr-code", key: String::new(), r, text: url.into(), state: Vec::new() });
}

/// What a row's codec line adds under its buttons (8 apart).
fn codec_h(c: &Option<Codecs>) -> f32 {
    match c {
        None => 0.0,
        Some(Codecs::Nothing) => 8.0 + 16.0 * lh(),
        Some(Codecs::Boxes { .. }) => 8.0 + CODEC_H,
    }
}

/// A Bluetooth row at `y`, `w` wide.
fn place_bt_row(out: &mut Laid, text: &mut Text, r: &BtRow, x0: f32, y: f32, w: f32) {
    let st = ui::style(16.0, 400, ui::FG);
    let faint = ui::style(16.0, 400, [1.0, 1.0, 1.0, 0.7]);
    let sizes: Vec<(f32, f32)> = r.btns.iter().map(|b| act_size(text, b)).collect();
    let bw: f32 = sizes.iter().map(|s| s.0 + 8.0).sum();
    let ty = y + (40.0 - 16.0 * lh()) / 2.0;
    let name_w = (w - bw).max(0.0);
    out.ops.push(Op::Text { s: r.name.clone(), st, at: [x0, ty], align: Align::Left, clip: Some(Rect { x: x0, y, w: name_w, h: 40.0 }) });
    if let Some(s) = &r.state {
        let nw = ui::width(text, &r.name, &st);
        out.ops.push(Op::Text { s: s.clone(), st: faint, at: [x0 + nw, ty], align: Align::Left, clip: Some(Rect { x: x0, y, w: name_w, h: 40.0 }) });
    }
    let mut x = x0 + w - bw + 8.0;
    for (b, (bw, bh)) in r.btns.iter().zip(sizes) {
        put_act(out, b, Rect { x, y: y + (40.0 - bh) / 2.0, w: bw, h: bh });
        x += bw + 8.0;
    }
    let mut h = 40.0;
    match &r.codecs {
        None => {}
        // a plain p.bt-codecs (margin 0): one line of words (review C)
        Some(Codecs::Nothing) => {
            out.ops.push(Op::Text { s: "No codec to choose".into(), st, at: [x0, y + 48.0], align: Align::Left, clip: None });
            h += codec_h(&r.codecs);
        }
        Some(Codecs::Boxes { testid, boxes, other }) => {
            let cy = y + 48.0;
            let mid = cy + CODEC_H / 2.0;
            let mut x = x0;
            for b in boxes {
                // the label: 4 in, the 24 px box, 10, the name, 12 after; "(default)" straight on
                let fade = if b.disabled { 0.5 } else { 1.0 };
                let bx = Rect { x: x + 4.0, y: mid - 12.0, w: 24.0, h: 24.0 };
                if b.on {
                    out.ops.push(Op::Fill { r: bx, radius: 3.0, colour: [1.0, 1.0, 1.0, fade] });
                    out.ops.push(Op::Stroke { pts: vec![[bx.x + 5.5, bx.y + 12.5], [bx.x + 10.0, bx.y + 17.0], [bx.x + 18.5, bx.y + 7.0]], width: 2.8, colour: c(0x121215, fade), miter: false });
                } else {
                    out.ops.push(Op::Fill { r: bx, radius: 3.0, colour: [1.0, 1.0, 1.0, 0.06 * fade] });
                    out.ops.push(Op::Border { r: bx, radius: 3.0, colour: [1.0, 1.0, 1.0, 0.5 * fade] });
                }
                let lw = ui::width(text, b.label, &st);
                out.ops.push(Op::Text { s: b.label.into(), st, at: [bx.right() + 10.0, mid - 16.0 * lh() / 2.0], align: Align::Left, clip: None });
                let label = Rect { x, y: cy, w: 4.0 + 24.0 + 10.0 + lw + 12.0, h: CODEC_H };
                let mut state = vec![("checked", b.on.to_string())];
                if b.disabled {
                    state.push(("disabled", "true".into()));
                }
                out.ops.push(Op::El { testid: b.testid, key: r.key.clone(), r: label, text: b.label.into(), state });
                if !b.disabled {
                    out.hits.push((label, PanelTap::Settings(b.tap.clone())));
                }
                x = label.right();
                if b.default {
                    out.ops.push(Op::Text { s: "(default)".into(), st: faint, at: [x, mid - 16.0 * lh() / 2.0], align: Align::Left, clip: None });
                    x += ui::width(text, "(default)", &faint);
                }
                x += 12.0;
            }
            if *other {
                out.ops.push(Op::Text { s: "Now: another codec".into(), st: faint, at: [x, mid - 16.0 * lh() / 2.0], align: Align::Left, clip: None });
            }
            out.ops.push(Op::El { testid, key: r.key.clone(), r: Rect { x: x0, y: cy, w, h: CODEC_H }, text: String::new(), state: Vec::new() });
            h += 8.0 + CODEC_H;
        }
    }
    out.ops.push(Op::El { testid: r.testid, key: r.key.clone(), r: Rect { x: x0, y, w, h }, text: r.name.clone(), state: Vec::new() });
}

/// A Dev row: a hairline above, 10 padding, the label column 300 wide, the controls 18 beyond it,
/// wrapping 8 apart, each line as tall as its tallest, everything centred down the row.
#[allow(clippy::too_many_arguments)]
fn place_row(out: &mut Laid, f: &mut Flow, x0: f32, w: f32, text: &mut Text, testid: Option<&'static str>, label: &str, hint: Option<&str>, ctls: &[Ctl]) {
    let lst = ui::style(15.0, 400, ui::FG);
    let hst = ui::style(12.0, 400, [1.0, 1.0, 1.0, 0.55]);
    // the label column is 300 wide (flex 0 0 300px): its words wrap inside it
    let wrap = |text: &mut Text, s: &str, st: &Style| if ui::width(text, s, st) <= 300.0 { vec![s.to_string()] } else { crate::panels::kit::lines(text, s, st, 300.0) };
    let label_lines = wrap(text, label, &lst);
    let hint_lines = hint.map(|h| wrap(text, h, &hst)).unwrap_or_default();
    let label_h = label_lines.len() as f32 * 15.0 * lh() + if hint_lines.is_empty() { 0.0 } else { 3.0 + hint_lines.len() as f32 * 12.0 * lh() };
    let pst = ui::style(14.0, 400, ui::FG);
    let cx0 = x0 + 300.0 + 18.0;
    let cw = (w - 318.0).max(60.0);
    let size = |text: &mut Text, c: &Ctl| -> (f32, f32) {
        match c {
            Ctl::Pill { label, .. } => (ui::width(text, label, &pst) + 28.0 + 2.0, 40.0),
            Ctl::Picker { label, widest, .. } => (widest.iter().chain(std::iter::once(label)).map(|l| ui::width(text, l, &pst)).fold(0.0, f32::max) + 28.0 + 2.0 + 18.0, 40.0),
            Ctl::Word(s) => (ui::width(text, s, &ui::style(16.0, 400, ui::FG)), 16.0 * lh()),
            Ctl::Field { .. } => (180.0, 40.0),
            Ctl::Range { .. } => (RANGE_W + 14.0 + ui::width(text, "+10", &pst).ceil(), 40.0),
        }
    };
    let sizes: Vec<(f32, f32)> = ctls.iter().map(|c| size(text, c)).collect();
    let mut lines: Vec<Vec<usize>> = vec![Vec::new()];
    let mut x = 0.0;
    for (i, (cw_i, _)) in sizes.iter().enumerate() {
        if x > 0.0 && x + cw_i > cw {
            lines.push(Vec::new());
            x = 0.0;
        }
        lines.last_mut().unwrap().push(i);
        x += cw_i + 8.0;
    }
    let line_h: Vec<f32> = lines.iter().map(|l| l.iter().map(|i| sizes[*i].1).fold(0.0, f32::max)).collect();
    let ctl_h = line_h.iter().sum::<f32>() + 8.0 * line_h.len().saturating_sub(1) as f32;
    let inner = label_h.max(ctl_h);
    let y = f.place(0.0, 1.0 + 10.0 + inner + 10.0, 0.0);
    out.ops.push(Op::Fill { r: Rect { x: x0, y, w, h: 1.0 }, radius: 0.0, colour: ui::LINE });
    let top = y + 1.0 + 10.0;
    let ly = top + (inner - label_h) / 2.0;
    for (i, l) in label_lines.iter().enumerate() {
        out.ops.push(Op::Text { s: l.clone(), st: lst, at: [x0, ly + i as f32 * 15.0 * lh()], align: Align::Left, clip: None });
    }
    let hy = ly + label_lines.len() as f32 * 15.0 * lh() + 3.0;
    for (i, l) in hint_lines.iter().enumerate() {
        out.ops.push(Op::Text { s: l.clone(), st: hst, at: [x0, hy + i as f32 * 12.0 * lh()], align: Align::Left, clip: None });
    }
    if let Some(t) = testid {
        out.ops.push(Op::El { testid: t, key: String::new(), r: Rect { x: x0, y, w, h: inner + 21.0 }, text: label.into(), state: Vec::new() });
    }
    let mut cy = top + (inner - ctl_h) / 2.0;
    for (l, row_h) in lines.iter().zip(&line_h) {
        let mut x = cx0;
        for i in l {
            let (bw, bh) = sizes[*i];
            let r = Rect { x, y: cy + (row_h - bh) / 2.0, w: bw, h: bh };
            match &ctls[*i] {
                Ctl::Pill { label, testid, active, tap } => {
                    let (fill, border) = if *active { ([1.0, 1.0, 1.0, 0.14], [1.0, 1.0, 1.0, 0.45]) } else { (FAINT, ui::LINE) };
                    out.ops.push(Op::Fill { r, radius: 20.0, colour: fill });
                    out.ops.push(Op::Border { r, radius: 20.0, colour: border });
                    out.ops.push(Op::Text { s: label.clone(), st: pst, at: [r.x + r.w / 2.0, r.y + r.h / 2.0], align: Align::Centre, clip: None });
                    if let Some(t) = testid {
                        out.ops.push(Op::El { testid: t, key: String::new(), r, text: label.clone(), state: vec![("pressed", active.to_string())] });
                    }
                    out.hits.push((r, PanelTap::Settings(tap.clone())));
                }
                Ctl::Picker { label, value, testid, key, tap, .. } => {
                    out.ops.push(Op::Fill { r, radius: 20.0, colour: FAINT });
                    out.ops.push(Op::Border { r, radius: 20.0, colour: ui::LINE });
                    out.ops.push(Op::Text { s: label.clone(), st: pst, at: [r.x + 15.0, r.y + (r.h - 14.0 * lh()) / 2.0], align: Align::Left, clip: None });
                    out.ops.push(Op::Text { s: "\u{25BE}".into(), st: ui::style(12.0, 400, [1.0, 1.0, 1.0, 0.7]), at: [r.right() - 15.0 - 6.0, r.y + r.h / 2.0], align: Align::Centre, clip: None });
                    if let Some(t) = testid {
                        out.ops.push(Op::El { testid: t, key: key.clone(), r, text: label.clone(), state: vec![("value", value.clone())] });
                    }
                    out.hits.push((r, PanelTap::Settings(tap.clone())));
                }
                Ctl::Word(s) => out.ops.push(Op::Text { s: s.clone(), st: ui::style(16.0, 400, ui::FG), at: [r.x, r.y], align: Align::Left, clip: None }),
                Ctl::Field { id, placeholder, testid } => {
                    out.ops.push(Op::Fill { r, radius: 20.0, colour: FAINT });
                    out.ops.push(Op::Border { r, radius: 20.0, colour: ui::LINE });
                    out.ops.push(Op::Field { id: *id, r, pad: 15.0, st: pst, placeholder, testid });
                    out.fields.push((*id, r, 15.0, pst));
                    out.hits.push((r, PanelTap::Field(*id, 0.0)));
                }
                Ctl::Range { testid, value, min, max, readout, slider } => {
                    // the spine width's track and thumb, in the row's own line
                    let t = Rect { x: r.x, y: r.y, w: RANGE_W, h: r.h };
                    let frac = ((value - min) / (max - min).max(1.0)).clamp(0.0, 1.0);
                    out.ops.push(Op::Fill { r: Rect { x: t.x, y: t.y + (t.h - 4.0) / 2.0, w: t.w, h: 4.0 }, radius: 2.0, colour: [1.0, 1.0, 1.0, 0.14] });
                    let cx = t.x + 11.0 + frac * (t.w - 22.0);
                    out.ops.push(Op::Fill { r: Rect { x: cx - 11.0, y: t.y + (t.h - 22.0) / 2.0, w: 22.0, h: 22.0 }, radius: 11.0, colour: ACCENT });
                    out.ops.push(Op::Text { s: readout.clone(), st: pst, at: [t.right() + 14.0, r.y + (r.h - 14.0 * lh()) / 2.0], align: Align::Left, clip: None });
                    out.ops.push(Op::El { testid, key: String::new(), r: t, text: readout.clone(), state: vec![("value", value.to_string()), ("valuetext", readout.clone())] });
                    out.hits.push((t, PanelTap::Settings(SetTap::SlideAt { x0: t.x + 11.0, w: t.w - 22.0, slider: slider.clone() })));
                }
            }
            x += bw + 8.0;
        }
        cy += row_h + 8.0;
    }
}

/// An open picker (ruling 2): its options, the current one, what a choice does.
#[derive(Clone, Debug, PartialEq)]
pub struct PickerOpen {
    pub testid: &'static str,
    pub options: Vec<(String, String)>,
    pub current: String,
    pub id: super::PickerId,
}

/// The picker's grid in screen coordinates: 6 columns when there are more than 12 options, else
/// one; each option a 40-tall cell; on a dark card centred on the screen. Its options' boxes and
/// values.
pub fn picker_cells(m: &crate::geom::Metrics, text: &mut Text, p: &PickerOpen) -> (Rect, Vec<(Rect, String)>) {
    let st = ui::style(14.0, 400, ui::FG);
    let cols = if p.options.len() > 12 { 6 } else { 1 };
    let rows = p.options.len().div_ceil(cols);
    let cell_w = p.options.iter().map(|o| ui::width(text, &o.1, &st)).fold(0.0, f32::max).max(52.0) + 28.0;
    let (gw, gh) = (cols as f32 * cell_w + (cols - 1) as f32 * 4.0, rows as f32 * 40.0 + (rows.max(1) - 1) as f32 * 4.0);
    let card = Rect { x: (m.w - gw) / 2.0 - 8.0, y: ((m.h - gh) / 2.0 - 8.0).max(8.0), w: gw + 16.0, h: gh + 16.0 };
    let cells = p.options.iter().enumerate().map(|(i, o)| (Rect { x: card.x + 8.0 + (i % cols) as f32 * (cell_w + 4.0), y: card.y + 8.0 + (i / cols) as f32 * 44.0, w: cell_w, h: 40.0 }, o.0.clone())).collect();
    (card, cells)
}

/// Draw the open picker over the page: a dim, the card, the options (the current one lit).
pub fn draw_picker(scene: &mut crate::scene::Scene, text: &mut Text, mut gpu: Option<&mut crate::gpu::Gpu>, m: &crate::geom::Metrics, p: &PickerOpen) {
    let (card, cells) = picker_cells(m, text, p);
    ui::fill(scene, Rect { x: 0.0, y: 0.0, w: m.w, h: m.h }, 0.0, [0.0, 0.0, 0.0, 0.5]);
    ui::fill(scene, card, 12.0, [0x1c as f32 / 255.0, 0x1c as f32 / 255.0, 0x22 as f32 / 255.0, 1.0]);
    ui::border(scene, card, 12.0, ui::LINE);
    let st = ui::style(14.0, 400, ui::FG);
    let track = scene.tracking();
    for ((r, v), o) in cells.iter().zip(&p.options) {
        let on = *v == p.current;
        ui::fill(scene, *r, 20.0, if on { [1.0, 1.0, 1.0, 0.14] } else { FAINT });
        if on {
            ui::border(scene, *r, 20.0, [1.0, 1.0, 1.0, 0.45]);
        }
        let l = text.layout(&o.1, &st, None);
        text.draw_centred(scene, gpu.as_deref_mut(), &l, [r.x + r.w / 2.0, r.y + r.h / 2.0], crate::text::Rotate::None, None);
        if track {
            let mut s = serde_json::Map::new();
            s.insert("selected".into(), on.into());
            scene.element(crate::scene::Element { testid: "picker-option", key: v.clone(), rect: *r, text: o.1.clone(), state: s });
        }
    }
    if track {
        scene.element(crate::scene::Element { testid: "picker", key: p.testid.into(), rect: card, text: String::new(), state: Default::default() });
    }
}

/// What a tap at (x, y) does to the open picker: a choice, or None (outside: it closes).
pub fn picker_hit(m: &crate::geom::Metrics, text: &mut Text, p: &PickerOpen, x: f32, y: f32) -> Option<String> {
    picker_cells(m, text, p).1.into_iter().find(|(r, _)| r.contains(x, y)).map(|(_, v)| v)
}

/// A corner button's fill and colour (theme.css .settings-power, .is-restart, .armed).
fn corner_colours(b: &CornerBtn) -> ([f32; 4], [f32; 4]) {
    let c = |r: u8, g: u8, b: u8, a: f32| [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0, a];
    match (b.kind, b.armed) {
        (CornerKind::Power, false) => (c(255, 90, 80, 0.14), c(0xff, 0x6a, 0x5a, 1.0)),
        (CornerKind::Power, true) => (c(0xe0, 0x38, 0x2c, 1.0), [1.0; 4]),
        (CornerKind::Restart, false) => (c(232, 176, 75, 0.14), c(0xe8, 0xb0, 0x4b, 1.0)),
        (CornerKind::Restart, true) => (c(0xc9, 0x8a, 0x1c, 1.0), [1.0; 4]),
    }
}

/// PowerIcon.tsx as strokes, `size` px square about `c` (its 24-unit viewBox scaled).
pub fn power_icon(kind: CornerKind, c: [f32; 2], size: f32) -> Vec<Vec<[f32; 2]>> {
    let k = size / 24.0;
    let p = |x: f32, y: f32| [c[0] + (x - 12.0) * k, c[1] + (y - 12.0) * k];
    // an arc of radius 7.5 about (12, 12.75) for power, (12, 12) for restart, as points
    let arc = |cx: f32, cy: f32, from: f32, to: f32| -> Vec<[f32; 2]> { (0..=24).map(|i| from + (to - from) * i as f32 / 24.0).map(|a| p(cx + 7.5 * a.cos(), cy + 7.5 * a.sin())).collect() };
    match kind {
        CornerKind::Power => {
            // M7.05 6.4 a7.5 7.5 0 1 0 9.9 0: the long way round below, about (12, 12.03)
            let cy = 6.4 + (7.5f32 * 7.5 - 4.95 * 4.95).sqrt();
            let a0 = (6.4 - cy).atan2(7.05 - 12.0);
            let a1 = (6.4 - cy).atan2(16.95 - 12.0);
            // the large arc, sweep 0: angles falling from the left end, round the bottom
            vec![arc(12.0, cy, a0, a1 - std::f32::consts::TAU), vec![p(12.0, 3.0), p(12.0, 11.0)]]
        }
        CornerKind::Restart => {
            // M19.5 12 a7.5 7.5 0 1 1 -2.2 -5.3: from the right, the long way round to the top right
            let a1 = (6.7f32 - 12.0).atan2(17.3 - 12.0);
            vec![arc(12.0, 12.0, 0.0, a1 + std::f32::consts::TAU), vec![p(19.5, 4.0), p(19.5, 8.5), p(15.0, 8.5)]]
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn side_by_side_a_line_is_as_tall_as_the_face_s_normal_line_height() {
        // CSS line-height: normal is the face's own (Liberation Sans 1.149 on the Pi), not 1.2
        let mut text = Text::new(1.0);
        let nlh = text.normal_line_height();
        assert!((nlh - 1.2).abs() > 0.005, "this machine's face differs from 1.2: {nlh}");
        let items = vec![crate::panels::kit::Item::Set(SetItem::Para { text: "One line".into(), testid: Some("p"), look: ParaLook::HealthNote })];
        let laid = crate::panels::kit::layout(&crate::geom::metrics(1600.0, 720.0, 1.0, "auto"), &items, crate::panels::kit::Density::Normal, &mut text, "x");
        let r = laid.ops.iter().find_map(|o| if let Op::El { testid: "p", r, .. } = o { Some(*r) } else { None }).unwrap();
        assert!((r.h - 14.0 * nlh).abs() < 0.01, "{} vs {}", r.h, 14.0 * nlh);
    }

    #[test]
    fn side_by_side_a_classless_button_is_chromium_s_own() {
        // -webkit-small-control: 13.33 px in the face Chromium's kiosk picks, which has Arial's
        // widths (Liberation Sans, the wall's own sans: "Add a share…" measured 84 px on the Pi,
        // where DejaVu Sans would be 93), padding 1 6, a 2 px border
        let a = Act::new("Cancel", None, SetTap::Inert).look(ActLook::Native);
        let (st, ..) = act_look(&a);
        assert_eq!(st.family, None, "the wall's sans");
        let mut text = Text::new(1.0);
        let (w, _) = act_size(&mut text, &a);
        assert!((w - (ui::width(&mut text, "Cancel", &st) + 2.0 * 6.0 + 2.0 * 2.0)).abs() < 0.01, "{w}");
    }

    #[test]
    fn side_by_side_the_colour_swatch_is_crimson_and_the_neon_label_glows() {
        // .bookend-swatch[data-bookend-style="colour"] .bs-end { background: #c2185b }
        let face = swatch_face("colour", 22.0, [0.0, 92.0]);
        assert!(face.iter().all(|(_, col)| (col[0] - 0xc2 as f32 / 255.0).abs() < 0.01 && (col[2] - 0x5b as f32 / 255.0).abs() < 0.01), "{:?}", face[0].1);
        let mut out = Laid::default();
        put_extra(&mut out, &CardExtra::Bookend("neon".into()), Rect { x: 0.0, y: 0.0, w: 100.0, h: 92.0 });
        let labels: Vec<[f32; 4]> = out.ops.iter().filter_map(|o| if let Op::VText { st, .. } = o { Some(st.colour) } else { None }).collect();
        assert!(labels.len() > 1, "a pink glow under the label");
        let top = labels.last().unwrap();
        assert!((top[0] - 1.0).abs() < 0.01 && (top[1] - 0xe3 as f32 / 255.0).abs() < 0.01, "#ffe3f2 on top: {top:?}");
    }

    #[test]
    fn review_c_a_log_message_wraps_as_pre_wrap_and_break_word() {
        // ten columns: spaces kept, a long token broken, a trailing newline dropped
        assert_eq!(pre_wrap("  two  spaces", 10), vec!["  two  ".to_string(), "spaces".to_string()]);
        assert_eq!(pre_wrap("abcdefghijklmnopqrstuvwxyz", 10), vec!["abcdefghij".to_string(), "klmnopqrst".to_string(), "uvwxyz".to_string()]);
        assert_eq!(pre_wrap("a\nb\n", 10), vec!["a".to_string(), "b".to_string()]);
        assert_eq!(pre_wrap("a\n\nb", 10), vec!["a".to_string(), String::new(), "b".to_string()]);
        assert!(pre_wrap("", 10).is_empty());
    }

    #[test]
    fn a_long_log_message_shows_whole() {
        // review C's ruling, pinned (stage 8 audit): no 260 px cap, every line drawn
        let mut text = Text::new(1.0);
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let message = (0..40).map(|i| format!("line {i}")).collect::<Vec<_>>().join("\n");
        let items = [crate::panels::kit::Item::Set(SetItem::LogRow { level: "error".into(), when: "now".into(), message, first: true })];
        let laid = crate::panels::kit::layout(&m, &items, crate::panels::kit::Density::Normal, &mut text, "settings-close");
        let lines: Vec<f32> = laid.ops.iter().filter_map(|o| match o { Op::Text { s, at, .. } if s.starts_with("line ") => Some(at[1]), _ => None }).collect();
        assert_eq!(lines.len(), 40);
        assert!(lines[39] - lines[0] > 260.0, "taller than the web's box: {}", lines[39] - lines[0]);
    }

    #[test]
    fn review_b_the_lightbox_is_80_percent_of_the_short_side_centred() {
        let r = lightbox_rect(1600.0, 720.0);
        assert_eq!((r.w, r.h, r.x, r.y), (576.0, 576.0, 512.0, 72.0));
        let sh = lightbox_shadow(r);
        assert_eq!(sh.len(), 6);
        assert!(sh.iter().all(|(s, ..)| s.y + s.h / 2.0 > r.y + r.h / 2.0), "dropped 20 px");
    }

    #[test]
    fn review_a_a_board_swatch_has_its_own_picture_id() {
        // the shelf's board_job is job_id("board:oak"): dropping the swatch must not drop it
        let j = pic_job(&Pic::Board("oak".into()), 1.0);
        assert_eq!(j.path, "board:oak");
        assert_ne!(j.id, crate::art::job_id("board:oak"));
    }

    #[test]
    fn review_a_the_brass_swatch_plate_is_its_16_and_the_label_inks_are_the_shelf_s() {
        // the face is scaled to the swatch's end width, not made at it (brass's plate is
        // spine_w - 10 wide)
        let quads = swatch_face("brass", 16.0, [100.0, 200.0]);
        let xs: Vec<f32> = quads.iter().flat_map(|q| q.0.iter().map(|p| p[0])).collect();
        let (lo, hi) = (xs.iter().cloned().fold(f32::MAX, f32::min), xs.iter().cloned().fold(f32::MIN, f32::max));
        assert!((hi - lo - 16.0).abs() < 0.6, "{lo}..{hi}");
        assert_eq!(crate::titles::bookend_ink("divider").0, [0x2a, 0x24, 0x1a]);
        assert_eq!(crate::titles::bookend_ink("marble").0, [0x6d, 0x6a, 0x63]);
    }
}
