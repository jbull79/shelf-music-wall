//! The chrome's full-screen panels: ♫ Playlists, 📻 Radio and 🎙️ Podcasts (inventory F5, F6,
//! F8). One is up at a time, above the chrome and the bar (theme.css --z-panel 10) and below the
//! Add sheet, the toast and the keyboard.
//!
//! Each panel is a pure model: a tap, an answer or Go changes it and says what to do next (an
//! `Effect`), and its `items` say what it shows. The kit lays the items out and draws them; the app
//! runs the effects (requests on threads) and feeds their answers back.

pub mod kit;
pub mod playlists;
pub mod podcasts;
pub mod radio;

use crate::field::Field;
use crate::server::http::Refusal;
use kit::{Density, Item, Laid};

/// Which panel.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PanelKind {
    Playlists,
    Radio,
    Podcasts,
    Settings,
}

/// The panels' text fields: one has focus at a time, with the wall's (stage 4).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FieldId {
    PlaylistRename,
    RadioSearch,
    PodcastSearch,
    PodcastFeed,
    Settings(crate::settings::SetField),
}

/// What a tap on a panel asks for.
#[derive(Clone, Debug, PartialEq)]
pub enum PanelTap {
    Close,
    /// A field, at this x on screen: focus it, the caret where the finger is.
    Field(FieldId, f32),
    /// A field's button (Search, Save, Subscribe): as Go in it.
    Go(FieldId),
    // Playlists
    OpenList(u64),
    Back,
    Rename,
    DeleteAsk,
    DeleteConfirm,
    DeleteCancel,
    RemoveItem { position: u32, work_id: String },
    // Radio
    Keep { station_ref: String, name: String },
    Play(u64),
    Forget(u64),
    ForgetConfirm(u64),
    ForgetCancel,
    // Podcasts
    Subscribe(String),
    Unsubscribe(u64),
    UnsubscribeConfirm(u64),
    UnsubscribeCancel,
    ShowCharts,
    Jump(u64),
    // Settings
    Settings(crate::settings::SetTap),
}

/// What a request was for, so its answer finds its way back.
#[derive(Clone, Debug, PartialEq)]
pub enum Tag {
    // Playlists
    /// The list, load number `n` (only the newest is taken).
    Lists(u64),
    Open(u64),
    Rename { id: u64, name: String },
    Delete(u64),
    Remove(u64),
    /// The open playlist fetched again: after a removal, or after a 409 (`conflict`).
    Refetch { id: u64, conflict: bool },
    // Radio
    /// The kept stations, load number `n` (only the newest is taken).
    Kept(u64),
    Search(u64),
    Keep { station_ref: String, name: String },
    Forget(u64),
    // Podcasts
    /// The shows, load number `n` (only the newest is taken).
    Shows(u64),
    PodcastSearch(u64),
    Subscribe(String),
    Unsubscribe(u64),
    Categories,
    Top(u64),
    // Settings
    Settings(crate::settings::SetTag),
}

/// What the app does for a panel.
#[derive(Clone, Debug, PartialEq)]
pub enum Effect {
    Get { tag: Tag, path: String },
    Send { tag: Tag, method: &'static str, path: String, body: Option<serde_json::Value> },
    /// The wall's shelves fetched again (a kept station, a renamed playlist).
    RefreshShelf,
    /// ▶ on a kept station.
    PlayStation(u64),
    /// Focus a field (autoFocus), the keyboard with it.
    Focus(FieldId),
    /// This playlist changed: its view, if open on the wall, is fetched again.
    PlaylistChanged(u64),
    /// Settings > Dev > Show it now: rest at once, until a touch.
    ShowRest,
}

/// A request's answer, for the panel numbered `serial`.
#[derive(Clone, Debug, PartialEq)]
pub struct Answer {
    pub serial: u64,
    pub tag: Tag,
    pub result: Result<serde_json::Value, Refusal>,
}

/// The panel's own state.
#[derive(Clone, Debug)]
pub enum Model {
    Playlists(playlists::Playlists),
    Radio(radio::Radio),
    Podcasts(podcasts::Podcasts),
    Settings(Box<crate::settings::Settings>),
}

/// The open panel: its model, its scroll, and its layout as last made.
#[derive(Clone, Debug)]
pub struct Panel {
    /// From a counter on the app: an answer for an earlier panel is dropped.
    pub serial: u64,
    pub model: Model,
    pub list: crate::list::VList,
    /// A tap that stops the list's coast does nothing else.
    pub guard: crate::list::TapGuard,
    /// The items and the screen they were laid out for, and the layout (laid out again only when
    /// either changes, ruling 11).
    laid: Option<(Vec<Item>, [f32; 3], Laid)>,
    /// A jump easing the list from this offset, since this time (ms; set on its first step).
    ease: Option<(f32, Option<f64>)>,
    /// Something may have changed its items since they were last laid out.
    dirty: bool,
}

/// A jump's ease (ruling 9: CSS smooth scrolling has no set time; Chromium's is about this).
pub const JUMP_MS: f64 = 300.0;
/// .podcast-group's scroll-margin-top.
const SCROLL_MARGIN: f32 = 16.0;

impl Panel {
    /// The panel `kind`, numbered `serial`, and what it asks for as it opens.
    pub fn open(kind: PanelKind, serial: u64) -> (Panel, Vec<Effect>) {
        let (model, fx) = match kind {
            PanelKind::Playlists => {
                let (m, fx) = playlists::Playlists::open();
                (Model::Playlists(m), fx)
            }
            PanelKind::Radio => {
                let (m, fx) = radio::Radio::open();
                (Model::Radio(m), fx)
            }
            PanelKind::Podcasts => {
                let (m, fx) = podcasts::Podcasts::open();
                (Model::Podcasts(m), fx)
            }
            PanelKind::Settings => {
                let (m, fx) = crate::settings::Settings::open();
                (Model::Settings(Box::new(m)), fx)
            }
        };
        (Panel { serial, model, list: Default::default(), guard: Default::default(), laid: None, ease: None, dirty: true }, fx)
    }

    pub fn kind(&self) -> PanelKind {
        match self.model {
            Model::Playlists(_) => PanelKind::Playlists,
            Model::Radio(_) => PanelKind::Radio,
            Model::Podcasts(_) => PanelKind::Podcasts,
            Model::Settings(_) => PanelKind::Settings,
        }
    }

    /// The panel's test id, and its ✕'s (the web's).
    pub fn testids(&self) -> (&'static str, &'static str) {
        match self.kind() {
            PanelKind::Playlists => ("playlists", "playlists-close"),
            PanelKind::Radio => ("radio-panel", "radio-close"),
            PanelKind::Podcasts => ("podcasts-panel", "podcasts-close"),
            PanelKind::Settings => ("settings", "settings-close"),
        }
    }

    pub fn density(&self) -> Density {
        match self.kind() {
            PanelKind::Playlists | PanelKind::Settings => Density::Normal,
            _ => Density::Directory,
        }
    }

    pub fn items(&self) -> Vec<Item> {
        match &self.model {
            Model::Playlists(p) => p.items(),
            Model::Radio(r) => r.items(),
            Model::Podcasts(p) => p.items(),
            Model::Settings(s) => s.items(),
        }
    }

    /// A tap on one of its items (the app takes ✕ and the fields itself).
    pub fn tap(&mut self, t: PanelTap) -> Vec<Effect> {
        self.dirty = true;
        if let PanelTap::Jump(_) = t {
            self.ease = Some((self.list.offset(), None));
        }
        match &mut self.model {
            Model::Playlists(p) => p.tap(t),
            Model::Radio(r) => r.tap(t),
            Model::Podcasts(p) => p.tap(t),
            Model::Settings(s) => match t {
                PanelTap::Settings(t) => s.tap(t),
                PanelTap::Go(FieldId::Settings(f)) => s.go(f),
                _ => Vec::new(),
            },
        }
    }

    /// A request's answer: dropped unless it is this panel's.
    pub fn answer(&mut self, a: Answer) -> Vec<Effect> {
        if a.serial != self.serial {
            return Vec::new();
        }
        self.dirty = true;
        match &mut self.model {
            Model::Playlists(p) => p.answer(a.tag, a.result),
            Model::Radio(r) => r.answer(a.tag, a.result),
            Model::Podcasts(p) => p.answer(a.tag, a.result),
            Model::Settings(s) => match a.tag {
                Tag::Settings(t) => s.answer(t, a.result),
                _ => Vec::new(),
            },
        }
    }

    /// Go in a field (or Enter on a real keyboard).
    pub fn enter(&mut self, id: FieldId) -> Vec<Effect> {
        self.tap(PanelTap::Go(id))
    }

    /// The field `id`, while the panel shows it.
    pub fn field(&mut self, id: FieldId) -> Option<&mut Field> {
        self.dirty = true;
        match &mut self.model {
            Model::Playlists(p) => p.field(id),
            Model::Radio(r) => r.field(id),
            Model::Podcasts(p) => p.field(id),
            Model::Settings(s) => match id {
                FieldId::Settings(f) => s.field(f),
                _ => None,
            },
        }
    }

    /// Whether it shows the field `id` now (marks nothing changed, unlike `field`).
    pub fn has_field(&self, id: FieldId) -> bool {
        self.fields().iter().any(|f| f.0 == id)
    }

    /// Its fields as they are, for drawing.
    pub fn fields(&self) -> Vec<(FieldId, &Field)> {
        match &self.model {
            Model::Playlists(p) => p.fields(),
            Model::Radio(r) => r.fields(),
            Model::Podcasts(p) => p.fields(),
            Model::Settings(s) => s.fields().into_iter().map(|(f, fd)| (FieldId::Settings(f), fd)).collect(),
        }
    }

    /// The field `id` was typed into.
    pub fn edited(&mut self, id: FieldId) {
        self.dirty = true;
        match &mut self.model {
            Model::Playlists(p) => p.edited(id),
            Model::Settings(s) => {
                if let FieldId::Settings(f) = id {
                    s.edited(f);
                }
            }
            Model::Radio(_) | Model::Podcasts(_) => {}
        }
    }

    /// Lay the panel out for the screen `m` if its items or the screen changed, and size its
    /// list; true if it laid out again. The items are made again only after something changed
    /// them (a tap, an answer, a field), not on every frame of a scroll.
    pub fn relayout(&mut self, m: &crate::geom::Metrics, text: &mut crate::text::Text) -> bool {
        let screen = [m.w, m.h, m.scale];
        let same_screen = self.laid.as_ref().is_some_and(|l| l.1 == screen);
        if !std::mem::take(&mut self.dirty) && same_screen {
            return false;
        }
        if let Model::Settings(st) = &mut self.model {
            st.screen_w = m.w; // what "auto" comes out as here
        }
        let items = self.items();
        if same_screen && self.laid.as_ref().is_some_and(|l| l.0 == items) {
            return false;
        }
        let laid = kit::layout(m, &items, self.density(), text, self.testids().1);
        self.list.set_content(laid.content_h, m.h);
        self.laid = Some((items, screen, laid));
        true
    }

    /// The group a jump went to, while it is held.
    fn pinned(&self) -> Option<u64> {
        match &self.model {
            Model::Podcasts(p) => p.pinned,
            _ => None,
        }
    }

    /// Every chart is in: the hold lets go once the heading is reached.
    fn release_pin(&mut self) {
        if let Model::Podcasts(p) = &mut self.model {
            if p.charts_done() {
                p.pinned = None;
            }
        }
    }

    /// A press or the wheel: a jump's hold lets go, and the panel scrolls freely.
    pub fn let_go(&mut self) {
        self.dirty = true;
        if let Model::Podcasts(p) = &mut self.model {
            p.pinned = None;
        }
        self.ease = None;
    }

    /// Keep a jump's heading at the top at `now` (ms): easing there, then snapped back each time
    /// a chart landing above it moves it (ruling 9). True while it eases.
    pub fn step_pin(&mut self, m: &crate::geom::Metrics, text: &mut crate::text::Text, now: f64) -> bool {
        let Some(id) = self.pinned() else {
            self.ease = None;
            return false;
        };
        self.relayout(m, text);
        let Some(y) = self.laid().and_then(|l| l.anchor(&id.to_string())) else { return false };
        let target = y - SCROLL_MARGIN;
        match self.ease {
            Some((from, start)) => {
                let start = start.unwrap_or(now);
                self.ease = Some((from, Some(start)));
                let t = ((now - start) / JUMP_MS).clamp(0.0, 1.0) as f32;
                let k = if t < 0.5 { 2.0 * t * t } else { 1.0 - (-2.0 * t + 2.0).powi(2) / 2.0 };
                self.list.set_offset(from + (target - from) * k);
                if t >= 1.0 {
                    self.ease = None;
                    self.release_pin();
                    return false;
                }
                true
            }
            None => {
                // snapped back to it (a chart landed above), then let go if that was the last
                self.list.set_offset(target);
                self.release_pin();
                false
            }
        }
    }

    /// The shelf as the server sends it now: Settings reads its values from it.
    pub fn shelf_changed(&mut self, shelf: &crate::server::model::ShelfResponse, sample: Vec<(String, Option<String>)>) -> Vec<Effect> {
        if let Model::Settings(s) = &mut self.model {
            self.dirty = true;
            return s.shelf_changed(shelf, sample);
        }
        Vec::new()
    }

    /// What the panel still holds to send, sent as it closes (Settings' slider save).
    pub fn flush_pending(&mut self) -> Vec<Effect> {
        match &mut self.model {
            Model::Settings(s) => s.flush_pending(),
            _ => Vec::new(),
        }
    }

    /// A key for Settings' slider (the arrows, Home, End).
    pub fn slider_key(&mut self, key: &str, now: f64) -> Vec<Effect> {
        match &mut self.model {
            Model::Settings(s) => {
                self.dirty = true;
                s.slider_key(key, now)
            }
            _ => Vec::new(),
        }
    }

    /// A slider key let go: the value it held back.
    pub fn slider_key_up(&mut self, now: f64) -> Vec<Effect> {
        match &mut self.model {
            Model::Settings(s) => s.slider_key_up(now),
            _ => Vec::new(),
        }
    }

    /// Settings' clock (ms on the app's), before a tap: a tap's time for what it starts.
    pub fn set_now(&mut self, now: f64) {
        if let Model::Settings(s) = &mut self.model {
            s.now = now;
        }
    }

    /// A wheel scroll on the panel (Settings: disarms, the slider keeps its keys).
    pub fn wheel(&mut self) {
        if let Model::Settings(s) = &mut self.model {
            if s.wheel() {
                self.dirty = true;
            }
        }
    }

    /// A press on the panel landing on `hit` (Settings: anything but an armed button blurs it).
    pub fn touch(&mut self, hit: Option<&PanelTap>) {
        if let Model::Settings(s) = &mut self.model {
            let t = match hit {
                Some(PanelTap::Settings(t)) => Some(t),
                _ => None,
            };
            if s.touch(t) {
                self.dirty = true;
            }
        }
    }

    /// Settings' full-size artwork, at a square `px` (None when not shown).
    pub fn lightbox_job(&self, px: u32) -> Option<crate::art::Job> {
        match &self.model {
            Model::Settings(s) => s.lightbox_job(px),
            _ => None,
        }
    }

    /// Something over the page holds every touch (a picker, the artwork full size).
    pub fn holds(&self) -> bool {
        self.picker().is_some() || self.lightbox_job(1).is_some()
    }

    /// Settings' open picker.
    pub fn picker(&self) -> Option<&crate::settings::kit::PickerOpen> {
        match &self.model {
            Model::Settings(s) => s.picker(),
            _ => None,
        }
    }

    /// When its next poll is due (ms on the app's clock): Settings' alone poll.
    pub fn next_poll(&self) -> Option<f64> {
        match &self.model {
            Model::Settings(s) => s.next_poll(),
            _ => None,
        }
    }

    /// The polls due at `now`.
    pub fn poll(&mut self, now: f64) -> Vec<Effect> {
        match &mut self.model {
            Model::Settings(s) => {
                self.dirty = true;
                s.poll(now)
            }
            _ => Vec::new(),
        }
    }

    /// The layout as last made, if any.
    pub fn laid(&self) -> Option<&Laid> {
        self.laid.as_ref().map(|l| &l.2)
    }
}

impl Tag {
    /// A request that changes what is on the shelf.
    fn writes(&self) -> bool {
        match self {
            Tag::Settings(t) => t.writes(),
            _ => matches!(self, Tag::Rename { .. } | Tag::Delete(_) | Tag::Remove(_) | Tag::Keep { .. } | Tag::Forget(_) | Tag::Subscribe(_) | Tag::Unsubscribe(_)),
        }
    }
}

/// An answer to whatever panel is up: one for a closed panel, or for an earlier one, is dropped,
/// but a change it made still refreshes the shelf (the web's onChanged runs after its panel goes).
pub fn deliver(panel: &mut Option<Panel>, a: Answer) -> Vec<Effect> {
    match panel.as_mut() {
        Some(p) if p.serial == a.serial => p.answer(a),
        _ if a.result.is_ok() && a.tag.writes() => match a.tag {
            Tag::Rename { id, .. } | Tag::Delete(id) | Tag::Remove(id) => vec![Effect::RefreshShelf, Effect::PlaylistChanged(id)],
            _ => vec![Effect::RefreshShelf],
        },
        _ => Vec::new(),
    }
}

/// The panel `kind`, numbered from `serial` (each one opened has its own).
pub fn next_panel(serial: &mut u64, kind: PanelKind) -> (Panel, Vec<Effect>) {
    *serial += 1;
    Panel::open(kind, *serial)
}

/// What a tap on the panel does.
#[derive(Clone, Debug, PartialEq)]
pub enum Route {
    Close,
    Field(FieldId, f32),
    Model(PanelTap),
    Nothing,
}

/// A tap's route: the tap that stops the list's coast (`ok` false) does nothing else, the ✕ too.
pub fn route_tap(tap: Option<PanelTap>, ok: bool) -> Route {
    match tap {
        _ if !ok => Route::Nothing,
        Some(PanelTap::Close) => Route::Close,
        Some(PanelTap::Field(id, x)) => Route::Field(id, x),
        Some(t) => Route::Model(t),
        None => Route::Nothing,
    }
}

/// How long a panel's request may take: a Bluetooth action waits past the server's own 60 s
/// pairing (review C), a repair for a whole scan, the rest as long as the server's own work.
pub fn timeout_for(tag: &Tag, method: &str) -> std::time::Duration {
    use crate::settings::SetTag;
    match tag {
        // a plain read (a poll among them) waits no longer than any of the wall's reads
        _ if method == "GET" => crate::server::http::READ_TIMEOUT,
        Tag::Settings(SetTag::BtAct | SetTag::BtCodecSet(_)) => crate::server::http::BT_TIMEOUT,
        Tag::Settings(SetTag::Repair(_)) => crate::server::http::REPAIR_TIMEOUT,
        _ => crate::server::http::CHOOSE_TIMEOUT,
    }
}

#[cfg(test)]
mod review_c_tests {
    use super::*;

    #[test]
    fn final_review_a_storage_poll_while_typing_keeps_the_page_where_it_is() {
        // Review Focus 4, at the panel: the field's words, its focus and the page's scroll stay
        use crate::settings::{SetField, SetTag, SetTap};
        let (mut p, _) = Panel::open(PanelKind::Settings, 1);
        p.serial = 1;
        let shelf: crate::server::model::ShelfResponse = serde_json::from_value(serde_json::json!({ "albums": [] })).unwrap();
        p.shelf_changed(&shelf, Vec::new());
        let m = crate::geom::metrics(1600.0, 720.0, 1.0, "auto");
        let mut text = crate::text::Text::new(1.0);
        let sources = serde_json::json!({ "canAddShares": true, "sources": [{ "id": 1, "kind": "smb", "label": "NAS", "state": "connected", "host": "nas" }] });
        let mut slot = Some(p);
        deliver(&mut slot, Answer { serial: 1, tag: Tag::Settings(SetTag::Storage), result: Ok(sources.clone()) });
        let mut p = slot.take().unwrap();
        p.tap(PanelTap::Settings(SetTap::ShareOpen));
        p.field(FieldId::Settings(SetField::ShareHost)).unwrap().insert("nas.lo");
        p.relayout(&m, &mut text);
        p.list.set_offset(300.0);
        let before = p.list.offset();
        assert!(before != 0.0, "scrolled down the page first");
        let mut slot = Some(p);
        deliver(&mut slot, Answer { serial: 1, tag: Tag::Settings(SetTag::Storage), result: Ok(sources) });
        let mut p = slot.take().unwrap();
        p.relayout(&m, &mut text);
        assert_eq!(p.list.offset(), before, "the page did not jump");
        let f = p.fields().into_iter().find(|f| f.0 == FieldId::Settings(SetField::ShareHost)).unwrap().1.clone();
        assert_eq!((f.value.as_str(), f.caret), ("nas.lo", 6));
    }

    #[test]
    fn bluetooth_actions_wait_past_the_server_s_pairing_and_a_repair_for_a_scan() {
        let t = |tag: crate::settings::SetTag| timeout_for(&Tag::Settings(tag), "POST");
        assert_eq!(timeout_for(&Tag::Settings(crate::settings::SetTag::Storage), "GET"), crate::server::http::READ_TIMEOUT, "a poll gives up at 10 s");
        assert!(t(crate::settings::SetTag::BtAct) >= std::time::Duration::from_secs(75));
        assert!(t(crate::settings::SetTag::BtCodecSet("a".into())) >= std::time::Duration::from_secs(75));
        assert_eq!(t(crate::settings::SetTag::Repair(1)), crate::server::http::REPAIR_TIMEOUT);
        assert_eq!(t(crate::settings::SetTag::Put("x")), crate::server::http::CHOOSE_TIMEOUT);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lists_answer(serial: u64) -> Answer {
        Answer { serial, tag: Tag::Lists(1), result: Ok(serde_json::json!({ "playlists": [{ "id": 7, "name": "Road", "itemCount": 3 }] })) }
    }

    #[test]
    fn an_answer_for_a_closed_panel_is_dropped() {
        // Review Focus 2: the panel closed, or another opened, while an answer was on its way
        let mut up: Option<Panel> = None;
        assert!(deliver(&mut up, lists_answer(1)).is_empty(), "nothing up: dropped");
        let (first, _) = Panel::open(PanelKind::Playlists, 1);
        up.replace(first);
        up.take(); // ✕
        let (second, _) = Panel::open(PanelKind::Playlists, 2);
        up.replace(second);
        let before = up.as_ref().unwrap().items();
        assert!(deliver(&mut up, lists_answer(1)).is_empty());
        assert_eq!(up.as_ref().unwrap().items(), before, "the old panel's answer changed nothing");
        deliver(&mut up, lists_answer(2));
        assert_ne!(up.as_ref().unwrap().items(), before, "its own answer lands");
        // another kind up: an answer for the playlists is not its
        let (radio, _) = Panel::open(PanelKind::Radio, 3);
        up.replace(radio);
        let before = up.as_ref().unwrap().items();
        deliver(&mut up, lists_answer(2));
        assert_eq!(up.as_ref().unwrap().items(), before);
    }

    #[test]
    fn each_panel_has_the_web_s_ids_and_density() {
        let ids: Vec<_> = [PanelKind::Playlists, PanelKind::Radio, PanelKind::Podcasts].into_iter().map(|k| Panel::open(k, 1).0).map(|p| (p.kind(), p.testids(), p.density())).collect();
        assert_eq!(
            ids,
            vec![
                (PanelKind::Playlists, ("playlists", "playlists-close"), Density::Normal),
                (PanelKind::Radio, ("radio-panel", "radio-close"), Density::Directory),
                (PanelKind::Podcasts, ("podcasts-panel", "podcasts-close"), Density::Directory),
            ]
        );
    }

    #[test]
    fn it_lays_out_again_only_when_it_changed() {
        // review A: covers were asked for only after a frame that laid nothing out again
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut t = crate::text::Text::new(1.0);
        let (mut p, _) = Panel::open(PanelKind::Playlists, 1);
        assert!(p.relayout(&m, &mut t));
        assert!(!p.relayout(&m, &mut t), "nothing changed");
        p.answer(lists_answer(1));
        assert!(p.relayout(&m, &mut t), "an answer");
        assert!(!p.relayout(&m, &mut t));
        assert!(p.relayout(&crate::geom::metrics(1920.0, 720.0, 1.0, "auto"), &mut t), "a new screen");
    }

    #[test]
    fn a_write_answered_after_the_panel_closed_still_refreshes_the_shelf() {
        // review B: the web's onChanged runs after its panel has gone
        let ok = |serial, tag| Answer { serial, tag, result: Ok(serde_json::json!({})) };
        let mut none: Option<Panel> = None;
        for tag in [Tag::Keep { station_ref: "r".into(), name: "n".into() }, Tag::Forget(1), Tag::Subscribe("f".into()), Tag::Unsubscribe(1)] {
            assert_eq!(deliver(&mut none, ok(1, tag.clone())), vec![Effect::RefreshShelf], "{tag:?}");
        }
        for tag in [Tag::Rename { id: 1, name: "x".into() }, Tag::Delete(1), Tag::Remove(1)] {
            assert_eq!(deliver(&mut none, ok(1, tag.clone())), vec![Effect::RefreshShelf, Effect::PlaylistChanged(1)], "{tag:?}");
        }
        let mut other = Some(Panel::open(PanelKind::Radio, 2).0);
        assert_eq!(deliver(&mut other, ok(1, Tag::Forget(1))), vec![Effect::RefreshShelf], "another panel up");
        assert!(deliver(&mut none, ok(1, Tag::Lists(1))).is_empty(), "a read refreshes nothing");
        assert!(deliver(&mut none, Answer { serial: 1, tag: Tag::Forget(1), result: Err(Refusal::default()) }).is_empty(), "a failed write neither");
    }

    #[test]
    fn each_panel_opened_has_its_own_serial() {
        // review A: the serial was only tested by hand-picked numbers
        let mut serial = 0;
        let (a, _) = next_panel(&mut serial, PanelKind::Playlists);
        let (b, _) = next_panel(&mut serial, PanelKind::Playlists);
        assert_ne!(a.serial, b.serial);
        let mut up = Some(b);
        let before = up.as_ref().unwrap().items();
        deliver(&mut up, lists_answer(a.serial));
        assert_eq!(up.as_ref().unwrap().items(), before);
    }

    #[test]
    fn the_tap_that_stops_a_coast_does_nothing_else_the_close_too() {
        // review A: the ✕ ignored the guard
        assert_eq!(route_tap(Some(PanelTap::Close), false), Route::Nothing);
        assert_eq!(route_tap(Some(PanelTap::Close), true), Route::Close);
        assert_eq!(route_tap(Some(PanelTap::Field(FieldId::RadioSearch, 30.0)), true), Route::Field(FieldId::RadioSearch, 30.0));
        assert_eq!(route_tap(Some(PanelTap::Back), true), Route::Model(PanelTap::Back));
        assert_eq!(route_tap(Some(PanelTap::Back), false), Route::Nothing);
        assert_eq!(route_tap(None, true), Route::Nothing);
    }

    #[test]
    fn looking_for_a_field_leaves_the_layout_alone() {
        // review C: the focus check each frame marked the panel changed, so it rebuilt every frame
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut t = crate::text::Text::new(1.0);
        let (mut p, _) = Panel::open(PanelKind::Radio, 1);
        p.relayout(&m, &mut t);
        assert!(p.has_field(FieldId::RadioSearch) && !p.has_field(FieldId::PodcastFeed));
        assert!(!p.relayout(&m, &mut t));
        assert!(!p.dirty, "has_field marks nothing");
    }
}
