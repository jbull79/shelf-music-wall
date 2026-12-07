//! Settings > Library: albums that arrived in pieces, that changed or went missing, and that were
//! removed from the shelf (inventory 2.4–2.6; web Merges.tsx, MergePieces.tsx, mergeHint.ts,
//! Relink.tsx, Hidden.tsx).

use super::kit::{Act, ActLook, Ctl, Lead, Merge, ParaLook, PieceTrack, SetItem};
use super::{SetTag, SetTap};
use crate::panels::kit::Item;
use crate::panels::{Effect, Tag};
use crate::server::http::{cover_path, enc, Refusal};

pub const MERGE_NOTE: &str = "These albums have no album artist in their tags, so every track has been filed as its own album. Confirming files them together under one name — for good, including tracks added later. If they really are different albums that happen to share a title, say so and you will not be asked again.";
pub const SAME_NOTE: &str = "These went missing and something very like them appeared. Confirming moves the favourites, playlist entries and history across.";
pub const MISSING_NOTE: &str = "Still listed, still greyed out, and left alone unless you say otherwise. Removing one deletes its favourites and playlist entries too — this is the only thing in Shelf that deletes anything.";
pub const HIDDEN_NOTE: &str = "These are still on disk and still in the catalogue — just not on the shelf. Bring any of them back here; a rescan will not.";
const DID_NOT_GO: &str = "That did not go through — the list has been reloaded";

/// Where a merge's pieces are, and whether their tracks fit (api MergeProposal.evidence).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Evidence {
    pub folders: usize,
    pub clash: bool,
    pub fits: bool,
    pub track_total: u64,
    /// The songs that share a number: (track, [(title, artist)]).
    pub clashes: Vec<(u64, Vec<(String, String)>)>,
    /// Every piece a different artist singing their own songs: (artist, songs).
    pub own_albums: Vec<(String, u64)>,
}

/// What the evidence suggests (mergeHint).
pub fn merge_hint(e: &Evidence) -> String {
    let n = e.folders;
    // different artists each singing their own: say so, and who (the owner, 2026-10-24)
    if e.own_albums.len() >= 2 {
        let who: Vec<String> = e.own_albums.iter().map(|(a, k)| format!("{a} ({k} song{})", if *k == 1 { "" } else { "s" })).collect();
        return format!("These are {} different artists' own albums that share a title: {}. Probably not one album.", e.own_albums.len(), who.join(", "));
    }
    if let Some((track, songs)) = e.clashes.first().filter(|(_, s)| s.len() >= 2) {
        let named: Vec<String> = songs.iter().map(|(t, a)| format!("\u{201c}{t}\u{201d} ({a})")).collect();
        let list = if named.len() == 2 { named.join(" and ") } else { format!("{} and {}", named[..named.len() - 1].join(", "), named[named.len() - 1]) };
        return format!("{list} are both track {track}, so these are probably different albums.");
    }
    if e.clash {
        "Two songs share a track number, so these are probably different albums.".into()
    } else if n == 1 && e.fits {
        format!("All in one folder, and tracks 1–{} fit together: very likely one album.", e.track_total)
    } else if n == 1 {
        "All in one folder: likely one album.".into()
    } else if e.fits {
        format!("Spread over {n} folders, but the track numbers fit together: likely one album.")
    } else {
        format!("Spread over {n} folders, and the track numbers don't fit together: could be either.")
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Proposal {
    pub title: String,
    pub fragments: u64,
    pub covers: u64,
    pub sample: Vec<String>,
    pub suggested: String,
    pub choices: Vec<String>,
    pub evidence: Option<Evidence>,
}

impl Proposal {
    fn from(v: &serde_json::Value) -> Option<Proposal> {
        let e = &v["evidence"];
        Some(Proposal {
            title: v["title"].as_str()?.into(),
            fragments: v["fragmentCount"].as_u64().unwrap_or(0),
            covers: v["distinctCovers"].as_u64().unwrap_or(0),
            sample: v["sample"].as_array().map(|a| a.iter().filter_map(|f| f["albumArtist"].as_str().map(str::to_string)).collect()).unwrap_or_default(),
            suggested: v["suggestedArtist"].as_str().unwrap_or("").into(),
            choices: v["artistChoices"].as_array().map(|a| a.iter().filter_map(|c| c.as_str().map(str::to_string)).collect()).unwrap_or_default(),
            evidence: e.is_object().then(|| Evidence {
                folders: e["folders"].as_array().map_or(0, |a| a.len()),
                clash: e["clash"].as_bool().unwrap_or(false),
                fits: e["fits"].as_bool().unwrap_or(false),
                track_total: e["trackTotal"].as_u64().unwrap_or(0),
                clashes: e["clashes"].as_array().map(|a| a.iter().map(|c| (c["track"].as_u64().unwrap_or(0), c["songs"].as_array().map(|ss| ss.iter().map(|x| (x["title"].as_str().unwrap_or("").to_string(), x["artist"].as_str().unwrap_or("").to_string())).collect()).unwrap_or_default())).collect()).unwrap_or_default(),
                own_albums: e["ownAlbums"].as_array().map(|a| a.iter().map(|o| (o["artist"].as_str().unwrap_or("").to_string(), o["songs"].as_u64().unwrap_or(0))).collect()).unwrap_or_default(),
            }),
        })
    }

    /// "N pieces · one sleeve · A, B, C…".
    pub fn score(&self) -> String {
        let sleeves = if self.covers == 1 { "one sleeve".to_string() } else { format!("{} sleeves", self.covers) };
        let more = if (self.sample.len() as u64) < self.fragments { "…" } else { "" };
        format!("{} pieces · {sleeves} · {}{more}", self.fragments, self.sample.iter().take(3).cloned().collect::<Vec<_>>().join(", "))
    }
}

/// A merge row's open pieces.
#[derive(Clone, Debug, PartialEq)]
pub enum Pieces {
    Loading,
    Failed,
    /// Each piece's cover, artist, the rest of its head, and tracks.
    Ready(Vec<(String, String, String, Vec<PieceTrack>)>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Candidate {
    pub id: i64,
    pub was: String,
    pub now: String,
    pub score: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Missing {
    pub work_id: String,
    pub title: String,
    pub artist: String,
    pub tracks: u64,
}

/// The library's lists.
#[derive(Clone, Debug, Default)]
pub struct Library {
    pub proposals: Vec<Proposal>,
    /// The title acted on, until the list read after its act answered comes back.
    pub merge_busy: Option<String>,
    /// That read.
    merge_settle: Option<u64>,
    /// Merges' reads, numbered as they are sent, and the newest one shown: two can be out at once
    /// (an act's own, and one after a library check fix landed), and an older answer is dropped
    /// (final review).
    merges_sent: u64,
    merges_shown: u64,
    pub merge_open: Option<(String, Pieces)>,
    /// The artist chosen per title (the File under picker).
    pub filed_under: Vec<(String, String)>,
    pub candidates: Vec<Candidate>,
    pub missing: Vec<Missing>,
    /// The sync's declined expiry: albums known and seen.
    pub declined: Option<(u64, u64)>,
    pub accepted: bool,
    pub rechecking: bool,
    pub confirm_purge: Option<String>,
    pub relink_error: Option<String>,
    pub hidden: Vec<(String, String, String)>,
}

impl Library {
    pub fn load_merges(&mut self) -> Effect {
        self.merges_sent += 1;
        get(SetTag::Merges(self.merges_sent), "/api/merges")
    }
    pub fn load_relink() -> Vec<Effect> {
        vec![get(SetTag::Relink, "/api/relink"), get(SetTag::RelinkCleanup, "/api/relink/cleanup"), get(SetTag::RelinkSync, "/api/sync")]
    }
    pub fn load_hidden() -> Effect {
        get(SetTag::Hidden, "/api/hidden")
    }

    /// The merges and relink lists as the Library check fold's sections (2026-10-23): each its
    /// row count and its rows, drawn as their own folds drew them.
    pub fn outside(&self) -> super::check::Outside {
        let same = self.candidates.len() + usize::from(self.declined.is_some());
        super::check::Outside {
            no_artist: (self.proposals.len(), if self.proposals.is_empty() { Vec::new() } else { self.merge_items() }),
            same: (same, if same == 0 && self.relink_error.is_none() { Vec::new() } else { self.relink_same_items() }),
            missing: (self.missing.len(), if self.missing.is_empty() { Vec::new() } else { self.missing_items() }),
        }
    }
    pub fn outside_count(&self) -> usize {
        self.proposals.len() + self.candidates.len() + usize::from(self.declined.is_some()) + self.missing.len()
    }
    pub fn hidden_shows(&self) -> bool {
        !self.hidden.is_empty()
    }

    fn filed(&self, p: &Proposal) -> String {
        self.filed_under.iter().find(|(t, _)| *t == p.title).map(|(_, a)| a.clone()).unwrap_or_else(|| p.suggested.clone())
    }

    /// The artist a merge is filed under, chosen in its picker.
    pub fn file_under(&mut self, title: &str, artist: &str) {
        self.filed_under.retain(|(t, _)| t != title);
        self.filed_under.push((title.into(), artist.into()));
    }

    /// A merge's picker: its options and current value.
    pub fn merge_picker(&self, title: &str) -> Option<(Vec<(String, String)>, String)> {
        let p = self.proposals.iter().find(|p| p.title == title)?;
        Some((p.choices.iter().map(|c| (c.clone(), c.clone())).collect(), self.filed(p)))
    }

    pub fn tap(&mut self, t: &SetTap) -> Option<Vec<Effect>> {
        Some(match t {
            SetTap::MergeConfirm(title) => {
                let p = self.proposals.iter().find(|p| &p.title == title)?;
                let artist = self.filed(p);
                self.merge_busy = Some(title.clone());
                vec![send(SetTag::MergeAct, "POST", "/api/merges/confirm", Some(serde_json::json!({ "title": title, "albumArtist": artist })))]
            }
            SetTap::MergeDismiss(title) => {
                self.merge_busy = Some(title.clone());
                vec![send(SetTag::MergeAct, "POST", "/api/merges/dismiss", Some(serde_json::json!({ "title": title })))]
            }
            SetTap::MergeInspect(title) => {
                if self.merge_open.as_ref().is_some_and(|(t, _)| t == title) {
                    self.merge_open = None;
                    return Some(Vec::new());
                }
                self.merge_open = Some((title.clone(), Pieces::Loading));
                vec![get(SetTag::MergeDetail(title.clone()), &format!("/api/merges/detail?title={}", enc(title)))]
            }
            SetTap::SyncAccept => {
                self.accepted = true;
                vec![send(SetTag::RelinkAct, "POST", "/api/sync/accept-expiry", None)]
            }
            SetTap::SyncRecheck => {
                self.rechecking = true;
                vec![send(SetTag::RelinkAct, "POST", "/api/sync/scan", None)]
            }
            SetTap::RelinkConfirm(id) => vec![send(SetTag::RelinkAct, "POST", &format!("/api/relink/{id}/confirm"), None)],
            SetTap::RelinkReject(id) => vec![send(SetTag::RelinkAct, "POST", &format!("/api/relink/{id}/reject"), None)],
            SetTap::Purge(w) => {
                self.confirm_purge = Some(w.clone());
                Vec::new()
            }
            SetTap::PurgeCancel => {
                self.confirm_purge = None;
                Vec::new()
            }
            SetTap::PurgeConfirm(w) => {
                self.confirm_purge = None;
                vec![send(SetTag::RelinkAct, "DELETE", &format!("/api/relink/cleanup/{}", enc(w)), None)]
            }
            SetTap::Restore(w) => vec![send(SetTag::Restore, "POST", &format!("/api/albums/{}/hidden", enc(w)), Some(serde_json::json!({ "hidden": false })))],
            _ => return None,
        })
    }

    pub fn answer(&mut self, tag: &SetTag, result: Result<serde_json::Value, Refusal>) -> Option<Vec<Effect>> {
        Some(match (tag, result) {
            // the buttons wait for the list (review B): the one read after their act answered,
            // not one already out (final review); a failure says nothing, as the web's
            (SetTag::Merges(n), r) => {
                if self.merge_settle.is_some_and(|m| *n >= m) {
                    self.merge_busy = None;
                    self.merge_settle = None;
                }
                // two can be out at once: one older than the list shown is dropped
                if let Some(v) = r.ok().filter(|_| *n >= self.merges_shown) {
                    self.merges_shown = *n;
                    self.proposals = v["proposals"].as_array().map(|a| a.iter().filter_map(Proposal::from).collect()).unwrap_or_default();
                }
                Vec::new()
            }
            (SetTag::MergeAct, r) => {
                let read = self.load_merges();
                self.merge_settle = Some(self.merges_sent);
                match r {
                    Ok(_) => vec![read, Effect::RefreshShelf],
                    Err(_) => vec![read],
                }
            }
            (SetTag::MergeDetail(title), r) => {
                if self.merge_open.as_ref().is_some_and(|(t, _)| t == title) {
                    let pieces = match r {
                        Ok(v) => Pieces::Ready(v["pieces"].as_array().map(|a| a.iter().filter_map(piece).collect()).unwrap_or_default()),
                        Err(_) => Pieces::Failed,
                    };
                    self.merge_open = Some((title.clone(), pieces));
                }
                Vec::new()
            }
            (SetTag::Relink, Ok(v)) => {
                let side = |s: &serde_json::Value| if s.is_object() { format!("{} · {}", s["title"].as_str().unwrap_or(""), s["albumArtist"].as_str().unwrap_or("")) } else { "an album that is gone".into() };
                self.candidates = v["candidates"].as_array().map(|a| a.iter().filter_map(|c| Some(Candidate { id: c["id"].as_i64()?, was: side(&c["missing"]), now: side(&c["candidate"]), score: c["score"].as_f64().unwrap_or(0.0) })).collect()).unwrap_or_default();
                Vec::new()
            }
            (SetTag::RelinkCleanup, Ok(v)) => {
                self.missing = v["albums"].as_array().map(|a| a.iter().filter_map(|m| Some(Missing { work_id: m["workId"].as_str()?.into(), title: m["title"].as_str().unwrap_or("").into(), artist: m["albumArtist"].as_str().unwrap_or("").into(), tracks: m["trackCount"].as_u64().unwrap_or(0) })).collect()).unwrap_or_default();
                Vec::new()
            }
            (SetTag::RelinkSync, Ok(v)) => {
                let d = &v["declined"];
                self.declined = d.is_object().then(|| (d["known"].as_u64().unwrap_or(0), d["observed"].as_u64().unwrap_or(0)));
                Vec::new()
            }
            (SetTag::Relink | SetTag::RelinkCleanup | SetTag::RelinkSync, Err(_)) => {
                self.relink_error = Some("Could not load relink proposals".into());
                Vec::new()
            }
            (SetTag::RelinkAct, r) => {
                let mut fx = Library::load_relink();
                match r {
                    Ok(_) => {
                        self.relink_error = None;
                        fx.push(Effect::RefreshShelf);
                    }
                    Err(_) => self.relink_error = Some(DID_NOT_GO.into()),
                }
                fx
            }
            (SetTag::Hidden, r) => {
                self.hidden = r.ok().and_then(|v| v["albums"].as_array().map(|a| a.iter().filter_map(|h| Some((h["workId"].as_str()?.to_string(), h["title"].as_str().unwrap_or("").to_string(), h["albumArtist"].as_str().unwrap_or("").to_string()))).collect())).unwrap_or_default();
                Vec::new()
            }
            (SetTag::Restore, r) => match r {
                Ok(_) => vec![Library::load_hidden(), Effect::RefreshShelf],
                Err(_) => Vec::new(),
            },
            _ => return None,
        })
    }

    pub fn merge_items(&self) -> Vec<Item> {
        let mut v = vec![Item::Begin { testid: "merges", key: String::new(), state: Vec::new() }, set(SetItem::Para { text: MERGE_NOTE.into(), testid: None, look: ParaLook::Note })];
        for p in &self.proposals {
            let busy = self.merge_busy.as_ref() == Some(&p.title);
            let open = self.merge_open.as_ref().filter(|(t, _)| *t == p.title);
            // one box: its line, its picker, its hint and pieces, then its hairline
            v.push(Item::Begin { testid: "merge-proposal", key: p.title.clone(), state: Vec::new() });
            v.push(set(SetItem::Line {
                testid: None,
                key: p.title.clone(),
                lead: Lead::None,
                title: p.title.clone(),
                sub: None,
                now: None,
                score: Some((p.score(), None)),
                btns: vec![
                    Act::new(&format!("One album ({})", self.filed(p)), Some("merge-confirm"), SetTap::MergeConfirm(p.title.clone())).look(ActLook::Pri).key(p.title.clone()).disabled(busy),
                    Act::new("Different albums", Some("merge-dismiss"), SetTap::MergeDismiss(p.title.clone())).key(p.title.clone()).disabled(busy),
                    Act::new(if open.is_some() { "Hide" } else { "What's in it" }, Some("merge-inspect"), SetTap::MergeInspect(p.title.clone())).key(p.title.clone()),
                ],
                merge: if p.choices.len() > 1 || p.evidence.is_some() || open.is_some() { Merge::Holds } else { Merge::Alone },
            }));
            if p.choices.len() > 1 {
                let f = self.filed(p);
                v.push(set(SetItem::Row { testid: None, label: "File under".into(), hint: None, ctls: vec![Ctl::Picker { label: f.clone(), value: f, widest: p.choices.clone(), testid: Some("merge-artist"), key: p.title.clone(), tap: SetTap::PickOpen(super::PickerId::MergeArtist(p.title.clone())) }] }));
            }
            if let Some(e) = &p.evidence {
                v.push(Item::Begin { testid: "merge-hint", key: p.title.clone(), state: Vec::new() });
                v.push(set(SetItem::Para { text: merge_hint(e), testid: None, look: ParaLook::Hint16 }));
                v.push(Item::End);
            }
            if let Some((_, pieces)) = open {
                match pieces {
                    Pieces::Loading => v.push(set(SetItem::Para { text: "Loading…".into(), testid: None, look: ParaLook::Note })),
                    Pieces::Failed => v.push(set(SetItem::Para { text: "Couldn't load the pieces.".into(), testid: None, look: ParaLook::Note })),
                    Pieces::Ready(list) => {
                        v.push(Item::Begin { testid: "merge-pieces", key: p.title.clone(), state: Vec::new() });
                        for (cover, artist, rest, tracks) in list {
                            v.push(set(SetItem::Piece { cover: cover.clone(), artist: artist.clone(), rest: rest.clone(), tracks: tracks.clone() }));
                        }
                        v.push(Item::End);
                    }
                }
            }
            v.push(set(SetItem::Rule));
            v.push(Item::End);
        }
        v.push(Item::End);
        v
    }

    /// "Went missing, looks like": the sync's question, if it has one, and the relink proposals.
    pub fn relink_same_items(&self) -> Vec<Item> {
        let mut v = vec![Item::Begin { testid: "relink", key: String::new(), state: Vec::new() }];
        if let Some((known, observed)) = self.declined {
            v.push(Item::Begin { testid: "sync-declined", key: String::new(), state: Vec::new() });
            v.push(set(SetItem::Sub { text: "Did the library really shrink?".into(), first: false }));
            v.push(set(SetItem::Para { text: format!("Shelf knows about {known} albums, and the last scan reported only {observed}. That is far more likely to be a scan still running than music that has gone, so nothing was marked offline. If the drop is real — you moved or removed a lot of music — confirm it and the next scan will mark what is no longer there as offline. Nothing is deleted, and this applies to one scan only."), testid: None, look: ParaLook::Note }));
            let (score, btns) = if self.accepted {
                (Some(("Confirmed — the next scan will apply it".to_string(), Some("sync-accepted"))), Vec::new())
            } else if self.rechecking {
                (Some(("Rechecking — this clears when the scan sees your music".to_string(), Some("sync-rechecking"))), Vec::new())
            } else {
                (None, vec![Act::new("Yes, the music has gone", Some("sync-accept"), SetTap::SyncAccept).look(ActLook::Pri), Act::new("No — recheck", Some("sync-recheck"), SetTap::SyncRecheck)])
            };
            v.push(set(SetItem::Line { testid: None, key: String::new(), lead: Lead::None, title: format!("{observed} of {known} albums seen"), sub: None, now: None, score, btns, merge: Merge::No }));
            v.push(Item::End);
        }
        if !self.candidates.is_empty() {
            v.push(set(SetItem::Para { text: SAME_NOTE.into(), testid: None, look: ParaLook::Note }));
            for c in &self.candidates {
                v.push(set(SetItem::Line {
                    testid: Some("relink-candidate"),
                    key: c.id.to_string(),
                    lead: Lead::None,
                    title: c.was.clone(),
                    sub: None,
                    now: Some(c.now.clone()),
                    score: Some((format!("{}% alike", (c.score * 100.0).round()), None)),
                    btns: vec![Act::new("Same album", Some("relink-confirm"), SetTap::RelinkConfirm(c.id)).look(ActLook::Pri).key(c.id.to_string()), Act::new("Not the same", Some("relink-reject"), SetTap::RelinkReject(c.id)).key(c.id.to_string())],
                    merge: Merge::No,
                }));
            }
        }
        if let Some(e) = &self.relink_error {
            v.push(set(SetItem::Para { text: e.clone(), testid: None, look: ParaLook::Error }));
        }
        v.push(Item::End);
        v
    }

    /// "Missing": albums gone from the files, still listed, each removable for good.
    pub fn missing_items(&self) -> Vec<Item> {
        let mut v = vec![Item::Begin { testid: "relink-missing-list", key: String::new(), state: Vec::new() }];
        if !self.missing.is_empty() {
            v.push(set(SetItem::Para { text: MISSING_NOTE.into(), testid: None, look: ParaLook::Note }));
            for m in &self.missing {
                let btns = if self.confirm_purge.as_ref() == Some(&m.work_id) {
                    vec![Act::new(&format!("Remove \u{201c}{}\u{201d} for good", m.title), Some("relink-purge-confirm"), SetTap::PurgeConfirm(m.work_id.clone())).look(ActLook::Danger).key(m.work_id.clone()), Act::new("Keep it", Some("relink-purge-cancel"), SetTap::PurgeCancel).key(m.work_id.clone())]
                } else {
                    vec![Act::new("Remove…", Some("relink-purge"), SetTap::Purge(m.work_id.clone())).key(m.work_id.clone())]
                };
                v.push(set(SetItem::Line { testid: Some("relink-missing"), key: m.work_id.clone(), lead: Lead::None, title: format!("{} · {}", m.title, m.artist), sub: None, now: None, score: Some((format!("{} tracks", m.tracks), None)), btns, merge: Merge::No }));
            }
        }
        v.push(Item::End);
        v
    }

    pub fn hidden_items(&self) -> Vec<Item> {
        let mut v = vec![Item::Begin { testid: "hidden", key: String::new(), state: Vec::new() }, set(SetItem::Para { text: HIDDEN_NOTE.into(), testid: None, look: ParaLook::Note })];
        // plain .sheet-rows (the .playlists rules are not theirs, review B)
        v.extend(self.hidden.iter().map(|(w, title, artist)| {
            set(SetItem::SheetRow { testid: "hidden-row", key: w.clone(), title: title.clone(), sub: artist.clone(), btn: Act::new("Restore", Some("hidden-restore"), SetTap::Restore(w.clone())).look(ActLook::Native).key(w.clone()) })
        }));
        v.push(Item::End);
        v
    }
}

/// A piece of a merge (api MergePiece): its cover, artist, the rest of its head (" · year ·
/// folder") and tracks.
fn piece(p: &serde_json::Value) -> Option<(String, String, String, Vec<PieceTrack>)> {
    let work = p["workId"].as_str()?;
    let artist = p["albumArtist"].as_str().unwrap_or("");
    let mut rest = String::new();
    if let Some(y) = p["year"].as_u64().filter(|y| *y > 0) {
        rest += &format!(" · {y}");
    }
    if let Some(f) = p["folder"].as_str().filter(|f| !f.is_empty()) {
        rest += &format!(" · {f}");
    }
    let tracks = p["tracks"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|t| {
                    let disc = t["disc"].as_u64().unwrap_or(1);
                    let n = t["track"].as_u64().filter(|n| *n > 0).map_or("–".to_string(), |n| n.to_string());
                    let ta = t["artist"].as_str().unwrap_or("");
                    PieceTrack { n: if disc > 1 { format!("{disc}-{n}") } else { n }, title: t["title"].as_str().unwrap_or("").into(), artist: (ta != artist).then(|| ta.to_string()), dur: crate::format::mmss(t["durationS"].as_f64().unwrap_or(0.0)) }
                })
                .collect()
        })
        .unwrap_or_default();
    Some((cover_path(work, "small", p["artHash"].as_str()), artist.to_string(), rest, tracks))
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
    fn the_merge_hints_are_the_web_s() {
        // mergeHint.test.ts
        let e = |folders, clash, fits| Evidence { folders, clash, fits, track_total: 12, ..Default::default() };
        assert_eq!(merge_hint(&e(1, true, true)), "Two songs share a track number, so these are probably different albums.");
        assert_eq!(merge_hint(&e(1, false, true)), "All in one folder, and tracks 1–12 fit together: very likely one album.");
        assert_eq!(merge_hint(&e(1, false, false)), "All in one folder: likely one album.");
        assert_eq!(merge_hint(&e(3, false, true)), "Spread over 3 folders, but the track numbers fit together: likely one album.");
        assert_eq!(merge_hint(&e(2, false, false)), "Spread over 2 folders, and the track numbers don't fit together: could be either.");
    }

    #[test]
    fn a_hint_names_the_songs_that_clash_and_says_when_these_are_different_artists_albums() {
        // The owner, 2026-10-24: "what songs are they? surely you can tell"
        let clash = Evidence { folders: 2, clash: true, clashes: vec![(2, vec![("Breakdown".into(), "Tom Petty".into()), ("We Are The Champions".into(), "Queen".into())])], ..Default::default() };
        assert_eq!(merge_hint(&clash), "\u{201c}Breakdown\u{201d} (Tom Petty) and \u{201c}We Are The Champions\u{201d} (Queen) are both track 2, so these are probably different albums.");
        let own = Evidence { folders: 3, own_albums: vec![("Tom Petty".into(), 2), ("Lighthouse Family".into(), 1), ("Cat Stevens".into(), 1)], ..clash };
        assert_eq!(merge_hint(&own), "These are 3 different artists' own albums that share a title: Tom Petty (2 songs), Lighthouse Family (1 song), Cat Stevens (1 song). Probably not one album.");
    }

    fn with_merges() -> Library {
        let mut l = Library::default();
        let read = l.load_merges();
        assert_eq!(read, get(SetTag::Merges(1), "/api/merges"));
        l.answer(&SetTag::Merges(1), Ok(serde_json::json!({ "rules": [], "proposals": [
            { "title": "Greatest", "fragmentCount": 4, "distinctCovers": 1, "sample": [{ "albumArtist": "A" }, { "albumArtist": "B" }], "suggestedArtist": "A", "artistChoices": ["A", "B"] },
            { "title": "Live", "fragmentCount": 2, "distinctCovers": 2, "sample": [{ "albumArtist": "C" }, { "albumArtist": "C" }], "suggestedArtist": "C", "artistChoices": ["C"] }
        ] })));
        l
    }

    #[test]
    fn one_merge_row_open_at_a_time() {
        let mut l = with_merges();
        assert_eq!(l.proposals[0].score(), "4 pieces · one sleeve · A, B…");
        l.tap(&SetTap::MergeInspect("Greatest".into()));
        l.tap(&SetTap::MergeInspect("Live".into()));
        assert_eq!(l.merge_open.as_ref().unwrap().0, "Live");
        l.answer(&SetTag::MergeDetail("Greatest".into()), Ok(serde_json::json!({ "pieces": [] })));
        assert_eq!(l.merge_open, Some(("Live".into(), Pieces::Loading)), "a late answer for the other row changes nothing");
        l.tap(&SetTap::MergeInspect("Live".into()));
        assert!(l.merge_open.is_none(), "Hide");
    }

    #[test]
    fn a_merge_with_one_artist_has_no_picker() {
        let mut l = with_merges();
        let pickers = |l: &Library| l.merge_items().iter().filter(|i| matches!(i, Item::Set(SetItem::Row { ctls, .. }) if ctls.iter().any(|c| matches!(c, Ctl::Picker { testid: Some("merge-artist"), .. })))).count();
        assert_eq!(pickers(&l), 1, "Greatest has two choices; Live one");
        l.file_under("Greatest", "B");
        assert_eq!(l.tap(&SetTap::MergeConfirm("Greatest".into())).unwrap(), vec![send(SetTag::MergeAct, "POST", "/api/merges/confirm", Some(serde_json::json!({ "title": "Greatest", "albumArtist": "B" })))]);
        assert_eq!(l.answer(&SetTag::MergeAct, Err(Default::default())).unwrap(), vec![get(SetTag::Merges(2), "/api/merges")]);
    }

    #[test]
    fn review_b_a_merge_waits_for_its_reload_and_says_nothing_of_a_failure() {
        let mut l = with_merges();
        l.tap(&SetTap::MergeDismiss("Greatest".into()));
        l.answer(&SetTag::MergeAct, Err(Default::default()));
        assert_eq!(l.merge_busy.as_deref(), Some("Greatest"), "busy until the list comes back");
        l.answer(&SetTag::Merges(2), Err(Default::default()));
        assert_eq!(l.merge_busy, None);
        assert!(!l.merge_items().iter().any(|i| matches!(i, Item::Set(SetItem::Para { look: ParaLook::Error, .. }))), "the web's Merges shows no error");
    }

    #[test]
    fn final_review_a_merge_waits_for_its_own_list_not_one_already_out() {
        // a library check fix that lands reads Merges again (Settings::landed) while a confirm is
        // out: that list, read before the confirm was done, neither frees its buttons nor, answered
        // late, puts the confirmed proposal back
        let tag = |fx: &Effect| match fx {
            Effect::Get { tag: Tag::Settings(t), .. } => t.clone(),
            _ => panic!("not a read: {fx:?}"),
        };
        let titles = |l: &Library| l.proposals.iter().map(|p| p.title.clone()).collect::<Vec<_>>();
        let both = serde_json::json!({ "proposals": [
            { "title": "Greatest", "fragmentCount": 4, "distinctCovers": 1, "sample": [], "suggestedArtist": "A", "artistChoices": ["A", "B"] },
            { "title": "Live", "fragmentCount": 2, "distinctCovers": 2, "sample": [], "suggestedArtist": "C", "artistChoices": ["C"] }
        ] });
        let live = serde_json::json!({ "proposals": [both["proposals"][1]] });
        // the early list first
        let mut l = with_merges();
        l.tap(&SetTap::MergeConfirm("Greatest".into()));
        let early = l.load_merges();
        let own = l.answer(&SetTag::MergeAct, Ok(serde_json::json!({ "ok": true }))).unwrap();
        l.answer(&tag(&early), Ok(both.clone()));
        assert_eq!(l.merge_busy.as_deref(), Some("Greatest"), "still waiting for its own list");
        l.answer(&tag(&own[0]), Ok(live.clone()));
        assert_eq!((l.merge_busy.clone(), titles(&l)), (None, vec!["Live".to_string()]));
        // its own list first, the early one late
        let mut l = with_merges();
        l.tap(&SetTap::MergeConfirm("Greatest".into()));
        let early = l.load_merges();
        let own = l.answer(&SetTag::MergeAct, Ok(serde_json::json!({ "ok": true }))).unwrap();
        l.answer(&tag(&own[0]), Ok(live.clone()));
        l.answer(&tag(&early), Ok(both.clone()));
        assert_eq!((l.merge_busy.clone(), titles(&l)), (None, vec!["Live".to_string()]), "the older list is dropped");
    }

    #[test]
    fn review_b_a_merge_row_holds_its_hint_and_pieces_and_keys_them() {
        let mut l = Library::default();
        l.answer(&SetTag::Merges(1), Ok(serde_json::json!({ "proposals": [
            { "title": "Greatest", "fragmentCount": 2, "distinctCovers": 1, "sample": [], "suggestedArtist": "A", "artistChoices": ["A", "B"], "evidence": { "folders": ["x"], "clash": false, "fits": false, "trackTotal": 0 } }
        ] })));
        l.tap(&SetTap::MergeInspect("Greatest".into()));
        l.answer(&SetTag::MergeDetail("Greatest".into()), Ok(serde_json::json!({ "pieces": [{ "workId": "w", "albumArtist": "AC|DC", "year": 1980, "tracks": [] }] })));
        let items = l.merge_items();
        // the row is one box: no hairline under its first line, one after its pieces
        let pos = |f: &dyn Fn(&Item) -> bool| items.iter().position(f).unwrap();
        let begin = pos(&|i| matches!(i, Item::Begin { testid: "merge-proposal", key, .. } if key == "Greatest"));
        let line = pos(&|i| matches!(i, Item::Set(SetItem::Line { merge: Merge::Holds, .. })));
        let hint = pos(&|i| matches!(i, Item::Begin { testid: "merge-hint", key, .. } if key == "Greatest"));
        let piece = items.iter().find_map(|i| if let Item::Set(SetItem::Piece { artist, rest, .. }) = i { Some((artist.clone(), rest.clone())) } else { None }).unwrap();
        let rule = pos(&|i| matches!(i, Item::Set(SetItem::Rule)));
        assert!(begin < line && line < hint && hint < rule, "{begin} {line} {hint} {rule}");
        assert_eq!(piece, ("AC|DC".to_string(), " · 1980".to_string()), "an artist with a bar in it");
        assert!(items.iter().any(|i| matches!(i, Item::Set(SetItem::Row { ctls, .. }) if ctls.iter().any(|c| matches!(c, Ctl::Picker { key, .. } if key == "Greatest")))));
    }

    #[test]
    fn relink_purge_asks_before_it_deletes_and_keep_it_disarms() {
        let mut l = Library::default();
        l.answer(&SetTag::RelinkCleanup, Ok(serde_json::json!({ "albums": [{ "workId": "h1:x", "title": "Old", "albumArtist": "Y", "trackCount": 9 }] })));
        assert_eq!(l.outside().missing.0, 1);
        assert!(l.tap(&SetTap::Purge("h1:x".into())).unwrap().is_empty(), "first: it asks");
        let items = l.missing_items();
        assert!(items.iter().any(|i| matches!(i, Item::Set(SetItem::Line { btns, .. }) if btns.iter().any(|b| b.testid == Some("relink-purge-confirm") && b.label == "Remove \u{201c}Old\u{201d} for good"))));
        l.tap(&SetTap::PurgeCancel);
        assert!(l.confirm_purge.is_none());
        l.tap(&SetTap::Purge("h1:x".into()));
        let fx = l.tap(&SetTap::PurgeConfirm("h1:x".into())).unwrap();
        assert_eq!(fx, vec![send(SetTag::RelinkAct, "DELETE", "/api/relink/cleanup/h1%3Ax", None)]);
    }

    #[test]
    fn empty_lists_render_nothing() {
        let mut l = Library::default();
        l.answer(&SetTag::Merges(1), Ok(serde_json::json!({ "proposals": [] })));
        l.answer(&SetTag::Relink, Ok(serde_json::json!({ "candidates": [] })));
        l.answer(&SetTag::RelinkCleanup, Ok(serde_json::json!({ "albums": [] })));
        l.answer(&SetTag::RelinkSync, Ok(serde_json::json!({ "declined": null })));
        l.answer(&SetTag::Hidden, Ok(serde_json::json!({ "albums": [] })));
        let o = l.outside();
        assert!(o.no_artist.1.is_empty() && o.same.1.is_empty() && o.missing.1.is_empty() && !l.hidden_shows());
        assert_eq!(l.outside_count(), 0);
        l.answer(&SetTag::RelinkSync, Ok(serde_json::json!({ "declined": { "known": 400, "observed": 3 } })));
        assert_eq!(l.outside().same.0, 1, "a declined expiry alone shows it");
    }

    #[test]
    fn a_hidden_album_is_restored_and_the_shelf_refreshed() {
        let mut l = Library::default();
        l.answer(&SetTag::Hidden, Ok(serde_json::json!({ "albums": [{ "workId": "h1:h", "title": "T", "albumArtist": "A" }] })));
        assert_eq!(l.tap(&SetTap::Restore("h1:h".into())).unwrap(), vec![send(SetTag::Restore, "POST", "/api/albums/h1%3Ah/hidden", Some(serde_json::json!({ "hidden": false })))]);
        assert_eq!(l.answer(&SetTag::Restore, Ok(serde_json::json!({ "ok": true }))).unwrap(), vec![Library::load_hidden(), Effect::RefreshShelf]);
    }

    #[test]
    fn a_piece_reads_its_tracks_as_the_web_s() {
        let p = piece(&serde_json::json!({ "workId": "w", "albumArtist": "A", "year": 1999, "folder": "/m/x", "artHash": null, "tracks": [
            { "disc": 2, "track": 3, "title": "Song", "artist": "B", "durationS": 185 },
            { "disc": 1, "track": 0, "title": "Other", "artist": "A", "durationS": 61 }
        ] })).unwrap();
        assert_eq!((p.1.as_str(), p.2.as_str()), ("A", " · 1999 · /m/x"));
        assert_eq!(p.3[0], PieceTrack { n: "2-3".into(), title: "Song".into(), artist: Some("B".into()), dur: "3:05".into() });
        assert_eq!((p.3[1].n.as_str(), p.3[1].artist.clone()), ("–", None));
    }
}
