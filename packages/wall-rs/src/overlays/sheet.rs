//! The Add sheet (F4): over everything, from the right — ✕, "ADD TO…", the title and its line,
//! ⤵ Queue next, ⤓ Queue last, then "✚ New playlist…" (a name and Create, typed on the wall
//! keyboard: stage 4) and the playlists to add to.

use crate::input::Gesture;
use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::field::Field;
use crate::list::VList;
use crate::scene::{Element, Scene};
use crate::server::model::PlaylistSummary;
use crate::text::{Style, Text};
use crate::ui;
pub use crate::views::AddTarget;

/// theme.css .add-sheet: min(900px, 42vw) wide, padding 40×48, #161619; its rows 84 tall.
const MAX_W: f32 = 900.0;
const VW: f32 = 0.42;
const PAD_V: f32 = 40.0;
const PAD_H: f32 = 48.0;
/// What the ✕ (58 wide, 40 from the edge) takes from the head's width, with a gap: the title
/// wraps clear of it (Review B).
const CLOSE_ROOM: f32 = 58.0 + 40.0 - PAD_H + 16.0;
const ROW_H: f32 = 84.0;
const GLYPH: f32 = 56.0;
const ERROR: [f32; 4] = crate::views::ERROR;

#[derive(Clone, Debug, PartialEq)]
pub enum SheetTap {
    Close,
    /// Queue it "next" or "last", and close.
    Queue(&'static str),
    AddTo { id: u64, name: String },
    /// "✚ New playlist…": the form opens, its field focused.
    NewPlaylist,
    /// The name field, tapped at this x: focus, the caret there.
    NameField(f32),
    /// Create (or Go): make the playlist and add to it.
    Create,
}

/// The form's field and button (theme.css .new-playlist-form: 24 px padded 18/22, Create 22/700
/// padded 18/30, both radius 12, 16 apart, the form padded 20 above and below).
const FORM_PAD: f32 = 20.0;
const FORM_GAP: f32 = 16.0;
pub const NAME_PAD: f32 = 22.0;
const FORM_H: f32 = 24.0 * 1.2 + 2.0 * 18.0 + 2.0;

/// The name to create, trimmed, or what to say about it.
pub fn name_to_create(name: &str) -> Result<String, String> {
    let t = name.trim();
    if t.is_empty() { Err("Give the playlist a name".into()) } else { Ok(t.to_string()) }
}

/// Create the playlist `name` and add `target` to it (AddSheet.tsx create): `send` POSTs a JSON
/// body and gives the answer. Err is what the sheet says: a taken name, a failure to create, or a
/// playlist made but not added to (two calls, two different failures).
pub fn create_and_add(send: &dyn Fn(&str, &serde_json::Value) -> Result<serde_json::Value, crate::server::http::HttpError>, name: &str, target: &AddTarget) -> Result<(), String> {
    use crate::server::http::HttpError;
    let made = match send("/api/playlists", &serde_json::json!({ "name": name })) {
        Ok(v) => v,
        Err(HttpError::Status(409)) => return Err("That name is already taken".into()),
        Err(_) => return Err("Could not create the playlist".into()),
    };
    let added = match made["id"].as_u64() {
        Some(id) => send(&format!("/api/playlists/{id}/items"), &serde_json::json!({ "workId": target.work_id, "kind": target.kind })).is_ok(),
        None => false,
    };
    if added { Ok(()) } else { Err(format!("Created \"{name}\", but could not add to it")) }
}

pub struct AddSheet {
    pub target: AddTarget,
    playlists: Vec<PlaylistSummary>,
    error: Option<String>,
    list: VList,
    panel: Rect,
    hits: Vec<(Rect, SheetTap)>,
    /// Where the playlists scroll, as last drawn.
    area: Rect,
    /// The list is coasting; the touch now down began in it; that touch stopped a coast.
    moving: bool,
    in_list: bool,
    stopped_coast: bool,
    /// The New playlist form is open; its name, and whether the name has focus.
    creating: bool,
    pub name: Field,
    pub focused: bool,
    /// The name field's box, as last drawn (for the caret's tap).
    name_rect: Rect,
    /// The wall keyboard's top while it is up: the focused name is kept clear of it.
    pub keyboard_top: Option<f32>,
    /// The list was scrolled to raise the name: a frame to draw it there.
    raised: bool,
    /// A create is on its way (one at a time); where the error line was drawn.
    in_flight: bool,
    error_rect: Option<Rect>,
}

fn title_style() -> Style {
    ui::style(34.0, 700, ui::FG)
}
fn sub_style() -> Style {
    ui::style(19.0, 400, [1.0, 1.0, 1.0, 0.5])
}

/// The sheet's head: its title (h2, 34 px) and the line under it (.sub, 19 px at .5), each
/// wrapped in `w`, and how far down the rows start from the title's top (4 and 28 between).
fn header(text: &mut Text, title: &str, subtitle: &str, w: f32) -> (Vec<String>, Vec<String>, f32) {
    let wrap = |text: &mut Text, s: &str, st: &Style| {
        if s.is_empty() || ui::width(text, s, st) <= w + 0.5 { vec![s.to_string()] } else { crate::panels::kit::lines(text, s, st, w) }
    };
    let t = wrap(text, title, &title_style());
    let sub = wrap(text, subtitle, &sub_style());
    let h = t.len() as f32 * 34.0 * 1.2 + 4.0 + sub.len() as f32 * 19.0 * 1.2 + 28.0;
    (t, sub, h)
}

impl AddSheet {
    pub fn new(target: AddTarget) -> AddSheet {
        AddSheet { target, playlists: Vec::new(), error: None, list: VList::default(), panel: Rect::default(), hits: Vec::new(), area: Rect::default(), moving: false, in_list: false, stopped_coast: false, creating: false, name: Field::default(), focused: false, name_rect: Rect::default(), keyboard_top: None, raised: false, in_flight: false, error_rect: None }
    }

    /// `GET /api/playlists` came (a failure leaves the list empty, as the web wall's does).
    pub fn set_playlists(&mut self, p: Vec<PlaylistSummary>) {
        self.playlists = p;
    }

    /// Bug 8: the add to `name` failed; the sheet stays open and says so.
    pub fn add_failed(&mut self, name: &str) {
        self.error = Some(format!("Could not add to \"{name}\""));
    }

    /// "✚ New playlist…" tapped: the form in its place.
    pub fn open_form(&mut self) {
        self.creating = true;
    }
    pub fn has_form(&self) -> bool {
        self.creating
    }
    /// The name field's box as last drawn, and its text style.
    pub fn name_rect(&self) -> Rect {
        self.name_rect
    }
    pub fn name_style() -> Style {
        ui::style(24.0, 400, ui::FG)
    }
    /// A create may start: false while one is already on its way.
    pub fn begin_create(&mut self) -> bool {
        !std::mem::replace(&mut self.in_flight, true)
    }
    /// The create's answer was a refusal: say so, and let another be tried.
    pub fn create_failed(&mut self, e: String) {
        self.in_flight = false;
        self.error = Some(e);
    }
    pub fn set_error(&mut self, e: Option<String>) {
        self.error = e;
    }
    /// The name was typed into: what was said about it goes (the web's onChange).
    pub fn edited(&mut self) {
        self.error = None;
    }

    /// A key: Escape closes the sheet (and only the sheet, bug 5).
    pub fn key(&mut self, key: &str) -> Option<SheetTap> {
        (key == "Escape").then_some(SheetTap::Close)
    }

    pub fn list(&mut self) -> &mut VList {
        &mut self.list
    }

    pub fn draw(&mut self, scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, m: &Metrics) {
        let el = |scene: &mut Scene, testid: &'static str, rect: Rect, text: &str| scene.element(Element { testid, key: String::new(), rect, text: text.into(), state: Default::default() });
        let w = MAX_W.min(m.w * VW);
        // the scrim beside the sheet only: under it, the opaque sheet covers it anyway
        ui::fill(scene, Rect { x: 0.0, y: 0.0, w: m.w - w, h: m.h }, 0.0, [0.0, 0.0, 0.0, 0.55]);
        self.panel = Rect { x: m.w - w, y: 0.0, w, h: m.h };
        ui::fill(scene, self.panel, 0.0, [0x16 as f32 / 255.0, 0x16 as f32 / 255.0, 0x19 as f32 / 255.0, 1.0]);
        el(scene, "add-sheet", self.panel, "");
        self.hits.clear();
        let close = Rect { x: self.panel.right() - 40.0 - 58.0, y: 36.0, w: 58.0, h: 58.0 };
        ui::fill(scene, close, 29.0, [1.0, 1.0, 1.0, 0.08]);
        ui::centred(scene, text, gpu.as_deref_mut(), "✕", &ui::style(26.0, 400, ui::FG), close.x + 29.0, close.y + 29.0);
        el(scene, "add-sheet-close", close, "");
        self.hits.push((close, SheetTap::Close));
        let (x, cw) = (self.panel.x + PAD_H, w - 2.0 * PAD_H);
        let mut y = PAD_V;
        let label = Style { letter_spacing_em: 0.14, uppercase: true, ..ui::style(15.0, 400, [1.0, 1.0, 1.0, 0.4]) };
        ui::line(scene, text, gpu.as_deref_mut(), "Add to…", &label, x, y);
        y += 15.0 * 1.2 + 10.0;
        // the title and its line under it wrap in the sheet (F4.1)
        let (tl, sl, head_h) = header(text, &self.target.title, &self.target.subtitle, cw - CLOSE_ROOM);
        for (i, l) in tl.iter().enumerate() {
            ui::line(scene, text, gpu.as_deref_mut(), l, &title_style(), x, y + i as f32 * 34.0 * 1.2);
        }
        el(scene, "add-sheet-title", Rect { x, y, w: cw, h: tl.len() as f32 * 34.0 * 1.2 }, &self.target.title);
        let sy = y + tl.len() as f32 * 34.0 * 1.2 + 4.0;
        for (i, l) in sl.iter().enumerate() {
            ui::line(scene, text, gpu.as_deref_mut(), l, &sub_style(), x, sy + i as f32 * 19.0 * 1.2);
        }
        y += head_h;
        // the rows scroll in what is left of the sheet
        let area = Rect { x, y, w: cw, h: m.h - PAD_V - y };
        self.area = area;
        let was = scene.clip_now();
        scene.clip(Some(area));
        let mut ry = area.y - self.list.offset();
        #[allow(clippy::too_many_arguments)]
        let row = |scene: &mut Scene, text: &mut Text, gpu: Option<&mut Gpu>, ry: &mut f32, glyph: &str, name: &str, count: Option<u32>, testid: &'static str, tap: SheetTap, hits: &mut Vec<(Rect, SheetTap)>| {
            let r = Rect { x, y: *ry, w: cw, h: ROW_H };
            let mut gpu = gpu;
            let g = Rect { x, y: r.y + (ROW_H - GLYPH) / 2.0, w: GLYPH, h: GLYPH };
            // .sheet-row.new: the glyph in accent on a faint accent disc
            let new = tap == SheetTap::NewPlaylist;
            let (disc, ink) = if new { ([ui::ACCENT[0], ui::ACCENT[1], ui::ACCENT[2], 0.16], ui::ACCENT) } else { ([1.0, 1.0, 1.0, 0.08], ui::FG) };
            ui::fill(scene, g, GLYPH / 2.0, disc);
            ui::centred(scene, text, gpu.as_deref_mut(), glyph, &ui::style(26.0, 400, ink), g.x + GLYPH / 2.0, g.y + GLYPH / 2.0);
            ui::line(scene, text, gpu.as_deref_mut(), name, &ui::style(24.0, 400, ui::FG), g.right() + 22.0, r.y + (ROW_H - 24.0 * 1.2) / 2.0);
            if let Some(c) = count.map(|n| n.to_string()) {
                let cs = ui::style(19.0, 400, [1.0, 1.0, 1.0, 0.35]);
                let w = ui::width(text, &c, &cs);
                ui::line(scene, text, gpu, &c, &cs, r.right() - w, r.y + (ROW_H - 19.0 * 1.2) / 2.0);
            }
            ui::fill(scene, Rect { x, y: r.bottom(), w: cw, h: 1.0 }, 0.0, ui::LINE);
            // the count in the test tree too (state.count), as drawn at the row's right
            let mut state = serde_json::Map::new();
            if let Some(n) = count {
                state.insert("count".into(), n.into());
            }
            scene.element(Element { testid, key: String::new(), rect: r, text: name.into(), state });
            hits.push((r, tap));
            *ry += ROW_H + 1.0;
        };
        row(scene, text, gpu.as_deref_mut(), &mut ry, "⤵", "Queue next", None, "queue-next", SheetTap::Queue("next"), &mut self.hits);
        row(scene, text, gpu.as_deref_mut(), &mut ry, "⤓", "Queue last", None, "queue-last", SheetTap::Queue("last"), &mut self.hits);
        ry += 26.0;
        let divider = Style { letter_spacing_em: 0.14, uppercase: true, ..ui::style(14.0, 400, [1.0, 1.0, 1.0, 0.32]) };
        ui::line(scene, text, gpu.as_deref_mut(), "Playlists", &divider, x, ry);
        ry += 14.0 * 1.2 + 6.0;
        if self.creating {
            let cs = ui::style(22.0, 700, [0x11 as f32 / 255.0, 0x11 as f32 / 255.0, 0x11 as f32 / 255.0, 1.0]);
            let save_w = ui::width(text, "Create", &cs) + 60.0;
            let top = ry + FORM_PAD;
            let field = Rect { x, y: top, w: (cw - save_w - FORM_GAP).max(0.0), h: FORM_H };
            let save = Rect { x: field.right() + FORM_GAP, y: top, w: save_w, h: FORM_H };
            ui::fill(scene, field, 12.0, [1.0, 1.0, 1.0, 0.06]);
            ui::border(scene, field, 12.0, ui::LINE);
            crate::field::draw_field(scene, text, gpu.as_deref_mut(), field, NAME_PAD, &self.name, &AddSheet::name_style(), "Playlist name", self.focused);
            if self.focused {
                crate::field::focus_ring(scene, field, 12.0);
            }
            let mut st = serde_json::Map::new();
            st.insert("focused".into(), self.focused.into());
            st.insert("value".into(), self.name.value.clone().into());
            scene.element(Element { testid: "new-playlist-name", key: String::new(), rect: field, text: self.name.value.clone(), state: st });
            ui::fill(scene, save, 12.0, [1.0; 4]);
            ui::centred(scene, text, gpu.as_deref_mut(), "Create", &cs, save.x + save.w / 2.0, save.y + save.h / 2.0);
            scene.element(Element { testid: "new-playlist-save", key: String::new(), rect: save, text: "Create".into(), state: Default::default() });
            self.name_rect = field;
            self.hits.push((field, SheetTap::NameField(0.0)));
            self.hits.push((save, SheetTap::Create));
            ry = top + FORM_H + FORM_PAD;
        } else {
            row(scene, text, gpu.as_deref_mut(), &mut ry, "✚", "New playlist\u{2026}", None, "new-playlist", SheetTap::NewPlaylist, &mut self.hits);
        }
        self.error_rect = None;
        if let Some(e) = self.error.clone() {
            self.error_rect = Some(Rect { x, y: ry, w: cw, h: 19.0 * 1.2 });
            ui::line(scene, text, gpu.as_deref_mut(), &e, &ui::style(19.0, 400, ERROR), x, ry);
            scene.element(Element { testid: "add-sheet-error", key: String::new(), rect: Rect { x, y: ry, w: cw, h: 19.0 * 1.2 }, text: e, state: Default::default() });
            ry += 19.0 * 1.2 + 28.0;
        }
        for p in self.playlists.clone().iter().filter(|p| p.auto.is_none() && Some(p.id) != self.target.from_playlist_id) {
            row(scene, text, gpu.as_deref_mut(), &mut ry, "♫", &p.name, Some(p.item_count), "playlist-row", SheetTap::AddTo { id: p.id, name: p.name.clone() }, &mut self.hits);
        }
        scene.restore_clip(was);
        // room below the rows to scroll into: as much as the list is scrolled past its end (the
        // name raised over the keyboard stays where it is until the list is scrolled back)
        let natural = ry + self.list.offset() - area.y;
        self.list.set_content(natural.max(self.list.offset() + area.h), area.h);
        // the focused name clear of the keyboard: on the 720 px panel it covered the field's lower
        // edge (on the web too, where nothing scrolls it into view)
        if let (true, true, Some(k)) = (self.creating, self.focused, self.keyboard_top) {
            // never above the list's own top, where it would be clipped away (a short screen)
            // the field and what Go said under it (review D minor)
            let low = self.error_rect.map_or(self.name_rect.bottom(), |e| e.bottom().max(self.name_rect.bottom()));
            let need = (low - (k - 16.0)).min(self.name_rect.y - area.y);
            if need > 0.5 {
                self.list.set_content(natural.max(self.list.offset() + area.h) + need, area.h);
                self.list.scroll_by(need);
                self.raised = true;
            }
        }
        // the rows' hits only where the rows show
        self.hits.retain(|(r, t)| *t == SheetTap::Close || (r.bottom() > area.y && r.y < area.bottom()));
    }

    /// Advance the list's coast; true while it still moves.
    pub fn step(&mut self, dt: f32) -> bool {
        self.moving = self.list.step(dt);
        self.moving || std::mem::take(&mut self.raised)
    }

    /// A touch while the sheet is up (its scrim takes them all): the list scrolls only for a drag
    /// that began in it, and the tap that stops its coast does nothing else (review D).
    pub fn gesture(&mut self, g: &Gesture) -> Option<SheetTap> {
        match *g {
            Gesture::Press { x, y } => {
                self.in_list = self.area.contains(x, y);
                self.stopped_coast = self.in_list && self.moving;
                if self.in_list {
                    self.list.drag_start();
                    self.moving = false;
                }
            }
            Gesture::DragV { dy } if self.in_list => self.list.drag(dy),
            Gesture::EndV { vy, .. } if self.in_list => self.list.fling(vy),
            Gesture::Tap { x, y } => {
                if std::mem::take(&mut self.stopped_coast) {
                    return None;
                }
                return self.hit(x, y);
            }
            _ => {}
        }
        None
    }

    /// The tap: the ✕ and the scrim close; the sheet's rows act where they show; the rest of the
    /// sheet does nothing.
    pub fn hit(&self, x: f32, y: f32) -> Option<SheetTap> {
        let shows = |t: &SheetTap| *t == SheetTap::Close || self.area.contains(x, y);
        if let Some((_, t)) = self.hits.iter().find(|(r, t)| r.contains(x, y) && shows(t)) {
            return Some(match t {
                SheetTap::NameField(_) => SheetTap::NameField(x),
                t => t.clone(),
            });
        }
        (!self.panel.contains(x, y)).then_some(SheetTap::Close)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_album_title_wraps_in_the_sheet() {
        // F4.1: the h2 (34 px) and .sub (19 px) are blocks: a long one wraps in the sheet's width
        // and the rows start below it
        let mut text = Text::new(1.0);
        let long = "The Best of Everything That Ever Was, Remastered and Expanded with Bonus Tracks and Demos";
        let (t, sub, h) = header(&mut text, long, "Various Artists", 600.0);
        assert!(t.len() >= 2, "{t:?}");
        assert!(t.iter().all(|l| ui::width(&mut text, l, &title_style()) <= 600.5));
        assert_eq!(sub, ["Various Artists"]);
        // clear of the ✕ (58 wide, 40 from the edge): the title's lines stop short of it (Review B)
        let (t2, _, _) = header(&mut text, long, "Various Artists", 600.0 - CLOSE_ROOM);
        assert!(t2.iter().all(|l| ui::width(&mut text, l, &title_style()) <= 600.0 - CLOSE_ROOM + 0.5));
        let (_, _, short_h) = header(&mut text, "Blue", "Joni Mitchell", 600.0);
        assert!((h - short_h - (t.len() - 1) as f32 * 34.0 * 1.2).abs() < 0.01, "the rows move down a line a line");
    }
    use crate::geom::metrics;
    use crate::scene::Scene;
    use crate::server::model::PlaylistSummary;
    use crate::input::Gesture;
    use crate::text::Text;

    fn target(from: Option<u64>) -> AddTarget {
        AddTarget { work_id: "h1:t".into(), kind: "track".into(), title: "Waterloo".into(), subtitle: "ABBA · The Best Of · 2:45".into(), from_playlist_id: from }
    }
    fn lists() -> Vec<PlaylistSummary> {
        vec![PlaylistSummary { id: 1, name: "Mix".into(), item_count: 4, auto: None }, PlaylistSummary { id: 2, name: "Road".into(), item_count: 12, auto: None }]
    }
    fn drawn(sh: &mut AddSheet, w: f32) -> Scene {
        let m = metrics(w, 720.0, 1.0, "auto");
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        let mut t = Text::new(1.0);
        sh.draw(&mut s, &mut t, None, &m);
        s
    }
    fn el<'a>(s: &'a Scene, id: &str) -> Vec<&'a crate::scene::Element> {
        s.elements().iter().filter(|e| e.testid == id).collect()
    }
    fn mid(r: Rect) -> (f32, f32) {
        (r.x + r.w / 2.0, r.y + r.h / 2.0)
    }

    #[test]
    fn the_sheet_leaves_out_playlists_shelf_fills_itself() {
        let mut sh = AddSheet::new(target(None));
        let mut l = lists();
        l.push(PlaylistSummary { id: 5, name: "Sunday music".into(), item_count: 20, auto: Some("sunday".into()) });
        sh.set_playlists(l);
        let s = drawn(&mut sh, 2560.0);
        let names: Vec<_> = el(&s, "playlist-row").iter().map(|e| e.text.clone()).collect();
        assert_eq!(names, vec!["Mix", "Road"]);
    }

    #[test]
    fn the_sheet_lists_every_playlist_but_the_one_it_came_from() {
        let mut sh = AddSheet::new(target(Some(1)));
        sh.set_playlists(lists());
        let s = drawn(&mut sh, 2560.0);
        let rows = el(&s, "playlist-row");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].text, "Road");
        assert_eq!(el(&s, "add-sheet-title")[0].text, "Waterloo");
        let (x, y) = mid(rows[0].rect);
        assert_eq!(sh.hit(x, y), Some(SheetTap::AddTo { id: 2, name: "Road".into() }));
        assert_eq!(el(&s, "new-playlist").len(), 1, "stage 4: with the wall keyboard");
    }

    #[test]
    fn a_playlist_made_here_shows_with_its_count_when_the_sheet_opens_again() {
        // every open is a new sheet with /api/playlists fetched afresh (app.rs open_sheet)
        let mut again = AddSheet::new(target(None));
        let mut l = lists();
        l.push(PlaylistSummary { id: 7, name: "Road trip".into(), item_count: 1, auto: None });
        again.set_playlists(l);
        let s = drawn(&mut again, 2560.0);
        let rows = el(&s, "playlist-row");
        let made = rows.iter().find(|e| e.text == "Road trip").expect("the new playlist is listed");
        assert_eq!(made.state.get("count"), Some(&serde_json::json!(1)));
        assert_eq!(rows.iter().find(|e| e.text == "Road").and_then(|e| e.state.get("count")), Some(&serde_json::json!(12)));
    }

    #[test]
    fn new_playlist_opens_the_form_with_its_field_focused() {
        let mut sh = AddSheet::new(target(None));
        sh.set_playlists(lists());
        let s = drawn(&mut sh, 2560.0);
        let row = el(&s, "new-playlist")[0].rect;
        assert_eq!(el(&s, "new-playlist")[0].text, "New playlist\u{2026}");
        let (x, y) = mid(row);
        assert_eq!(sh.hit(x, y), Some(SheetTap::NewPlaylist));
        sh.open_form();
        let s = drawn(&mut sh, 2560.0);
        assert!(el(&s, "new-playlist").is_empty());
        let field = el(&s, "new-playlist-name")[0].rect;
        let save = el(&s, "new-playlist-save")[0].rect;
        assert_eq!(el(&s, "new-playlist-save")[0].text, "Create");
        // a row: the field takes what the Create button leaves, 16 apart, padded 20 above
        assert_eq!(field.x, row.x);
        assert_eq!(save.right(), row.right());
        assert_eq!(save.x - field.right(), 16.0);
        assert_eq!(field.y, row.y + 20.0);
        assert_eq!(field.h, save.h);
        let (x, y) = mid(field);
        assert!(matches!(sh.hit(x, y), Some(SheetTap::NameField(_))));
        let (x, y) = mid(save);
        assert_eq!(sh.hit(x, y), Some(SheetTap::Create));
        // the playlists sit below the form
        assert!(el(&s, "playlist-row")[0].rect.y > field.bottom());
        assert!(sh.has_form());
    }

    #[test]
    fn the_focused_name_rises_above_the_keyboard() {
        // on the 720 px panel the keyboard (305 px) covered the field's lower edge, on the web
        // too; here the sheet's list scrolls it up clear of the keyboard while it has focus
        let mut sh = AddSheet::new(target(None));
        sh.set_playlists(lists());
        sh.open_form();
        sh.focused = true;
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let kb = crate::keyboard::panel(&m).y;
        sh.keyboard_top = Some(kb);
        drawn(&mut sh, 2560.0);
        assert!(sh.step(1.0 / 60.0), "a frame to draw it raised");
        let s = drawn(&mut sh, 2560.0);
        let f = el(&s, "new-playlist-name")[0].rect;
        assert!(f.bottom() <= kb - 16.0 + 0.5, "field {} keyboard {kb}", f.bottom());
        assert!(f.y >= 0.0);
        // the keyboard gone, the list may come back down as the person scrolls; nothing jumps
        sh.keyboard_top = None;
        let s2 = drawn(&mut sh, 2560.0);
        assert_eq!(el(&s2, "new-playlist-name")[0].rect, f);
    }

    #[test]
    fn what_go_says_rises_clear_of_the_keyboard_too() {
        // review D minor: the raised field cleared it, the error line under it did not
        let mut sh = AddSheet::new(target(None));
        sh.set_playlists(lists());
        sh.open_form();
        sh.focused = true;
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let kb = crate::keyboard::panel(&m).y;
        sh.keyboard_top = Some(kb);
        sh.set_error(Some("Give the playlist a name".into()));
        drawn(&mut sh, 2560.0);
        sh.step(1.0 / 60.0);
        let s = drawn(&mut sh, 2560.0);
        let e = el(&s, "add-sheet-error")[0].rect;
        assert!(e.bottom() <= kb - 16.0 + 0.5, "error {} keyboard {kb}", e.bottom());
    }

    #[test]
    fn a_create_in_flight_is_not_made_twice() {
        // review D minor: a second Go (or a held Enter) sent a second POST and flashed "taken"
        let mut sh = AddSheet::new(target(None));
        assert!(sh.begin_create());
        assert!(!sh.begin_create(), "one at a time");
        sh.create_failed("That name is already taken".into());
        assert!(sh.begin_create(), "after its answer, again");
    }

    #[test]
    fn a_blank_name_says_so() {
        assert_eq!(name_to_create("   "), Err("Give the playlist a name".to_string()));
        assert_eq!(name_to_create("  Road trip "), Ok("Road trip".to_string()));
        let mut sh = AddSheet::new(target(None));
        sh.open_form();
        sh.set_error(Some("Give the playlist a name".into()));
        let s = drawn(&mut sh, 2560.0);
        let e = el(&s, "add-sheet-error")[0];
        assert_eq!(e.text, "Give the playlist a name");
        assert!(e.rect.y > el(&s, "new-playlist-name")[0].rect.bottom(), "under the form");
        // typing clears it, as the web's onChange does
        sh.name.insert("R");
        sh.edited();
        assert!(el(&drawn(&mut sh, 2560.0), "add-sheet-error").is_empty());
    }

    /// A fake server for create_and_add: the POSTs it was sent, answered in turn.
    fn fake(answers: Vec<Result<serde_json::Value, crate::server::http::HttpError>>) -> (std::cell::RefCell<Vec<(String, serde_json::Value)>>, std::cell::RefCell<Vec<Result<serde_json::Value, crate::server::http::HttpError>>>) {
        (Default::default(), std::cell::RefCell::new(answers))
    }

    #[test]
    fn a_taken_name_and_a_failed_add_say_so() {
        use crate::server::http::HttpError;
        let t = target(None);
        let (sent, answers) = fake(vec![Err(HttpError::Status(409))]);
        let send = |path: &str, body: &serde_json::Value| { sent.borrow_mut().push((path.into(), body.clone())); answers.borrow_mut().remove(0) };
        assert_eq!(create_and_add(&send, "Road", &t), Err("That name is already taken".to_string()));
        assert_eq!(sent.borrow()[0], ("/api/playlists".to_string(), serde_json::json!({ "name": "Road" })));
        let (_, answers) = fake(vec![Err(HttpError::Status(500))]);
        let send = |_: &str, _: &serde_json::Value| answers.borrow_mut().remove(0);
        assert_eq!(create_and_add(&send, "Road", &t), Err("Could not create the playlist".to_string()));
        let (_, answers) = fake(vec![Err(HttpError::Transport("down".into()))]);
        let send = |_: &str, _: &serde_json::Value| answers.borrow_mut().remove(0);
        assert_eq!(create_and_add(&send, "Road", &t), Err("Could not create the playlist".to_string()));
        let (_, answers) = fake(vec![Ok(serde_json::json!({ "id": 7, "name": "Road" })), Err(HttpError::Status(500))]);
        let send = |_: &str, _: &serde_json::Value| answers.borrow_mut().remove(0);
        assert_eq!(create_and_add(&send, "Road", &t), Err("Created \"Road\", but could not add to it".to_string()));
    }

    #[test]
    fn created_and_added_closes_the_sheet() {
        let t = target(None);
        let (sent, answers) = fake(vec![Ok(serde_json::json!({ "id": 7, "name": "Road" })), Ok(serde_json::Value::Null)]);
        let send = |path: &str, body: &serde_json::Value| { sent.borrow_mut().push((path.into(), body.clone())); answers.borrow_mut().remove(0) };
        assert_eq!(create_and_add(&send, "Road", &t), Ok(()));
        assert_eq!(sent.borrow()[1], ("/api/playlists/7/items".to_string(), serde_json::json!({ "workId": "h1:t", "kind": "track" })));
        // (Ok closes the sheet: the app's)
    }

    #[test]
    fn queue_next_and_last_close_the_sheet_at_once() {
        let mut sh = AddSheet::new(target(None));
        let s = drawn(&mut sh, 2560.0);
        let (x, y) = mid(el(&s, "queue-next")[0].rect);
        assert_eq!(sh.hit(x, y), Some(SheetTap::Queue("next")));
        let (x, y) = mid(el(&s, "queue-last")[0].rect);
        assert_eq!(sh.hit(x, y), Some(SheetTap::Queue("last")));
    }

    #[test]
    fn a_failed_add_keeps_the_sheet_open_with_its_error() {
        // bug 8: the web wall's sheet stays open, silently
        let mut sh = AddSheet::new(target(None));
        sh.set_playlists(lists());
        sh.add_failed("Road");
        let s = drawn(&mut sh, 2560.0);
        assert_eq!(el(&s, "add-sheet-error")[0].text, "Could not add to \"Road\"");
    }

    #[test]
    fn escape_closes_the_sheet_and_leaves_the_album() {
        // bug 5: one Escape closed both on the web wall; here the sheet takes it
        let mut sh = AddSheet::new(target(None));
        assert_eq!(sh.key("Escape"), Some(SheetTap::Close));
        assert_eq!(sh.key("x"), None);
    }

    #[test]
    fn the_scrim_closes_the_sheet() {
        let mut sh = AddSheet::new(target(None));
        let s = drawn(&mut sh, 2560.0);
        assert_eq!(sh.hit(100.0, 300.0), Some(SheetTap::Close), "the scrim, left of the sheet");
        let (x, y) = mid(el(&s, "add-sheet-close")[0].rect);
        assert_eq!(sh.hit(x, y), Some(SheetTap::Close));
        let panel = el(&s, "add-sheet")[0].rect;
        assert_eq!(sh.hit(panel.x + 60.0, panel.bottom() - 10.0), None, "the sheet itself is not the scrim");
    }

    fn many() -> Vec<PlaylistSummary> {
        (1..=30).map(|i| PlaylistSummary { id: i, name: format!("List {i}"), item_count: i as u32, auto: None }).collect()
    }

    #[test]
    fn a_row_scrolled_under_the_heading_takes_no_tap() {
        // review D: a row half scrolled off the top still took taps over the title
        let mut sh = AddSheet::new(target(None));
        sh.set_playlists(many());
        drawn(&mut sh, 2560.0);
        let area = sh.area;
        sh.gesture(&Gesture::Press { x: area.x + 50.0, y: area.y + 100.0 });
        sh.gesture(&Gesture::DragV { dy: -130.0 });
        sh.gesture(&Gesture::EndV { dy: -130.0, vy: 0.0 });
        drawn(&mut sh, 2560.0);
        assert!(sh.list().offset() > 0.0);
        let cut = sh.hits.iter().map(|(r, _)| *r).find(|r| r.y < area.y && r.bottom() > area.y).expect("a row cut by the top");
        sh.gesture(&Gesture::Press { x: cut.x + 20.0, y: area.y - 2.0 });
        assert_eq!(sh.gesture(&Gesture::Tap { x: cut.x + 20.0, y: area.y - 2.0 }), None);
    }

    #[test]
    fn the_tap_that_stops_a_coast_adds_nothing_and_drags_start_in_the_list() {
        let mut sh = AddSheet::new(target(None));
        sh.set_playlists(many());
        let s = drawn(&mut sh, 2560.0);
        let area = sh.area;
        let row = mid(el(&s, "playlist-row")[2].rect);
        sh.gesture(&Gesture::Press { x: row.0, y: row.1 });
        sh.gesture(&Gesture::DragV { dy: -50.0 });
        sh.gesture(&Gesture::EndV { dy: -50.0, vy: -2000.0 });
        assert!(sh.step(1.0 / 60.0), "coasting");
        sh.gesture(&Gesture::Press { x: row.0, y: row.1 });
        assert_eq!(sh.gesture(&Gesture::Tap { x: row.0, y: row.1 }), None, "it only stops the coast");
        // a drag that starts above the list (on the heading) scrolls nothing
        let at = sh.list().offset();
        sh.gesture(&Gesture::Press { x: area.x + 50.0, y: area.y - 30.0 });
        sh.gesture(&Gesture::DragV { dy: -200.0 });
        assert_eq!(sh.list().offset(), at);
    }

    #[test]
    fn the_scrim_is_drawn_only_beside_the_sheet() {
        // review D: the full-screen scrim was drawn under the opaque sheet too (fill the Pi pays)
        let mut sh = AddSheet::new(target(None));
        let s = drawn(&mut sh, 2560.0);
        let panel = el(&s, "add-sheet")[0].rect;
        let scrim = s.quads().iter().find(|q| q.colour == [0.0, 0.0, 0.0, 0.55]).expect("the scrim");
        let right = scrim.corners.iter().map(|c| c[0]).fold(f32::MIN, f32::max);
        assert!(right <= panel.x + 0.5, "the scrim ends at the sheet: {right} vs {}", panel.x);
    }

    #[test]
    fn the_sheet_is_900_wide_on_a_wide_screen() {
        let mut sh = AddSheet::new(target(None));
        let s = drawn(&mut sh, 2560.0);
        let p = el(&s, "add-sheet")[0].rect;
        assert_eq!((p.x, p.w, p.h), (2560.0 - 900.0, 900.0, 720.0));
        let s = drawn(&mut sh, 1600.0);
        assert_eq!(el(&s, "add-sheet")[0].rect.w, 1600.0 * 0.42);
    }
}
