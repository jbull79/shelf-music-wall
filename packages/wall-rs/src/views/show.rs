//! A podcast show opened on the shelf (F9): its title, "author · N new" and when its feed was last
//! checked; its episodes newest first, each with its state (new, part-heard, played, unavailable),
//! ▶ / ▶ Resume, ■ to forget its place, ✚ to queue it last, and Mark played / Mark unplayed. The
//! pane is `.track-pane.station`: no head, the list fills it, and its rows wrap.

use super::{draw_title, title_lines, Ctx, Local, View, ViewNews, ViewTap, TITLE_H};
use crate::calls::{Call, CallTag};
use crate::detail::Route;
use crate::geom::Rect;
use crate::layout::Jewel;
use crate::list::VList;
use crate::server::model::{PlayerState, PodcastEpisode, PodcastShow};
use crate::text::{Rotate, Style, Text};
use crate::ui;
use chrono::{Datelike, Timelike};
use serde_json::json;

/// The app's own month names (format.ts: ICU spells September "Sept" in some builds).
const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// The `.station-home` lines under the title: 16 px at .45, 10 below what is above them (the
/// title's own 16 px margin swallows the first 10).
const HOME_SIZE: f32 = 16.0;
const HOME_LINE: f32 = HOME_SIZE * 1.2;
const HOME_ALPHA: f32 = 0.45;
const TITLE_GAP: f32 = 16.0;
const HOME_GAP: f32 = 10.0;
/// `.show-error`: the checked line when the feed would not update.
const SHOW_ERROR: [f32; 4] = [0xff as f32 / 255.0, 0xb4 as f32 / 255.0, 0xa0 as f32 / 255.0, 1.0];
/// The pane's `.empty` line, in the body's 16 px.
const EMPTY_SIZE: f32 = 16.0;
const EMPTY: &str = "This feed has no episodes yet.";
/// The pane's right padding: the list stops short of it.
const PANE_PAD_RIGHT: f32 = 60.0;
/// An episode row (`.top-track.episode-row`): padding 10 0, 14 between its columns, a 1 px line
/// under it; its title 17/600, its sub 15 at .55.
const PAD_Y: f32 = 10.0;
const GAP: f32 = 14.0;
const BORDER: f32 = 1.0;
const TITLE_SIZE: f32 = 17.0;
const TITLE_LINE: f32 = TITLE_SIZE * 1.2;
const SUB_SIZE: f32 = 15.0;
const SUB_LINE: f32 = SUB_SIZE * 1.2;
const SUB_ALPHA: f32 = 0.55;
/// `.episode-btn`: 13 px, padding 4×10, a 1 px rgba(255,255,255,.25) border, radius 14 (a pill at
/// its height).
const BTN_SIZE: f32 = 13.0;
const BTN_PAD_X: f32 = 10.0;
const BTN_PAD_Y: f32 = 4.0;
const BTN_H: f32 = BTN_SIZE * 1.2 + 2.0 * BTN_PAD_Y + 2.0;
const BTN_RADIUS: f32 = 14.0;
const BTN_BORDER: [f32; 4] = [1.0, 1.0, 1.0, 0.25];
/// A new episode's "● " before its title (`#ffd45e`).
const NEW_DOT: [f32; 4] = [0xff as f32 / 255.0, 0xd4 as f32 / 255.0, 0x5e as f32 / 255.0, 1.0];
const DOT: &str = "●";
/// Before the rows are measured, every line is taken to hold no more than this many characters,
/// and every sub line to be this long: more than any row can take (see `list_h`).
const FEWEST_CHARS: f32 = 8.0;
const SUB_MOST_CHARS: f32 = 48.0;
/// How far past its column a wrapped line may still draw (see `line_in`).
const WRAP_SLACK: f32 = 4.0;

/// An episode's one state, most important first (podcasts/format.ts episodeState).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EpisodeState {
    Unavailable,
    Played,
    Progress,
    New,
    Plain,
}

impl EpisodeState {
    /// Its `data-state`.
    pub fn as_str(self) -> &'static str {
        match self {
            EpisodeState::Unavailable => "unavailable",
            EpisodeState::Played => "played",
            EpisodeState::Progress => "progress",
            EpisodeState::New => "new",
            EpisodeState::Plain => "plain",
        }
    }
}

pub fn episode_state(e: &PodcastEpisode) -> EpisodeState {
    if e.unavailable {
        EpisodeState::Unavailable
    } else if e.played {
        EpisodeState::Played
    } else if e.position_s > 0.0 {
        EpisodeState::Progress
    } else if e.is_new {
        EpisodeState::New
    } else {
        EpisodeState::Plain
    }
}

/// "N min", "H h" or "H h M min", at least a minute; nothing for no length (format.ts lengthLabel).
pub fn length_label(duration_s: Option<f64>) -> String {
    let Some(d) = duration_s.filter(|d| *d > 0.0) else { return String::new() };
    let m = ((d / 60.0).round() as u64).max(1);
    if m < 60 {
        return format!("{m} min");
    }
    let (h, r) = (m / 60, m % 60);
    if r == 0 { format!("{h} h") } else { format!("{h} h {r} min") }
}

/// "N min left", rounded up and at least 1; None for no length (format.ts minutesLeft).
pub fn minutes_left(position_s: f64, duration_s: Option<f64>) -> Option<String> {
    let d = duration_s.filter(|d| *d > 0.0)?;
    Some(format!("{} min left", ((d - position_s) / 60.0).ceil().max(1.0) as u64))
}

/// The state in words (format.ts episodeNote).
pub fn episode_note(e: &PodcastEpisode) -> String {
    match episode_state(e) {
        EpisodeState::Unavailable => "Unavailable".into(),
        EpisodeState::Played => "Played".into(),
        EpisodeState::Progress => minutes_left(e.position_s, e.duration_s).unwrap_or_else(|| "In progress".into()),
        EpisodeState::New => "New".into(),
        EpisodeState::Plain => String::new(),
    }
}

/// ▶ Resume rather than ▶: only part way through (format.ts playLabel).
pub fn resumes(e: &PodcastEpisode) -> bool {
    episode_state(e) == EpisodeState::Progress
}

/// An ISO time on the wall's clock.
fn local(iso: &str, now: &Local) -> Option<Local> {
    chrono::DateTime::parse_from_rfc3339(iso).ok().map(|d| super::on_clock(d, now.offset()))
}

/// "3 Oct", with the year only when it is not this year's; nothing for no date (format.ts
/// episodeDate).
pub fn episode_date(iso: Option<&str>, now: &Local) -> String {
    let Some(d) = iso.and_then(|s| local(s, now)) else { return String::new() };
    let base = format!("{} {}", d.day(), MONTHS[d.month0() as usize]);
    if d.year() == now.year() { base } else { format!("{base} {}", d.year()) }
}

/// "Checked 3 Oct, 14:05", or "Couldn't update · last checked …" when the last refresh failed;
/// nothing when the feed has never been read (format.ts checkedLine). A time that does not parse
/// says nothing (the web's would read "Checked , NaN:NaN").
pub fn checked_line(show: &PodcastShow, now: &Local) -> String {
    let at = show.last_refreshed_at.as_deref();
    let Some(d) = at.and_then(|s| local(s, now)) else { return String::new() };
    let when = format!("{}, {:02}:{:02}", episode_date(at, now), d.hour(), d.minute());
    if show.last_error.is_some() { format!("Couldn't update · last checked {when}") } else { format!("Checked {when}") }
}

/// "author · N new", either part only when there is one.
pub fn author_line(show: &PodcastShow) -> String {
    let new = (show.new_count > 0).then(|| format!("{} new", show.new_count));
    [show.author.clone(), new].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ")
}

/// Under the title: the date, the length, then "playing" or the state in words.
pub fn sub_line(e: &PodcastEpisode, playing: bool, now: &Local) -> String {
    let last = if playing { "playing".to_string() } else { episode_note(e) };
    [episode_date(e.published_at.as_deref(), now), length_label(e.duration_s), last].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ")
}

/// Words wrapped greedily to `max_w` by each character's own advance (no shaping: a feed has
/// hundreds of rows), the first line starting `indent` in. After a new episode's dot that first
/// line may hold the dot alone, as the web's `::before` does.
fn wrap_quick(text: &mut Text, s: &str, st: &Style, max_w: f32, indent: f32) -> Vec<String> {
    let space = text.estimate_width(" ", st);
    let mut lines = vec![String::new()];
    let mut x = indent;
    for w in s.split_whitespace() {
        let ww = text.estimate_width(w, st);
        if x > 0.0 && x + ww > max_w {
            lines.push(String::new());
            x = 0.0;
        }
        if let Some(l) = lines.last_mut() {
            if !l.is_empty() {
                l.push(' ');
            }
            l.push_str(w);
        }
        x += ww + space;
    }
    if indent == 0.0 {
        lines.retain(|l| !l.is_empty());
    }
    lines
}

/// A few words wrapped to the actions column, as its divs wrap.
fn column_lines(text: &mut Text, s: &str, st: &Style, w: f32) -> Vec<String> {
    ui::wrap(text, &[(s, *st)], w).iter().map(|l| l.iter().map(|w| w.0.as_str()).collect::<Vec<_>>().join(" ")).collect()
}

/// A line with its top-left at (x, y), drawn no wider than `max_w` and a little: it was wrapped by
/// its letters' own advances, and shaped it may come out a px wider, which must not cost it its
/// last letter (the 14 px gap to the buttons has room).
fn line_in(cx: &mut Ctx, s: &str, st: &Style, x: f32, y: f32, max_w: f32) {
    let l = cx.text.layout(s, st, Some(max_w.max(0.0) + WRAP_SLACK));
    cx.text.draw(cx.scene, cx.gpu.as_deref_mut(), &l, [x, y], Rotate::None, None);
}

/// A row's buttons.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EpTap {
    Play,
    Forget,
    Add,
    Played,
}

/// One episode row laid out for its list: its title's and sub's lines, its buttons (what each
/// does, its label, its width), the text column's width and the row's height without its line.
#[derive(Clone, Debug)]
struct Row {
    title: Vec<String>,
    sub: Vec<String>,
    buttons: Vec<(EpTap, &'static str, f32)>,
    text_w: f32,
    h: f32,
}

/// The rows laid out for one list width, year and playing episode, with their tops down the list.
struct Laid {
    key: (u32, i32, Option<String>),
    rows: Vec<Row>,
    tops: Vec<f32>,
    content_h: f32,
}

pub struct ShowView {
    show: PodcastShow,
    episodes: Vec<PodcastEpisode>,
    /// What the player is on ("episode:<id>"), None while stopped: that row says "playing".
    playing: Option<String>,
    /// What played and the player's status when last told: a change reads the show again (F9.1).
    seen: (Option<String>, String),
    laid: Option<Laid>,
    /// The list and the buttons as last drawn, for the taps.
    list: Rect,
    taps: Vec<(Rect, usize, EpTap)>,
}

impl ShowView {
    /// `_row_h`: the Track rows setting sizes the album's rows (`.track-row`), not these.
    pub fn new(show: PodcastShow, episodes: Vec<PodcastEpisode>, _row_h: f32, player: &PlayerState) -> ShowView {
        let playing = player.playing_work_id().map(str::to_string);
        let seen = (playing.clone(), player.status.clone());
        ShowView { show, episodes, playing, seen, laid: None, list: Rect::default(), taps: Vec::new() }
    }

    fn route(&self) -> Route {
        Route::Show(self.show.id)
    }

    fn is_playing(&self, e: &PodcastEpisode) -> bool {
        self.playing.as_deref() == Some(format!("episode:{}", e.id).as_str())
    }

    /// The list's height before the rows are measured: more than they can take.
    fn tall_enough(&self) -> f32 {
        let lines = |chars: f32| (chars / FEWEST_CHARS).ceil().max(1.0);
        self.episodes.iter().map(|e| 2.0 * PAD_Y + BORDER + TITLE_LINE * lines(e.title.chars().count() as f32 + 2.0) + SUB_LINE * lines(SUB_MOST_CHARS)).sum()
    }

    /// Lay the rows out for a list `w` wide, unless they already are. Each row is its own grid
    /// (`grid-template-columns: 1fr`, then a column per button), so the buttons it has decide how
    /// wide its text is.
    fn measure(&mut self, text: &mut Text, w: f32, now: &Local) {
        let key = (w.to_bits(), now.year(), self.playing.clone());
        if self.laid.as_ref().is_some_and(|l| l.key == key) {
            return;
        }
        let bs = ui::style(BTN_SIZE, 400, ui::FG);
        let ts = ui::style(TITLE_SIZE, 600, ui::FG);
        let ss = ui::style(SUB_SIZE, 400, ui::FG);
        let dot_w = text.estimate_width(&format!("{DOT} "), &ts);
        let mut label_w: Vec<(&'static str, f32)> = Vec::new();
        let (mut rows, mut tops, mut y) = (Vec::with_capacity(self.episodes.len()), Vec::with_capacity(self.episodes.len()), 0.0);
        for e in &self.episodes {
            let playing = self.is_playing(e);
            let state = episode_state(e);
            let mut kinds = vec![(EpTap::Play, if resumes(e) { "▶ Resume" } else { "▶" })];
            // ■ only where there is a place to forget: part-heard, or playing now
            if state == EpisodeState::Progress || playing {
                kinds.push((EpTap::Forget, "■"));
            }
            kinds.push((EpTap::Add, "✚"));
            kinds.push((EpTap::Played, if e.played { "Mark unplayed" } else { "Mark played" }));
            let mut buttons = Vec::with_capacity(kinds.len());
            for (t, label) in kinds {
                let lw = match label_w.iter().find(|(l, _)| *l == label) {
                    Some((_, lw)) => *lw,
                    None => {
                        let lw = ui::width(text, label, &bs);
                        label_w.push((label, lw));
                        lw
                    }
                };
                buttons.push((t, label, lw + 2.0 * (BTN_PAD_X + 1.0)));
            }
            let text_w = (w - buttons.iter().map(|b| b.2 + GAP).sum::<f32>()).max(0.0);
            let indent = if state == EpisodeState::New { dot_w } else { 0.0 };
            let title = wrap_quick(text, &e.title, &ts, text_w, indent);
            let sub = wrap_quick(text, &sub_line(e, playing, now), &ss, text_w, 0.0);
            let text_h = title.len() as f32 * TITLE_LINE + sub.len() as f32 * SUB_LINE;
            let h = 2.0 * PAD_Y + text_h.max(BTN_H);
            tops.push(y);
            y += h + BORDER;
            rows.push(Row { title, sub, buttons, text_w, h });
        }
        self.laid = Some(Laid { key, rows, tops, content_h: y });
    }

    /// The rows on screen in `lr`, scrolled by `list`; their buttons kept for the taps.
    fn draw_rows(&mut self, cx: &mut Ctx, lr: Rect, list: &VList) {
        let Some(laid) = self.laid.take() else { return };
        let was = cx.scene.clip_now();
        cx.scene.clip_within(lr);
        let top = lr.y - list.offset();
        let first = laid.tops.partition_point(|t| top + t <= lr.y).saturating_sub(1);
        for (i, row) in laid.rows.iter().enumerate().skip(first) {
            let y = top + laid.tops[i];
            if y >= lr.bottom() {
                break;
            }
            let e = &self.episodes[i];
            let playing = self.is_playing(e);
            for (r, t) in draw_row(cx, Rect { x: lr.x, y, w: lr.w, h: row.h }, row, e, playing) {
                self.taps.push((r, i, t));
            }
        }
        cx.scene.restore_clip(was);
        self.laid = Some(laid);
    }

    fn tap(&self, i: usize, t: EpTap) -> ViewTap {
        let e = &self.episodes[i];
        let id = e.id;
        match t {
            EpTap::Play => ViewTap::Calls(CallTag::None, vec![Call::PlayEpisode { id }]),
            // it stops the episode and clears its place (Resume goes back to ▶): read the show again
            EpTap::Forget => ViewTap::Calls(CallTag::Refetch(self.route()), vec![Call::ForgetEpisode { id }]),
            EpTap::Add => ViewTap::Calls(CallTag::None, vec![Call::Queue { work_id: format!("episode:{id}"), kind: "episode".into(), at: "last".into() }]),
            // the spine's "N new" may change with it: the shelf too
            EpTap::Played => ViewTap::Calls(CallTag::RefetchAndShelf(self.route()), vec![Call::MarkPlayed { id, played: !e.played }]),
        }
    }
}

/// Draw one episode row in `r` (its line below it): the title (in accent while playing, after a
/// yellow "● " when new), the sub, the buttons; played rows at .5, unavailable ones at .4. Where
/// each button was drawn.
fn draw_row(cx: &mut Ctx, r: Rect, row: &Row, e: &PodcastEpisode, playing: bool) -> Vec<(Rect, EpTap)> {
    let state = episode_state(e);
    cx.element_with("episode-row", r, &e.title, json!({ "state": state.as_str(), "episodeId": e.id, "playing": playing }));
    let a = match state {
        EpisodeState::Played => 0.5,
        EpisodeState::Unavailable => 0.4,
        _ => 1.0,
    };
    let fade = |c: [f32; 4], k: f32| [c[0], c[1], c[2], c[3] * k * a];
    // the text and the buttons are each centred on the row (align-items: center)
    let content_h = row.h - 2.0 * PAD_Y;
    let text_h = row.title.len() as f32 * TITLE_LINE + row.sub.len() as f32 * SUB_LINE;
    let mut y = r.y + PAD_Y + (content_h - text_h) / 2.0;
    let ts = ui::style(TITLE_SIZE, 600, fade(if playing { ui::ACCENT } else { ui::FG }, 1.0));
    for (k, l) in row.title.iter().enumerate() {
        let mut x = r.x;
        if k == 0 && state == EpisodeState::New {
            cx.line(DOT, &Style { colour: fade(NEW_DOT, 1.0), ..ts }, x, y);
            x += cx.text.estimate_width(&format!("{DOT} "), &ts);
        }
        line_in(cx, l, &ts, x, y, r.x + row.text_w - x);
        y += TITLE_LINE;
    }
    let ss = ui::style(SUB_SIZE, 400, fade(ui::FG, SUB_ALPHA));
    for l in &row.sub {
        line_in(cx, l, &ss, r.x, y, row.text_w);
        y += SUB_LINE;
    }
    let bs = ui::style(BTN_SIZE, 400, fade(ui::FG, 1.0));
    let by = r.y + PAD_Y + (content_h - BTN_H) / 2.0;
    let mut x = r.x + row.text_w + GAP;
    let mut drawn = Vec::with_capacity(row.buttons.len());
    for (t, label, w) in &row.buttons {
        let b = Rect { x, y: by, w: *w, h: BTN_H };
        ui::border(cx.scene, b, BTN_RADIUS.min(BTN_H / 2.0), fade(BTN_BORDER, 1.0));
        cx.line(label, &bs, b.x + BTN_PAD_X + 1.0, b.y + BTN_PAD_Y + 1.0);
        let testid = match t {
            EpTap::Play => "episode-play",
            EpTap::Forget => "episode-forget",
            EpTap::Add => "episode-add",
            EpTap::Played => "episode-played",
        };
        cx.element(testid, b, label);
        drawn.push((b, *t));
        x += w + GAP;
    }
    ui::fill(cx.scene, Rect { x: r.x, y: r.bottom(), w: r.w, h: BORDER }, 0.0, fade(ui::LINE, 1.0));
    drawn
}

impl View for ShowView {
    // a show with no episodes yet has nothing to play (the server would refuse it)
    fn cover_play(&self) -> Option<Vec<Call>> {
        (!self.episodes.is_empty()).then(|| vec![Call::PlayShow { id: self.show.id }])
    }
    fn cover_queue(&self) -> Option<Vec<Call>> {
        (!self.episodes.is_empty()).then(|| vec![Call::QueueShow { id: self.show.id }])
    }
    fn holds(&self, p: &PlayerState) -> bool {
        p.playing_ref().is_some_and(|(r, _)| r == format!("podcast:{}", self.show.id))
    }

    fn testid(&self) -> &'static str {
        "show-view"
    }

    /// Until the rows are measured (that needs the fonts, at the first draw) it says more than they
    /// can take, so a refetch, which builds the view anew, keeps the list's place.
    fn list_h(&self) -> f32 {
        match &self.laid {
            Some(l) => l.content_h,
            None => self.tall_enough(),
        }
    }
    /// The list fills the pane inside its right padding (`.track-pane.station`: no head).
    fn list_rect(&self, j: &Jewel) -> Rect {
        Rect { x: j.pane.x, y: j.pane.y, w: j.pane.w - PANE_PAD_RIGHT, h: j.pane.h }
    }

    fn set_playing(&mut self, work_id: Option<&str>) {
        self.playing = work_id.map(str::to_string);
    }

    /// A pause or a stop saves a place, so what plays or the player's status changing reads the
    /// show again (F9.1).
    fn set_player(&mut self, p: &PlayerState) -> ViewNews {
        let now = (p.playing_work_id().map(str::to_string), p.status.clone());
        if now == self.seen {
            return ViewNews::Same;
        }
        self.seen = now;
        ViewNews::Refetch
    }

    fn draw(&mut self, cx: &mut Ctx, j: &Jewel, rows_shown: bool, list: &VList) {
        cx.element_with("show-view", j.view, "", json!({ "showId": self.show.id }));
        // the actions column: the title, "author · N new", when the feed was last checked
        let aclip = cx.actions_part();
        let (x, w) = j.actions_content();
        let checked = checked_line(&self.show, &cx.now_local);
        // the colour goes by the class (`lastError` truthy), the words by `lastError !== null`
        let error = self.show.last_error.as_deref().is_some_and(|e| !e.is_empty());
        let hs = ui::style(HOME_SIZE, 400, [1.0, 1.0, 1.0, HOME_ALPHA]);
        let cs = if error { ui::style(HOME_SIZE, 400, [SHOW_ERROR[0], SHOW_ERROR[1], SHOW_ERROR[2], HOME_ALPHA]) } else { hs };
        let title = title_lines(cx.text, &self.show.title, w);
        let home = column_lines(cx.text, &author_line(&self.show), &hs, w);
        let when = column_lines(cx.text, &checked, &cs, w);
        // the margins collapse: the title's 16 swallows the 10 above each line, and an empty line
        // (no height) passes its margin on
        let mut h = TITLE_H * title.len() as f32;
        let mut margin = TITLE_GAP;
        let mut at = [0.0f32; 2];
        for (k, n) in [home.len(), when.len()].into_iter().enumerate() {
            margin = margin.max(HOME_GAP);
            at[k] = h + margin;
            if n > 0 {
                h = at[k] + HOME_LINE * n as f32;
                margin = 0.0;
            }
        }
        let top = j.actions_top(h + margin);
        draw_title(cx, &title, &self.show.title, x, top, w);
        for (i, l) in home.iter().enumerate() {
            cx.line(l, &hs, x, top + at[0] + i as f32 * HOME_LINE);
        }
        for (i, l) in when.iter().enumerate() {
            cx.line(l, &cs, x, top + at[1] + i as f32 * HOME_LINE);
        }
        cx.element_with("show-checked", Rect { x, y: top + at[1], w, h: HOME_LINE * when.len() as f32 }, &checked, json!({ "error": error }));
        cx.end_part(aclip);
        // the pane (`.track-pane.station`): no head, the list fills it inside its right padding
        let clip = cx.pane_part();
        let lr = self.list_rect(j);
        self.list = lr;
        self.taps.clear();
        if self.episodes.is_empty() {
            cx.line(EMPTY, &ui::style(EMPTY_SIZE, 400, ui::FG), lr.x, lr.y);
            cx.element("show-empty", Rect { x: lr.x, y: lr.y, w: lr.w, h: EMPTY_SIZE * 1.2 }, EMPTY);
        } else {
            let now = cx.now_local;
            self.measure(cx.text, lr.w, &now);
            cx.element("episode-list", lr, "");
            if rows_shown {
                self.draw_rows(cx, lr, list);
            }
        }
        cx.end_part(clip);
    }

    fn hit(&self, x: f32, y: f32) -> Option<ViewTap> {
        if !self.list.contains(x, y) {
            return None;
        }
        self.taps.iter().find(|(r, _, _)| r.contains(x, y)).map(|(_, i, t)| self.tap(*i, *t))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::{Call, CallTag};
    use crate::detail::Route;
    use crate::geom::{metrics, Rect};
    use crate::layout::jewel;
    use crate::scene::{Element, Scene};
    use crate::server::model::ShowDetail;
    use crate::text::Text;
    use crate::views::{test_local, Layers};
    use serde_json::json;

    fn detail() -> ShowDetail {
        serde_json::from_str(include_str!("../../tests/fixtures/show.json")).unwrap()
    }
    fn stopped() -> PlayerState {
        PlayerState::from_value(&json!({ "status": "stopped" }))
    }
    fn view_of(d: ShowDetail) -> ShowView {
        ShowView::new(d.show, d.episodes, 64.0, &stopped())
    }
    fn view() -> ShowView {
        view_of(detail())
    }
    fn ep(over: serde_json::Value) -> PodcastEpisode {
        let mut v = json!({ "id": 9, "title": "T", "positionS": 0, "played": false, "isNew": false, "unavailable": false, "durationS": 1800 });
        for (k, x) in over.as_object().unwrap() {
            v[k] = x.clone();
        }
        serde_json::from_value(v).unwrap()
    }
    /// A wall time at +01:00 (the web test's `new Date(2026, 8, 26, 12, 0)` on a British clock).
    fn at(s: &str) -> Local {
        chrono::DateTime::parse_from_rfc3339(s).unwrap()
    }
    /// Draw it fully open at 2560×720 with the web capture's hinge; the scene keeps its elements.
    fn drawn(v: &mut ShowView, list: &VList) -> Scene {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let j = jewel(&m, 266.0);
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3000.0, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None }, &j, true, list);
        s
    }
    fn els<'a>(s: &'a Scene, id: &str) -> Vec<&'a Element> {
        s.elements().iter().filter(|e| e.testid == id).collect()
    }
    fn tap(v: &ShowView, r: Rect) -> Option<ViewTap> {
        v.hit(r.x + r.w / 2.0, r.y + r.h / 2.0)
    }
    /// The quads whose top-left corner is inside `r`.
    fn quads_in(s: &Scene, r: Rect) -> Vec<[f32; 4]> {
        s.quads().iter().filter(|q| r.contains(q.corners[0][0], q.corners[0][1])).map(|q| q.colour).collect()
    }
    fn same_rgb(a: [f32; 4], b: [f32; 4]) -> bool {
        (0..3).all(|k| (a[k] - b[k]).abs() < 0.002)
    }

    #[test]
    fn episode_states_in_priority_order() {
        // podcasts/format.test.ts "picks one state, most important first"
        assert_eq!(episode_state(&ep(json!({ "unavailable": true, "played": true }))), EpisodeState::Unavailable);
        assert_eq!(episode_state(&ep(json!({ "played": true, "isNew": true }))), EpisodeState::Played);
        assert_eq!(episode_state(&ep(json!({ "positionS": 30, "isNew": true }))), EpisodeState::Progress);
        assert_eq!(episode_state(&ep(json!({ "isNew": true }))), EpisodeState::New);
        assert_eq!(episode_state(&ep(json!({}))), EpisodeState::Plain);
        // drawn: data-state on each row, the yellow "● " before a new title only, played at .5 and
        // unavailable at .4 (the fixture's episodes are new but for one part-heard far down)
        let mut d = detail();
        d.episodes[1].played = true;
        d.episodes[2].unavailable = true;
        d.episodes[3].position_s = 120.0;
        d.episodes[4].is_new = false;
        let mut v = view_of(d);
        let s = drawn(&mut v, &VList::default());
        let rows = els(&s, "episode-row");
        let states: Vec<&str> = rows.iter().take(5).map(|r| r.state["state"].as_str().unwrap()).collect();
        assert_eq!(states, ["new", "played", "unavailable", "progress", "plain"], "each still new underneath");
        assert_eq!(rows[0].state["episodeId"], 223034);
        let dot = [0xff as f32 / 255.0, 0xd4 as f32 / 255.0, 0x5e as f32 / 255.0, 1.0];
        assert!(quads_in(&s, rows[0].rect).iter().any(|c| same_rgb(*c, dot)), "the new row has its yellow dot");
        for r in &rows[1..5] {
            assert!(!quads_in(&s, r.rect).iter().any(|c| same_rgb(*c, dot)), "no dot on a {} row", r.state["state"]);
        }
        let top = |r: &Element| quads_in(&s, r.rect).iter().map(|c| c[3]).fold(0.0f32, f32::max);
        assert!((top(rows[1]) - 0.5).abs() < 0.001, "played: .5");
        assert!((top(rows[2]) - 0.4).abs() < 0.001, "unavailable: .4");
        assert_eq!(top(rows[0]), 1.0);
    }

    #[test]
    fn length_labels_and_state_notes() {
        // every case of podcasts/format.test.ts (its states: episode_states_in_priority_order; its
        // dates: checked_dates_drop_this_years_year)
        assert_eq!(length_label(None), "");
        assert_eq!(length_label(Some(20.0)), "1 min");
        assert_eq!(length_label(Some(2710.0)), "45 min");
        assert_eq!(length_label(Some(3600.0)), "1 h");
        assert_eq!(length_label(Some(3723.0)), "1 h 2 min");
        assert_eq!(length_label(Some(0.0)), "", "no length is no label");

        assert_eq!(minutes_left(1080.0, Some(1800.0)).as_deref(), Some("12 min left"));
        assert_eq!(minutes_left(1790.0, Some(1800.0)).as_deref(), Some("1 min left"));
        assert_eq!(minutes_left(100.0, None), None);

        assert_eq!(episode_note(&ep(json!({ "unavailable": true }))), "Unavailable");
        assert_eq!(episode_note(&ep(json!({ "played": true }))), "Played");
        assert_eq!(episode_note(&ep(json!({ "positionS": 1080 }))), "12 min left");
        assert_eq!(episode_note(&ep(json!({ "positionS": 30, "durationS": null }))), "In progress");
        assert_eq!(episode_note(&ep(json!({ "isNew": true }))), "New");
        assert_eq!(episode_note(&ep(json!({}))), "");

        assert!(resumes(&ep(json!({ "positionS": 30 }))), "Resume part way through");
        assert!(!resumes(&ep(json!({}))));
        assert!(!resumes(&ep(json!({ "played": true, "positionS": 0 }))));

        // the sub line: the date, the length, then "playing" or the note
        let d = detail();
        let now = test_local();
        assert_eq!(sub_line(&d.episodes[0], false, &now), "16 Oct · 1 h 3 min · New");
        assert_eq!(sub_line(&d.episodes[0], true, &now), "16 Oct · 1 h 3 min · playing");
        assert_eq!(sub_line(&d.episodes[9], false, &now), "25 Sep · 47 min · 47 min left");
        assert_eq!(sub_line(&d.episodes[10], false, &now), "22 Sep · 39 min");
        assert_eq!(sub_line(&ep(json!({ "durationS": null })), false, &now), "", "nothing to say");
        // drawn: ▶ Resume on the part-heard row, ▶ on the rest
        let mut d = detail();
        d.episodes[1].position_s = 600.0;
        let mut v = view_of(d);
        let s = drawn(&mut v, &VList::default());
        let plays: Vec<&str> = els(&s, "episode-play").iter().take(3).map(|e| e.text.as_str()).collect();
        assert_eq!(plays, ["▶", "▶ Resume", "▶"]);
    }

    #[test]
    fn checked_dates_drop_this_years_year() {
        // podcasts/format.test.ts, its clock 26 Sep 2026 12:00 on a British clock (+01:00)
        let now = at("2026-09-26T12:00:00+01:00");
        assert_eq!(episode_date(Some("2026-09-22T06:00:00.000Z"), &now), "22 Sep");
        assert_eq!(episode_date(Some("2024-01-03T07:00:00.000Z"), &now), "3 Jan 2024");
        assert_eq!(episode_date(None, &now), "");
        let show = |at: Option<&str>, err: Option<&str>| PodcastShow { last_refreshed_at: at.map(str::to_string), last_error: err.map(str::to_string), ..detail().show };
        let checked = "2026-09-26T08:05:00.000Z";
        assert_eq!(checked_line(&show(Some(checked), None), &now), "Checked 26 Sep, 09:05");
        assert_eq!(checked_line(&show(Some(checked), Some("HTTP 500")), &now), "Couldn't update · last checked 26 Sep, 09:05");
        assert_eq!(checked_line(&show(None, None), &now), "");
        // the wall's own clock (test_local: 18 Oct 2026, 14:05 at +01:00)
        let now = test_local();
        assert_eq!(checked_line(&show(Some("2026-10-03T13:05:00.000Z"), None), &now), "Checked 3 Oct, 14:05");
        assert_eq!(checked_line(&show(Some("2025-10-03T13:05:00.000Z"), None), &now), "Checked 3 Oct 2025, 14:05", "last year's says so");
        // drawn: show-checked, and the error form in #ffb4a0 (at the line's .45)
        let mut d = detail();
        d.show.last_refreshed_at = Some("2026-10-03T13:05:00.000Z".into());
        let mut v = view_of(d.clone());
        let s = drawn(&mut v, &VList::default());
        let c = els(&s, "show-checked")[0];
        assert_eq!((c.text.as_str(), &c.state["error"]), ("Checked 3 Oct, 14:05", &json!(false)));
        let ink = quads_in(&s, c.rect);
        assert!(!ink.is_empty() && ink.iter().all(|q| same_rgb(*q, [1.0; 4]) && (q[3] - 0.45).abs() < 0.001));
        d.show.last_error = Some("HTTP 500".into());
        let mut v = view_of(d);
        let s = drawn(&mut v, &VList::default());
        let c = els(&s, "show-checked")[0];
        assert_eq!((c.text.as_str(), &c.state["error"]), ("Couldn't update · last checked 3 Oct, 14:05", &json!(true)));
        let err = [0xff as f32 / 255.0, 0xb4 as f32 / 255.0, 0xa0 as f32 / 255.0, 1.0];
        let ink = quads_in(&s, c.rect);
        assert!(!ink.is_empty() && ink.iter().all(|q| same_rgb(*q, err) && (q[3] - 0.45).abs() < 0.001), "{ink:?}");
    }

    #[test]
    fn a_show_reads_like_the_web_wall() {
        let mut v = view();
        let s = drawn(&mut v, &VList::default());
        let j = jewel(&metrics(2560.0, 720.0, 1.0, "auto"), 266.0);
        assert_eq!(els(&s, "show-view")[0].state["showId"], 1);
        assert_eq!(els(&s, "album-title")[0].text, "Parenting Hell with Rob Beckett and Josh Widdicombe");
        assert_eq!(author_line(&detail().show), "Keep It Light Media / Spotify Studios · 9 new");
        let quiet = PodcastShow { author: None, new_count: 0, ..detail().show };
        assert_eq!(author_line(&quiet), "");
        assert_eq!(author_line(&PodcastShow { author: Some(String::new()), new_count: 2, ..detail().show }), "2 new");
        // the list fills the pane (no head above it, `.track-pane.station`), inside its 60 px padding
        let list = els(&s, "episode-list")[0].rect;
        assert_eq!(list, Rect { x: j.pane.x, y: j.pane.y, w: j.pane.w - 60.0, h: j.pane.h });
        let rows = els(&s, "episode-row");
        assert_eq!(rows[0].rect.y, list.y);
        assert_eq!(rows[0].text, "S13 EP26: Matt Willis");
        assert!(rows.windows(2).all(|w| (w[1].rect.y - w[0].rect.bottom() - 1.0).abs() < 0.01), "a 1 px line between rows");
        // the actions column stays inside its padding and is centred on its content
        let t = els(&s, "album-title")[0].rect;
        let c = els(&s, "show-checked")[0].rect;
        assert!(t.x == j.actions_content().0 && c.x == t.x && c.y > t.bottom());
        assert!(((t.y + c.bottom()) / 2.0 - 360.0).abs() < 0.5, "centred: {} {}", t.y, c.bottom());
        assert!(els(&s, "show-empty").is_empty());
    }

    #[test]
    fn an_empty_feed_says_so() {
        let mut d = detail();
        d.episodes.clear();
        let mut v = view_of(d);
        let s = drawn(&mut v, &VList::default());
        assert_eq!(els(&s, "show-empty")[0].text, "This feed has no episodes yet.");
        assert!(els(&s, "episode-list").is_empty() && els(&s, "episode-row").is_empty());
        assert_eq!(v.list_h(), 0.0);
    }

    #[test]
    fn the_buttons_make_the_web_walls_calls() {
        let mut d = detail();
        d.episodes[1].played = true;
        d.episodes[2].position_s = 60.0;
        let mut v = view_of(d);
        let s = drawn(&mut v, &VList::default());
        let route = Route::Show(1);
        let plays = els(&s, "episode-play");
        assert_eq!(tap(&v, plays[0].rect), Some(ViewTap::Calls(CallTag::None, vec![Call::PlayEpisode { id: 223034 }])));
        let adds = els(&s, "episode-add");
        assert_eq!(adds[0].text, "✚");
        assert_eq!(tap(&v, adds[0].rect), Some(ViewTap::Calls(CallTag::None, vec![Call::Queue { work_id: "episode:223034".into(), kind: "episode".into(), at: "last".into() }])));
        let marks = els(&s, "episode-played");
        assert_eq!((marks[0].text.as_str(), marks[1].text.as_str()), ("Mark played", "Mark unplayed"));
        assert_eq!(tap(&v, marks[0].rect), Some(ViewTap::Calls(CallTag::RefetchAndShelf(route.clone()), vec![Call::MarkPlayed { id: 223034, played: true }])));
        assert_eq!(tap(&v, marks[1].rect), Some(ViewTap::Calls(CallTag::RefetchAndShelf(route.clone()), vec![Call::MarkPlayed { id: 223035, played: false }])));
        // ■ only on the part-heard row (nothing plays): it forgets the place, then reads the show again
        let forgets = els(&s, "episode-forget");
        assert_eq!(forgets.len(), 1);
        assert_eq!(forgets[0].text, "■");
        assert_eq!(tap(&v, forgets[0].rect), Some(ViewTap::Calls(CallTag::Refetch(route), vec![Call::ForgetEpisode { id: 221456 }])));
        let row2 = els(&s, "episode-row")[2].rect;
        assert!(row2.y <= forgets[0].rect.y && forgets[0].rect.bottom() <= row2.bottom(), "on the part-heard row");
        // the row itself is not a control
        let row = els(&s, "episode-row")[0].rect;
        assert_eq!(v.hit(row.x + 20.0, row.y + row.h / 2.0), None);
    }

    #[test]
    fn the_playing_row_says_so_and_can_be_forgotten() {
        let mut d = detail();
        d.episodes[2].position_s = 60.0;
        let mut v = view_of(d);
        v.set_playing(Some("episode:223034"));
        let s = drawn(&mut v, &VList::default());
        let rows = els(&s, "episode-row");
        assert_eq!((&rows[0].state["playing"], &rows[1].state["playing"]), (&json!(true), &json!(false)));
        assert_eq!(els(&s, "episode-forget").len(), 2, "the playing row and the part-heard one");
        let first = els(&s, "episode-forget")[0].rect;
        assert!(rows[0].rect.y <= first.y && first.bottom() <= rows[0].rect.bottom());
        // its title is in the accent
        assert!(quads_in(&s, rows[0].rect).iter().any(|c| same_rgb(*c, crate::ui::ACCENT)));
        assert!(!quads_in(&s, rows[1].rect).iter().any(|c| same_rgb(*c, crate::ui::ACCENT)));
    }

    #[test]
    fn what_plays_or_the_status_changing_reads_the_show_again() {
        // F9.1: a pause or stop saves a place, so the web re-reads on playingWorkId or playerStatus
        let mut v = view();
        assert_eq!(v.set_player(&stopped()), ViewNews::Same);
        let playing = PlayerState::from_value(&json!({ "status": "playing", "current": { "workId": "episode:1" } }));
        assert_eq!(v.set_player(&playing), ViewNews::Refetch);
        assert_eq!(v.set_player(&playing), ViewNews::Same, "a position tick is no change");
        let paused = PlayerState::from_value(&json!({ "status": "paused", "current": { "workId": "episode:1" } }));
        assert_eq!(v.set_player(&paused), ViewNews::Refetch);
        let other = PlayerState::from_value(&json!({ "status": "paused", "current": { "workId": "episode:2" } }));
        assert_eq!(v.set_player(&other), ViewNews::Refetch);
        // a view built while something plays starts from that
        let mut v = ShowView::new(detail().show, detail().episodes, 64.0, &paused);
        assert_eq!(v.set_player(&paused), ViewNews::Same);
    }

    #[test]
    fn long_titles_wrap_inside_their_column() {
        let mut d = detail();
        d.episodes[0].title = "A very long episode title that goes on and on about nothing much at all, and then on again about something else entirely, until it wraps".into();
        let mut v = view_of(d);
        let s = drawn(&mut v, &VList::default());
        let rows = els(&s, "episode-row");
        let one_line = rows.iter().map(|r| r.rect.h).fold(f32::MAX, f32::min);
        assert!(rows[0].rect.h > one_line + 2.0 * 20.0, "three title lines or more: {} vs {one_line}", rows[0].rect.h);
        // inside its column, give or take the slack and a glyph's picture reaching a px past its
        // advance: never onto the buttons
        let button = els(&s, "episode-play")[0].rect;
        let ink: Vec<f32> = s.quads().iter().filter(|q| rows[0].rect.contains(q.corners[0][0], q.corners[0][1]) && q.corners[0][0] < button.x - 1.0).map(|q| q.corners[1][0]).collect();
        assert!(!ink.is_empty() && ink.iter().all(|x| *x <= button.x - GAP + WRAP_SLACK + 1.0), "the text stays left of the buttons");
    }

    #[test]
    fn a_long_feed_scrolls_to_its_last_episode() {
        let mut d = detail();
        let e = d.episodes[0].clone();
        d.episodes = (0..300).map(|i| PodcastEpisode { id: 1000 + i, title: format!("Episode {i}"), ..e.clone() }).collect();
        let mut v = view_of(d);
        let j = jewel(&metrics(2560.0, 720.0, 1.0, "auto"), 266.0);
        drawn(&mut v, &VList::default());
        let mut list = VList::default();
        list.set_content(v.list_h(), v.list_rect(&j).h);
        list.drag_start();
        list.drag(-1.0e6);
        let s = drawn(&mut v, &list);
        let last = els(&s, "episode-row").into_iter().find(|r| r.state["episodeId"] == 1299).expect("the last row drawn");
        assert!((last.rect.bottom() + 1.0 - j.pane.bottom()).abs() < 0.5, "at the list's end: {:?} vs {}", last.rect, j.pane.bottom());
        // and a tap below the list is no button
        assert_eq!(v.hit(j.pane.x + 500.0, j.pane.bottom() + 5.0), None);
    }

    #[test]
    fn a_refetched_view_keeps_the_lists_place() {
        // the show is read again on every play and pause: the new view must not claim a shorter
        // list before its first draw, or the shell would pull the list back to the top
        let mut v = view();
        drawn(&mut v, &VList::default());
        let measured = v.list_h();
        assert!(measured > 0.0);
        let mut fresh = view();
        assert!(fresh.list_h() >= measured, "{} vs {measured}", fresh.list_h());
        drawn(&mut fresh, &VList::default());
        assert_eq!(fresh.list_h(), measured);
    }
}
