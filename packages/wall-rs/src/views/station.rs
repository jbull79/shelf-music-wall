//! A radio station opened on the shelf (F7, StationView.tsx): the actions column — its name, then
//! one of why it cannot play, ■ Stop or ▶ Play, then its facts, tags and homepage — and the pane,
//! which flows as one scrolling list: On now, On today and Recently played.

use crate::detail::StationPart;
use super::{button, draw_title, pane_list, title_lines, Ctx, Local, View, ViewNews, ViewTap, BUTTON_H, TITLE_H};
use crate::calls::{Call, CallTag};
use crate::geom::Rect;
use crate::layout::Jewel;
use crate::list::VList;
use crate::server::model::{KeptStation, PlayerState, ScheduleEntry, StationHistory, StationPlay};
use crate::text::{Style, Text};
use crate::ui;
use chrono::{FixedOffset, Offset};
use serde_json::json;

/// CSS's `line-height: normal` for the theme's sans, per px of size (a 15 px head measures 30 with
/// its 12 px of padding and its border).
const NORMAL: f32 = 1.15;
/// How far down a `normal` line box the baseline sits, per px of size (Arial's ascent .905 and
/// descent .212): what puts a row's mixed sizes on one baseline.
const BASELINE: f32 = 0.92;
/// The pane's own type size: nothing in it sets one, so it is the page's 16 px.
const FONT: f32 = 16.0;

/// The actions column in gl-open (theme.css): the title 16 above what comes next, a button's 12
/// below it, the facts 18 below either (margins collapse to the larger), in 15 px lines 1.75 apart.
const TITLE_GAP: f32 = 16.0;
const BUTTON_GAP: f32 = 12.0;
const META_GAP: f32 = 18.0;
const META_LINE: f32 = 15.0 * 1.75;
/// `.station-unplayable`: a box with a 1 px border, padding 16×20, radius 14, 16 below it; 17 px
/// lines 1.45 apart, all at .75.
const BOX_PAD_Y: f32 = 16.0;
const BOX_PAD_X: f32 = 20.0;
const BOX_RADIUS: f32 = 14.0;
const BOX_GAP: f32 = 16.0;
const BOX_FONT: f32 = 17.0;
const BOX_LINE: f32 = BOX_FONT * 1.45;
/// `.station-tags`: 12 below the facts, pills 8 apart each way; each 15 px, padding 4×12, a 1 px
/// border, at .75.
const TAGS_GAP: f32 = 12.0;
const TAG_GAP: f32 = 8.0;
const TAG_FONT: f32 = 15.0;
const TAG_PAD_Y: f32 = 4.0;
const TAG_PAD_X: f32 = 12.0;
/// `.station-home`: 10 below what is above it, 16 px at .45.
const HOME_GAP: f32 = 10.0;
const HOME_FONT: f32 = 16.0;

/// A track head (`.track-head`: 15 px, padding 0 4 12, a bottom border): 30 tall.
const HEAD_H: f32 = 30.0;
/// `.station-now`: padding 14 above and 16 below, the art 64 square (radius 8) 14 left of the text.
const NOW_TOP: f32 = 14.0;
const NOW_BOTTOM: f32 = 16.0;
const ART: f32 = 64.0;
const ART_RADIUS: f32 = 8.0;
const ART_GAP: f32 = 14.0;
/// The On now text column's three lines are 2 apart.
const NOW_TEXT_GAP: f32 = 2.0;
/// `.sched-row`: a grid of 3.4em and the rest, 12 apart, padding 7 above and below.
const SCHED_PAD: f32 = 7.0;
const SCHED_TIME_W: f32 = 3.4 * FONT;
const SCHED_GAP: f32 = 12.0;
/// `.station-play`: 19 px, at least 56 tall with its padding of 6 and its border, the parts 16 apart.
const PLAY_FONT: f32 = 19.0;
const PLAY_MIN_H: f32 = 56.0;
const PLAY_PAD: f32 = 6.0;
const PLAY_GAP: f32 = 16.0;

/// What the history says when it has nothing to list (F7.3).
const NO_METADATA: &str = "This station streams in HLS, which carries no track information.";
const NOT_PLAYING: &str = "Play this station and what it announces appears here.";
const NOTHING_BEFORE: &str = "Nothing before this yet.";
const NOTHING_YET: &str = "Nothing announced yet — some stations never do.";

/// "101 kbps AAC+": the bitrate in whole kbps, then the codec; None with neither.
fn quality(s: &KeptStation) -> Option<String> {
    let parts: Vec<String> = [s.bitrate.map(|b| format!("{} kbps", (b as f64 / 1000.0).round())), s.codec.clone()].into_iter().flatten().filter(|p| !p.is_empty()).collect();
    (!parts.is_empty()).then(|| parts.join(" "))
}

/// "genre · CC · lang · quality", the parts it has, and " · off air" when it is unavailable (F7.2).
fn facts(s: &KeptStation) -> String {
    let parts: Vec<String> = [s.genre.clone(), s.country_code.clone(), s.language.clone(), quality(s)].into_iter().flatten().filter(|p| !p.is_empty()).collect();
    format!("{}{}", parts.join(" · "), if s.available { "" } else { " · off air" })
}

/// The homepage as it is shown: without `http://` or `https://` and one trailing `/`.
fn homepage(url: &str) -> String {
    let s = url.strip_prefix("http://").or_else(|| url.strip_prefix("https://")).unwrap_or(url);
    s.strip_suffix('/').unwrap_or(s).to_string()
}

/// "20:29" from the server's "2026-10-08 19:29:30", which SQLite writes in UTC, in the wall's own
/// time (the web wall shows the UTC hour). Anything else shows the HH:MM after its date, as the web's.
pub fn clock(stamp: &str, offset: &FixedOffset) -> String {
    let utc = chrono::NaiveDateTime::parse_from_str(stamp, "%Y-%m-%d %H:%M:%S").map(|t| t.and_utc()).or_else(|_| chrono::DateTime::parse_from_rfc3339(stamp).map(|t| t.to_utc()));
    match utc {
        Ok(t) => super::on_clock(t, offset).format("%H:%M").to_string(),
        Err(_) => {
            let time = if stamp.contains('T') { stamp.split('T').nth(1) } else { stamp.split(' ').nth(1) };
            time.map(|t| t.chars().take(5).collect()).unwrap_or_default()
        }
    }
}

/// A programme's start or end: an ISO instant (RMS gives UTC), or None.
fn instant(iso: &str) -> Option<Local> {
    chrono::DateTime::parse_from_rfc3339(iso).ok()
}

/// The player is on this station, playing or paused (F7.2: paused counts as playing).
fn on_it(id: u64, p: &PlayerState) -> bool {
    p.playing_work_id() == Some(format!("station:{id}").as_str())
}

/// What this station says it is playing, while the player is on it.
fn its_title(id: u64, p: &PlayerState) -> Option<String> {
    (p.current_work_id() == Some(format!("station:{id}").as_str())).then(|| p.live_title().map(str::to_string)).flatten()
}

/// Measures a line as the wall will draw it, from each character's advance (cheap enough for a
/// whole history in one frame).
fn measure(text: &mut Text) -> impl FnMut(&str, &Style) -> f32 + '_ {
    move |s, st| text.estimate_width(s, st)
}

/// Words wrapped greedily into lines no wider than `w`, as `m` measures them (one that is wider
/// than `w` has a line of its own and runs over).
fn wrap(m: &mut dyn FnMut(&str, &Style) -> f32, s: &str, st: &Style, w: f32) -> Vec<String> {
    let space = m(" ", st).max(st.size * 0.25);
    let mut lines: Vec<String> = Vec::new();
    let mut x = 0.0;
    for word in s.split_whitespace() {
        let ww = m(word, st);
        match lines.last_mut() {
            Some(l) if x + space + ww <= w => {
                l.push(' ');
                l.push_str(word);
                x += space + ww;
            }
            _ => {
                lines.push(word.to_string());
                x = ww;
            }
        }
    }
    lines
}

/// The widest word: as narrow as the text can wrap (CSS's min-content).
fn widest(m: &mut dyn FnMut(&str, &Style) -> f32, s: &str, st: &Style) -> f32 {
    s.split_whitespace().map(|w| m(w, st)).fold(0.0, f32::max)
}

/// The text on one line, spaces collapsed (CSS's max-content).
fn one_line(m: &mut dyn FnMut(&str, &Style) -> f32, s: &str, st: &Style) -> f32 {
    m(&s.split_whitespace().collect::<Vec<_>>().join(" "), st)
}

/// Blocks stacked down the actions column with CSS's collapsing margins: two blocks are as far
/// apart as the larger of the margins that meet, and an empty block's margins meet through it.
#[derive(Default)]
struct Stack {
    y: f32,
    margin: f32,
}

impl Stack {
    /// Where a block `h` tall goes, with its margins.
    fn put(&mut self, above: f32, h: f32, below: f32) -> f32 {
        let gap = self.margin.max(above);
        if h <= 0.0 {
            self.margin = self.margin.max(above).max(below);
            return self.y + gap;
        }
        let y = self.y + gap;
        self.y = y + h;
        self.margin = below;
        y
    }
}

/// What a line of the pane is: a programme's time and title turn accent while it is on.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Role {
    Plain,
    Time,
    Title,
}

/// A line of the pane: its CSS line box `lh` tall with its top-left at (x, y) from its piece's.
#[derive(Clone, Debug)]
struct Run {
    s: String,
    st: Style,
    x: f32,
    y: f32,
    lh: f32,
    role: Role,
}

/// What a piece of the pane is.
#[derive(Clone, Debug, PartialEq)]
enum What {
    /// On now, with the live art's box (from the piece's top-left) when the player has art.
    Now(Option<Rect>),
    Head,
    /// A programme of On today: its place in the schedule.
    Programme(usize),
    /// A row of Recently played.
    Play,
    /// The history's message when it has nothing to list.
    Empty,
}

/// A piece of the pane's flow: where it starts down the flow, how tall it is, its lines, and the
/// colour of its bottom border.
#[derive(Clone, Debug)]
struct Piece {
    y: f32,
    h: f32,
    what: What,
    runs: Vec<Run>,
    border: Option<[f32; 4]>,
}

/// The pane laid out for a width and the wall's clock offset.
#[derive(Clone, Debug)]
struct Flow {
    w: f32,
    offset: FixedOffset,
    pieces: Vec<Piece>,
    /// On today's span down the flow (its head and rows), and the history list's (below its head).
    schedule: Option<(f32, f32)>,
    history: (f32, f32),
    h: f32,
}

impl Flow {
    fn add(&mut self, mut p: Piece) {
        p.y = self.h;
        self.h += p.h;
        self.pieces.push(p);
    }
}

fn head_style() -> Style {
    Style { letter_spacing_em: 0.13, uppercase: true, ..ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.4]) }
}

/// A track head: its words left, its count right (as the album's head is drawn).
fn head(m: &mut dyn FnMut(&str, &Style) -> f32, left: &str, right: Option<String>, w: f32) -> Piece {
    let st = head_style();
    let lh = st.size * 1.2;
    let mut runs = vec![Run { s: left.into(), st, x: 4.0, y: 0.0, lh, role: Role::Plain }];
    if let Some(r) = right {
        let rw = m(&r, &st);
        runs.push(Run { s: r, st, x: w - 4.0 - rw, y: 0.0, lh, role: Role::Plain });
    }
    Piece { y: 0.0, h: HEAD_H, what: What::Head, runs, border: Some([1.0, 1.0, 1.0, 0.13]) }
}

/// On now (`.station-now`): the art's box if there is art, beside the label, the title and the
/// artist, both centred on the row.
fn now_piece(m: &mut dyn FnMut(&str, &Style) -> f32, p: &StationPlay, art: bool, w: f32) -> Piece {
    let tx = if art { ART + ART_GAP } else { 0.0 };
    let tw = w - tx;
    let label = Style { letter_spacing_em: 0.09, uppercase: true, ..ui::style(13.0, 700, ui::ACCENT) };
    let title = ui::style(24.0, 400, ui::FG);
    let mut items = vec![(vec!["On now".to_string()], label), (wrap(m, &p.title, &title, tw), title)];
    if let Some(a) = &p.artist {
        let st = ui::style(18.0, 400, [1.0, 1.0, 1.0, 0.55]);
        items.push((wrap(m, a, &st, tw), st));
    }
    let mut runs = Vec::new();
    let mut y = 0.0;
    for (k, (lines, st)) in items.into_iter().enumerate() {
        if k > 0 {
            y += NOW_TEXT_GAP;
        }
        let lh = st.size * NORMAL;
        for l in lines {
            runs.push(Run { s: l, st, x: tx, y, lh, role: Role::Plain });
            y += lh;
        }
    }
    let content = y.max(if art { ART } else { 0.0 });
    for r in &mut runs {
        r.y += NOW_TOP + (content - y) / 2.0;
    }
    let art = art.then(|| Rect { x: 0.0, y: NOW_TOP + (content - ART) / 2.0, w: ART, h: ART });
    Piece { y: 0.0, h: NOW_TOP + content + NOW_BOTTOM + 1.0, what: What::Now(art), runs, border: Some(ui::LINE) }
}

/// A programme of On today (`.sched-row`): its local start, its title in 600 beside it, the
/// subtitle under the title at 15 px and .5.
fn programme_piece(m: &mut dyn FnMut(&str, &Style) -> f32, i: usize, p: &ScheduleEntry, time: String, w: f32) -> Piece {
    let (lh, sub_lh) = (FONT * NORMAL, 15.0 * NORMAL);
    let tx = SCHED_TIME_W + SCHED_GAP;
    let title_st = ui::style(FONT, 600, ui::FG);
    let sub_st = ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.5]);
    let titles = wrap(m, &p.title, &title_st, w - tx);
    let subs = p.subtitle.as_deref().map(|s| wrap(m, s, &sub_st, w - tx)).unwrap_or_default();
    let first = (if time.is_empty() { 0 } else { 1 }).max(titles.len()) as f32 * lh;
    let mut runs = Vec::new();
    if !time.is_empty() {
        runs.push(Run { s: time, st: ui::style(FONT, 400, [1.0, 1.0, 1.0, 0.5]), x: 0.0, y: SCHED_PAD, lh, role: Role::Time });
    }
    for (k, l) in titles.into_iter().enumerate() {
        runs.push(Run { s: l, st: title_st, x: tx, y: SCHED_PAD + k as f32 * lh, lh, role: Role::Title });
    }
    let n = subs.len() as f32;
    for (k, l) in subs.into_iter().enumerate() {
        runs.push(Run { s: l, st: sub_st, x: tx, y: SCHED_PAD + first + k as f32 * sub_lh, lh: sub_lh, role: Role::Plain });
    }
    Piece { y: 0.0, h: SCHED_PAD + first + n * sub_lh + SCHED_PAD + 1.0, what: What::Programme(i), runs, border: Some(ui::LINE) }
}

/// A row of Recently played (`.station-play`): when it was first heard, the title taking the room
/// left, the artist; on one baseline, the title and artist wrapping as the web's flex row does.
fn play_piece(m: &mut dyn FnMut(&str, &Style) -> f32, p: &StationPlay, when: String, w: f32) -> Piece {
    let when_st = ui::style(16.0, 400, [1.0, 1.0, 1.0, 0.4]);
    let title_st = ui::style(PLAY_FONT, 400, ui::FG);
    let artist_st = ui::style(17.0, 400, [1.0, 1.0, 1.0, 0.5]);
    let artist = p.artist.clone().unwrap_or_default();
    let when_w = m(&when, &when_st);
    // the title grows into what is left (flex: 1 from 0); squeezed, the artist gives way down to
    // its widest word, and the title never goes below its own
    let room = (w - when_w - 2.0 * PLAY_GAP).max(0.0);
    let title_min = widest(m, &p.title, &title_st);
    let mut artist_w = one_line(m, &artist, &artist_st);
    if room - artist_w < title_min {
        artist_w = (room - title_min).max(widest(m, &artist, &artist_st));
    }
    let title_w = (room - artist_w).max(title_min);
    let when = if when.is_empty() { vec![] } else { vec![when] };
    let parts = [
        (when, when_st, 0.0),
        (wrap(m, &p.title, &title_st, title_w), title_st, when_w + PLAY_GAP),
        (wrap(m, &artist, &artist_st, artist_w), artist_st, when_w + PLAY_GAP + title_w + PLAY_GAP),
    ];
    let base = parts.iter().filter(|p| !p.0.is_empty()).map(|p| p.1.size * BASELINE).fold(0.0, f32::max);
    let mut runs = Vec::new();
    let mut content: f32 = 0.0;
    for (lines, st, x) in parts {
        let lh = st.size * NORMAL;
        let top = PLAY_PAD + base - st.size * BASELINE;
        content = content.max(top - PLAY_PAD + lines.len() as f32 * lh);
        for (k, l) in lines.into_iter().enumerate() {
            runs.push(Run { s: l, st, x, y: top + k as f32 * lh, lh, role: Role::Plain });
        }
    }
    Piece { y: 0.0, h: (PLAY_PAD + content + PLAY_PAD + 1.0).max(PLAY_MIN_H), what: What::Play, runs, border: Some(ui::LINE) }
}

/// The history's message (`.empty`, unstyled there: the page's 16 px).
fn empty_piece(m: &mut dyn FnMut(&str, &Style) -> f32, msg: &str, w: f32) -> Piece {
    let st = ui::style(FONT, 400, ui::FG);
    let lh = FONT * NORMAL;
    let runs: Vec<Run> = wrap(m, msg, &st, w).into_iter().enumerate().map(|(k, s)| Run { s, st, x: 0.0, y: k as f32 * lh, lh, role: Role::Plain }).collect();
    Piece { y: 0.0, h: runs.len() as f32 * lh, what: What::Empty, runs, border: None }
}

/// A programme's line as it is drawn now: its time and title in accent while it is on, the time bold.
fn lit(r: &Run, live: bool) -> Style {
    match (r.role, live) {
        (Role::Time, true) => Style { weight: 700, colour: ui::ACCENT, ..r.st },
        (Role::Title, true) => Style { colour: ui::ACCENT, ..r.st },
        _ => r.st,
    }
}

pub struct StationView {
    station: KeptStation,
    schedule: Vec<ScheduleEntry>,
    /// Each programme's start and end, read once.
    times: Vec<(Option<Local>, Option<Local>)>,
    history: StationHistory,
    /// The player is on this station (playing or paused).
    playing: bool,
    /// What it last said it was playing, while the player is on it (a change refetches, F7.1).
    live_title: Option<String>,
    live_art: Option<String>,
    /// The pane as last laid out (until the width, the clock's offset or the player changes it).
    flow: Option<Flow>,
    /// The flow's height less the shell's list's top: the list's whole height.
    list_h: f32,
    /// ■ Stop or ▶ Play as last drawn.
    button: Option<(Rect, ViewTap)>,
}

impl StationView {
    pub fn new(station: KeptStation, schedule: Vec<ScheduleEntry>, history: StationHistory, _row_h: f32, player: &PlayerState) -> StationView {
        let times = schedule.iter().map(|p| (instant(&p.start), instant(&p.end))).collect();
        let mut v = StationView {
            playing: on_it(station.id, player),
            live_title: its_title(station.id, player),
            live_art: player.live_art().map(str::to_string),
            station,
            schedule,
            times,
            history,
            flow: None,
            list_h: 0.0,
            button: None,
        };
        // a first guess at the list's height, every line unwrapped, until the first draw measures
        // it (a refetch's new view keeps most of the list's place)
        v.list_h = (v.lay(&mut |_: &str, _: &Style| 0.0, crate::layout::PANE_W, chrono::Utc.fix()).h).max(0.0);
        v
    }

    /// On now (the newest play, only while the player is on this station) and the plays listed
    /// below it (F7.3).
    fn split(&self) -> (Option<&StationPlay>, &[StationPlay]) {
        match (self.playing, self.history.played.split_first()) {
            (true, Some((newest, earlier))) => (Some(newest), earlier),
            _ => (None, &self.history.played),
        }
    }

    /// What the history says when it lists nothing, in the web wall's order.
    fn empty_message(&self) -> Option<&'static str> {
        let (now, listed) = self.split();
        if !listed.is_empty() {
            return None;
        }
        Some(if !self.station.has_metadata {
            NO_METADATA
        } else if !self.playing {
            NOT_PLAYING
        } else if now.is_some() {
            NOTHING_BEFORE
        } else {
            NOTHING_YET
        })
    }

    /// Whether programme `i` is on at `now` (start ≤ now < end).
    fn live(&self, i: usize, now: Local) -> bool {
        matches!(self.times.get(i), Some((Some(s), Some(e))) if *s <= now && now < *e)
    }

    /// The pane's flow, `w` wide, its times in `offset`.
    fn lay(&self, m: &mut dyn FnMut(&str, &Style) -> f32, w: f32, offset: FixedOffset) -> Flow {
        let mut f = Flow { w, offset, pieces: Vec::new(), schedule: None, history: (0.0, 0.0), h: 0.0 };
        let (now, listed) = self.split();
        if let Some(p) = now {
            f.add(now_piece(m, p, self.live_art.is_some(), w));
        }
        if !self.schedule.is_empty() {
            let top = f.h;
            f.add(head(m, "On today", None, w));
            for (i, p) in self.schedule.iter().enumerate() {
                let time = self.times[i].0.map(|t| super::on_clock(t, &offset).format("%H:%M").to_string()).unwrap_or_default();
                f.add(programme_piece(m, i, p, time, w));
            }
            f.schedule = Some((top, f.h - top));
        }
        f.add(head(m, "Recently played", Some(listed.len().to_string()), w));
        let top = f.h;
        match self.empty_message() {
            Some(msg) => f.add(empty_piece(m, msg, w)),
            None => {
                for p in listed {
                    f.add(play_piece(m, p, clock(p.first_heard.as_deref().unwrap_or(""), &offset), w));
                }
            }
        }
        f.history = (top, f.h - top);
        f
    }

    /// The actions column: the title, the one control, the facts, the tags, the homepage.
    fn draw_actions(&mut self, cx: &mut Ctx, j: &Jewel) {
        let s = &self.station;
        let (x, w) = j.actions_content();
        let lines = title_lines(cx.text, &s.name, w);
        let box_st = ui::style(BOX_FONT, 400, [1.0, 1.0, 1.0, 0.75]);
        let meta_st = ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.5]);
        let tag_st = ui::style(TAG_FONT, 400, [1.0, 1.0, 1.0, 0.75]);
        let home_st = ui::style(HOME_FONT, 400, [1.0, 1.0, 1.0, 0.45]);
        let facts = facts(s);
        let home = s.homepage.as_deref().map(homepage);
        let (reason, fact_lines, pills, home_lines) = {
            let mut m = measure(cx.text);
            let reason = s.unplayable_reason.as_deref().map(|r| wrap(&mut m, r, &box_st, w - 2.0 * (BOX_PAD_X + 1.0)));
            let fact_lines = wrap(&mut m, &facts, &meta_st, w);
            // the pills, left to right, a new line when one would run past the column
            let tag_h = 2.0 + 2.0 * TAG_PAD_Y + TAG_FONT * NORMAL;
            let (mut px, mut py) = (0.0, 0.0);
            let mut pills = Vec::new();
            for t in &s.tags {
                let pw = (m(t, &tag_st) + 2.0 * (TAG_PAD_X + 1.0)).min(w);
                if px > 0.0 && px + pw > w {
                    px = 0.0;
                    py += tag_h + TAG_GAP;
                }
                pills.push((Rect { x: px, y: py, w: pw, h: tag_h }, t.as_str()));
                px += pw + TAG_GAP;
            }
            let home_lines = home.as_deref().map(|h| wrap(&mut m, h, &home_st, w));
            (reason, fact_lines, pills, home_lines)
        };
        let th = TITLE_H * lines.len() as f32;
        let control_h = reason.as_ref().map_or(BUTTON_H, |l| 2.0 + 2.0 * BOX_PAD_Y + l.len() as f32 * BOX_LINE);
        let tags_h = pills.last().map_or(0.0, |(r, _)| r.bottom());
        let home_lh = HOME_FONT * NORMAL;
        let home_h = home_lines.as_ref().map_or(0.0, |l| l.len() as f32 * home_lh);
        let mut st = Stack::default();
        let title_y = st.put(0.0, th, TITLE_GAP);
        let control_y = st.put(0.0, control_h, if reason.is_some() { BOX_GAP } else { BUTTON_GAP });
        let facts_h = fact_lines.len() as f32 * META_LINE;
        let facts_y = st.put(META_GAP, facts_h, 0.0);
        let tags_y = (!pills.is_empty()).then(|| st.put(TAGS_GAP, tags_h, 0.0));
        let home_y = home.as_ref().map(|_| st.put(HOME_GAP, home_h, 0.0));
        let top = j.actions_top(st.y);
        draw_title(cx, &lines, &s.name, x, top + title_y, w);
        let r = Rect { x, y: top + control_y, w, h: control_h };
        self.button = None;
        if let (Some(why), Some(lines)) = (&s.unplayable_reason, &reason) {
            ui::fill(cx.scene, r, BOX_RADIUS, [1.0, 1.0, 1.0, 0.04 * 0.75]);
            ui::border(cx.scene, r, BOX_RADIUS, [1.0, 1.0, 1.0, 0.08 * 0.75]);
            for (k, l) in lines.iter().enumerate() {
                cx.line(l, &box_st, r.x + 1.0 + BOX_PAD_X, r.y + 1.0 + BOX_PAD_Y + k as f32 * BOX_LINE + (BOX_LINE - BOX_FONT * 1.2) / 2.0);
            }
            cx.element("station-unplayable", r, why);
        } else if self.playing {
            button(cx, r, "■ Stop", None, true, "station-stop", json!({}));
            self.button = Some((r, ViewTap::Calls(CallTag::None, vec![Call::Stop])));
        } else {
            button(cx, r, "▶ Play", None, true, "station-play", json!({}));
            self.button = Some((r, ViewTap::Calls(CallTag::RefreshShelf, vec![Call::PlayStation { id: s.id }])));
        }
        let fy = top + facts_y;
        for (k, l) in fact_lines.iter().enumerate() {
            cx.line(l, &meta_st, x, fy + k as f32 * META_LINE + (META_LINE - 18.0) / 2.0);
        }
        cx.element("station-facts", Rect { x, y: fy, w, h: facts_h }, &facts);
        if let Some(ty) = tags_y {
            let ty = top + ty;
            for (p, t) in &pills {
                let p = Rect { x: x + p.x, y: ty + p.y, ..*p };
                ui::border(cx.scene, p, p.h / 2.0, [1.0, 1.0, 1.0, 0.08 * 0.75]);
                cx.line(t, &tag_st, p.x + 1.0 + TAG_PAD_X, p.y + 1.0 + TAG_PAD_Y + (TAG_FONT * NORMAL - TAG_FONT * 1.2) / 2.0);
            }
            cx.element("station-tags", Rect { x, y: ty, w, h: tags_h }, &s.tags.join("\n"));
        }
        if let (Some(hy), Some(h), Some(lines)) = (home_y, &home, &home_lines) {
            let hy = top + hy;
            for (k, l) in lines.iter().enumerate() {
                cx.line(l, &home_st, x, hy + k as f32 * home_lh + (home_lh - HOME_FONT * 1.2) / 2.0);
            }
            cx.element("station-home", Rect { x, y: hy, w, h: home_h }, h);
        }
    }

    /// The pane: one list from its top, scrolled by `list`, only what is in it drawn.
    fn draw_pane(&mut self, cx: &mut Ctx, j: &Jewel, list: &VList) {
        let w = j.list.w;
        let offset = *cx.now_local.offset();
        if self.flow.as_ref().is_none_or(|f| f.w != w || f.offset != offset) {
            let mut m = measure(cx.text);
            self.flow = Some(self.lay(&mut m, w, offset));
        }
        let Some(flow) = self.flow.as_ref() else { return };
        self.list_h = flow.h;
        let x = j.list.x;
        let top = j.pane.y - list.offset();
        let window = Rect { x, y: j.pane.y, w, h: j.pane.h };
        let was = cx.scene.clip_now();
        cx.scene.clip_within(window);
        for p in &flow.pieces {
            let r = Rect { x, y: top + p.y, w, h: p.h };
            if r.bottom() <= window.y || r.y >= window.bottom() {
                continue;
            }
            let live = matches!(p.what, What::Programme(i) if self.live(i, cx.now_local));
            if let What::Now(Some(a)) = p.what {
                let ar = Rect { x: r.x + a.x, y: r.y + a.y, ..a };
                ui::fill(cx.scene, ar, ART_RADIUS, [1.0, 1.0, 1.0, 0.06]);
                let id = self.live_art.as_deref().map(crate::art::job_id).filter(|id| cx.gpu.as_ref().is_some_and(|g| g.has_image(*id)));
                if let Some(id) = id {
                    cx.scene.push(crate::scene::Tex::Image(id), crate::scene::Quad::rounded(ar, ART_RADIUS, [1.0; 4]));
                }
            }
            for run in &p.runs {
                cx.line(&run.s, &lit(run, live), r.x + run.x, r.y + run.y + (run.lh - run.st.size * 1.2) / 2.0);
            }
            if let Some(c) = p.border {
                ui::fill(cx.scene, Rect { x, y: r.bottom() - 1.0, w, h: 1.0 }, 0.0, c);
            }
            if let What::Programme(i) = p.what {
                cx.element_with("sched-row", r, &self.schedule[i].title, json!({ "live": live }));
            }
        }
        cx.scene.restore_clip(was);
        // the blocks, whether or not they are scrolled into sight
        for p in &flow.pieces {
            let r = Rect { x, y: top + p.y, w, h: p.h };
            match p.what {
                What::Now(art) => {
                    let (newest, _) = self.split();
                    let text = newest.map(|n| ["On now", n.title.as_str()].into_iter().chain(n.artist.as_deref()).collect::<Vec<_>>().join("\n")).unwrap_or_default();
                    cx.element("station-now", r, &text);
                    if let Some(a) = art {
                        cx.element("station-now-art", Rect { x: r.x + a.x, y: r.y + a.y, ..a }, "");
                    }
                }
                What::Empty => cx.element("station-history-empty", r, self.empty_message().unwrap_or("")),
                _ => {}
            }
        }
        if let Some((y, h)) = flow.schedule {
            cx.element("station-schedule", Rect { x, y: top + y, w, h }, "");
        }
        // the history list fills what is left of the pane (flex: 1)
        let (y, h) = flow.history;
        cx.element("station-history", Rect { x, y: top + y, w, h: h.max(window.bottom() - (top + y)) }, "");
    }
}

impl View for StationView {
    fn cover_play(&self) -> Option<Vec<Call>> {
        Some(vec![Call::PlayStation { id: self.station.id }])
    }
    // a live station cannot be queued: a long push on ▶ does nothing (the owner, 2026-10-27)
    fn holds(&self, p: &PlayerState) -> bool {
        p.current_work_id() == Some(format!("station:{}", self.station.id).as_str())
    }

    fn testid(&self) -> &'static str {
        "station-view"
    }

    fn list_h(&self) -> f32 {
        self.list_h
    }
    fn list_rect(&self, j: &Jewel) -> Rect {
        pane_list(j)
    }

    fn draw(&mut self, cx: &mut Ctx, j: &Jewel, rows_shown: bool, list: &VList) {
        cx.element_with("station-view", j.view, "", json!({ "stationId": self.station.id }));
        let aclip = cx.actions_part();
        self.draw_actions(cx, j);
        cx.end_part(aclip);
        let clip = cx.pane_part();
        if rows_shown {
            self.draw_pane(cx, j, list);
        }
        cx.end_part(clip);
    }

    fn hit(&self, x: f32, y: f32) -> Option<ViewTap> {
        self.button.as_ref().filter(|(r, _)| r.contains(x, y)).map(|(_, t)| t.clone())
    }

    /// On now's picture (F7.3): the live art, while On now shows.
    fn pictures(&self, m: &crate::geom::Metrics) -> Vec<crate::art::Job> {
        let px = (ART * m.scale).round() as u32;
        match (&self.live_art, self.split().0) {
            (Some(path), Some(_)) => vec![crate::art::Job { id: crate::art::job_id(path), path: path.clone(), w: px, h: px }],
            _ => Vec::new(),
        }
    }

    /// A new title from this station means a new row in its history: fetch it again (F7.1). The
    /// player coming onto it or leaving it (■ Stop or ▶ Play, On now) or new art is a redraw.
    fn set_player(&mut self, p: &PlayerState) -> ViewNews {
        let playing = on_it(self.station.id, p);
        let title = its_title(self.station.id, p);
        let art = p.live_art().map(str::to_string);
        let news = if title.is_some() && title != self.live_title {
            ViewNews::Refetch
        } else if playing != self.playing || (playing && art != self.live_art) {
            ViewNews::Redraw
        } else {
            ViewNews::Same
        };
        if playing != self.playing || art != self.live_art {
            self.flow = None;
        }
        self.playing = playing;
        self.live_title = title;
        self.live_art = art;
        news
    }

    /// Bug 12: the next programme boundary (a start or an end still to come), so the live mark
    /// moves on one wake there; rounded up to the ms, so the wake is never early.
    /// Its schedule or history, fetched on their own after the record (F7.1).
    fn station_part(&mut self, part: StationPart) -> ViewNews {
        match part {
            StationPart::Schedule(s) => {
                self.times = s.iter().map(|p| (instant(&p.start), instant(&p.end))).collect();
                self.schedule = s;
            }
            StationPart::History(h) => self.history = h,
        }
        self.flow = None;
        ViewNews::Redraw
    }

    fn changes_in(&self, now: Local) -> Option<f64> {
        let next = self.times.iter().flat_map(|(s, e)| [*s, *e]).flatten().filter(|t| *t > now).min()?;
        let us = (next - now).num_microseconds()?;
        Some((us as f64 / 1000.0).ceil())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::{Call, CallTag};
    use crate::geom::{metrics, Rect};
    use crate::layout::jewel;
    use crate::scene::{Element, Scene};
    use crate::server::model::StationPlay;
    use crate::text::Text;
    use crate::views::{test_local, Layers};
    use serde_json::json;

    /// BBC Radio 1 as shelf keeps it, with `over` laid on top.
    fn station(over: serde_json::Value) -> KeptStation {
        let mut v = json!({ "id": 2, "artHash": "aa90df8099d115f0", "name": "BBC Radio 1", "genre": null, "tags": [], "countryCode": "GB",
            "region": null, "language": "english", "homepage": "http://www.bbc.co.uk/radio1", "logoUrl": null, "available": true,
            "provider": "radiobrowser", "lastPlayedAt": "2026-10-08 18:57:26", "unplayableReason": null, "hasMetadata": true, "codec": "AAC+", "bitrate": 101000 });
        for (k, x) in over.as_object().unwrap() {
            v[k] = x.clone();
        }
        serde_json::from_value(v).unwrap()
    }
    fn player(status: &str, work_id: &str, live_title: Option<&str>, live_art: Option<&str>) -> PlayerState {
        PlayerState::from_value(&json!({ "status": status, "current": { "workId": work_id }, "liveTitle": live_title, "liveArt": live_art, "queue": [], "index": 0 }))
    }
    fn stopped() -> PlayerState {
        player("stopped", "station:2", None, None)
    }
    fn on_air() -> PlayerState {
        player("playing", "station:2", Some("Souvenir - Josh Baker"), None)
    }
    fn play(title: &str, artist: Option<&str>, first_heard: &str) -> StationPlay {
        StationPlay { title: title.into(), artist: artist.map(str::to_string), first_heard: Some(first_heard.into()) }
    }
    /// What shelf's history said, newest first (the server's UTC stamps).
    fn heard() -> StationHistory {
        let played = vec![
            play("Souvenir", Some("Josh Baker & rhys from the sticks"), "2026-10-08 19:29:30"),
            play("What You Talking Bout", Some("Arielle Free, Airwolf Paradise & KLP"), "2026-10-08 19:26:58"),
            play("Gameshow", None, "2026-10-08 18:57:26"),
        ];
        StationHistory { current: Some(played[0].clone()), played }
    }
    fn programme(start: &str, end: &str, title: &str, subtitle: Option<&str>) -> ScheduleEntry {
        ScheduleEntry { start: start.into(), end: end.into(), title: title.into(), subtitle: subtitle.map(str::to_string) }
    }
    /// Three programmes around the test's wall time (14:05 at +01:00 is 13:05 UTC).
    fn today() -> Vec<ScheduleEntry> {
        vec![
            programme("2026-10-18T12:00:00Z", "2026-10-18T13:00:00Z", "Radio 1 00s", Some("with Sam and Danni")),
            programme("2026-10-18T13:00:00Z", "2026-10-18T15:00:00Z", "Radio 1 Anthems", None),
            programme("2026-10-18T15:00:00Z", "2026-10-18T16:00:00Z", "Radio 1 Dance", Some("with Danny Howard")),
        ]
    }
    fn view(s: KeptStation, schedule: Vec<ScheduleEntry>, history: StationHistory, p: &PlayerState) -> StationView {
        StationView::new(s, schedule, history, 64.0, p)
    }
    fn m() -> crate::geom::Metrics {
        metrics(2560.0, 720.0, 1.0, "auto")
    }
    fn jw() -> Jewel {
        jewel(&m(), 266.0)
    }
    /// Draw it fully open at 2560×720 at the wall time `now`, its list scrolled to `scroll`.
    fn drawn_scrolled(v: &mut StationView, now: Local, scroll: f32) -> Scene {
        let (m, j) = (m(), jw());
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        // twice, as the shell does: its list learns the view's height from the frame before
        for _ in 0..2 {
            let mut list = VList::default();
            list.set_content(v.list_h(), pane_list(&j).h);
            list.drag_start();
            list.drag(-scroll);
            s = Scene::new([0.0; 4]);
            s.set_tracking(true);
            v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3000.0, press: None, track_fade: None, layers: Layers::REST, now_local: now, rows_since: None }, &j, true, &list);
        }
        s
    }
    fn drawn_at(v: &mut StationView, now: Local) -> Scene {
        drawn_scrolled(v, now, 0.0)
    }
    fn drawn(v: &mut StationView) -> Scene {
        drawn_at(v, test_local())
    }
    fn els<'a>(s: &'a Scene, id: &str) -> Vec<&'a Element> {
        s.elements().iter().filter(|e| e.testid == id).collect()
    }
    fn el<'a>(s: &'a Scene, id: &str) -> &'a Element {
        els(s, id).first().copied().unwrap_or_else(|| panic!("no {id}"))
    }
    fn tap(v: &StationView, r: Rect) -> Option<ViewTap> {
        v.hit(r.x + r.w / 2.0, r.y + r.h / 2.0)
    }
    /// The runs of each piece of this kind in the pane, as text.
    fn runs(v: &StationView, what: fn(&What) -> bool) -> Vec<Vec<String>> {
        v.flow.as_ref().expect("laid out").pieces.iter().filter(|p| what(&p.what)).map(|p| p.runs.iter().map(|r| r.s.clone()).collect()).collect()
    }

    #[test]
    fn a_station_shows_exactly_one_of_unplayable_stop_or_play() {
        let ids = ["station-unplayable", "station-stop", "station-play"];
        let shown = |s: &Scene| ids.into_iter().filter(|id| !els(s, id).is_empty()).collect::<Vec<_>>();
        // not on the player (or on it but stopped, or another station on): ▶ Play, then a shelf refresh
        for p in [stopped(), player("playing", "station:9", Some("Elsewhere"), None), player("playing", "h1:album", None, None)] {
            let mut v = view(station(json!({})), vec![], StationHistory::default(), &p);
            let s = drawn(&mut v);
            assert_eq!(shown(&s), ["station-play"]);
            let b = el(&s, "station-play");
            assert_eq!(b.text, "▶ Play");
            assert_eq!(tap(&v, b.rect), Some(ViewTap::Calls(CallTag::RefreshShelf, vec![Call::PlayStation { id: 2 }])));
        }
        // on the player, playing or paused (F7.2: paused counts): ■ Stop
        for status in ["playing", "paused"] {
            let mut v = view(station(json!({})), vec![], StationHistory::default(), &player(status, "station:2", None, None));
            let s = drawn(&mut v);
            assert_eq!(shown(&s), ["station-stop"], "{status}");
            let b = el(&s, "station-stop");
            assert_eq!(b.text, "■ Stop");
            assert_eq!(tap(&v, b.rect), Some(ViewTap::Calls(CallTag::None, vec![Call::Stop])));
        }
        // one that cannot play says why where the button would be, whatever the player is doing
        let why = "This station's stream needs a format the wall can't play.";
        for p in [stopped(), on_air()] {
            let mut v = view(station(json!({ "unplayableReason": why })), vec![], StationHistory::default(), &p);
            let s = drawn(&mut v);
            assert_eq!(shown(&s), ["station-unplayable"]);
            let r = el(&s, "station-unplayable");
            assert_eq!(r.text, why);
            assert_eq!(tap(&v, r.rect), None, "it is not a button");
            // a bordered box the column's width, 16 below the title and 18 above the facts
            let (title, facts) = (el(&s, "album-title").rect, el(&s, "station-facts").rect);
            assert_eq!((r.rect.x, r.rect.w), (title.x, title.w));
            assert!((r.rect.y - title.bottom() - 16.0).abs() < 0.5 && (facts.y - r.rect.bottom() - 18.0).abs() < 0.5, "{r:?} {facts:?}");
            assert!(r.rect.h >= 2.0 + 32.0 + 2.0 * 17.0 * 1.45 - 0.5, "the reason wraps inside its padding: {}", r.rect.h);
        }
    }

    #[test]
    fn station_facts_and_homepage_read_like_the_web_wall() {
        let facts = |over: serde_json::Value| el(&drawn(&mut view(station(over), vec![], StationHistory::default(), &stopped())), "station-facts").text.clone();
        assert_eq!(facts(json!({})), "GB · english · 101 kbps AAC+");
        assert_eq!(facts(json!({ "genre": "dance", "available": false })), "dance · GB · english · 101 kbps AAC+ · off air");
        assert_eq!(facts(json!({ "bitrate": null })), "GB · english · AAC+");
        assert_eq!(facts(json!({ "codec": null, "bitrate": 127500 })), "GB · english · 128 kbps", "rounded to kbps");
        assert_eq!(facts(json!({ "genre": "", "codec": null, "bitrate": null })), "GB · english", "an empty part is left out");
        let home = |url: serde_json::Value| {
            let s = drawn(&mut view(station(json!({ "homepage": url })), vec![], StationHistory::default(), &stopped()));
            els(&s, "station-home").first().map(|e| e.text.clone())
        };
        assert_eq!(home(json!("http://www.bbc.co.uk/radio1/")).as_deref(), Some("www.bbc.co.uk/radio1"));
        assert_eq!(home(json!("https://example.org")).as_deref(), Some("example.org"));
        assert_eq!(home(json!("ftp://example.org//")).as_deref(), Some("ftp://example.org/"), "only http(s) and one trailing /");
        assert_eq!(home(json!(null)), None);
        // the tags as pills, then the homepage as text that does nothing when tapped
        let mut v = view(station(json!({ "tags": ["dance", "pop", "bbc"] })), vec![], StationHistory::default(), &stopped());
        let s = drawn(&mut v);
        let (title, play, f, tags, h) = (el(&s, "album-title").rect, el(&s, "station-play").rect, el(&s, "station-facts").rect, el(&s, "station-tags"), el(&s, "station-home"));
        assert_eq!(tags.text, "dance\npop\nbbc");
        assert!((f.y - play.bottom() - 18.0).abs() < 0.5, "the facts 18 below the button");
        assert!((tags.rect.y - f.bottom() - 12.0).abs() < 0.5, "the tags 12 below the facts");
        assert!((h.rect.y - tags.rect.bottom() - 10.0).abs() < 0.5, "the homepage 10 below the tags");
        assert!(tags.rect.h > 20.0 && tags.rect.h < 40.0, "three short tags on one line: {}", tags.rect.h);
        assert_eq!(tap(&v, h.rect), None, "never a link");
        let mid = (title.y + h.rect.bottom()) / 2.0;
        assert!((mid - 360.0).abs() < 0.5, "centred on the column: {mid}");
        assert!(els(&drawn(&mut view(station(json!({})), vec![], StationHistory::default(), &stopped())), "station-tags").is_empty(), "no tags, no pills");
        assert_eq!(el(&s, "station-view").state["stationId"], 2);
        assert_eq!(el(&s, "album-title").text, "BBC Radio 1");
    }

    #[test]
    fn the_live_programme_moves_at_its_boundary_on_one_wake() {
        // bug 12: the web wall moves the live mark only when something else redraws it
        let mut v = view(station(json!({})), today(), StationHistory::default(), &stopped());
        let now = test_local();
        let live = |s: &Scene| els(s, "sched-row").iter().map(|r| (r.text.clone(), r.state["live"] == true)).collect::<Vec<_>>();
        let s = drawn_at(&mut v, now);
        assert_eq!(live(&s), [("Radio 1 00s".to_string(), false), ("Radio 1 Anthems".to_string(), true), ("Radio 1 Dance".to_string(), false)]);
        assert_eq!(runs(&v, |w| matches!(w, What::Programme(_))).iter().map(|r| r[0].clone()).collect::<Vec<_>>(), ["13:00", "14:00", "16:00"], "the wall's own time");
        assert!(!els(&s, "station-schedule").is_empty());
        // one wake, at the end of what is on (15:00 UTC): 1 h 55 min away
        let ms = v.changes_in(now).unwrap();
        assert_eq!(ms, 115.0 * 60_000.0);
        let then = now + chrono::Duration::milliseconds(ms as i64);
        assert_eq!(live(&drawn_at(&mut v, then)).iter().map(|l| l.1).collect::<Vec<_>>(), [false, false, true], "moved on that one wake");
        assert_eq!(v.changes_in(then), Some(3_600_000.0), "and the next at its end");
        // never early: a wake set from a moment past a whole ms still lands on the boundary
        let just_after = now + chrono::Duration::microseconds(250);
        assert_eq!(v.changes_in(just_after), Some(115.0 * 60_000.0));
        // nothing left to move: no wake
        assert_eq!(v.changes_in(now + chrono::Duration::hours(3)), None);
        assert_eq!(view(station(json!({})), vec![], StationHistory::default(), &stopped()).changes_in(now), None);
    }

    #[test]
    fn history_empty_messages() {
        let empty = |s: KeptStation, history: StationHistory, p: PlayerState| {
            let s = drawn(&mut view(s, vec![], history, &p));
            els(&s, "station-history-empty").first().map(|e| e.text.clone())
        };
        let one = StationHistory { current: None, played: vec![play("Souvenir", None, "2026-10-08 19:29:30")] };
        assert_eq!(empty(station(json!({ "hasMetadata": false })), StationHistory::default(), on_air()).as_deref(), Some("This station streams in HLS, which carries no track information."));
        assert_eq!(empty(station(json!({})), StationHistory::default(), stopped()).as_deref(), Some("Play this station and what it announces appears here."));
        assert_eq!(empty(station(json!({})), one.clone(), on_air()).as_deref(), Some("Nothing before this yet."), "its only play is On now");
        assert_eq!(empty(station(json!({})), StationHistory::default(), on_air()).as_deref(), Some("Nothing announced yet — some stations never do."));
        assert_eq!(empty(station(json!({})), one, stopped()), None, "stopped, its one play is history");
    }

    #[test]
    fn history_is_refetched_when_the_live_title_changes() {
        let mut v = view(station(json!({})), vec![], heard(), &on_air());
        assert_eq!(v.set_player(&on_air()), ViewNews::Same, "a report with nothing new");
        let next = player("playing", "station:2", Some("Lost In Music - Oliver Heldens"), None);
        assert_eq!(v.set_player(&next), ViewNews::Refetch);
        assert_eq!(v.set_player(&next), ViewNews::Same, "asked for once");
        assert_eq!(v.set_player(&player("paused", "station:2", Some("Lost In Music - Oliver Heldens"), None)), ViewNews::Same, "paused still counts as playing (F7.2)");
        assert_eq!(v.set_player(&stopped()), ViewNews::Redraw, "stopped: ▶ Play, no On now");
        assert_eq!(el(&drawn(&mut v), "station-play").text, "▶ Play");
        assert_eq!(v.set_player(&player("playing", "station:2", None, None)), ViewNews::Redraw, "on again, nothing announced yet");
        assert_eq!(el(&drawn(&mut v), "station-stop").text, "■ Stop");
        assert_eq!(v.set_player(&player("playing", "station:2", Some("Gameshow - Skream & Benga"), None)), ViewNews::Refetch, "its first title");
        assert_eq!(v.set_player(&player("playing", "station:2", Some("Gameshow - Skream & Benga"), Some("/api/radio/art/1.jpg"))), ViewNews::Redraw, "its art: On now's picture");
        // another station's titles are not this one's history
        assert_eq!(v.set_player(&player("playing", "station:9", Some("Elsewhere"), None)), ViewNews::Redraw, "this one stopped");
        assert_eq!(v.set_player(&player("playing", "station:9", Some("Elsewhere again"), None)), ViewNews::Same);
    }

    #[test]
    fn the_schedule_and_history_arrive_after_the_record() {
        // review D: they are fetched on their own (F7.1) and were never handed to the view
        let mut v = view(station(json!({})), vec![], StationHistory::default(), &on_air());
        assert!(els(&drawn(&mut v), "sched-row").is_empty());
        assert_eq!(v.station_part(StationPart::Schedule(today())), ViewNews::Redraw);
        let s = drawn(&mut v);
        assert_eq!(els(&s, "sched-row").len(), 3, "On today");
        assert_eq!(v.changes_in(test_local()), Some(115.0 * 60_000.0), "and its boundary wake: 13:05 UTC to Anthems' end at 15:00");
        assert!(els(&s, "station-now").is_empty());
        v.station_part(StationPart::History(heard()));
        assert_eq!(el(&drawn(&mut v), "station-now").text, "On now\nSouvenir\nJosh Baker & rhys from the sticks");
    }

    #[test]
    fn on_now_asks_for_its_live_art_at_its_size() {
        // F7.3: the 64 px picture of what plays, while On now shows
        let art = "/api/radio/art/1.jpg";
        let big = metrics(2560.0, 720.0, 1.5, "auto");
        let v = view(station(json!({})), vec![], heard(), &player("playing", "station:2", Some("Souvenir - Josh Baker"), Some(art)));
        let jobs = v.pictures(&big);
        assert_eq!(jobs.len(), 1);
        assert_eq!((jobs[0].path.as_str(), jobs[0].w, jobs[0].h), (art, 96, 96));
        assert!(view(station(json!({})), vec![], heard(), &player("playing", "station:2", Some("Souvenir - Josh Baker"), None)).pictures(&big).is_empty(), "no art announced");
        assert!(view(station(json!({})), vec![], heard(), &player("stopped", "station:2", None, Some(art))).pictures(&big).is_empty(), "no On now");
        assert!(view(station(json!({})), vec![], StationHistory::default(), &player("playing", "station:2", None, Some(art))).pictures(&big).is_empty(), "nothing heard yet");
    }

    #[test]
    fn recently_played_lists_below_on_now_in_the_walls_own_time() {
        // playing: the newest play is On now (with the live art's 64 px box), the rest below it
        let mut v = view(station(json!({})), vec![], heard(), &player("playing", "station:2", Some("Souvenir - Josh Baker"), Some("/api/radio/art/1.jpg")));
        let s = drawn(&mut v);
        let now = el(&s, "station-now");
        assert_eq!(now.text, "On now\nSouvenir\nJosh Baker & rhys from the sticks");
        let art = el(&s, "station-now-art").rect;
        assert_eq!((art.w, art.h, art.x), (64.0, 64.0, jw().list.x));
        assert!(art.y > now.rect.y && art.bottom() < now.rect.bottom());
        assert_eq!(now.rect.y, jw().pane.y, "the pane flows from its top");
        // (the title and artist may wrap where they meet: the words, in order, are what is read)
        let rows: Vec<String> = runs(&v, |w| *w == What::Play).iter().map(|r| r.join(" ")).collect();
        assert_eq!(rows, ["20:26 What You Talking Bout Arielle Free, Airwolf Paradise & KLP", "19:57 Gameshow"], "UTC stamps in +01:00");
        let heads = runs(&v, |w| *w == What::Head);
        assert_eq!(heads.last().unwrap(), &["Recently played", "2"]);
        // stopped: no On now, every play listed
        let mut v = view(station(json!({})), vec![], heard(), &stopped());
        let s = drawn(&mut v);
        assert!(els(&s, "station-now").is_empty() && els(&s, "station-now-art").is_empty());
        assert_eq!(runs(&v, |w| *w == What::Play).len(), 3);
        assert_eq!(el(&s, "station-history").rect.y, jw().pane.y + 30.0, "below its head");
        // the clock: SQLite's UTC, an ISO instant, or the web's own slice of anything else
        let bst = FixedOffset::east_opt(3600).unwrap();
        assert_eq!(clock("2026-10-08 23:29:30", &bst), "00:29");
        assert_eq!(clock("2026-10-08T19:29:30Z", &bst), "20:29");
        assert_eq!(clock("yesterday 19:42ish", &bst), "19:42");
        assert_eq!(clock("", &bst), "");
    }

    #[test]
    fn the_pane_comes_out_in_its_own_layer() {
        // the pane slides on its own clock and shows only right of the actions column, its list's
        // window moving with it
        let (m, j) = (m(), jw());
        let mut v = view(station(json!({})), today(), heard(), &on_air());
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        let layers = Layers { actions: (-10.0, 1.0), pane: (-300.0, 0.5), actions_left: j.actions.x, pane_left: j.pane.x };
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3000.0, press: None, track_fade: None, layers, now_local: test_local(), rows_since: None }, &j, true, &VList::default());
        assert_eq!(el(&s, "station-history").rect.x, j.list.x - 300.0);
        assert_eq!(el(&s, "album-title").rect.x, j.actions_content().0 - 10.0);
        let window = s.batches().iter().filter_map(|b| b.clip).find(|c| c.y == j.pane.y).expect("the list's window");
        assert_eq!((window.x, window.right()), (j.pane.x, j.list.right() - 300.0), "cut at the actions column, moved with the pane");
        // before the tracks show, the pane draws nothing
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3000.0, press: None, track_fade: None, layers, now_local: test_local(), rows_since: None }, &j, false, &VList::default());
        assert!(els(&s, "station-history").is_empty() && els(&s, "sched-row").is_empty());
        assert!(!els(&s, "station-stop").is_empty(), "the buttons are out first");
    }

    #[test]
    fn the_pane_scrolls_as_one_list() {
        // the web's flex column flows (an earlier ruling): On today and Recently played scroll as one
        let played: Vec<StationPlay> = (0..60).map(|i| play(&format!("Song {i}"), Some("Artist"), "2026-10-18 12:00:00")).collect();
        let schedule: Vec<ScheduleEntry> = (0..20).map(|i| programme(&format!("2026-10-18T{i:02}:00:00Z"), &format!("2026-10-18T{:02}:00:00Z", i + 1), &format!("Show {i}"), Some("with someone"))).collect();
        let mut v = view(station(json!({})), schedule, StationHistory { current: None, played }, &stopped());
        let guess = v.list_h();
        assert!(guess > 60.0 * 56.0, "a first guess before it is drawn: {guess}");
        let j = jw();
        let s = drawn(&mut v);
        let sched = el(&s, "station-schedule").rect;
        assert_eq!(sched.y, j.pane.y, "On today from the pane's top");
        let flow_h = v.flow.as_ref().unwrap().pieces.iter().map(|p| p.h).sum::<f32>();
        assert!((v.list_h() - flow_h).abs() < 0.01, "the flow's whole height");
        assert_eq!(v.list_rect(&j), pane_list(&j), "the list fills the pane");
        // scrolled to the end, the last play's bottom is the pane's
        let s = drawn_scrolled(&mut v, test_local(), 1.0e6);
        let hist = el(&s, "station-history").rect;
        assert!((hist.bottom() - j.pane.bottom()).abs() < 0.5, "{hist:?} vs {}", j.pane.bottom());
        assert!(els(&s, "sched-row").is_empty(), "On today scrolled away");
        let clips: Vec<Rect> = s.batches().iter().filter_map(|b| b.clip).filter(|c| c.x >= j.pane.x - 0.5).collect();
        assert!(!clips.is_empty() && clips.iter().all(|c| c.y >= j.pane.y - 0.5 && c.bottom() <= j.pane.bottom() + 0.5), "inside the pane: {clips:?}");
    }
}
