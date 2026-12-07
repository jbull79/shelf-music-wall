//! Rich search results (inventory §10, F10.3; web search/SearchResults.tsx, theme.css
//! .search-results): with `rich_search` on, a query shows the artists, albums and songs it
//! finds, fetched once typing has paused, as a full-screen panel under the chrome.

use crate::art::{job_id, Job};
use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::list::VList;
use crate::scene::{Element, Quad, Scene, Tex};
use crate::server::http::cover_path;
use crate::server::model::SearchAnswer;
use crate::text::{Rotate, Style, Text};
use crate::ui;

/// A query is fetched this long after the last key (SearchResults.tsx).
pub const DEBOUNCE_MS: f64 = 200.0;
/// The panel's padding: top, sides, bottom; a group's column is at most this wide.
const PAD_TOP: f32 = 110.0;
const PAD_X: f32 = 56.0;
const PAD_BOTTOM: f32 = 56.0;
const COLUMN: f32 = 780.0;
/// A group's heading (13 px, letter-spaced, uppercase, .5) and the space under it and the group.
const HEAD_SIZE: f32 = 13.0;
const HEAD_GAP: f32 = 10.0;
const GROUP_GAP: f32 = 32.0;
/// Rows: padded 8/10, the cover 48 px (radius 6) then 14 to the words.
const ROW_PAD_Y: f32 = 8.0;
const ROW_PAD_X: f32 = 10.0;
pub const COVER: f32 = 48.0;
const COVER_GAP: f32 = 14.0;
const TITLE_SIZE: f32 = 19.0;
const SUB_SIZE: f32 = 15.0;
/// Line heights (`normal`, as the text is laid out) and the 1 px between title and sub.
const LINE: f32 = 1.2;
pub const BG: [f32; 4] = [0x12 as f32 / 255.0, 0x12 as f32 / 255.0, 0x15 as f32 / 255.0, 1.0];

/// What a tap on a result asks for.
#[derive(Clone, Debug, PartialEq)]
pub enum Pick {
    Album(String),
    Song { album: String, track: String },
    Artist(String),
}

#[derive(Clone, Debug, PartialEq)]
pub enum RowKind {
    Head,
    Artist,
    Album,
    Song,
}

/// One line of the panel, in the panel's own coordinates (before its scroll).
#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub kind: RowKind,
    pub rect: Rect,
    pub title: String,
    pub sub: String,
    /// A small cover's path (albums and songs).
    pub cover: Option<String>,
    pub pick: Option<Pick>,
    pub key: String,
}

/// What the results panel searches the server for: the typed query in rich search, nothing in
/// classic, which filters the shelves in place (search.rs) and never asks the server.
pub fn query_for(rich: bool, typed: &str) -> &str {
    if rich { typed } else { "" }
}

#[derive(Clone, Debug, Default)]
pub struct Results {
    /// The query as typed.
    pub query: String,
    /// Counts every change of the query: an answer for an older one is dropped.
    seq: u64,
    /// When the fetch for the query is due, ms.
    fetch_at: Option<f64>,
    pub loading: bool,
    pub data: SearchAnswer,
    pub list: VList,
    /// A tap that stops the list's coast picks nothing (review C).
    pub guard: crate::list::TapGuard,
}

impl Results {
    /// The query changed: when its fetch is due (`now` + 200 ms), or None for a blank one, which
    /// clears what was found and fetches nothing.
    pub fn want(&mut self, query: &str, now: f64) -> Option<f64> {
        self.query = query.to_string();
        self.seq += 1; // whatever is on its way is for an older query now
        if query.trim().is_empty() {
            self.data = SearchAnswer::default();
            self.loading = false;
            self.fetch_at = None;
            self.list = VList::default();
            return None;
        }
        self.loading = true;
        self.fetch_at = Some(now + DEBOUNCE_MS);
        self.fetch_at
    }

    /// The fetch to make now, if its time has come: its seq and the trimmed query.
    pub fn due(&mut self, now: f64) -> Option<(u64, String)> {
        if self.fetch_at? > now {
            return None;
        }
        self.fetch_at = None;
        Some((self.seq, self.query.trim().to_string()))
    }

    /// When the next fetch is due, ms.
    pub fn due_at(&self) -> Option<f64> {
        self.fetch_at
    }

    /// An answer (None: the fetch failed, which reads as nothing found). Dropped when the query
    /// has moved on since it was asked.
    pub fn loaded(&mut self, seq: u64, answer: Option<SearchAnswer>) {
        if seq != self.seq || self.fetch_at.is_some() {
            return;
        }
        self.data = answer.unwrap_or_default();
        self.loading = false;
    }

    /// The panel shows while the query has more than space in it.
    pub fn shown(&self) -> bool {
        !self.query.trim().is_empty()
    }

    /// What the panel says when it lists nothing: None while it lists something.
    pub fn empty_text(&self) -> Option<String> {
        let d = &self.data;
        if !(d.albums.is_empty() && d.songs.is_empty() && d.artists.is_empty()) {
            return None;
        }
        Some(if self.loading { "Searching\u{2026}".to_string() } else { format!("Nothing matches \u{201c}{}\u{201d}.", self.query.trim()) })
    }
}

/// The rows for what was found, groups in the order Artists, Albums, Songs (an empty group is
/// left out), for a screen `m`.
pub fn layout(m: &Metrics, data: &SearchAnswer) -> Vec<Row> {
    let w = COLUMN.min(m.w - 2.0 * PAD_X).max(0.0);
    let text_h = TITLE_SIZE * LINE + 1.0 + SUB_SIZE * LINE;
    let mut rows = Vec::new();
    let mut y = PAD_TOP;
    let group = |rows: &mut Vec<Row>, y: &mut f32, name: &str, items: Vec<(RowKind, String, String, Option<String>, Pick, String)>| {
        if items.is_empty() {
            return;
        }
        let head_h = HEAD_SIZE * LINE;
        rows.push(Row { kind: RowKind::Head, rect: Rect { x: PAD_X, y: *y, w, h: head_h }, title: name.to_uppercase(), sub: String::new(), cover: None, pick: None, key: name.to_lowercase() });
        *y += head_h + HEAD_GAP;
        for (kind, title, sub, cover, pick, key) in items {
            let h = if cover.is_some() { COVER } else { text_h } + 2.0 * ROW_PAD_Y;
            rows.push(Row { kind, rect: Rect { x: PAD_X, y: *y, w, h }, title, sub, cover, pick: Some(pick), key });
            *y += h;
        }
        *y += GROUP_GAP;
    };
    let artists = data.artists.iter().map(|a| (RowKind::Artist, a.name.clone(), format!("{} album{}", a.album_count, if a.album_count == 1 { "" } else { "s" }), None, Pick::Artist(a.name.clone()), a.name.clone())).collect();
    group(&mut rows, &mut y, "Artists", artists);
    let albums = data.albums.iter().map(|a| (RowKind::Album, a.title.clone(), a.artist.clone(), Some(cover_path(&a.work_id, "small", a.art_hash.as_deref())), Pick::Album(a.work_id.clone()), a.work_id.clone())).collect();
    group(&mut rows, &mut y, "Albums", albums);
    let songs = data
        .songs
        .iter()
        .map(|s| (RowKind::Song, s.title.clone(), format!("{} \u{b7} {}", s.artist, s.album_title), Some(cover_path(&s.album_work_id, "small", s.album_art_hash.as_deref())), Pick::Song { album: s.album_work_id.clone(), track: s.work_id.clone() }, s.work_id.clone()))
        .collect();
    group(&mut rows, &mut y, "Songs", songs);
    rows
}

/// The panel's whole height for these rows.
pub fn content_h(rows: &[Row]) -> f32 {
    rows.last().map(|r| r.rect.bottom() + GROUP_GAP).unwrap_or(PAD_TOP) + PAD_BOTTOM
}

/// The result under (x, y) on screen, the panel scrolled `offset`.
pub fn hit(rows: &[Row], offset: f32, x: f32, y: f32) -> Option<Pick> {
    rows.iter().find(|r| r.pick.is_some() && r.rect.contains(x, y + offset)).and_then(|r| r.pick.clone())
}

/// The small covers the rows on screen want, at 48 px × scale.
pub fn pictures(m: &Metrics, rows: &[Row], offset: f32) -> Vec<Job> {
    let mut out: Vec<Job> = Vec::new();
    for r in rows.iter().filter(|r| r.rect.bottom() - offset > 0.0 && r.rect.y - offset < m.h) {
        if let Some(p) = &r.cover {
            let j = cover_job(p, m.scale);
            if !out.contains(&j) {
                out.push(j);
            }
        }
    }
    out
}

/// Draw the panel: its background, the empty line or the groups, scrolled by its list.
pub fn draw(scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, m: &Metrics, r: &Results, rows: &[Row], has: &dyn Fn(u64) -> bool) {
    let full = Rect { x: 0.0, y: 0.0, w: m.w, h: m.h };
    // opaque over the whole screen: with nothing drawn under it, the frame's clear colour does it
    // for free (a full-screen quad was most of the Pi's GPU time, stage 4 bench)
    if scene.quads().is_empty() {
        scene.clear = BG;
    } else {
        ui::fill(scene, full, 0.0, BG);
    }
    let track = scene.tracking();
    if track {
        scene.element(Element { testid: "search-results", key: String::new(), rect: full, text: String::new(), state: Default::default() });
    }
    let off = r.list.offset();
    if let Some(t) = r.empty_text() {
        let st = ui::style(20.0, 400, [1.0, 1.0, 1.0, 0.6]);
        let l = text.layout(&t, &st, None);
        let y = PAD_TOP - off;
        text.draw(scene, gpu.as_deref_mut(), &l, [PAD_X, y], Rotate::None, None);
        if track {
            scene.element(Element { testid: "search-empty", key: String::new(), rect: Rect { x: PAD_X, y, w: l.width, h: l.height }, text: t, state: Default::default() });
        }
    }
    let head = head_style();
    let title = ui::style(TITLE_SIZE, 600, ui::FG);
    let sub = ui::style(SUB_SIZE, 400, ui::DIM);
    let mut group: Option<(&'static str, Rect)> = None;
    let flush = |scene: &mut Scene, g: Option<(&'static str, Rect)>| {
        if let (true, Some((id, rect))) = (scene.tracking(), g) {
            scene.element(Element { testid: id, key: String::new(), rect, text: String::new(), state: Default::default() });
        }
    };
    // the shapes and covers as the rows go, every line of text after them, clipped by column:
    // a few draws, not a few a row
    let mut lines: Vec<(crate::text::Laid, [f32; 2], Option<Rect>)> = Vec::new();
    for row in rows {
        let y = row.rect.y - off;
        let on = y + row.rect.h > 0.0 && y < m.h;
        let rect = Rect { y, ..row.rect };
        if row.kind == RowKind::Head {
            flush(scene, group.take());
            let id = match row.key.as_str() {
                "artists" => "search-artists",
                "albums" => "search-albums",
                _ => "search-songs",
            };
            group = Some((id, rect));
            if on {
                lines.push((text.layout(&row.title, &head, None), [rect.x, y], None));
            }
            continue;
        }
        if let Some((_, g)) = group.as_mut() {
            g.h = rect.bottom() - g.y;
        }
        if !on {
            continue;
        }
        let mut tx = rect.x + ROW_PAD_X;
        if let Some(p) = &row.cover {
            let c = Rect { x: tx, y: y + ROW_PAD_Y, w: COVER, h: COVER };
            ui::fill(scene, c, 6.0, [1.0, 1.0, 1.0, 0.06]);
            let id = cover_job(p, m.scale).id;
            if has(id) {
                scene.push(Tex::Image(id), Quad::rounded(c, 6.0, [1.0; 4]));
            }
            tx += COVER + COVER_GAP;
        }
        let words = Rect { x: tx, y: 0.0, w: (rect.right() - ROW_PAD_X - tx).max(0.0), h: m.h };
        let lt = text.layout(&row.title, &title, None);
        let ls = text.layout(&row.sub, &sub, None);
        let top = y + (rect.h - (lt.height + 1.0 + ls.height)) / 2.0;
        let below = top + lt.height + 1.0;
        lines.push((lt, [tx, top], Some(words)));
        lines.push((ls, [tx, below], Some(words)));
        if track {
            let id = match row.kind {
                RowKind::Artist => "search-artist",
                RowKind::Album => "search-album",
                _ => "search-song",
            };
            scene.element(Element { testid: id, key: row.key.clone(), rect, text: row.title.clone(), state: Default::default() });
        }
    }
    flush(scene, group.take());
    for (l, at, clip) in lines {
        text.draw(scene, gpu.as_deref_mut(), &l, at, Rotate::None, clip);
    }
}

/// A group's heading: 13 px, letter-spaced .09 em, .5, bold (an h3's own weight).
fn head_style() -> Style {
    Style { letter_spacing_em: 0.09, ..ui::style(HEAD_SIZE, 700, [1.0, 1.0, 1.0, 0.5]) }
}

/// The picture job for a row's cover.
pub fn cover_job(path: &str, scale: f32) -> Job {
    let px = (COVER * scale).round() as u32;
    Job { id: job_id(&format!("{path}#search{px}")), path: path.to_string(), w: px, h: px }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;
    use crate::server::model::{SearchAlbum, SearchArtist, SearchSong};

    fn edge() -> Metrics {
        metrics(2560.0, 720.0, 1.0, "auto")
    }

    fn answer() -> SearchAnswer {
        SearchAnswer {
            artists: vec![SearchArtist { name: "Radiohead".into(), album_count: 2 }, SearchArtist { name: "Radio Birdman".into(), album_count: 1 }],
            albums: vec![SearchAlbum { work_id: "h1:a".into(), title: "In Rainbows".into(), artist: "Radiohead".into(), art_hash: Some("ab".into()), ..Default::default() }],
            songs: vec![SearchSong { work_id: "h1:t".into(), title: "Nude".into(), artist: "Radiohead".into(), album_work_id: "h1:a".into(), album_title: "In Rainbows".into(), album_art_hash: None }],
        }
    }

    #[test]
    fn a_blank_query_shows_nothing_and_fetches_nothing() {
        let mut r = Results::default();
        assert_eq!(r.want("  ", 0.0), None);
        assert!(!r.shown());
        assert_eq!(r.due(1000.0), None);
        // a blank query after a search clears what it found
        r.want("radio", 0.0);
        let (seq, q) = r.due(200.0).unwrap();
        assert_eq!(q, "radio");
        r.loaded(seq, Some(answer()));
        r.want("", 300.0);
        assert_eq!(r.data, SearchAnswer::default());
        assert!(!r.loading);
    }

    #[test]
    fn classic_search_asks_the_server_for_nothing() {
        // classic filters the shelves in place (search.rs); only rich search fetches /api/search
        let mut r = Results::default();
        assert_eq!(r.want(query_for(false, "radiohead"), 0.0), None);
        assert_eq!(r.due(1000.0), None);
        r.want(query_for(true, "radiohead"), 0.0);
        assert_eq!(r.due(1000.0).map(|(_, q)| q), Some("radiohead".to_string()));
    }

    #[test]
    fn typing_fast_fetches_once_and_a_stale_answer_is_dropped() {
        let mut r = Results::default();
        assert_eq!(r.want("r", 0.0), Some(200.0));
        assert_eq!(r.want("ra", 100.0), Some(300.0));
        assert_eq!(r.want("rad ", 150.0), Some(350.0));
        assert_eq!(r.due(299.0), None);
        let (seq, q) = r.due(350.0).expect("one fetch, 200 ms after the last key");
        assert_eq!(q, "rad", "trimmed");
        assert_eq!(r.due(400.0), None, "and only one");
        assert!(r.loading);
        // the query moves on before the answer comes: it is dropped
        r.want("radi", 360.0);
        r.loaded(seq, Some(answer()));
        assert_eq!(r.data, SearchAnswer::default());
        let (seq2, _) = r.due(560.0).unwrap();
        assert!(seq2 > seq);
        r.loaded(seq2, Some(answer()));
        assert_eq!(r.data, answer());
        assert!(!r.loading);
        // while the next is loading the last answer stays on screen
        r.want("radio", 600.0);
        assert!(r.loading && r.data == answer());
        assert_eq!(r.empty_text(), None);
    }

    #[test]
    fn groups_in_order_and_an_empty_group_is_hidden() {
        let m = edge();
        let rows = layout(&m, &answer());
        let heads: Vec<&str> = rows.iter().filter(|r| r.kind == RowKind::Head).map(|r| r.title.as_str()).collect();
        assert_eq!(heads, ["ARTISTS", "ALBUMS", "SONGS"]);
        assert_eq!(rows[0].rect.y, PAD_TOP);
        assert_eq!(rows[0].rect.x, PAD_X);
        let first = &rows[1];
        assert_eq!(first.kind, RowKind::Artist);
        assert_eq!(first.rect.w, COLUMN);
        assert_eq!(first.rect.y, PAD_TOP + HEAD_SIZE * LINE + HEAD_GAP);
        let album = rows.iter().find(|r| r.kind == RowKind::Album).unwrap();
        assert_eq!(album.rect.h, COVER + 2.0 * ROW_PAD_Y);
        assert_eq!(album.cover.as_deref(), Some("/api/art/cover/h1%3Aa/small.jpg?v=ab"));
        let song = rows.iter().find(|r| r.kind == RowKind::Song).unwrap();
        assert_eq!(song.sub, "Radiohead \u{b7} In Rainbows");
        assert_eq!(song.cover.as_deref(), Some("/api/art/cover/h1%3Aa/small.jpg?v=0"));
        // the gap between groups
        let albums_head = rows.iter().find(|r| r.title == "ALBUMS").unwrap();
        let last_artist = rows.iter().filter(|r| r.kind == RowKind::Artist).last().unwrap();
        assert_eq!(albums_head.rect.y, last_artist.rect.bottom() + GROUP_GAP);
        assert_eq!(content_h(&rows), rows.last().unwrap().rect.bottom() + GROUP_GAP + PAD_BOTTOM);
        // no songs: no Songs heading
        let mut a = answer();
        a.songs.clear();
        assert!(!layout(&m, &a).iter().any(|r| r.title == "SONGS"));
        // a narrow screen: the column fits inside the padding
        let ipad = metrics(1024.0, 768.0, 1.0, "auto");
        assert_eq!(layout(&ipad, &answer())[1].rect.w, (1024.0 - 2.0 * PAD_X).min(COLUMN));
    }

    #[test]
    fn artist_rows_say_their_album_count() {
        let rows = layout(&edge(), &answer());
        let subs: Vec<&str> = rows.iter().filter(|r| r.kind == RowKind::Artist).map(|r| r.sub.as_str()).collect();
        assert_eq!(subs, ["2 albums", "1 album"]);
        assert!(rows.iter().filter(|r| r.kind == RowKind::Artist).all(|r| r.cover.is_none()));
    }

    #[test]
    fn the_panel_is_a_few_draws() {
        // a clip a row split every row into draws of its own (the Pi's GPU felt it, stage 4)
        let m = edge();
        let mut a = answer();
        a.albums = (0..12).map(|i| SearchAlbum { work_id: format!("h1:{i}"), title: format!("Album {i}"), artist: "A".into(), ..Default::default() }).collect();
        let mut r = Results::default();
        r.want("x", 0.0);
        let (seq, _) = r.due(200.0).unwrap();
        r.loaded(seq, Some(a));
        let rows = layout(&m, &r.data);
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut Text::new(1.0), None, &m, &r, &rows, &|_| false);
        assert!(s.batches().len() <= 6, "{} batches", s.batches().len());
    }

    #[test]
    fn group_headings_are_bold() {
        // review C minor: the web's h3 is bold by default
        assert_eq!(head_style().weight, 700);
        assert_eq!(head_style().letter_spacing_em, 0.09);
    }

    #[test]
    fn nothing_matches_says_so() {
        let mut r = Results::default();
        r.want("zz top ", 0.0);
        assert_eq!(r.empty_text().as_deref(), Some("Searching\u{2026}"));
        let (seq, _) = r.due(200.0).unwrap();
        r.loaded(seq, Some(SearchAnswer::default()));
        assert_eq!(r.empty_text().as_deref(), Some("Nothing matches \u{201c}zz top\u{201d}."));
        // a failed fetch reads as nothing found
        r.want("abc", 300.0);
        let (seq, _) = r.due(500.0).unwrap();
        r.loaded(seq, None);
        assert_eq!(r.empty_text().as_deref(), Some("Nothing matches \u{201c}abc\u{201d}."));
    }

    #[test]
    fn a_tap_picks_the_album_song_or_artist() {
        let rows = layout(&edge(), &answer());
        let at = |k: RowKind| rows.iter().find(|r| r.kind == k).unwrap().rect;
        let c = |r: Rect| (r.x + 20.0, r.y + r.h / 2.0);
        let (x, y) = c(at(RowKind::Artist));
        assert_eq!(hit(&rows, 0.0, x, y), Some(Pick::Artist("Radiohead".into())));
        let (x, y) = c(at(RowKind::Album));
        assert_eq!(hit(&rows, 0.0, x, y), Some(Pick::Album("h1:a".into())));
        let (x, y) = c(at(RowKind::Song));
        assert_eq!(hit(&rows, 0.0, x, y), Some(Pick::Song { album: "h1:a".into(), track: "h1:t".into() }));
        // scrolled 30: the same row is 30 higher on screen
        assert_eq!(hit(&rows, 30.0, x, y - 30.0), Some(Pick::Song { album: "h1:a".into(), track: "h1:t".into() }));
        // a heading, the margin, past the column: nothing
        let (x, y) = c(rows[0].rect);
        assert_eq!(hit(&rows, 0.0, x, y), None);
        assert_eq!(hit(&rows, 0.0, 20.0, at(RowKind::Album).y + 10.0), None);
        assert_eq!(hit(&rows, 0.0, PAD_X + COLUMN + 5.0, at(RowKind::Album).y + 10.0), None);
    }

    #[test]
    fn only_the_covers_on_screen_are_wanted() {
        let m = edge();
        let mut a = answer();
        a.albums = (0..40).map(|i| SearchAlbum { work_id: format!("h1:{i}"), title: format!("A{i}"), ..Default::default() }).collect();
        let rows = layout(&m, &a);
        let near = pictures(&m, &rows, 0.0);
        assert!(!near.is_empty() && near.len() < 20, "{}", near.len());
        assert!(near.iter().all(|j| j.w == 48 && j.h == 48));
        let far = pictures(&m, &rows, 1500.0);
        assert!(far.iter().all(|j| !near.contains(j)));
    }

    #[test]
    fn the_panel_draws_its_rows_with_their_test_ids() {
        let m = edge();
        let mut r = Results::default();
        r.want("radio", 0.0);
        let (seq, _) = r.due(200.0).unwrap();
        r.loaded(seq, Some(answer()));
        let rows = layout(&m, &r.data);
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut Text::new(1.0), None, &m, &r, &rows, &|_| false);
        let ids: Vec<&str> = s.elements().iter().map(|e| e.testid).collect();
        for id in ["search-results", "search-artists", "search-albums", "search-songs", "search-artist", "search-album", "search-song"] {
            assert!(ids.contains(&id), "{id}");
        }
        assert_eq!(s.elements().iter().find(|e| e.testid == "search-album").unwrap().key, "h1:a");
        assert_eq!(s.elements().iter().find(|e| e.testid == "search-artist").unwrap().key, "Radiohead");
        assert!(!ids.contains(&"search-empty"));
        // the background covers the screen: with nothing under it, as the frame's clear colour
        // (a full-screen quad was most of the Pi's GPU time, stage 4 bench)
        assert_eq!(s.clear, BG);
        assert!(s.quads().iter().all(|q| q.size != [m.w, m.h]));
        let mut s = Scene::new([0.0; 4]);
        ui::fill(&mut s, Rect { x: 0.0, y: 0.0, w: 10.0, h: 10.0 }, 0.0, [1.0; 4]);
        draw(&mut s, &mut Text::new(1.0), None, &m, &r, &rows, &|_| false);
        assert_eq!(s.quads()[1].colour, BG, "over something: a quad");
    }
}
