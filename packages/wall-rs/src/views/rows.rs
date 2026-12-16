//! A row of a track list (F2.4, TrackRow.tsx): the number that is also the row's transport (■ in
//! accent on the live track), the title that plays it and marquees when too long, the length, the
//! star, ✚ and, on a playlist, −. Laid out as `.gl-open .track-row`: 12 px gaps, 32 / flex / 52 /
//! 40-px icons, 64 px tall (76 large).

use super::Ctx;
use crate::anim::ease_in_out;
use crate::geom::Rect;
use crate::ui;

const GAP: f32 = 12.0;
const NO_W: f32 = 32.0;
const NO_H: f32 = 64.0;
const DUR_W: f32 = 52.0;
const ICON: f32 = 40.0;
const FONT: f32 = 17.0;
/// The row's bottom border (1px `--line`): rows stand this much further apart than their height.
pub const BORDER: f32 = 1.0;
/// The marquee (useTitleMarquee): past 6 px over, it travels the overflow and 10 more, at 26 px/s
/// and never quicker than 3 s a way, eased in and out, there and back.
const MARQUEE_OVER: f32 = 6.0;
const MARQUEE_PAST: f32 = 10.0;
const MARQUEE_PX_S: f32 = 26.0;
const MARQUEE_MIN_MS: f32 = 3000.0;
/// A heading over a disc's rows ("Disc 2") on a multi-disc album.
pub const HEAD_H: f32 = 44.0;
pub const STAR: [f32; 4] = [0xff as f32 / 255.0, 0xd3 as f32 / 255.0, 0x5c as f32 / 255.0, 1.0];

/// The row's height for the Track rows setting (F0.2): `large` is 76, anything else 64.
pub fn row_h(setting: &str) -> f32 {
    if setting == "large" { 76.0 } else { 64.0 }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RowTap {
    Play,
    Stop,
    Star,
    Add,
    Remove,
    /// An album in a playlist: its songs shown under it, or put away.
    Open,
}

/// What one row shows.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct TrackRow {
    pub work_id: String,
    pub number: String,
    pub title: String,
    pub duration_s: f64,
    /// None: no star on this row (an album in a playlist, ruling 4).
    pub starred: Option<bool>,
    pub missing: bool,
    /// A playlist's row: it has − too.
    pub removable: bool,
    /// A second, smaller line under the title.
    pub sub: Option<String>,
    /// An album whose songs open under it (whether they are out now): it opens, it does not play.
    pub group: Option<bool>,
    /// A song under its album: set in from the left.
    pub inner: bool,
}

/// How far a song under its album is set in.
const INSET: f32 = 32.0;
const SUB_SIZE: f32 = 14.0;

/// Where each part of a row sits in `r`.
pub struct Cols {
    pub no: Rect,
    pub title: Rect,
    pub dur: Rect,
    pub icons: Vec<(Rect, RowTap)>,
}

pub fn cols(r: Rect, row: &TrackRow) -> Cols {
    let mut kinds = Vec::new();
    if row.starred.is_some() {
        kinds.push(RowTap::Star);
    }
    kinds.push(RowTap::Add);
    if row.removable {
        kinds.push(RowTap::Remove);
    }
    let icons_w = kinds.len() as f32 * (ICON + GAP);
    let x = if row.inner { r.x + INSET } else { r.x };
    let no = Rect { x, y: r.y + (r.h - NO_H) / 2.0, w: NO_W, h: NO_H };
    let title_x = x + NO_W + GAP;
    let dur_x = r.right() - icons_w - DUR_W;
    let line_h = (FONT * 1.2).round();
    let title = Rect { x: title_x, y: r.y + (r.h - line_h) / 2.0, w: dur_x - GAP - title_x, h: line_h };
    let dur = Rect { x: dur_x, y: title.y, w: DUR_W, h: line_h };
    let icons = kinds
        .into_iter()
        .enumerate()
        .map(|(i, k)| (Rect { x: dur.right() + GAP + i as f32 * (ICON + GAP), y: r.y + (r.h - ICON) / 2.0, w: ICON, h: ICON }, k))
        .collect();
    Cols { no, title, dur, icons }
}

/// A missing row is drawn at .35 (still playable).
pub fn row_alpha(row: &TrackRow) -> f32 {
    if row.missing { 0.35 } else { 1.0 }
}

/// What a tap at (x, y) on the row in `r` is (`live`: it is the track the player is on).
pub fn hit(r: Rect, row: &TrackRow, live: bool, x: f32, y: f32) -> Option<RowTap> {
    let c = cols(r, row);
    if row.group.is_some() && r.contains(x, y) && x < c.dur.right() {
        return Some(RowTap::Open);
    }
    if c.no.contains(x, y) {
        return Some(if live { RowTap::Stop } else { RowTap::Play });
    }
    if c.title.x <= x && x < c.title.right() && r.y <= y && y < r.bottom() {
        return Some(RowTap::Play);
    }
    c.icons.iter().find(|(ir, _)| ir.contains(x, y)).map(|(_, k)| *k)
}

/// A long title's back-and-forth.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Marquee {
    pub travel: f32,
    pub period_ms: f32,
}

impl Marquee {
    /// How far the title is moved at `t_ms` since it began (0, then left to -travel, and back).
    pub fn offset(&self, t_ms: f64) -> f32 {
        let cycle = (t_ms / self.period_ms as f64).max(0.0);
        let n = cycle.floor();
        let f = (cycle - n) as f32;
        let p = if (n as u64).is_multiple_of(2) { f } else { 1.0 - f };
        -self.travel * ease_in_out(p)
    }
}

/// A song found in search, marked in its album (F2.4 .found): this long, held for the first 40 %.
pub const FOUND_MS: f64 = 2400.0;

/// The found mark's alpha `t` ms after the rows showed: .22 held, then ease-out to clear.
pub fn found_alpha(t: f64) -> f32 {
    let p = (t / FOUND_MS).clamp(0.0, 1.0) as f32;
    if p <= 0.4 {
        return 0.22;
    }
    0.22 * (1.0 - crate::anim::cubic_bezier(0.0, 0.0, 0.58, 1.0, (p - 0.4) / 0.6))
}

pub fn marquee_of(overflow: f32) -> Option<Marquee> {
    (overflow > MARQUEE_OVER).then(|| {
        let travel = overflow + MARQUEE_PAST;
        Marquee { travel, period_ms: (travel / MARQUEE_PX_S * 1000.0).max(MARQUEE_MIN_MS) }
    })
}

/// A scrolling list of rows in the pane: drawn clipped to the list, the rows on screen only, each
/// with its testids; and the tap on one.
#[derive(Clone, Debug, Default)]
pub struct RowList {
    pub rows: Vec<TrackRow>,
    pub row_h: f32,
    list: Rect,
    top: f32,
    /// When the rows first showed (the marquee's clock), and whether a title is moving.
    at: Option<f64>,
    pub moving: bool,
    /// The song found in search, marked as the rows show (F2.5).
    pub found: Option<String>,
    /// Headings drawn above rows: (the row they head, the words), in row order.
    pub heads: Vec<(usize, String)>,
    /// The row the player is on, where a song can be listed twice (a playlist): it alone is marked,
    /// whatever `live` says.
    pub live_at: Option<usize>,
}

impl RowList {
    pub fn new(rows: Vec<TrackRow>, row_h: f32) -> RowList {
        RowList { rows, row_h, ..RowList::default() }
    }
    pub fn pitch(&self) -> f32 {
        self.row_h + BORDER
    }
    /// The list's whole height.
    pub fn height(&self) -> f32 {
        self.rows.len() as f32 * self.pitch() + self.heads.len() as f32 * HEAD_H
    }
    /// Row `i`'s top from the list's top: the rows and headings above it.
    fn y_of(&self, i: usize) -> f32 {
        i as f32 * self.pitch() + self.heads.iter().filter(|(h, _)| *h <= i).count() as f32 * HEAD_H
    }
    /// Whether row `i` is the one the player is on.
    fn is_live(&self, i: usize, live: Option<&str>) -> bool {
        self.live_at.map_or(live == Some(self.rows[i].work_id.as_str()), |at| at == i)
    }
    /// Row `i`'s top and foot, from the list's top.
    pub fn span_at(&self, i: usize) -> (f32, f32) {
        (self.y_of(i), self.y_of(i) + self.row_h)
    }
    fn rect(&self, i: usize) -> Rect {
        Rect { x: self.list.x, y: self.top + self.y_of(i), w: self.list.w, h: self.row_h }
    }
    /// Draw the rows in `list` (the pane's list box) scrolled by `scroll`; `live`: the work id the
    /// player is on (None stopped).
    pub fn draw(&mut self, cx: &mut Ctx, list: Rect, scroll: &crate::list::VList, live: Option<&str>) {
        use serde_json::json;
        self.list = list;
        self.top = list.y - scroll.offset();
        self.moving = false;
        let own = *self.at.get_or_insert(cx.now_ms);
        let t0 = cx.rows_since.unwrap_or(own);
        let was = cx.scene.clip_now();
        cx.scene.clip_within(list);
        for i in 0..self.rows.len() {
            let r = self.rect(i);
            if r.y >= list.bottom() {
                break; // only the rows in the list (review D: one below it kept a marquee going)
            }
            if r.bottom() < list.y {
                continue;
            }
            if let Some((_, words)) = self.heads.iter().find(|(h, _)| *h == i) {
                let st = ui::style(15.0, 600, [ui::FG[0], ui::FG[1], ui::FG[2], 0.55]);
                let y = r.y - HEAD_H + (HEAD_H - (15.0f32 * 1.2).round()) / 2.0 + 6.0;
                cx.line(words, &st, r.x + GAP, y);
                cx.element("disc-head", Rect { x: r.x, y: r.y - HEAD_H, w: r.w, h: HEAD_H }, words);
            }
            let row = &self.rows[i];
            let on = self.is_live(i, live);
            if self.found.as_deref() == Some(row.work_id.as_str()) {
                let t = cx.now_ms - t0; // the open's rows' clock: a rebuilt view carries on
                let a = found_alpha(t);
                if a > 0.0 {
                    ui::fill(cx.scene, r, 0.0, [ui::ACCENT[0], ui::ACCENT[1], ui::ACCENT[2], a]);
                }
                self.moving |= t < FOUND_MS; // frames while it fades
            }
            self.moving |= draw(cx, r, row, on, cx.now_ms - t0);
            cx.element_with("track-row", r, &row.title, json!({ "workId": row.work_id, "playing": on, "missing": row.missing, "alpha": row_alpha(row), "open": row.group, "sub": row.sub, "inner": row.inner }));
            let c = cols(r, row);
            cx.element("track-play", c.no, "");
            for (ir, k) in c.icons {
                match k {
                    RowTap::Star => cx.element_with("track-star", ir, "", json!({ "pressed": row.starred == Some(true) })),
                    RowTap::Add => cx.element("track-add", ir, ""),
                    _ => cx.element("track-remove", ir, ""),
                }
            }
        }
        cx.scene.restore_clip(was);
    }
    /// Where `work_id`'s row is, from the list's top: its top and its foot.
    pub fn span(&self, work_id: &str) -> Option<(f32, f32)> {
        let i = self.rows.iter().position(|r| r.work_id == work_id)?;
        let top = self.y_of(i);
        Some((top, top + self.row_h))
    }
    /// Mark the found song: the middle of its row, from the list's top, to scroll to.
    pub fn find(&mut self, work_id: &str) -> Option<f32> {
        let i = self.rows.iter().position(|r| r.work_id == work_id)?;
        self.found = Some(work_id.to_string());
        Some(self.y_of(i) + self.row_h / 2.0)
    }

    /// The row under (x, y) and what the tap on it is (`live`: as for `draw`).
    pub fn hit(&self, x: f32, y: f32, live: Option<&str>) -> Option<(usize, RowTap)> {
        if !self.list.contains(x, y) {
            return None;
        }
        let i = (0..self.rows.len()).find(|&i| {
            let r = self.rect(i);
            r.y <= y && y < r.y + self.pitch()
        })?;
        let row = &self.rows[i];
        hit(self.rect(i), row, self.is_live(i, live), x, y).map(|t| (i, t))
    }
}

/// Draw the row in `r` (`live`: the track the player is on, in accent with ■); `t_ms` is the time
/// since the rows appeared, for the marquee. True when its title is moving.
pub fn draw(cx: &mut Ctx, r: Rect, row: &TrackRow, live: bool, t_ms: f64) -> bool {
    let a = row_alpha(row);
    let ink = if live { ui::ACCENT } else { ui::FG };
    let fade = |c: [f32; 4], k: f32| [c[0], c[1], c[2], c[3] * k * a];
    let c = cols(r, row);
    if let Some(open) = row.group {
        // a chevron: down while its songs are out, else pointing at them (drawn: the Pi's font has none)
        let (x, y, d) = (c.no.x + c.no.w / 2.0, c.no.y + c.no.h / 2.0, 5.0);
        let pts = if open { [[x - d * 1.4, y - d * 0.7], [x, y + d * 0.7], [x + d * 1.4, y - d * 0.7]] } else { [[x - d * 0.7, y - d * 1.4], [x + d * 0.7, y], [x - d * 0.7, y + d * 1.4]] };
        ui::polyline(cx.scene, &pts, 2.5, fade(ink, 0.75));
    } else if live {
        ui::centred(cx.scene, cx.text, cx.gpu.as_deref_mut(), "■", &ui::style(20.0, 400, fade(ui::ACCENT, 1.0)), c.no.x + c.no.w / 2.0, c.no.y + c.no.h / 2.0);
    } else {
        ui::centred(cx.scene, cx.text, cx.gpu.as_deref_mut(), &row.number, &ui::style(FONT, 400, fade(ink, 0.4)), c.no.x + c.no.w / 2.0, c.no.y + c.no.h / 2.0);
    }
    let st = ui::style(FONT, 400, fade(ink, 1.0));
    let w = ui::width(cx.text, &row.title, &st);
    let m = marquee_of(w - c.title.w);
    let dx = m.map_or(0.0, |m| m.offset(t_ms));
    let was = cx.scene.clip_now();
    cx.scene.clip_within(Rect { x: c.title.x, y: r.y, w: c.title.w, h: r.h });
    let sub_h = (SUB_SIZE * 1.2).round() + 2.0;
    let ty = if row.sub.is_some() { c.title.y - sub_h / 2.0 } else { c.title.y };
    cx.line(&row.title, &st, c.title.x + dx, ty);
    if let Some(sub) = &row.sub {
        let ss = ui::style(SUB_SIZE, 400, fade(ink, 0.55));
        let sub = ui::fit(cx.text, sub, &ss, c.title.w);
        cx.line(&sub, &ss, c.title.x, ty + c.title.h + 2.0);
    }
    cx.scene.restore_clip(was);
    let dur = crate::format::mmss(row.duration_s);
    let dst = ui::style(FONT, 400, fade(ink, 0.38));
    let dw = ui::width(cx.text, &dur, &dst);
    cx.line(&dur, &dst, c.dur.right() - dw, c.dur.y);
    for (ir, k) in &c.icons {
        let on = *k == RowTap::Star && row.starred == Some(true);
        let (bg, glyph_c) = if on { ([1.0, 211.0 / 255.0, 92.0 / 255.0, 0.13 * a], fade(STAR, 1.0)) } else { ([1.0, 1.0, 1.0, 0.06 * a], [1.0, 1.0, 1.0, 0.34 * a]) };
        ui::fill(cx.scene, *ir, ICON / 2.0, bg);
        let glyph = match k {
            RowTap::Star => "★",
            RowTap::Add => "✚",
            _ => "−",
        };
        ui::centred(cx.scene, cx.text, cx.gpu.as_deref_mut(), glyph, &ui::style(20.0, 400, glyph_c), ir.x + ir.w / 2.0, ir.y + ir.h / 2.0);
    }
    ui::fill(cx.scene, Rect { x: r.x, y: r.bottom(), w: r.w, h: BORDER }, 0.0, ui::LINE);
    m.is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Rect;

    fn row(title: &str) -> TrackRow {
        TrackRow { work_id: "h1:t".into(), number: "1".into(), title: title.into(), duration_s: 165.0, starred: Some(false), missing: false, removable: false, ..TrackRow::default() }
    }

    #[test]
    fn a_found_song_is_marked_then_fades() {
        // F2.4 .found: rgba(127,199,154,.22) held 0-40 % of 2.4 s, then eased out to clear
        assert_eq!(found_alpha(0.0), 0.22);
        assert_eq!(found_alpha(960.0), 0.22);
        let mid = found_alpha(1680.0);
        assert!(mid > 0.0 && mid < 0.22, "{mid}");
        assert!(found_alpha(1200.0) > found_alpha(2000.0));
        assert_eq!(found_alpha(2400.0), 0.0);
        assert_eq!(found_alpha(9000.0), 0.0);
    }

    #[test]
    fn a_row_lays_out_like_the_web_walls() {
        // the web wall's own first row at 2560x720 (tests/fixtures/web-open-rects-2560x720.json)
        let d: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/web-open-rects-2560x720.json")).unwrap();
        let n = |v: &serde_json::Value| v.as_f64().unwrap() as f32;
        let r = Rect { x: n(&d["firstRow"]["x"]), y: n(&d["firstRow"]["y"]), w: n(&d["firstRow"]["w"]), h: 64.0 };
        let c = cols(r, &row("A"));
        assert_eq!((c.no.x, c.no.w), (n(&d["rowParts"][0]["x"]), 32.0));
        assert_eq!((c.title.x, c.title.w), (n(&d["rowTitle"]["x"]), n(&d["rowTitle"]["w"])));
        assert_eq!((c.dur.x, c.dur.w), (n(&d["rowDur"]["x"]), 52.0));
        assert_eq!(c.icons.iter().map(|(r, t)| (r.x, r.y, *t)).collect::<Vec<_>>(), [(n(&d["rowParts"][1]["x"]), n(&d["rowParts"][1]["y"]), RowTap::Star), (n(&d["rowParts"][2]["x"]), n(&d["rowParts"][2]["y"]), RowTap::Add)]);
        // a playlist row has − too, and the title gives it room; one with no star has none
        let c = cols(r, &TrackRow { removable: true, ..row("A") });
        assert_eq!((c.icons.len(), c.title.w), (3, n(&d["rowTitle"]["w"]) - 52.0));
        assert_eq!(cols(r, &TrackRow { starred: None, ..row("A") }).icons.len(), 1);
    }

    #[test]
    fn the_live_row_shows_stop_in_accent_and_its_title_restarts_it() {
        let r = Rect { x: 0.0, y: 0.0, w: 580.0, h: 64.0 };
        let t = row("Waterloo");
        let c = cols(r, &t);
        let mid = |r: Rect| (r.x + r.w / 2.0, r.y + r.h / 2.0);
        let (nx, ny) = mid(c.no);
        assert_eq!(hit(r, &t, true, nx, ny), Some(RowTap::Stop), "the number is ■ on the live row");
        assert_eq!(hit(r, &t, false, nx, ny), Some(RowTap::Play));
        let (tx, ty) = mid(c.title);
        assert_eq!(hit(r, &t, true, tx, ty), Some(RowTap::Play), "the title always plays, restarting the live track");
        let (sx, sy) = mid(c.icons[0].0);
        assert_eq!(hit(r, &t, false, sx, sy), Some(RowTap::Star));
        let (dx, dy) = mid(c.dur);
        assert_eq!(hit(r, &t, false, dx, dy), None, "the length is not a control");
    }

    #[test]
    fn a_missing_row_is_dim_but_still_plays() {
        let r = Rect { x: 0.0, y: 0.0, w: 580.0, h: 64.0 };
        let t = TrackRow { missing: true, ..row("Gone") };
        assert_eq!(row_alpha(&t), 0.35);
        let c = cols(r, &t);
        assert_eq!(hit(r, &t, false, c.title.x + 5.0, 30.0), Some(RowTap::Play));
    }

    #[test]
    fn disc_headings_push_the_rows_down_and_are_not_taps() {
        let rows: Vec<TrackRow> = (0..4).map(|i| TrackRow { work_id: format!("h1:t{i}"), ..row("A") }).collect();
        let mut l = RowList::new(rows, 64.0);
        l.heads = vec![(0, "Disc 1".into()), (2, "Disc 2".into())];
        let p = l.pitch();
        assert_eq!(l.height(), 4.0 * p + 2.0 * HEAD_H);
        assert_eq!(l.span("h1:t0"), Some((HEAD_H, HEAD_H + 64.0)));
        assert_eq!(l.span("h1:t2"), Some((2.0 * p + 2.0 * HEAD_H, 2.0 * p + 2.0 * HEAD_H + 64.0)));
        assert_eq!(l.find("h1:t3"), Some(3.0 * p + 2.0 * HEAD_H + 32.0));
        l.list = Rect { x: 0.0, y: 0.0, w: 580.0, h: 2000.0 };
        let tx = 60.0;
        assert_eq!(l.hit(tx, HEAD_H / 2.0, None), None, "the heading");
        assert_eq!(l.hit(tx, HEAD_H + 30.0, None).map(|h| h.0), Some(0));
        assert_eq!(l.hit(tx, 2.0 * p + HEAD_H + 10.0, None), None, "disc 2's heading");
        assert_eq!(l.hit(tx, 2.0 * p + 2.0 * HEAD_H + 30.0, None).map(|h| h.0), Some(2));
    }

    #[test]
    fn compact_and_large_rows() {
        assert_eq!(row_h("compact"), 64.0);
        assert_eq!(row_h("large"), 76.0);
        assert_eq!(row_h("anything else"), 64.0);
    }

    #[test]
    fn a_long_title_marquees_like_the_web_wall() {
        // overflow 100: travel 110 px, max(3000, 110/26 s) = 4231 ms each way, eased, alternate
        assert_eq!(marquee_of(4.0), None, "6 px or less stays still");
        let m = marquee_of(100.0).unwrap();
        assert_eq!(m.travel, 110.0);
        assert!((m.period_ms - 110.0 / 26.0 * 1000.0).abs() < 0.01);
        assert_eq!(marquee_of(20.0).unwrap().period_ms, 3000.0);
        assert_eq!(m.offset(0.0), 0.0);
        assert!((m.offset(m.period_ms as f64 / 2.0) + 55.0).abs() < 0.5, "halfway: eased to half");
        assert!((m.offset(m.period_ms as f64) + 110.0).abs() < 0.01, "the end shown");
        assert!(m.offset(m.period_ms as f64 * 1.5) > -110.0 && m.offset(m.period_ms as f64 * 2.0).abs() < 0.01, "and back");
    }
}
