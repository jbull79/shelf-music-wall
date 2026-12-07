//! Starred songs (FA.3; the player inventory's F11): "N songs" and Play all, then a row for each
//! starred song — its title over "artist · album" (" · playing"), ✚ and its length. A row plays
//! its song and ✚ queues it last, neither for a missing song; Play all skips the missing ones.
//! The Top 20's row, as the web's view shares it.

use super::queue::{draw_column, draw_pane, one, Cell, Row, Rows};
use super::top::{length, play_all, songs, TOP_SIZE};
use super::{pane_list, Ctx, View, ViewTap};
use crate::calls::Call;
use crate::geom::Rect;
use crate::layout::Jewel;
use crate::list::VList;
use crate::server::model::{FavouriteSong, PlayerState};
use crate::ui;
use serde_json::json;

pub struct StarredView {
    songs: Vec<FavouriteSong>,
    /// What the player is on (paused counts, F0.3): that row is marked.
    playing: Option<String>,
    rows: Rows,
    play_all: Rect,
}

/// A row for each song (F11.3): the Top 20's grid (auto 1fr auto auto) with no rank, so its first
/// column is empty but keeps its gap; ✚ is a plain button in the third.
fn starred_rows(songs: &[FavouriteSong], playing: Option<&str>) -> Vec<Row> {
    songs
        .iter()
        .map(|s| {
            let on = playing == Some(s.work_id.as_str());
            let add = (!s.missing).then(|| one(Call::Queue { work_id: s.work_id.clone(), kind: "track".into(), at: "last".into() }));
            Row {
                title: s.title.clone(),
                sub: format!("{} · {}{}", s.artist, s.album_title, if on { " · playing" } else { "" }),
                current: on,
                missing: s.missing,
                cols: vec![
                    Some(Cell::Empty),
                    None,
                    Some(Cell::Plain { glyph: "✚", st: ui::style(15.0, 400, ui::ACCENT), testid: "favourites-add", tap: add }),
                    Some(length(s.duration_s)),
                ],
                testid: "favourites-track",
                state: json!({ "workId": s.work_id, "playing": on, "missing": s.missing }),
            }
        })
        .collect()
}

impl StarredView {
    /// `_row_h`: the Track rows setting, which `.top-track` does not follow.
    pub fn new(songs: Vec<FavouriteSong>, _row_h: f32, player: &PlayerState) -> StarredView {
        let playing = player.playing_work_id().map(str::to_string);
        StarredView { rows: Rows::new(starred_rows(&songs, playing.as_deref()), TOP_SIZE), songs, playing, play_all: Rect::default() }
    }

    fn playable(&self) -> impl Iterator<Item = &FavouriteSong> {
        self.songs.iter().filter(|s| !s.missing)
    }
}

impl View for StarredView {
    fn cover_play(&self) -> Option<Vec<Call>> {
        match super::top::play_all(self.playable().map(|s| s.work_id.as_str()), "favourites") {
            Some(ViewTap::Calls(_, calls)) => Some(calls),
            _ => None,
        }
    }
    fn cover_queue(&self) -> Option<Vec<Call>> {
        let calls: Vec<Call> = self.playable().map(|s| Call::Queue { work_id: s.work_id.clone(), kind: "track".into(), at: "last".into() }).collect();
        (!calls.is_empty()).then_some(calls)
    }
    // its own play, not one of its songs played from elsewhere (the player says where from)
    fn holds(&self, p: &PlayerState) -> bool {
        p.source() == Some("favourites")
    }

    fn testid(&self) -> &'static str {
        "favourites-view"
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
            self.rows.set(starred_rows(&self.songs, work_id));
        }
    }

    fn playing_span(&self) -> Option<(f32, f32)> {
        self.rows.current_span()
    }

    fn draw(&mut self, cx: &mut Ctx, j: &Jewel, rows_shown: bool, list: &VList) {
        cx.element("favourites-view", j.view, "");
        let action = self.playable().next().is_some().then_some(("Play all", "favourites-play-all"));
        self.play_all = draw_column(cx, j, "Starred songs", &songs(self.songs.len()), action);
        draw_pane(cx, j, &mut self.rows, list, rows_shown, "favourites-list", ("No starred songs yet. Star a song from its album to find it here.", "favourites-empty"));
    }

    fn hit(&self, x: f32, y: f32) -> Option<ViewTap> {
        if self.play_all.contains(x, y) {
            return play_all(self.playable().map(|s| s.work_id.as_str()), "favourites");
        }
        // ✚ queues it (and only that); the rest of the row plays it, unless it is missing
        match self.rows.hit(x, y)? {
            (_, Some(add)) => Some(add),
            (i, None) => {
                let s = &self.songs[i];
                (!s.missing).then(|| one(Call::Play { work_id: s.work_id.clone(), mode: "track".into() }))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::{Call, CallTag};
    use crate::geom::{metrics, Rect};
    use crate::layout::jewel;
    use crate::scene::{Element, Scene};
    use crate::server::model::FavouriteSongs;
    use crate::text::{Style, Text};
    use crate::ui;
    use crate::views::{test_local, Layers};
    use serde_json::json;

    fn songs() -> Vec<FavouriteSong> {
        serde_json::from_str::<FavouriteSongs>(include_str!("../../tests/fixtures/favourites.json")).unwrap().songs
    }
    fn stopped() -> PlayerState {
        PlayerState::from_value(&json!({ "status": "stopped", "index": 0, "queue": [], "current": null }))
    }
    /// Draw it fully open at 2560×720 (the album tests' hinge): the scene, and the text that says
    /// which lines were laid out.
    fn drawn(v: &mut StarredView) -> (Scene, Text) {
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
    fn tap(v: &StarredView, r: Rect) -> Option<ViewTap> {
        v.hit(r.x + r.w / 2.0, r.y + r.h / 2.0)
    }
    fn count_style() -> Style {
        ui::style(16.0, 400, [1.0, 1.0, 1.0, 0.45])
    }
    fn play(w: &str) -> Call {
        Call::Play { work_id: w.into(), mode: "track".into() }
    }
    fn last(w: &str) -> Call {
        Call::Queue { work_id: w.into(), kind: "track".into(), at: "last".into() }
    }

    #[test]
    fn starred_play_all_skips_missing_songs() {
        // FA.3/F11.2: the playable songs, the first played and the rest queued last, as one group
        let mut s = songs();
        s[0].missing = true;
        s[3].missing = true;
        let mut v = StarredView::new(s.clone(), 64.0, &stopped());
        let (sc, tx) = drawn(&mut v);
        assert_eq!(els(&sc, "favourites-view").len(), 1);
        assert_eq!(els(&sc, "album-title")[0].text, "Starred songs");
        assert!(tx.has_layout("12 songs", &count_style(), None), "every song counts, missing ones too");
        let all = els(&sc, "favourites-play-all")[0];
        assert_eq!(all.text, "Play all");
        let playable: Vec<&FavouriteSong> = s.iter().filter(|x| !x.missing).collect();
        // the first says it is Starred's play, so its cover shows ⏸ for it (2026-10-27)
        let mut want = vec![Call::PlayFrom { work_id: playable[0].work_id.clone(), source: "favourites".into() }];
        want.extend(playable[1..].iter().map(|x| last(&x.work_id)));
        assert_eq!(tap(&v, all.rect), Some(ViewTap::Calls(CallTag::None, want)));
        // nothing playable: no Play all
        let gone: Vec<FavouriteSong> = s.iter().cloned().map(|x| FavouriteSong { missing: true, ..x }).collect();
        let mut v = StarredView::new(gone, 64.0, &stopped());
        let (sc, _) = drawn(&mut v);
        assert!(els(&sc, "favourites-play-all").is_empty());
        let rows = els(&sc, "favourites-track");
        assert!(!rows.is_empty() && rows.iter().all(|e| e.state["missing"] == true), "still listed, greyed");
    }

    #[test]
    fn a_starred_row_plays_and_its_add_queues_it_last() {
        // F11.3: a row tap plays it; ✚ queues it last (and only that); a missing row does neither,
        // its ✚ disabled
        let mut s = songs();
        s[2].missing = true;
        let mut v = StarredView::new(s.clone(), 64.0, &PlayerState::from_value(&json!({ "status": "playing", "index": 0, "queue": [{ "workId": s[1].work_id }], "current": { "workId": s[1].work_id } })));
        let (sc, tx) = drawn(&mut v);
        let rows = els(&sc, "favourites-track");
        let adds = els(&sc, "favourites-add");
        assert!(rows.len() >= 3 && rows.len() == adds.len(), "a ✚ on every row on screen");
        assert_eq!(rows[0].text, "Waterloo");
        assert_eq!(tap(&v, rows[0].rect), Some(ViewTap::Calls(CallTag::None, vec![play(&s[0].work_id)])));
        assert_eq!(tap(&v, adds[0].rect), Some(ViewTap::Calls(CallTag::None, vec![last(&s[0].work_id)])));
        assert_eq!((adds[0].state["disabled"].clone(), adds[2].state["disabled"].clone()), (json!(false), json!(true)));
        assert_eq!(tap(&v, adds[2].rect), None);
        assert_eq!(tap(&v, rows[2].rect), None);
        assert_eq!(rows[2].state["missing"], true);
        assert_eq!(rows[1].state["playing"], true);
        let sub = ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.55]);
        assert!(tx.has_layout("ABBA · The Best Of", &sub, None), "artist · album");
        assert!(tx.has_layout("ABBA · The Best Of · playing", &sub, None));
        assert!(tx.has_layout("✚", &ui::style(15.0, 400, ui::ACCENT), None), "✚ in accent at 15 px");
        // the ✚ sits between the title and the length, the length at the row's end
        let r = rows[0].rect;
        assert!(adds[0].rect.x > r.x + r.w / 2.0 && adds[0].rect.right() < r.right() - 20.0);
    }

    #[test]
    fn the_playing_rows_place_is_known_to_keep_it_on_screen() {
        let t = songs();
        let k = 5; // one drawn: only the rows on screen are
        let mut v = StarredView::new(t.clone(), 64.0, &stopped());
        drawn(&mut v);
        assert_eq!(v.playing_span(), None, "nothing playing");
        v.set_playing(Some(&t[k].work_id));
        let (s, _) = drawn(&mut v);
        let list = els(&s, "favourites-list")[0].rect;
        let row = els(&s, "favourites-track")[k].rect;
        let (top, foot) = v.playing_span().expect("the playing row");
        assert!((top - (row.y - list.y)).abs() < 1.5, "{top} vs {}", row.y - list.y);
        assert!(foot > top && foot <= v.list_h());
    }

    #[test]
    fn no_starred_songs_yet() {
        // F11.4: the empty copy verbatim, no Play all
        let mut v = StarredView::new(vec![], 64.0, &stopped());
        let (sc, tx) = drawn(&mut v);
        assert_eq!(els(&sc, "favourites-empty")[0].text, "No starred songs yet. Star a song from its album to find it here.");
        assert!(els(&sc, "favourites-play-all").is_empty() && els(&sc, "favourites-list").is_empty());
        assert!(tx.has_layout("0 songs", &count_style(), None));
        let mut one = songs();
        one.truncate(1);
        let mut v = StarredView::new(one, 64.0, &stopped());
        let (sc, tx) = drawn(&mut v);
        assert!(tx.has_layout("1 song", &count_style(), None));
        assert_eq!(els(&sc, "favourites-list").len(), 1);
    }
}
