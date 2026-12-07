//! The Play Queue (FA.1; the player inventory's F9.1–F9.8), built from the player state with no
//! fetch: "Play Queue", "N tracks queued" and Clear list, then a row for each entry from the
//! current one on — its title over its artist (" · playing" on the first while it plays), its
//! time, ↺ on the playing row and ✕ on every row.
//!
//! Top 20 and Starred songs are drawn from the pieces here, as the web's views share the queue's
//! CSS: the actions column with its one square button, the empty note, and a list of rows filling
//! the pane (`.track-pane.station`: no head above it), each row its own small grid.

use super::{draw_title, pane_list, title_lines, Ctx, View, ViewNews, ViewTap, TITLE_H};
use crate::calls::{Call, CallTag};
use crate::format::mmss;
use crate::geom::Rect;
use crate::layout::{Col, Jewel};
use crate::list::VList;
use crate::server::model::{PlayerState, QueueEntry};
use crate::text::{Style, Text};
use crate::ui;
use serde_json::json;

/// The count under the title (`.station-home`: 16 px at .45); its 10 px top margin folds into the
/// title's 16.
const COUNT_SIZE: f32 = 16.0;
const COUNT_GAP: f32 = 16.0;
/// `.playlist-actions`, 16 below. Its button is `.album-actions button` in gl-open under
/// `.playlist-actions button`: at least 60 tall, padding 13×22 inside a 1 px --line border, 12 px
/// corners, white at .06, 15 px / 700; its 12 px bottom margin stays inside the flex row.
const ACTIONS_GAP: f32 = 16.0;
const SQUARE_H: f32 = 60.0;
const SQUARE_PAD: f32 = 22.0;
const SQUARE_RADIUS: f32 = 12.0;
const SQUARE_MARGIN: f32 = 12.0;
/// The note in place of an empty list (`.empty` has no rule here: the page's 16 px white).
const EMPTY_SIZE: f32 = 16.0;
/// A row (`.queue-track`, `.top-track`): 10 above and below, 14 between its columns, a 1 px
/// --line border under it; the sub line 15 px at .55.
const ROW_PAD: f32 = 10.0;
const COL_GAP: f32 = 14.0;
const BORDER: f32 = 1.0;
const SUB_SIZE: f32 = 15.0;
/// `.queue-track-btn`: 40 px round, white at .08, its glyph 18 px.
const ROUND: f32 = 40.0;
/// Chrome's own button in the dark scheme (Starred's ✚ sets only its colour and size): a grey
/// face with 2 px corners, padding 1×6 inside a 2 px border; disabled, the face at .3.
const PLAIN_FACE: [f32; 3] = [107.0 / 255.0, 107.0 / 255.0, 107.0 / 255.0];
const PLAIN_PAD_X: f32 = 6.0;
const PLAIN_PAD_Y: f32 = 1.0;
const PLAIN_BORDER: f32 = 2.0;
const PLAIN_RADIUS: f32 = 2.0;
const PLAIN_DISABLED: f32 = 0.3;

/// A line's height at the browser's normal line height, as the wall lays out one line.
fn line_h(size: f32) -> f32 {
    size * 1.2
}

pub(super) fn white(a: f32) -> [f32; 4] {
    [1.0, 1.0, 1.0, a]
}

/// `st` at `a` of its alpha (a missing row is drawn at .4).
fn ink(st: &Style, a: f32) -> Style {
    let c = st.colour;
    Style { colour: [c[0], c[1], c[2], c[3] * a], ..*st }
}

/// One call, answered by the player's state as it changes (the web ignores the response).
pub(super) fn one(c: Call) -> ViewTap {
    ViewTap::Calls(CallTag::None, vec![c])
}

/// `s` broken into lines no wider than `w`, as a block of text wraps; none for an empty string.
fn wrapped(text: &mut Text, s: &str, st: &Style, w: f32) -> Vec<String> {
    if s.is_empty() {
        return Vec::new();
    }
    // the advance estimate, not shaping: every row is laid out at once (review D)
    if text.estimate_width(s, st) <= w {
        return vec![s.to_string()];
    }
    ui::wrap_estimated(text, &[(s, *st)], w).iter().map(|l| l.iter().map(|w| w.0.as_str()).collect::<Vec<_>>().join(" ")).collect()
}

/// The actions column the three lists share: the title, the count under it, and the one button
/// (`.playlist-actions`) when there is something to act on. The button's box (empty without one).
pub(super) fn draw_column(cx: &mut Ctx, j: &Jewel, title: &str, count: &str, action: Option<(&str, &'static str)>) -> Rect {
    draw_column_actions(cx, j, title, count, action.as_slice()).first().copied().unwrap_or_default()
}

/// The column with its buttons, one under the other (Top 20: Play all and Clear list); their rects.
pub(super) fn draw_column_actions(cx: &mut Ctx, j: &Jewel, title: &str, count: &str, actions: &[(&str, &'static str)]) -> Vec<Rect> {
    let clip = cx.actions_part();
    let (x, w) = j.actions_content();
    let lines = title_lines(cx.text, title, w);
    let th = TITLE_H * lines.len() as f32;
    let k = actions.len() as f32;
    let action_h = if actions.is_empty() { 0.0 } else { ACTIONS_GAP + k * (SQUARE_H + SQUARE_MARGIN) };
    let mut col = Col { x, y: j.actions_top(th + COUNT_GAP + line_h(COUNT_SIZE) + action_h), w };
    let t = col.take(th, COUNT_GAP);
    draw_title(cx, &lines, title, t.x, t.y, t.w);
    let c = col.take(line_h(COUNT_SIZE), ACTIONS_GAP);
    cx.line(count, &ui::style(COUNT_SIZE, 400, white(0.45)), c.x, c.y);
    let rects = actions
        .iter()
        .map(|(label, testid)| {
            let r = col.take(SQUARE_H, SQUARE_MARGIN);
            square_button(cx, r, label, testid);
            r
        })
        .collect();
    cx.end_part(clip);
    rects
}

/// A `.playlist-actions` button, its label at the left; squashed while a finger is on it (F0.4).
fn square_button(cx: &mut Ctx, r: Rect, label: &str, testid: &'static str) {
    let k = cx.squash(r);
    if k < 1.0 {
        cx.scene.squash(r.x + r.w / 2.0, r.y + r.h / 2.0, k);
    }
    ui::fill(cx.scene, r, SQUARE_RADIUS, white(0.06));
    ui::border(cx.scene, r, SQUARE_RADIUS, ui::LINE);
    cx.line(label, &ui::style(15.0, 700, ui::FG), r.x + BORDER + SQUARE_PAD, r.y + (r.h - line_h(15.0)) / 2.0);
    if k < 1.0 {
        cx.scene.end_squash();
    }
    cx.element(testid, r, label);
}

/// The track pane of the three lists: the rows filling it, or the note when there are none.
pub(super) fn draw_pane(cx: &mut Ctx, j: &Jewel, rows: &mut Rows, scroll: &VList, shown: bool, list_testid: &'static str, empty: (&str, &'static str)) {
    let clip = cx.pane_part();
    let r = pane_list(j);
    if rows.rows.is_empty() {
        let st = ui::style(EMPTY_SIZE, 400, ui::FG);
        let lines = wrapped(cx.text, empty.0, &st, r.w);
        for (i, l) in lines.iter().enumerate() {
            cx.line(l, &st, r.x, r.y + i as f32 * line_h(EMPTY_SIZE));
        }
        cx.element(empty.1, Rect { h: line_h(EMPTY_SIZE) * lines.len() as f32, ..r }, empty.0);
    } else {
        cx.element(list_testid, r, "");
        rows.draw(cx, r, scroll, shown);
    }
    cx.end_part(clip);
}

/// What sits in one of a row's other columns.
#[derive(Clone, Debug)]
pub(super) enum Cell {
    /// Nothing: 0 wide, but its gap stays, as an empty grid column's does.
    Empty,
    /// One line, right-aligned in a column at least `min_w` wide.
    Text { s: String, st: Style, min_w: f32 },
    /// A 40 px round button and what it does.
    Round { glyph: &'static str, testid: &'static str, tap: ViewTap },
    /// Chrome's own button; `tap` None when it is disabled.
    Plain { glyph: &'static str, st: Style, testid: &'static str, tap: Option<ViewTap> },
}

impl Cell {
    /// Its column's width (`a`: the row's alpha, part of the text's style).
    fn w(&self, text: &mut Text, a: f32) -> f32 {
        match self {
            Cell::Empty => 0.0,
            Cell::Text { s, st, min_w } if !s.is_empty() => text.estimate_width(s, &ink(st, a)).max(*min_w),
            Cell::Text { min_w, .. } => *min_w,
            Cell::Round { .. } => ROUND,
            Cell::Plain { glyph, st, .. } => text.estimate_width(glyph, &ink(st, a)) + 2.0 * (PLAIN_PAD_X + PLAIN_BORDER),
        }
    }
    fn h(&self) -> f32 {
        match self {
            Cell::Empty => 0.0,
            Cell::Text { s, st, .. } => if s.is_empty() { 0.0 } else { line_h(st.size) },
            Cell::Round { .. } => ROUND,
            Cell::Plain { st, .. } => line_h(st.size) + 2.0 * (PLAIN_PAD_Y + PLAIN_BORDER),
        }
    }
    fn is_button(&self) -> bool {
        matches!(self, Cell::Round { .. } | Cell::Plain { .. })
    }
}

/// One row of a list: its title over its sub, and the grid's other columns.
#[derive(Clone, Debug)]
pub(super) struct Row {
    pub title: String,
    pub sub: String,
    /// The playing row (`.current`): its title in accent.
    pub current: bool,
    /// The whole row at .4 (`.missing`).
    pub missing: bool,
    /// The grid's columns, left to right; None is the title's (1fr).
    pub cols: Vec<Option<Cell>>,
    pub testid: &'static str,
    pub state: serde_json::Value,
}

impl Row {
    fn alpha(&self) -> f32 {
        if self.missing { 0.4 } else { 1.0 }
    }
}

/// Where a row's parts sit, laid out once for the list's width.
#[derive(Clone, Debug, Default)]
struct Placed {
    /// Its box, the border in.
    h: f32,
    title: Vec<String>,
    sub: Vec<String>,
    /// The grid's two rows: the title's and the sub's, a taller cell's extra shared between them.
    r1: f32,
    r2: f32,
    /// Each column's x from the row's left, and its width.
    cols: Vec<(f32, f32)>,
}

/// A list of rows in the pane, scrolled by the shell's list: laid out when its rows or its width
/// change (a long title wraps and its row grows, as the web's grid cell does), drawn clipped to
/// the list with only the rows on screen, and the tap on one.
#[derive(Debug, Default)]
pub(super) struct Rows {
    pub rows: Vec<Row>,
    /// The rows' font: the page's 16 px in the queue, `.top-track`'s 17.
    size: f32,
    placed: Vec<Placed>,
    /// Each row's top from the list's, and the end of the last.
    tops: Vec<f32>,
    /// The width they were laid out for (None: not since the rows changed).
    laid_w: Option<f32>,
    list: Rect,
    top: f32,
    shown: bool,
}

impl Rows {
    pub fn new(rows: Vec<Row>, size: f32) -> Rows {
        let mut r = Rows { rows, size, ..Rows::default() };
        r.guess();
        r
    }

    /// Where the playing row (`current`) is, from the list's top: its top and its foot.
    pub fn current_span(&self) -> Option<(f32, f32)> {
        let i = self.rows.iter().position(|r| r.current)?;
        Some((*self.tops.get(i)?, *self.tops.get(i + 1)?))
    }

    /// New rows, laid out at the next draw.
    pub fn set(&mut self, rows: Vec<Row>) {
        self.rows = rows;
        self.guess();
    }

    /// Each row's top before there is text to wrap with: every title and sub on one line (only a
    /// long one wraps). The shell asks the height before the first draw, and a view built anew
    /// (Top 20 and Starred are fetched again at each shelf refresh) would lose its scroll to a 0.
    fn guess(&mut self) {
        let mut tops = vec![0.0];
        for row in &self.rows {
            let (_, _, h) = self.heights(row, usize::from(!row.title.is_empty()), usize::from(!row.sub.is_empty()));
            tops.push(tops[tops.len() - 1] + h);
        }
        self.tops = tops;
        self.placed.clear();
        self.laid_w = None;
    }

    /// The grid's two rows and the row's box, for a title and a sub of so many lines. A cell
    /// spanning both lines (a button, the time) taller than they are grows each by half.
    fn heights(&self, row: &Row, title_lines: usize, sub_lines: usize) -> (f32, f32, f32) {
        let (th, sh) = (line_h(self.size) * title_lines as f32, line_h(SUB_SIZE) * sub_lines as f32);
        let tall = row.cols.iter().flatten().map(Cell::h).fold(0.0, f32::max);
        let extra = (tall - th - sh).max(0.0) / 2.0;
        (th + extra, sh + extra, 2.0 * ROW_PAD + th + sh + 2.0 * extra + BORDER)
    }

    /// The list's whole height.
    pub fn list_h(&self) -> f32 {
        self.tops.last().copied().unwrap_or(0.0)
    }

    fn title_style(&self, row: &Row) -> Style {
        ink(&ui::style(self.size, 600, if row.current { ui::ACCENT } else { ui::FG }), row.alpha())
    }
    fn sub_style(row: &Row) -> Style {
        ink(&ui::style(SUB_SIZE, 400, white(0.55)), row.alpha())
    }

    fn lay_out(&mut self, text: &mut Text, w: f32) {
        let mut placed = Vec::with_capacity(self.rows.len());
        let mut tops = vec![0.0];
        for row in &self.rows {
            let a = row.alpha();
            let ws: Vec<Option<f32>> = row.cols.iter().map(|c| c.as_ref().map(|c| c.w(text, a))).collect();
            let gaps = COL_GAP * ws.len().saturating_sub(1) as f32;
            let fr = (w - gaps - ws.iter().flatten().sum::<f32>()).max(0.0);
            let mut x = 0.0;
            let cols = ws
                .iter()
                .map(|cw| {
                    let c = (x, cw.unwrap_or(fr));
                    x += c.1 + COL_GAP;
                    c
                })
                .collect();
            let title = wrapped(text, &row.title, &self.title_style(row), fr);
            let sub = wrapped(text, &row.sub, &Self::sub_style(row), fr);
            let (r1, r2, h) = self.heights(row, title.len(), sub.len());
            tops.push(tops[tops.len() - 1] + h);
            placed.push(Placed { h, title, sub, r1, r2, cols });
        }
        self.placed = placed;
        self.tops = tops;
        self.laid_w = Some(w);
    }

    /// Draw the rows in `list` scrolled by `scroll`, laying them out first if they changed; the
    /// rows themselves only once `shown` (they appear with the pane).
    pub fn draw(&mut self, cx: &mut Ctx, list: Rect, scroll: &VList, shown: bool) {
        if self.laid_w != Some(list.w) {
            self.lay_out(cx.text, list.w);
        }
        self.list = list;
        self.top = list.y - scroll.offset();
        self.shown = shown;
        if !shown {
            return;
        }
        let was = cx.scene.clip_now();
        cx.scene.clip_within(list);
        let first = self.tops.partition_point(|t| *t <= scroll.offset()).saturating_sub(1);
        for i in first..self.rows.len() {
            let r = self.rect(i);
            if r.y >= list.bottom() {
                break;
            }
            self.draw_row(cx, i, r);
        }
        cx.scene.restore_clip(was);
    }

    fn rect(&self, i: usize) -> Rect {
        Rect { x: self.list.x, y: self.top + self.tops[i], w: self.list.w, h: self.placed[i].h }
    }

    /// The button in column `c` of row `i` (drawn at `r`), if that column holds one: centred on
    /// the row's two lines, as align-items does.
    fn button(&self, i: usize, c: usize, r: Rect) -> Option<Rect> {
        let cell = self.rows[i].cols[c].as_ref().filter(|c| c.is_button())?;
        let p = &self.placed[i];
        let h = cell.h();
        Some(Rect { x: r.x + p.cols[c].0, y: r.y + ROW_PAD + (p.r1 + p.r2 - h) / 2.0, w: p.cols[c].1, h })
    }

    fn draw_row(&self, cx: &mut Ctx, i: usize, r: Rect) {
        let (row, p) = (&self.rows[i], &self.placed[i]);
        let a = row.alpha();
        cx.element_with(row.testid, r, &row.title, row.state.clone());
        let top = r.y + ROW_PAD;
        let mid = top + (p.r1 + p.r2) / 2.0;
        for (c, cell) in row.cols.iter().enumerate() {
            let (x, w) = (r.x + p.cols[c].0, p.cols[c].1);
            match cell {
                None => {
                    let (ts, lh) = (self.title_style(row), line_h(self.size));
                    let y = top + (p.r1 - lh * p.title.len() as f32) / 2.0;
                    for (k, l) in p.title.iter().enumerate() {
                        cx.line(l, &ts, x, y + k as f32 * lh);
                    }
                    let (ss, lh) = (Self::sub_style(row), line_h(SUB_SIZE));
                    let y = top + p.r1 + (p.r2 - lh * p.sub.len() as f32) / 2.0;
                    for (k, l) in p.sub.iter().enumerate() {
                        cx.line(l, &ss, x, y + k as f32 * lh);
                    }
                }
                Some(Cell::Empty) => {}
                Some(Cell::Text { s, st, .. }) => {
                    let st = ink(st, a);
                    let tw = ui::width(cx.text, s, &st);
                    cx.line(s, &st, x + w - tw, mid - line_h(st.size) / 2.0);
                }
                Some(Cell::Round { glyph, testid, .. }) => {
                    let b = self.button(i, c, r).unwrap_or_default();
                    ui::fill(cx.scene, b, ROUND / 2.0, white(0.08 * a));
                    ui::centred(cx.scene, cx.text, cx.gpu.as_deref_mut(), glyph, &ui::style(18.0, 400, white(a)), b.x + b.w / 2.0, b.y + b.h / 2.0);
                    cx.element(testid, b, "");
                }
                Some(Cell::Plain { glyph, st, testid, tap }) => {
                    let b = self.button(i, c, r).unwrap_or_default();
                    let face = if tap.is_some() { 1.0 } else { PLAIN_DISABLED };
                    ui::fill(cx.scene, b, PLAIN_RADIUS, [PLAIN_FACE[0], PLAIN_FACE[1], PLAIN_FACE[2], face * a]);
                    ui::centred(cx.scene, cx.text, cx.gpu.as_deref_mut(), glyph, &ink(st, a), b.x + b.w / 2.0, b.y + b.h / 2.0);
                    cx.element_with(testid, b, "", json!({ "disabled": tap.is_none() }));
                }
            }
        }
        ui::fill(cx.scene, Rect { x: r.x, y: r.bottom() - BORDER, w: r.w, h: BORDER }, 0.0, ui::LINE);
    }

    /// The row under (x, y) and, on one of its buttons, what that does (a disabled button is part
    /// of its row).
    pub fn hit(&self, x: f32, y: f32) -> Option<(usize, Option<ViewTap>)> {
        if !self.shown || self.laid_w.is_none() || !self.list.contains(x, y) {
            return None;
        }
        let i = self.tops.partition_point(|t| *t <= y - self.top).checked_sub(1).filter(|i| *i < self.rows.len())?;
        let r = self.rect(i);
        for (c, cell) in self.rows[i].cols.iter().enumerate() {
            if self.button(i, c, r).is_some_and(|b| b.contains(x, y)) {
                return Some((i, match cell {
                    Some(Cell::Round { tap, .. }) => Some(tap.clone()),
                    Some(Cell::Plain { tap, .. }) => tap.clone(),
                    _ => None,
                }));
            }
        }
        Some((i, None))
    }
}

pub struct QueueView {
    entries: Vec<QueueEntry>,
    /// The first row's place in the whole queue (the player's index): ✕ removes `base + i`, so a
    /// track queued twice (↺) goes from the right place (F9.7).
    base: usize,
    /// Playing, not paused: the first row is marked and has ↺.
    playing: bool,
    rows: Rows,
    clear: Rect,
}

/// What is left to play (player/queue.ts `upcoming`, F9.2): the queue from the current entry on,
/// shown while stopped too; where it starts; and whether it is playing.
fn upcoming(p: &PlayerState) -> (Vec<QueueEntry>, usize, bool) {
    let base = p.index();
    (p.queue_entries().into_iter().skip(base).collect(), base, p.status == "playing")
}

/// A row for each entry (F9.5–F9.7). The grid is 1fr auto auto auto: ↺ and ✕ fill the last two
/// columns on the playing row; elsewhere ✕ takes the third and the fourth stays empty.
fn queue_rows(entries: &[QueueEntry], base: usize, playing: bool) -> Vec<Row> {
    entries
        .iter()
        .enumerate()
        .map(|(i, e)| {
            let on = i == 0 && playing;
            let time = if e.live { "Live".to_string() } else { e.duration_s.map(mmss).unwrap_or_default() };
            let mut cols = vec![None, Some(Cell::Text { s: time, st: ui::style(16.0, 400, white(0.5)), min_w: 0.0 })];
            if on {
                cols.push(Some(Cell::Round { glyph: "↺", testid: "queue-replay", tap: one(Call::Queue { work_id: e.work_id.clone(), kind: "track".into(), at: "next".into() }) }));
            }
            cols.push(Some(Cell::Round { glyph: "✕", testid: "queue-remove", tap: one(Call::QueueRemove { position: (base + i) as u32, work_id: e.work_id.clone() }) }));
            if !on {
                cols.push(Some(Cell::Empty));
            }
            Row {
                title: e.title.clone(),
                sub: format!("{}{}", e.artist, if on { " · playing" } else { "" }),
                current: on,
                missing: false,
                cols,
                testid: "queue-track",
                state: json!({ "workId": e.work_id, "playing": on }),
            }
        })
        .collect()
}

impl QueueView {
    /// `_row_h`: the Track rows setting, which `.queue-track` does not follow.
    pub fn new(_row_h: f32, player: &PlayerState) -> QueueView {
        let (entries, base, playing) = upcoming(player);
        QueueView { rows: Rows::new(queue_rows(&entries, base, playing), 16.0), entries, base, playing, clear: Rect::default() }
    }
}

impl View for QueueView {
    // the Play Queue is the player's own: ▶ resumes it, a long push does nothing
    fn cover_play(&self) -> Option<Vec<Call>> {
        (!self.entries.is_empty()).then(|| vec![Call::Resume])
    }
    fn holds(&self, p: &PlayerState) -> bool {
        p.current_work_id().is_some()
    }

    fn testid(&self) -> &'static str {
        "queue-view"
    }
    /// The pill over the cover (F9.3): "N queued" while anything is.
    fn badge(&self) -> Option<String> {
        let n = self.entries.len();
        (n > 0).then(|| format!("{n} queued"))
    }

    fn list_h(&self) -> f32 {
        self.rows.list_h()
    }
    fn list_rect(&self, j: &Jewel) -> Rect {
        pane_list(j)
    }

    fn set_player(&mut self, p: &PlayerState) -> ViewNews {
        let (entries, base, playing) = upcoming(p);
        if entries == self.entries && base == self.base && playing == self.playing {
            return ViewNews::Same;
        }
        self.rows.set(queue_rows(&entries, base, playing));
        (self.entries, self.base, self.playing) = (entries, base, playing);
        ViewNews::Redraw
    }

    fn draw(&mut self, cx: &mut Ctx, j: &Jewel, rows_shown: bool, list: &VList) {
        cx.element("queue-view", j.view, "");
        let n = self.entries.len();
        let count = format!("{n} {} queued", if n == 1 { "track" } else { "tracks" });
        self.clear = draw_column(cx, j, "Play Queue", &count, (n > 0).then_some(("Clear list", "queue-clear")));
        draw_pane(cx, j, &mut self.rows, list, rows_shown, "queue-list", ("Nothing is queued.", "queue-empty"));
    }

    fn hit(&self, x: f32, y: f32) -> Option<ViewTap> {
        if self.clear.contains(x, y) {
            return Some(one(Call::QueueClear));
        }
        // the row itself does nothing: only its buttons
        self.rows.hit(x, y).and_then(|(_, tap)| tap)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::{Call, CallTag};
    use crate::geom::{metrics, Rect};
    use crate::layout::jewel;
    use crate::scene::{Element, Scene};
    use crate::text::Text;
    use crate::ui;
    use crate::views::{test_local, Layers, ViewNews};
    use serde_json::json;

    /// A player on entry `index` of `n` ("Song i" by "Artist i", 100 + i seconds).
    fn player(status: &str, index: i64, n: usize) -> PlayerState {
        let queue: Vec<serde_json::Value> = (0..n).map(|i| json!({ "workId": format!("h1:t{i}"), "title": format!("Song {i}"), "artist": format!("Artist {i}"), "album": "Al", "durationS": 100 + i, "albumWorkId": "h1:a" })).collect();
        let current = queue.get(index as usize).cloned().unwrap_or(serde_json::Value::Null);
        PlayerState::from_value(&json!({ "status": status, "index": index, "queue": queue, "current": current }))
    }
    fn screen() -> (crate::geom::Metrics, Jewel) {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let j = jewel(&m, 266.0);
        (m, j)
    }
    /// Draw it fully open at 2560×720 (the album tests' hinge): the scene, and the text that says
    /// which lines were laid out.
    fn drawn(v: &mut QueueView, list: &VList) -> (Scene, Text) {
        let (m, j) = screen();
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3000.0, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None }, &j, true, list);
        (s, t)
    }
    fn els<'a>(s: &'a Scene, id: &str) -> Vec<&'a Element> {
        s.elements().iter().filter(|e| e.testid == id).collect()
    }
    fn tap(v: &QueueView, r: Rect) -> Option<ViewTap> {
        v.hit(r.x + r.w / 2.0, r.y + r.h / 2.0)
    }
    fn count_style() -> crate::text::Style {
        ui::style(16.0, 400, [1.0, 1.0, 1.0, 0.45])
    }

    #[test]
    fn a_long_queue_is_laid_out_without_shaping_every_row() {
        // review D: every row's title, sub and time were shaped in the turn's first frame; they are
        // measured by the advance estimate, and only the rows on screen are shaped
        let mut v = QueueView::new(64.0, &player("playing", 0, 200));
        let (_, t) = drawn(&mut v, &VList::default());
        assert!(t.shaped_count() < 60, "{} lines shaped for 200 rows", t.shaped_count());
    }

    #[test]
    fn the_queue_comes_from_the_player_and_replays_its_first_row() {
        // F9.2: the queue from the current entry on, read from the player; F9.6: ↺ on the playing
        // row only, queueing it next; F9.7: ✕ removes by the absolute position
        let mut v = QueueView::new(64.0, &player("playing", 1, 4));
        let (s, t) = drawn(&mut v, &VList::default());
        assert_eq!(v.testid(), "queue-view");
        assert_eq!(els(&s, "queue-view").len(), 1);
        assert_eq!(els(&s, "album-title")[0].text, "Play Queue");
        assert!(t.has_layout("3 tracks queued", &count_style(), None));
        let rows = els(&s, "queue-track");
        assert_eq!(rows.iter().map(|e| e.text.as_str()).collect::<Vec<_>>(), ["Song 1", "Song 2", "Song 3"]);
        assert_eq!((rows[0].state["playing"].clone(), rows[1].state["playing"].clone()), (json!(true), json!(false)));
        assert_eq!(rows[0].state["workId"], "h1:t1");
        assert!(t.has_layout("Artist 1 · playing", &ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.55]), None), "the playing row says so");
        assert!(t.has_layout("Song 1", &ui::style(16.0, 600, ui::ACCENT), None), "its title in accent");
        assert!(t.has_layout("Song 2", &ui::style(16.0, 600, ui::FG), None));
        let replay = els(&s, "queue-replay");
        assert_eq!(replay.len(), 1, "↺ on the playing row only");
        assert!(replay[0].rect.bottom() <= rows[1].rect.y);
        assert_eq!(tap(&v, replay[0].rect), Some(ViewTap::Calls(CallTag::None, vec![Call::Queue { work_id: "h1:t1".into(), kind: "track".into(), at: "next".into() }])));
        let remove = els(&s, "queue-remove");
        assert_eq!(remove.len(), 3);
        assert_eq!(tap(&v, remove[2].rect), Some(ViewTap::Calls(CallTag::None, vec![Call::QueueRemove { position: 3, work_id: "h1:t3".into() }])), "index 1 + row 2");
        assert_eq!(tap(&v, els(&s, "queue-clear")[0].rect), Some(ViewTap::Calls(CallTag::None, vec![Call::QueueClear])));
        assert_eq!(tap(&v, rows[1].rect), None, "a row itself plays nothing");
        assert_eq!(v.badge().as_deref(), Some("3 queued"));
        // paused: still listed, but nothing is marked and there is no ↺
        assert_eq!(v.set_player(&player("paused", 1, 4)), ViewNews::Redraw);
        let (s, t) = drawn(&mut v, &VList::default());
        assert!(els(&s, "queue-replay").is_empty());
        assert_eq!(els(&s, "queue-track")[0].state["playing"], false);
        assert!(t.has_layout("Artist 1", &ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.55]), None));
        assert_eq!(v.set_player(&player("paused", 1, 4)), ViewNews::Same, "nothing changed");
        // the next track: the first drops off
        assert_eq!(v.set_player(&player("playing", 2, 4)), ViewNews::Redraw);
        let (s, _) = drawn(&mut v, &VList::default());
        assert_eq!(els(&s, "queue-track").len(), 2);
        assert_eq!(tap(&v, els(&s, "queue-remove")[0].rect), Some(ViewTap::Calls(CallTag::None, vec![Call::QueueRemove { position: 2, work_id: "h1:t2".into() }])));
    }

    #[test]
    fn an_empty_queue_says_nothing_is_queued() {
        // F9.4: Clear list only with something queued; F9.8: the empty note; F9.3: no badge
        let mut v = QueueView::new(64.0, &player("stopped", 0, 0));
        let (s, t) = drawn(&mut v, &VList::default());
        assert_eq!(els(&s, "queue-empty")[0].text, "Nothing is queued.");
        assert!(els(&s, "queue-clear").is_empty() && els(&s, "queue-list").is_empty());
        assert!(t.has_layout("0 tracks queued", &count_style(), None));
        assert_eq!(v.badge(), None);
        assert_eq!(v.hit(10.0, 10.0), None);
        // stopped with a queue built up: it shows, unmarked (F9.2)
        let mut v = QueueView::new(64.0, &player("stopped", 0, 1));
        let (s, t) = drawn(&mut v, &VList::default());
        assert!(t.has_layout("1 track queued", &count_style(), None));
        assert_eq!(v.badge().as_deref(), Some("1 queued"));
        assert!(els(&s, "queue-replay").is_empty() && els(&s, "queue-empty").is_empty());
        assert_eq!(els(&s, "queue-track").len(), 1);
    }

    #[test]
    fn queue_rows_lay_out_like_the_web_grid() {
        // `.queue-track` is a grid of 1fr auto auto auto, 14 apart: with ↺ the ✕ ends the row; alone
        // it takes the third column and the empty fourth keeps its gap. The time is m:ss, "Live",
        // or nothing for a null length. 40 px buttons in 10 px padding: 60 tall, and the border.
        let mut raw = player("playing", 0, 3).raw;
        raw["queue"][1]["live"] = json!(true);
        raw["queue"][1]["durationS"] = serde_json::Value::Null;
        raw["queue"][2]["durationS"] = serde_json::Value::Null;
        let mut v = QueueView::new(64.0, &PlayerState::from_value(&raw));
        let (s, t) = drawn(&mut v, &VList::default());
        let (_, j) = screen();
        let list = els(&s, "queue-list")[0].rect;
        assert_eq!(list, Rect { x: j.pane.x, y: j.pane.y, w: j.list.w, h: j.pane.h }, "the list fills the pane: no head above it");
        let rows = els(&s, "queue-track");
        let (rm, re) = (els(&s, "queue-remove"), els(&s, "queue-replay"));
        assert_eq!(rows[0].rect, Rect { x: list.x, y: list.y, w: list.w, h: 61.0 });
        assert_eq!(rows[1].rect.y, rows[0].rect.bottom());
        assert_eq!(rm[0].rect.right(), list.right(), "with ↺, ✕ ends the row");
        assert_eq!(re[0].rect.right(), list.right() - 40.0 - 14.0);
        assert_eq!(rm[1].rect, Rect { x: list.right() - 14.0 - 40.0, y: rows[1].rect.y + 10.0, w: 40.0, h: 40.0 }, "alone, ✕ keeps the empty column's gap");
        let time = ui::style(16.0, 400, [1.0, 1.0, 1.0, 0.5]);
        assert!(t.has_layout("1:40", &time, None) && t.has_layout("Live", &time, None));
        assert!(!t.has_layout("0:00", &time, None), "a null length shows nothing");
    }

    #[test]
    fn the_actions_column_is_centred_with_its_button() {
        // the title, the count 16 below it, Clear list 16 below that: 60 tall (min-height), its
        // 12 px margin kept inside `.playlist-actions`; all centred on the column
        let mut v = QueueView::new(64.0, &player("playing", 0, 2));
        let (s, _) = drawn(&mut v, &VList::default());
        let title = els(&s, "album-title")[0].rect;
        let clear = els(&s, "queue-clear")[0];
        assert_eq!(clear.text, "Clear list");
        assert_eq!((clear.rect.x, clear.rect.w, clear.rect.h), (title.x, title.w, 60.0));
        assert!((clear.rect.y - (title.bottom() + 16.0 + 16.0 * 1.2 + 16.0)).abs() < 0.01);
        let mid = (title.y + clear.rect.bottom() + 12.0) / 2.0;
        assert!((mid - 360.0).abs() < 0.01, "centred: {mid}");
    }

    #[test]
    fn a_long_queue_scrolls_to_its_last_row_at_the_panes_foot() {
        // the list fills the pane, so its last row ends at the pane's bottom
        let mut v = QueueView::new(64.0, &player("playing", 0, 30));
        drawn(&mut v, &VList::default());
        let (_, j) = screen();
        assert!((v.list_h() - 30.0 * 61.0).abs() < 0.01, "{}", v.list_h());
        assert_eq!(v.list_rect(&j), pane_list(&j));
        let mut list = VList::default();
        list.set_content(v.list_h(), pane_list(&j).h);
        list.drag_start();
        list.drag(-100000.0);
        let (s, _) = drawn(&mut v, &list);
        let rows = els(&s, "queue-track");
        let last = rows.iter().find(|e| e.text == "Song 29").expect("the last row drawn");
        assert!((last.rect.bottom() - j.pane.bottom()).abs() < 0.01, "{:?} vs {}", last.rect, j.pane.bottom());
        assert!(rows.iter().all(|e| e.rect.bottom() > j.pane.y && e.rect.y < j.pane.bottom()), "only the rows on screen");
        let rm = *els(&s, "queue-remove").last().unwrap();
        assert_eq!(tap(&v, rm.rect), Some(ViewTap::Calls(CallTag::None, vec![Call::QueueRemove { position: 29, work_id: "h1:t29".into() }])));
        assert_eq!(v.hit(rm.rect.x + 5.0, j.pane.bottom() + 5.0), None, "nothing below the list");
    }

    #[test]
    fn an_empty_grid_column_keeps_its_gap() {
        // `.top-track` (auto 1fr auto auto) with no rank: the first column is 0 wide but the title
        // still starts 14 in (Starred songs); a rank pushes it past its 22.5 px minimum
        let row = |first: Cell| Row {
            title: "T".into(),
            sub: "S".into(),
            current: false,
            missing: false,
            cols: vec![Some(first), None, Some(Cell::Text { s: "▶ 4".into(), st: ui::style(15.0, 400, ui::ACCENT), min_w: 0.0 }), Some(Cell::Text { s: "3:42".into(), st: ui::style(17.0, 400, white(0.5)), min_w: 0.0 })],
            testid: "top-played-track",
            state: json!({}),
        };
        let mut rows = Rows::new(vec![row(Cell::Empty), row(Cell::Text { s: "1".into(), st: ui::style(15.0, 400, white(0.4)), min_w: 22.5 })], 17.0);
        let mut t = Text::new(1.0);
        rows.lay_out(&mut t, 580.0);
        assert_eq!(rows.placed[0].cols[0], (0.0, 0.0));
        assert_eq!(rows.placed[0].cols[1].0, 14.0);
        assert_eq!(rows.placed[1].cols[1].0, 22.5 + 14.0);
        let p = &rows.placed[0];
        let end = p.cols[3].0 + p.cols[3].1;
        assert!((end - 580.0).abs() < 0.01, "the length ends the row: {end}");
        // two lines of 17 and 15 px in 10 px padding, and the border: no taller cell
        assert!((p.h - (20.4 + 18.0 + 20.0 + 1.0)).abs() < 0.01, "{}", p.h);
    }

    #[test]
    fn clear_list_squashes_while_pressed() {
        let mut v = QueueView::new(64.0, &player("playing", 0, 2));
        let (s, _) = drawn(&mut v, &VList::default());
        let r = els(&s, "queue-clear")[0].rect;
        let (m, j) = screen();
        let (x, y) = (r.x + r.w / 2.0, r.y + r.h / 2.0);
        let mut s = Scene::new([0.0; 4]);
        let mut t = Text::new(1.0);
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3200.0, press: Some((x, y, 3000.0)), track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None }, &j, true, &VList::default());
        let face = s.quads().iter().find(|q| (q.corners[0][1] - (y - r.h * 0.45)).abs() < 0.5).expect("the squashed button");
        assert!((face.corners[1][0] - face.corners[0][0] - r.w * 0.9).abs() < 0.5);
    }

    #[test]
    fn the_column_and_the_list_ride_their_own_layers_and_rows_wait_for_the_pane() {
        let (m, j) = screen();
        let mut v = QueueView::new(64.0, &player("playing", 0, 3));
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        let layers = Layers { actions: (-10.0, 1.0), pane: (-300.0, 0.5), actions_left: j.actions.x, pane_left: j.pane.x };
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3000.0, press: None, track_fade: None, layers, now_local: test_local(), rows_since: None }, &j, false, &VList::default());
        assert_eq!(els(&s, "album-title")[0].rect.x, j.actions_content().0 - 10.0);
        assert_eq!(els(&s, "queue-list")[0].rect.x, j.pane.x - 300.0);
        assert!(els(&s, "queue-track").is_empty(), "no rows before the pane shows");
        assert_eq!(v.hit(j.pane.x + 560.0, j.pane.y + 30.0), None);
        assert!((v.list_h() - 3.0 * 61.0).abs() < 0.01, "laid out all the same: {}", v.list_h());
    }

    #[test]
    fn a_long_title_wraps_and_its_row_grows() {
        // the title is a plain span in its grid cell: it wraps (no marquee here, unlike a track row)
        let mut raw = player("stopped", 0, 2).raw;
        raw["queue"][0]["title"] = json!("A Very Long Title That Goes On And On Well Past The Width Of Its Column In The Pane");
        let mut v = QueueView::new(64.0, &PlayerState::from_value(&raw));
        let (s, _) = drawn(&mut v, &VList::default());
        let rows = els(&s, "queue-track");
        assert!(rows[0].rect.h > 61.0 + 16.0, "two lines or more: {}", rows[0].rect.h);
        assert_eq!(rows[1].rect.y, rows[0].rect.bottom());
        let rm = els(&s, "queue-remove")[0].rect;
        assert!((rm.y + rm.h / 2.0 - (rows[0].rect.y + (rows[0].rect.h - 1.0) / 2.0)).abs() < 0.01, "the ✕ centred on the row");
    }
}
