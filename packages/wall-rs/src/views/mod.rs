//! An opened spine's view inside its case (F1.1–F1.5, F-40): the shell that holds the open's clock,
//! routes the id to its view, waits for the detail and the cover, draws the case, the panels and
//! the ✕, and routes the finger — the ✕ and the cover close, the panels are the view's, a drag in
//! the list scrolls it, a sideways drag slides the album, and a tap outside closes (and opens the
//! spine under it).

pub mod album;
pub mod playlist;
pub mod queue;
pub mod rows;
pub mod show;
pub mod starred;
pub mod station;
pub mod top;
#[cfg(test)]
mod cover_calls_test;

use crate::calls::{Call, CallTag};
use crate::cover::{self, CoverPics};
use crate::detail::Route;
pub use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::input::Gesture;
pub use crate::layout::Jewel;
use crate::layout::jewel;
pub use crate::list::VList;
use crate::open::{Open, Phase, Pose};
use crate::scene::{Element, Scene};
use crate::server::model::{Item, PlayerState};
/// The wall clock as the views read it (local time, with its offset).
pub type Local = chrono::DateTime<chrono::FixedOffset>;
use crate::text::{Style, Text};
use crate::ui;

/// The cover may hold the turn back this long after the detail came (F1.2: decode capped at 500 ms).
const COVER_WAIT_MS: f64 = 500.0;
/// A sideways move past this slides the open album (openPan.ts SLIDE_START_PX).
const SLIDE_START_PX: f32 = 10.0;
/// The error orange (inline `#e0894a` in the web wall).
pub const ERROR: [f32; 4] = [0xe0 as f32 / 255.0, 0x89 as f32 / 255.0, 0x4a as f32 / 255.0, 1.0];

/// What the Add sheet is opened for (F2.2, F2.4, F3.3).
#[derive(Clone, Debug, PartialEq)]
pub struct AddTarget {
    pub work_id: String,
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    /// The playlist it came from: the sheet leaves it out of its list.
    pub from_playlist_id: Option<u64>,
}

/// What a tap on a view asks for.
#[derive(Clone, Debug, PartialEq)]
pub enum ViewTap {
    /// Fetch the detail again (the error's ↻ Try again).
    Retry,
    /// Send these, then do what the tag says.
    Calls(CallTag, Vec<Call>),
    /// Open the Add sheet for this.
    Add(AddTarget),
    /// Only draw again: the view changed itself (a button asking to be tapped again).
    Redraw,
    /// Open or shut this entry in place, its songs under it (`View::toggle`; the shell's own).
    Toggle(usize),
}

/// Words along the foot of a cover resting alone (a playlist's: its list is folded away, so the
/// cover says what is on). `title` and what follows it only while it plays.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CoverNote {
    pub head: String,
    pub title: Option<String>,
    pub from: String,
    pub next: Option<String>,
}

/// How long a press must be held to be a long push, decided at the lift (the owner, 2026-10-27).
pub const LONG_PUSH_MS: f64 = 600.0;

/// The open album as the player has it: playing, paused on it, or something else (or nothing).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CoverState {
    #[default]
    Other,
    Playing,
    Paused,
}

/// Where the player is with what this cover holds: playing it, paused on it, or on something else.
pub fn cover_state(view: &dyn View, p: &PlayerState) -> CoverState {
    if !view.holds(p) {
        return CoverState::Other;
    }
    match p.status.as_str() {
        "playing" => CoverState::Playing,
        "paused" => CoverState::Paused,
        _ => CoverState::Other,
    }
}

/// The cover's round buttons, across (the owner, 2026-10-27: 64 with the edge felt a bit big).
pub const BUTTON_D: f32 = 52.0;

/// The white edge round the cover's buttons, px.
pub const EDGE: f32 = 2.0;

/// What the cover's buttons keep clear of: ☰ starts below `top`, ▶ ends above `bottom` (screen y).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Clear {
    pub top: f32,
    pub bottom: f32,
}

impl Clear {
    /// The chrome hidden and the player bar tucked: only the bar's handle strip to keep off.
    pub fn tucked(m: &Metrics) -> Clear {
        Clear { top: 0.0, bottom: m.h - crate::bar::HANDLE_H }
    }
}

/// The cover-only open's two round buttons: ▶/⏸ in the cover's bottom right corner, ☰ in its top
/// right, BUTTON_D across and 12 in from its edges (the owner, 2026-10-27: in the corners), off the tucked bar's
/// handle. While the chrome or the player bar is up it covers them: the bars have their own pause,
/// and swipe away (the owner, 2026-10-27).
pub fn cover_buttons(j: &crate::layout::Jewel, clear: Clear) -> (Rect, Rect) {
    const D: f32 = BUTTON_D;
    const IN: f32 = 12.0;
    let x = j.cover.right() - IN - D;
    let top = (j.cover.y + IN).max(clear.top);
    let foot = (j.cover.bottom() - IN).min(clear.bottom);
    (Rect { x, y: foot - D, w: D, h: D }, Rect { x, y: top, w: D, h: D })
}

/// A cover's note: a dark band along its foot, the words clear of ▶ in the corner.
fn draw_cover_note(cx: &mut Ctx, j: &Jewel, n: &CoverNote) {
    const PAD: f32 = 20.0;
    const GAP: f32 = 5.0;
    let play = cover_buttons(j, Clear::tucked(cx.m)).0;
    let (x, w) = (j.cover.x + PAD, play.x - j.cover.x - 2.0 * PAD);
    let white = |a: f32| [1.0, 1.0, 1.0, a];
    let mut lines: Vec<(&str, &'static str, Style)> = vec![(&n.head, "cover-note-head", ui::style(16.0, 400, white(0.75)))];
    if let Some(t) = &n.title {
        lines.push((t, "cover-note-title", ui::style(30.0, 700, ui::FG)));
        lines.push((&n.from, "cover-note-from", ui::style(18.0, 400, white(0.9))));
    }
    if let Some(t) = &n.next {
        lines.push((t, "cover-note-next", ui::style(16.0, 400, white(0.75))));
    }
    let lh = |st: &Style| (st.size * 1.2).round();
    let text_h = lines.iter().map(|(_, _, st)| lh(st) + GAP).sum::<f32>() - GAP;
    // as tall as ▶ and its margins at least, so the band holds the button too
    let h = (text_h + 2.0 * PAD).max(j.cover.bottom() - play.y + 12.0);
    let band = Rect { x: j.cover.x, y: j.cover.bottom() - h, w: j.cover.w, h };
    ui::fill(cx.scene, band, 0.0, [0.0, 0.0, 0.0, 0.62]);
    cx.element("cover-note", band, "");
    let mut y = band.y + (h - text_h) / 2.0;
    for (s, id, st) in &lines {
        let shown = ui::fit(cx.text, s, st, w);
        cx.line(&shown, st, x, y);
        cx.element(id, Rect { x, y, w, h: lh(st) }, s);
        y += lh(st) + GAP;
    }
}

/// What the shell makes of a gesture.
#[derive(Clone, Debug, PartialEq)]
pub enum Out {
    Nothing,
    /// The ✕ or the cover: the close has begun.
    Close,
    Tap(ViewTap),
}

/// What a view draws with.
pub struct Ctx<'a> {
    pub scene: &'a mut Scene,
    pub text: &'a mut Text,
    pub gpu: Option<&'a mut Gpu>,
    pub m: &'a Metrics,
    pub now_ms: f64,
    /// A finger down and where, since when: the button under it squashes (F0.4).
    pub press: Option<(f32, f32, f64)>,
    /// The bottom fade's picture (transparent to the background, F2.3), once uploaded.
    pub track_fade: Option<crate::scene::Tex>,
    /// Where the open puts the two panels now (their slides and fades).
    pub layers: Layers,
    /// The wall clock now, for what a view shows by the time of day (a station's On today and
    /// Recently played, a show's Checked date).
    pub now_local: Local,
    /// When this open's rows first showed: the marquees' clock, kept when a refetch builds the
    /// view anew (review D: each refetch restarted every marquee). None: the view's own.
    pub rows_since: Option<f64>,
}

/// `.cover-badge`: 12 px in from the cover's bottom left, padding 5 by 11, 13 px / 600 white on
/// rgba(0,0,0,.78), fully rounded.
fn draw_badge(cx: &mut Ctx, cover: Rect, text: &str, alpha: f32) {
    // shaped at full strength and faded as a layer, so the fade does not shape it every frame
    let st = ui::style(13.0, 600, [1.0; 4]);
    let h = 13.0 * 1.2 + 10.0;
    let r = Rect { x: cover.x + 12.0, y: cover.bottom() - 12.0 - h, w: ui::width(cx.text, text, &st) + 22.0, h };
    cx.scene.layer(0.0, alpha);
    ui::fill(cx.scene, r, h / 2.0, [0.0, 0.0, 0.0, 0.78]);
    cx.line(text, &st, r.x + 11.0, r.y + 5.0);
    cx.scene.end_layer();
    cx.element("cover-badge", r, text);
}

/// An instant on the wall's clock, in the offset in force at that instant: the system's zone (review D:
/// converted with today's offset, an instant across a clock change was an hour out). Tests use
/// `now_offset`, the test clock's, so they do not depend on the machine's zone.
pub fn on_clock<Tz: chrono::TimeZone>(t: chrono::DateTime<Tz>, now_offset: &chrono::FixedOffset) -> Local {
    #[cfg(test)]
    {
        t.with_timezone(now_offset)
    }
    #[cfg(not(test))]
    {
        let _ = now_offset;
        on_clock_in(t, &chrono::Local)
    }
}

/// `t` in zone `z`, as a fixed-offset time (the offset `z` has at `t`).
pub fn on_clock_in<Tz: chrono::TimeZone, Z: chrono::TimeZone>(t: chrono::DateTime<Tz>, z: &Z) -> Local {
    t.with_timezone(z).fixed_offset()
}

/// A fixed wall time for tests: Sunday 18 October 2026, 14:05 at +01:00.
#[cfg(test)]
pub fn test_local() -> Local {
    chrono::DateTime::parse_from_rfc3339("2026-10-18T14:05:00+01:00").unwrap()
}

/// The list's box for a pane with no head above its list (`.track-pane.station`: a station's, a
/// show's, the queue's, Top 20's, Starred's): the pane's whole height, as wide as the album's list.
pub fn pane_list(j: &Jewel) -> Rect {
    Rect { x: j.pane.x, y: j.pane.y, w: j.list.w, h: j.pane.h }
}

/// What a change of the player means to the open view.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ViewNews {
    Same,
    /// It looks different: draw a frame.
    Redraw,
    /// Fetch its detail again (a station's history once its live title changes, F7.1).
    Refetch,
}

/// The actions column's and the track pane's slide and fade at this moment of the open, and the
/// x the pane shows from (it comes out from behind the actions column).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Layers {
    pub actions: (f32, f32),
    pub pane: (f32, f32),
    /// The buttons show only right of the case, the tracks only right of the buttons.
    pub actions_left: f32,
    pub pane_left: f32,
}

impl Layers {
    /// Fully open: both in place.
    pub const REST: Layers = Layers { actions: (0.0, 1.0), pane: (0.0, 1.0), actions_left: f32::NEG_INFINITY, pane_left: f32::NEG_INFINITY };
}

impl Ctx<'_> {
    /// One line of text with its top-left at (x, y).
    pub fn line(&mut self, s: &str, st: &Style, x: f32, y: f32) {
        ui::line(self.scene, self.text, self.gpu.as_deref_mut(), s, st, x, y);
    }
    pub fn element(&mut self, testid: &'static str, rect: Rect, text: &str) {
        self.scene.element(Element { testid, key: String::new(), rect, text: text.to_string(), state: Default::default() });
    }
    /// An element with state (`pressed`, `playing`, `workId`, …).
    pub fn element_with(&mut self, testid: &'static str, rect: Rect, text: &str, state: serde_json::Value) {
        let state = match state {
            serde_json::Value::Object(m) => m,
            _ => Default::default(),
        };
        self.scene.element(Element { testid, key: String::new(), rect, text: text.to_string(), state });
    }
    /// What is drawn next is the actions column's: out from behind the case (until `end_part`).
    pub fn actions_part(&mut self) -> Option<Rect> {
        let was = self.scene.clip_now();
        let left = self.layers.actions_left;
        if left.is_finite() {
            self.scene.restore_clip(Some(Rect { x: left, y: 0.0, w: self.m.w * 4.0, h: self.m.h }));
        }
        let (dx, a) = self.layers.actions;
        self.scene.layer(dx, a);
        was
    }
    /// What is drawn next is the track pane's: on its own clock, and only right of the actions
    /// column (until `end_part`).
    pub fn pane_part(&mut self) -> Option<Rect> {
        let was = self.scene.clip_now();
        let left = self.layers.pane_left;
        if left.is_finite() {
            self.scene.restore_clip(Some(Rect { x: left, y: 0.0, w: self.m.w * 4.0, h: self.m.h }));
        }
        let (dx, a) = self.layers.pane;
        self.scene.layer(dx, a);
        was
    }
    pub fn end_part(&mut self, clip: Option<Rect>) {
        self.scene.end_layer();
        self.scene.restore_clip(clip);
    }

    /// How much a control at `r` is squashed by the finger on it: 0.9 after 120 ms (F0.4).
    pub fn squash(&self, r: Rect) -> f32 {
        match self.press {
            Some((x, y, at)) if r.contains(x, y) => 1.0 - 0.1 * crate::anim::ease_in_out(((self.now_ms - at) / PRESS_MS).clamp(0.0, 1.0) as f32),
            _ => 1.0,
        }
    }
}

/// The press feedback's squash takes this long (`transition: transform 120ms ease`).
const PRESS_MS: f64 = 120.0;

/// One kind of view (album, playlist, station, …) inside the case.
pub trait View {
    /// The web wall's testid for its root (`album-view`, `playlist-view`, …).
    fn testid(&self) -> &'static str;
    /// Draw the actions column and the track pane for this jewel. The shell has put them in their
    /// sliding, fading layers; the rows only once `rows_shown`, scrolled by `list`.
    fn draw(&mut self, cx: &mut Ctx, j: &Jewel, rows_shown: bool, list: &VList);
    /// The scrolling list's whole height (0: none).
    fn list_h(&self) -> f32 {
        0.0
    }
    /// Where the scrolling list is: the album's, under its head, unless the view's list fills the
    /// pane (`pane_list`).
    fn list_rect(&self, j: &Jewel) -> Rect {
        j.list
    }
    /// A tap at (x, y), on what was last drawn.
    fn hit(&self, x: f32, y: f32) -> Option<ViewTap>;
    /// What the player is on now (None while stopped), for the rows' playing marks.
    fn set_playing(&mut self, _work_id: Option<&str>) {}
    /// A message to show in the view (a playlist's "Could not remove that item"), or none.
    fn set_note(&mut self, _note: Option<String>) {}
    /// Something on it moves by itself (a row's marquee).
    fn animating(&self) -> bool {
        false
    }
    /// The player changed: its queue, what plays, a station's live title.
    fn set_player(&mut self, _p: &PlayerState) -> ViewNews {
        ViewNews::Same
    }
    /// Pictures the view draws besides the case's faces (a station's live art), fetched for it
    /// while it is open.
    fn pictures(&self, _m: &Metrics) -> Vec<crate::art::Job> {
        Vec::new()
    }
    /// A station's schedule or history, come after its record.
    fn station_part(&mut self, _part: crate::detail::StationPart) -> ViewNews {
        ViewNews::Same
    }
    /// Mark the song found in search (F2.5): where its row's middle is in the list, to scroll to.
    fn found(&mut self, _work_id: &str) -> Option<f32> {
        None
    }
    /// What the cover's ▶ plays (a cover-only open); None: nothing to play.
    fn cover_play(&self) -> Option<Vec<Call>> {
        None
    }
    /// What a long push on the cover's ▶ queues; None: nothing (a station, the Play Queue).
    fn cover_queue(&self) -> Option<Vec<Call>> {
        None
    }
    /// The player is on this view's music (playing or paused): the cover shows ⏸ or resumes.
    fn holds(&self, _p: &PlayerState) -> bool {
        false
    }
    /// Where the playing track's row is in the list (its top and foot), to keep it on screen.
    fn playing_span(&self) -> Option<(f32, f32)> {
        None
    }
    /// Open or shut entry `i` in place: how far its row was from the list's top, where its row is
    /// now, and where what came out under it ends. None: nothing to open.
    fn toggle(&mut self, _i: usize) -> Option<(f32, f32, f32)> {
        None
    }
    /// The entry open in place, to keep over a refetch (`Some(None)`: all shut); None: not such a view.
    fn opened(&self) -> Option<Option<(u32, String)>> {
        None
    }
    /// The view before this one had that entry open.
    fn keep_open(&mut self, _was: Option<(u32, String)>) {}
    /// What the cover says while it rests alone.
    fn cover_note(&self) -> Option<CoverNote> {
        None
    }
    /// The pill over the cover, if any (the queue's "N queued", F9.3).
    fn badge(&self) -> Option<String> {
        None
    }
    /// In how many ms, from `now`, the view changes by itself with the clock (a station's
    /// programme ending, bug 12); asked after each draw.
    fn changes_in(&self, _now: Local) -> Option<f64> {
        None
    }
}

/// Which word the error uses for this route.
fn noun(route: &Route) -> &'static str {
    match route {
        Route::Album(_) => "album",
        Route::Playlist(_) => "playlist",
        Route::Station(_) => "station",
        Route::Show(_) => "show",
        Route::Queue | Route::Top | Route::Starred => "list",
    }
}

/// The title in the actions column (F2.2: 24 px / 700 in gl-open, 16 below).
pub fn title_style() -> Style {
    ui::style(24.0, 700, ui::FG)
}
/// One line of the title (line-height 1.15).
pub const TITLE_H: f32 = 27.6;

/// The title's lines, wrapped to the column's width as the web wall's h2 wraps.
pub fn title_lines(text: &mut Text, title: &str, w: f32) -> Vec<String> {
    let lines: Vec<String> = ui::wrap(text, &[(title, title_style())], w).iter().map(|l| l.iter().map(|w| w.0.as_str()).collect::<Vec<_>>().join(" ")).collect();
    if lines.is_empty() { vec![String::new()] } else { lines }
}

/// Draw the wrapped title at (x, y): its box (the `album-title` element).
pub fn draw_title(cx: &mut Ctx, lines: &[String], title: &str, x: f32, y: f32, w: f32) -> Rect {
    for (i, l) in lines.iter().enumerate() {
        cx.line(l, &title_style(), x, y + i as f32 * TITLE_H + (TITLE_H - 28.8) / 2.0);
    }
    let r = Rect { x, y, w, h: TITLE_H * lines.len() as f32 };
    cx.element("album-title", r, title);
    r
}
/// An actions-column button (F2.2 in gl-open: 15 px, padding 13×22, a pill; 44 px tall).
pub const BUTTON_H: f32 = 44.0;

/// A pill button of the actions column (F2.2 in gl-open): white `.pri` or `.sec`, its label left
/// at 15/700, an optional count right at 13 px and .45; squashed while a finger is on it.
pub fn button(cx: &mut Ctx, r: Rect, label: &str, count: Option<&str>, primary: bool, testid: &'static str, state: serde_json::Value) {
    let (fill, ink) = if primary { ([1.0; 4], [0x11 as f32 / 255.0, 0x11 as f32 / 255.0, 0x11 as f32 / 255.0, 1.0]) } else { ([1.0, 1.0, 1.0, 0.1], ui::FG) };
    let k = cx.squash(r);
    if k < 1.0 {
        cx.scene.squash(r.x + r.w / 2.0, r.y + r.h / 2.0, k);
    }
    ui::fill(cx.scene, r, r.h / 2.0, fill);
    let st = ui::style(15.0, 700, ink);
    cx.line(label, &st, r.x + 22.0, r.y + (r.h - 18.0) / 2.0);
    if let Some(c) = count {
        let cs = ui::style(13.0, 400, [ink[0], ink[1], ink[2], 0.45]);
        let w = ui::width(cx.text, c, &cs);
        cx.line(c, &cs, r.right() - 22.0 - w, r.y + (r.h - 15.6) / 2.0);
    }
    if k < 1.0 {
        cx.scene.end_squash();
    }
    cx.element_with(testid, r, label, state);
}

/// Bug 9: a view whose detail would not come — the spine's title, the error, ↻ Try again.
struct ErrorView {
    title: String,
    noun: &'static str,
    testid: &'static str,
    retry: Rect,
}

impl View for ErrorView {
    fn testid(&self) -> &'static str {
        self.testid
    }
    fn draw(&mut self, cx: &mut Ctx, j: &Jewel, _rows_shown: bool, _list: &VList) {
        let clip = cx.actions_part();
        let (x, w) = j.actions_content();
        let msg = format!("Couldn't load this {}.", self.noun);
        let lines = title_lines(cx.text, &self.title, w);
        let h = TITLE_H * lines.len() as f32 + 16.0 + 18.0 + 16.0 + BUTTON_H;
        let mut col = crate::layout::Col { x, y: j.actions_top(h), w };
        let t = col.take(TITLE_H * lines.len() as f32, 16.0);
        draw_title(cx, &lines, &self.title, t.x, t.y, t.w);
        let e = col.take(18.0, 16.0);
        cx.line(&msg, &ui::style(15.0, 400, ERROR), e.x, e.y);
        cx.element("view-error", e, &msg);
        self.retry = col.take(BUTTON_H, 0.0);
        button(cx, self.retry, "↻ Try again", None, false, "view-retry", serde_json::Value::Null);
        cx.end_part(clip);
        cx.element(self.testid, j.view, "");
    }
    fn hit(&self, x: f32, y: f32) -> Option<ViewTap> {
        self.retry.contains(x, y).then_some(ViewTap::Retry)
    }
}

/// The view for a route's detail.
pub fn build(route: &Route, d: crate::detail::Detail, row_h: f32, player: &PlayerState) -> Box<dyn View> {
    use crate::detail::Detail;
    match d {
        Detail::Album(a) => Box::new(album::AlbumView::new(route.clone(), a, row_h, player.playing_work_id().map(str::to_string))),
        Detail::Playlist { detail, starred } => {
            let mut v = playlist::PlaylistView::new(detail, starred, row_h);
            v.set_player(player); // the playing album open, its song marked
            Box::new(v)
        }
        Detail::Station { station, schedule, history } => Box::new(station::StationView::new(station, schedule, history, row_h, player)),
        Detail::Show { show, episodes } => Box::new(show::ShowView::new(show, episodes, row_h, player)),
        Detail::Queue => Box::new(queue::QueueView::new(row_h, player)),
        Detail::Top(top) => Box::new(top::TopView::new(top, row_h, player)),
        Detail::Starred(songs) => Box::new(starred::StarredView::new(songs, row_h, player)),
    }
}

/// The web wall's root testid for a route's view.
pub fn testid(route: &Route) -> &'static str {
    match route {
        Route::Album(_) => "album-view",
        Route::Playlist(_) => "playlist-view",
        Route::Station(_) => "station-view",
        Route::Show(_) => "show-view",
        Route::Queue => "queue-view",
        Route::Top => "top-played-view",
        Route::Starred => "favourites-view",
    }
}

/// The pictures a case's faces are made from: the front (fetched or composited, on the picture
/// workers), the front drawn as a sleeve (on the title worker, which has fonts), the mosaic's
/// spine strip. An Art spine is the shelf's own picture; a drawn spine is its seeded colour.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FaceJobs {
    pub front: Option<crate::art::Job>,
    pub sleeve: Option<crate::art::Job>,
    pub strip: Option<crate::art::Job>,
}

impl FaceJobs {
    /// The front's picture, however it is made.
    pub fn front_id(&self) -> Option<u64> {
        self.front.as_ref().or(self.sleeve.as_ref()).map(|j| j.id)
    }
    pub fn ids(&self) -> impl Iterator<Item = u64> + '_ {
        [&self.front, &self.sleeve, &self.strip].into_iter().flatten().map(|j| j.id)
    }
}

fn job_id(path: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    ("jewel", path).hash(&mut h);
    h.finish()
}

/// What to ask for to draw `face` at this screen's size (the cover is the spines' height square).
pub fn face_jobs(face: &crate::cover::Face, m: &Metrics) -> FaceJobs {
    use crate::cover::{Face, SPINE_FACE_W};
    let px = (m.spine_h * m.scale).round() as u32;
    let job = |path: String, w: u32, h: u32| Some(crate::art::Job { id: job_id(&path), path, w, h });
    match face {
        Face::Art { cover, spine, .. } => FaceJobs {
            front: job(cover.clone(), px, px),
            // a spine fetched for the face (the queue's), in the strip's slot
            strip: spine.as_ref().and_then(|p| job(p.clone(), (SPINE_FACE_W * m.scale).round() as u32, px)),
            ..FaceJobs::default()
        },
        Face::Mosaic { covers } => {
            let list = covers.join("\n");
            FaceJobs {
                front: job(format!("mosaic-cover:{}\n{list}", m.scale), px, px),
                strip: job(format!("mosaic-strip:{}\n{list}", m.scale), (SPINE_FACE_W * m.scale).round() as u32, px),
                ..FaceJobs::default()
            }
        }
        Face::Drawn { seed, title } => {
            let spec = serde_json::json!({ "seed": seed, "title": title, "side": m.spine_h, "scale": m.scale });
            FaceJobs { sleeve: job(format!("sleeve:{spec}"), px, px), ..FaceJobs::default() }
        }
    }
}

/// One opened spine, from the tap to the end of its close.
pub struct Shell {
    pub open: Open,
    pub route: Route,
    pub item: Item,
    view: Option<Box<dyn View>>,
    detail_at: Option<f64>,
    failed: bool,
    cover_in: bool,
    list: VList,
    jewel: Option<Jewel>,
    /// Where the finger came down, whether that was in the list, and when.
    press: Option<(f32, f32, bool, f64)>,
    /// The sideways drag's dx at the last slide step, once it is past 10 px.
    slide_at: Option<f32>,
    last_step: f64,
    list_moving: bool,
    /// The finger is still on what it pressed (not dragging): that control squashes.
    pressing: bool,
    /// The press stopped the list's coast: its tap does nothing else.
    stopped_coast: bool,
    note: Option<String>,
    /// When the view next changes with the clock (asked at the last draw).
    view_wake: Option<f64>,
    /// When the open's rows first showed (the marquees' clock, across rebuilt views).
    rows_since: Option<f64>,
    /// The view has been drawn since it was built: its list's height is measured, not guessed.
    view_drawn: bool,
    /// The song found in search, to mark when the view comes (F2.5), and its row's middle to
    /// scroll the list to once the view is drawn.
    found: Option<String>,
    found_y: Option<f32>,
    /// The track the player is on, as last told, and whether its row is to be brought on screen at
    /// the next step: when the view first comes, and each time the track changes.
    playing: Option<String>,
    reveal: bool,
    found_centred: bool,
    /// The open album as the player has it, for the cover's ▶/⏸.
    cover_state_now: CoverState,
    /// The press began with the cover's buttons showing: only then can its lift be one of theirs.
    press_on_controls: bool,
    /// The press is on the cover's ▶/⏸: its ring shows once it has been held long enough to count.
    press_on_play: bool,
    /// The cover's ▶/⏸ is a tap's guess, until the player says.
    cover_guess: bool,
}

impl Shell {
    pub fn new(open: Open, route: Route, item: Item) -> Shell {
        Shell { open, route, item, view: None, detail_at: None, failed: false, cover_in: false, list: VList::default(), jewel: None, press: None, slide_at: None, last_step: 0.0, list_moving: false, pressing: false, stopped_coast: false, note: None, view_wake: None, rows_since: None, view_drawn: false, found: None, found_y: None, found_centred: false, playing: None, reveal: false, cover_state_now: CoverState::Other, press_on_controls: false, press_on_play: false, cover_guess: false }
    }

    /// The detail came, as this view.
    /// Mark the found song on the view there is now (a pick for the album already open).
    pub fn mark_found_now(&mut self) {
        if let (Some(f), Some(v)) = (self.found.as_deref(), self.view.as_mut()) {
            self.found_y = v.found(f);
        }
    }

    /// The song found in search, marked when the album's view comes (F2.5).
    pub fn set_found(&mut self, work_id: Option<String>) {
        // a song picked in search is shown: a cover-only open brings its tracks (review)
        if work_id.is_some() {
            self.open.expand(self.last_step);
        }
        self.found = work_id;
    }

    pub fn set_view(&mut self, mut view: Box<dyn View>, now: f64) {
        // the playing track brought on screen with the first view; a refetch keeps the list's place
        self.reveal |= self.view.is_none();
        self.view_drawn = false;
        // the found song is marked each time the view is built (a refetch too), and centred the
        // first time only: a refetch keeps the list's place (review C minor)
        if let Some(f) = self.found.as_deref() {
            let y = view.found(f);
            if !self.found_centred {
                self.found_y = y;
                self.found_centred = true;
            }
        }
        view.set_note(self.note.clone());
        // a refetch (a star tapped) leaves the albums opened and shut as they were
        if let Some(was) = self.view.as_ref().and_then(|v| v.opened()) {
            view.keep_open(was);
        }
        self.view = Some(view);
        self.failed = false;
        self.detail_at.get_or_insert(now);
    }

    /// The detail would not come: the error view (bug 9), ready at once.
    pub fn failed(&mut self, now: f64) {
        self.view = Some(Box::new(ErrorView { title: self.item.title.clone(), noun: noun(&self.route), testid: testid(&self.route), retry: Rect::default() }));
        self.failed = true;
        self.detail_at.get_or_insert(now);
    }

    /// The front face's picture is on the GPU (or will not come).
    pub fn cover_arrived(&mut self, _now: f64) {
        self.cover_in = true;
    }

    pub fn has_view(&self) -> bool {
        self.view.is_some() && !self.failed
    }
    pub fn jewel(&self) -> Option<Jewel> {
        self.jewel
    }
    pub fn list(&self) -> &VList {
        &self.list
    }
    /// The finger on the case now, for the press feedback (None once it drags or lifts).
    pub fn press(&self) -> Option<(f32, f32, f64)> {
        self.press.filter(|_| self.pressing && !self.open.is_closing()).map(|p| (p.0, p.1, p.3))
    }
    /// The touch was cancelled (the system took it): no control stays squashed.
    pub fn cancel_press(&mut self) {
        self.press = None;
        self.pressing = false;
    }
    /// The open view has something moving by itself (a row's marquee): the 30 fps clock's.
    pub fn looping(&self) -> bool {
        self.view.as_ref().is_some_and(|v| v.animating())
    }
    pub fn set_playing(&mut self, work_id: Option<&str>) {
        if self.playing.as_deref() != work_id {
            self.playing = work_id.map(str::to_string);
            self.reveal = work_id.is_some();
        }
        if let Some(v) = self.view.as_mut() {
            v.set_playing(work_id);
        }
    }
    /// A message for the view (kept across a refetch, which builds the view anew).
    pub fn set_note(&mut self, note: Option<String>) {
        self.note = note.clone();
        if let Some(v) = self.view.as_mut() {
            v.set_note(note);
        }
    }

    /// Advance to `now`: start the turn once the view is ready, coast the list.
    pub fn step(&mut self, m: &Metrics, now: f64) -> Pose {
        if let Some(at) = self.detail_at {
            if self.failed || self.cover_in || now - at >= COVER_WAIT_MS {
                self.open.ready(now);
            }
        }
        let dt = ((now - self.last_step).max(0.0) / 1000.0) as f32;
        self.last_step = now;
        self.list_moving = self.list.step(dt);
        let pose = self.open.step(now);
        let j = jewel(m, pose.hinge);
        let list_h = self.view.as_ref().map_or(0.0, |v| v.list_h());
        let lr = self.view.as_ref().map_or(j.list, |v| v.list_rect(&j));
        // a view not yet drawn only guesses its height: the place is not clamped to the guess
        // (review D: a refetch threw a list scrolled near its end back up)
        if self.view_drawn || self.view.is_none() {
            self.list.set_content(list_h, lr.h);
            if let Some(y) = self.found_y.take().filter(|_| self.view.is_some()) {
                self.list.scroll_to_centre(y); // scrollIntoView({block: "center"})
                self.reveal = false; // the found song is the one to show
            }
            // the playing track never left below the list's foot (the owner, 2026-10-26); never while a
            // finger is on the list, which keeps the reveal for when it lifts
            if self.reveal && self.view_drawn && self.press.is_none() && !self.list_moving {
                self.reveal = false;
                if let Some((top, foot)) = self.view.as_ref().and_then(|v| v.playing_span()) {
                    self.list.reveal(top, foot, crate::layout::FADE_H);
                }
            }
        }
        self.jewel = Some(j);
        pose
    }

    /// A one-shot that needs the next frame at once: the turn, the close, the list's coast, a press
    /// still squashing. (A row's marquee is `looping`.)
    pub fn animating(&self, pose: &Pose) -> bool {
        // a found row waiting to be centred (review C: a view that came after the turn)
        matches!(pose.phase, Phase::Opening | Phase::Closing) || self.list_moving || (self.found_y.is_some() && !matches!(pose.phase, Phase::Waiting | Phase::Closed)) || self.press().is_some_and(|p| self.last_step - p.2 < PRESS_MS)
            // frames up to the moment a held ▶/⏸ counts as a long push, so its ring shows then
            || (self.press_on_play && self.press.is_some_and(|p| self.last_step - p.3 <= LONG_PUSH_MS + 20.0))
    }

    /// When the loop must wake for this open while it waits: its 1500 ms fallback, or the cover's
    /// 500 ms cap once the detail has come (neither has a frame of its own to arrive on).
    pub fn wake_at(&self) -> Option<f64> {
        let open = self.open.wake_at().map(|fallback| match self.detail_at {
            Some(at) if !self.cover_in && !self.failed => fallback.min(at + COVER_WAIT_MS),
            _ => fallback,
        });
        match (open, self.view_wake) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }
    pub fn station_part(&mut self, part: crate::detail::StationPart) -> ViewNews {
        self.view.as_mut().map_or(ViewNews::Same, |v| v.station_part(part))
    }
    /// The pictures the open view wants now (besides the faces').
    pub fn pictures(&self, m: &Metrics) -> Vec<crate::art::Job> {
        self.view.as_ref().map_or_else(Vec::new, |v| v.pictures(m))
    }
    /// The player changed: the view says what that means (the app draws, or fetches its detail).
    /// Whether the player is on this album, and playing or paused: the cover's ▶ or ⏸.
    pub fn set_cover_state(&mut self, state: CoverState) {
        self.cover_state_now = state;
    }

    /// A tap or long push on the cover's ▶/⏸ (`long`: held LONG_PUSH_MS or more): what the view
    /// plays or queues, or the player paused, resumed, or stopped (and the cover closed).
    fn cover_play(&mut self, long: bool, now: f64) -> Out {
        // the cover shows what was asked at once; the player's report, when it comes, has the last word
        // (review: a second quick tap came before it and restarted the album instead of pausing it)
        let (calls, next) = match (self.cover_state_now, long) {
            (CoverState::Playing, true) => {
                self.open.close(now);
                (Some(vec![Call::Stop]), CoverState::Other)
            }
            (CoverState::Playing, false) => (Some(vec![Call::Pause]), CoverState::Paused),
            (st, true) => (self.view.as_ref().and_then(|v| v.cover_queue()), st),
            (CoverState::Paused, false) => (Some(vec![Call::Resume]), CoverState::Playing),
            (CoverState::Other, false) => (self.view.as_ref().and_then(|v| v.cover_play()), CoverState::Playing),
        };
        let Some(calls) = calls.filter(|c| !c.is_empty()) else { return Out::Nothing };
        self.cover_state_now = next;
        self.cover_guess = true;
        Out::Tap(ViewTap::Calls(CallTag::Cover, calls))
    }

    /// The player's report: the cover's ▶/⏸ as it has it now (a tap's guess gives way to it).
    pub fn player_said(&mut self, p: &PlayerState) {
        self.cover_guess = false;
        if let Some(v) = self.view.as_ref() {
            self.cover_state_now = cover_state(v.as_ref(), p);
        }
    }

    /// The view came (or came again): the cover's ▶/⏸ from the player as last told -- unless a tap
    /// is still waiting for its answer, whose guess stands until the player says (review: a refetch
    /// between the tap and the report flipped it back).
    pub fn view_came(&mut self, p: &PlayerState) {
        if !self.cover_guess {
            self.player_said(p);
        }
    }

    pub fn set_player(&mut self, p: &PlayerState) -> ViewNews {
        self.view.as_mut().map_or(ViewNews::Same, |v| v.set_player(p))
    }

    /// The shelf was fetched again: the route to read again with it, for the views that follow the
    /// shelf (a show, Top 20, Starred: the web's refreshToken), unless it is closing or its first
    /// detail is still on its way.
    pub fn refetch_on_shelf_refresh(&self) -> Option<Route> {
        (self.view.is_some() && !self.closing() && crate::detail::refetch_on(&self.route).shelf_refresh).then(|| self.route.clone())
    }

    /// The close has begun.
    pub fn closing(&self) -> bool {
        self.open.is_closing()
    }

    pub fn escape(&mut self, now: f64) {
        self.open.close(now);
    }

    /// A gesture while the album is open. `spine_at` says which spine is under a point (from the
    /// last frame's rects), for a tap outside that switches.
    pub fn gesture(&mut self, g: Gesture, m: &Metrics, pose: &Pose, now: f64, spine_at: &dyn Fn(f32, f32) -> Option<(usize, usize)>) -> Out {
        let Some(j) = self.jewel else { return Out::Nothing };
        match g {
            Gesture::Press { x, y } => {
                let closing = matches!(pose.phase, Phase::Closing | Phase::Closed);
                let lr = self.view.as_ref().map_or(j.list, |v| v.list_rect(&j));
                let in_list = !closing && pose.rows_shown && lr.contains(x, y);
                // a finger that stops a coasting list only stops it (Chrome's tap suppression)
                self.stopped_coast = in_list && self.list_moving;
                if in_list {
                    self.list.drag_start();
                    self.list_moving = false;
                }
                self.press = Some((x, y, in_list, now));
                self.pressing = true;
                self.press_on_controls = pose.menu;
                self.press_on_play = pose.menu && cover_buttons(&j, Clear::tucked(m)).0.contains(x, y);
                self.slide_at = None;
            }
            Gesture::DragV { dy } => {
                self.pressing = false;
                self.press_on_play = false;
                self.stopped_coast = false;
                if self.press.is_some_and(|p| p.2) {
                    self.list.drag(dy);
                }
            }
            Gesture::EndV { vy, .. } => {
                self.pressing = false;
                if self.press.take().is_some_and(|p| p.2) {
                    self.list.fling(vy);
                    self.list_moving = true;
                }
            }
            Gesture::DragH { dx } => {
                self.pressing = false; // a drag is no press: nothing squashes
                self.press_on_play = false;
                if dx.abs() > SLIDE_START_PX {
                    let from = *self.slide_at.get_or_insert(dx.signum() * SLIDE_START_PX);
                    // resting on its cover alone, the cover is all there is to bring on screen
                    let right = if pose.controls { j.cover.right() } else { j.view.right() };
                    self.open.slide(dx - from, right - self.open.pan(), m.w);
                    self.slide_at = Some(dx);
                }
            }
            Gesture::EndH { .. } => {
                self.press = None;
                self.pressing = false;
                self.slide_at = None;
            }
            Gesture::Tap { x, y } => {
                let pressed_at = self.press.map(|p| p.3);
                self.press = None;
                self.press_on_play = false;
                self.pressing = false;
                // the cover-only open's buttons, before the cover's own close (the owner, 2026-10-27)
                if pose.menu && std::mem::take(&mut self.press_on_controls) {
                    let (play, more) = cover_buttons(&j, Clear::tucked(m));
                    if play.contains(x, y) {
                        return self.cover_play(pressed_at.is_some_and(|t| now - t >= LONG_PUSH_MS), now);
                    }
                    // ☰ toggles: the buttons and tracks out from the cover, or back to it (both modes)
                    if more.contains(x, y) {
                        if pose.controls { self.open.expand(now) } else { self.open.collapse(now) }
                        return Out::Nothing;
                    }
                }
                if std::mem::take(&mut self.stopped_coast) {
                    return Out::Nothing;
                }
                // waiting (nothing is drawn yet) and closing (pointer-events: none): a tap is a tap
                // outside, which remembers the spine under it (review C)
                if matches!(pose.phase, Phase::Waiting | Phase::Closing | Phase::Closed) {
                    // closing, the spines ride the panels back under where the view was: a tap
                    // there is a second tap on what was there (✕ twice), not a pick (final review)
                    if pose.phase != Phase::Waiting && j.view.contains(x, y) {
                        return Out::Nothing;
                    }
                    self.open.tap_empty(spine_at(x, y), now);
                    return Out::Nothing;
                }
                // what is drawn where now (review D: taps went where the panels would end up): the
                // panels slide out from behind what is left of them, each cut at its own left
                let (adx, pdx) = (pose.actions.0, pose.pane.0 + pose.close_dx);
                let reach = if pose.case { cover::front_reach(j.cover.w, pose.front_deg) } else { 0.0 };
                let out_edge = if pdx > -j.pane.w {
                    j.pane.right() + pdx
                } else if adx > -j.actions.w {
                    j.actions.right() + adx
                } else {
                    j.cover.x + reach
                };
                let in_view = j.view.contains(x, y) && x < out_edge;
                let at = if x >= j.pane.x { x - pdx } else if x >= j.actions.x { x - adx } else { x };
                if in_view && x >= j.pane.x && j.close.contains(at, y) || x < j.actions.x && x < j.cover.x + reach && j.cover.contains(x, y) {
                    self.open.close(now);
                    return Out::Close;
                }
                // the view's box is the screen's height (`.album-view`): inside it, only the view acts
                if in_view {
                    return match self.view.as_ref().and_then(|v| v.hit(at, y)) {
                        Some(ViewTap::Toggle(i)) => {
                            self.toggle(i, &j);
                            Out::Tap(ViewTap::Redraw)
                        }
                        tap => tap.map_or(Out::Nothing, Out::Tap),
                    };
                }
                self.open.tap_empty(spine_at(x, y), now);
            }
        }
        Out::Nothing
    }

    /// Open or shut an entry in place. Its row stays under the finger (another one shutting above
    /// it would pull it away), then moves up only as far as shows what came out.
    fn toggle(&mut self, i: usize, j: &Jewel) {
        let Some(v) = self.view.as_mut() else { return };
        let Some((was, top, foot)) = v.toggle(i) else { return };
        let window = v.list_rect(j).h;
        let off = self.list.offset();
        self.list.set_content(v.list_h(), window);
        self.list.set_offset(off + top - was);
        let clear = window - crate::layout::FADE_H;
        self.list.reveal(top, foot.min(top + clear), crate::layout::FADE_H);
    }

    /// The case, the panels in their layers, the ✕ (`pics`: the cover's pictures; None in tests).
    pub fn draw(&mut self, cx: &mut Ctx, pose: &Pose, pics: Option<&CoverPics>) {
        let Some(j) = self.jewel else { return };
        cx.element("gl-open", Rect { x: 0.0, y: 0.0, w: cx.m.w, h: cx.m.h }, "");
        if matches!(pose.phase, Phase::Waiting | Phase::Closed) {
            return;
        }
        if let Some(p) = pics {
            cover::draw(cx.scene, pose, j.cover, p);
        }
        if let Some(b) = self.view.as_ref().and_then(|v| v.badge()).filter(|_| pose.case) {
            // it sits on the cover's box, not its face, so it comes in as the front opens
            draw_badge(cx, j.cover, &b, 1.0 - pose.front_deg / 90.0);
        }
        cx.element_with("album-cover", j.cover, "", serde_json::json!({ "tiles": pics.map_or(0, |p| p.tiles) }));
        // before the buttons, which sit over its right end; only on a cover resting alone
        if let Some(n) = self.view.as_ref().filter(|_| pose.controls).and_then(|v| v.cover_note()) {
            draw_cover_note(cx, &j, &n);
        }
        if pose.menu {
            // ☰ and ▶/⏸ on the cover in either mode (the owner, 2026-11-05: ▶ stays when the tracks come out). Dark round buttons
            // with a white edge that read over any cover; ▶/⏸ the player bar's own baked icons (no font
            // glyph: the Pi's face has none), ☰ three bars
            let (play, more) = cover_buttons(&j, Clear::tucked(cx.m));
            let playing = self.cover_state_now == CoverState::Playing;
            // held long enough to count as a long push: a ring round ▶/⏸, so the finger knows
            // only where the lift will do something: stop what plays, or queue what the view offers
            // (review: a station's or the Play Queue's ring came and the lift did nothing)
            let long_does = self.cover_state_now == CoverState::Playing || self.view.as_ref().is_some_and(|v| v.cover_queue().is_some());
            let long = long_does && self.press_on_play && self.press.is_some_and(|p| cx.now_ms - p.3 >= LONG_PUSH_MS);
            if long {
                let ring = Rect { x: play.x - 6.0, y: play.y - 6.0, w: play.w + 12.0, h: play.h + 12.0 };
                ui::fill(cx.scene, ring, ring.w / 2.0, ui::ACCENT);
            }
            let shown: &[Rect] = &[play, more];
            for r in shown {
                // a white edge, so a dark button still shows on a dark cover (the owner, 2026-10-27)
                let e = Rect { x: r.x - EDGE, y: r.y - EDGE, w: r.w + 2.0 * EDGE, h: r.h + 2.0 * EDGE };
                ui::fill(cx.scene, e, e.w / 2.0, [1.0, 1.0, 1.0, 0.9]);
                ui::fill(cx.scene, *r, r.w / 2.0, [0.0, 0.0, 0.0, 0.88]); // near opaque: the edge under it must not grey it
            }
            crate::overlays::player::icon(cx.scene, play, if playing { "pause" } else { "play" }, true);
            cx.element_with("cover-play", play, "", serde_json::json!({ "playing": playing, "long": long }));
            for i in 0..3 {
                // three bars, 40 % of the button wide, centred, 8 apart
                let w = (more.w * 0.4).round();
                let bar = Rect { x: more.x + (more.w - w) / 2.0, y: more.y + more.h / 2.0 - 9.5 + i as f32 * 8.0, w, h: 3.0 };
                ui::fill(cx.scene, bar, 1.5, ui::FG);
            }
            cx.element_with("cover-expand", more, "", serde_json::json!({ "tracks": !pose.controls }));
        }
        // the actions column and the pane slide and fade on their own clocks (F1.2), the pane out
        // from behind the actions column
        cx.layers = Layers { actions: pose.actions, pane: (pose.pane.0 + pose.close_dx, pose.pane.1), actions_left: j.actions.x, pane_left: j.pane.x };
        // the rows' clock (marquees, the found mark) starts when a view's rows show, not a turn's
        // without its view yet (review D minor)
        if pose.rows_shown && self.rows_since.is_none() && self.view.is_some() && !self.failed {
            self.rows_since = Some(cx.now_ms);
        }
        cx.rows_since = self.rows_since;
        if let Some(v) = self.view.as_mut() {
            let list = self.list;
            v.draw(cx, &j, pose.rows_shown, &list);
            self.view_drawn = true;
            self.view_wake = v.changes_in(cx.now_local).map(|ms| cx.now_ms + ms.max(0.0));
        }
        // the ✕ rides the pane; resting on the cover alone there is none (the owner, 2026-10-27)
        if !pose.controls {
            let clip = cx.pane_part();
            ui::fill(cx.scene, j.close, j.close.w / 2.0, [1.0, 1.0, 1.0, 0.08]);
            ui::centred(cx.scene, cx.text, cx.gpu.as_deref_mut(), "✕", &ui::style(26.0, 400, ui::FG), j.close.x + j.close.w / 2.0, j.close.y + j.close.h / 2.0);
            cx.element("album-close", j.close, "");
            cx.end_part(clip);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;
    use crate::input::Gesture;
    use crate::open::{Next, Phase};
    use std::cell::Cell;
    use std::rc::Rc;

    /// A view whose list is 2000 px tall, with one button at its title.
    struct Fake {
        taps: Rc<Cell<u32>>,
        button: Rect,
        list: Rect,
    }
    impl View for Fake {
        // as an album "h1:a" (the cover tests)
        fn cover_play(&self) -> Option<Vec<Call>> {
            Some(vec![Call::Play { work_id: "h1:a".into(), mode: "all".into() }])
        }
        fn cover_queue(&self) -> Option<Vec<Call>> {
            Some(vec![Call::Queue { work_id: "h1:a".into(), kind: "album".into(), at: "last".into() }])
        }
        fn testid(&self) -> &'static str {
            "album-view"
        }
        fn draw(&mut self, _cx: &mut Ctx, j: &Jewel, _rows_shown: bool, _list: &VList) {
            let (x, w) = j.actions_content();
            self.button = Rect { x, y: j.actions_top(100.0), w, h: 44.0 };
            self.list = j.list;
        }
        fn list_h(&self) -> f32 {
            3000.0
        }
        fn hit(&self, x: f32, y: f32) -> Option<ViewTap> {
            (self.button.contains(x, y) || self.list.contains(x, y)).then(|| {
                self.taps.set(self.taps.get() + 1);
                ViewTap::Retry
            })
        }
    }

    fn m() -> Metrics {
        metrics(3560.0, 720.0, 1.0, "auto")
    }
    fn shell() -> Shell {
        Shell::new(Open::tap(0, 10, &m(), 0.0, 0.0, false), Route::Album("h1:a".into()), Item { id: "h1:a".into(), title: "A".into(), ..Item::default() })
    }
    /// Opened: the detail at 0, the cover at 100, stepped to fully open.
    fn opened() -> (Shell, Rc<Cell<u32>>) {
        let taps = Rc::new(Cell::new(0));
        let mut s = shell();
        s.set_view(Box::new(Fake { taps: taps.clone(), button: Rect::default(), list: Rect::default() }), 0.0);
        s.cover_arrived(100.0);
        s.step(&m(), 100.0);
        s.step(&m(), 3100.0);
        (s, taps)
    }
    fn draw(s: &mut Shell, now: f64) {
        let mut scene = Scene::new([0.0; 4]);
        let mut text = Text::new(1.0);
        let pose = s.step(&m(), now);
        let mut cx = Ctx { scene: &mut scene, text: &mut text, gpu: None, m: &m(), now_ms: now, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None };
        s.draw(&mut cx, &pose, None);
    }
    fn nothing(_: f32, _: f32) -> Option<(usize, usize)> {
        None
    }

    /// An album opened to its cover alone (Settings: Cover only), resting on the cover at 3100.
    fn cover_only() -> Shell {
        let mut s = Shell::new(Open::tap(0, 10, &m(), 0.0, 0.0, false).with_cover_only(true), Route::Album("h1:a".into()), Item { id: "h1:a".into(), title: "A".into(), ..Item::default() });
        s.set_view(Box::new(Fake { taps: Rc::new(Cell::new(0)), button: Rect::default(), list: Rect::default() }), 0.0);
        s.cover_arrived(100.0);
        s.step(&m(), 100.0);
        s.step(&m(), 3100.0);
        s
    }
    fn mid(r: Rect) -> (f32, f32) {
        (r.x + r.w / 2.0, r.y + r.h / 2.0)
    }
    /// A finger down at (x, y) at `t`, lifted where it came down `held` ms later.
    fn push(s: &mut Shell, (x, y): (f32, f32), t: f64, held: f64) -> Out {
        let pose = s.step(&m(), t);
        s.gesture(Gesture::Press { x, y }, &m(), &pose, t, &nothing);
        let pose = s.step(&m(), t + held);
        s.gesture(Gesture::Tap { x, y }, &m(), &pose, t + held, &nothing)
    }
    fn calls(o: Out) -> Vec<Call> {
        match o {
            Out::Tap(ViewTap::Calls(_, c)) => c,
            other => panic!("not calls: {other:?}"),
        }
    }

    #[test]
    fn a_cover_only_open_draws_play_and_the_tracks_button_on_its_cover() {
        let mut s = cover_only();
        let mut scene = Scene::new([0.0; 4]);
        scene.set_tracking(true);
        let mut text = Text::new(1.0);
        let pose = s.step(&m(), 3200.0);
        let mut cx = Ctx { scene: &mut scene, text: &mut text, gpu: None, m: &m(), now_ms: 3200.0, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None };
        s.draw(&mut cx, &pose, None);
        let el = |id: &str| scene.elements().iter().find(|e| e.testid == id).map(|e| e.clone());
        let cover = s.jewel.unwrap().cover;
        let (play, more) = (el("cover-play").expect("play"), el("cover-expand").expect("tracks"));
        assert!(cover.contains(play.rect.x, play.rect.y) && cover.contains(play.rect.right() - 1.0, play.rect.bottom() - 1.0));
        assert!(play.rect.y > cover.y + cover.h / 2.0 && play.rect.x > cover.x + cover.w / 2.0, "bottom right");
        assert!(more.rect.y < cover.y + cover.h / 2.0 && more.rect.x > cover.x + cover.w / 2.0, "top right");
        assert_eq!(play.state["playing"], false);
        assert!(el("album-close").is_none(), "no ✕ on the cover alone (e2e: it was listed out of sight)");
    }

    /// A playlist of 12 albums of 10 songs, the player on `index` of it (None: on nothing).
    fn long_list(index: Option<usize>) -> Box<dyn View> {
        list_of(10, index)
    }
    fn list_of(each: usize, index: Option<usize>) -> Box<dyn View> {
        let songs = |a: usize| (0..each).map(|k| serde_json::json!({ "workId": format!("h1:{a}-{k}"), "title": format!("Song {a}-{k}"), "artist": "Band", "durationS": 200 })).collect::<Vec<_>>();
        let items: Vec<_> = (0..12).map(|a| serde_json::json!({ "position": a, "workId": format!("h1:a{a}"), "kind": "album", "title": format!("Album {a}"), "artist": "Band", "songs": songs(a) })).collect();
        let d = serde_json::from_value(serde_json::json!({ "id": 3, "name": "Sunday music", "auto": "sunday", "items": items })).unwrap();
        let queue: Vec<_> = (0..12 * each).map(|i| serde_json::json!({ "workId": format!("h1:{}-{}", i / each, i % each), "title": format!("Song {}-{}", i / each, i % each), "artist": "Band", "album": format!("Album {}", i / each), "albumWorkId": format!("h1:a{}", i / each) })).collect();
        let p = match index {
            Some(i) => serde_json::json!({ "status": "playing", "source": "playlist:3", "index": i, "current": queue[i], "queue": queue }),
            None => serde_json::json!({ "status": "stopped" }),
        };
        let p = PlayerState::from_value(&p);
        build(&Route::Playlist(3), crate::detail::Detail::Playlist { detail: d, starred: Default::default() }, 64.0, &p)
    }
    fn drawn(s: &mut Shell, now: f64) -> Vec<Element> {
        let mut scene = Scene::new([0.0; 4]);
        scene.set_tracking(true);
        let mut text = Text::new(1.0);
        let pose = s.step(&m(), now);
        let mut cx = Ctx { scene: &mut scene, text: &mut text, gpu: None, m: &m(), now_ms: now, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None };
        s.draw(&mut cx, &pose, None);
        scene.elements().to_vec()
    }

    #[test]
    fn a_folded_playlist_says_on_its_cover_what_is_playing() {
        // The owner, 2026-12-16: the songs can only be seen on a display that folds away
        let mut s = cover_only();
        s.set_view(long_list(Some(34)), 0.0);
        let e = drawn(&mut s, 3200.0);
        let text = |id: &str| e.iter().find(|x| x.testid == id).map(|x| x.text.clone());
        assert_eq!(text("cover-note-head").as_deref(), Some("Playing · album 4 of 12"));
        assert_eq!(text("cover-note-title").as_deref(), Some("Song 3-4"));
        assert_eq!(text("cover-note-from").as_deref(), Some("Band · Album 3"));
        assert_eq!(text("cover-note-next").as_deref(), Some("Next: Song 3-5"));
        let rect = |id: &str| e.iter().find(|x| x.testid == id).unwrap().rect;
        let (cover, play) = (s.jewel.unwrap().cover, rect("cover-play"));
        for id in ["cover-note-head", "cover-note-title", "cover-note-from", "cover-note-next"] {
            let r = rect(id);
            assert!(r.x >= cover.x && r.right() <= play.x && r.y >= cover.y && r.bottom() <= cover.bottom(), "{id}: on the cover, clear of ▶");
        }
    }

    #[test]
    fn an_album_has_no_note_on_its_cover() {
        let mut s = cover_only();
        assert!(!drawn(&mut s, 3200.0).iter().any(|e| e.testid == "cover-note"));
    }

    #[test]
    fn an_album_opened_low_in_the_list_shows_its_songs() {
        let (mut s, _) = opened();
        s.set_view(long_list(None), 3100.0);
        drawn(&mut s, 3200.0);
        let j = s.jewel.unwrap();
        // the fifth album, near the foot
        let before = drawn(&mut s, 3300.0);
        let rows = |e: &[Element]| e.iter().filter(|x| x.testid == "track-row").cloned().collect::<Vec<_>>();
        let was = rows(&before)[4].rect;
        s.toggle(4, &j);
        let after = drawn(&mut s, 3400.0);
        let now = rows(&after).into_iter().find(|x| x.text == "Album 4").unwrap().rect;
        assert!(now.y < was.y && now.y >= j.list.y - 0.5, "it moves up for its songs, still on screen: {} to {}", was.y, now.y);
        assert!(rows(&after).iter().any(|x| x.text == "Song 4-2" && x.rect.bottom() <= j.list.bottom()), "its songs are in view");
    }

    #[test]
    fn an_album_shutting_above_does_not_pull_the_tapped_one_away() {
        let (mut s, _) = opened();
        s.set_view(list_of(2, None), 3100.0);
        drawn(&mut s, 3200.0);
        let j = s.jewel.unwrap();
        s.toggle(0, &j);
        s.list.set_offset(260.0);
        let find = |e: Vec<Element>| e.into_iter().find(|x| x.testid == "track-row" && x.text == "Album 4").unwrap().rect.y;
        let was = find(drawn(&mut s, 3300.0));
        s.toggle(4, &j);
        assert!((find(drawn(&mut s, 3400.0)) - was).abs() < 0.5, "under the finger still, its two songs fitting below it");
    }

    #[test]
    fn a_refetch_leaves_the_opened_album_open() {
        let (mut s, _) = opened();
        s.set_view(long_list(Some(0)), 3100.0);
        drawn(&mut s, 3200.0);
        let j = s.jewel.unwrap();
        s.toggle(4, &j);
        s.set_view(long_list(Some(0)), 3300.0); // a star tapped: the list fetched again
        assert_eq!(s.view.as_ref().unwrap().opened(), Some(Some((4, "h1:a4".to_string()))));
    }

    #[test]
    fn the_cover_buttons_are_52_across() {
        // The owner 2026-10-27: with their edge, 64 felt a bit big
        let s = cover_only();
        let (play, more) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m()));
        assert_eq!((play.w, play.h, more.w, more.h), (52.0, 52.0, 52.0, 52.0));
    }

    #[test]
    fn the_cover_buttons_have_a_white_edge_to_show_on_a_dark_cover() {
        // The owner 2026-10-27: the dark discs vanished on a dark cover
        let mut s = cover_only();
        let mut scene = Scene::new([0.0; 4]);
        let mut text = Text::new(1.0);
        let pose = s.step(&m(), 3200.0);
        let mut cx = Ctx { scene: &mut scene, text: &mut text, gpu: None, m: &m(), now_ms: 3200.0, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None };
        s.draw(&mut cx, &pose, None);
        let edges = scene.quads().iter().filter(|q| q.colour[..3] == [1.0, 1.0, 1.0] && q.colour[3] >= 0.8 && (q.size[0] - (BUTTON_D + 2.0 * EDGE)).abs() < 0.01).count();
        assert_eq!(edges, 2, "one white edge each under ▶ and ☰");
    }

    #[test]
    fn todays_open_keeps_play_beside_the_three_lines() {
        // The owner 2026-10-27: ☰ folds the tracks back to the cover in both modes
        // The owner 2026-11-05: ▶/⏸ stays put when the buttons and tracks come out
        let (mut s, _) = opened();
        let mut scene = Scene::new([0.0; 4]);
        scene.set_tracking(true);
        let mut text = Text::new(1.0);
        let pose = s.step(&m(), 3200.0);
        let mut cx = Ctx { scene: &mut scene, text: &mut text, gpu: None, m: &m(), now_ms: 3200.0, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None };
        s.draw(&mut cx, &pose, None);
        let more = scene.elements().iter().find(|e| e.testid == "cover-expand").cloned().expect("☰");
        assert_eq!(more.state["tracks"], true);
        let play = scene.elements().iter().find(|e| e.testid == "cover-play").cloned().expect("▶ while the tracks are out");
        assert_eq!(play.rect, cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m())).0, "where it sat on the cover alone");
    }

    #[test]
    fn play_still_plays_and_pauses_with_the_tracks_out() {
        let (mut s, _) = opened();
        s.step(&m(), 3200.0);
        let (play, _) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m()));
        assert_eq!(calls(push(&mut s, mid(play), 3200.0, 100.0)), vec![Call::Play { work_id: "h1:a".into(), mode: "all".into() }]);
        s.set_cover_state(CoverState::Playing);
        assert_eq!(calls(push(&mut s, mid(play), 3400.0, 100.0)), vec![Call::Pause]);
        assert!(!s.closing(), "a tap on ▶ is not a tap on the cover");
    }

    #[test]
    fn the_three_lines_fold_todays_open_back_to_its_cover_and_out_again() {
        let (mut s, _) = opened();
        let j = s.jewel.unwrap();
        let (_, more) = cover_buttons(&j, Clear::tucked(&m()));
        assert_eq!(push(&mut s, mid(more), 3200.0, 80.0), Out::Nothing);
        let p = s.step(&m(), 3300.0 + 2.0 * 620.0 + 20.0);
        assert!(p.controls && !p.rows_shown, "resting on the cover with ▶");
        assert_eq!(push(&mut s, mid(more), 5000.0, 80.0), Out::Nothing);
        assert!(s.step(&m(), 5100.0 + 2.0 * 620.0 + 20.0).rows_shown, "out again");
    }

    #[test]
    fn the_three_lines_fold_an_expanded_cover_only_open_back() {
        let mut s = cover_only();
        let (_, more) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m()));
        push(&mut s, mid(more), 3200.0, 80.0);
        assert!(s.step(&m(), 3300.0 + 2.0 * 620.0 + 20.0).rows_shown);
        push(&mut s, mid(more), 5000.0, 80.0);
        assert!(s.step(&m(), 5100.0 + 2.0 * 620.0 + 20.0).controls, "back on the cover");
    }

    #[test]
    fn play_plays_the_album_resumes_it_or_pauses_it() {
        let mut s = cover_only();
        let (play, _) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m()));
        assert_eq!(calls(push(&mut s, mid(play), 3200.0, 100.0)), vec![Call::Play { work_id: "h1:a".into(), mode: "all".into() }], "another album, or none, playing");
        s.set_cover_state(CoverState::Paused);
        assert_eq!(calls(push(&mut s, mid(play), 3400.0, 100.0)), vec![Call::Resume]);
        s.set_cover_state(CoverState::Playing);
        assert_eq!(calls(push(&mut s, mid(play), 3600.0, 100.0)), vec![Call::Pause]);
    }

    #[test]
    fn a_long_push_on_play_queues_the_album_and_on_pause_stops_it_and_closes() {
        let mut s = cover_only();
        let (play, _) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m()));
        assert_eq!(calls(push(&mut s, mid(play), 3200.0, 599.0)), vec![Call::Play { work_id: "h1:a".into(), mode: "all".into() }], "599 ms is a tap");
        s.set_cover_state(CoverState::Other); // the player says it is on something else
        assert_eq!(calls(push(&mut s, mid(play), 4000.0, LONG_PUSH_MS)), vec![Call::Queue { work_id: "h1:a".into(), kind: "album".into(), at: "last".into() }]);
        s.set_cover_state(CoverState::Playing);
        assert_eq!(calls(push(&mut s, mid(play), 5000.0, 700.0)), vec![Call::Stop]);
        assert!(s.closing(), "and the cover closes");
    }

    #[test]
    fn a_push_that_drifts_is_a_drag_not_a_long_push() {
        let mut s = cover_only();
        let (play, _) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m()));
        let (x, y) = mid(play);
        let pose = s.step(&m(), 3200.0);
        s.gesture(Gesture::Press { x, y }, &m(), &pose, 3200.0, &nothing);
        assert_eq!(s.gesture(Gesture::DragV { dy: 30.0 }, &m(), &pose, 3500.0, &nothing), Out::Nothing);
        assert_eq!(s.gesture(Gesture::EndV { dy: 30.0, vy: 0.0 }, &m(), &pose, 3900.0, &nothing), Out::Nothing);
        assert!(!s.closing());
    }

    #[test]
    fn the_tracks_button_brings_todays_view_and_the_cover_still_closes() {
        let mut s = cover_only();
        let j = s.jewel.unwrap();
        let (_, more) = cover_buttons(&j, Clear::tucked(&m()));
        assert_eq!(push(&mut s, mid(more), 3200.0, 100.0), Out::Nothing);
        assert!(!s.step(&m(), 3400.0).controls);
        assert!(s.step(&m(), 3300.0 + 2.0 * 620.0 + 50.0).rows_shown, "the tracks slide in as today's");
        // the cover away from the buttons closes, as today
        let mut t = cover_only();
        assert_eq!(push(&mut t, (j.cover.x + 40.0, j.cover.y + j.cover.h / 2.0), 3200.0, 100.0), Out::Close);
    }

    #[test]
    fn a_song_found_in_search_opens_its_album_with_the_tracks() {
        let mut s = Shell::new(Open::tap(0, 10, &m(), 0.0, 0.0, false).with_cover_only(true), Route::Album("h1:a".into()), Item::default());
        s.set_found(Some("h1:t".into()));
        s.set_view(Box::new(Fake { taps: Rc::new(Cell::new(0)), button: Rect::default(), list: Rect::default() }), 0.0);
        s.cover_arrived(100.0);
        s.step(&m(), 100.0);
        let p = s.step(&m(), 4000.0);
        assert!(!p.controls && p.rows_shown, "the found song's list is out");
    }

    #[test]
    fn the_cover_buttons_sit_in_its_corners() {
        // The owner 2026-10-27: "more in the corners"; the bars, when up, cover them (they have their own pause)
        let m = m();
        let s = cover_only();
        let c = s.jewel.unwrap().cover;
        let (play, more) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m));
        assert_eq!((more.right(), more.y), (c.right() - 12.0, c.y + 12.0), "☰ in the top right corner");
        assert_eq!(play.right(), c.right() - 12.0);
        assert!(play.bottom() <= m.h - crate::bar::HANDLE_H, "clear of the tucked bar's handle");
        assert!(play.bottom() >= c.bottom() - 30.0, "in the bottom corner: {play:?} in {c:?}");
    }

    #[test]
    fn a_press_that_began_before_the_buttons_showed_is_a_tap_on_the_cover() {
        // review: a finger down on the turning cover (a close) lifted after the turn played the album
        let mut s = Shell::new(Open::tap(0, 10, &m(), 0.0, 0.0, false).with_cover_only(true), Route::Album("h1:a".into()), Item::default());
        s.set_view(Box::new(Fake { taps: Rc::new(Cell::new(0)), button: Rect::default(), list: Rect::default() }), 0.0);
        s.cover_arrived(100.0);
        s.step(&m(), 100.0);
        let pose = s.step(&m(), 900.0);
        assert!(!pose.controls);
        // where ▶ will be once the turn is done (the shelf scrolls during it): the finger waits there
        let (play, _) = cover_buttons(&cover_only().jewel.unwrap(), Clear::tucked(&m()));
        let (x, y) = mid(play);
        s.gesture(Gesture::Press { x, y }, &m(), &pose, 900.0, &nothing);
        let pose = s.step(&m(), 1700.0);
        assert!(pose.controls);
        assert_eq!(s.gesture(Gesture::Tap { x, y }, &m(), &pose, 1700.0, &nothing), Out::Close);
    }

    #[test]
    fn a_cover_call_is_tagged_so_a_refused_one_puts_the_cover_back() {
        // review: a failed ▶ left the cover on ⏸ until something else corrected it
        let mut s = cover_only();
        let (play, _) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m()));
        match push(&mut s, mid(play), 3200.0, 80.0) {
            Out::Tap(ViewTap::Calls(tag, _)) => assert_eq!(tag, CallTag::Cover),
            other => panic!("{other:?}"),
        }
    }

    /// A station's cover: ▶ plays, a long push queues nothing.
    struct Live;
    impl View for Live {
        fn testid(&self) -> &'static str {
            "station-view"
        }
        fn draw(&mut self, _cx: &mut Ctx, _j: &Jewel, _rows_shown: bool, _list: &VList) {}
        fn hit(&self, _x: f32, _y: f32) -> Option<ViewTap> {
            None
        }
        fn list_h(&self) -> f32 {
            0.0
        }
        fn cover_play(&self) -> Option<Vec<Call>> {
            Some(vec![Call::PlayStation { id: 1 }])
        }
    }

    /// The ring's state on ▶/⏸ after a hold of `held` ms.
    fn ring_after(s: &mut Shell, held: f64) -> serde_json::Value {
        let (play, _) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m()));
        let (x, y) = mid(play);
        let pose = s.step(&m(), 3200.0);
        s.gesture(Gesture::Press { x, y }, &m(), &pose, 3200.0, &nothing);
        let mut scene = Scene::new([0.0; 4]);
        scene.set_tracking(true);
        let mut text = Text::new(1.0);
        let pose = s.step(&m(), 3200.0 + held);
        let mut cx = Ctx { scene: &mut scene, text: &mut text, gpu: None, m: &m(), now_ms: 3200.0 + held, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None };
        s.draw(&mut cx, &pose, None);
        let st = scene.elements().iter().find(|e| e.testid == "cover-play").unwrap().state["long"].clone();
        s.cancel_press();
        st
    }

    #[test]
    fn the_long_push_ring_shows_only_where_the_lift_will_do_something() {
        // review: on a station or the Play Queue the ring came, then the lift did nothing
        let mut s = Shell::new(Open::tap(0, 10, &m(), 0.0, 0.0, false).with_cover_only(true), Route::Station(1), Item::default());
        s.set_view(Box::new(Live), 0.0);
        s.cover_arrived(100.0);
        s.step(&m(), 100.0);
        s.step(&m(), 3100.0);
        assert_eq!(ring_after(&mut s, 700.0), serde_json::json!(false), "▶ on a station: nothing to queue, no ring");
        s.set_cover_state(CoverState::Playing);
        assert_eq!(ring_after(&mut s, 700.0), serde_json::json!(true), "⏸: the lift stops it");
    }

    #[test]
    fn a_view_coming_does_not_undo_a_tap_before_the_player_answers() {
        // review: a refetch landing between the tap and the player's report flipped ▶/⏸ back
        let mut s = cover_only();
        let (play, _) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m()));
        push(&mut s, mid(play), 3200.0, 80.0); // ▶: shown as ⏸ at once
        let stopped = PlayerState::from_value(&serde_json::json!({ "status": "stopped", "current": null }));
        s.view_came(&stopped);
        assert_eq!(s.cover_state_now, CoverState::Playing, "the player has not answered yet");
        s.player_said(&stopped);
        assert_eq!(s.cover_state_now, CoverState::Other, "its word wins");
    }

    #[test]
    fn two_quick_taps_on_play_play_then_pause_before_the_player_reports() {
        let mut s = cover_only();
        let (play, _) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m()));
        assert_eq!(calls(push(&mut s, mid(play), 3200.0, 80.0)), vec![Call::Play { work_id: "h1:a".into(), mode: "all".into() }]);
        assert_eq!(calls(push(&mut s, mid(play), 3400.0, 80.0)), vec![Call::Pause], "it shows ⏸ at once");
        assert_eq!(calls(push(&mut s, mid(play), 3600.0, 80.0)), vec![Call::Resume]);
        // the player's own word wins when it comes
        s.set_cover_state(CoverState::Other);
        assert_eq!(calls(push(&mut s, mid(play), 3800.0, 80.0)), vec![Call::Play { work_id: "h1:a".into(), mode: "all".into() }]);
    }

    #[test]
    fn a_held_play_shows_when_the_long_push_has_counted() {
        let mut s = cover_only();
        let (play, _) = cover_buttons(&s.jewel.unwrap(), Clear::tucked(&m()));
        let (x, y) = mid(play);
        let pose = s.step(&m(), 3200.0);
        s.gesture(Gesture::Press { x, y }, &m(), &pose, 3200.0, &nothing);
        let long_at = |s: &mut Shell, now: f64| {
            let mut scene = Scene::new([0.0; 4]);
            scene.set_tracking(true);
            let mut text = Text::new(1.0);
            let pose = s.step(&m(), now);
            let animating = s.animating(&pose);
            let mut cx = Ctx { scene: &mut scene, text: &mut text, gpu: None, m: &m(), now_ms: now, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None };
            s.draw(&mut cx, &pose, None);
            let st = scene.elements().iter().find(|e| e.testid == "cover-play").unwrap().state["long"].clone();
            (st, animating)
        };
        assert_eq!(long_at(&mut s, 3500.0), (serde_json::json!(false), true), "held, not yet: frames run to the moment");
        assert_eq!(long_at(&mut s, 3200.0 + LONG_PUSH_MS + 10.0).0, serde_json::json!(true), "counted: it shows");
    }

    #[test]
    fn a_cover_alone_does_not_slide_past_what_it_shows() {
        // review: on a taller screen the cover-only open could be panned with nothing to bring in
        let big = metrics(1920.0, 1080.0, 1.0, "auto");
        let mut s = Shell::new(Open::tap(0, 10, &big, 0.0, 0.0, false).with_cover_only(true), Route::Album("h1:a".into()), Item::default());
        s.set_view(Box::new(Fake { taps: Rc::new(Cell::new(0)), button: Rect::default(), list: Rect::default() }), 0.0);
        s.cover_arrived(100.0);
        s.step(&big, 100.0);
        let pose = s.step(&big, 3100.0);
        assert!(pose.controls && s.jewel.unwrap().cover.right() < big.w);
        s.gesture(Gesture::Press { x: 1800.0, y: 500.0 }, &big, &pose, 3100.0, &nothing);
        s.gesture(Gesture::DragH { dx: -400.0 }, &big, &pose, 3200.0, &nothing);
        assert_eq!(s.open.pan(), 0.0, "the cover is all on screen: nothing to slide to");
    }

    /// A view that changes with the clock and asks for things when the player changes.
    struct Clocked {
        news: ViewNews,
        changes_in: Option<f64>,
        saw: Rc<Cell<u32>>,
    }
    impl View for Clocked {
        fn testid(&self) -> &'static str {
            "station-view"
        }
        fn draw(&mut self, _cx: &mut Ctx, _j: &Jewel, _rows_shown: bool, _list: &VList) {}
        fn hit(&self, _x: f32, _y: f32) -> Option<ViewTap> {
            None
        }
        fn set_player(&mut self, _p: &PlayerState) -> ViewNews {
            self.saw.set(self.saw.get() + 1);
            self.news
        }
        fn changes_in(&self, now: chrono::DateTime<chrono::FixedOffset>) -> Option<f64> {
            assert_eq!(now, local(), "the view is asked at the frame's wall time");
            self.changes_in
        }
    }
    fn local() -> Local {
        test_local()
    }

    /// A long list with a song found far down it.
    struct Long;
    impl View for Long {
        fn testid(&self) -> &'static str {
            "album-view"
        }
        fn draw(&mut self, _cx: &mut Ctx, _j: &Jewel, _rows_shown: bool, _list: &VList) {}
        fn hit(&self, _x: f32, _y: f32) -> Option<ViewTap> {
            None
        }
        fn list_h(&self) -> f32 {
            2000.0
        }
        fn found(&mut self, _w: &str) -> Option<f32> {
            Some(1500.0)
        }
    }

    /// A long album playing its track at 1500..1564, far below the list's foot.
    struct Plays(Option<String>);
    impl View for Plays {
        fn testid(&self) -> &'static str {
            "album-view"
        }
        fn draw(&mut self, _cx: &mut Ctx, _j: &Jewel, _rows_shown: bool, _list: &VList) {}
        fn hit(&self, _x: f32, _y: f32) -> Option<ViewTap> {
            None
        }
        fn list_h(&self) -> f32 {
            2000.0
        }
        fn set_playing(&mut self, work_id: Option<&str>) {
            self.0 = work_id.map(str::to_string);
        }
        fn playing_span(&self) -> Option<(f32, f32)> {
            match self.0.as_deref() {
                Some("h1:t9") => Some((1500.0, 1564.0)),
                Some("h1:t10") => Some((1565.0, 1629.0)),
                _ => None,
            }
        }
    }

    /// Opened, turned and drawn: the list's place is settled.
    fn shown(s: &mut Shell) {
        s.cover_arrived(0.0);
        s.step(&m(), 0.0);
        draw(s, 3100.0);
        s.step(&m(), 3116.0);
    }

    #[test]
    fn the_playing_track_is_scrolled_clear_of_the_lists_foot_when_the_album_opens() {
        let mut s = shell();
        s.set_view(Box::new(Plays(Some("h1:t9".into()))), 0.0);
        shown(&mut s);
        let l = s.list();
        assert!(l.offset() > 0.0, "scrolled to it");
        assert_eq!(1564.0 - l.offset(), l.view_h() - crate::layout::FADE_H, "its foot at the fade's top");
    }

    #[test]
    fn the_list_follows_the_next_track_but_leaves_a_person_scrolling_alone() {
        let mut s = shell();
        s.set_view(Box::new(Plays(None)), 0.0);
        shown(&mut s);
        assert_eq!(s.list().offset(), 0.0, "nothing playing: the top");
        s.set_playing(Some("h1:t9"));
        s.step(&m(), 3132.0);
        let first = s.list().offset();
        assert!(first > 0.0, "the track that started is brought up");
        s.list.drag_start();
        s.list.drag(400.0); // the person scrolls back up to look
        let looked = s.list().offset();
        s.set_playing(Some("h1:t9")); // the same track's next update
        s.step(&m(), 3148.0);
        assert_eq!(s.list().offset(), looked, "the same track does not pull the list back");
        s.set_playing(Some("h1:t10")); // the next track
        s.step(&m(), 3164.0);
        assert!(s.list().offset() > first, "the next track is brought up");
    }

    #[test]
    fn a_track_changing_under_a_dragging_finger_waits_for_it_to_lift() {
        let mut s = shell();
        s.set_view(Box::new(Plays(None)), 0.0);
        shown(&mut s);
        s.press = Some((1500.0, 300.0, true, 3120.0)); // a finger down on the list...
        s.pressing = false; // ...and dragging (a drag is no press)
        s.set_playing(Some("h1:t9"));
        s.step(&m(), 3132.0);
        assert_eq!(s.list().offset(), 0.0, "not pulled from under the finger");
        s.press = None; // lifted, not moving
        s.step(&m(), 3148.0);
        assert!(s.list().offset() > 0.0, "brought up once it lifts");
    }

    /// Counts the times it is asked to mark the found song.
    struct Marks(Rc<Cell<u32>>);
    impl View for Marks {
        fn testid(&self) -> &'static str {
            "album-view"
        }
        fn draw(&mut self, _cx: &mut Ctx, _j: &Jewel, _rows_shown: bool, _list: &VList) {}
        fn hit(&self, _x: f32, _y: f32) -> Option<ViewTap> {
            None
        }
        fn list_h(&self) -> f32 {
            2000.0
        }
        fn found(&mut self, _w: &str) -> Option<f32> {
            self.0.set(self.0.get() + 1);
            Some(1500.0)
        }
    }

    #[test]
    fn a_found_song_waiting_for_its_cover_asks_for_no_frames() {
        // review D minor: found_y pending made a waiting open draw at 60 fps for up to 500 ms
        let mut s = shell();
        s.set_found(Some("h1:t".into()));
        s.set_view(Box::new(Long), 0.0);
        let pose = s.step(&m(), 10.0);
        assert_eq!(pose.phase, Phase::Waiting);
        assert!(!s.animating(&pose));
    }

    #[test]
    fn the_rows_clock_starts_when_the_view_shows_its_rows() {
        // review D minor: a view coming after the fallback turn found its mark's clock run out
        let mut s = shell();
        s.cover_arrived(0.0);
        s.open.ready(0.0); // the app's 1500 ms fallback turns it with no view
        s.step(&m(), 0.0);
        draw(&mut s, 6000.0); // turned without its view (the 1500 ms fallback), rows' time come
        assert_eq!(s.rows_since, None);
        s.set_view(Box::new(Long), 7000.0);
        draw(&mut s, 7000.0);
        assert_eq!(s.rows_since, Some(7000.0));
    }

    #[test]
    fn a_refetched_view_marks_the_found_song_again_and_keeps_its_place() {
        let n = Rc::new(Cell::new(0));
        let mut s = shell();
        s.set_found(Some("h1:t".into()));
        s.set_view(Box::new(Marks(n.clone())), 0.0);
        s.cover_arrived(0.0);
        s.step(&m(), 0.0);
        draw(&mut s, 3100.0);
        s.step(&m(), 3116.0);
        let centred = s.list().offset();
        assert!(centred > 0.0);
        s.list.drag_start();
        s.list.drag(100.0); // the person scrolls a little
        let kept = s.list().offset();
        s.set_view(Box::new(Marks(n.clone())), 3200.0); // a star's refetch
        draw(&mut s, 3216.0);
        s.step(&m(), 3232.0);
        assert_eq!(n.get(), 2, "marked again");
        assert_eq!(s.list().offset(), kept, "not centred again");
    }

    #[test]
    fn a_found_song_is_centred_when_its_view_comes_after_the_turn() {
        // review C: instant open (or a slow detail): the view arrives on an open case, and the
        // frames go on until its found row is centred
        let mut s = Shell::new(Open::tap(0, 10, &m(), 0.0, 0.0, true), Route::Album("h1:a".into()), Item::default());
        s.set_found(Some("h1:t".into()));
        s.cover_arrived(0.0);
        let pose = s.step(&m(), 0.0);
        s.set_view(Box::new(Long), 2000.0);
        let pose2 = s.step(&m(), 2000.0);
        assert!(s.animating(&pose2), "a frame to draw it, then centre it");
        draw(&mut s, 2016.0);
        let pose3 = s.step(&m(), 2032.0);
        assert!(s.list().offset() > 0.0, "centred: {}", s.list().offset());
        assert!(!s.animating(&pose3), "and then still");
        let _ = pose;
    }

    #[test]
    fn the_shell_wakes_when_the_view_changes_with_the_clock() {
        // bug 12: a station's On today moves at the programme's end, on one wake
        let mut s = shell();
        s.set_view(Box::new(Clocked { news: ViewNews::Same, changes_in: Some(5000.0), saw: Default::default() }), 0.0);
        s.cover_arrived(100.0);
        s.step(&m(), 100.0);
        draw(&mut s, 3100.0);
        assert_eq!(s.wake_at(), Some(8100.0), "open and still, it wakes when the view changes");
        let mut s = shell();
        s.set_view(Box::new(Clocked { news: ViewNews::Same, changes_in: None, saw: Default::default() }), 0.0);
        s.cover_arrived(100.0);
        s.step(&m(), 100.0);
        draw(&mut s, 3100.0);
        assert_eq!(s.wake_at(), None);
    }

    #[test]
    fn the_player_reaches_the_view_and_it_says_what_it_needs() {
        let saw = Rc::new(Cell::new(0));
        let mut s = shell();
        let p = PlayerState::from_value(&serde_json::json!({ "status": "playing" }));
        assert_eq!(s.set_player(&p), ViewNews::Same, "no view yet");
        for news in [ViewNews::Same, ViewNews::Redraw, ViewNews::Refetch] {
            s.set_view(Box::new(Clocked { news, changes_in: None, saw: saw.clone() }), 0.0);
            assert_eq!(s.set_player(&p), news);
        }
        assert_eq!(saw.get(), 3);
    }

    #[test]
    fn every_detail_builds_its_own_view() {
        use crate::detail::Detail;
        use crate::server::model::{KeptStation, PodcastShow, StationHistory, TopPlayed};
        let p = PlayerState::from_value(&serde_json::json!({ "status": "stopped", "queue": [], "index": 0 }));
        let station = serde_json::from_value::<KeptStation>(serde_json::json!({ "id": 4, "name": "Radio X" })).unwrap();
        let show = serde_json::from_value::<PodcastShow>(serde_json::json!({ "id": 2, "title": "A Show" })).unwrap();
        let cases = [
            (Route::Station(4), Detail::Station { station, schedule: vec![], history: StationHistory::default() }, "station-view"),
            (Route::Show(2), Detail::Show { show, episodes: vec![] }, "show-view"),
            (Route::Queue, Detail::Queue, "queue-view"),
            (Route::Top, Detail::Top(TopPlayed::default()), "top-played-view"),
            (Route::Starred, Detail::Starred(vec![]), "favourites-view"),
        ];
        for (route, d, id) in cases {
            assert_eq!(build(&route, d, 52.0, &p).testid(), id);
        }
    }

    #[test]
    fn each_face_asks_for_its_pictures() {
        use crate::cover::Face;
        let m = m();
        let px = m.spine_h.round() as u32;
        let art = face_jobs(&Face::Art { cover: "/api/art/cover/x/large.jpg?v=1".into(), spine_tex: Some(4), spine: None }, &m);
        assert_eq!(art.front.as_ref().map(|j| (j.path.as_str(), j.w, j.h)), Some(("/api/art/cover/x/large.jpg?v=1", px, px)));
        assert!(art.sleeve.is_none() && art.strip.is_none());
        let mo = face_jobs(&Face::Mosaic { covers: vec!["/a".into(), "/b".into()] }, &m);
        assert_eq!(mo.front.unwrap().path, "mosaic-cover:1\n/a\n/b");
        let strip = mo.strip.unwrap();
        assert_eq!((strip.path.as_str(), strip.w, strip.h), ("mosaic-strip:1\n/a\n/b", 46, px));
        let dr = face_jobs(&Face::Drawn { seed: "queue:".into(), title: "Play Queue".into() }, &m);
        assert!(dr.front.is_none() && dr.strip.is_none());
        let sleeve = dr.sleeve.unwrap();
        assert!(sleeve.path.starts_with("sleeve:") && sleeve.w == px);
        assert_ne!(sleeve.id, art.front.unwrap().id);
        assert_eq!(sleeve.id, face_jobs(&Face::Drawn { seed: "queue:".into(), title: "Play Queue".into() }, &m).sleeve.unwrap().id, "stable");
    }

    #[test]
    fn the_turn_starts_when_the_detail_and_its_cover_have_come() {
        let mut s = shell();
        assert_eq!(s.step(&m(), 800.0).phase, Phase::Waiting);
        s.set_view(Box::new(Fake { taps: Default::default(), button: Rect::default(), list: Rect::default() }), 900.0);
        assert_eq!(s.step(&m(), 950.0).phase, Phase::Waiting, "the cover is still decoding");
        s.cover_arrived(1000.0);
        assert_eq!(s.step(&m(), 1000.0).phase, Phase::Opening);
        // a cover that never comes holds the turn back by 500 ms at most (F1.2)
        let mut s = shell();
        s.set_view(Box::new(Fake { taps: Default::default(), button: Rect::default(), list: Rect::default() }), 100.0);
        assert_eq!(s.step(&m(), 599.0).phase, Phase::Waiting);
        assert_eq!(s.step(&m(), 600.0).phase, Phase::Opening);
    }

    #[test]
    fn a_tap_on_the_empty_area_over_another_spine_opens_it_after_the_close() {
        let (mut s, _) = opened();
        let pose = s.step(&m(), 3100.0);
        s.gesture(Gesture::Press { x: 40.0, y: 300.0 }, &m(), &pose, 3200.0, &nothing);
        let out = s.gesture(Gesture::Tap { x: 40.0, y: 300.0 }, &m(), &pose, 3200.0, &|_, _| Some((0, 2)));
        assert_eq!(out, Out::Nothing);
        assert_eq!(s.step(&m(), 3300.0).phase, Phase::Closing);
        s.step(&m(), 6200.0);
        assert_eq!(s.open.done(), Some(Next::OpenNext(0, 2)));
    }

    #[test]
    fn the_close_and_the_cover_close_it_and_a_panel_tap_is_the_views() {
        let (mut s, taps) = opened();
        draw(&mut s, 3100.0);
        let pose = s.step(&m(), 3100.0);
        let j = s.jewel().unwrap();
        let (x, _) = j.actions_content();
        let b = j.actions_top(100.0) + 10.0;
        assert_eq!(s.gesture(Gesture::Tap { x: x + 5.0, y: b }, &m(), &pose, 3150.0, &nothing), Out::Tap(ViewTap::Retry));
        assert_eq!(taps.get(), 1);
        let c = j.cover;
        assert_eq!(s.gesture(Gesture::Tap { x: c.x + 100.0, y: c.y + 100.0 }, &m(), &pose, 3200.0, &nothing), Out::Close, "the cover is a close target (F1.4)");
        let (mut s, _) = opened();
        draw(&mut s, 3100.0);
        let k = s.jewel().unwrap().close;
        assert_eq!(s.gesture(Gesture::Tap { x: k.x + 29.0, y: k.y + 29.0 }, &m(), &pose, 3200.0, &nothing), Out::Close);
        assert_eq!(s.step(&m(), 3300.0).phase, Phase::Closing);
    }

    #[test]
    fn a_horizontal_drag_slides_and_its_tap_is_swallowed() {
        // at 1920×1080 the open view runs past the screen's edge (the web wall's own rects), so
        // it slides; at 2560×720 it fits and does not
        let big = metrics(1920.0, 1080.0, 1.0, "auto");
        let mut s = Shell::new(Open::tap(0, 10, &big, 0.0, 0.0, false), Route::Album("h1:a".into()), Item::default());
        s.set_view(Box::new(Fake { taps: Default::default(), button: Rect::default(), list: Rect::default() }), 0.0);
        s.cover_arrived(0.0);
        s.step(&big, 0.0);
        let pose = s.step(&big, 3100.0);
        s.gesture(Gesture::Press { x: 1500.0, y: 1000.0 }, &big, &pose, 3100.0, &nothing);
        s.gesture(Gesture::DragH { dx: -8.0 }, &big, &pose, 3110.0, &nothing);
        assert_eq!(s.open.pan(), 0.0, "not before 10 px (SLIDE_START_PX)");
        s.gesture(Gesture::DragH { dx: -60.0 }, &big, &pose, 3120.0, &nothing);
        assert_eq!(s.open.pan(), -50.0, "the 50 px past the start");
        s.gesture(Gesture::DragH { dx: 200.0 }, &big, &pose, 3125.0, &nothing);
        assert_eq!(s.open.pan(), 0.0, "never right of where it opened");
        s.gesture(Gesture::EndH { vx: 0.0 }, &big, &pose, 3130.0, &nothing);
        assert_eq!(s.step(&big, 3140.0).phase, Phase::Open, "a slide is no tap: it stays open");
        let (mut s, _) = opened();
        let pose = s.step(&m(), 3100.0);
        s.gesture(Gesture::DragH { dx: -300.0 }, &m(), &pose, 3110.0, &nothing);
        assert_eq!(s.open.pan(), 0.0, "a view that fits the screen does not slide");
    }

    /// A view whose list fills the whole pane (a station's, a show's, the queue's: no head above it).
    struct PaneList;
    impl View for PaneList {
        fn testid(&self) -> &'static str {
            "queue-view"
        }
        fn draw(&mut self, _cx: &mut Ctx, _j: &Jewel, _rows_shown: bool, _list: &VList) {}
        fn list_h(&self) -> f32 {
            3000.0
        }
        fn list_rect(&self, j: &Jewel) -> Rect {
            pane_list(j)
        }
        fn hit(&self, _x: f32, _y: f32) -> Option<ViewTap> {
            None
        }
    }

    /// A view that knows its list's height only once drawn (a refetch's new Top 20 or Starred).
    struct Guessing(bool);
    impl View for Guessing {
        fn testid(&self) -> &'static str {
            "top-played-view"
        }
        fn draw(&mut self, _cx: &mut Ctx, _j: &Jewel, _rows_shown: bool, _list: &VList) {
            self.0 = true;
        }
        fn list_h(&self) -> f32 {
            if self.0 { 3000.0 } else { 100.0 }
        }
        fn hit(&self, _x: f32, _y: f32) -> Option<ViewTap> {
            None
        }
    }

    /// A view that notes the marquees' clock it is drawn with.
    struct Clock(Rc<Cell<Option<f64>>>);
    impl View for Clock {
        fn testid(&self) -> &'static str {
            "album-view"
        }
        fn draw(&mut self, cx: &mut Ctx, _j: &Jewel, _rows_shown: bool, _list: &VList) {
            self.0.set(cx.rows_since);
        }
        fn hit(&self, _x: f32, _y: f32) -> Option<ViewTap> {
            None
        }
    }

    /// The UK's clock in 2026 for the test: BST from 29 March to 25 October (01:00 UTC).
    #[derive(Clone, Copy, Debug)]
    struct Uk;
    impl chrono::TimeZone for Uk {
        type Offset = chrono::FixedOffset;
        fn from_offset(_: &chrono::FixedOffset) -> Uk {
            Uk
        }
        fn offset_from_local_date(&self, d: &chrono::NaiveDate) -> chrono::LocalResult<chrono::FixedOffset> {
            chrono::LocalResult::Single(self.offset_from_utc_date(d))
        }
        fn offset_from_local_datetime(&self, t: &chrono::NaiveDateTime) -> chrono::LocalResult<chrono::FixedOffset> {
            chrono::LocalResult::Single(self.offset_from_utc_datetime(t))
        }
        fn offset_from_utc_date(&self, d: &chrono::NaiveDate) -> chrono::FixedOffset {
            self.offset_from_utc_datetime(&d.and_hms_opt(12, 0, 0).unwrap())
        }
        fn offset_from_utc_datetime(&self, t: &chrono::NaiveDateTime) -> chrono::FixedOffset {
            let bst = chrono::NaiveDate::from_ymd_opt(2026, 3, 29).unwrap().and_hms_opt(1, 0, 0).unwrap()..chrono::NaiveDate::from_ymd_opt(2026, 10, 25).unwrap().and_hms_opt(1, 0, 0).unwrap();
            chrono::FixedOffset::east_opt(if bst.contains(t) { 3600 } else { 0 }).unwrap()
        }
    }

    #[test]
    fn an_instant_takes_the_offset_in_force_then() {
        // review D: today's offset was used for every instant, an hour out across a clock change
        let at = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap();
        assert_eq!(on_clock_in(at("2026-10-18T13:05:00Z"), &Uk).format("%H:%M %z").to_string(), "14:05 +0100", "summer");
        assert_eq!(on_clock_in(at("2026-12-01T13:05:00Z"), &Uk).format("%H:%M %z").to_string(), "13:05 +0000", "winter, though today is summer");
    }

    #[test]
    fn the_badge_is_shaped_once_as_it_fades_in() {
        // review D: its alpha was in its style, so every frame of the turn shaped it again
        let m = m();
        let mut scene = Scene::new([0.0; 4]);
        let mut text = Text::new(1.0);
        let cover = Rect { x: 100.0, y: 20.0, w: 600.0, h: 600.0 };
        let mut shaped = Vec::new();
        for a in [0.1, 0.4, 0.7, 1.0] {
            let mut cx = Ctx { scene: &mut scene, text: &mut text, gpu: None, m: &m, now_ms: 0.0, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None };
            draw_badge(&mut cx, cover, "3 queued", a);
            shaped.push(cx.text.shaped_count());
        }
        assert!(shaped.windows(2).all(|w| w[0] == w[1]), "no shaping after the first frame: {shaped:?}");
    }

    #[test]
    fn the_press_squash_goes_with_a_cancelled_touch_and_the_close() {
        // review D: it stuck after a touch cancel, and showed on buttons no tap could reach
        let (mut s, _) = opened();
        draw(&mut s, 3100.0);
        let pose = s.step(&m(), 3100.0);
        let j = s.jewel().unwrap();
        let (x, y) = (j.actions_content().0 + 5.0, j.actions_top(100.0) + 10.0);
        s.gesture(Gesture::Press { x, y }, &m(), &pose, 3110.0, &nothing);
        assert!(s.press().is_some());
        s.cancel_press();
        assert!(s.press().is_none(), "cancelled");
        s.gesture(Gesture::Press { x, y }, &m(), &pose, 3120.0, &nothing);
        s.escape(3130.0);
        s.step(&m(), 3140.0);
        assert!(s.press().is_none(), "closing: nothing can be pressed");
    }

    #[test]
    fn a_rebuilt_view_keeps_the_marquees_clock() {
        // review D: a refetch restarted every row's marquee from its start
        let seen = Rc::new(Cell::new(None));
        let mut s = shell();
        s.set_view(Box::new(Clock(seen.clone())), 0.0);
        s.cover_arrived(100.0);
        s.step(&m(), 100.0);
        draw(&mut s, 3100.0);
        let first = seen.get().expect("the rows showed");
        s.set_view(Box::new(Clock(seen.clone())), 5000.0);
        draw(&mut s, 5100.0);
        assert_eq!(seen.get(), Some(first), "the same clock for the new view");
    }

    #[test]
    fn a_rebuilt_view_keeps_the_lists_place_until_it_knows_its_height() {
        // review D: Top 20 and Starred jumped up on each refetch when scrolled near their end, as
        // the new view's first guess at its height clamped the scroll
        let mut s = shell();
        s.set_view(Box::new(Guessing(false)), 0.0);
        s.cover_arrived(100.0);
        s.step(&m(), 100.0);
        draw(&mut s, 3100.0);
        let pose = s.step(&m(), 3100.0);
        let l = s.jewel().unwrap().list;
        s.gesture(Gesture::Press { x: l.x + 50.0, y: l.y + 200.0 }, &m(), &pose, 3100.0, &nothing);
        s.gesture(Gesture::DragV { dy: -2000.0 }, &m(), &pose, 3120.0, &nothing);
        s.gesture(Gesture::EndV { dy: -2000.0, vy: 0.0 }, &m(), &pose, 3130.0, &nothing);
        let at = s.list().offset();
        assert!(at > 1500.0, "{at}");
        s.set_view(Box::new(Guessing(false)), 3200.0);
        s.step(&m(), 3216.0);
        assert_eq!(s.list().offset(), at, "not clamped to the guess");
        draw(&mut s, 3232.0);
        s.step(&m(), 3248.0);
        assert_eq!(s.list().offset(), at, "and still there once it knows");
    }

    #[test]
    fn a_list_that_fills_the_pane_scrolls_from_its_top_to_its_last_row() {
        // the builders of Task 10: a press in the pane's top 44 px did not scroll their lists
        let mut s = shell();
        s.set_view(Box::new(PaneList), 0.0);
        s.cover_arrived(100.0);
        s.step(&m(), 100.0);
        draw(&mut s, 3100.0);
        let pose = s.step(&m(), 3100.0);
        let p = s.jewel().unwrap().pane;
        s.gesture(Gesture::Press { x: p.x + 50.0, y: p.y + 20.0 }, &m(), &pose, 3100.0, &nothing);
        s.gesture(Gesture::DragV { dy: -150.0 }, &m(), &pose, 3120.0, &nothing);
        assert_eq!(s.list().offset(), 150.0, "a drag from the pane's top scrolls");
        s.gesture(Gesture::DragV { dy: -5000.0 }, &m(), &pose, 3140.0, &nothing);
        s.gesture(Gesture::EndV { dy: -5000.0, vy: 0.0 }, &m(), &pose, 3150.0, &nothing);
        s.step(&m(), 6000.0);
        assert_eq!(s.list().offset(), 3000.0 - p.h, "its last row rests at the pane's foot");
    }

    struct Badged(Option<String>);
    impl View for Badged {
        fn testid(&self) -> &'static str {
            "queue-view"
        }
        fn draw(&mut self, _cx: &mut Ctx, _j: &Jewel, _rows_shown: bool, _list: &VList) {}
        fn hit(&self, _x: f32, _y: f32) -> Option<ViewTap> {
            None
        }
        fn badge(&self) -> Option<String> {
            self.0.clone()
        }
    }

    #[test]
    fn the_cover_carries_the_views_badge() {
        // F9.3: the queue's "N queued" pill, 12 px in from the cover's bottom left
        let drawn = |badge: Option<String>| {
            let mut s = shell();
            s.set_view(Box::new(Badged(badge)), 0.0);
            s.cover_arrived(100.0);
            s.step(&m(), 100.0);
            let mut scene = Scene::new([0.0; 4]);
            scene.set_tracking(true);
            let mut text = Text::new(1.0);
            let pose = s.step(&m(), 3100.0);
            s.draw(&mut Ctx { scene: &mut scene, text: &mut text, gpu: None, m: &m(), now_ms: 3100.0, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None }, &pose, None);
            (scene.elements().iter().find(|e| e.testid == "cover-badge").cloned(), s.jewel().unwrap().cover)
        };
        let (b, c) = drawn(Some("3 queued".into()));
        let b = b.expect("the badge");
        assert_eq!(b.text, "3 queued");
        assert_eq!((b.rect.x, b.rect.bottom()), (c.x + 12.0, c.bottom() - 12.0));
        assert!((b.rect.h - (10.0 + 13.0 * 1.2)).abs() < 0.01, "5 px above and below a 13 px line");
        assert!(drawn(None).0.is_none(), "none when there is nothing to say");
    }

    #[test]
    fn a_shelf_refresh_reads_a_show_top_20_or_starred_again() {
        // F9.1, FA.2, FA.3: the web's refreshToken; an album, a playlist, a station, the queue do not
        let open = |route: Route| {
            let mut s = Shell::new(Open::tap(0, 10, &m(), 0.0, 0.0, false), route, Item::default());
            s.set_view(Box::new(PaneList), 0.0);
            s
        };
        for route in [Route::Show(2), Route::Top, Route::Starred] {
            assert_eq!(open(route.clone()).refetch_on_shelf_refresh(), Some(route));
        }
        for route in [Route::Album("h1:a".into()), Route::Playlist(1), Route::Station(4), Route::Queue] {
            assert_eq!(open(route).refetch_on_shelf_refresh(), None);
        }
        let mut s = open(Route::Top);
        s.escape(100.0);
        assert_eq!(s.refetch_on_shelf_refresh(), None, "not while it closes");
        let s = Shell::new(Open::tap(0, 10, &m(), 0.0, 0.0, false), Route::Top, Item::default());
        assert_eq!(s.refetch_on_shelf_refresh(), None, "its first fetch is still on its way");
    }

    #[test]
    fn a_vertical_drag_in_the_list_scrolls_it() {
        let (mut s, _) = opened();
        draw(&mut s, 3100.0);
        let pose = s.step(&m(), 3100.0);
        let l = s.jewel().unwrap().list;
        s.gesture(Gesture::Press { x: l.x + 50.0, y: l.y + 200.0 }, &m(), &pose, 3100.0, &nothing);
        s.gesture(Gesture::DragV { dy: -150.0 }, &m(), &pose, 3120.0, &nothing);
        assert_eq!(s.list().offset(), 150.0);
        s.gesture(Gesture::EndV { dy: -150.0, vy: -900.0 }, &m(), &pose, 3130.0, &nothing);
        let p = s.step(&m(), 3146.0);
        assert!(s.animating(&p), "it coasts");
        // a vertical drag outside the list moves nothing
        let (mut s, _) = opened();
        draw(&mut s, 3100.0);
        s.gesture(Gesture::Press { x: 40.0, y: 300.0 }, &m(), &pose, 3100.0, &nothing);
        s.gesture(Gesture::DragV { dy: -150.0 }, &m(), &pose, 3120.0, &nothing);
        assert_eq!(s.list().offset(), 0.0);
    }

    #[test]
    fn taps_while_closing_or_waiting_only_switch() {
        // review C: the web's .closing has pointer-events:none, and before the detail .gl-open is
        // empty: a tap there is a tap outside, whatever it lands over
        let (mut s, taps) = opened();
        draw(&mut s, 3100.0);
        let j = s.jewel().unwrap();
        s.escape(3200.0);
        let pose = s.step(&m(), 3300.0);
        let (bx, by) = (j.actions_content().0 + 5.0, j.actions_top(100.0) + 10.0);
        assert_eq!(s.gesture(Gesture::Tap { x: bx, y: by }, &m(), &pose, 3310.0, &|_, _| Some((0, 9))), Out::Nothing);
        assert_eq!(taps.get(), 0, "no button under a folding case");
        // right of where the view was: the spine there is picked
        assert_eq!(s.gesture(Gesture::Tap { x: j.view.right() + 30.0, y: by }, &m(), &pose, 3320.0, &|_, _| Some((0, 3))), Out::Nothing);
        s.step(&m(), 6200.0);
        assert_eq!(s.open.done(), Some(Next::OpenNext(0, 3)), "the switch is remembered");
        let mut s = shell();
        s.step(&m(), 0.0);
        let pose = s.step(&m(), 100.0);
        assert_eq!(s.gesture(Gesture::Tap { x: 400.0, y: 300.0 }, &m(), &pose, 100.0, &|_, _| Some((0, 5))), Out::Nothing);
        assert_eq!(s.open.done(), Some(Next::OpenNext(0, 5)), "waiting: the cover is not there to close");
    }

    #[test]
    fn taps_while_opening_go_to_what_is_drawn_there() {
        // review D: while the buttons slid out, a tap was tested where they would end up
        let open_at = |t: f64| {
            let (taps, mut s) = (Rc::new(Cell::new(0)), shell());
            s.set_view(Box::new(Fake { taps: taps.clone(), button: Rect::default(), list: Rect::default() }), 0.0);
            s.cover_arrived(100.0);
            s.step(&m(), 100.0);
            draw(&mut s, t);
            (s, taps)
        };
        let t = 100.0 + 1300.0 + 60.0; // the buttons part way out
        let (mut s, taps) = open_at(t);
        let pose = s.step(&m(), t);
        let j = s.jewel().unwrap();
        let dx = pose.actions.0;
        assert!(dx < -100.0, "{dx}");
        let by = j.actions_top(100.0) + 10.0;
        // where the button will be, but nothing of it is drawn yet: a tap outside
        assert_eq!(s.gesture(Gesture::Tap { x: j.actions.right() - 20.0, y: by }, &m(), &pose, t, &|_, _| Some((0, 12))), Out::Nothing);
        assert_eq!(taps.get(), 0);
        assert_eq!(s.step(&m(), t + 16.0).phase, Phase::Closing, "it closes, for the spine there");
        // where the button is drawn now
        let (mut s, taps) = open_at(t);
        let x = j.actions.x + 5.0;
        assert!(x - dx < j.actions_content().0 + j.actions_content().1, "the drawn button is there");
        assert_eq!(s.gesture(Gesture::Tap { x, y: by }, &m(), &pose, t, &nothing), Out::Tap(ViewTap::Retry));
        assert_eq!(taps.get(), 1);
    }

    #[test]
    fn a_second_tap_on_the_close_does_not_open_the_spine_riding_back_under_it() {
        // final review: the spines ride the panels back, so a double tap on ✕ landed on a spine
        // and opened it after the close
        let (mut s, _) = opened();
        draw(&mut s, 3100.0);
        let pose = s.step(&m(), 3100.0);
        let k = s.jewel().unwrap().close;
        let (x, y) = (k.x + 29.0, k.y + 29.0);
        assert_eq!(s.gesture(Gesture::Tap { x, y }, &m(), &pose, 3200.0, &nothing), Out::Close);
        let pose = s.step(&m(), 3260.0);
        assert_eq!(s.gesture(Gesture::Tap { x, y }, &m(), &pose, 3260.0, &|_, _| Some((0, 12))), Out::Nothing);
        s.step(&m(), 9000.0);
        assert!(matches!(s.open.done(), Some(Next::Closed { .. })), "closed, nothing remembered: {:?}", s.open.done());
    }

    #[test]
    fn a_tap_inside_the_view_but_off_its_panels_does_nothing() {
        // the web's .album-view is the screen's height: a tap in it is not a tap outside
        let (mut s, _) = opened();
        draw(&mut s, 3100.0);
        let pose = s.step(&m(), 3100.0);
        let p = s.jewel().unwrap().pane;
        assert_eq!(s.gesture(Gesture::Tap { x: p.x + 300.0, y: p.bottom() + 10.0 }, &m(), &pose, 3200.0, &nothing), Out::Nothing);
        assert_eq!(s.step(&m(), 3300.0).phase, Phase::Open);
    }

    #[test]
    fn the_tap_that_stops_a_coast_presses_nothing() {
        let (mut s, taps) = opened();
        draw(&mut s, 3100.0);
        let pose = s.step(&m(), 3100.0);
        let l = s.jewel().unwrap().list;
        s.gesture(Gesture::Press { x: l.x + 50.0, y: l.y + 200.0 }, &m(), &pose, 3100.0, &nothing);
        s.gesture(Gesture::DragV { dy: -150.0 }, &m(), &pose, 3110.0, &nothing);
        s.gesture(Gesture::EndV { dy: -150.0, vy: -4000.0 }, &m(), &pose, 3120.0, &nothing);
        s.step(&m(), 3140.0);
        let (bx, by) = (l.x + 5.0, l.y + 5.0);
        s.gesture(Gesture::Press { x: bx, y: by }, &m(), &pose, 3150.0, &nothing);
        assert_eq!(s.gesture(Gesture::Tap { x: bx, y: by }, &m(), &pose, 3160.0, &nothing), Out::Nothing);
        assert_eq!(taps.get(), 0);
    }

    #[test]
    fn the_shell_wakes_for_the_cover_cap_and_the_fallback() {
        // review C: neither timed wait drew a frame on a still wall
        let mut s = shell();
        assert_eq!(s.wake_at(), Some(1500.0));
        s.set_view(Box::new(Fake { taps: Default::default(), button: Rect::default(), list: Rect::default() }), 100.0);
        assert_eq!(s.wake_at(), Some(600.0), "the cover's 500 ms cap");
        s.cover_arrived(200.0);
        s.step(&m(), 200.0);
        assert_eq!(s.wake_at(), None, "turning: frames come anyway");
    }

    #[test]
    fn escape_closes_the_view() {
        let (mut s, _) = opened();
        s.escape(3200.0);
        assert_eq!(s.step(&m(), 3300.0).phase, Phase::Closing);
    }

    #[test]
    fn an_open_view_at_rest_asks_for_no_frames() {
        let (mut s, _) = opened();
        let p = s.step(&m(), 4000.0);
        assert!(!s.animating(&p));
        let mut s = shell();
        s.set_view(Box::new(Fake { taps: Default::default(), button: Rect::default(), list: Rect::default() }), 0.0);
        s.cover_arrived(0.0);
        s.step(&m(), 0.0);
        let p = s.step(&m(), 500.0);
        assert!(s.animating(&p), "turning");
    }

    #[test]
    fn a_failed_fetch_opens_with_the_error_and_a_retry() {
        // bug 9: the case opens with the spine's title, the error and ↻ Try again
        let mut s = shell();
        s.failed(0.0);
        assert_eq!(s.step(&m(), 0.0).phase, Phase::Opening, "a failure is ready at once");
        s.step(&m(), 3100.0);
        let mut scene = Scene::new([0.0; 4]);
        scene.set_tracking(true);
        let mut text = Text::new(1.0);
        let pose = s.step(&m(), 3100.0);
        s.draw(&mut Ctx { scene: &mut scene, text: &mut text, gpu: None, m: &m(), now_ms: 3100.0, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None }, &pose, None);
        let el = |id: &str| scene.elements().iter().find(|e| e.testid == id).cloned();
        assert_eq!(el("album-title").unwrap().text, "A");
        assert_eq!(el("view-error").unwrap().text, "Couldn't load this album.");
        let r = el("view-retry").unwrap().rect;
        assert_eq!(s.gesture(Gesture::Tap { x: r.x + 5.0, y: r.y + 5.0 }, &m(), &pose, 3200.0, &nothing), Out::Tap(ViewTap::Retry));
    }
}
