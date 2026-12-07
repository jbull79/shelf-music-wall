//! A playlist opened on the shelf (F3): its name, ▶ Play all, "N items · N min", and its rows —
//! each plays the list from there, stars (the real star, bug 6), adds, and is removed with −.

use crate::server::model::PlayerState;
use super::rows::{RowList, RowTap, TrackRow};
use super::{button, draw_title, title_lines, AddTarget, Ctx, View, ViewTap, BUTTON_H, ERROR, TITLE_H};
use crate::calls::{Call, CallTag};
use crate::detail::Route;
use crate::geom::Rect;
use crate::layout::{Col, Jewel};
use crate::list::VList;
use crate::server::http::HttpError;
pub use crate::server::model::PlaylistDetail;
use crate::ui;
use serde_json::json;
use std::collections::HashSet;

const META_LINE: f32 = 15.0 * 1.75;

/// "N min", or "Hh Mm" from an hour (PlaylistView.tsx duration).
pub fn duration(seconds: f64) -> String {
    let m = (seconds / 60.0).round() as u64;
    if m >= 60 { format!("{}h {}m", m / 60, m % 60) } else { format!("{m} min") }
}

/// What a failed − says (F3.3).
pub fn remove_note(e: &HttpError) -> &'static str {
    match e {
        HttpError::Status(409) => "That list changed elsewhere — reloaded it",
        _ => "Could not remove that item",
    }
}

pub struct PlaylistView {
    d: PlaylistDetail,
    rows: RowList,
    playing: Option<String>,
    note: Option<String>,
    play_all: Rect,
}

impl PlaylistView {
    /// `starred`: the starred songs' work ids (their rows show the star).
    pub fn new(d: PlaylistDetail, starred: HashSet<String>, row_h: f32, playing: Option<String>) -> PlaylistView {
        let removable = d.auto.is_none();
        let rows = d
            .items
            .iter()
            .map(|e| TrackRow {
                work_id: e.work_id.clone(),
                number: (e.position + 1).to_string(),
                title: e.title.clone().unwrap_or_else(|| format!("Unavailable — {}", e.work_id)),
                duration_s: e.duration_s.unwrap_or(0.0),
                starred: (e.kind == "track").then(|| starred.contains(&e.work_id)),
                missing: e.missing,
                removable,
            })
            .collect();
        PlaylistView { d, rows: RowList::new(rows, row_h), playing, note: None, play_all: Rect::default() }
    }

    fn route(&self) -> Route {
        Route::Playlist(self.d.id)
    }

    fn row_tap(&self, i: usize, t: RowTap) -> ViewTap {
        let e = &self.d.items[i];
        let id = self.d.id;
        match t {
            RowTap::Play => ViewTap::Calls(CallTag::None, vec![Call::PlayPlaylist { id, start_at: Some(e.position) }]),
            RowTap::Stop => ViewTap::Calls(CallTag::None, vec![Call::Stop]),
            RowTap::Star => ViewTap::Calls(CallTag::RefetchAndShelf(self.route()), vec![Call::Star { work_id: e.work_id.clone(), kind: "track".into(), starred: self.rows.rows[i].starred != Some(true) }]),
            RowTap::Add => ViewTap::Add(AddTarget {
                work_id: e.work_id.clone(),
                kind: e.kind.clone(),
                title: e.title.clone().unwrap_or_else(|| e.work_id.clone()),
                subtitle: e.artist.clone().unwrap_or_else(|| self.d.name.clone()),
                from_playlist_id: Some(id),
            }),
            RowTap::Remove => ViewTap::Calls(CallTag::PlaylistRemove(self.route()), vec![Call::RemoveFromPlaylist { id, position: e.position, work_id: e.work_id.clone() }]),
        }
    }
}

impl View for PlaylistView {
    fn cover_play(&self) -> Option<Vec<Call>> {
        self.d.items.iter().any(|e| !e.missing).then(|| vec![Call::PlayPlaylist { id: self.d.id, start_at: None }])
    }
    fn cover_queue(&self) -> Option<Vec<Call>> {
        let calls: Vec<Call> = self.d.items.iter().filter(|e| !e.missing).map(|e| Call::Queue { work_id: e.work_id.clone(), kind: e.kind.clone(), at: "last".into() }).collect();
        (!calls.is_empty()).then_some(calls)
    }
    fn holds(&self, p: &PlayerState) -> bool {
        // its own play: the player says where its queue came from
        p.source() == Some(format!("playlist:{}", self.d.id).as_str())
    }

    fn testid(&self) -> &'static str {
        "playlist-view"
    }
    fn list_h(&self) -> f32 {
        self.rows.height()
    }
    fn set_playing(&mut self, work_id: Option<&str>) {
        self.playing = work_id.map(str::to_string);
    }

    fn playing_span(&self) -> Option<(f32, f32)> {
        self.rows.span(self.playing.as_deref()?)
    }
    fn set_note(&mut self, note: Option<String>) {
        self.note = note;
    }
    fn animating(&self) -> bool {
        self.rows.moving
    }

    fn draw(&mut self, cx: &mut Ctx, j: &Jewel, rows_shown: bool, list: &VList) {
        cx.element_with("playlist-view", j.view, "", json!({ "playlistId": self.d.id }));
        let aclip = cx.actions_part();
        let n = self.d.items.len();
        let total: f64 = self.d.items.iter().filter_map(|e| e.duration_s).sum();
        let meta = format!("{}{}", if n == 1 { "1 item".to_string() } else { format!("{n} items") }, if total > 0.0 { format!(" · {}", duration(total)) } else { String::new() });
        let note_h = if self.note.is_some() { 16.0 + 19.0 * 1.2 } else { 0.0 };
        let (x, w) = j.actions_content();
        let lines = title_lines(cx.text, &self.d.name, w);
        let th = TITLE_H * lines.len() as f32;
        let h = th + 16.0 + BUTTON_H + 18.0 + META_LINE + note_h;
        let mut col = Col { x, y: j.actions_top(h), w };
        let t = col.take(th, 16.0);
        draw_title(cx, &lines, &self.d.name, t.x, t.y, t.w);
        self.play_all = col.take(BUTTON_H, 18.0);
        button(cx, self.play_all, "▶ Play all", None, true, "play-all", json!({}));
        let mr = col.take(META_LINE, 0.0);
        cx.line(&meta, &ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.5]), mr.x, mr.y + (META_LINE - 18.0) / 2.0);
        cx.element("album-meta", mr, &meta);
        if let Some(note) = self.note.clone() {
            col.y += 16.0;
            let r = col.take(19.0 * 1.2, 0.0);
            cx.line(&note, &ui::style(19.0, 400, ERROR), r.x, r.y);
            cx.element("playlist-error", r, &note);
        }
        cx.end_part(aclip);
        let clip = cx.pane_part();
        let hs = crate::text::Style { letter_spacing_em: 0.13, uppercase: true, ..ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.4]) };
        cx.line("Tracks", &hs, j.head.x + 4.0, j.head.y);
        let right = n.to_string();
        let rw = ui::width(cx.text, &right, &hs);
        cx.line(&right, &hs, j.head.right() - 4.0 - rw, j.head.y);
        ui::fill(cx.scene, Rect { x: j.head.x, y: j.head.bottom() - 1.0, w: j.head.w, h: 1.0 }, 0.0, [1.0, 1.0, 1.0, 0.13]);
        cx.element("track-list", j.list, "");
        self.rows.moving = false;
        if rows_shown {
            self.rows.draw(cx, j.list, list, self.playing.as_deref());
        }
        cx.end_part(clip);
    }

    fn hit(&self, x: f32, y: f32) -> Option<ViewTap> {
        if self.play_all.contains(x, y) {
            return Some(ViewTap::Calls(CallTag::None, vec![Call::PlayPlaylist { id: self.d.id, start_at: None }]));
        }
        self.rows.hit(x, y, self.playing.as_deref()).map(|(i, t)| self.row_tap(i, t))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::views::Layers;
    use crate::geom::metrics;
    use crate::layout::jewel;
    use crate::scene::Scene;
    use crate::server::http::HttpError;
    use crate::text::Text;
    use std::collections::HashSet;

    fn detail() -> PlaylistDetail {
        serde_json::from_str(include_str!("../../tests/fixtures/playlist.json")).unwrap()
    }
    fn view(d: PlaylistDetail, starred: HashSet<String>) -> PlaylistView {
        PlaylistView::new(d, starred, 64.0, None)
    }
    fn drawn(v: &mut PlaylistView) -> Scene {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let j = jewel(&m, 266.0);
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        let mut list = VList::default();
        list.set_content(v.list_h(), j.list.h);
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3000.0, press: None, track_fade: None, layers: Layers::REST, now_local: crate::views::test_local(), rows_since: None }, &j, true, &list);
        s
    }
    fn els<'a>(s: &'a Scene, id: &str) -> Vec<&'a crate::scene::Element> {
        s.elements().iter().filter(|e| e.testid == id).collect()
    }
    fn tap(v: &PlaylistView, r: Rect) -> Option<ViewTap> {
        v.hit(r.x + r.w / 2.0, r.y + r.h / 2.0)
    }

    #[test]
    fn a_playlist_row_plays_from_its_position() {
        let mut v = view(detail(), HashSet::new());
        let s = drawn(&mut v);
        assert_eq!(els(&s, "album-title")[0].text, "new play list");
        assert_eq!(els(&s, "playlist-view")[0].state["playlistId"], 1);
        assert_eq!(tap(&v, els(&s, "play-all")[0].rect), Some(ViewTap::Calls(CallTag::None, vec![Call::PlayPlaylist { id: 1, start_at: None }])));
        let third = els(&s, "track-play")[2].rect;
        assert_eq!(tap(&v, third), Some(ViewTap::Calls(CallTag::None, vec![Call::PlayPlaylist { id: 1, start_at: Some(2) }])), "the rest follows it");
        let meta = &els(&s, "album-meta")[0].text;
        assert!(meta.starts_with("4 items · "), "{meta}");
    }

    #[test]
    fn a_playlist_shelf_fills_itself_has_no_remove_buttons() {
        let mut d = detail();
        assert!(view(d.clone(), HashSet::new()).rows.rows.iter().all(|r| r.removable));
        d.auto = Some("sunday".into());
        assert!(view(d, HashSet::new()).rows.rows.iter().all(|r| !r.removable));
    }

    #[test]
    fn an_unresolved_entry_reads_unavailable() {
        let mut d = detail();
        d.items[1].title = None;
        d.items[1].duration_s = None;
        let mut v = view(d, HashSet::new());
        let s = drawn(&mut v);
        let row = els(&s, "track-row")[1];
        assert_eq!(row.text, format!("Unavailable — {}", row.state["workId"].as_str().unwrap()));
    }

    #[test]
    fn playlist_stars_show_and_toggle_the_real_state() {
        // bug 6: the web wall's rows always show unstarred and always send starred:true
        let d = detail();
        let on = d.items[0].work_id.clone();
        let mut v = view(d, [on.clone()].into_iter().collect());
        let s = drawn(&mut v);
        let stars = els(&s, "track-star");
        assert_eq!(stars.len(), 3, "the album entry has no star (ruling 4)");
        assert_eq!(stars[0].state["pressed"], true);
        assert_eq!(stars[1].state["pressed"], false);
        let Some(ViewTap::Calls(CallTag::RefetchAndShelf(_), c)) = tap(&v, stars[0].rect) else { panic!() };
        assert_eq!(c, vec![Call::Star { work_id: on, kind: "track".into(), starred: false }]);
    }

    #[test]
    fn removing_an_item_that_changed_elsewhere_says_so_and_reloads() {
        let mut v = view(detail(), HashSet::new());
        let s = drawn(&mut v);
        let rm = els(&s, "track-remove")[1].rect;
        let Some(ViewTap::Calls(CallTag::PlaylistRemove(_), c)) = tap(&v, rm) else { panic!() };
        assert!(matches!(&c[0], Call::RemoveFromPlaylist { id: 1, position: 1, .. }));
        assert_eq!(remove_note(&HttpError::Status(409)), "That list changed elsewhere — reloaded it");
        assert_eq!(remove_note(&HttpError::Status(500)), "Could not remove that item");
        v.set_note(Some(remove_note(&HttpError::Status(409)).into()));
        let s = drawn(&mut v);
        assert_eq!(els(&s, "playlist-error")[0].text, "That list changed elsewhere — reloaded it");
    }
}
