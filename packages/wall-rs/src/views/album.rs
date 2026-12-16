//! The album view (F2.1–F2.4): the actions column — title, ▶ Play all, ★ Play favourites, ✚ Add to…,
//! the album's star, ⊘ Remove from shelf, the meta — and the track pane with its rows.

use crate::server::model::PlayerState;
use super::rows::{RowList, RowTap, TrackRow};
use super::{button, draw_title, title_lines, AddTarget, Ctx, View, ViewTap, BUTTON_H, TITLE_H};
use crate::calls::{Call, CallTag};
use crate::detail::Route;
use crate::format::mmss;
use crate::geom::Rect;
use crate::layout::{Col, Jewel};
use crate::list::VList;
use crate::scene::Quad;
pub use crate::server::model::{AlbumDetail, TrackDetail};
use crate::ui;
use serde_json::json;

/// The actions column's spacing in gl-open (theme.css): the title 16 above the buttons, 12
/// between them, 18 above the meta (collapsed margins), whose 15 px lines are 1.75 apart.
const TITLE_GAP: f32 = 16.0;
const BUTTON_GAP: f32 = 12.0;
const META_GAP: f32 = 18.0;
const META_LINE: f32 = 15.0 * 1.75;
/// The bottom fade over the list (F2.3: 110 px).
const FADE_H: f32 = 110.0;

pub struct AlbumView {
    route: Route,
    d: AlbumDetail,
    rows: RowList,
    playing: Option<String>,
    /// What was drawn, for the taps.
    buttons: Vec<(Rect, ViewTap)>,
}

impl AlbumView {
    /// `row_h`: the Track rows setting's height; `playing`: what the player is on (None stopped).
    pub fn new(route: Route, d: AlbumDetail, row_h: f32, playing: Option<String>) -> AlbumView {
        let rows = d
            .tracks
            .iter()
            .map(|t| TrackRow {
                work_id: t.work_id.clone(),
                number: t.track.map(|n| n.to_string()).unwrap_or_default(),
                title: t.title.clone(),
                duration_s: t.duration_s,
                starred: Some(t.starred),
                missing: t.missing,
                removable: false,
                ..TrackRow::default()
            })
            .collect();
        let mut rows = RowList::new(rows, row_h);
        rows.heads = disc_heads(&d.tracks);
        AlbumView { route, d, rows, playing, buttons: Vec::new() }
    }

    fn work_id(&self) -> String {
        self.d.album.work_id.clone()
    }

    fn meta(&self) -> Vec<String> {
        let a = &self.d.album;
        let mut lines = vec![match a.year {
            Some(y) => format!("{} · {y}", a.album_artist),
            None => a.album_artist.clone(),
        }];
        lines.push(format!("{} tracks · {}", a.track_count, mmss(a.duration_s)));
        if a.missing {
            lines.push("Offline".into());
        }
        lines
    }

    fn row_tap(&self, i: usize, tap: RowTap) -> Option<ViewTap> {
        let t = &self.d.tracks[i];
        let refetch = CallTag::RefetchAndShelf(self.route.clone());
        Some(match tap {
            RowTap::Play => ViewTap::Calls(CallTag::None, vec![Call::Play { work_id: t.work_id.clone(), mode: "track".into() }]),
            RowTap::Stop => ViewTap::Calls(CallTag::None, vec![Call::Stop]),
            RowTap::Star => ViewTap::Calls(refetch, vec![Call::Star { work_id: t.work_id.clone(), kind: "track".into(), starred: !t.starred }]),
            RowTap::Add => ViewTap::Add(AddTarget {
                work_id: t.work_id.clone(),
                kind: "track".into(),
                title: t.title.clone(),
                subtitle: format!("{} · {} · {}", t.artist, self.d.album.title, mmss(t.duration_s)),
                from_playlist_id: None,
            }),
            RowTap::Remove | RowTap::Open => return None,
        })
    }
}

/// "Disc 1", "Disc 2" above where each disc starts, when the album has more than one.
pub fn disc_heads(tracks: &[TrackDetail]) -> Vec<(usize, String)> {
    let discs: std::collections::BTreeSet<u32> = tracks.iter().filter_map(|t| t.disc).collect();
    if discs.len() < 2 {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut last = None;
    for (i, t) in tracks.iter().enumerate() {
        if t.disc.is_some() && t.disc != last {
            out.push((i, format!("Disc {}", t.disc.unwrap())));
        }
        last = t.disc;
    }
    out
}

impl View for AlbumView {
    fn cover_play(&self) -> Option<Vec<Call>> {
        Some(vec![Call::Play { work_id: self.d.album.work_id.clone(), mode: "all".into() }])
    }
    fn cover_queue(&self) -> Option<Vec<Call>> {
        Some(vec![Call::Queue { work_id: self.d.album.work_id.clone(), kind: "album".into(), at: "last".into() }])
    }
    fn holds(&self, p: &PlayerState) -> bool {
        p.current_album().as_deref() == Some(self.d.album.work_id.as_str())
    }

    fn testid(&self) -> &'static str {
        "album-view"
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

    fn found(&mut self, work_id: &str) -> Option<f32> {
        self.rows.find(work_id)
    }

    fn animating(&self) -> bool {
        self.rows.moving
    }

    fn draw(&mut self, cx: &mut Ctx, j: &Jewel, rows_shown: bool, list: &VList) {
        let a = self.d.album.clone();
        cx.element_with("album-view", j.view, "", json!({ "workId": a.work_id }));
        let aclip = cx.actions_part();
        // the actions column, centred on its content
        let fav = self.d.starred_count > 0;
        let meta = self.meta();
        let n = if fav { 5.0 } else { 4.0 };
        let (x, w) = j.actions_content();
        let lines = title_lines(cx.text, &a.title, w);
        let th = TITLE_H * lines.len() as f32;
        let h = th + TITLE_GAP + n * BUTTON_H + (n - 1.0) * BUTTON_GAP + META_GAP + META_LINE * meta.len() as f32;
        let mut col = Col { x, y: j.actions_top(h), w };
        let t = col.take(th, TITLE_GAP);
        draw_title(cx, &lines, &a.title, t.x, t.y, t.w);
        self.buttons.clear();
        let id = self.work_id();
        let mut buttons: Vec<(&'static str, String, Option<String>, bool, serde_json::Value, ViewTap)> = vec![(
            "play-all",
            "▶ Play all".into(),
            None,
            true,
            json!({}),
            ViewTap::Calls(CallTag::None, vec![Call::Play { work_id: id.clone(), mode: "all".into() }]),
        )];
        if fav {
            buttons.push(("play-favourites", "★ Play favourites".into(), Some(self.d.starred_count.to_string()), false, json!({}), ViewTap::Calls(CallTag::None, vec![Call::Play { work_id: id.clone(), mode: "favourites".into() }])));
        }
        buttons.push((
            "album-add",
            "✚ Add to…".into(),
            Some("album".into()),
            false,
            json!({}),
            ViewTap::Add(AddTarget { work_id: id.clone(), kind: "album".into(), title: a.title.clone(), subtitle: format!("{} · {} tracks · {}", a.album_artist, a.track_count, mmss(a.duration_s)), from_playlist_id: None }),
        ));
        let starred = self.d.album_starred;
        buttons.push((
            "album-star",
            if starred { "★ Starred".into() } else { "☆ Star album".into() },
            None,
            false,
            json!({ "pressed": starred }),
            ViewTap::Calls(CallTag::RefetchAndShelf(self.route.clone()), vec![Call::Star { work_id: id.clone(), kind: "album".into(), starred: !starred }]),
        ));
        buttons.push(("album-hide", "⊘ Remove from shelf".into(), None, false, json!({}), ViewTap::Calls(CallTag::Hidden { work_id: id.clone(), title: a.title.clone() }, vec![Call::Hide { work_id: id, hidden: true }])));
        let last = buttons.len() - 1;
        for (k, (testid, label, count, pri, state, tap)) in buttons.into_iter().enumerate() {
            let r = col.take(BUTTON_H, if k == last { META_GAP } else { BUTTON_GAP });
            button(cx, r, &label, count.as_deref(), pri, testid, state);
            self.buttons.push((r, tap));
        }
        let mr = col.take(META_LINE * meta.len() as f32, 0.0);
        let ms = ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.5]);
        for (i, l) in meta.iter().enumerate() {
            cx.line(l, &ms, mr.x, mr.y + i as f32 * META_LINE + (META_LINE - 18.0) / 2.0);
        }
        cx.element("album-meta", mr, &meta.join("\n"));
        cx.end_part(aclip);
        // the track pane: its head, and the rows once the case has turned
        let clip = cx.pane_part();
        let hs = crate::text::Style { letter_spacing_em: 0.13, uppercase: true, ..ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.4]) };
        cx.line("Tracks", &hs, j.head.x + 4.0, j.head.y);
        let right = format!("{} · {}", self.d.tracks.len(), mmss(a.duration_s));
        let rw = ui::width(cx.text, &right, &hs);
        cx.line(&right, &hs, j.head.right() - 4.0 - rw, j.head.y);
        ui::fill(cx.scene, Rect { x: j.head.x, y: j.head.bottom() - 1.0, w: j.head.w, h: 1.0 }, 0.0, [1.0, 1.0, 1.0, 0.13]);
        cx.element("track-list", j.list, "");
        self.rows.moving = false;
        if rows_shown {
            self.rows.draw(cx, j.list, list, self.playing.as_deref());
            if list.more_below() {
                let f = Rect { x: j.fade.x, y: j.fade.y, w: j.fade.w, h: FADE_H };
                if let Some(tex) = cx.track_fade {
                    cx.scene.push(tex, Quad::rect(f, [1.0; 4]));
                }
                cx.element("track-fade", f, "");
            }
        }
        cx.end_part(clip);
    }

    fn hit(&self, x: f32, y: f32) -> Option<ViewTap> {
        if let Some((_, t)) = self.buttons.iter().find(|(r, _)| r.contains(x, y)) {
            return Some(t.clone());
        }
        self.rows.hit(x, y, self.playing.as_deref()).and_then(|(i, t)| self.row_tap(i, t))
    }
}

/// The bottom fade's picture: clear, to the wall's background by 88 % of the way down (F2.3).
pub fn fade_image() -> image::RgbaImage {
    image::RgbaImage::from_fn(1, 110, |_, y| {
        let t = (y as f32 + 0.5) / 110.0 / 0.88;
        image::Rgba([10, 10, 12, (t.min(1.0) * 255.0).round() as u8])
    })
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::views::Layers;
    use crate::geom::metrics;
    use crate::layout::jewel;
    use crate::scene::Scene;
    use crate::text::Text;

    #[test]
    fn a_multi_disc_album_has_a_heading_per_disc_and_one_disc_none() {
        let t = |disc: Option<u32>| TrackDetail { disc, ..TrackDetail::default() };
        assert_eq!(disc_heads(&[t(Some(1)), t(Some(1)), t(Some(2)), t(Some(2))]), vec![(0, "Disc 1".to_string()), (2, "Disc 2".to_string())]);
        assert!(disc_heads(&[t(Some(1)), t(Some(1))]).is_empty(), "one disc: no heading");
        assert!(disc_heads(&[t(None), t(None)]).is_empty());
        assert_eq!(disc_heads(&[t(None), t(Some(1)), t(Some(2))]), vec![(1, "Disc 1".to_string()), (2, "Disc 2".to_string())], "an untagged song stays under no heading");
    }

    fn detail() -> AlbumDetail {
        serde_json::from_str(include_str!("../../tests/fixtures/album.json")).unwrap()
    }
    fn view(d: AlbumDetail) -> AlbumView {
        AlbumView::new(Route::Album(d.album.work_id.clone()), d, 64.0, None)
    }
    /// Draw it fully open at 2560×720 with the hinge where the web wall's capture had it; the
    /// scene's elements by testid.
    fn drawn(v: &mut AlbumView, list: &VList, now: f64) -> Scene {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let j = jewel(&m, 266.0);
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: now, press: None, track_fade: None, layers: Layers::REST, now_local: crate::views::test_local(), rows_since: None }, &j, true, list);
        s
    }
    fn el<'a>(s: &'a Scene, id: &str) -> Vec<&'a crate::scene::Element> {
        s.elements().iter().filter(|e| e.testid == id).collect()
    }
    fn centre(r: Rect) -> (f32, f32) {
        (r.x + r.w / 2.0, r.y + r.h / 2.0)
    }

    #[test]
    fn a_found_song_is_centred_and_marked_then_fades() {
        let mut v = view(detail());
        let id = v.d.tracks[6].work_id.clone();
        let y = v.found(&id).expect("its row");
        assert_eq!(y, 6.0 * v.rows.pitch() + v.rows.row_h / 2.0);
        let mut list = VList::default();
        list.set_content(v.list_h(), 300.0);
        list.scroll_to_centre(y);
        assert!(list.offset() > 0.0);
        let green = |s: &Scene| s.quads().iter().filter(|q| q.colour[..3] == ui::ACCENT[..3] && q.size[1] == v_row_h()).map(|q| q.colour[3]).collect::<Vec<_>>();
        let s = drawn(&mut v, &list, 3000.0);
        assert_eq!(green(&s), vec![0.22], "marked as the rows show");
        let s = drawn(&mut v, &list, 3000.0 + 1800.0);
        let a = green(&s);
        assert!(a.len() == 1 && a[0] < 0.22 && a[0] > 0.0, "{a:?}");
        assert!(v.animating(), "frames while it fades");
        let s = drawn(&mut v, &list, 3000.0 + 2500.0);
        assert!(green(&s).is_empty());
        assert!(!v.animating());
        assert_eq!(v.found("h1:not-here"), None);
    }

    #[test]
    fn the_found_mark_keeps_the_open_rows_clock() {
        // review C minor: a refetch builds the view anew; its mark carries on fading from when
        // the open's rows first showed, rather than vanishing or starting over
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let j = jewel(&m, 266.0);
        let mut v = view(detail());
        let id = v.d.tracks[1].work_id.clone();
        v.found(&id);
        let mut s = Scene::new([0.0; 4]);
        let mut t = Text::new(1.0);
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3000.0, press: None, track_fade: None, layers: Layers::REST, now_local: crate::views::test_local(), rows_since: Some(1200.0) }, &j, true, &VList::default());
        let a: Vec<f32> = s.quads().iter().filter(|q| q.colour[..3] == ui::ACCENT[..3] && q.size[1] == v_row_h()).map(|q| q.colour[3]).collect();
        assert!(a.len() == 1 && a[0] < 0.22 && a[0] > 0.0, "1.8 s into the fade: {a:?}");
    }

    #[test]
    fn the_mark_goes_when_another_album_opens() {
        // a new open builds its view anew, with nothing found unless asked
        let mut v = view(detail());
        let s = drawn(&mut v, &VList::default(), 3000.0);
        assert!(!s.quads().iter().any(|q| q.colour[..3] == ui::ACCENT[..3] && q.size[1] == v_row_h()));
        assert_eq!(v.rows.found, None);
    }

    fn v_row_h() -> f32 {
        view(detail()).rows.row_h
    }

    #[test]
    fn an_album_lays_out_like_the_web_wall() {
        // the web wall's rects (2560×720): x and width from it; 44 px buttons 12 apart, the meta 18
        // below, all centred on the column (the Mac's fallback glyphs make some web buttons taller)
        let d: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/web-open-rects-2560x720.json")).unwrap();
        let n = |v: &serde_json::Value| v.as_f64().unwrap() as f32;
        let mut v = view(detail());
        let s = drawn(&mut v, &VList::default(), 3000.0);
        let title = el(&s, "album-title")[0].rect;
        assert_eq!((title.x, title.w), (n(&d["title"]["x"]), n(&d["title"]["w"])));
        let ids = ["play-all", "play-favourites", "album-add", "album-star", "album-hide"];
        let rects: Vec<Rect> = ids.iter().map(|id| el(&s, id)[0].rect).collect();
        assert!(rects.iter().all(|r| r.x == title.x && r.w == title.w && r.h == 44.0));
        assert!((rects[0].y - (title.bottom() + 16.0)).abs() < 0.5);
        assert!(rects.windows(2).all(|w| (w[1].y - w[0].bottom() - 12.0).abs() < 0.5));
        let meta = el(&s, "album-meta")[0].rect;
        assert!((meta.y - rects[4].bottom() - 18.0).abs() < 0.5 && (meta.h - 52.5).abs() < 0.5);
        let mid = (title.y + meta.bottom()) / 2.0;
        assert!((mid - 360.0).abs() < 0.5, "centred on the column: {mid}");
        assert_eq!(el(&s, "album-meta")[0].text, "ABBA · 1980\n9 tracks · 35:32");
        assert_eq!(el(&s, "album-view")[0].state["workId"], "h1:2dec047f1a2a65fb");
        assert_eq!(el(&s, "track-row").len(), 8, "the rows in the list (the ninth is wholly below it)");
        // how strongly each row is drawn, for the test port (Review B: "the last track is as
        // legible as the first" read a key nothing published)
        assert!(el(&s, "track-row").iter().all(|r| r.state["alpha"] == 1.0));
    }

    #[test]
    fn the_pane_is_drawn_in_its_own_layer_from_behind_the_actions() {
        // the track list slides on its own clock (it was drawn in the actions column's layer),
        // and shows only right of the actions column as it comes out from behind it
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let j = jewel(&m, 266.0);
        let mut v = view(detail());
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        let layers = Layers { actions: (-10.0, 1.0), pane: (-300.0, 0.5), actions_left: j.actions.x, pane_left: j.pane.x };
        let list = VList::default();
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3000.0, press: None, track_fade: None, layers, now_local: crate::views::test_local(), rows_since: None }, &j, true, &list);
        assert_eq!(el(&s, "track-list")[0].rect.x, j.list.x - 300.0);
        assert_eq!(el(&s, "album-title")[0].rect.x, j.actions_content().0 - 10.0);
        let first_row = el(&s, "track-row")[0].rect;
        assert_eq!(first_row.x, j.list.x - 300.0);
        // left of the pane only the actions column's own clip (at the case's edge) is used
        let stray: Vec<Rect> = s.batches().iter().filter_map(|b| b.clip).filter(|c| c.w > 0.0 && c.x < j.pane.x - 0.5 && c.x != j.actions.x).collect();
        assert!(stray.is_empty(), "nothing of the pane left of the actions column: {stray:?}");
    }

    #[test]
    fn the_buttons_come_out_from_behind_the_case() {
        // The owner, 2026-10-18: the buttons slide out of the case; nothing of them shows over the cover
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let j = jewel(&m, 266.0);
        let mut v = view(detail());
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        let layers = Layers { actions: (-200.0, 1.0), pane: (-1000.0, 1.0), actions_left: j.actions.x, pane_left: j.pane.x };
        let list = VList::default();
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3000.0, press: None, track_fade: None, layers, now_local: crate::views::test_local(), rows_since: None }, &j, false, &list);
        let clips: Vec<Option<Rect>> = s.batches().iter().map(|b| b.clip).collect();
        assert!(!clips.is_empty());
        assert!(clips.iter().all(|c| c.is_some_and(|c| c.x >= j.actions.x - 0.5)), "every part is cut at the case's edge: {clips:?}");
    }

    #[test]
    fn a_long_title_wraps_inside_the_column() {
        // The owner, 2026-10-18: "101 Running Songs Lap 2 CD3" ran into the track pane; the web's h2 wraps
        let mut d = detail();
        d.album.title = "101 Running Songs Lap 2 CD3 And Then Some More".into();
        let mut v = view(d);
        let s = drawn(&mut v, &VList::default(), 3000.0);
        let t = el(&s, "album-title")[0].rect;
        assert!(t.h >= 2.0 * TITLE_H - 0.5, "two lines or more: {}", t.h);
        assert!(t.right() <= el(&s, "play-all")[0].rect.right() + 0.5, "inside the column");
        assert!((el(&s, "play-all")[0].rect.y - (t.bottom() + 16.0)).abs() < 0.5, "the buttons below it");
    }

    #[test]
    fn a_row_title_never_shows_outside_the_list() {
        let mut d = detail();
        let t = d.tracks[0].clone();
        d.tracks = (0..40).map(|i| TrackDetail { work_id: format!("h1:t{i}"), track: Some(i + 1), title: format!("Song {i}"), ..t.clone() }).collect();
        let mut v = view(d);
        let mut list = VList::default();
        list.set_content(v.list_h(), 460.0);
        let s = drawn(&mut v, &list, 3000.0);
        let j = jewel(&metrics(2560.0, 720.0, 1.0, "auto"), 266.0);
        let clips: Vec<Rect> = s.batches().iter().filter_map(|b| b.clip).collect();
        assert!(clips.iter().all(|c| c.h == 0.0 || (c.y >= j.list.y - 0.5 && c.bottom() <= j.list.bottom() + 0.5)), "every clip inside the list (or empty): {clips:?}");
    }

    #[test]
    fn only_rows_in_the_list_are_drawn() {
        // review D: one row wholly below the list was drawn too, and a long title on it kept the
        // open view drawing at 30 fps for nothing
        let mut d = detail();
        let t = d.tracks[0].clone();
        d.tracks = (0..40).map(|i| TrackDetail { work_id: format!("h1:t{i}"), track: Some(i + 1), title: format!("Song {i}"), ..t.clone() }).collect();
        let j = jewel(&metrics(2560.0, 720.0, 1.0, "auto"), 266.0);
        for scrolled in [0.0, 37.0, 520.0] {
            let mut v = view(d.clone());
            let mut list = VList::default();
            list.set_content(v.list_h(), j.list.h);
            list.drag_start();
            list.drag(-scrolled);
            let s = drawn(&mut v, &list, 3000.0);
            let rows = el(&s, "track-row");
            assert!(rows.iter().all(|r| r.rect.y < j.list.bottom() && r.rect.bottom() > j.list.y), "scrolled {scrolled}: {:?}", rows.iter().map(|r| r.rect.y).collect::<Vec<_>>());
        }
    }

    #[test]
    fn play_favourites_shows_only_with_starred_tracks() {
        let mut d = detail();
        d.starred_count = 0;
        let mut v = view(d);
        assert!(el(&drawn(&mut v, &VList::default(), 3000.0), "play-favourites").is_empty());
        let mut v = view(detail());
        let s = drawn(&mut v, &VList::default(), 3000.0);
        let (x, y) = centre(el(&s, "play-favourites")[0].rect);
        assert_eq!(v.hit(x, y), Some(ViewTap::Calls(CallTag::None, vec![Call::Play { work_id: "h1:2dec047f1a2a65fb".into(), mode: "favourites".into() }])));
    }

    #[test]
    fn a_failed_star_leaves_the_star_as_it_was() {
        // Review Focus 3: the tap sends the call and changes nothing itself; only the refetched
        // detail can change the star (a failure leaves the server's answer as it was)
        let mut v = view(detail());
        let s = drawn(&mut v, &VList::default(), 3000.0);
        let star = el(&s, "album-star")[0];
        assert_eq!((star.text.as_str(), &star.state["pressed"]), ("☆ Star album", &serde_json::json!(false)));
        let (x, y) = centre(star.rect);
        let route = Route::Album("h1:2dec047f1a2a65fb".into());
        assert_eq!(v.hit(x, y), Some(ViewTap::Calls(CallTag::RefetchAndShelf(route), vec![Call::Star { work_id: "h1:2dec047f1a2a65fb".into(), kind: "album".into(), starred: true }])));
        let s = drawn(&mut v, &VList::default(), 3100.0);
        assert_eq!(el(&s, "album-star")[0].text, "☆ Star album", "not flipped by the tap");
    }

    #[test]
    fn rows_play_stop_star_and_add() {
        let mut v = view(detail());
        let s = drawn(&mut v, &VList::default(), 3000.0);
        let rows = el(&s, "track-row");
        let first = rows[0].state["workId"].as_str().unwrap().to_string();
        let play = el(&s, "track-play")[0].rect;
        assert_eq!(v.hit(centre(play).0, centre(play).1), Some(ViewTap::Calls(CallTag::None, vec![Call::Play { work_id: first.clone(), mode: "track".into() }])));
        v.set_playing(Some(&first));
        let s = drawn(&mut v, &VList::default(), 3000.0);
        assert_eq!(el(&s, "track-row")[0].state["playing"], true);
        assert_eq!(v.hit(centre(play).0, centre(play).1), Some(ViewTap::Calls(CallTag::None, vec![Call::Stop])));
        let add = el(&s, "track-add")[0].rect;
        let Some(ViewTap::Add(t)) = v.hit(centre(add).0, centre(add).1) else { panic!() };
        assert_eq!((t.kind.as_str(), t.subtitle.split(" · ").count()), ("track", 3), "artist · album · m:ss");
        let star = el(&s, "track-star")[0].rect;
        assert!(matches!(v.hit(centre(star).0, centre(star).1), Some(ViewTap::Calls(CallTag::RefetchAndShelf(_), c)) if matches!(&c[0], Call::Star { kind, .. } if kind == "track")));
    }

    #[test]
    fn removing_from_the_shelf_closes_and_offers_undo() {
        // the tag says: on success, the toast, a shelf refresh and the close (F2.2)
        let mut v = view(detail());
        let s = drawn(&mut v, &VList::default(), 3000.0);
        let (x, y) = centre(el(&s, "album-hide")[0].rect);
        assert_eq!(
            v.hit(x, y),
            Some(ViewTap::Calls(CallTag::Hidden { work_id: "h1:2dec047f1a2a65fb".into(), title: "The Best Of".into() }, vec![Call::Hide { work_id: "h1:2dec047f1a2a65fb".into(), hidden: true }]))
        );
    }

    #[test]
    fn a_long_album_scrolls_to_its_last_row_and_its_long_title_marquees() {
        // Review Focus 5: 120 tracks and a 300-character title
        let mut d = detail();
        let t = d.tracks[0].clone();
        d.tracks = (0..120).map(|i| TrackDetail { work_id: format!("h1:t{i}"), track: Some(i + 1), title: if i == 119 { "Long ".repeat(60) } else { format!("Song {i}") }, ..t.clone() }).collect();
        let mut v = view(d);
        assert_eq!(v.list_h(), 120.0 * 65.0);
        let mut list = VList::default();
        list.set_content(v.list_h(), 460.0);
        let s = drawn(&mut v, &list, 3000.0);
        assert!(!v.animating(), "the long title is off screen: still");
        assert!(el(&s, "track-fade").len() == 1, "more below");
        list.drag_start();
        list.drag(-100000.0);
        let s = drawn(&mut v, &list, 3000.0);
        let last = el(&s, "track-row").into_iter().find(|e| e.state["workId"] == "h1:t119").expect("the last row drawn");
        assert!(last.rect.bottom() <= 612.0 + 1.0, "inside the list: {:?}", last.rect);
        assert!(v.animating(), "its title marquees");
        assert!(el(&s, "track-fade").is_empty(), "nothing more below");
    }

    #[test]
    fn a_pressed_button_squashes_to_0_9() {
        let mut v = view(detail());
        let s = drawn(&mut v, &VList::default(), 3000.0);
        let r = el(&s, "play-all")[0].rect;
        let (x, y) = centre(r);
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let j = jewel(&m, 266.0);
        let mut s = Scene::new([0.0; 4]);
        let mut t = Text::new(1.0);
        v.draw(&mut Ctx { scene: &mut s, text: &mut t, gpu: None, m: &m, now_ms: 3200.0, press: Some((x, y, 3000.0)), track_fade: None, layers: Layers::REST, now_local: crate::views::test_local(), rows_since: None }, &j, true, &VList::default());
        let pill = s.quads().iter().find(|q| (q.corners[0][1] - (y - r.h * 0.45)).abs() < 0.5).expect("the squashed pill");
        assert!((pill.corners[1][0] - pill.corners[0][0] - r.w * 0.9).abs() < 0.5);
    }
}
