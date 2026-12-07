//! The shelves: every row's spines in their looks (pictures, mosaics, logos, drawn colours,
//! bookends), the boards they stand on, their titles in every state with marquee, and the
//! now-playing mark (inventory F-22, F-34, F-41..F-45). Motion is wall.rs's; this draws.

use crate::art::{job_id, Job};
use crate::data::ShelfRow;
use crate::geom::{title_len, Metrics, Rect};
use crate::gpu::Gpu;
use crate::look::{bookends_shown, look_of, placeholder, SpineLook};
use crate::paint::{board_shade, bookend_face, logo_path, mosaic_path, Shape, BOARD_TILE_SCALE};
use crate::scene::{Element, Quad, Scene, Tex};
use crate::scroll::{spine_cx, visible};
use crate::server::model::{Item, ShelfResponse};
use crate::text::{Rotate, Text};
use crate::titles::{line_width, marquee, marquee_offset, plain_style, title_id, Marquee, TitleSpec, MAX_LINE_PX, TitleState, TITLE_H};
use crate::wall::{Lift, Wall};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

/// Spines are rounded rects of radius 2 (pixiRenderer.ts).
const SPINE_RADIUS: f32 = 2.0;
/// An unavailable spine (missing, NAS offline) is drawn at this alpha (F-41).
const UNAVAILABLE_ALPHA: f32 = 0.42;
/// Pictures are fetched ahead this many screen widths beyond each edge, while the wall is still (F-47).
const AHEAD_SCREENS: f32 = 2.0;
/// New plain-letter titles shaped in one frame (the rest come in the frames after).
const PLAIN_PER_FRAME: usize = 8;
/// Room left in the picture budget for what scrolls in next.
const BUDGET_MARGIN: usize = 16;

/// Which spine is playing, and whether it plays or is paused (F-17).
#[derive(Clone, Debug, PartialEq)]
pub struct PlayingRef {
    pub id: String,
    pub active: bool,
}

/// One spine: its item, how it looks, and its picture job (id and path) if it has one.
#[derive(Clone, Debug)]
pub struct Spine {
    pub item: Item,
    pub look: SpineLook,
    pic: Option<(u64, String)>,
}

#[derive(Clone, Debug)]
pub struct Row {
    pub kind: String,
    pub label: String,
    /// The shelf's count as the server gives it (the switcher shows it).
    pub count: usize,
    pub spines: Vec<Spine>,
}

/// A title as it is wanted this frame: its picture, its marquee if the line is too long for the
/// box (then the picture is the whole line), and the picture's length along the spine, logical px.
#[derive(Clone, Debug, PartialEq)]
struct TitlePic {
    id: u64,
    path: String,
    marquee: Option<Marquee>,
    pic_len: f32,
}

/// What a drawn frame needs next.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Drawn {
    /// A marquee on screen: frames are needed while it is.
    pub marquee: bool,
    /// The playing mark's bars, moving, on screen.
    pub eq: bool,
    /// Titles left without their letters this frame (only a few are shaped a frame): draw again.
    pub letters_waiting: bool,
    /// For the bench's slow frames: ms in the spines, the baked titles and the plain letters, and
    /// how many titles were drawn as plain letters (of them, shaped anew).
    pub ms: [f32; 3],
    pub plain: usize,
    pub shaped: usize,
}

impl Drawn {
    pub fn animating(&self) -> bool {
        self.marquee || self.eq
    }
}

/// Everything one frame of the wall is drawn from.
pub struct Frame<'a> {
    pub m: &'a Metrics,
    pub wall: &'a Wall,
    pub playing: Option<&'a PlayingRef>,
    pub now_ms: f64,
    /// The board's wood, uploaded tiled, and its size in px.
    pub board: Option<(Tex, [u32; 2])>,
    /// The ambient glow: its gradient picture and its colour now (F-12).
    pub ambient: Option<(Tex, [f32; 4])>,
    /// Where along its length each baked title has ink (titles::ink_span), and its length in
    /// logical px, by picture id.
    pub title_ink: &'a dyn Fn(u64) -> Option<(f32, f32, f32)>,
    /// A spine open on this shelf, and how its open looks now: the spines part, the tapped one
    /// hides behind its case, and nothing lifts under a hover (F-39, F-40).
    pub open: Option<(usize, crate::open::Pose)>,
}

/// Spine `i` of shelf `s` as drawn: its hover lift (none while a spine is open) and, on the open
/// shelf, how far the parting pushes it; None while it is the open spine behind its case.
fn lift_at(wall: &Wall, open: Option<(usize, &crate::open::Pose)>, s: usize, i: usize, m: &Metrics) -> Option<Lift> {
    match open {
        None => Some(wall.lift(s, i, m)),
        Some((os, p)) if os == s && p.hide_tapped && i == p.tapped => None,
        Some((os, p)) => Some(Lift { scale: 1.0, lift_px: 0.0, push_px: if os == s { p.shift(i) } else { 0.0 } }),
    }
}

type Slot = (usize, usize);

pub struct WallView {
    settings: ShelfResponse,
    /// Every shelf's spines, unfiltered, and each spine's folded title and subtitle (search.rs).
    all: Vec<Row>,
    hays: Vec<Vec<String>>,
    /// The classic filter's words (F-23); none shows every spine.
    words: Vec<String>,
    /// Albums one of whose songs matches `words` (the server's song search), kept as well.
    song_hits: std::collections::HashSet<String>,
    /// The shelves as shown: `all` filtered by `words`.
    rows: Vec<Row>,
    /// Each title's picture for one screen and state, by slot: worked out once (they hash a JSON
    /// spec, and a marquee needs its line measured).
    titles: RefCell<HashMap<Slot, (u64, TitlePic)>>,
    /// The baked title last drawn on each slot: drawn on until a new one (a new state) comes.
    shown: RefCell<HashMap<Slot, TitlePic>>,
    /// When each marquee on screen began, ms.
    marquee_since: RefCell<HashMap<Slot, f64>>,
    /// When the EQ mark appeared, ms.
    eq_since: RefCell<Option<f64>>,
}

fn spine_of(item: Item, theme: &str) -> Spine {
    let look = look_of(&item, theme);
    let pic = match &look {
        SpineLook::Texture { path } => Some(path.clone()),
        SpineLook::Mosaic { covers } if !covers.is_empty() => Some(mosaic_path(covers)),
        SpineLook::Logo { path } => Some(logo_path(path)),
        _ => None,
    }
    .map(|p| (job_id(&p), p));
    Spine { item, look, pic }
}

fn hays_of(r: &Row) -> Vec<String> {
    r.spines.iter().map(|sp| crate::search::haystack(&sp.item.title, &sp.item.subtitle)).collect()
}

fn rgba(c: [u8; 3], a: f32) -> [f32; 4] {
    [c[0] as f32 / 255.0, c[1] as f32 / 255.0, c[2] as f32 / 255.0, a]
}

impl WallView {
    pub fn new(settings: ShelfResponse, rows: Vec<ShelfRow>) -> WallView {
        let keep_bookends = bookends_shown(&settings.bookend_style);
        let rows = rows
            .into_iter()
            .map(|r| Row {
                kind: r.kind,
                label: r.label,
                count: r.count,
                spines: r.items.into_iter().filter(|i| keep_bookends || !i.bookend).map(|i| spine_of(i, &settings.theme)).collect(),
            })
            .collect::<Vec<Row>>();
        let hays = rows.iter().map(hays_of).collect();
        WallView { settings, all: rows.clone(), hays, words: Vec::new(), song_hits: Default::default(), rows, titles: Default::default(), shown: Default::default(), marquee_since: Default::default(), eq_since: Default::default() }
    }

    /// Put the Play Queue and Top 20 spines first on the Playlists shelf, replacing the last ones
    /// (data::synthetic_items); true if anything changed.
    pub fn set_synthetic(&mut self, items: [Item; 2]) -> bool {
        let Some(s) = self.all.iter().position(|r| r.kind == "playlists") else { return false };
        let theme = self.settings.theme.clone();
        let row = &mut self.all[s];
        let n = row.spines.iter().take(2).filter(|sp| sp.item.id == "queue:" || sp.item.id == "top20:").count();
        if n == 2 && row.spines[0].item == items[0] && row.spines[1].item == items[1] {
            return false;
        }
        row.spines.splice(0..n, items.into_iter().map(|i| spine_of(i, &theme)));
        self.hays[s] = hays_of(row);
        self.refilter(s);
        true
    }

    /// Filter every shelf by the query (classic search, F-23): true when the words changed, so
    /// the shown spines may have. A blank query shows every spine.
    pub fn set_query(&mut self, query: &str) -> bool {
        let words = crate::search::words(query);
        if words == self.words {
            return false;
        }
        self.words = words;
        self.song_hits.clear(); // they were for the old words
        for s in 0..self.all.len() {
            self.refilter(s);
        }
        true
    }

    /// The albums whose songs match `query` (the server's answer for it): kept too. False, and
    /// nothing changes, when the query is no longer the one shown or is blank.
    pub fn set_song_hits(&mut self, query: &str, albums: std::collections::HashSet<String>) -> bool {
        if self.words.is_empty() || crate::search::words(query) != self.words || albums == self.song_hits {
            return false;
        }
        self.song_hits = albums;
        for s in 0..self.all.len() {
            self.refilter(s);
        }
        true
    }

    /// Shelf `s` shown anew from `all`, and its titles worked out again (their slots moved).
    fn refilter(&mut self, s: usize) {
        let all = &self.all[s];
        let hits = &self.song_hits;
        let keep = crate::search::keep(all.spines.iter().zip(&self.hays[s]).map(|(sp, h)| (sp.item.bookend, h.as_str(), hits.contains(&sp.item.id))), &self.words);
        let new: Vec<Spine> = keep.into_iter().map(|i| all.spines[i].clone()).collect();
        // a slot whose spine is the same keeps its title and its marquee's clock (review A minor:
        // every keystroke, every queue change restarted them all)
        let old = std::mem::replace(&mut self.rows[s].spines, new);
        let rows = &self.rows[s].spines;
        let same = |k: &Slot| k.0 != s || old.get(k.1).zip(rows.get(k.1)).is_some_and(|(a, b)| a.item == b.item);
        self.titles.borrow_mut().retain(|k, _| same(k));
        self.shown.borrow_mut().retain(|k, _| same(k));
        self.marquee_since.borrow_mut().retain(|k, _| same(k));
    }

    pub fn settings(&self) -> &ShelfResponse {
        &self.settings
    }
    /// Every shelf as it is, whatever the classic filter shows.
    pub fn all_rows(&self) -> &[Row] {
        &self.all
    }
    pub fn rows(&self) -> &[Row] {
        &self.rows
    }
    pub fn counts(&self) -> Vec<usize> {
        self.rows.iter().map(|r| r.spines.len()).collect()
    }
    pub fn spine(&self, shelf: usize, i: usize) -> &Spine {
        &self.rows[shelf].spines[i]
    }
    pub fn is_bookend(&self, shelf: usize, i: usize) -> bool {
        self.rows.get(shelf).and_then(|r| r.spines.get(i)).is_some_and(|s| s.item.bookend)
    }
    pub fn spines(&self) -> usize {
        self.rows.iter().map(|r| r.spines.len()).sum()
    }

    /// "down" reads top to bottom (+90°), "up" bottom to top (theme.css data-spine-title).
    pub fn rotate(&self) -> Rotate {
        if self.settings.title_dir == "up" { Rotate::Ccw90 } else { Rotate::Cw90 }
    }

    /// The picture id of a spine, if it has a picture.
    pub fn picture_id(&self, shelf: usize, i: usize) -> Option<u64> {
        self.rows.get(shelf)?.spines.get(i)?.pic.as_ref().map(|p| p.0)
    }

    /// A spine's rect on its row, as the hover lifts it (scaled about its foot) and pushes it.
    fn rect(&self, m: &Metrics, i: usize, row_top: f32, scroll_x: f32, lift: Lift) -> Rect {
        let snap = |v: f32| (v * m.scale).round() / m.scale;
        let (w, h) = (m.spine_w * lift.scale, m.spine_h * lift.scale);
        let foot = row_top + m.shelf_gap + m.spine_h - lift.lift_px;
        let cx = spine_cx(m, i, scroll_x) + lift.push_px;
        Rect { x: snap(cx - w / 2.0), y: snap(foot - h), w, h }
    }

    fn state_of(item: &Item, playing: Option<&PlayingRef>) -> TitleState {
        match playing {
            Some(p) if p.id == item.id && p.active => TitleState::Playing,
            Some(p) if p.id == item.id => TitleState::Paused,
            _ => TitleState::Normal,
        }
    }

    /// The title box's length: along the spine, or along a bookend's labelled face.
    fn title_box_len(&self, m: &Metrics, item: &Item) -> f32 {
        if item.bookend {
            title_len(bookend_face(&self.settings.bookend_style, m.spine_h, &item.title, m.spine_w).label_h)
        } else {
            title_len(m.spine_h)
        }
    }

    /// What a spine's baked title looks like on this screen, in this state.
    pub fn title_spec(&self, m: &Metrics, shelf: usize, i: usize, state: TitleState, full: bool) -> TitleSpec {
        let it = &self.rows[shelf].spines[i].item;
        TitleSpec {
            text: it.title.clone(),
            dark: it.label_colour == "dark",
            faded: it.unavailable,
            rotate: self.rotate(),
            len: self.title_box_len(m, it),
            scale: m.scale,
            starred: it.starred && !it.bookend,
            badge: if it.bookend { None } else { it.badge.clone() },
            state,
            full,
            bookend: it.bookend.then(|| self.settings.bookend_style.clone()),
        }
    }

    /// A spine's title picture this frame (None: an unnamed bookend, an untitled spine).
    fn title_pic(&self, m: &Metrics, text: &mut Text, shelf: usize, i: usize, state: TitleState) -> Option<TitlePic> {
        if self.rows[shelf].spines[i].item.title.is_empty() {
            return None;
        }
        let key = ((title_len(m.spine_h).to_bits() as u64) << 34) ^ ((m.scale.to_bits() as u64) << 2) ^ state as u64;
        if let Some((k, p)) = self.titles.borrow().get(&(shelf, i)) {
            if *k == key {
                return Some(p.clone());
            }
        }
        let spec = self.title_spec(m, shelf, i, state, false);
        // the line as baked: cut where the longest picture the GPU takes ends
        let lw = line_width(text, &spec).min(MAX_LINE_PX / m.scale);
        let mq = marquee(lw - spec.len);
        let spec = TitleSpec { full: mq.is_some(), ..spec };
        let pic_len = if mq.is_some() { (spec.len * m.scale).round().max((lw * m.scale).ceil()).min(MAX_LINE_PX) / m.scale } else { spec.len };
        let p = TitlePic { id: title_id(&spec), path: spec.to_path(), marquee: mq, pic_len };
        self.titles.borrow_mut().insert((shelf, i), (key, p.clone()));
        Some(p)
    }

    /// Each row in view: its shelf, its top, and the spines near enough the screen to draw.
    fn on_screen(&self, m: &Metrics, wall: &Wall) -> Vec<(usize, f32, std::ops::Range<usize>)> {
        wall.rows(m)
            .into_iter()
            .filter(|(s, _)| *s < self.rows.len())
            .map(|(s, top)| (s, top, visible(m, self.rows[s].spines.len(), wall.scroll(s).x)))
            .collect()
    }

    /// Push the wall: every row's spines, then the boards in front of their feet, then the titles,
    /// then the playing mark (so each kind batches together). `images` says whether a picture is
    /// on the GPU.
    pub fn scene(&self, f: &Frame, images: &dyn Fn(u64) -> bool, text: &mut Text, mut gpu: Option<&mut Gpu>, scene: &mut Scene) -> Drawn {
        let m = f.m;
        let rows = self.on_screen(m, f.wall);
        let mut drawn = Drawn::default();
        let mut playing_rect: Option<Rect> = None;
        let rot = self.rotate();
        if let Some((tex, colour)) = f.ambient {
            for g in self.glow_regions(m, f.wall, &rows, f.open.as_ref().map(|(os, p)| (*os, p))) {
                scene.push(tex, Quad::rect_uv(g, [g.x / m.w, g.y / m.h, g.right() / m.w, g.bottom() / m.h], colour));
            }
        }

        let t0 = std::time::Instant::now();
        let mut pictures: Vec<(Tex, Quad)> = Vec::new();
        for (s, top, range) in &rows {
            let sx = f.wall.scroll(*s).x;
            for i in range.clone() {
                let sp = &self.rows[*s].spines[i];
                let Some(lift) = lift_at(f.wall, f.open.as_ref().map(|(os, p)| (*os, p)), *s, i, m) else { continue };
                let r = self.rect(m, i, *top, sx, lift);
                let alpha = if sp.item.unavailable { UNAVAILABLE_ALPHA } else { 1.0 };
                match (&sp.look, &sp.pic) {
                    (SpineLook::Bookend { .. }, _) => {
                        let face = bookend_face(&self.settings.bookend_style, m.spine_h, &sp.item.title, m.spine_w);
                        let (cx, foot) = (spine_cx(m, i, sx) + lift.push_px, *top + m.shelf_gap + m.spine_h);
                        push_shapes(scene, &face.shapes, cx, foot, alpha);
                    }
                    // pictures after every placeholder: kind by kind, a few draws, not one a change
                    (_, Some((id, _))) if images(*id) => pictures.push((Tex::Image(*id), Quad { radii: [SPINE_RADIUS; 4], ..Quad::rect(r, [1.0, 1.0, 1.0, alpha]) })),
                    (look, _) => scene.push(Tex::White, Quad::rounded(r, SPINE_RADIUS, rgba(placeholder(look), alpha))),
                }
                let playing = f.playing.is_some_and(|p| p.id == sp.item.id);
                if playing && !sp.item.bookend {
                    playing_rect = Some(r);
                }
                if scene.tracking() {
                    let mut state = serde_json::Map::new();
                    state.insert("shelf".into(), self.rows[*s].kind.clone().into());
                    state.insert("starred".into(), sp.item.starred.into());
                    state.insert("missing".into(), sp.item.unavailable.into());
                    state.insert("playing".into(), playing.into());
                    state.insert("paused".into(), (playing && f.playing.is_some_and(|p| !p.active)).into());
                    state.insert("kind".into(), sp.item.kind.clone().into());
                    state.insert("label".into(), sp.item.label_colour.clone().into());
                    if let Some(b) = &sp.item.badge {
                        state.insert("badge".into(), b.clone().into());
                    }
                    if sp.item.bookend {
                        state.insert("name".into(), sp.item.title.clone().into());
                    }
                    // how it is drawn: the server's picture, a mosaic, a logo, a seeded colour
                    let look = match &sp.look {
                        SpineLook::Texture { .. } => "texture",
                        SpineLook::Mosaic { .. } => "mosaic",
                        SpineLook::Logo { .. } => "logo",
                        SpineLook::Drawn { .. } => "drawn",
                        SpineLook::Bookend { .. } => "bookend",
                    };
                    state.insert("look".into(), look.into());
                    // the letters' colour, as the title is baked in this state
                    let ts = Self::state_of(&sp.item, f.playing);
                    state.insert("ink".into(), serde_json::json!(crate::titles::ink(&self.title_spec(m, *s, i, ts, false))));
                    let testid = if sp.item.bookend { "bookend" } else { "spine" };
                    scene.element(Element { testid, key: sp.item.id.clone(), rect: r, text: sp.item.title.clone(), state });
                }
            }
        }

        for (t, q) in pictures {
            scene.push(t, q);
        }

        // Boards: one per row in view, at the row's foot, as thick as the gap above the spines.
        if let Some((tex, [tw, th])) = f.board.filter(|_| crate::paint::board_wood(&self.settings.board).is_some()) {
            for (_, top, _) in rows.iter().filter(|(_, _, r)| !r.is_empty()) {
                let b = Rect { x: 0.0, y: *top + m.shelf_gap + m.spine_h, w: m.w, h: m.shelf_gap };
                let uv = [0.0, 0.0, b.w / (tw as f32 * BOARD_TILE_SCALE), b.h / (th as f32 * BOARD_TILE_SCALE)];
                scene.push(tex, Quad::rect_uv(b, uv, [1.0; 4]));
                push_shapes(scene, &board_shade(&self.settings.board, b.w, b.h), b.x, b.y, 1.0);
            }
        }

        drawn.ms[0] = t0.elapsed().as_secs_f32() * 1000.0;
        let t0 = std::time::Instant::now();
        // Titles: the baked picture once it has come (or the last one baked for this slot), its
        // plain letters until then; a title too long for its box slides inside it.
        let mut plain: Vec<(usize, usize, TitleState, f32, Rect, f32)> = Vec::new();
        let mut marquees_now: HashSet<Slot> = HashSet::new();
        let mut shown_now: HashSet<Slot> = HashSet::new();
        let snap = |v: f32| (v * m.scale).round() / m.scale;
        for (s, top, range) in &rows {
            let sx = f.wall.scroll(*s).x;
            for i in range.clone() {
                let sp = &self.rows[*s].spines[i];
                let state = Self::state_of(&sp.item, f.playing);
                let Some(want) = self.title_pic(m, text, *s, i, state) else { continue };
                let Some(lift) = lift_at(f.wall, f.open.as_ref().map(|(os, p)| (*os, p)), *s, i, m) else { continue };
                let r = self.rect(m, i, *top, sx, lift);
                let len = self.title_box_len(m, &sp.item);
                let cx = r.x + r.w / 2.0;
                // A bookend's name sits on its labelled face; a title in the middle of its spine.
                let cy = if sp.item.bookend {
                    r.y + r.h - bookend_face(&self.settings.bookend_style, m.spine_h, &sp.item.title, m.spine_w).label_h / 2.0
                } else {
                    r.y + r.h / 2.0
                };
                let boxr = match rot {
                    Rotate::None => Rect { x: snap(cx - len / 2.0), y: snap(cy - TITLE_H / 2.0), w: len, h: TITLE_H },
                    _ => Rect { x: snap(cx - TITLE_H / 2.0), y: snap(cy - len / 2.0), w: TITLE_H, h: len },
                };
                let slot = (*s, i);
                let pic = if images(want.id) { Some(want) } else { self.shown.borrow().get(&slot).filter(|p| images(p.id)).cloned() };
                match pic {
                    Some(p) => {
                        shown_now.insert(slot);
                        // a marquee's whole line, at the length it was baked (the overflow was estimated)
                        let (pic_len, mq) = match (f.title_ink)(p.id) {
                            Some((_, _, real)) if p.marquee.is_some() => (real, marquee(real - len)),
                            _ => (p.pic_len, p.marquee),
                        };
                        let off = match mq {
                            Some(mq) => {
                                marquees_now.insert(slot);
                                drawn.marquee |= on_screen(&boxr, m);
                                let since = *self.marquee_since.borrow_mut().entry(slot).or_insert(f.now_ms);
                                marquee_offset(&mq, f.now_ms - since)
                            }
                            None => 0.0,
                        };
                        // The picture's middle on the box's middle, moved along the reading direction.
                        let (bcx, bcy) = (boxr.x + boxr.w / 2.0, boxr.y + boxr.h / 2.0);
                        let pr = match rot {
                            Rotate::None => Rect { x: snap(bcx - pic_len / 2.0 + off), y: boxr.y, w: pic_len, h: TITLE_H },
                            Rotate::Cw90 => Rect { x: boxr.x, y: snap(bcy - pic_len / 2.0 + off), w: TITLE_H, h: pic_len },
                            Rotate::Ccw90 => Rect { x: boxr.x, y: snap(bcy - pic_len / 2.0 - off), w: TITLE_H, h: pic_len },
                        };
                        let before = scene.clip_now();
                        if mq.is_some() {
                            scene.clip(Some(before.map_or(boxr, |b| b.intersect(&boxr))));
                        }
                        // only the stretch with ink in it: the rest of the box is clear, and on
                        // the Pi 4 every pixel of a quad costs fill whether it shows or not
                        let (pr, uv) = match (f.title_ink)(p.id) {
                            Some((a, b, _)) if rot == Rotate::None => (Rect { x: pr.x + a * pr.w, w: pr.w * (b - a), ..pr }, [a, 0.0, b, 1.0]),
                            Some((a, b, _)) => (Rect { y: pr.y + a * pr.h, h: pr.h * (b - a), ..pr }, [0.0, a, 1.0, b]),
                            None => (pr, [0.0, 0.0, 1.0, 1.0]),
                        };
                        scene.push(Tex::Image(p.id), Quad::rect_uv(pr, uv, [1.0; 4]));
                        scene.restore_clip(before);
                        self.shown.borrow_mut().insert(slot, p);
                    }
                    None => plain.push((*s, i, state, len, boxr, *top)),
                }
            }
        }
        // Plain letters for the titles still being baked, after every baked one; a jump brings
        // forty new titles at once, so only a few new ones are shaped a frame.
        drawn.ms[1] = t0.elapsed().as_secs_f32() * 1000.0;
        let t0 = std::time::Instant::now();
        drawn.plain = plain.len();
        let mut new_layouts = 0;
        for (s, i, state, len, boxr, top) in plain {
            let sp = &self.rows[s].spines[i];
            let spec = self.title_spec(m, s, i, state, false);
            let style = plain_style(&spec);
            // a simple script's letters come from cached glyphs at once; others are shaped, a few a frame
            let ink = match text.layout_quick(&sp.item.title, &style, Some(len)) {
                Some(l) => l,
                None => {
                    if !text.has_layout(&sp.item.title, &style, Some(len)) {
                        if new_layouts >= PLAIN_PER_FRAME {
                            drawn.letters_waiting = true;
                            continue;
                        }
                        new_layouts += 1;
                    }
                    text.layout(&sp.item.title, &style, Some(len))
                }
            };
            // Placed by the bake's own integer rules (titles.rs), so nothing moves when
            // the baked picture replaces these letters.
            let sc = m.scale;
            let (len_px, h_px) = ((len * sc).round() as u32, (TITLE_H * sc).round() as u32);
            let x0 = crate::titles::ink_left(len_px, (ink.width * sc).ceil() as u32) as f32 / sc;
            let y0 = (h_px.saturating_sub((ink.height * sc).ceil() as u32) / 2) as f32 / sc;
            let origin = match rot {
                Rotate::None => [boxr.x + x0, boxr.y + y0],
                Rotate::Cw90 => [boxr.x + TITLE_H - y0, boxr.y + x0],
                Rotate::Ccw90 => [boxr.x + y0, boxr.y + len - x0],
            };
            let strip = Rect { x: 0.0, y: top + m.shelf_gap, w: m.w, h: m.spine_h };
            text.draw(scene, gpu.as_deref_mut(), &ink, origin, rot, Some(strip));
        }
        drawn.ms[2] = t0.elapsed().as_secs_f32() * 1000.0;
        drawn.shaped = new_layouts;
        self.marquee_since.borrow_mut().retain(|k, _| marquees_now.contains(k));
        self.shown.borrow_mut().retain(|k, _| shown_now.contains(k));

        // The now-playing mark, at the foot of the playing spine.
        match (playing_rect, f.playing) {
            (Some(r), Some(p)) => {
                let since = *self.eq_since.borrow_mut().get_or_insert(f.now_ms);
                crate::overlays::eq::draw(scene, r, p.active, f.now_ms - since);
                if scene.tracking() {
                    let mut state = serde_json::Map::new();
                    state.insert("active".into(), p.active.into());
                    scene.element(Element { testid: "now-eq", key: p.id.clone(), rect: Rect { x: r.x + r.w / 2.0 - 7.5, y: r.y + r.h - 26.0, w: 15.0, h: 16.0 }, text: String::new(), state });
                }
                drawn.eq |= p.active && on_screen(&r, m);
            }
            _ => *self.eq_since.borrow_mut() = None,
        }
        drawn
    }

    /// Where the ambient glow can be seen: everything but the solid spines standing at rest. A whole
    /// screen of it cost the Pi 4 a frame in five (split C bench); drawn only here, the web's look
    /// (the glow lies behind an opaque shelf) at a fraction of the fill.
    fn glow_regions(&self, m: &Metrics, wall: &Wall, rows: &[(usize, f32, std::ops::Range<usize>)], open: Option<(usize, &crate::open::Pose)>) -> Vec<Rect> {
        let mut out = Vec::new();
        let mut bands: Vec<(f32, f32)> = Vec::new();
        for (s, top, range) in rows {
            let (y0, y1) = (top + m.shelf_gap, top + m.shelf_gap + m.spine_h);
            let (c0, c1) = (y0.max(0.0), y1.min(m.h));
            if c1 <= c0 {
                continue;
            }
            bands.push((c0, c1));
            let sx = wall.scroll(*s).x;
            let mut x = 0.0f32;
            for i in range.clone() {
                let it = &self.rows[*s].spines[i].item;
                if it.bookend || it.unavailable {
                    continue;
                }
                let Some(lift) = lift_at(wall, open, *s, i, m) else { continue };
                let r = self.rect(m, i, *top, sx, lift);
                // a lifted spine leaves its foot uncovered: it is a gap here
                if r.y > y0 + 1.0 || r.bottom() < y1 - 1.0 {
                    continue;
                }
                let (a, b) = (r.x.max(0.0), r.right().min(m.w));
                if b <= a {
                    continue;
                }
                if a > x {
                    out.push(Rect { x, y: c0, w: a - x, h: c1 - c0 });
                }
                x = x.max(b);
            }
            if x < m.w {
                out.push(Rect { x, y: c0, w: m.w - x, h: c1 - c0 });
            }
        }
        bands.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut y = 0.0f32;
        for (a, b) in bands {
            if a > y {
                out.push(Rect { x: 0.0, y, w: m.w, h: a - y });
            }
            y = y.max(b);
        }
        if y < m.h {
            out.push(Rect { x: 0.0, y, w: m.w, h: m.h - y });
        }
        out
    }

    /// The baked titles drawn last frame (the budget keeps them).
    pub fn shown_titles(&self) -> Vec<u64> {
        self.shown.borrow().values().map(|p| p.id).collect()
    }

    /// The pictures to fetch now: the shelf in view nearest the middle first and, while the wall is
    /// still, up to two screens beyond either edge (F-47); then any other row on screen.
    pub fn wanted(&self, m: &Metrics, wall: &Wall, still: bool, cap: usize) -> Vec<Job> {
        let (w, h) = ((m.spine_w * m.scale).round() as u32, (m.spine_h * m.scale).round() as u32);
        let mut seen = HashSet::new();
        self.wanted_slots(m, wall, still, cap)
            .into_iter()
            .filter_map(|(s, i)| self.rows[s].spines[i].pic.as_ref())
            .filter(|(id, _)| seen.insert(*id))
            .map(|(id, path)| Job { id: *id, path: path.clone(), w, h })
            .collect()
    }

    /// The baked titles to make, for the same spines as `wanted` and in the same order; titles
    /// alike share one picture.
    pub fn title_jobs(&self, m: &Metrics, wall: &Wall, text: &mut Text, playing: Option<&PlayingRef>, still: bool, cap: usize) -> Vec<Job> {
        let mut seen = HashSet::new();
        let across = (TITLE_H * m.scale).round() as u32;
        let rot = self.rotate();
        self.wanted_slots(m, wall, still, cap)
            .into_iter()
            .filter_map(|(s, i)| {
                let state = Self::state_of(&self.rows[s].spines[i].item, playing);
                let p = self.title_pic(m, text, s, i, state)?;
                let along = (p.pic_len * m.scale).round() as u32;
                let (w, h) = if rot == Rotate::None { (along, across) } else { (across, along) };
                seen.insert(p.id).then_some(Job { id: p.id, path: p.path, w, h })
            })
            .collect()
    }

    /// The title picture ids on screen now, and those still standing in for them.
    pub fn title_ids_on_screen(&self, m: &Metrics, wall: &Wall, text: &mut Text, playing: Option<&PlayingRef>) -> HashSet<u64> {
        let mut out: HashSet<u64> = self.shown_titles().into_iter().collect();
        for (s, _, range) in self.on_screen(m, wall) {
            for i in range {
                let state = Self::state_of(&self.rows[s].spines[i].item, playing);
                if let Some(p) = self.title_pic(m, text, s, i, state) {
                    out.insert(p.id);
                }
            }
        }
        out
    }

    /// The picture ids on screen now.
    pub fn picture_ids_on_screen(&self, m: &Metrics, wall: &Wall) -> HashSet<u64> {
        self.on_screen(m, wall).into_iter().flat_map(|(s, _, r)| r.filter_map(move |i| self.picture_id(s, i))).collect()
    }

    fn wanted_slots(&self, m: &Metrics, wall: &Wall, still: bool, cap: usize) -> Vec<Slot> {
        let cur = wall.current();
        let mut first_rows = Vec::new();
        let mut other_rows = Vec::new();
        for (s, _, on) in self.on_screen(m, wall) {
            let n = self.rows[s].spines.len();
            let mid = (m.w / 2.0 - wall.scroll(s).x) / m.pitch;
            let near = |i: &usize| ((*i as f32 + 0.5) - mid).abs();
            let mut order: Vec<usize> = on.clone().collect();
            order.sort_by(|a, b| near(a).total_cmp(&near(b)));
            if still && s == cur {
                let room = cap.saturating_sub(BUDGET_MARGIN).saturating_sub(on.len()) / 2;
                let ahead = ((AHEAD_SCREENS * m.w / m.pitch).ceil() as usize).min(room);
                let lo = on.start.saturating_sub(ahead);
                let hi = (on.end + ahead).min(n);
                let mut more: Vec<usize> = (lo..on.start).chain(on.end..hi).collect();
                more.sort_by(|a, b| near(a).total_cmp(&near(b)));
                order.extend(more);
            }
            let row = order.into_iter().map(|i| (s, i));
            if s == cur {
                first_rows.extend(row);
            } else {
                other_rows.extend(row);
            }
        }
        first_rows.extend(other_rows);
        first_rows.truncate(cap.saturating_sub(BUDGET_MARGIN).max(1));
        first_rows
    }

    /// The first spine on `shelf` whose title is too long for its box (it marquees).
    pub fn first_marquee(&self, m: &Metrics, text: &mut Text, shelf: usize) -> Option<usize> {
        (0..self.rows.get(shelf)?.spines.len()).find(|i| self.title_pic(m, text, shelf, *i, TitleState::Normal).is_some_and(|p| p.marquee.is_some()))
    }

    /// The spine under (x, y) on any row in view; not a bookend, not the gap beside a spine.
    pub fn hit(&self, m: &Metrics, wall: &Wall, x: f32, y: f32) -> Option<&Item> {
        self.hit_slot(m, wall, None, x, y).map(|(s, i)| &self.rows[s].spines[i].item)
    }

    /// The spine under (x, y) as last drawn — parted around an open one, which is behind its case
    /// — skipping bookends (F-38).
    pub fn hit_slot(&self, m: &Metrics, wall: &Wall, open: Option<(usize, &crate::open::Pose)>, x: f32, y: f32) -> Option<(usize, usize)> {
        for (s, top, range) in self.on_screen(m, wall) {
            let sx = wall.scroll(s).x;
            for i in range {
                let it = &self.rows[s].spines[i].item;
                if it.bookend {
                    continue;
                }
                if lift_at(wall, open, s, i, m).is_some_and(|l| self.rect(m, i, top, sx, l).contains(x, y)) {
                    return Some((s, i));
                }
            }
        }
        None
    }

    /// The spine of shelf `s` nearest x (its centre), skipping bookends: what the bench opens.
    pub fn nearest_slot(&self, m: &Metrics, wall: &Wall, s: usize, x: f32) -> Option<usize> {
        let row = self.rows.get(s)?;
        let n = row.spines.len();
        if n == 0 {
            return None;
        }
        let at = ((x - wall.scroll(s).x - m.pitch / 2.0) / m.pitch).round().clamp(0.0, (n - 1) as f32) as usize;
        (0..n).flat_map(|d| [at.checked_add(d), at.checked_sub(d)]).flatten().find(|&i| i < n && !row.spines[i].item.bookend)
    }

    /// The item of spine `i` of shelf `s`, if there is one.
    pub fn item(&self, s: usize, i: usize) -> Option<&Item> {
        self.rows.get(s).and_then(|r| r.spines.get(i)).map(|sp| &sp.item)
    }

    /// Where an album (or any item) is shown, preferring the shelf in view, else the first shelf
    /// that has it (GlShelf.tsx: an album selected outside the wall). Never a bookend.
    pub fn find_spine(&self, id: &str, prefer: usize) -> Option<(usize, usize)> {
        let on = |s: usize| self.rows.get(s)?.spines.iter().position(|sp| !sp.item.bookend && sp.item.id == id).map(|i| (s, i));
        on(prefer).or_else(|| (0..self.rows.len()).find_map(on))
    }

    /// Where the item with this id is on shelf `s` now (after a refresh moved or removed it).
    pub fn index_of(&self, s: usize, id: &str) -> Option<usize> {
        self.rows.get(s)?.spines.iter().position(|sp| sp.item.id == id)
    }
}

fn on_screen(r: &Rect, m: &Metrics) -> bool {
    r.right() > 0.0 && r.x < m.w && r.bottom() > 0.0 && r.y < m.h
}

/// Shapes (origin at `(ox, oy)`) as flat quads, faded by `alpha`.
fn push_shapes(scene: &mut Scene, shapes: &[Shape], ox: f32, oy: f32, alpha: f32) {
    for sh in shapes {
        let corners = sh.corners.map(|[x, y]| [ox + x, oy + y]);
        let size = [corners[1][0] - corners[0][0], corners[2][1] - corners[0][1]];
        scene.push(Tex::White, Quad { corners, w: [1.0; 4], uv: [0.0, 0.0, 1.0, 1.0], colour: rgba(sh.colour, sh.alpha * alpha), radii: [sh.radius; 4], size, mask: None, stroke: 0.0 });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;
    use crate::input::Gesture;

    fn edge() -> Metrics {
        metrics(2560.0, 720.0, 1.0, "auto")
    }

    fn view() -> WallView {
        let d = crate::data::fixture_wall();
        WallView::new(d.settings, d.shelves)
    }

    fn view_with(settings: &str, kind: &str, items: &str) -> WallView {
        let st: ShelfResponse = serde_json::from_str(settings).unwrap();
        let items: Vec<Item> = serde_json::from_str(items).unwrap();
        WallView::new(st, vec![ShelfRow { kind: kind.into(), label: kind.into(), count: items.len(), items }])
    }

    fn shelf_of(v: &WallView, kind: &str) -> usize {
        v.rows().iter().position(|r| r.kind == kind).unwrap()
    }

    fn wall_on(v: &WallView, shelf: usize) -> Wall {
        let mut w = Wall::new(&v.counts());
        let m = edge();
        for _ in 0..shelf {
            w.key_down();
        }
        for _ in 0..200 {
            w.step(0.05, &m);
        }
        w
    }

    fn draw_with(v: &WallView, w: &Wall, images: &dyn Fn(u64) -> bool, playing: Option<&PlayingRef>, now_ms: f64, board: Option<(Tex, [u32; 2])>) -> (Scene, Drawn) {
        let mut t = Text::new(1.0);
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let f = Frame { m: &edge(), wall: w, playing, now_ms, board, ambient: None, title_ink: &|_| None, open: None };
        let d = v.scene(&f, images, &mut t, None, &mut s);
        (s, d)
    }

    fn draw(v: &WallView, w: &Wall, images: &dyn Fn(u64) -> bool) -> Scene {
        draw_with(v, w, images, None, 0.0, None).0
    }

    fn quads_of(s: &Scene, tex: Tex) -> Vec<Quad> {
        s.batches().iter().filter(|b| b.tex == tex).flat_map(|b| b.range.clone()).map(|i| s.quads()[i as usize]).collect()
    }

    fn spine_quads(s: &Scene) -> Vec<Quad> {
        s.quads().iter().filter(|q| q.radii[0] == SPINE_RADIUS).copied().collect()
    }

    /// Spine 10 of the albums shelf opened and turned (2000 ms in), the wall scrolled as the open says.
    fn opened(v: &WallView) -> (Wall, crate::open::Pose) {
        let m = edge();
        let mut w = wall_on(v, 0);
        let mut o = crate::open::Open::tap(0, 10, &m, w.scroll(0).x, 0.0, false);
        o.ready(0.0);
        let p = o.step(2000.0);
        w.set_scroll(0, p.scroll_x);
        (w, p)
    }
    fn draw_open(v: &WallView, w: &Wall, p: &crate::open::Pose) -> Scene {
        let mut t = Text::new(1.0);
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let f = Frame { m: &edge(), wall: w, playing: None, now_ms: 0.0, board: None, ambient: None, title_ink: &|_| None, open: Some((0, *p)) };
        v.scene(&f, &|_| false, &mut t, None, &mut s);
        s
    }

    #[test]
    fn the_tapped_spine_hides_and_its_right_neighbours_part() {
        let v = view();
        let m = edge();
        let (w, p) = opened(&v);
        let sc = draw_open(&v, &w, &p);
        let lefts: Vec<f32> = spine_quads(&sc).iter().map(|q| q.corners[0][0]).collect();
        let at = |i: usize, push: f32| spine_cx(&m, i, p.scroll_x) - m.spine_w / 2.0 + push;
        let has = |x: f32| lefts.iter().any(|l| (l - x).abs() < 1.0);
        assert!(has(at(9, 0.0)), "the left neighbour stays put");
        assert!(!has(at(10, 0.0)), "the tapped spine is the case's now");
        assert!(p.push_right > 1000.0 && (!has(at(11, 0.0))), "the right one has moved");
        assert!(sc.elements().iter().filter(|e| e.testid == "spine").all(|e| e.key != v.rows()[0].spines[10].item.id), "and its title");
        // the spine under a tap is found where it is drawn
        let x11 = at(11, p.push_right) + m.spine_w / 2.0;
        assert_eq!(v.hit_slot(&m, &w, Some((0, &p)), x11, 300.0), Some((0, 11)));
        assert_eq!(v.hit_slot(&m, &w, Some((0, &p)), at(10, 0.0) + m.spine_w / 2.0, 300.0), None, "nothing where the tapped one was");
    }

    #[test]
    fn a_picture_past_the_end_is_none() {
        // review C: a late detail asked for the spine of an open that had left the shelf (panic)
        let v = view();
        assert!(v.picture_id(0, 100_000).is_none());
        assert!(v.picture_id(99, 0).is_none());
    }

    #[test]
    fn the_spine_nearest_a_point_skips_bookends() {
        // the bench opens "the spine at half the screen" even when that point falls in a gap
        let v = view_with(r#"{"bookendStyle":"neon","albumSort":"genre"}"#, "albums", r#"[{"id":"h1:a","kind":"albums","title":"A"},{"id":"bookend:rock","kind":"albums","title":"Rock","bookend":true},{"id":"h1:b","kind":"albums","title":"B"}]"#);
        let m = edge();
        let w = wall_on(&v, 0);
        let near0 = spine_cx(&m, 0, w.scroll(0).x) + m.pitch * 0.4;
        assert_eq!(v.nearest_slot(&m, &w, 0, near0), Some(0), "in the gap, nearer the first");
        assert_eq!(v.nearest_slot(&m, &w, 0, spine_cx(&m, 1, w.scroll(0).x)), Some(2), "past the bookend");
    }

    #[test]
    fn a_tapped_bookend_opens_nothing() {
        let v = view_with(r#"{"bookendStyle":"neon","albumSort":"genre"}"#, "albums", r#"[{"id":"bookend:rock","kind":"albums","title":"Rock","bookend":true},{"id":"h1:a","kind":"albums","title":"A"}]"#);
        let m = edge();
        let w = wall_on(&v, 0);
        let x0 = spine_cx(&m, 0, w.scroll(0).x);
        assert_eq!(v.hit_slot(&m, &w, None, x0, 300.0), None, "F-38: bookends are skipped");
        assert_eq!(v.hit_slot(&m, &w, None, spine_cx(&m, 1, w.scroll(0).x), 300.0), Some((0, 1)));
    }

    #[test]
    fn no_hover_lift_while_open() {
        let v = view();
        let m = edge();
        let (mut w, p) = opened(&v);
        let x = spine_cx(&m, 4, p.scroll_x);
        for _ in 0..40 {
            w.hover(Some(x), 0.05, &m, &|_, _| false);
        }
        let sc = draw_open(&v, &w, &p);
        let tops: Vec<f32> = spine_quads(&sc).iter().map(|q| q.corners[0][1]).collect();
        assert!(tops.iter().all(|t| (t - tops[0]).abs() < 0.5), "every spine stands on the board: {tops:?}");
    }

    #[test]
    fn every_shelf_kind_draws_its_spines() {
        let v = view();
        let m = edge();
        for (s, row) in v.rows().iter().enumerate() {
            let sc = draw(&v, &wall_on(&v, s), &|_| true);
            assert_eq!(sc.elements().len(), visible(&m, row.spines.len(), 0.0).len(), "{}", row.kind);
            assert!(sc.elements().iter().all(|e| e.state["shelf"] == row.kind.as_str()));
        }
        // playlists: the mosaic as its picture
        let pl = shelf_of(&v, "playlists");
        let mosaic = v.rows()[pl].spines.iter().position(|s| matches!(s.look, SpineLook::Mosaic { .. })).unwrap();
        let sc = draw(&v, &wall_on(&v, pl), &|_| true);
        assert!(sc.batches().iter().any(|b| Some(b.tex) == v.picture_id(pl, mosaic).map(Tex::Image)));
        // radio: the logo picture
        let ra = shelf_of(&v, "radio");
        let logo = v.rows()[ra].spines.iter().position(|s| matches!(s.look, SpineLook::Logo { .. })).unwrap();
        assert!(v.rows()[ra].spines[logo].pic.as_ref().unwrap().1.starts_with("logo:"));
        let sc = draw(&v, &wall_on(&v, ra), &|_| true);
        assert!(sc.batches().iter().any(|b| Some(b.tex) == v.picture_id(ra, logo).map(Tex::Image)));
        // podcasts: textures and bookends
        let po = shelf_of(&v, "podcasts");
        let sc = draw(&v, &wall_on(&v, po), &|_| true);
        assert!(sc.elements().iter().any(|e| e.testid == "bookend"));
        assert!(sc.elements().iter().any(|e| e.testid == "spine"));
    }

    #[test]
    fn a_picture_still_coming_is_grey_and_a_drawn_spine_is_its_colour() {
        let v = view_with("{}", "playlists", r#"[{"id":"playlist:9","kind":"playlists","title":"A","covers":[{"id":"h1:a"}]},{"id":"playlist:1","kind":"playlists","title":"B"}]"#);
        let fills: Vec<[f32; 4]> = spine_quads(&draw(&v, &wall_on(&v, 0), &|_| false)).iter().map(|q| q.colour).collect();
        assert_eq!(fills[0], rgba(crate::look::PLACEHOLDER_GREY, 1.0));
        assert_eq!(fills[1], rgba(crate::look::seeded_fill("playlist:1"), 1.0));
        let mut loaded = spine_quads(&draw(&v, &wall_on(&v, 0), &|_| true));
        loaded.sort_by(|a, b| a.corners[0][0].total_cmp(&b.corners[0][0])); // by where they stand, not draw order
        assert_eq!(loaded[1].colour, rgba(crate::look::seeded_fill("playlist:1"), 1.0), "a drawn spine has no picture");
    }

    #[test]
    fn bookends_are_drawn_unless_the_style_is_none() {
        let items = r#"[{"id":"b:1","kind":"podcasts","title":"Comedy","bookend":true},{"id":"podcast:1","kind":"podcasts","title":"Show","artHash":"x"}]"#;
        let v = view_with(r#"{"bookendStyle":"neon"}"#, "podcasts", items);
        assert_eq!(v.counts(), vec![2]);
        let sc = draw(&v, &wall_on(&v, 0), &|_| false);
        let pink = rgba([0xff, 0x3f, 0xa4], 0.85);
        assert_eq!(sc.quads().iter().filter(|q| q.colour == pink).count(), 4, "the neon tube");
        let none = view_with(r#"{"bookendStyle":"none"}"#, "podcasts", items);
        assert_eq!(none.counts(), vec![1]);
        assert!(draw(&none, &wall_on(&none, 0), &|_| false).elements().iter().all(|e| e.testid == "spine"));
    }

    #[test]
    fn an_unavailable_spine_is_faint() {
        let v = view_with("{}", "albums", r#"[{"id":"h1:a","kind":"albums","title":"A","unavailable":true},{"id":"h1:b","kind":"albums","title":"B"}]"#);
        let spines = spine_quads(&draw(&v, &wall_on(&v, 0), &|_| true));
        assert_eq!((spines[0].colour[3], spines[1].colour[3]), (0.42, 1.0));
        let grey = spine_quads(&draw(&v, &wall_on(&v, 0), &|_| false));
        assert_eq!(grey[0].colour[3], 0.42, "its placeholder too");
    }

    #[test]
    fn the_board_is_under_every_visible_row() {
        let mut d = crate::data::fixture_wall();
        d.settings.board = "oak".into();
        let v = WallView::new(d.settings.clone(), d.shelves.clone());
        let m = edge();
        let mut w = Wall::new(&v.counts());
        w.on(Gesture::Press { x: 0.0, y: 0.0 }, &m);
        w.on(Gesture::DragV { dy: -360.0 }, &m);
        let (sc, _) = draw_with(&v, &w, &|_| true, None, 0.0, Some((Tex::Image(77), [1024, 1024])));
        let boards = quads_of(&sc, Tex::Image(77));
        assert_eq!(boards.len(), 2);
        let foot = m.shelf_gap + m.spine_h;
        assert_eq!(boards[0].corners[0], [0.0, -360.0 + foot]);
        assert_eq!(boards[1].corners[0], [0.0, 360.0 + foot]);
        assert_eq!(boards[0].corners[3], [m.w, -360.0 + foot + m.shelf_gap]);
        assert!((boards[0].uv[2] - m.w / (1024.0 * 0.13)).abs() < 1e-3, "tiled at 0.13");
        assert_eq!(sc.quads().iter().filter(|q| q.colour == [1.0, 1.0, 1.0, 0.22]).count(), 2, "a light edge on each");
        let (none, _) = draw_with(&v, &w, &|_| true, None, 0.0, None);
        assert!(quads_of(&none, Tex::Image(77)).is_empty());
        d.settings.board = "none".into();
        let bare = WallView::new(d.settings, d.shelves);
        let (sc, _) = draw_with(&bare, &w, &|_| true, None, 0.0, Some((Tex::Image(77), [1024, 1024])));
        assert!(quads_of(&sc, Tex::Image(77)).is_empty(), "\"none\": the spines stand on the bare ground");
    }

    #[test]
    fn the_board_stands_in_front_of_the_spines() {
        let mut d = crate::data::fixture_wall();
        d.settings.board = "white".into();
        let v = WallView::new(d.settings, d.shelves);
        let (sc, _) = draw_with(&v, &wall_on(&v, 0), &|_| true, None, 0.0, Some((Tex::Image(77), [1024, 1024])));
        let first_board = sc.quads().iter().position(|q| q.uv[2] > 1.0).unwrap();
        let last_spine = sc.quads().iter().rposition(|q| q.radii[0] == SPINE_RADIUS).unwrap();
        assert!(first_board > last_spine);
    }

    #[test]
    fn the_playing_spine_has_the_eq_mark_and_a_green_title() {
        let v = view();
        let w = wall_on(&v, 0);
        let first = v.spine(0, 0).item.id.clone();
        let p = PlayingRef { id: first.clone(), active: true };
        let (sc, d) = draw_with(&v, &w, &|_| false, Some(&p), 0.0, None);
        assert!(d.animating());
        assert_eq!(sc.elements()[0].state["playing"], true);
        assert_eq!(sc.elements()[1].state["playing"], false);
        let accent = rgba([0x7f, 0xc7, 0x9a], 1.0);
        assert_eq!(sc.quads().iter().filter(|q| q.colour == accent).count(), 3, "three bars");
        assert!(quads_of(&sc, Tex::Glyphs).iter().any(|q| q.colour[..3] == accent[..3]), "green plain letters while the bake comes");
        let paused = PlayingRef { id: first, active: false };
        let (_, d) = draw_with(&v, &w, &|_| false, Some(&paused), 0.0, None);
        assert!(!d.animating(), "a paused mark stands still");
        let (sc, d) = draw_with(&v, &w, &|_| false, None, 0.0, None);
        assert!(!d.animating());
        assert!(!sc.quads().iter().any(|q| q.colour == accent));
    }

    const LONG: &str = "A Title Far Too Long To Fit Along Even The Tallest Spine On This Whole Shelf Of Records Ever";

    #[test]
    fn a_marquee_title_is_clipped_to_its_box_and_moves_with_time() {
        let v = view_with(r#"{"titleDir":"down"}"#, "albums", &format!(r#"[{{"id":"h1:a","kind":"albums","title":"{LONG}"}}]"#));
        let w = wall_on(&v, 0);
        let mut t = Text::new(1.0);
        let jobs = v.title_jobs(&edge(), &w, &mut t, None, true, 200);
        assert!(TitleSpec::from_path(&jobs[0].path).unwrap().full, "baked whole for the marquee");
        let len = title_len(edge().spine_h);
        assert!(jobs[0].h as f32 > len);
        let id = jobs[0].id;
        let mut sc = Scene::new([0.0; 4]);
        let mut at = |ms: f64| {
            sc.reset([0.0; 4]);
            let f = Frame { m: &edge(), wall: &w, playing: None, now_ms: ms, board: None, ambient: None, title_ink: &|_| None, open: None };
            let d = v.scene(&f, &|i| i == id, &mut t, None, &mut sc);
            assert!(d.animating());
            let b = sc.batches().into_iter().find(|b| b.tex == Tex::Image(id)).unwrap();
            (sc.quads()[b.range.start as usize].corners[0][1], b.clip.unwrap())
        };
        let (start, clip) = at(0.0);
        assert_eq!(clip.h, len);
        assert!((start - (clip.y + 4.0)).abs() <= 1.0, "rests 4 px past its start: {start} vs {}", clip.y);
        let (later, _) = at(2000.0);
        assert!(later < start - 20.0, "slides on: {later} vs {start}");
    }

    #[test]
    fn a_title_that_fits_never_moves() {
        let v = view_with("{}", "albums", r#"[{"id":"h1:a","kind":"albums","title":"Blue"}]"#);
        let w = wall_on(&v, 0);
        let mut t = Text::new(1.0);
        let id = v.title_jobs(&edge(), &w, &mut t, None, true, 200)[0].id;
        let (sc, d) = draw_with(&v, &w, &|i| i == id, None, 0.0, None);
        assert!(!d.animating());
        assert!(sc.batches().iter().find(|b| b.tex == Tex::Image(id)).unwrap().clip.is_none());
    }

    #[test]
    fn a_title_keeps_its_old_picture_until_the_new_state_is_baked() {
        let v = view();
        let w = wall_on(&v, 0);
        let mut t = Text::new(1.0);
        let normal = v.title_pic(&edge(), &mut t, 0, 0, TitleState::Normal).unwrap().id;
        let playing = v.title_pic(&edge(), &mut t, 0, 0, TitleState::Playing).unwrap().id;
        assert_ne!(normal, playing);
        draw_with(&v, &w, &|i| i == normal, None, 0.0, None);
        let p = PlayingRef { id: v.spine(0, 0).item.id.clone(), active: true };
        let (sc, _) = draw_with(&v, &w, &|i| i == normal, Some(&p), 16.0, None);
        assert!(sc.batches().iter().any(|b| b.tex == Tex::Image(normal)), "no flash to plain letters");
        assert!(v.shown_titles().contains(&normal));
    }

    #[test]
    fn hover_lifts_the_spine_in_the_scene() {
        let v = view();
        let m = edge();
        let mut w = wall_on(&v, 0);
        for _ in 0..120 {
            w.hover(Some(5.0 * m.pitch + 30.0), 1.0 / 60.0, &m, &|s, i| v.is_bookend(s, i));
        }
        let sc = draw(&v, &w, &|_| false);
        let r = sc.elements()[5].rect;
        assert!(r.h > m.spine_h && r.y < m.shelf_gap, "{r:?}");
        assert!(sc.elements()[6].rect.x > spine_cx(&m, 6, 0.0) - m.spine_w / 2.0 + 1.0, "pushed aside");
    }

    #[test]
    fn the_synthetic_spines_replace_themselves() {
        let mut v = view();
        let pl = shelf_of(&v, "playlists");
        let n = v.rows()[pl].spines.len();
        let d = crate::data::fixture_wall();
        let items = crate::data::synthetic_items(&Default::default(), &d.top);
        assert!(v.set_synthetic(items.clone()));
        assert_eq!(v.rows()[pl].spines.len(), n + 2);
        assert!(!v.set_synthetic(items));
        let one = crate::server::model::PlayerState::from_value(&serde_json::json!({"status":"playing","index":0,"current":{"workId":"t","albumWorkId":"h1:z"},"queue":[{"workId":"t"}]}));
        assert!(v.set_synthetic(crate::data::synthetic_items(&one, &d.top)));
        assert_eq!(v.rows()[pl].spines.len(), n + 2);
        assert_eq!(v.rows()[pl].spines[0].item.subtitle, "1 track");
    }

    #[test]
    fn filtering_applies_to_every_shelf_queue_and_top20_included() {
        let mut v = view();
        let d = crate::data::fixture_wall();
        v.set_synthetic(crate::data::synthetic_items(&Default::default(), &d.top));
        let all = v.counts();
        let pl = shelf_of(&v, "playlists");
        assert!(v.set_query("top 20"));
        let c = v.counts();
        assert_eq!(c[pl], 1, "Top 20 Played is kept");
        assert_eq!(v.rows()[pl].spines[0].item.id, "top20:");
        assert!(c.iter().zip(&all).all(|(a, b)| a <= b));
        assert!(!v.set_query("Top 20"), "the same words change nothing");
        // the queue's spine moves with the player and stays filtered
        let one = crate::server::model::PlayerState::from_value(&serde_json::json!({"status":"playing","index":0,"current":{"workId":"t","albumWorkId":"h1:z"},"queue":[{"workId":"t"}]}));
        v.set_synthetic(crate::data::synthetic_items(&one, &d.top));
        assert_eq!(v.counts()[pl], 1);
        assert!(v.set_query("play queue"));
        assert_eq!(v.rows()[pl].spines[0].item.id, "queue:");
        assert!(v.set_query("zzzz"));
        assert!(v.counts().iter().all(|&n| n == 0));
        assert!(v.set_query(""));
        assert_eq!(v.counts(), all);
    }

    #[test]
    fn an_album_with_a_matching_song_is_kept_until_the_query_changes() {
        let mut v = view();
        let albums = shelf_of(&v, "albums");
        let id = v.rows()[albums].spines.iter().find(|s| !s.item.bookend).unwrap().item.id.clone();
        assert!(v.set_query("zzzz"));
        assert_eq!(v.counts()[albums], 0);
        assert!(v.set_song_hits("zzzz", [id.clone()].into_iter().collect()), "the answer for the query shown");
        assert!(v.rows()[albums].spines.iter().any(|s| s.item.id == id), "kept for its song");
        assert!(!v.set_song_hits("zzz", [id.clone()].into_iter().collect()), "an answer for an older query is dropped");
        assert!(v.set_query("zzzzz"));
        assert_eq!(v.counts()[albums], 0, "a new query drops the old song hits");
        assert!(v.set_query(""));
        assert!(!v.set_song_hits("", [id].into_iter().collect()), "no query, no hits");
    }

    #[test]
    fn find_spine_prefers_the_shelf_in_view() {
        let v = view();
        let (albums, recent, radio) = (shelf_of(&v, "albums"), shelf_of(&v, "recent"), shelf_of(&v, "radio"));
        let id = v.rows()[recent].spines.iter().find(|s| v.index_of(albums, &s.item.id).is_some()).expect("an album on both").item.id.clone();
        let (ia, ir) = (v.index_of(albums, &id).unwrap(), v.index_of(recent, &id).unwrap());
        assert_eq!(v.find_spine(&id, recent), Some((recent, ir)));
        assert_eq!(v.find_spine(&id, albums), Some((albums, ia)));
        // not on the shelf in view: the first shelf that has it
        assert_eq!(v.find_spine(&id, radio), Some((albums.min(recent), if albums < recent { ia } else { ir })));
        assert_eq!(v.find_spine("h1:nowhere", albums), None);
    }

    #[test]
    fn a_spine_that_stays_in_its_slot_keeps_its_marquee_clock() {
        // review A minor: every queue change restarted every marquee on the Playlists shelf
        let mut v = view();
        let d = crate::data::fixture_wall();
        v.set_synthetic(crate::data::synthetic_items(&Default::default(), &d.top));
        let (pl, albums) = (shelf_of(&v, "playlists"), shelf_of(&v, "albums"));
        let last = v.rows()[pl].spines.len() - 1;
        v.marquee_since.borrow_mut().insert((pl, last), 100.0);
        v.marquee_since.borrow_mut().insert((pl, 0), 100.0);
        v.marquee_since.borrow_mut().insert((albums, 3), 100.0);
        let one = crate::server::model::PlayerState::from_value(&serde_json::json!({"status":"playing","index":0,"current":{"workId":"t","albumWorkId":"h1:z"},"queue":[{"workId":"t"}]}));
        assert!(v.set_synthetic(crate::data::synthetic_items(&one, &d.top)));
        let m = v.marquee_since.borrow().clone();
        assert!(m.contains_key(&(pl, last)) && m.contains_key(&(albums, 3)), "unchanged spines keep theirs");
        assert!(!m.contains_key(&(pl, 0)), "the queue's spine changed: its clock goes");
        // a query that moves the albums shelf's spines drops theirs
        v.set_query("zzqq");
        assert!(!v.marquee_since.borrow().contains_key(&(albums, 3)));
    }

    #[test]
    fn hit_finds_the_spine_under_the_finger_not_the_gap_or_a_bookend() {
        let v = view();
        let m = edge();
        let w = wall_on(&v, 0);
        assert_eq!(v.hit(&m, &w, 36.0, 300.0).map(|a| a.id.clone()), Some(v.spine(0, 0).item.id.clone()));
        assert!(v.hit(&m, &w, 70.0, 300.0).is_none(), "the gap between spines");
        assert!(v.hit(&m, &w, 36.0, 10.0).is_none(), "above the spines");
        let po = shelf_of(&v, "podcasts");
        assert!(v.spine(po, 0).item.bookend);
        assert!(v.hit(&m, &wall_on(&v, po), 36.0, 300.0).is_none(), "a bookend is not opened");
    }

    #[test]
    fn still_frames_ask_two_screens_ahead_on_the_shelf_in_view() {
        let v = view();
        let m = edge();
        let w = wall_on(&v, 0);
        let moving = v.wanted(&m, &w, false, 200);
        let still = v.wanted(&m, &w, true, 200);
        assert_eq!(moving.len(), visible(&m, v.rows()[0].spines.len(), 0.0).len());
        assert!(still.len() > moving.len() + 50);
        assert!(still.len() <= 200 - 16);
        assert_eq!((still[0].w, still[0].h), (61, 676));
    }

    #[test]
    fn between_shelves_both_rows_want_their_pictures_the_shelf_in_view_first() {
        let v = view();
        let m = edge();
        let mut w = Wall::new(&v.counts());
        w.on(Gesture::Press { x: 0.0, y: 0.0 }, &m);
        w.on(Gesture::DragV { dy: -400.0 }, &m);
        assert_eq!(w.current(), 1);
        let jobs = v.wanted(&m, &w, false, 200);
        let ids: HashSet<u64> = jobs.iter().map(|j| j.id).collect();
        assert!(ids.contains(&v.picture_id(0, 0).unwrap()));
        assert!(ids.contains(&v.picture_id(1, 0).unwrap()));
        let row1: HashSet<u64> = (0..v.rows()[1].spines.len()).filter_map(|i| v.picture_id(1, i)).collect();
        assert!(row1.contains(&jobs[0].id));
    }

    #[test]
    fn an_empty_wall_draws_nothing_and_wants_nothing() {
        let v = WallView::new(serde_json::from_str("{}").unwrap(), vec![]);
        let w = Wall::new(&v.counts());
        assert!(draw(&v, &w, &|_| false).elements().is_empty());
        assert!(v.wanted(&edge(), &w, true, 200).is_empty());
        assert!(v.hit(&edge(), &w, 36.0, 300.0).is_none());
        let e = view_with("{}", "radio", "[]");
        assert!(draw(&e, &Wall::new(&e.counts()), &|_| false).elements().is_empty());
    }

    #[test]
    fn titles_alike_share_one_baked_picture() {
        let v = view_with("{}", "albums", r#"[{"id":"a","kind":"albums","title":"Greatest Hits"},{"id":"b","kind":"albums","title":"Greatest Hits"},{"id":"c","kind":"albums","title":"Gold"}]"#);
        let mut t = Text::new(1.0);
        assert_eq!(v.title_jobs(&edge(), &Wall::new(&v.counts()), &mut t, None, true, 200).len(), 2);
    }

    #[test]
    fn a_named_bookend_has_its_label_and_an_unnamed_one_none() {
        let items = r#"[{"id":"b:1","kind":"podcasts","title":"Comedy","bookend":true},{"id":"b:2","kind":"podcasts","title":"","bookend":true}]"#;
        let v = view_with(r#"{"bookendStyle":"brass"}"#, "podcasts", items);
        let mut t = Text::new(1.0);
        let jobs = v.title_jobs(&edge(), &Wall::new(&v.counts()), &mut t, None, true, 200);
        assert_eq!(jobs.len(), 1);
        let spec = TitleSpec::from_path(&jobs[0].path).unwrap();
        assert_eq!(spec.bookend.as_deref(), Some("brass"));
        assert_eq!(spec.len, title_len(edge().spine_h * 0.8));
    }

    #[test]
    fn plain_letters_sit_where_the_baked_title_will() {
        let v = view_with(r#"{"titleDir":"down"}"#, "albums", r#"[{"id":"a","kind":"albums","title":"AB"}]"#);
        let m = edge();
        let sc = draw(&v, &wall_on(&v, 0), &|_| false);
        let len = title_len(m.spine_h);
        let mut t = Text::new(1.0);
        let laid = t.layout("AB", &crate::text::Style { size: 13.0, weight: 400, letter_spacing_em: 0.08, uppercase: true, colour: [1.0; 4], family: None }, Some(len));
        let box_top = ((m.shelf_gap + m.spine_h / 2.0) - len / 2.0).round();
        let mut t2 = Text::new(1.0);
        let r = t2.raster(&laid, [255, 255, 255]);
        let first_col = (0..r.width()).find(|x| (0..r.height()).any(|y| r.get_pixel(*x, y)[3] > 0)).unwrap();
        let x0 = crate::titles::ink_left(len as u32, laid.width.ceil() as u32) as f32 - t2.raster_left as f32;
        let start = box_top + x0 + first_col as f32;
        let top = quads_of(&sc, Tex::Glyphs).iter().flat_map(|q| q.corners).map(|c| c[1]).fold(f32::MAX, f32::min);
        assert!((top - start).abs() <= 1.0, "letters start at {top}, the baked title at {start}");
    }

    fn glow_area(v: &WallView, w: &Wall) -> (f32, Vec<Quad>) {
        let mut t = Text::new(1.0);
        let mut s = Scene::new([0.0; 4]);
        let f = Frame { m: &edge(), wall: w, playing: None, now_ms: 0.0, board: None, ambient: Some((Tex::Image(9), [1.0, 0.0, 0.0, 0.18])), title_ink: &|_| None, open: None };
        v.scene(&f, &|_| true, &mut t, None, &mut s);
        let q = quads_of(&s, Tex::Image(9));
        (q.iter().map(|q| q.size[0] * q.size[1]).sum(), q)
    }

    #[test]
    fn the_glow_is_drawn_only_where_no_spine_hides_it() {
        // a full screen of it cost the Pi 4 a frame in five (split C bench): only the gaps
        let v = view();
        let m = edge();
        let screen = m.w * m.h;
        let (full, quads) = glow_area(&v, &wall_on(&v, 0));
        assert!(full < 0.3 * screen, "{} of the screen", full / screen);
        assert!(full > 0.1 * screen, "the bands and the gaps: {}", full / screen);
        // each piece samples the gradient where it sits on the screen
        for q in &quads {
            let [x0, y0] = q.corners[0];
            assert!((q.uv[0] - x0 / m.w).abs() < 1e-4 && (q.uv[1] - y0 / m.h).abs() < 1e-4);
            assert_eq!(q.colour, [1.0, 0.0, 0.0, 0.18]);
        }
        // drawn before (under) the spines
        let (_, _) = glow_area(&v, &wall_on(&v, 0));
        let mut t = Text::new(1.0);
        let mut s = Scene::new([0.0; 4]);
        let w = wall_on(&v, 0);
        let f = Frame { m: &m, wall: &w, playing: None, now_ms: 0.0, board: None, ambient: Some((Tex::Image(9), [1.0; 4])), title_ink: &|_| None, open: None };
        v.scene(&f, &|_| true, &mut t, None, &mut s);
        let last_glow = s.batches().iter().rposition(|b| b.tex == Tex::Image(9)).unwrap();
        let first_spine = s.batches().iter().position(|b| b.tex != Tex::Image(9)).unwrap();
        assert!(last_glow < first_spine);
    }

    #[test]
    fn an_empty_shelf_glows_all_over() {
        let v = view_with("{}", "radio", "[]");
        let m = edge();
        let (area, _) = glow_area(&v, &Wall::new(&v.counts()));
        assert!((area - m.w * m.h).abs() < 1.0, "{area}");
        let short = view_with("{}", "radio", r#"[{"id":"station:1","kind":"radio","title":"A"}]"#);
        let (area, _) = glow_area(&short, &Wall::new(&short.counts()));
        assert!((area - (m.w * m.h - m.spine_w * m.spine_h)).abs() < 2.0, "all but the one spine: {area}");
    }

    #[test]
    fn a_faint_or_lifted_spine_lets_the_glow_through() {
        let v = view_with("{}", "albums", r#"[{"id":"h1:a","kind":"albums","title":"A","unavailable":true},{"id":"h1:b","kind":"albums","title":"B"}]"#);
        let m = edge();
        let (area, _) = glow_area(&v, &Wall::new(&v.counts()));
        assert!((area - (m.w * m.h - m.spine_w * m.spine_h)).abs() < 2.0, "only the solid spine hides it: {area}");
    }

    #[test]
    fn a_bookend_name_sits_in_the_middle_of_its_face() {
        // pixiRenderer.ts: cy = spineBottom - labelH/2
        let v = view_with(r#"{"bookendStyle":"brass","titleDir":"down"}"#, "podcasts", r#"[{"id":"b:1","kind":"podcasts","title":"Comedy","bookend":true}]"#);
        let m = edge();
        let sc = draw(&v, &wall_on(&v, 0), &|_| false);
        let ys: Vec<f32> = quads_of(&sc, Tex::Glyphs).iter().flat_map(|q| q.corners).map(|c| c[1]).collect();
        let mid = (ys.iter().cloned().fold(f32::MAX, f32::min) + ys.iter().cloned().fold(f32::MIN, f32::max)) / 2.0;
        let foot = m.shelf_gap + m.spine_h;
        let want = foot - m.spine_h * 0.8 / 2.0;
        assert!((mid - want).abs() < 2.5, "name centred at {mid}, face at {want}");
    }

    #[test]
    fn animations_off_screen_ask_for_no_frames() {
        let items = format!(r#"[{{"id":"h1:a","kind":"albums","title":"{LONG}"}}{}]"#, (0..60).map(|i| format!(r#",{{"id":"h1:{i}","kind":"albums","title":"x{i}"}}"#)).collect::<String>());
        let v = view_with("{}", "albums", &items);
        let m = edge();
        let mut w = wall_on(&v, 0);
        // the long, playing title scrolled just past the left edge, still inside the cull margin
        w.jump_to(0, 2, &m);
        let mut t = Text::new(1.0);
        let id = v.title_pic(&m, &mut t, 0, 0, TitleState::Playing).unwrap().id;
        let p = PlayingRef { id: "h1:a".into(), active: true };
        let (_, d) = draw_with(&v, &w, &|i| i == id, Some(&p), 0.0, None);
        assert!(!d.animating());
        let (_, d) = draw_with(&v, &wall_on(&v, 0), &|i| i == id, Some(&p), 0.0, None);
        assert!(d.animating(), "on screen it moves");
    }

    #[test]
    fn a_shelf_with_nothing_on_it_has_no_board() {
        let v = view_with(r#"{"board":"oak"}"#, "radio", "[]");
        let (sc, _) = draw_with(&v, &Wall::new(&v.counts()), &|_| true, None, 0.0, Some((Tex::Image(77), [1024, 1024])));
        assert!(quads_of(&sc, Tex::Image(77)).is_empty());
        let v = view_with(r#"{"board":"oak"}"#, "radio", r#"[{"id":"station:1","kind":"radio","title":"A"}]"#);
        let (sc, _) = draw_with(&v, &Wall::new(&v.counts()), &|_| true, None, 0.0, Some((Tex::Image(77), [1024, 1024])));
        assert_eq!(quads_of(&sc, Tex::Image(77)).len(), 1);
    }

    #[test]
    fn the_shelf_fills_in_from_the_middle_out() {
        // The owner, 2026-10-17: the spines appearing from the centre outward both ways is kept on purpose
        let v = view();
        let m = edge();
        let w = wall_on(&v, 0);
        let mid = m.w / 2.0;
        let dist: Vec<f32> = v
            .wanted(&m, &w, false, 200)
            .iter()
            .map(|j| (0..v.rows()[0].spines.len()).find(|i| v.picture_id(0, *i) == Some(j.id)).unwrap())
            .map(|i| (spine_cx(&m, i, 0.0) - mid).abs())
            .collect();
        assert!(dist.windows(2).all(|p| p[0] <= p[1] + 1e-3), "nearest the middle first");
        let still = v.wanted(&m, &w, true, 200);
        let on = visible(&m, v.rows()[0].spines.len(), 0.0).len();
        assert!(still.len() > on);
        assert_eq!(&still[..on], &v.wanted(&m, &w, false, 200)[..], "the screen first, then ahead");
    }

    #[test]
    fn a_title_is_drawn_only_where_it_has_ink() {
        let v = view_with(r#"{"titleDir":"down"}"#, "albums", r#"[{"id":"h1:a","kind":"albums","title":"19"}]"#);
        let w = wall_on(&v, 0);
        let mut t = Text::new(1.0);
        let id = v.title_jobs(&edge(), &w, &mut t, None, true, 200)[0].id;
        let mut s = Scene::new([0.0; 4]);
        let f = Frame { m: &edge(), wall: &w, playing: None, now_ms: 0.0, board: None, ambient: None, title_ink: &|i| (i == id).then_some((0.4, 0.6, title_len(edge().spine_h))), open: None };
        v.scene(&f, &|i| i == id, &mut t, None, &mut s);
        let q = quads_of(&s, Tex::Image(id))[0];
        let len = title_len(edge().spine_h);
        let h = q.corners[2][1] - q.corners[0][1];
        assert!((h - len * 0.2).abs() < 1.5, "{h} of {len}");
        assert!((q.uv[1] - 0.4).abs() < 1e-3 && (q.uv[3] - 0.6).abs() < 1e-3, "{:?}", q.uv);
    }

    #[test]
    fn the_test_port_sees_what_the_web_wall_tells_its_tests() {
        let items = r#"[{"id":"b:1","kind":"podcasts","title":"Comedy","bookend":true},{"id":"podcast:1","kind":"podcasts","title":"Show","artHash":"x","badge":"6 new","labelColour":"dark"}]"#;
        let v = view_with("{}", "podcasts", items);
        let p = PlayingRef { id: "podcast:1".into(), active: false };
        let (s, _) = draw_with(&v, &wall_on(&v, 0), &|_| false, Some(&p), 0.0, None);
        let b = s.elements().iter().find(|e| e.testid == "bookend").unwrap();
        assert_eq!(b.state["name"], "Comedy");
        let sp = s.elements().iter().find(|e| e.testid == "spine").unwrap();
        assert_eq!((sp.state["kind"].as_str(), sp.state["label"].as_str(), sp.state["badge"].as_str()), (Some("podcasts"), Some("dark"), Some("6 new")));
        assert_eq!((sp.state["playing"].as_bool(), sp.state["paused"].as_bool()), (Some(true), Some(true)));
        assert!(s.elements().iter().any(|e| e.testid == "now-eq"));
    }

    #[test]
    fn the_test_port_reads_the_ink_a_title_is_lettered_in() {
        // shelf.spec's "a dark label is actually dark": the letters' colour, not only the label
        let items = r#"[{"id":"h1:a","kind":"albums","title":"Pale","labelColour":"dark"},{"id":"h1:b","kind":"albums","title":"Deep","labelColour":"light"}]"#;
        let v = view_with("{}", "albums", items);
        let s = draw(&v, &wall_on(&v, 0), &|_| false);
        let ink = |id: &str| -> Vec<u64> {
            let e = s.elements().iter().find(|e| e.testid == "spine" && e.key == id).unwrap();
            e.state["ink"].as_array().unwrap().iter().map(|c| c.as_u64().unwrap()).collect()
        };
        assert!(ink("h1:a").iter().all(|c| *c < 90), "dark letters on a pale sleeve: {:?}", ink("h1:a"));
        assert!(ink("h1:b").iter().all(|c| *c > 200), "white letters on a dark one: {:?}", ink("h1:b"));
    }

    #[test]
    fn the_test_port_reads_how_a_spine_is_drawn() {
        // radio.spec's "a kept station gets a drawn spine, having no artwork"
        let items = r#"[{"id":"station:1","kind":"radio","title":"Kept"},{"id":"station:2","kind":"radio","title":"Logo","artHash":"x"}]"#;
        let v = view_with("{}", "radio", items);
        let s = draw(&v, &wall_on(&v, 0), &|_| false);
        let look = |id: &str| s.elements().iter().find(|e| e.testid == "spine" && e.key == id).unwrap().state["look"].clone();
        assert_eq!(look("station:1"), "drawn");
        assert_eq!(look("station:2"), "logo");
    }

    #[test]
    fn the_first_marquee_on_a_shelf_is_found() {
        let v = view_with("{}", "albums", &format!(r#"[{{"id":"a","kind":"albums","title":"Blue"}},{{"id":"b","kind":"albums","title":"{LONG}"}}]"#));
        assert_eq!(v.first_marquee(&edge(), &mut Text::new(1.0), 0), Some(1));
        let short = view_with("{}", "albums", r#"[{"id":"a","kind":"albums","title":"Blue"}]"#);
        assert_eq!(short.first_marquee(&edge(), &mut Text::new(1.0), 0), None);
    }

    #[test]
    fn a_title_too_long_for_a_texture_is_cut_where_one_ends() {
        // the picture asked for stops at the GPU's limit, and the marquee travels only that far
        let long = LONG.repeat(20);
        let v = view_with(r#"{"titleDir":"down"}"#, "albums", &format!(r#"[{{"id":"h1:a","kind":"albums","title":"{long}"}}]"#));
        let w = wall_on(&v, 0);
        let mut t = Text::new(1.0);
        let job = &v.title_jobs(&edge(), &w, &mut t, None, true, 200)[0];
        assert!(job.h as f32 <= MAX_LINE_PX && job.h > 3000, "{}", job.h);
        let p = v.title_pic(&edge(), &mut t, 0, 0, TitleState::Normal).unwrap();
        assert!(p.marquee.unwrap().travel <= MAX_LINE_PX / 2.0 + 4.0, "{:?}", p.marquee);
    }

    #[test]
    fn a_marquee_picture_is_drawn_at_its_own_length() {
        // the bake's own width, not the estimate it was asked for by
        let v = view_with(r#"{"titleDir":"down"}"#, "albums", &format!(r#"[{{"id":"h1:a","kind":"albums","title":"{LONG}"}}]"#));
        let w = wall_on(&v, 0);
        let mut t = Text::new(1.0);
        let id = v.title_jobs(&edge(), &w, &mut t, None, true, 200)[0].id;
        let mut s = Scene::new([0.0; 4]);
        let f = Frame { m: &edge(), wall: &w, playing: None, now_ms: 0.0, board: None, ambient: None, title_ink: &|i| (i == id).then_some((0.0, 1.0, 900.0)), open: None };
        v.scene(&f, &|i| i == id, &mut t, None, &mut s);
        let q = quads_of(&s, Tex::Image(id))[0];
        assert!((q.corners[2][1] - q.corners[0][1] - 900.0).abs() < 1.0);
    }

    #[test]
    fn half_the_pictures_still_coming_is_still_a_few_draws() {
        // grey placeholders between pictures, plain letters between baked titles: drawn kind by
        // kind, not in turn
        let v = view();
        let w = wall_on(&v, 0);
        let mut t = Text::new(1.0);
        let jobs = v.title_jobs(&edge(), &w, &mut t, None, false, 200);
        let pics: HashSet<u64> = v.wanted(&edge(), &w, false, 200).iter().step_by(2).map(|j| j.id).collect();
        let titles: HashSet<u64> = jobs.iter().step_by(2).map(|j| j.id).collect();
        let mut s = Scene::new([0.0; 4]);
        let f = Frame { m: &edge(), wall: &w, playing: None, now_ms: 0.0, board: None, ambient: None, title_ink: &|_| None, open: None };
        v.scene(&f, &|i| pics.contains(&i) || titles.contains(&i), &mut t, None, &mut s);
        let flips = s.batches().windows(2).filter(|b| (b[0].tex == Tex::White) != (b[1].tex == Tex::White) || (b[0].tex == Tex::Glyphs) != (b[1].tex == Tex::Glyphs)).count();
        assert!(flips <= 6, "{flips} changes of kind in {} batches", s.batches().len());
    }

    #[test]
    fn new_plain_titles_are_shaped_a_few_a_frame() {
        // titles that need shaping (right to left): a few new ones a frame
        let items: String = (0..60).map(|n| format!(r#"{{"id":"h1:{n}","kind":"albums","title":"שיר מספר {n}"}}"#)).collect::<Vec<_>>().join(",");
        let v = view_with("{}", "albums", &format!("[{items}]"));
        let w = wall_on(&v, 0);
        let mut t = Text::new(1.0);
        let frame = |t: &mut Text| {
            let before = t.shaped();
            let mut s = Scene::new([0.0; 4]);
            let f = Frame { m: &edge(), wall: &w, playing: None, now_ms: 0.0, board: None, ambient: None, title_ink: &|_| None, open: None };
            let d = v.scene(&f, &|_| false, t, None, &mut s);
            (t.shaped() - before, d.letters_waiting)
        };
        let (n, waiting) = frame(&mut t);
        assert!(n <= 8, "a frame shapes no more than 8 new titles: {n}");
        assert!(waiting, "and asks for the frames to draw the rest");
        for _ in 0..10 {
            frame(&mut t);
        }
        assert_eq!(frame(&mut t), (0, false), "in a few frames every title has its letters");
    }

    #[test]
    fn plain_latin_titles_all_have_their_letters_at_once() {
        let v = view();
        let w = wall_on(&v, 0);
        let mut t = Text::new(1.0);
        let mut s = Scene::new([0.0; 4]);
        let f = Frame { m: &edge(), wall: &w, playing: None, now_ms: 0.0, board: None, ambient: None, title_ink: &|_| None, open: None };
        assert!(!v.scene(&f, &|_| false, &mut t, None, &mut s).letters_waiting);
    }
}
