//! A playlist opened on the shelf (F3): its name, ▶ Play all, "N items · N min", and its rows —
//! each plays the list from there, stars (the real star, bug 6), adds, and is removed with −.

use crate::server::model::{PlayerState, PlaylistEntry};
use super::rows::{RowList, RowTap, TrackRow};
use super::{button, CoverNote, draw_title, title_lines, AddTarget, Ctx, View, ViewNews, ViewTap, BUTTON_H, ERROR, TITLE_H};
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

fn row_title(e: &PlaylistEntry) -> String {
    e.title.clone().unwrap_or_else(|| format!("Unavailable — {}", e.work_id))
}

fn count(n: usize, one: &str) -> String {
    if n == 1 { format!("1 {one}") } else { format!("{n} {one}s") }
}

/// What the player is on, as this list has it.
#[derive(Clone, Debug, PartialEq)]
struct Live {
    /// The entry, and the song in it if it is an album (none: the album is not known to hold it).
    item: usize,
    song: Option<usize>,
    title: String,
}

/// A list of songs, albums or both. An album's row opens in place: its songs come out under it,
/// each playing from there, one album out at a time. The one playing is out by itself, and the
/// next when the music reaches it (the owner, 2026-12-16: 20 albums were headed "Tracks", a tapped
/// album played who knows what, and skip moved nothing to be seen).
pub struct PlaylistView {
    d: PlaylistDetail,
    starred: HashSet<String>,
    rows: RowList,
    /// What each row is: an entry, or a song of it.
    at: Vec<(usize, Option<usize>)>,
    /// The album whose songs are out.
    open: Option<usize>,
    live: Option<Live>,
    /// While the player is on this very list: what the cover says.
    on: Option<CoverNote>,
    note: Option<String>,
    play_all: Rect,
}

impl PlaylistView {
    /// `starred`: the starred songs' work ids (their rows show the star).
    pub fn new(d: PlaylistDetail, starred: HashSet<String>, row_h: f32) -> PlaylistView {
        let mut v = PlaylistView { d, starred, rows: RowList::new(Vec::new(), row_h), at: Vec::new(), open: None, live: None, on: None, note: None, play_all: Rect::default() };
        v.lay_rows();
        v
    }

    /// The rows as they are now: every entry, and the open album's songs under it.
    fn lay_rows(&mut self) {
        let removable = self.d.auto.is_none();
        let (mut rows, mut at) = (Vec::new(), Vec::new());
        self.rows.live_at = None;
        for (i, e) in self.d.items.iter().enumerate() {
            let album = e.kind == "album";
            let open = self.open == Some(i);
            let live = self.live.as_ref().filter(|l| l.item == i);
            // the mark: the song's row, or its album's while its songs are put away
            if live.is_some_and(|l| !open || l.song.is_none()) {
                self.rows.live_at = Some(rows.len());
            }
            let sub = album.then(|| match live {
                Some(l) if !open => format!("Playing: {}", l.title),
                _ => [e.artist.clone(), (!e.songs.is_empty()).then(|| count(e.songs.len(), "song"))].into_iter().flatten().collect::<Vec<_>>().join(" · "),
            });
            rows.push(TrackRow {
                work_id: e.work_id.clone(),
                number: (e.position + 1).to_string(),
                title: row_title(e),
                duration_s: e.duration_s.unwrap_or(0.0),
                starred: (!album).then(|| self.starred.contains(&e.work_id)),
                missing: e.missing,
                removable,
                sub: sub.filter(|s| !s.is_empty()),
                group: album.then_some(open),
                inner: false,
            });
            at.push((i, None));
            if !open {
                continue;
            }
            for (k, s) in e.songs.iter().enumerate() {
                if live.is_some_and(|l| l.song == Some(k)) {
                    self.rows.live_at = Some(rows.len());
                }
                rows.push(TrackRow {
                    work_id: s.work_id.clone(),
                    number: (k + 1).to_string(),
                    title: s.title.clone(),
                    duration_s: s.duration_s.unwrap_or(0.0),
                    starred: Some(self.starred.contains(&s.work_id)),
                    inner: true,
                    ..TrackRow::default()
                });
                at.push((i, Some(k)));
            }
        }
        self.rows.rows = rows;
        self.at = at;
    }

    /// Where the player is in this list. Its own queue says which, where a song is listed twice;
    /// shuffled, or playing from elsewhere, the song's own entry, else the album it is from.
    fn find_live(&self, p: &PlayerState) -> Option<Live> {
        let id = p.playing_work_id()?;
        let live = |item, song| Some(Live { item, song, title: p.current_title().to_string() });
        if self.holds(p) {
            let all = self.d.items.iter().enumerate().flat_map(|(i, e)| {
                let n = if e.kind == "album" { e.songs.len() } else { usize::from(!e.missing) };
                (0..n).map(move |k| (i, (e.kind == "album").then_some(k)))
            });
            if let Some((i, k)) = all.into_iter().nth(p.index()) {
                let e = &self.d.items[i];
                if k.map_or(&e.work_id, |k| &e.songs[k].work_id) == id {
                    return live(i, k);
                }
            }
        }
        if let Some(i) = self.d.items.iter().position(|e| e.kind != "album" && e.work_id == id) {
            return live(i, None);
        }
        let album = p.current_album()?;
        let i = self.d.items.iter().position(|e| e.kind == "album" && e.work_id == album)?;
        live(i, self.d.items[i].songs.iter().position(|s| s.work_id == id))
    }

    /// What is in it: "20 albums · 246 songs", "12 songs", "3 songs · 2 albums".
    fn contents(&self) -> String {
        let albums = self.d.items.iter().filter(|e| e.kind == "album").count();
        let songs = self.d.items.len() - albums;
        let inside: usize = self.d.items.iter().map(|e| e.songs.len()).sum();
        match (songs, albums) {
            (n, 0) => count(n, "song"),
            (0, n) if inside > 0 => format!("{} · {}", count(n, "album"), count(inside, "song")),
            (0, n) => count(n, "album"),
            (s, a) => format!("{} · {}", count(s, "song"), count(a, "album")),
        }
    }

    /// The list's heading, scrolled `offset` down it: what its rows are ("Tracks" stood over 20
    /// albums: the owner, 2026-12-16), or the album whose songs these are once its own row is off the top.
    fn heading(&self, offset: f32) -> (String, String) {
        let top = (0..self.at.len()).find(|i| self.rows.span_at(*i).1 > offset);
        if let Some((i, Some(_))) = top.map(|r| self.at[r]) {
            let e = &self.d.items[i];
            return (row_title(e), count(e.songs.len(), "song"));
        }
        let albums = self.d.items.iter().filter(|e| e.kind == "album").count();
        let label = match (self.d.items.len() - albums, albums) {
            (_, 0) => "Songs",
            (0, _) => "Albums",
            _ => "Songs and albums",
        };
        (label.into(), self.d.items.len().to_string())
    }

    fn route(&self) -> Route {
        Route::Playlist(self.d.id)
    }

    fn row_tap(&self, row: usize, t: RowTap) -> ViewTap {
        let (i, k) = self.at[row];
        let e = &self.d.items[i];
        let song = k.map(|k| &e.songs[k]);
        let work_id = song.map_or(&e.work_id, |s| &s.work_id).clone();
        let id = self.d.id;
        match t {
            RowTap::Open => ViewTap::Toggle(i),
            RowTap::Play => ViewTap::Calls(CallTag::None, vec![Call::PlayPlaylist { id, start_at: Some(e.position), song: song.map(|s| s.work_id.clone()) }]),
            RowTap::Stop => ViewTap::Calls(CallTag::None, vec![Call::Stop]),
            RowTap::Star => ViewTap::Calls(CallTag::RefetchAndShelf(self.route()), vec![Call::Star { work_id, kind: "track".into(), starred: self.rows.rows[row].starred != Some(true) }]),
            RowTap::Add => match song {
                Some(s) => ViewTap::Add(AddTarget { work_id, kind: "track".into(), title: s.title.clone(), subtitle: format!("{} · {}", s.artist, row_title(e)), from_playlist_id: Some(id) }),
                None => ViewTap::Add(AddTarget {
                    work_id,
                    kind: e.kind.clone(),
                    title: e.title.clone().unwrap_or_else(|| e.work_id.clone()),
                    subtitle: e.artist.clone().unwrap_or_else(|| self.d.name.clone()),
                    from_playlist_id: Some(id),
                }),
            },
            RowTap::Remove => ViewTap::Calls(CallTag::PlaylistRemove(self.route()), vec![Call::RemoveFromPlaylist { id, position: e.position, work_id }]),
        }
    }
}

impl View for PlaylistView {
    fn cover_play(&self) -> Option<Vec<Call>> {
        self.d.items.iter().any(|e| !e.missing).then(|| vec![Call::PlayPlaylist { id: self.d.id, start_at: None, song: None }])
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
    fn playing_span(&self) -> Option<(f32, f32)> {
        let at = self.rows.live_at?;
        // an album just begun: its own row above its first song, to say what this is
        let top = if self.at[at].1 == Some(0) { at - 1 } else { at };
        Some((self.rows.span_at(top).0, self.rows.span_at(at).1))
    }
    fn set_player(&mut self, p: &PlayerState) -> ViewNews {
        let live = self.find_live(p);
        let on = live.as_ref().filter(|_| self.holds(p)).map(|l| {
            let kind = &self.d.items[l.item].kind;
            let of = self.d.items.iter().filter(|e| &e.kind == kind).count();
            let nth = self.d.items[..=l.item].iter().filter(|e| &e.kind == kind).count();
            CoverNote {
                head: format!("{} · {} {nth} of {of}", if p.status == "paused" { "Paused" } else { "Playing" }, if kind == "album" { "album" } else { "song" }),
                title: Some(l.title.clone()),
                from: [p.current_artist(), p.current_album_title()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · "),
                next: p.next_title().map(|t| format!("Next: {t}")),
            }
        });
        if live == self.live && on == self.on {
            return ViewNews::Same;
        }
        let was = self.live.as_ref().map(|l| l.item);
        if let Some(now) = live.as_ref().map(|l| l.item).filter(|now| Some(*now) != was) {
            // the music went on to another entry: its album comes out, unless someone has another
            // one open to look at
            if self.open.is_none() || self.open == was {
                self.open = Some(now).filter(|i| !self.d.items[*i].songs.is_empty());
            }
        }
        self.live = live;
        self.on = on;
        self.lay_rows();
        ViewNews::Redraw
    }
    fn toggle(&mut self, i: usize) -> Option<(f32, f32, f32)> {
        let songs = self.d.items.get(i)?.songs.len();
        if songs == 0 {
            return None; // an album that cannot be read: nothing to show, nothing to play
        }
        let row = |v: &PlaylistView| v.at.iter().position(|a| *a == (i, None)).unwrap_or(0);
        let was = self.rows.span_at(row(self)).0;
        self.open = if self.open == Some(i) { None } else { Some(i) };
        self.lay_rows();
        let now = row(self);
        let last = if self.open == Some(i) { now + songs } else { now };
        Some((was, self.rows.span_at(now).0, self.rows.span_at(last).1))
    }
    fn opened(&self) -> Option<Option<(u32, String)>> {
        Some(self.open.map(|i| (self.d.items[i].position, self.d.items[i].work_id.clone())))
    }
    fn keep_open(&mut self, was: Option<(u32, String)>) {
        // where it was, or (an entry above it removed) wherever it is now
        let same = |e: &PlaylistEntry, id: &str| e.work_id == id && !e.songs.is_empty();
        self.open = was.and_then(|(at, id)| {
            self.d.items.iter().position(|e| e.position == at && same(e, &id)).or_else(|| self.d.items.iter().position(|e| same(e, &id)))
        });
        self.lay_rows();
    }
    fn cover_note(&self) -> Option<CoverNote> {
        Some(self.on.clone().unwrap_or_else(|| CoverNote { head: self.contents(), ..CoverNote::default() }))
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
        let total: f64 = self.d.items.iter().filter_map(|e| e.duration_s).sum();
        let albums = self.d.items.iter().filter(|e| e.kind == "album").count();
        // the contents, then how long: on a line of its own where there are two counts
        let mut meta = vec![self.contents()];
        if total > 0.0 {
            if albums > 0 { meta.push(duration(total)) } else { meta[0] = format!("{} · {}", meta[0], duration(total)) }
        }
        let meta_h = META_LINE * meta.len() as f32;
        let note_h = if self.note.is_some() { 16.0 + 19.0 * 1.2 } else { 0.0 };
        let (x, w) = j.actions_content();
        let lines = title_lines(cx.text, &self.d.name, w);
        let th = TITLE_H * lines.len() as f32;
        let h = th + 16.0 + BUTTON_H + 18.0 + meta_h + note_h;
        let mut col = Col { x, y: j.actions_top(h), w };
        let t = col.take(th, 16.0);
        draw_title(cx, &lines, &self.d.name, t.x, t.y, t.w);
        self.play_all = col.take(BUTTON_H, 18.0);
        button(cx, self.play_all, "▶ Play all", None, true, "play-all", json!({}));
        let mr = col.take(meta_h, 0.0);
        for (i, l) in meta.iter().enumerate() {
            cx.line(l, &ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.5]), mr.x, mr.y + i as f32 * META_LINE + (META_LINE - 18.0) / 2.0);
        }
        cx.element("album-meta", mr, &meta.join(" · "));
        if let Some(note) = self.note.clone() {
            col.y += 16.0;
            let r = col.take(19.0 * 1.2, 0.0);
            cx.line(&note, &ui::style(19.0, 400, ERROR), r.x, r.y);
            cx.element("playlist-error", r, &note);
        }
        cx.end_part(aclip);
        let clip = cx.pane_part();
        let hs = crate::text::Style { letter_spacing_em: 0.13, uppercase: true, ..ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.4]) };
        let (label, right) = self.heading(list.offset());
        let rw = ui::width(cx.text, &right, &hs);
        let shown = ui::fit(cx.text, &label, &hs, j.head.w - rw - 24.0);
        cx.line(&shown, &hs, j.head.x + 4.0, j.head.y);
        cx.element("list-head", Rect { h: 18.0, ..j.head }, &label);
        cx.line(&right, &hs, j.head.right() - 4.0 - rw, j.head.y);
        ui::fill(cx.scene, Rect { x: j.head.x, y: j.head.bottom() - 1.0, w: j.head.w, h: 1.0 }, 0.0, [1.0, 1.0, 1.0, 0.13]);
        cx.element("track-list", j.list, "");
        self.rows.moving = false;
        if rows_shown {
            self.rows.draw(cx, j.list, list, None);
        }
        cx.end_part(clip);
    }

    fn hit(&self, x: f32, y: f32) -> Option<ViewTap> {
        if self.play_all.contains(x, y) {
            return Some(ViewTap::Calls(CallTag::None, vec![Call::PlayPlaylist { id: self.d.id, start_at: None, song: None }]));
        }
        self.rows.hit(x, y, None).map(|(i, t)| self.row_tap(i, t))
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
        PlaylistView::new(d, starred, 64.0)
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
        assert_eq!(tap(&v, els(&s, "play-all")[0].rect), Some(ViewTap::Calls(CallTag::None, vec![Call::PlayPlaylist { id: 1, start_at: None, song: None }])));
        let last = els(&s, "track-play")[3].rect;
        assert_eq!(tap(&v, last), Some(ViewTap::Calls(CallTag::None, vec![Call::PlayPlaylist { id: 1, start_at: Some(3), song: None }])), "the rest follows it");
        let meta = &els(&s, "album-meta")[0].text;
        assert!(meta.starts_with("3 songs · 1 album · "), "{meta}");
        assert_eq!(els(&s, "list-head")[0].text, "Songs and albums");
    }

    #[test]
    fn a_playlist_shelf_fills_itself_has_no_remove_buttons() {
        let mut d = detail();
        assert!(view(d.clone(), HashSet::new()).rows.rows.iter().all(|r| r.removable));
        d.auto = Some("sunday".into());
        assert!(view(d, HashSet::new()).rows.rows.iter().all(|r| !r.removable));
    }

    fn on(status: &str, work: &str, title: &str, album: &str) -> PlayerState {
        PlayerState::from_value(&json!({ "status": status, "current": { "workId": work, "title": title, "albumWorkId": album } }))
    }
    /// The rows marked as playing, as drawn: (work id, text).
    fn marked(v: &mut PlaylistView) -> Vec<(String, String)> {
        let s = drawn(v);
        els(&s, "track-row").iter().filter(|e| e.state["playing"] == true).map(|e| (e.state["workId"].as_str().unwrap().to_string(), e.text.clone())).collect()
    }
    fn titles(v: &PlaylistView) -> Vec<&str> {
        v.rows.rows.iter().map(|r| r.title.as_str()).collect()
    }
    /// Three albums of two songs each, "Both" on the first and the last (Sunday music's shape).
    fn albums() -> PlaylistDetail {
        let album = |at: u32, name: &str, songs: [&str; 2]| json!({
            "position": at, "workId": format!("h1:{name}"), "kind": "album", "title": name, "artist": "Band", "albumWorkId": format!("h1:{name}"),
            "trackCount": 2, "durationS": 400.0,
            "songs": songs.map(|t| json!({ "workId": format!("h1:{t}"), "title": t, "artist": "Band", "durationS": 200.0 })),
        });
        serde_json::from_value(json!({ "id": 3, "name": "Sunday music", "auto": "sunday", "items": [album(0, "A", ["A1", "Both"]), album(1, "B", ["B1", "B2"]), album(2, "C", ["C1", "Both"])] })).unwrap()
    }
    /// The player on Sunday music's song `index`.
    fn at(index: usize, status: &str) -> PlayerState {
        let q = [("A", "A1"), ("A", "Both"), ("B", "B1"), ("B", "B2"), ("C", "C1"), ("C", "Both")];
        let e = |(a, t): (&str, &str)| json!({ "workId": format!("h1:{t}"), "title": t, "artist": "Band", "album": a, "albumWorkId": format!("h1:{a}") });
        PlayerState::from_value(&json!({ "status": status, "source": "playlist:3", "index": index, "current": e(q[index]), "queue": q.map(e) }))
    }

    #[test]
    fn a_playlist_of_albums_says_albums() {
        // The owner, 2026-12-16: 20 albums under the heading "Tracks"
        let mut v = view(albums(), HashSet::new());
        let s = drawn(&mut v);
        assert_eq!(els(&s, "list-head")[0].text, "Albums");
        assert!(els(&s, "album-meta")[0].text.starts_with("3 albums · 6 songs"));
        assert_eq!(els(&s, "track-row")[0].state["sub"], "Band · 2 songs");
        assert_eq!(els(&s, "track-row")[0].state["open"], false);
    }

    #[test]
    fn scrolled_into_an_albums_songs_the_heading_names_it() {
        // its own row is off the top: "Albums" over a screen of songs is the first complaint again
        let mut v = view(albums(), HashSet::new());
        v.toggle(1).unwrap();
        let row = v.rows.span_at(1).0;
        assert_eq!(v.heading(0.0), ("Albums".to_string(), "3".to_string()));
        assert_eq!(v.heading(row).0, "Albums", "its own row shows");
        assert_eq!(v.heading(v.rows.span_at(2).0), ("B".to_string(), "2 songs".to_string()));
        assert_eq!(v.heading(v.rows.span_at(4).0).0, "Albums", "past it, at the next album");
    }

    #[test]
    fn tapping_an_album_opens_it_and_plays_nothing() {
        let mut v = view(albums(), HashSet::new());
        let s = drawn(&mut v);
        let (number, name) = (els(&s, "track-no"), els(&s, "track-play")[1].rect);
        assert_eq!(tap(&v, name), Some(ViewTap::Toggle(1)));
        if let Some(n) = number.get(1) {
            assert_eq!(tap(&v, n.rect), Some(ViewTap::Toggle(1)), "its number too");
        }
        v.toggle(1).unwrap();
        assert_eq!(titles(&v), ["A", "B", "B1", "B2", "C"]);
        v.toggle(0).unwrap();
        assert_eq!(titles(&v), ["A", "A1", "Both", "B", "C"], "one album out at a time");
        v.toggle(0).unwrap();
        assert_eq!(titles(&v), ["A", "B", "C"]);
    }

    #[test]
    fn a_tapped_song_is_the_song_asked_for() {
        // The owner, 2026-12-16: "I want that song I tapped to play"
        let mut v = view(albums(), HashSet::new());
        v.toggle(1).unwrap();
        let s = drawn(&mut v);
        assert_eq!(tap(&v, els(&s, "track-play")[3].rect), Some(ViewTap::Calls(CallTag::None, vec![Call::PlayPlaylist { id: 3, start_at: Some(1), song: Some("h1:B2".into()) }])));
    }

    #[test]
    fn a_song_in_an_album_stars_and_adds_itself_and_cannot_be_removed() {
        let mut d = albums();
        d.auto = None;
        let mut v = view(d, ["h1:B2".to_string()].into_iter().collect());
        v.toggle(1).unwrap();
        assert!(v.rows.rows[1].removable && !v.rows.rows[3].removable, "the album can go, not one song of it");
        assert_eq!(v.row_tap(3, RowTap::Star), ViewTap::Calls(CallTag::RefetchAndShelf(Route::Playlist(3)), vec![Call::Star { work_id: "h1:B2".into(), kind: "track".into(), starred: false }]));
        let ViewTap::Add(t) = v.row_tap(3, RowTap::Add) else { panic!() };
        assert_eq!((t.work_id.as_str(), t.kind.as_str()), ("h1:B2", "track"));
        let ViewTap::Calls(_, c) = v.row_tap(4, RowTap::Remove) else { panic!() };
        assert!(matches!(&c[0], Call::RemoveFromPlaylist { position: 2, .. }), "the third album, though it is the fifth row");
    }

    #[test]
    fn the_playing_album_is_open_and_skip_moves_the_mark() {
        let mut v = view(albums(), HashSet::new());
        v.set_player(&at(0, "playing"));
        assert_eq!(titles(&v), ["A", "A1", "Both", "B", "C"]);
        assert_eq!(marked(&mut v), vec![("h1:A1".to_string(), "A1".to_string())]);
        let was = v.playing_span().unwrap();
        assert_eq!(v.set_player(&at(1, "playing")), ViewNews::Redraw);
        assert_eq!(marked(&mut v), vec![("h1:Both".to_string(), "Both".to_string())]);
        assert!(v.playing_span().unwrap().0 > was.0);
        v.set_player(&at(2, "playing"));
        assert_eq!(titles(&v), ["A", "B", "B1", "B2", "C"], "the next album opens, the last shuts");
        assert_eq!(marked(&mut v).len(), 1);
        assert_eq!(v.set_player(&at(2, "playing")), ViewNews::Same);
    }

    #[test]
    fn an_albums_first_song_comes_on_screen_with_the_albums_own_row() {
        let mut v = view(albums(), HashSet::new());
        v.set_player(&at(2, "playing"));
        assert_eq!(v.playing_span(), Some((v.rows.span_at(1).0, v.rows.span_at(2).1)));
        v.set_player(&at(3, "playing"));
        assert_eq!(v.playing_span(), Some(v.rows.span_at(3)));
    }

    #[test]
    fn a_song_on_two_albums_is_marked_where_it_plays() {
        let mut v = view(albums(), HashSet::new());
        v.set_player(&at(5, "playing"));
        assert_eq!(titles(&v), ["A", "B", "C", "C1", "Both"], "C's, not A's");
        assert_eq!(v.rows.live_at, Some(4));
    }

    #[test]
    fn a_song_listed_itself_and_on_an_album_is_marked_where_it_plays() {
        // the player's own queue says which: "Both" is the first entry and the third song of all
        let mut d = albums();
        d.items.truncate(1);
        d.items[0].position = 1;
        d.items.insert(0, PlaylistEntry { work_id: "h1:Both".into(), kind: "track".into(), title: Some("Both".into()), ..PlaylistEntry::default() });
        let mut v = view(d, HashSet::new());
        let play = |i: usize| PlayerState::from_value(&json!({ "status": "playing", "source": "playlist:3", "index": i, "current": { "workId": "h1:Both", "title": "Both", "albumWorkId": "h1:A" } }));
        v.set_player(&play(0));
        assert_eq!(v.rows.live_at, Some(0));
        v.set_player(&play(2));
        assert_eq!(titles(&v), ["Both", "A", "A1", "Both"]);
        assert_eq!(v.rows.live_at, Some(3));
    }

    #[test]
    fn an_album_opened_to_look_at_stays_open_as_the_music_moves_on() {
        let mut v = view(albums(), HashSet::new());
        v.set_player(&at(1, "playing"));
        v.toggle(2).unwrap();
        v.set_player(&at(2, "playing"));
        assert_eq!(titles(&v), ["A", "B", "C", "C1", "Both"]);
        assert_eq!(marked(&mut v), vec![("h1:B".to_string(), "B".to_string())], "the shut album's own row is marked");
        assert_eq!(v.rows.rows[1].sub.as_deref(), Some("Playing: B1"));
    }

    #[test]
    fn the_playing_album_shut_by_hand_stays_shut_until_the_next() {
        let mut v = view(albums(), HashSet::new());
        v.set_player(&at(0, "playing"));
        v.toggle(0).unwrap();
        v.set_player(&at(1, "playing"));
        assert_eq!(titles(&v), ["A", "B", "C"]);
        assert_eq!(v.rows.live_at, Some(0));
        v.set_player(&at(2, "playing"));
        assert_eq!(titles(&v), ["A", "B", "B1", "B2", "C"]);
    }

    #[test]
    fn a_refetch_keeps_the_albums_as_they_were() {
        let mut v = view(albums(), HashSet::new());
        v.toggle(2).unwrap();
        let mut again = view(albums(), HashSet::new());
        again.set_player(&at(0, "playing"));
        again.keep_open(v.opened().unwrap());
        assert_eq!(titles(&again), ["A", "B", "C", "C1", "Both"]);
        assert_eq!(again.rows.live_at, Some(0));
        again.keep_open(None);
        assert_eq!(titles(&again), ["A", "B", "C"]);
    }

    #[test]
    fn an_album_that_cannot_be_read_does_not_open() {
        let mut d = albums();
        d.items[1].songs.clear();
        assert_eq!(view(d, HashSet::new()).toggle(1), None);
    }

    #[test]
    fn the_cover_says_what_is_on_and_what_is_next() {
        let mut v = view(albums(), HashSet::new());
        assert_eq!(v.cover_note(), Some(CoverNote { head: "3 albums · 6 songs".into(), ..CoverNote::default() }));
        v.set_player(&at(3, "playing"));
        assert_eq!(v.cover_note(), Some(CoverNote { head: "Playing · album 2 of 3".into(), title: Some("B2".into()), from: "Band · B".into(), next: Some("Next: C1".into()) }));
        v.set_player(&at(5, "paused"));
        let n = v.cover_note().unwrap();
        assert_eq!((n.head.as_str(), n.next), ("Paused · album 3 of 3", None), "the last song: nothing next");
        v.set_player(&on("playing", "h1:B2", "B2", "h1:B"));
        assert_eq!(v.cover_note().unwrap().title, None, "that song played from elsewhere: not this list's");
    }

    #[test]
    fn a_song_listed_itself_is_marked_rather_than_its_album() {
        let mut d = detail();
        let (song, album) = (d.items[0].work_id.clone(), d.items[2].work_id.clone());
        d.items[0].title = Some("And Winter Came".into());
        let mut v = view(d, HashSet::new());
        v.set_player(&on("playing", &song, "And Winter Came", &album));
        assert_eq!(marked(&mut v), vec![(song, "And Winter Came".to_string())]);
    }

    #[test]
    fn a_playlist_opened_mid_song_is_marked_at_once() {
        let d = crate::detail::Detail::Playlist { detail: albums(), starred: HashSet::new() };
        let v = crate::views::build(&Route::Playlist(3), d, 64.0, &at(3, "playing"));
        assert!(v.playing_span().is_some());
        assert_eq!(v.opened(), Some(Some((1, "h1:B".to_string()))));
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
