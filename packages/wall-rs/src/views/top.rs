//! Top 20 Played (FA.2; the player inventory's F10): "N songs" and Play all, then a row for each
//! song — its rank, its title over its artist (" · playing"), "▶ N" plays in accent and its
//! length. A row plays its song unless the song is missing. Drawn from the queue's pieces, as
//! the web's view shares the queue's shape; Starred songs shares this one's row.

use super::queue::{draw_column_actions, draw_pane, one, white, Cell, Row, Rows};
use super::{pane_list, Ctx, View, ViewTap};
use crate::calls::Call;
use crate::format::mmss;
use crate::geom::Rect;
use crate::layout::Jewel;
use crate::list::VList;
use crate::server::model::{PlayerState, TopPlayed};
use crate::ui;
use serde_json::json;

/// `.top-track`'s font (17 px), and its rank's column: at least 1.5em of its 15 px, right-aligned.
pub(super) const TOP_SIZE: f32 = 17.0;
const RANK_W: f32 = 1.5 * 15.0;

/// "N songs" under the title.
pub(super) fn songs(n: usize) -> String {
    format!("{n} {}", if n == 1 { "song" } else { "songs" })
}

/// Play all (F10.2, F11.2): the first song replaces the queue and the rest fall in behind it, in
/// order — one group, so a failure stops the rest, as the web's awaits do. None with no songs.
/// Play a list's songs: the first played (saying it is the list's, `source`), the rest queued last.
pub(super) fn play_all<'a>(mut ids: impl Iterator<Item = &'a str>, source: &str) -> Option<ViewTap> {
    let first = ids.next()?;
    let mut calls = vec![Call::PlayFrom { work_id: first.to_string(), source: source.to_string() }];
    calls.extend(ids.map(|w| Call::Queue { work_id: w.to_string(), kind: "track".into(), at: "last".into() }));
    Some(ViewTap::Calls(crate::calls::CallTag::None, calls))
}

/// A song's length (`mmss`: a missing length reads 0:00, as the web's mmss of null).
pub(super) fn length(duration_s: Option<f64>) -> Cell {
    Cell::Text { s: mmss(duration_s.unwrap_or(0.0)), st: ui::style(TOP_SIZE, 400, white(0.5)), min_w: 0.0 }
}

pub struct TopView {
    top: TopPlayed,
    /// What the player is on (paused counts, F0.3): that row is marked.
    playing: Option<String>,
    rows: Rows,
    play_all: Rect,
    /// Clear list, and whether it has been tapped once (the next tap clears; any other lets it go).
    clear: Rect,
    clear_armed: std::cell::Cell<bool>,
}

/// A row for each song (F10.3): `.top-track` is a grid of auto 1fr auto auto.
fn top_rows(top: &TopPlayed, playing: Option<&str>) -> Vec<Row> {
    top.songs
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let on = playing == Some(s.work_id.as_str());
            Row {
                title: s.title.clone(),
                sub: format!("{}{}", s.artist, if on { " · playing" } else { "" }),
                current: on,
                missing: s.missing,
                cols: vec![
                    Some(Cell::Text { s: (i + 1).to_string(), st: ui::style(15.0, 400, white(0.4)), min_w: RANK_W }),
                    None,
                    Some(Cell::Text { s: format!("▶ {}", s.play_count), st: ui::style(15.0, 400, ui::ACCENT), min_w: 0.0 }),
                    Some(length(s.duration_s)),
                ],
                testid: "top-played-track",
                state: json!({ "workId": s.work_id, "playing": on, "missing": s.missing }),
            }
        })
        .collect()
}

impl TopView {
    /// `_row_h`: the Track rows setting, which `.top-track` does not follow.
    pub fn new(top: TopPlayed, _row_h: f32, player: &PlayerState) -> TopView {
        let playing = player.playing_work_id().map(str::to_string);
        TopView { rows: Rows::new(top_rows(&top, playing.as_deref()), TOP_SIZE), top, playing, play_all: Rect::default(), clear: Rect::default(), clear_armed: std::cell::Cell::new(false) }
    }
}

impl View for TopView {
    fn cover_play(&self) -> Option<Vec<Call>> {
        match play_all(self.top.songs.iter().map(|s| s.work_id.as_str()), "top20") {
            Some(ViewTap::Calls(_, calls)) => Some(calls),
            _ => None,
        }
    }
    fn cover_queue(&self) -> Option<Vec<Call>> {
        let calls: Vec<Call> = self.top.songs.iter().map(|s| Call::Queue { work_id: s.work_id.clone(), kind: "track".into(), at: "last".into() }).collect();
        (!calls.is_empty()).then_some(calls)
    }
    // its own play, not one of its songs played from its album (the player says where from)
    fn holds(&self, p: &PlayerState) -> bool {
        p.source() == Some("top20")
    }

    fn testid(&self) -> &'static str {
        "top-played-view"
    }

    fn list_h(&self) -> f32 {
        self.rows.list_h()
    }
    fn list_rect(&self, j: &Jewel) -> Rect {
        pane_list(j)
    }

    fn set_playing(&mut self, work_id: Option<&str>) {
        if self.playing.as_deref() != work_id {
            self.playing = work_id.map(str::to_string);
            self.rows.set(top_rows(&self.top, work_id));
        }
    }

    fn playing_span(&self) -> Option<(f32, f32)> {
        self.rows.current_span()
    }

    fn draw(&mut self, cx: &mut Ctx, j: &Jewel, rows_shown: bool, list: &VList) {
        cx.element("top-played-view", j.view, "");
        let n = self.top.songs.len();
        // Play all, and Clear list under it (the owner, 2026-10-27), asking once before it clears
        let clear = if self.clear_armed.get() { "Tap again to clear" } else { "Clear list" };
        let actions: Vec<(&str, &'static str)> = if n > 0 { vec![("Play all", "top-played-play-all"), (clear, "top-played-clear")] } else { vec![] };
        let rects = draw_column_actions(cx, j, "Top 20 Played", &songs(n), &actions);
        self.play_all = rects.first().copied().unwrap_or_default();
        self.clear = rects.get(1).copied().unwrap_or_default();
        draw_pane(cx, j, &mut self.rows, list, rows_shown, "top-played-list", ("Nothing has been played yet.", "top-played-empty"));
    }

    fn hit(&self, x: f32, y: f32) -> Option<ViewTap> {
        if self.clear.contains(x, y) {
            if self.clear_armed.replace(false) {
                return Some(ViewTap::Calls(crate::calls::CallTag::RefetchAndShelf(crate::detail::Route::Top), vec![Call::TopClear]));
            }
            self.clear_armed.set(true);
            return Some(ViewTap::Redraw);
        }
        // any other tap lets an asked clear go
        if self.clear_armed.replace(false) {
            return Some(self.hit_rest(x, y).unwrap_or(ViewTap::Redraw));
        }
        self.hit_rest(x, y)
    }
}

impl TopView {
    fn hit_rest(&self, x: f32, y: f32) -> Option<ViewTap> {
        if self.play_all.contains(x, y) {
            return play_all(self.top.songs.iter().map(|s| s.work_id.as_str()), "top20");
        }
        // the whole row plays its song, unless it is missing
        let (i, _) = self.rows.hit(x, y)?;
        let s = &self.top.songs[i];
        (!s.missing).then(|| one(Call::Play { work_id: s.work_id.clone(), mode: "track".into() }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::{Call, CallTag};
    use crate::geom::{metrics, Rect};
    use crate::layout::jewel;
    use crate::scene::{Element, Scene};
    use crate::text::{Style, Text};
    use crate::ui;
    use crate::views::{test_local, Layers};
    use serde_json::json;

    fn top() -> TopPlayed {
        serde_json::from_str(include_str!("../../tests/fixtures/top-played.json")).unwrap()
    }
    fn player(status: &str, work_id: &str) -> PlayerState {
        PlayerState::from_value(&json!({ "status": status, "index": 0, "queue": [{ "workId": work_id }], "current": { "workId": work_id } }))
    }
    fn stopped() -> PlayerState {
        PlayerState::from_value(&json!({ "status": "stopped", "index": 0, "queue": [], "current": null }))
    }
    /// Draw it fully open at 2560×720 (the album tests' hinge): the scene, and the text that says
    /// which lines were laid out.
    fn drawn(v: &mut TopView) -> (Scene, Text) {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let j = jewel(&m, 266.0);
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3000.0, press: None, track_fade: None, layers: Layers::REST, now_local: test_local(), rows_since: None }, &j, true, &VList::default());
        (s, t)
    }
    fn els<'a>(s: &'a Scene, id: &str) -> Vec<&'a Element> {
        s.elements().iter().filter(|e| e.testid == id).collect()
    }
    fn tap(v: &TopView, r: Rect) -> Option<ViewTap> {
        v.hit(r.x + r.w / 2.0, r.y + r.h / 2.0)
    }
    fn white(a: f32) -> [f32; 4] {
        [1.0, 1.0, 1.0, a]
    }
    fn count_style() -> Style {
        ui::style(16.0, 400, white(0.45))
    }

    #[test]
    fn clear_list_asks_once_then_starts_the_top_20_over() {
        // The owner 2026-10-27: Top 20 gets a Clear list; it counts again from then (nothing deleted)
        let mut v = TopView::new(top(), 64.0, &stopped());
        let (s, _) = drawn(&mut v);
        let clear = els(&s, "top-played-clear")[0].rect;
        assert_eq!(els(&s, "top-played-clear")[0].text, "Clear list");
        assert!(els(&s, "top-played-play-all")[0].rect.bottom() <= clear.y, "under Play all");
        assert_eq!(tap(&v, clear), Some(ViewTap::Redraw), "the first tap asks");
        let (s, _) = drawn(&mut v);
        assert_eq!(els(&s, "top-played-clear")[0].text, "Tap again to clear");
        assert_eq!(tap(&v, clear), Some(ViewTap::Calls(CallTag::RefetchAndShelf(crate::detail::Route::Top), vec![Call::TopClear])));
        let (s, _) = drawn(&mut v);
        assert_eq!(els(&s, "top-played-clear")[0].text, "Clear list", "and is put back");
    }

    #[test]
    fn a_tap_elsewhere_lets_an_asked_clear_go() {
        let mut v = TopView::new(top(), 64.0, &stopped());
        let (s, _) = drawn(&mut v);
        let clear = els(&s, "top-played-clear")[0].rect;
        tap(&v, clear);
        tap(&v, Rect { x: 5.0, y: 5.0, w: 1.0, h: 1.0 });
        let (s, _) = drawn(&mut v);
        assert_eq!(els(&s, "top-played-clear")[0].text, "Clear list");
    }

    #[test]
    fn nothing_played_has_nothing_to_clear() {
        let mut v = TopView::new(TopPlayed::default(), 64.0, &stopped());
        let (s, _) = drawn(&mut v);
        assert!(els(&s, "top-played-clear").is_empty());
    }

    #[test]
    fn top_20_play_all_plays_the_first_and_queues_the_rest_in_order() {
        // FA.2/F10.2: one group, run in order, so the queue fills in rank order and a failure stops
        // the rest (the web's awaits); missing songs are not skipped here (Starred's are)
        let mut t = top();
        t.songs[4].missing = true;
        let mut v = TopView::new(t.clone(), 64.0, &stopped());
        let (s, tx) = drawn(&mut v);
        assert_eq!(els(&s, "top-played-view").len(), 1);
        assert_eq!(els(&s, "album-title")[0].text, "Top 20 Played");
        assert!(tx.has_layout("20 songs", &count_style(), None));
        let all = els(&s, "top-played-play-all")[0];
        assert_eq!(all.text, "Play all");
        let Some(ViewTap::Calls(tag, calls)) = tap(&v, all.rect) else { panic!("Play all is a call group") };
        assert_eq!(tag, CallTag::None);
        // the first says it is the Top 20's play, so its cover shows ⏸ for it (2026-10-27)
        let mut want = vec![Call::PlayFrom { work_id: t.songs[0].work_id.clone(), source: "top20".into() }];
        want.extend(t.songs[1..].iter().map(|s| Call::Queue { work_id: s.work_id.clone(), kind: "track".into(), at: "last".into() }));
        assert_eq!(calls.len(), 20);
        assert_eq!(calls, want);
    }

    #[test]
    fn a_top_row_shows_rank_count_and_length_and_plays_unless_missing() {
        // F10.3: rank (15 px, .4), title over artist (" · playing"), "▶ N" in accent, m:ss; the row
        // plays its song; a missing one sits at .4 and is not clickable
        let mut t = top();
        t.songs[1].missing = true;
        let mut v = TopView::new(t.clone(), 64.0, &player("paused", &t.songs[0].work_id));
        let (s, tx) = drawn(&mut v);
        let rows = els(&s, "top-played-track");
        let titles: Vec<&str> = t.songs.iter().map(|s| s.title.as_str()).collect();
        assert!(rows.len() >= 8 && rows.len() < 20, "the rows on screen: {}", rows.len());
        assert_eq!(rows.iter().map(|e| e.text.as_str()).collect::<Vec<_>>(), titles[..rows.len()], "in rank order");
        assert_eq!(rows[0].text, "Train");
        assert_eq!((rows[0].state["workId"].as_str(), rows[0].state["playing"].clone(), rows[1].state["missing"].clone()), (Some(t.songs[0].work_id.as_str()), json!(true), json!(true)));
        let rank = ui::style(15.0, 400, white(0.4));
        assert!(tx.has_layout("1", &rank, None), "the ranks drawn (rows off screen are not shaped)");
        assert!(!tx.has_layout("20", &rank, None), "row 20 is below the pane");
        assert!(tx.has_layout("▶ 52", &ui::style(15.0, 400, ui::ACCENT), None));
        assert!(tx.has_layout("3:42", &ui::style(17.0, 400, white(0.5)), None), "222 s at 17 px");
        assert!(tx.has_layout("4 Non Blondes · playing", &ui::style(15.0, 400, white(0.55)), None), "paused still counts as playing (F0.3)");
        assert!(tx.has_layout("Train", &ui::style(17.0, 600, ui::ACCENT), None), "the current title in accent");
        assert!(tx.has_layout(&t.songs[1].title, &ui::style(17.0, 600, white(0.4)), None), "a missing row at .4");
        assert_eq!(tap(&v, rows[0].rect), Some(ViewTap::Calls(CallTag::None, vec![Call::Play { work_id: t.songs[0].work_id.clone(), mode: "track".into() }])));
        assert_eq!(tap(&v, rows[1].rect), None, "missing: not clickable");
        let r = rows[2].rect;
        assert_eq!(v.hit(r.right() - 2.0, r.y + 5.0), Some(ViewTap::Calls(CallTag::None, vec![Call::Play { work_id: t.songs[2].work_id.clone(), mode: "track".into() }])), "the whole row");
    }

    #[test]
    fn a_rebuilt_view_knows_its_height_before_it_is_drawn() {
        // a shelf refresh fetches the list again and builds the view anew (F10.1); the shell asks
        // its height before drawing it, and a 0 there would throw the scroll back to the top
        let mut v = TopView::new(top(), 64.0, &stopped());
        let pitch = 17.0 * 1.2 + 15.0 * 1.2 + 20.0 + 1.0;
        assert!((v.list_h() - 20.0 * pitch).abs() < 0.01, "{}", v.list_h());
        drawn(&mut v);
        assert!((v.list_h() - 20.0 * pitch).abs() < 0.01, "laid out: {}", v.list_h());
        v.set_playing(Some("h1:b153f0bde4aa5c68"));
        assert!((v.list_h() - 20.0 * pitch).abs() < 0.01, "and kept as its rows change: {}", v.list_h());
    }

    #[test]
    fn the_playing_rows_place_is_known_to_keep_it_on_screen() {
        let t = top();
        let mut v = TopView::new(t.clone(), 64.0, &stopped());
        drawn(&mut v);
        assert_eq!(v.playing_span(), None, "nothing playing");
        v.set_playing(Some(&t.songs[5].work_id));
        let (s, _) = drawn(&mut v);
        let list = els(&s, "top-played-list")[0].rect;
        let row = els(&s, "top-played-track")[5].rect;
        let (top, foot) = v.playing_span().expect("the playing row");
        assert!((top - (row.y - list.y)).abs() < 1.5, "{top} vs {}", row.y - list.y);
        assert!(foot > top && foot <= v.list_h());
    }

    #[test]
    fn the_playing_mark_follows_the_player() {
        let t = top();
        let mut v = TopView::new(t.clone(), 64.0, &stopped());
        let (s, _) = drawn(&mut v);
        assert!(els(&s, "top-played-track").iter().all(|e| e.state["playing"] == false));
        v.set_playing(Some(&t.songs[2].work_id));
        let (s, tx) = drawn(&mut v);
        assert_eq!(els(&s, "top-played-track")[2].state["playing"], true);
        assert!(tx.has_layout(&format!("{} · playing", t.songs[2].artist), &ui::style(15.0, 400, white(0.55)), None));
    }

    #[test]
    fn nothing_has_been_played_yet() {
        // F10.4: the empty note, no Play all
        let mut v = TopView::new(TopPlayed::default(), 64.0, &stopped());
        let (s, tx) = drawn(&mut v);
        assert_eq!(els(&s, "top-played-empty")[0].text, "Nothing has been played yet.");
        assert!(els(&s, "top-played-play-all").is_empty() && els(&s, "top-played-list").is_empty());
        assert!(tx.has_layout("0 songs", &count_style(), None));
        let mut one = top();
        one.songs.truncate(1);
        let mut v = TopView::new(one, 64.0, &stopped());
        let (s, tx) = drawn(&mut v);
        assert!(tx.has_layout("1 song", &count_style(), None));
        assert_eq!(els(&s, "top-played-list").len(), 1);
    }
}
