//! Settings > Library > Cover artwork (inventory 2.3; web ArtUpgrade.tsx, StillToFind.tsx,
//! artReportText.ts, lookupForm.ts).

use super::kit::{Act, ActLook, Lead, Merge, ParaLook, SetItem};
use super::{SetField, SetTag, SetTap};
use crate::field::Field;
use crate::panels::kit::Item;
use crate::panels::{Effect, FieldId, Tag};
use crate::server::http::{cover_path, enc, Refusal};

/// The art polls' interval (ArtUpgrade.tsx).
pub const POLL_MS: f64 = 2000.0;
/// The size wanted (the panel's).
pub const WANT_PX: u32 = 900;

pub const CHANGED_NOTE: &str = "Shelf only replaces a sleeve when it is sure the release matches, but sure is not certain — and from across a room a wrong cover looks much like a right one. Check them here. Putting one back restores your own artwork and stops Shelf choosing that album again.";
pub const PENDING_NOTE: &str = "What Shelf searches for each album. Your album names are never changed. If one keeps coming back empty, edit what it searches for, then look for artwork again.";

/// A run's report.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Report {
    pub replaced: u64,
    pub left_alone: u64,
    pub failed: u64,
}

/// "Replaced R. Nothing better found for L." and the failed ones (artReportText).
pub fn report_text(r: &Report) -> String {
    let mut s = format!("Replaced {}. Nothing better found for {}.", r.replaced, r.left_alone);
    if r.failed > 0 {
        s += &format!(" {} couldn't be looked up (a service was busy) — they go first next time.", r.failed);
    }
    s
}

/// The upgrade's status (api ArtUpgradeStatus).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Status {
    pub running: bool,
    pub waiting: bool,
    pub done: u64,
    pub total: u64,
    pub current: Option<String>,
    pub report: Option<Report>,
    pub error: Option<String>,
    pub below900: u64,
    pub below600: u64,
    pub measured: u64,
    pub no_art: u64,
    /// Albums tagged with MusicBrainz and left as they are (server catalog/trust.ts).
    pub trusted: u64,
}

impl Status {
    fn from(v: &serde_json::Value) -> Status {
        let n = |v: &serde_json::Value| v.as_u64().unwrap_or(0);
        let l = &v["library"];
        Status {
            running: v["running"].as_bool().unwrap_or(false),
            waiting: v["waiting"].as_bool().unwrap_or(false),
            done: n(&v["done"]),
            total: n(&v["total"]),
            current: v["current"].as_str().map(str::to_string),
            report: v["report"].is_object().then(|| Report { replaced: n(&v["report"]["replaced"]), left_alone: n(&v["report"]["leftAlone"]), failed: n(&v["report"]["failed"]) }),
            error: v["error"].as_str().filter(|e| !e.is_empty()).map(str::to_string),
            below900: n(&l["below900"]),
            below600: n(&l["below600"]),
            measured: n(&l["measured"]),
            no_art: n(&l["noArt"]),
            trusted: n(&l["trusted"]),
        }
    }

    /// The fold's introduction (ArtUpgrade.tsx).
    pub fn intro(&self) -> String {
        let no_art = if self.no_art > 0 { format!(", and {} have no cover at all", self.no_art) } else { String::new() };
        format!(
            "{} of {} albums have artwork smaller than the panel can use, {} of them badly so{no_art}. Shelf can look for better sleeves on MusicBrainz and Apple Music. It only replaces one when it is certain the release matches — same artist, same title, same track count — and leaves your existing artwork alone when it is not. About two seconds per album, so it takes a while and you can carry on using the wall. If it stops part way, the next run carries on with the albums it has not looked at yet.",
            self.below900, self.measured, self.below600
        )
    }
}

/// An album Shelf gave new artwork (api UpgradedAlbum).
#[derive(Clone, Debug, PartialEq)]
pub struct Changed {
    pub work_id: String,
    pub title: String,
    pub album_artist: String,
    pub art_hash: Option<String>,
    pub art_px: u64,
    pub matched_as: Option<String>,
}

/// What a still-to-find album's search is (api PendingAlbum).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Lookup {
    pub artist: String,
    pub title: String,
    pub disc: Option<i64>,
}

/// Which of a lookup's parts are automatic.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Auto {
    pub artist: bool,
    pub title: bool,
    pub disc: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Pending {
    pub work_id: String,
    pub title: String,
    pub album_artist: String,
    pub art_px: Option<u64>,
    pub art_hash: Option<String>,
    pub lookup: Lookup,
    pub auto: Auto,
}

impl Pending {
    fn from(v: &serde_json::Value) -> Option<Pending> {
        let s = |v: &serde_json::Value| v.as_str().unwrap_or("").to_string();
        Some(Pending {
            work_id: v["workId"].as_str()?.to_string(),
            title: s(&v["title"]),
            album_artist: s(&v["albumArtist"]),
            art_px: v["artPx"].as_u64(),
            art_hash: v["artHash"].as_str().map(str::to_string),
            lookup: Lookup { artist: s(&v["lookup"]["artist"]), title: s(&v["lookup"]["title"]), disc: v["lookup"]["disc"].as_i64() },
            auto: Auto { artist: v["auto"]["artist"].as_bool().unwrap_or(true), title: v["auto"]["title"].as_bool().unwrap_or(true), disc: v["auto"]["disc"].as_bool().unwrap_or(true) },
        })
    }
    /// The search is someone's own (any part is not automatic).
    pub fn mine(&self) -> bool {
        !self.auto.artist || !self.auto.title || !self.auto.disc
    }
}

/// The lookup editor's override (overrideFrom): a blank field, or one left as its automatic
/// value, stays automatic (null); the disc only when a whole number from 1 to 20.
pub fn override_from(artist: &str, title: &str, disc: &str, p: &Pending) -> serde_json::Value {
    let text = |v: &str, current: &str, auto: bool| -> serde_json::Value {
        let t = v.trim();
        if t.is_empty() || (auto && t == current) {
            serde_json::Value::Null
        } else {
            t.into()
        }
    };
    // as Number(): "2.0" is 2 (review B)
    let d = disc.trim().parse::<f64>().ok().filter(|n| n.fract() == 0.0 && (1.0..=20.0).contains(n)).map(|n| n as i64);
    let disc = if p.auto.disc && d == p.lookup.disc { serde_json::Value::Null } else { d.map_or(serde_json::Value::Null, |n| n.into()) };
    serde_json::json!({ "artist": text(artist, &p.lookup.artist, p.auto.artist), "title": text(title, &p.lookup.title, p.auto.title), "disc": disc })
}

/// The editor for one album's search.
#[derive(Clone, Debug, Default)]
pub struct Editing {
    pub work_id: String,
    pub artist: Field,
    pub title: Field,
    pub disc: Field,
}

/// Cover artwork's own state.
#[derive(Clone, Debug, Default)]
pub struct Art {
    pub status: Option<Status>,
    pub changed: Vec<Changed>,
    pub error: Option<String>,
    pub keeping: Option<String>,
    pub reverting: Option<String>,
    /// The cover shown full size: its work id, hash and title.
    pub lightbox: Option<(String, Option<String>, String)>,
    pub pending: Option<Vec<Pending>>,
    pub pending_error: Option<String>,
    pub still_open: bool,
    /// A poll's read is out: the next waits for it.
    pub reading: bool,
    pub editing: Option<Editing>,
    pub poll_at: Option<f64>,
}

impl Art {
    pub fn load() -> Vec<Effect> {
        vec![get(SetTag::ArtStatus, "/api/art/upgrade"), get(SetTag::ArtChanged, "/api/art/upgraded")]
    }

    pub fn load_pending() -> Effect {
        get(SetTag::ArtPending, &format!("/api/art/pending?wantPx={WANT_PX}"))
    }

    pub fn shows(&self) -> bool {
        self.status.is_some()
    }

    pub fn field(&mut self, f: SetField) -> Option<&mut Field> {
        let e = self.editing.as_mut()?;
        match f {
            SetField::LookupArtist => Some(&mut e.artist),
            SetField::LookupTitle => Some(&mut e.title),
            SetField::LookupDisc => Some(&mut e.disc),
            _ => None,
        }
    }

    pub fn fields(&self) -> Vec<(SetField, &Field)> {
        match &self.editing {
            Some(e) if self.still_open => vec![(SetField::LookupArtist, &e.artist), (SetField::LookupTitle, &e.title), (SetField::LookupDisc, &e.disc)],
            _ => Vec::new(),
        }
    }

    pub fn tap(&mut self, t: &SetTap) -> Option<Vec<Effect>> {
        Some(match t {
            SetTap::ArtStart => vec![send(SetTag::ArtStart, "POST", "/api/art/upgrade", Some(serde_json::json!({ "wantPx": WANT_PX })))],
            SetTap::ArtStop => vec![send(SetTag::ArtStop, "POST", "/api/art/upgrade/stop", None)],
            SetTap::ArtKeep(w) => {
                self.keeping = Some(w.clone());
                vec![send(SetTag::ArtKeep, "POST", "/api/art/keep", Some(serde_json::json!({ "workId": w })))]
            }
            SetTap::ArtRevert(w) => {
                self.reverting = Some(w.clone());
                vec![send(SetTag::ArtRevert, "POST", "/api/art/revert", Some(serde_json::json!({ "workId": w })))]
            }
            SetTap::ArtEnlarge(w) => {
                let c = self.changed.iter().find(|c| &c.work_id == w)?;
                self.lightbox = Some((c.work_id.clone(), c.art_hash.clone(), c.title.clone()));
                Vec::new()
            }
            SetTap::LightboxClose => {
                self.lightbox = None;
                Vec::new()
            }
            SetTap::StillToggle => {
                self.still_open = !self.still_open;
                Vec::new()
            }
            SetTap::LookupEdit(w) => {
                let p = self.pending.as_ref()?.iter().find(|p| &p.work_id == w)?;
                self.editing = Some(Editing { work_id: w.clone(), artist: Field::new(&p.lookup.artist), title: Field::new(&p.lookup.title), disc: Field::new(&p.lookup.disc.map(|d| d.to_string()).unwrap_or_default()) });
                Vec::new()
            }
            SetTap::LookupCancel => {
                self.editing = None;
                Vec::new()
            }
            SetTap::LookupSave(w) => {
                let p = self.pending.as_ref()?.iter().find(|p| &p.work_id == w)?;
                let e = self.editing.as_ref()?;
                let body = override_from(&e.artist.value, &e.title.value, &e.disc.value, p);
                self.pending_error = None;
                vec![send(SetTag::ArtLookup, "PUT", &format!("/api/art/lookup/{}", enc(w)), Some(body))]
            }
            SetTap::LookupReset(w) => {
                self.pending_error = None;
                vec![send(SetTag::ArtLookup, "PUT", &format!("/api/art/lookup/{}", enc(w)), Some(serde_json::json!({ "artist": null, "title": null, "disc": null })))]
            }
            _ => return None,
        })
    }

    pub fn answer(&mut self, tag: &SetTag, result: Result<serde_json::Value, Refusal>) -> Option<Vec<Effect>> {
        Some(match (tag, result) {
            (SetTag::ArtStatus, Ok(v)) => {
                self.reading = false;
                let next = Status::from(&v);
                // the shelf is fetched again only when the report changes (ruling 7), and the list
                // of what is still to find with it (its refreshKey)
                let mut fx = Vec::new();
                let report_changed = self.status.as_ref().map(|s| &s.report) != Some(&next.report);
                if report_changed {
                    if !next.running && next.report.is_some() && self.status.is_some() {
                        fx.push(Effect::RefreshShelf);
                    }
                    fx.push(Art::load_pending());
                }
                self.status = Some(next);
                fx
            }
            (SetTag::ArtChanged, Ok(v)) => {
                self.changed = v["albums"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(|c| Some(Changed { work_id: c["workId"].as_str()?.into(), title: c["title"].as_str().unwrap_or("").into(), album_artist: c["albumArtist"].as_str().unwrap_or("").into(), art_hash: c["artHash"].as_str().map(str::to_string), art_px: c["artPx"].as_u64().unwrap_or(0), matched_as: c["matchedAs"].as_str().filter(|m| !m.is_empty()).map(str::to_string) }))
                            .collect()
                    })
                    .unwrap_or_default();
                Vec::new()
            }
            (SetTag::ArtStatus | SetTag::ArtChanged, Err(_)) => {
                if *tag == SetTag::ArtStatus {
                    self.reading = false;
                }
                self.error = Some("Could not read art status".into());
                Vec::new()
            }
            (SetTag::ArtStart, _) | (SetTag::ArtStop, _) => Art::load(),
            (SetTag::ArtKeep | SetTag::ArtRevert, r) => {
                // only its own: the other may still be in flight on another row (review B)
                if *tag == SetTag::ArtKeep {
                    self.keeping = None;
                } else {
                    self.reverting = None;
                }
                match r {
                    Ok(_) => {
                        let mut fx = Art::load();
                        fx.push(Effect::RefreshShelf);
                        fx
                    }
                    Err(_) => Vec::new(),
                }
            }
            (SetTag::ArtPending, Ok(v)) => {
                let list: Vec<Pending> = v["albums"].as_array().map(|a| a.iter().filter_map(Pending::from).collect()).unwrap_or_default();
                // an editor whose album left the list goes, its fields with it (review B)
                if self.editing.as_ref().is_some_and(|e| !list.iter().any(|p| p.work_id == e.work_id)) {
                    self.editing = None;
                }
                self.pending = Some(list);
                Vec::new()
            }
            (SetTag::ArtPending, Err(_)) => {
                self.pending_error = Some("Could not read the list".into());
                Vec::new()
            }
            (SetTag::ArtLookup, Ok(_)) => {
                self.editing = None;
                vec![Art::load_pending()]
            }
            (SetTag::ArtLookup, Err(_)) => {
                self.pending_error = Some("Could not save that search".into());
                Vec::new()
            }
            _ => return None,
        })
    }

    /// The Cover artwork fold's body.
    pub fn items(&self) -> Vec<Item> {
        let Some(st) = &self.status else { return Vec::new() };
        let mut v = vec![Item::Begin { testid: "art-upgrade", key: String::new(), state: Vec::new() }, set(SetItem::Para { text: st.intro(), testid: None, look: ParaLook::Note })];
        // trust is shown, so a wrongly trusted album can be noticed (spec 2026-10-24)
        match st.trusted {
            0 => {}
            1 => v.push(set(SetItem::Para { text: "1 album is tagged with MusicBrainz and left as it is.".into(), testid: Some("art-trusted"), look: ParaLook::Note })),
            n => v.push(set(SetItem::Para { text: format!("{n} albums are tagged with MusicBrainz and left as they are."), testid: Some("art-trusted"), look: ParaLook::Note })),
        }
        if st.running {
            let progress = if st.waiting { "Waiting for the library scan to finish…".to_string() } else { format!("Looking up {} of {}", st.done, st.total) };
            v.push(set(SetItem::Line { testid: Some("art-progress"), key: String::new(), lead: Lead::None, title: progress, sub: None, now: None, score: Some((st.current.clone().unwrap_or_default(), None)), btns: vec![Act::new("Stop", Some("art-stop"), SetTap::ArtStop)], merge: Merge::No }));
        } else {
            let was = st.report.as_ref().map(report_text).unwrap_or_else(|| "Not run yet".into());
            v.push(set(SetItem::Line { testid: None, key: String::new(), lead: Lead::None, title: was, sub: None, now: None, score: Some((format!("{} to try", st.below900), None)), btns: vec![Act::new("Look for better artwork", Some("art-start"), SetTap::ArtStart).look(ActLook::Pri)], merge: Merge::No }));
        }
        if !self.changed.is_empty() {
            v.push(set(SetItem::Sub { text: "Artwork Shelf changed".into(), first: false }));
            v.push(set(SetItem::Para { text: CHANGED_NOTE.into(), testid: None, look: ParaLook::Note }));
            for c in &self.changed {
                let score = format!("{} · now {}px{}", c.album_artist, c.art_px, c.matched_as.as_ref().map(|m| format!(" · matched as {m}")).unwrap_or_default());
                v.push(set(SetItem::Line {
                    testid: Some("art-changed"),
                    key: c.work_id.clone(),
                    lead: Lead::Thumb { path: Some(cover_path(&c.work_id, "small", c.art_hash.as_deref())), tap: Some((SetTap::ArtEnlarge(c.work_id.clone()), "art-enlarge")) },
                    title: c.title.clone(),
                    sub: None,
                    now: None,
                    score: Some((score, None)),
                    btns: vec![
                        Act::new("Right — keep it", Some("art-keep"), SetTap::ArtKeep(c.work_id.clone())).look(ActLook::Pri).key(c.work_id.clone()).disabled(self.keeping.as_ref() == Some(&c.work_id)),
                        Act::new("Wrong — put mine back", Some("art-revert"), SetTap::ArtRevert(c.work_id.clone())).key(c.work_id.clone()).disabled(self.reverting.as_ref() == Some(&c.work_id)),
                    ],
                    merge: Merge::No,
                }));
            }
        }
        v.extend(self.pending_items());
        if let Some(e) = &st.error {
            v.push(set(SetItem::Para { text: e.clone(), testid: None, look: ParaLook::Error }));
        }
        if let Some(e) = &self.error {
            v.push(set(SetItem::Para { text: e.clone(), testid: None, look: ParaLook::Error }));
        }
        v.push(Item::End);
        v
    }

    /// Still to find (its own toggle, as a fold).
    fn pending_items(&self) -> Vec<Item> {
        // unread: nothing at all, as the web (review B)
        let Some(list) = &self.pending else { return Vec::new() };
        let mut v = vec![set(SetItem::Fold { testid: "art-pending", toggle: "art-pending-toggle", title: format!("Still to find ({})", list.len()), open: self.still_open, pip: None, tap: SetTap::StillToggle })];
        if self.still_open {
            v.push(set(SetItem::Para { text: PENDING_NOTE.into(), testid: None, look: ParaLook::Note }));
            for p in list {
                let editing = self.editing.as_ref().filter(|e| e.work_id == p.work_id);
                let sub = format!("{} · {}", p.album_artist, p.art_px.map_or("no art".to_string(), |px| format!("{px}px")));
                let lookup = format!("{} — {}{} {}", p.lookup.artist, p.lookup.title, p.lookup.disc.map(|d| format!(", disc {d}")).unwrap_or_default(), if p.mine() { "yours" } else { "auto" });
                let btns = if editing.is_some() {
                    vec![Act::new("Save", Some("art-lookup-save"), SetTap::LookupSave(p.work_id.clone())).look(ActLook::Pri).key(p.work_id.clone()), Act::new("Cancel", None, SetTap::LookupCancel)]
                } else {
                    let mut b = vec![Act::new("Edit", Some("art-lookup-edit"), SetTap::LookupEdit(p.work_id.clone())).key(p.work_id.clone())];
                    if p.mine() {
                        b.push(Act::new("Reset to automatic", Some("art-lookup-reset"), SetTap::LookupReset(p.work_id.clone())).key(p.work_id.clone()));
                    }
                    b
                };
                v.push(set(SetItem::Line {
                    testid: Some("art-pending-row"),
                    key: p.work_id.clone(),
                    lead: Lead::Thumb { path: p.art_hash.as_ref().map(|h| cover_path(&p.work_id, "small", Some(h))), tap: None },
                    title: p.title.clone(),
                    sub: Some(sub),
                    now: None,
                    score: if editing.is_some() { None } else { Some((lookup, Some("art-lookup"))) },
                    btns,
                    merge: Merge::No,
                }));
                if editing.is_some() {
                    v.push(set(SetItem::Indent(74.0)));
                    for (f, ph, t) in [(SetField::LookupArtist, "", "art-lookup-artist"), (SetField::LookupTitle, "", "art-lookup-title"), (SetField::LookupDisc, "", "art-lookup-disc")] {
                        v.push(set(SetItem::Input { id: FieldId::Settings(f), placeholder: ph, testid: t }));
                    }
                    v.push(set(SetItem::Indent(-74.0)));
                }
            }
        }
        v.push(set(SetItem::FoldEnd { open: self.still_open }));
        if let Some(e) = &self.pending_error {
            v.push(set(SetItem::Para { text: e.clone(), testid: None, look: ParaLook::Error }));
        }
        v
    }

    /// The lightbox's picture: the large cover, fitted to a square `px` on a side.
    pub fn lightbox_job(&self, px: u32) -> Option<crate::art::Job> {
        let (w, h, _) = self.lightbox.as_ref()?;
        let path = cover_path(w, "large", h.as_deref());
        Some(crate::art::Job { id: crate::art::job_id(&format!("{path}#lightbox{px}")), path: crate::paint::fit_path(&path), w: px, h: px })
    }
}

fn set(i: SetItem) -> Item {
    Item::Set(i)
}

fn get(tag: SetTag, path: &str) -> Effect {
    Effect::Get { tag: Tag::Settings(tag), path: path.into() }
}

fn send(tag: SetTag, method: &'static str, path: &str, body: Option<serde_json::Value>) -> Effect {
    Effect::Send { tag: Tag::Settings(tag), method, path: path.into(), body }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_art_texts_are_the_web_s() {
        // artReportText.test.ts
        assert_eq!(report_text(&Report { replaced: 3, left_alone: 7, failed: 0 }), "Replaced 3. Nothing better found for 7.");
        assert_eq!(report_text(&Report { replaced: 0, left_alone: 1, failed: 2 }), "Replaced 0. Nothing better found for 1. 2 couldn't be looked up (a service was busy) — they go first next time.");
        let s = Status { below900: 12, measured: 400, below600: 5, no_art: 0, ..Default::default() };
        assert!(s.intro().starts_with("12 of 400 albums have artwork smaller than the panel can use, 5 of them badly so. Shelf"));
        let s = Status { no_art: 3, ..s };
        assert!(s.intro().contains("5 of them badly so, and 3 have no cover at all. Shelf"));
    }

    fn pending(auto: Auto) -> Pending {
        Pending { work_id: "w".into(), title: "T".into(), album_artist: "A".into(), art_px: None, art_hash: None, lookup: Lookup { artist: "Various Artists".into(), title: "Now That's What I Call Music 55".into(), disc: Some(2) }, auto }
    }

    #[test]
    fn the_lookup_override_nulls_blank_and_automatic_fields() {
        // lookupForm.test.ts
        let all = Auto { artist: true, title: true, disc: true };
        let p = pending(all);
        assert_eq!(override_from("Various Artists", "Now 55", "2", &p), serde_json::json!({ "artist": null, "title": "Now 55", "disc": null }));
        let p2 = pending(Auto { artist: false, ..all });
        assert_eq!(override_from("Various Artists", "Now That's What I Call Music 55", "2", &p2), serde_json::json!({ "artist": "Various Artists", "title": null, "disc": null }));
        assert_eq!(override_from("x", "y", "", &p)["disc"], serde_json::Value::Null);
        assert_eq!(override_from("x", "y", "x", &p)["disc"], serde_json::Value::Null);
        assert_eq!(override_from("x", "y", "3", &p)["disc"], 3);
        assert_eq!(override_from("x", "y", "21", &p)["disc"], serde_json::Value::Null, "1 to 20 only");
        assert_eq!(override_from(" ", "y", "3", &p)["artist"], serde_json::Value::Null, "blank: automatic");
        // Number() takes "2.0" and " 4 " as whole numbers (review B)
        assert_eq!(override_from("x", "y", "3.0", &p)["disc"], 3);
        assert_eq!(override_from("x", "y", "2.5", &p)["disc"], serde_json::Value::Null);
    }

    fn two_pending() -> Art {
        let mut a = Art::default();
        let row = |w: &str| serde_json::json!({ "workId": w, "title": w, "albumArtist": "A", "lookup": { "artist": "A", "title": w } });
        a.answer(&SetTag::ArtPending, Ok(serde_json::json!({ "albums": [row("w1"), row("w2")] })));
        a
    }

    #[test]
    fn review_b_an_editor_goes_with_its_album() {
        let mut a = two_pending();
        a.tap(&SetTap::StillToggle);
        a.tap(&SetTap::LookupEdit("w1".into()));
        assert_eq!(a.fields().len(), 3);
        a.answer(&SetTag::ArtPending, Ok(serde_json::json!({ "albums": [{ "workId": "w2", "title": "w2", "lookup": {} }] })));
        assert!(a.fields().is_empty() && a.field(SetField::LookupArtist).is_none(), "its row left the list");
    }

    #[test]
    fn review_b_keep_and_revert_answer_only_their_own() {
        let mut a = Art::default();
        a.tap(&SetTap::ArtKeep("k".into()));
        a.tap(&SetTap::ArtRevert("r".into()));
        a.answer(&SetTag::ArtKeep, Ok(serde_json::json!({})));
        assert_eq!((a.keeping.as_deref(), a.reverting.as_deref()), (None, Some("r")), "the revert is still in flight");
        a.tap(&SetTap::ArtKeep("k".into()));
        a.answer(&SetTag::ArtRevert, Ok(serde_json::json!({})));
        assert_eq!((a.keeping.as_deref(), a.reverting.as_deref()), (Some("k"), None));
    }

    #[test]
    fn review_b_a_failed_still_to_find_says_nothing_and_the_fields_have_no_placeholders() {
        let mut a = Art::default();
        a.answer(&SetTag::ArtPending, Err(Default::default()));
        assert!(a.pending_items().is_empty(), "the web shows nothing");
        let mut a = two_pending();
        a.tap(&SetTap::StillToggle);
        a.tap(&SetTap::LookupEdit("w1".into()));
        let phs: Vec<&str> = a.pending_items().iter().filter_map(|i| if let Item::Set(SetItem::Input { placeholder, .. }) = i { Some(*placeholder) } else { None }).collect();
        assert_eq!(phs, vec!["", "", ""]);
    }

    #[test]
    fn the_art_poll_refetches_the_shelf_only_when_the_report_changes() {
        // ruling 7
        let mut a = Art::default();
        let status = |report: serde_json::Value| Ok(serde_json::json!({ "running": false, "library": { "below900": 1, "measured": 2, "below600": 0 }, "report": report }));
        let fx = a.answer(&SetTag::ArtStatus, status(serde_json::json!({ "replaced": 1, "leftAlone": 0, "failed": 0 }))).unwrap();
        assert_eq!(fx, vec![Art::load_pending()], "the first read: the list, not the shelf");
        assert!(a.answer(&SetTag::ArtStatus, status(serde_json::json!({ "replaced": 1, "leftAlone": 0, "failed": 0 }))).unwrap().is_empty(), "the same report: nothing");
        let fx = a.answer(&SetTag::ArtStatus, status(serde_json::json!({ "replaced": 2, "leftAlone": 0, "failed": 0 }))).unwrap();
        assert_eq!(fx, vec![Effect::RefreshShelf, Art::load_pending()], "a new report: the shelf and the list");
    }

    #[test]
    fn the_art_fold_counts_albums_left_as_they_are() {
        let mut a = Art::default();
        let status = |trusted: u64| Ok(serde_json::json!({ "running": false, "library": { "below900": 1, "measured": 2, "below600": 0, "trusted": trusted } }));
        a.answer(&SetTag::ArtStatus, status(812));
        let paras: Vec<String> = a.items().into_iter().filter_map(|i| match i { Item::Set(SetItem::Para { text, .. }) => Some(text), _ => None }).collect();
        assert!(paras.contains(&"812 albums are tagged with MusicBrainz and left as they are.".to_string()), "{paras:?}");
        a.answer(&SetTag::ArtStatus, status(0));
        assert!(!a.items().into_iter().any(|i| matches!(i, Item::Set(SetItem::Para { text, .. }) if text.contains("MusicBrainz and left"))));
    }

    #[test]
    fn the_lightbox_closes_on_any_tap_or_escape() {
        let mut a = Art::default();
        a.answer(&SetTag::ArtChanged, Ok(serde_json::json!({ "albums": [{ "workId": "h1:a", "title": "A", "albumArtist": "X", "artHash": "z", "artPx": 1200 }] })));
        a.tap(&SetTap::ArtEnlarge("h1:a".into()));
        let j = a.lightbox_job(600).unwrap();
        assert_eq!(j.path, "fit:/api/art/cover/h1%3Aa/large.jpg?v=z");
        a.tap(&SetTap::LightboxClose);
        assert!(a.lightbox.is_none());
    }
}
