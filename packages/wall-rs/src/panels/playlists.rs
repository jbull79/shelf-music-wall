//! ♫ Playlists (inventory F5; web playlists/PlaylistsPanel.tsx): the list, and one playlist.

use super::kit::{Btn, BtnStyle, Form, Item, Lead, Row};
use super::{Effect, FieldId, PanelTap, Tag};
use crate::field::Field;
use crate::server::http::Refusal;
use crate::server::http::cover_path;
use crate::server::model::{PlaylistDetail, PlaylistSummary};

/// Bug 7: the web says "from its ⋯ button", which the wall does not have (the owner, 2026-10-19).
pub const EMPTY: &str = "No playlists yet. Add a track or an album with its \u{271a} Add to\u{2026} button to make one.";

/// What is on its way, one of a kind at a time (ruling 3).
#[derive(Clone, Copy, Debug, PartialEq)]
enum Busy {
    Rename,
    Delete,
    Remove,
}

#[derive(Clone, Debug, Default)]
pub struct Playlists {
    /// `None` until the list has come.
    pub lists: Option<Vec<PlaylistSummary>>,
    /// The playlist open in the panel.
    pub open: Option<PlaylistDetail>,
    /// The h2 is the rename form, with this name in it.
    renaming: bool,
    name: Field,
    confirm_delete: bool,
    pub error: Option<String>,
    /// What is on its way, and for which playlist (one of a kind for each, ruling 3).
    busy: Vec<(Busy, u64)>,
    /// The playlist last asked to open: only its answer opens (ruling 3).
    opening: Option<u64>,
    /// The list could not be loaded (its empty line is not shown then).
    load_failed: bool,
    /// Numbers the list's loads: only the newest is taken.
    loads: u64,
}

impl Playlists {
    pub fn open() -> (Playlists, Vec<Effect>) {
        let mut p = Playlists::default();
        let load = p.load();
        (p, vec![load])
    }

    fn load(&mut self) -> Effect {
        self.loads += 1;
        Effect::Get { tag: Tag::Lists(self.loads), path: "/api/playlists".into() }
    }

    pub fn items(&self) -> Vec<Item> {
        match &self.open {
            None => self.list_items(),
            Some(d) => self.detail_items(d),
        }
    }

    fn list_items(&self) -> Vec<Item> {
        let mut out = vec![Item::H2 { text: "Playlists".into(), testid: None }];
        // ruling 1: the list's own failures are said here, under the h2
        if let Some(e) = &self.error {
            out.push(Item::Error { text: e.clone(), testid: Some("playlist-error") });
        }
        if self.lists.as_ref().is_some_and(|l| l.is_empty()) && !self.load_failed {
            out.push(Item::Empty { text: EMPTY.into(), testid: Some("playlists-empty") });
        }
        let rows = self
            .lists
            .iter()
            .flatten()
            .map(|p| Row { count: true, key: p.id.to_string(), testid: Some("playlist-entry"), tap: Some(PanelTap::OpenList(p.id)), ..Row::new("\u{266b}", &p.name, &p.item_count.to_string()) })
            .collect();
        out.push(Item::Rows { testid: None, rows, ranked: false });
        out
    }

    fn detail_items(&self, d: &PlaylistDetail) -> Vec<Item> {
        let mut out = vec![Item::Back(Btn::new("\u{2039} Playlists", PanelTap::Back, "playlist-back", BtnStyle::Back))];
        if self.renaming {
            let save = Btn::new("Save", PanelTap::Go(FieldId::PlaylistRename), "playlist-rename-save", BtnStyle::Save);
            out.push(Item::Field { id: FieldId::PlaylistRename, testid: "playlist-rename-name", placeholder: "", button: save, form: Form::Rename });
        } else {
            out.push(Item::H2 { text: d.name.clone(), testid: Some("playlist-name") });
        }
        let auto = d.auto.is_some();
        if auto {
            out.push(Item::Empty { text: "Shelf fills this playlist itself.".into(), testid: Some("playlist-auto") });
        } else {
            let mut acts = vec![Btn::new("Rename", PanelTap::Rename, "playlist-rename", BtnStyle::Action)];
            if self.confirm_delete {
                acts.push(Btn::new(&format!("Delete \u{201c}{}\u{201d}", d.name), PanelTap::DeleteConfirm, "playlist-delete-confirm", BtnStyle::Danger));
                acts.push(Btn::new("Cancel", PanelTap::DeleteCancel, "playlist-delete-cancel", BtnStyle::Action));
            } else {
                acts.push(Btn::new("Delete\u{2026}", PanelTap::DeleteAsk, "playlist-delete", BtnStyle::Action));
            }
            out.push(Item::Actions(acts));
        }
        if let Some(e) = &self.error {
            out.push(Item::Error { text: e.clone(), testid: Some("playlist-error") });
        }
        if d.items.is_empty() {
            out.push(Item::Empty { text: "Nothing in this playlist yet.".into(), testid: Some("playlist-empty") });
        }
        let rows = d
            .items
            .iter()
            .map(|it| {
                let lead = match &it.album_work_id {
                    Some(a) => Lead::Cover(cover_path(a, "small", it.art_hash.as_deref())),
                    None => Lead::Glyph("?".into()),
                };
                let title = it.title.clone().unwrap_or_else(|| format!("Unavailable \u{2014} {}", it.work_id));
                let sub = if it.kind == "album" { format!("Album \u{b7} {} tracks", it.track_count.unwrap_or(0)) } else { it.artist.clone().unwrap_or_default() };
                let right = if auto { vec![] } else { vec![Btn::new("\u{2715}", PanelTap::RemoveItem { position: it.position, work_id: it.work_id.clone() }, "playlist-item-remove", BtnStyle::Remove).key(it.position.to_string())] };
                Row { lead, missing: it.missing, key: it.position.to_string(), testid: Some("playlist-item"), right, ..Row::new("", &title, &sub) }
            })
            .collect();
        out.push(Item::Rows { testid: None, rows, ranked: false });
        out
    }

    /// Start `b` for playlist `id` unless one is already on its way.
    fn begin(&mut self, b: Busy, id: u64) -> bool {
        if self.busy.contains(&(b, id)) {
            return false;
        }
        self.busy.push((b, id));
        true
    }
    fn done(&mut self, b: Busy, id: u64) {
        self.busy.retain(|x| *x != (b, id));
    }

    pub fn tap(&mut self, t: PanelTap) -> Vec<Effect> {
        let id = self.open.as_ref().map(|d| d.id);
        match (t, id) {
            (PanelTap::OpenList(id), _) => {
                self.error = None;
                self.confirm_delete = false;
                self.renaming = false;
                self.opening = Some(id);
                vec![Effect::Get { tag: Tag::Open(id), path: format!("/api/playlists/{id}") }]
            }
            (PanelTap::Back, _) => {
                self.back();
                vec![self.load()]
            }
            (PanelTap::Rename, Some(_)) => {
                let name = self.open.as_ref().map(|d| d.name.clone()).unwrap_or_default();
                self.name = Field::new(&name);
                self.error = None;
                // autoFocus runs when the form appears, not again while it is up (as the web's)
                if std::mem::replace(&mut self.renaming, true) {
                    Vec::new()
                } else {
                    vec![Effect::Focus(FieldId::PlaylistRename)]
                }
            }
            (PanelTap::Go(FieldId::PlaylistRename), Some(id)) if self.renaming => {
                let name = self.name.value.trim().to_string();
                if name.is_empty() {
                    self.error = Some("Give the playlist a name".into());
                    return Vec::new();
                }
                if !self.begin(Busy::Rename, id) {
                    return Vec::new();
                }
                vec![Effect::Send { tag: Tag::Rename { id, name: name.clone() }, method: "PATCH", path: format!("/api/playlists/{id}"), body: Some(serde_json::json!({ "name": name })) }]
            }
            (PanelTap::DeleteAsk, Some(_)) => {
                self.confirm_delete = true;
                Vec::new()
            }
            (PanelTap::DeleteCancel, _) => {
                self.confirm_delete = false;
                Vec::new()
            }
            (PanelTap::DeleteConfirm, Some(id)) if self.begin(Busy::Delete, id) => vec![Effect::Send { tag: Tag::Delete(id), method: "DELETE", path: format!("/api/playlists/{id}"), body: None }],
            (PanelTap::RemoveItem { position, work_id }, Some(id)) if self.begin(Busy::Remove, id) => {
                vec![Effect::Send { tag: Tag::Remove(id), method: "DELETE", path: format!("/api/playlists/{id}/items/{position}"), body: Some(serde_json::json!({ "workId": work_id })) }]
            }
            _ => Vec::new(),
        }
    }

    /// Back to the list (it is fetched again).
    fn back(&mut self) {
        self.open = None;
        self.opening = None;
        self.renaming = false;
        self.confirm_delete = false;
        self.error = None;
    }

    fn refetch(id: u64, conflict: bool) -> Effect {
        Effect::Get { tag: Tag::Refetch { id, conflict }, path: format!("/api/playlists/{id}") }
    }

    pub fn answer(&mut self, tag: Tag, result: Result<serde_json::Value, Refusal>) -> Vec<Effect> {
        let open = self.open.as_ref().map(|d| d.id);
        match (tag, result) {
            (Tag::Lists(n), _) if n != self.loads => {}
            (Tag::Lists(_), Ok(v)) => {
                self.lists = Some(serde_json::from_value::<crate::server::model::PlaylistList>(v).map(|l| l.playlists).unwrap_or_default());
                self.load_failed = false;
            }
            (Tag::Lists(_), Err(_)) => {
                self.lists = Some(Vec::new());
                self.load_failed = true;
                if open.is_none() {
                    self.error = Some("Could not load playlists".into());
                }
            }
            // only the playlist last asked for opens, and it opens clean
            (Tag::Open(id), res) if self.opening == Some(id) => {
                self.opening = None;
                match res.ok().and_then(|v| serde_json::from_value::<PlaylistDetail>(v).ok()) {
                    Some(d) => {
                        self.open = Some(d);
                        self.renaming = false;
                        self.confirm_delete = false;
                    }
                    None => self.error = Some("Could not open that playlist".into()),
                }
            }
            // a refetch for the playlist still open; its failure said, not thrown (ruling 4)
            (Tag::Refetch { id, conflict }, res) => {
                if !conflict {
                    self.done(Busy::Remove, id);
                }
                if Some(id) == open {
                    match res.ok().and_then(|v| serde_json::from_value(v).ok()) {
                        Some(d) => self.open = Some(d),
                        None => self.error = Some(if conflict { "Could not open that playlist" } else { "Could not remove that item" }.into()),
                    }
                }
                if conflict {
                    self.done(Busy::Remove, id);
                }
            }
            (Tag::Rename { id, name }, res) => {
                self.done(Busy::Rename, id);
                let here = Some(id) == open;
                match res {
                    Ok(_) => {
                        if here {
                            if let Some(d) = self.open.as_mut() {
                                d.name = name;
                            }
                            self.renaming = false;
                            self.error = None;
                        }
                        return vec![Effect::RefreshShelf, Effect::PlaylistChanged(id)]; // ruling 2
                    }
                    Err(r) if here => self.error = Some(if r.status == Some(409) { "That name is already taken" } else { "Could not rename it" }.into()),
                    Err(_) => {}
                }
            }
            (Tag::Delete(id), res) => {
                self.done(Busy::Delete, id);
                match res {
                    Ok(_) if Some(id) == open => {
                        self.back();
                        return vec![self.load(), Effect::RefreshShelf, Effect::PlaylistChanged(id)];
                    }
                    Ok(_) if open.is_none() => return vec![self.load(), Effect::RefreshShelf, Effect::PlaylistChanged(id)],
                    Ok(_) => return vec![Effect::RefreshShelf, Effect::PlaylistChanged(id)],
                    Err(_) if Some(id) == open => self.error = Some("Could not delete it".into()),
                    Err(_) => {}
                }
            }
            (Tag::Remove(id), res) => {
                let here = Some(id) == open;
                match res {
                    // the rows' positions are stale until the refetch lands: Remove waits for it
                    Ok(_) if here => return vec![Playlists::refetch(id, false), Effect::RefreshShelf, Effect::PlaylistChanged(id)],
                    Err(r) if here && r.status == Some(409) => {
                        // the list moved under it: fetched again, honestly, never retried
                        self.error = Some("That list changed elsewhere \u{2014} reloaded it".into());
                        return vec![Playlists::refetch(id, true), Effect::RefreshShelf, Effect::PlaylistChanged(id)];
                    }
                    Err(_) if here => {
                        self.done(Busy::Remove, id);
                        self.error = Some("Could not remove that item".into());
                    }
                    Ok(_) => {
                        self.done(Busy::Remove, id);
                        return vec![Effect::RefreshShelf, Effect::PlaylistChanged(id)];
                    }
                    Err(r) => {
                        self.done(Busy::Remove, id);
                        if r.status == Some(409) {
                            return vec![Effect::RefreshShelf, Effect::PlaylistChanged(id)];
                        }
                    }
                }
            }
            _ => {}
        }
        Vec::new()
    }

    pub fn field(&mut self, id: FieldId) -> Option<&mut Field> {
        (id == FieldId::PlaylistRename && self.renaming && self.open.is_some()).then_some(&mut self.name)
    }
    pub fn fields(&self) -> Vec<(FieldId, &Field)> {
        if self.renaming && self.open.is_some() {
            vec![(FieldId::PlaylistRename, &self.name)]
        } else {
            Vec::new()
        }
    }
    /// The name was typed into: what was said about it goes (the web's onChange).
    pub fn edited(&mut self, id: FieldId) {
        if id == FieldId::PlaylistRename {
            self.error = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    pub(super) fn listed(v: serde_json::Value) -> Playlists {
        let (mut p, fx) = Playlists::open();
        assert_eq!(fx, vec![Effect::Get { tag: Tag::Lists(1), path: "/api/playlists".into() }]);
        p.answer(Tag::Lists(1), Ok(v));
        p
    }
    pub(super) fn refused(status: Option<u16>) -> Result<serde_json::Value, Refusal> {
        Err(Refusal { status, reason: None })
    }
    fn rows(items: &[Item]) -> Vec<crate::panels::kit::Row> {
        items.iter().filter_map(|i| if let Item::Rows { rows, .. } = i { Some(rows.clone()) } else { None }).flatten().collect()
    }
    fn texts(items: &[Item]) -> Vec<(String, Option<&'static str>)> {
        items.iter().filter_map(|i| match i {
            Item::Error { text, testid } | Item::Empty { text, testid } => Some((text.clone(), *testid)),
            _ => None,
        }).collect()
    }

    #[test]
    fn the_list_loads_and_lists_each_playlist_with_its_count() {
        let p = listed(json!({ "playlists": [{ "id": 3, "name": "Road", "itemCount": 12 }, { "id": 9, "name": "Mix", "itemCount": 0 }] }));
        let items = p.items();
        assert_eq!(items[0], Item::H2 { text: "Playlists".into(), testid: None });
        let r = rows(&items);
        assert_eq!(r.len(), 2);
        assert_eq!((r[0].title.as_str(), r[0].sub.as_str(), r[0].count, r[0].key.as_str(), r[0].testid), ("Road", "12", true, "3", Some("playlist-entry")));
        assert_eq!(r[0].lead, Lead::Glyph("\u{266b}".into()));
        assert_eq!(r[1].tap, Some(PanelTap::OpenList(9)));
        assert!(texts(&items).is_empty(), "no empty line while there are playlists");
    }

    #[test]
    fn an_empty_list_says_how_to_make_one() {
        let (p, _) = Playlists::open();
        assert!(texts(&p.items()).is_empty(), "nothing said before the list comes");
        let p = listed(json!({ "playlists": [] }));
        assert_eq!(texts(&p.items()), vec![("No playlists yet. Add a track or an album with its \u{271a} Add to\u{2026} button to make one.".into(), Some("playlists-empty"))]);
    }

    #[test]
    fn a_failed_load_or_open_says_so_on_the_list() {
        // ruling 1: the web never shows these
        let (mut p, _) = Playlists::open();
        p.answer(Tag::Lists(1), refused(None));
        assert_eq!(p.lists, Some(vec![]));
        assert_eq!(texts(&p.items()), vec![("Could not load playlists".into(), Some("playlist-error"))], "review A: not also 'No playlists yet'");
        let mut p = listed(json!({ "playlists": [{ "id": 3, "name": "Road", "itemCount": 1 }] }));
        assert_eq!(p.tap(PanelTap::OpenList(3)), vec![Effect::Get { tag: Tag::Open(3), path: "/api/playlists/3".into() }]);
        p.answer(Tag::Open(3), refused(Some(500)));
        assert!(p.open.is_none());
        assert_eq!(texts(&p.items()), vec![("Could not open that playlist".into(), Some("playlist-error"))]);
        // the error sits under the h2
        assert!(matches!(p.items()[1], Item::Error { .. }));
    }

    fn detail() -> serde_json::Value {
        json!({ "id": 3, "name": "Road", "items": [
            { "position": 0, "workId": "h1:a", "kind": "album", "title": "Abbey Road", "artist": "The Beatles", "albumWorkId": "h1:a", "artHash": "ab", "trackCount": 17, "missing": false },
            { "position": 1, "workId": "t:9", "kind": "track", "title": "Waterloo", "artist": "ABBA", "albumWorkId": "h1:b", "artHash": null, "missing": false },
            { "position": 2, "workId": "t:gone", "kind": "track", "title": null, "artist": null, "albumWorkId": null, "missing": true }
        ] })
    }
    fn opened() -> Playlists {
        let mut p = listed(json!({ "playlists": [{ "id": 3, "name": "Road", "itemCount": 3 }] }));
        p.tap(PanelTap::OpenList(3));
        p.answer(Tag::Open(3), Ok(detail()));
        p
    }
    fn btns(items: &[Item]) -> Vec<(String, &'static str, BtnStyle)> {
        items.iter().flat_map(|i| match i {
            Item::Actions(b) => b.clone(),
            Item::Back(b) => vec![b.clone()],
            Item::Field { button, .. } => vec![button.clone()],
            _ => vec![],
        }).map(|b| (b.label, b.testid, b.style)).collect()
    }

    #[test]
    fn a_playlist_shelf_fills_itself_has_no_rename_delete_or_remove() {
        let mut p = listed(json!({ "playlists": [{ "id": 3, "name": "Sunday music", "itemCount": 1, "auto": "sunday" }] }));
        p.tap(PanelTap::OpenList(3));
        let mut d = detail();
        d["auto"] = json!("sunday");
        p.answer(Tag::Open(3), Ok(d));
        let items = p.items();
        let b = btns(&items);
        assert!(!b.iter().any(|(_, id, _)| *id == "playlist-rename" || *id == "playlist-delete"), "{b:?}");
        assert!(rows(&items).iter().all(|r| r.right.is_empty()), "no remove buttons");
        assert!(items.contains(&Item::Empty { text: "Shelf fills this playlist itself.".into(), testid: Some("playlist-auto") }));
    }

    #[test]
    fn back_goes_to_the_list_and_reloads_it() {
        let mut p = opened();
        let items = p.items();
        assert_eq!(btns(&items)[0], ("\u{2039} Playlists".into(), "playlist-back", BtnStyle::Back));
        assert!(items.contains(&Item::H2 { text: "Road".into(), testid: Some("playlist-name") }));
        p.error = Some("x".into());
        assert_eq!(p.tap(PanelTap::Back), vec![Effect::Get { tag: Tag::Lists(2), path: "/api/playlists".into() }]);
        assert!(p.open.is_none() && p.error.is_none());
        assert!(p.items().contains(&Item::H2 { text: "Playlists".into(), testid: None }));
    }

    #[test]
    fn rename_saves_says_why_not_and_refreshes_the_shelf() {
        let mut p = opened();
        assert_eq!(p.tap(PanelTap::Rename), vec![Effect::Focus(FieldId::PlaylistRename)], "autoFocus");
        assert_eq!(p.field(FieldId::PlaylistRename).unwrap().value, "Road", "prefilled");
        let items = p.items();
        assert!(items.iter().any(|i| matches!(i, Item::Field { id: FieldId::PlaylistRename, testid: "playlist-rename-name", form: crate::panels::kit::Form::Rename, .. })));
        assert!(!items.iter().any(|i| matches!(i, Item::H2 { .. })), "the form in the h2's place");
        assert!(btns(&items).contains(&("Save".into(), "playlist-rename-save", BtnStyle::Save)));
        // blank
        p.field(FieldId::PlaylistRename).unwrap().set_value("  ");
        assert!(p.tap(PanelTap::Go(FieldId::PlaylistRename)).is_empty());
        assert_eq!(p.error.as_deref(), Some("Give the playlist a name"));
        p.edited(FieldId::PlaylistRename);
        assert!(p.error.is_none(), "typing clears it");
        // taken, then a failure
        p.field(FieldId::PlaylistRename).unwrap().set_value(" Trip ");
        let send = p.tap(PanelTap::Go(FieldId::PlaylistRename));
        assert_eq!(send, vec![Effect::Send { tag: Tag::Rename { id: 3, name: "Trip".into() }, method: "PATCH", path: "/api/playlists/3".into(), body: Some(json!({ "name": "Trip" })) }]);
        assert!(p.tap(PanelTap::Go(FieldId::PlaylistRename)).is_empty(), "one at a time (ruling 3)");
        p.answer(Tag::Rename { id: 3, name: "Trip".into() }, refused(Some(409)));
        assert_eq!(p.error.as_deref(), Some("That name is already taken"));
        p.tap(PanelTap::Go(FieldId::PlaylistRename));
        p.answer(Tag::Rename { id: 3, name: "Trip".into() }, refused(None));
        assert_eq!(p.error.as_deref(), Some("Could not rename it"));
        // saved: the h2 shows it, the shelf follows (ruling 2)
        p.tap(PanelTap::Go(FieldId::PlaylistRename));
        assert_eq!(p.answer(Tag::Rename { id: 3, name: "Trip".into() }, Ok(json!({ "ok": true }))), vec![Effect::RefreshShelf, Effect::PlaylistChanged(3)]);
        assert!(p.items().contains(&Item::H2 { text: "Trip".into(), testid: Some("playlist-name") }));
        assert!(p.field(FieldId::PlaylistRename).is_none(), "the form has gone");
    }

    #[test]
    fn delete_asks_then_deletes_and_goes_back() {
        let mut p = opened();
        assert_eq!(btns(&p.items())[1..], [("Rename".into(), "playlist-rename", BtnStyle::Action), ("Delete\u{2026}".into(), "playlist-delete", BtnStyle::Action)]);
        assert!(p.tap(PanelTap::DeleteAsk).is_empty());
        assert_eq!(btns(&p.items())[1..], [("Rename".into(), "playlist-rename", BtnStyle::Action), ("Delete \u{201c}Road\u{201d}".into(), "playlist-delete-confirm", BtnStyle::Danger), ("Cancel".into(), "playlist-delete-cancel", BtnStyle::Action)]);
        p.tap(PanelTap::DeleteCancel);
        assert_eq!(btns(&p.items()).len(), 3);
        p.tap(PanelTap::DeleteAsk);
        assert_eq!(p.tap(PanelTap::DeleteConfirm), vec![Effect::Send { tag: Tag::Delete(3), method: "DELETE", path: "/api/playlists/3".into(), body: None }]);
        assert!(p.tap(PanelTap::DeleteConfirm).is_empty(), "one at a time");
        p.answer(Tag::Delete(3), refused(Some(500)));
        assert_eq!(p.error.as_deref(), Some("Could not delete it"));
        p.tap(PanelTap::DeleteConfirm);
        let fx = p.answer(Tag::Delete(3), Ok(json!({ "ok": true })));
        assert!(fx.contains(&Effect::RefreshShelf) && fx.iter().any(|e| matches!(e, Effect::Get { tag: Tag::Lists(_), .. })));
        assert!(p.open.is_none(), "back to the list");
    }

    #[test]
    fn an_item_is_removed_by_its_position_and_work_id() {
        let mut p = opened();
        let r = rows(&p.items());
        assert_eq!(r[1].right[0].testid, "playlist-item-remove");
        assert_eq!(r[1].right[0].style, BtnStyle::Remove);
        assert_eq!(r[1].right[0].label, "\u{2715}");
        let fx = p.tap(r[1].right[0].tap.clone());
        assert_eq!(fx, vec![Effect::Send { tag: Tag::Remove(3), method: "DELETE", path: "/api/playlists/3/items/1".into(), body: Some(json!({ "workId": "t:9" })) }]);
        assert!(p.tap(r[0].right[0].tap.clone()).is_empty(), "one at a time");
        let fx = p.answer(Tag::Remove(3), Ok(json!({ "ok": true })));
        assert_eq!(fx, vec![Effect::Get { tag: Tag::Refetch { id: 3, conflict: false }, path: "/api/playlists/3".into() }, Effect::RefreshShelf, Effect::PlaylistChanged(3)]);
        // review A: the rows' positions are stale until the refetch lands, so ✕ waits for it
        assert!(p.tap(r[0].right[0].tap.clone()).is_empty(), "waits for the refetch");
        p.answer(Tag::Refetch { id: 3, conflict: false }, Ok(detail()));
        p.tap(r[0].right[0].tap.clone());
        p.answer(Tag::Remove(3), refused(Some(500)));
        assert_eq!(p.error.as_deref(), Some("Could not remove that item"));
    }

    #[test]
    fn a_list_changed_elsewhere_reloads_and_says_so() {
        // Review Focus 5 and ruling 4
        let mut p = opened();
        p.tap(PanelTap::RemoveItem { position: 1, work_id: "t:9".into() });
        let fx = p.answer(Tag::Remove(3), refused(Some(409)));
        assert_eq!(p.error.as_deref(), Some("That list changed elsewhere \u{2014} reloaded it"));
        assert_eq!(fx, vec![Effect::Get { tag: Tag::Refetch { id: 3, conflict: true }, path: "/api/playlists/3".into() }, Effect::RefreshShelf, Effect::PlaylistChanged(3)]);
        let mut fresh = detail();
        fresh["items"].as_array_mut().unwrap().remove(1);
        p.answer(Tag::Refetch { id: 3, conflict: true }, Ok(fresh));
        assert_eq!(rows(&p.items()).len(), 2, "reloaded");
        assert_eq!(p.error.as_deref(), Some("That list changed elsewhere \u{2014} reloaded it"), "and still says so");
        p.tap(PanelTap::RemoveItem { position: 0, work_id: "h1:a".into() });
        p.answer(Tag::Remove(3), refused(Some(409)));
        p.answer(Tag::Refetch { id: 3, conflict: true }, refused(None));
        assert_eq!(p.error.as_deref(), Some("Could not open that playlist"), "ruling 4");
        // a refetch for a playlist no longer open changes nothing
        p.tap(PanelTap::Back);
        p.answer(Tag::Refetch { id: 3, conflict: false }, Ok(detail()));
        assert!(p.open.is_none());
    }

    #[test]
    fn items_show_their_cover_or_a_question_mark() {
        let p = opened();
        let r = rows(&p.items());
        assert_eq!(r[0].lead, Lead::Cover("/api/art/cover/h1%3Aa/small.jpg?v=ab".into()));
        assert_eq!((r[0].title.as_str(), r[0].sub.as_str()), ("Abbey Road", "Album \u{b7} 17 tracks"));
        assert_eq!((r[1].title.as_str(), r[1].sub.as_str()), ("Waterloo", "ABBA"));
        assert_eq!(r[2].lead, Lead::Glyph("?".into()));
        assert_eq!(r[2].title, "Unavailable \u{2014} t:gone");
        assert!(r[2].missing && !r[0].missing);
        assert_eq!((r[2].key.as_str(), r[2].testid, r[2].tap.clone()), ("2", Some("playlist-item"), None), "rows are not tappable");
        let mut e = opened();
        e.tap(PanelTap::OpenList(3));
        e.answer(Tag::Open(3), Ok(json!({ "id": 3, "name": "Road", "items": [] })));
        assert_eq!(texts(&e.items()), vec![("Nothing in this playlist yet.".into(), Some("playlist-empty"))]);
    }

    #[test]
    fn an_open_for_an_earlier_tap_is_dropped() {
        // review A: the later tap wins, and an answer after Back opens nothing
        let mut p = listed(json!({ "playlists": [{ "id": 3, "name": "Road", "itemCount": 3 }, { "id": 9, "name": "Mix", "itemCount": 0 }] }));
        p.tap(PanelTap::OpenList(3));
        p.tap(PanelTap::OpenList(9));
        p.answer(Tag::Open(9), Ok(json!({ "id": 9, "name": "Mix", "items": [] })));
        p.answer(Tag::Open(3), Ok(detail()));
        assert_eq!(p.open.as_ref().map(|d| d.id), Some(9));
        p.tap(PanelTap::Back);
        p.tap(PanelTap::OpenList(3));
        p.tap(PanelTap::Back);
        p.answer(Tag::Open(3), Ok(detail()));
        assert!(p.open.is_none(), "went back before it came");
        // an open landing starts clean: no rename form or confirm carried over
        let mut p = opened();
        p.tap(PanelTap::Rename);
        p.tap(PanelTap::DeleteAsk);
        p.tap(PanelTap::OpenList(3));
        p.answer(Tag::Open(3), Ok(detail()));
        assert!(p.field(FieldId::PlaylistRename).is_none());
        assert!(!p.items().iter().any(|i| matches!(i, Item::Actions(b) if b.iter().any(|b| b.testid == "playlist-delete-confirm"))));
    }

    #[test]
    fn answers_for_a_playlist_no_longer_open_change_only_the_shelf() {
        // review A: rename A, go back, open B: A's answer must not rename B on screen
        let mut p = opened();
        p.tap(PanelTap::Rename);
        p.field(FieldId::PlaylistRename).unwrap().set_value("Trip");
        p.tap(PanelTap::Go(FieldId::PlaylistRename));
        p.tap(PanelTap::Back);
        p.tap(PanelTap::OpenList(9));
        p.answer(Tag::Open(9), Ok(json!({ "id": 9, "name": "Mix", "items": [] })));
        assert_eq!(p.answer(Tag::Rename { id: 3, name: "Trip".into() }, Ok(json!({}))), vec![Effect::RefreshShelf, Effect::PlaylistChanged(3)]);
        assert!(p.items().contains(&Item::H2 { text: "Mix".into(), testid: Some("playlist-name") }));
        assert_eq!(p.answer(Tag::Delete(3), Ok(json!({}))), vec![Effect::RefreshShelf, Effect::PlaylistChanged(3)], "B stays open");
        assert_eq!(p.open.as_ref().map(|d| d.id), Some(9));
        assert_eq!(p.answer(Tag::Remove(3), Ok(json!({}))), vec![Effect::RefreshShelf, Effect::PlaylistChanged(3)], "no refetch for A");
        p.answer(Tag::Rename { id: 3, name: "Trip".into() }, refused(Some(409)));
        assert!(p.error.is_none(), "A's refusal is not said on B");
        // a delete answered on the list reloads it
        p.tap(PanelTap::Back);
        let fx = p.answer(Tag::Delete(9), Ok(json!({})));
        assert!(fx.contains(&Effect::RefreshShelf) && fx.iter().any(|e| matches!(e, Effect::Get { tag: Tag::Lists(_), .. })));
    }

    #[test]
    fn each_kind_waits_only_for_its_own() {
        // review A: one busy slot let a remove's answer clear the delete's guard
        let mut p = opened();
        assert_eq!(p.tap(PanelTap::RemoveItem { position: 1, work_id: "t:9".into() }).len(), 1);
        p.tap(PanelTap::DeleteAsk);
        assert_eq!(p.tap(PanelTap::DeleteConfirm).len(), 1);
        p.answer(Tag::Remove(3), refused(Some(500)));
        assert!(p.tap(PanelTap::DeleteConfirm).is_empty(), "the delete is still on its way");
    }

    #[test]
    fn a_failed_refetch_after_a_remove_says_the_remove_failed() {
        // review A: the web's try covers the DELETE and the refetch
        let mut p = opened();
        p.tap(PanelTap::RemoveItem { position: 1, work_id: "t:9".into() });
        p.answer(Tag::Remove(3), Ok(json!({})));
        p.answer(Tag::Refetch { id: 3, conflict: false }, refused(None));
        assert_eq!(p.error.as_deref(), Some("Could not remove that item"));
    }

    #[test]
    fn an_older_list_is_dropped_and_a_failed_reload_lists_nothing() {
        // review C: the list's loads were not numbered; a failed reload kept a deleted playlist
        let mut p = listed(json!({ "playlists": [{ "id": 3, "name": "Road", "itemCount": 3 }] }));
        let l2 = p.tap(PanelTap::Back);
        let l3 = p.tap(PanelTap::Back);
        assert_eq!((l2[0].clone(), l3[0].clone()), (Effect::Get { tag: Tag::Lists(2), path: "/api/playlists".into() }, Effect::Get { tag: Tag::Lists(3), path: "/api/playlists".into() }));
        p.answer(Tag::Lists(3), Ok(json!({ "playlists": [] })));
        p.answer(Tag::Lists(2), Ok(json!({ "playlists": [{ "id": 3, "name": "Road", "itemCount": 3 }] })));
        assert!(rows(&p.items()).is_empty(), "the older list is dropped");
        let mut p = listed(json!({ "playlists": [{ "id": 3, "name": "Road", "itemCount": 3 }] }));
        p.tap(PanelTap::Back);
        p.answer(Tag::Lists(2), refused(None));
        assert!(rows(&p.items()).is_empty(), "a failed reload lists nothing");
    }

    #[test]
    fn rename_again_does_not_bring_the_keyboard_back() {
        // final review: the web's input stays mounted, so autoFocus does not run again
        let mut p = opened();
        assert_eq!(p.tap(PanelTap::Rename), vec![Effect::Focus(FieldId::PlaylistRename)]);
        p.field(FieldId::PlaylistRename).unwrap().set_value("typed");
        assert!(p.tap(PanelTap::Rename).is_empty());
        assert_eq!(p.field(FieldId::PlaylistRename).unwrap().value, "Road", "the name put back");
    }

    #[test]
    fn a_change_to_a_playlist_says_which_so_its_open_view_follows() {
        // final review: the playlist open on the wall under the panel kept its old rows
        let mut p = opened();
        p.tap(PanelTap::RemoveItem { position: 1, work_id: "t:9".into() });
        assert!(p.answer(Tag::Remove(3), Ok(json!({}))).contains(&Effect::PlaylistChanged(3)));
        p.answer(Tag::Refetch { id: 3, conflict: false }, Ok(detail()));
        p.tap(PanelTap::Rename);
        p.field(FieldId::PlaylistRename).unwrap().set_value("Trip");
        p.tap(PanelTap::Go(FieldId::PlaylistRename));
        assert!(p.answer(Tag::Rename { id: 3, name: "Trip".into() }, Ok(json!({}))).contains(&Effect::PlaylistChanged(3)));
        assert!(crate::panels::deliver(&mut None, crate::panels::Answer { serial: 9, tag: Tag::Delete(3), result: Ok(json!({})) }).contains(&Effect::PlaylistChanged(3)), "after the panel went too");
    }
}
