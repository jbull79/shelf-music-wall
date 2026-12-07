//! An artist's albums, from a results tap (inventory F10.4; web search/ArtistView.tsx,
//! theme.css .artist-view): a full-screen panel of large covers. Every album by the artist comes
//! from `/api/artist` (the owner, 2026-10-19), and the panel says when it is loading, finds nothing or
//! fails, and Escape closes it (bug 11, ruling 8).

use crate::art::{job_id, Job};
use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::list::VList;
use crate::scene::{Element, Quad, Scene, Tex};
use crate::server::http::cover_path;
use crate::server::model::SearchAlbum;
use crate::text::{Rotate, Text};
use crate::ui;

const PAD_TOP: f32 = 44.0;
const PAD_X: f32 = 56.0;
const H1: f32 = 34.0;
const H1_GAP: f32 = 28.0;
/// The grid: columns at least 160 wide sharing the width, 22 apart both ways.
const MIN_TILE: f32 = 160.0;
const GAP: f32 = 22.0;
const TITLE: f32 = 16.0;
const TITLE_GAP: f32 = 8.0;
const LINE: f32 = 1.2;
/// A tile is a button: Chromium's own padding, 1 px top and bottom, 6 px a side.
const TILE_PAD: [f32; 2] = [6.0, 1.0];
/// The ✕: 58 round at top 26, right 30.
const CLOSE: f32 = 58.0;

#[derive(Clone, Debug, PartialEq)]
pub enum State {
    Loading,
    Albums(Vec<SearchAlbum>),
    Failed,
}

#[derive(Clone, Debug)]
pub struct ArtistView {
    pub name: String,
    pub state: State,
    pub list: VList,
    /// A tap that stops the list's coast opens nothing (review C).
    pub guard: crate::list::TapGuard,
    /// Counts the fetches: an answer for an earlier one is dropped.
    pub seq: u64,
    /// The name and each album's title as wrapped for the screen (`measure`); before that, one
    /// line each.
    pub name_lines: Vec<String>,
    pub titles: Vec<Vec<String>>,
}

/// What a tap on the panel asks for.
#[derive(Clone, Debug, PartialEq)]
pub enum ArtistTap {
    Close,
    Retry,
    Open(String),
    /// On the panel, on nothing.
    Nothing,
}

impl ArtistView {
    pub fn new(name: &str) -> ArtistView {
        ArtistView::new_with(name, 1)
    }

    /// Its first fetch numbered `seq`, from a counter that rises across views, so an answer for
    /// an earlier view of the same artist is never taken (review C minor).
    pub fn new_with(name: &str, seq: u64) -> ArtistView {
        ArtistView { name: name.to_string(), state: State::Loading, list: VList::default(), guard: Default::default(), seq, name_lines: vec![name.to_string()], titles: Vec::new() }
    }

    /// Wrap the name and the titles for the screen `m`, as the web's h1 and tile titles wrap
    /// (review C minor), then size the list.
    pub fn measure(&mut self, m: &Metrics, text: &mut Text) {
        let lines = |text: &mut Text, s: &str, st: crate::text::Style, w: f32| -> Vec<String> {
            let l: Vec<String> = ui::wrap(text, &[(s, st)], w).into_iter().map(|l| l.into_iter().map(|(w, _, _)| w).collect::<Vec<_>>().join(" ")).collect();
            if l.is_empty() { vec![String::new()] } else { l }
        };
        self.name_lines = lines(text, &self.name, ui::style(H1, 700, ui::FG), name_w(m));
        let w = grid(m).1 - 2.0 * TILE_PAD[0];
        self.titles = match &self.state {
            State::Albums(al) => al.iter().map(|a| lines(text, &a.title, ui::style(TITLE, 600, ui::FG), w)).collect(),
            _ => Vec::new(),
        };
        self.relayout(m);
    }

    /// Each album's tile as laid out now (the row as tall as its tallest title).
    pub fn laid(&self, m: &Metrics) -> Vec<Rect> {
        let State::Albums(al) = &self.state else { return Vec::new() };
        let counts: Vec<usize> = (0..al.len()).map(|i| self.titles.get(i).map_or(1, |t| t.len().max(1))).collect();
        tiles_lined(m, &counts, self.name_lines.len())
    }

    /// Its list's height for the screen `m` (on its answer, and on a resize).
    pub fn relayout(&mut self, m: &Metrics) {
        let h = content_h(m, self);
        self.list.set_content(h, m.h);
    }

    /// The fetch's answer (None: it failed).
    pub fn loaded(&mut self, seq: u64, albums: Option<Vec<SearchAlbum>>) {
        if seq != self.seq {
            return;
        }
        self.state = match albums {
            Some(a) => State::Albums(a),
            None => State::Failed,
        };
    }

    /// Try again: loading, under a new seq.
    pub fn retry(&mut self) -> u64 {
        self.seq += 1 << 32; // above any other view's first fetch
        self.state = State::Loading;
        self.seq
    }

    /// What it says instead of a grid, if anything.
    pub fn message(&self) -> Option<String> {
        match &self.state {
            State::Loading => Some("Loading\u{2026}".into()),
            State::Albums(a) if a.is_empty() => Some(format!("No albums by \u{201c}{}\u{201d}.", self.name)),
            State::Albums(_) => None,
            State::Failed => Some("Couldn't load this artist.".into()),
        }
    }
}

/// The ✕'s box.
pub fn close_rect(m: &Metrics) -> Rect {
    Rect { x: m.w - 30.0 - CLOSE, y: 26.0, w: CLOSE, h: CLOSE }
}

/// The grid's columns and tile width for a screen.
pub fn grid(m: &Metrics) -> (usize, f32) {
    let inner = (m.w - 2.0 * PAD_X).max(MIN_TILE);
    let cols = (((inner + GAP) / (MIN_TILE + GAP)).floor() as usize).max(1);
    (cols, (inner - GAP * (cols - 1) as f32) / cols as f32)
}

/// Where the grid (or the message) starts: under the name, on `name_lines` lines.
fn grid_top(name_lines: usize) -> f32 {
    PAD_TOP + H1 * LINE * name_lines.max(1) as f32 + H1_GAP
}

/// The name's width: up to the ✕.
fn name_w(m: &Metrics) -> f32 {
    (close_rect(m).x - 16.0 - PAD_X).max(MIN_TILE)
}

/// The retry button, under the message.
fn retry_rect(name_lines: usize) -> Rect {
    Rect { x: PAD_X, y: grid_top(name_lines) + 20.0 * LINE + 16.0, w: 170.0, h: crate::views::BUTTON_H }
}

/// Each album's tile (the square cover and its title under it), in the panel's own coordinates.
pub fn tiles(m: &Metrics, albums: &[SearchAlbum]) -> Vec<Rect> {
    tiles_lined(m, &vec![1; albums.len()], 1)
}

/// The tiles for titles on `counts` lines each, under a name on `name_lines`: each row of the
/// grid as tall as its tallest tile (the web's grid stretches its rows).
fn tiles_lined(m: &Metrics, counts: &[usize], name_lines: usize) -> Vec<Rect> {
    let (cols, w) = grid(m);
    let mut out = Vec::with_capacity(counts.len());
    let mut y = grid_top(name_lines);
    for row in counts.chunks(cols) {
        let h = 2.0 * TILE_PAD[1] + (w - 2.0 * TILE_PAD[0]) + TITLE_GAP + TITLE * LINE * row.iter().copied().max().unwrap_or(1) as f32;
        for c in 0..row.len() {
            out.push(Rect { x: PAD_X + c as f32 * (w + GAP), y, w, h });
        }
        y += h + GAP;
    }
    out
}

/// The panel's whole height.
pub fn content_h(m: &Metrics, a: &ArtistView) -> f32 {
    match &a.state {
        State::Albums(al) if !al.is_empty() => a.laid(m).last().map_or(0.0, |t| t.bottom()) + PAD_TOP,
        _ => m.h,
    }
}

/// What a tap at (x, y) on screen asks for.
pub fn hit(m: &Metrics, a: &ArtistView, x: f32, y: f32) -> ArtistTap {
    if close_rect(m).contains(x, y) {
        return ArtistTap::Close;
    }
    let y = y + a.list.offset();
    match &a.state {
        State::Failed if retry_rect(a.name_lines.len()).contains(x, y) => ArtistTap::Retry,
        State::Albums(al) => a.laid(m).iter().zip(al).find(|(t, _)| t.contains(x, y)).map_or(ArtistTap::Nothing, |(_, a)| ArtistTap::Open(a.work_id.clone())),
        _ => ArtistTap::Nothing,
    }
}

/// The large covers on screen, at their tile's size.
pub fn pictures(m: &Metrics, a: &ArtistView) -> Vec<Job> {
    let State::Albums(al) = &a.state else { return Vec::new() };
    let off = a.list.offset();
    let px = ((grid(m).1 - 2.0 * TILE_PAD[0]) * m.scale).round() as u32;
    a.laid(m)
        .iter()
        .zip(al)
        .filter(|(t, _)| t.bottom() - off > 0.0 && t.y - off < m.h)
        .map(|(_, a)| cover_job(&cover_path(&a.work_id, "large", a.art_hash.as_deref()), px))
        .collect()
}

pub fn cover_job(path: &str, px: u32) -> Job {
    Job { id: job_id(&format!("{path}#artist{px}")), path: path.to_string(), w: px, h: px }
}

pub fn draw(scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, m: &Metrics, a: &ArtistView, has: &dyn Fn(u64) -> bool) {
    let full = Rect { x: 0.0, y: 0.0, w: m.w, h: m.h };
    if scene.quads().is_empty() {
        scene.clear = crate::overlays::search_results::BG;
    } else {
        ui::fill(scene, full, 0.0, crate::overlays::search_results::BG);
    }
    let track = scene.tracking();
    if track {
        scene.element(Element { testid: "artist-view", key: a.name.clone(), rect: full, text: a.name.clone(), state: Default::default() });
    }
    let off = a.list.offset();
    let name_clip = Rect { x: PAD_X, y: 0.0, w: name_w(m), h: m.h };
    for (i, line) in a.name_lines.iter().enumerate() {
        let h1 = text.layout(line, &ui::style(H1, 700, ui::FG), None);
        text.draw(scene, gpu.as_deref_mut(), &h1, [PAD_X, PAD_TOP + i as f32 * H1 * LINE - off], Rotate::None, Some(name_clip));
    }
    if let Some(msg) = a.message() {
        let st = if a.state == State::Failed { ui::style(15.0, 400, crate::views::ERROR) } else { ui::style(20.0, 400, [1.0, 1.0, 1.0, 0.6]) };
        let l = text.layout(&msg, &st, None);
        let y = grid_top(a.name_lines.len()) - off;
        text.draw(scene, gpu.as_deref_mut(), &l, [PAD_X, y], Rotate::None, None);
        if track {
            scene.element(Element { testid: "artist-message", key: String::new(), rect: Rect { x: PAD_X, y, w: l.width, h: l.height }, text: msg, state: Default::default() });
        }
        if a.state == State::Failed {
            let r = retry_rect(a.name_lines.len());
            let r = Rect { y: r.y - off, ..r };
            ui::fill(scene, r, r.h / 2.0, [1.0, 1.0, 1.0, 0.1]);
            let l = text.layout("\u{21bb} Try again", &ui::style(15.0, 700, ui::FG), None);
            text.draw(scene, gpu.as_deref_mut(), &l, [r.x + 22.0, r.y + (r.h - l.height) / 2.0], Rotate::None, None);
            if track {
                scene.element(Element { testid: "artist-retry", key: String::new(), rect: r, text: "\u{21bb} Try again".into(), state: Default::default() });
            }
        }
    }
    if let State::Albums(al) = &a.state {
        let px = ((grid(m).1 - 2.0 * TILE_PAD[0]) * m.scale).round() as u32;
        let tst = ui::style(TITLE, 600, ui::FG);
        for (i, (t, album)) in a.laid(m).iter().zip(al).enumerate() {
            let t = Rect { y: t.y - off, ..*t };
            if t.bottom() <= 0.0 || t.y >= m.h {
                continue;
            }
            let c = Rect { x: t.x + TILE_PAD[0], y: t.y + TILE_PAD[1], w: t.w - 2.0 * TILE_PAD[0], h: t.w - 2.0 * TILE_PAD[0] };
            ui::fill(scene, c, 8.0, [1.0, 1.0, 1.0, 0.06]);
            let id = cover_job(&cover_path(&album.work_id, "large", album.art_hash.as_deref()), px).id;
            if has(id) {
                scene.push(Tex::Image(id), Quad::rounded(c, 8.0, [1.0; 4]));
            }
            let one = [album.title.clone()];
            let lines = a.titles.get(i).map_or(&one[..], |l| &l[..]);
            for (k, line) in lines.iter().enumerate() {
                let l = text.layout(line, &tst, None);
                text.draw(scene, gpu.as_deref_mut(), &l, [c.x, c.bottom() + TITLE_GAP + k as f32 * TITLE * LINE], Rotate::None, Some(Rect { x: c.x, y: t.y, w: c.w, h: t.h }));
            }
            if track {
                scene.element(Element { testid: "artist-album", key: album.work_id.clone(), rect: t, text: album.title.clone(), state: Default::default() });
            }
        }
    }
    let c = close_rect(m);
    ui::fill(scene, c, CLOSE / 2.0, [1.0, 1.0, 1.0, 0.08]);
    ui::centred(scene, text, gpu, "\u{2715}", &ui::style(26.0, 400, ui::FG), c.x + c.w / 2.0, c.y + c.h / 2.0);
    if track {
        scene.element(Element { testid: "artist-close", key: String::new(), rect: c, text: "\u{2715}".into(), state: Default::default() });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;

    fn edge() -> Metrics {
        metrics(2560.0, 720.0, 1.0, "auto")
    }

    fn albums(n: usize) -> Vec<SearchAlbum> {
        (0..n).map(|i| SearchAlbum { work_id: format!("h1:{i}"), title: format!("Album {i}"), artist: "Various Artists".into(), art_hash: Some("ab".into()), ..Default::default() }).collect()
    }

    fn loaded(n: usize) -> ArtistView {
        let mut a = ArtistView::new("Various Artists");
        a.loaded(1, Some(albums(n)));
        a
    }

    #[test]
    fn the_grid_fills_columns_of_at_least_160() {
        let m = edge();
        let (cols, w) = grid(&m);
        let inner = 2560.0 - 2.0 * PAD_X;
        assert_eq!(cols, ((inner + GAP) / (MIN_TILE + GAP)).floor() as usize);
        assert!(w >= MIN_TILE);
        assert!((cols as f32 * w + (cols - 1) as f32 * GAP - inner).abs() < 1e-3, "the columns fill the width");
        let t = tiles(&m, &albums(cols + 1));
        let top = PAD_TOP + H1 * LINE + H1_GAP;
        assert_eq!((t[0].x, t[0].y, t[0].w), (PAD_X, top, w));
        assert_eq!(t[0].h, 2.0 + (w - 12.0) + TITLE_GAP + TITLE * LINE);
        assert_eq!(t[1].x, PAD_X + w + GAP);
        assert_eq!((t[cols].x, t[cols].y), (PAD_X, top + t[0].h + GAP), "the next row");
        // a narrow screen still has one column
        assert_eq!(grid(&metrics(200.0, 720.0, 1.0, "auto")).0, 1);
        // every album, not search's 60
        assert_eq!(tiles(&m, &albums(261)).len(), 261);
        assert_eq!(content_h(&m, &loaded(261)), tiles(&m, &albums(261)).last().unwrap().bottom() + PAD_TOP);
    }

    #[test]
    fn loading_empty_and_error_say_so() {
        let mut a = ArtistView::new("Portishead");
        assert_eq!(a.message().as_deref(), Some("Loading\u{2026}"));
        a.loaded(1, Some(vec![]));
        assert_eq!(a.message().as_deref(), Some("No albums by \u{201c}Portishead\u{201d}."));
        a.loaded(1, None);
        assert_eq!(a.state, State::Failed);
        assert_eq!(a.message().as_deref(), Some("Couldn't load this artist."));
        let seq = a.retry();
        assert_eq!(a.state, State::Loading);
        a.loaded(seq - 1, Some(albums(3)));
        assert_eq!(a.state, State::Loading, "an older answer is dropped");
        a.loaded(seq, Some(albums(3)));
        assert_eq!(a.message(), None);
        // drawn with its ids, the retry only when it failed
        let m = edge();
        let mut s = Scene::new([0.0; 4]);
        let mut f = ArtistView::new("X");
        f.loaded(1, None);
        draw(&mut s, &mut Text::new(1.0), None, &m, &f, &|_| false);
        let ids: Vec<&str> = s.elements().iter().map(|e| e.testid).collect();
        assert!(ids.contains(&"artist-view") && ids.contains(&"artist-close") && ids.contains(&"artist-retry"));
        let r = s.elements().iter().find(|e| e.testid == "artist-retry").unwrap().rect;
        assert_eq!(hit(&m, &f, r.x + 5.0, r.y + 5.0), ArtistTap::Retry);
    }

    #[test]
    fn a_tile_opens_its_album_and_closes_the_view() {
        let m = edge();
        let a = loaded(20);
        let t = tiles(&m, &albums(20));
        assert_eq!(hit(&m, &a, t[3].x + 10.0, t[3].y + 10.0), ArtistTap::Open("h1:3".into()));
        assert_eq!(hit(&m, &a, t[3].x + 10.0, t[3].bottom() - 2.0), ArtistTap::Open("h1:3".into()), "its title too");
        assert_eq!(hit(&m, &a, t[3].right() + GAP / 2.0, t[3].y + 10.0), ArtistTap::Nothing, "the gap");
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut Text::new(1.0), None, &m, &a, &|_| false);
        let tile = s.elements().iter().find(|e| e.testid == "artist-album").unwrap();
        // the cover inside the tile button's own padding (1 px, 6 px a side), as the web's
        assert!(s.quads().iter().any(|q| q.size == [t[0].w - 12.0, t[0].w - 12.0] && (q.corners[0][0] - (t[0].x + 6.0)).abs() < 1e-3 && (q.corners[0][1] - (t[0].y + 1.0)).abs() < 1e-3), "a cover inset 6/1");
        assert_eq!((tile.key.as_str(), tile.text.as_str()), ("h1:0", "Album 0"));
        let p = pictures(&m, &a);
        assert!(!p.is_empty() && p.len() <= 20);
        assert_eq!(p[0].path, "/api/art/cover/h1%3A0/large.jpg?v=ab");
        assert_eq!(p[0].w, (grid(&m).1 - 12.0).round() as u32);
    }

    #[test]
    fn a_reopened_view_takes_no_answer_meant_for_the_last_one() {
        // review C minor: every view began at seq 1, so a slow failure for a closed view landed
        let mut first = ArtistView::new_with("Portishead", 1);
        let mut second = ArtistView::new_with("Portishead", 2);
        second.loaded(2, Some(albums(3)));
        second.loaded(1, None);
        assert_eq!(second.message(), None, "the old failure is dropped");
        first.loaded(1, None);
        assert_eq!(first.state, State::Failed);
        assert!(second.retry() > 2);
    }

    #[test]
    fn its_height_follows_the_screen() {
        // review C minor: a resize left the list's height as it was
        let mut a = loaded(261);
        a.relayout(&edge());
        let _ = &mut a;
        let wide = a.list.more_below();
        let narrow = metrics(1024.0, 720.0, 1.0, "auto");
        a.relayout(&narrow);
        assert_eq!(content_h(&narrow, &a), tiles(&narrow, &albums(261)).last().unwrap().bottom() + PAD_TOP);
        assert!(wide && a.list.more_below());
        a.list.drag_start();
        a.list.drag(-1e6);
        assert!(!a.list.more_below());
        assert!((a.list.offset() - (content_h(&narrow, &a) - 720.0)).abs() < 1e-3, "it scrolls to the new end");
    }

    #[test]
    fn long_titles_and_names_wrap_as_on_the_web() {
        // review C minor: they were cut mid-letter at the tile's edge
        let m = edge();
        let mut t = Text::new(1.0);
        let mut al = albums(14);
        al[1].title = "The Rise and Fall of Ziggy Stardust and the Spiders from Mars".into();
        let mut a = ArtistView::new("Various Artists");
        a.loaded(1, Some(al.clone()));
        a.measure(&m, &mut t);
        assert!(a.titles[1].len() >= 3, "{:?}", a.titles[1]);
        assert_eq!(a.titles[0].len(), 1);
        let laid = a.laid(&m);
        let short = tiles(&m, &al);
        assert!(laid[0].h > short[0].h, "the row is as tall as its tallest title");
        assert_eq!(laid[0].h, laid[2].h);
        let cols = grid(&m).0;
        assert!(laid[cols].y > short[cols].y, "the next row moves down");
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut t, None, &m, &a, &|_| false);
        let tile = s.elements().iter().filter(|e| e.testid == "artist-album").nth(1).unwrap();
        assert_eq!(tile.rect, laid[1]);
        // a long name wraps too, and the grid starts under it
        let mut b = ArtistView::new(&"Orchestra of the Age of Enlightenment and Friends ".repeat(4));
        b.loaded(1, Some(albums(2)));
        b.measure(&m, &mut t);
        assert!(b.name_lines.len() >= 2);
        assert!(b.laid(&m)[0].y > tiles(&m, &albums(2))[0].y);
    }

    #[test]
    fn with_nothing_under_it_the_background_is_the_clear_colour() {
        // final review minor: a full-screen quad over hidden layers, as the results had
        let m = edge();
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut Text::new(1.0), None, &m, &loaded(3), &|_| false);
        assert_eq!(s.clear, crate::overlays::search_results::BG);
        assert!(s.quads().iter().all(|q| q.size != [m.w, m.h]));
    }

    #[test]
    fn escape_and_close_go_back_to_the_shelf() {
        let m = edge();
        let a = loaded(3);
        let c = close_rect(&m);
        assert_eq!(c, Rect { x: 2560.0 - 30.0 - 58.0, y: 26.0, w: 58.0, h: 58.0 });
        assert_eq!(hit(&m, &a, c.x + 29.0, c.y + 29.0), ArtistTap::Close);
        // (Escape is the app's: it closes the view, ruling 8)
    }
}
