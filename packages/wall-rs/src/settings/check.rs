//! Settings > Library > Library check: what the server's library check found after its last
//! sync, a tick on each, and the fixes, each run only when the owner presses it (design
//! docs/superpowers/specs/2026-10-21-library-check-design.md; server catalog/libraryCheck.ts).
//! Since the overhaul (docs/superpowers/specs/2026-10-23-library-check-overhaul-design.md) it is
//! the one place problems are listed, a section per kind: the merge proposals and the relink
//! lists sit in it too, as they were in their own folds. The native wall's own: the web wall is
//! frozen and has none.

use super::kit::{Act, ActLook, Lead, Merge, ParaLook, SetItem};
use super::{SetTag, SetTap};
use crate::panels::kit::Item;
use crate::panels::{Effect, Tag};
use crate::server::http::Refusal;

/// Read every 5 s while the fold is open, every 1 s while a fix runs.
pub const POLL_MS: f64 = 5000.0;
pub const FIXING_POLL_MS: f64 = 1000.0;
pub const INTRO: &str = "Shelf looks over the library after each sync. Nothing here is changed until you say so.";
/// The sections, in the spec's order (and the order fixes run in): the check's own kinds, and
/// the three lists that come from elsewhere (`Outside`).
const SECTIONS: [(&str, &str); 17] = [
    ("merge", "Merge too broad"),
    ("@no_artist", "No album artist"),
    ("@same", "Went missing, looks like"),
    ("copies", "Duplicate copies"),
    // a song held again as an untitled file, an iPod's copy (2026-12-09)
    ("extras", "Extra copies of songs"),
    // an iPod's songs with no titles, named from MusicBrainz by length (2026-12-09)
    ("untitled", "Songs with no titles"),
    ("discs", "Discs not numbered"),
    ("numbers", "Songs not numbered"),
    ("artist", "Wrong song artist"),
    ("singer", "One singer, filed as Various Artists"),
    ("misfiled", "Song on the wrong album?"),
    ("cover", "Borrowed cover"),
    ("files", "Fix in the files"),
    // every kind's rows a fix couldn't be sure of, folded (2026-11-27)
    ("@unsure", "Couldn't be sure"),
    ("playlist", "Playlists found"),
    ("stray", "Lists in album folders"),
    ("@missing", "Missing"),
];

/// The lists the check fold holds that are not the check's: each its row count and its rows, as
/// their own folds drew them (settings/library.rs).
#[derive(Default)]
pub struct Outside {
    pub no_artist: (usize, Vec<Item>),
    pub same: (usize, Vec<Item>),
    pub missing: (usize, Vec<Item>),
}

impl Outside {
    fn rows(&self, key: &str) -> Option<&(usize, Vec<Item>)> {
        match key {
            "@no_artist" => Some(&self.no_artist),
            "@same" => Some(&self.same),
            "@missing" => Some(&self.missing),
            _ => None,
        }
    }
    fn count(&self) -> usize {
        self.no_artist.0 + self.same.0 + self.missing.0
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Finding {
    pub id: String,
    pub kind: String,
    pub subject: String,
    pub detail: String,
    pub fix_label: String,
    pub ticked: bool,
    pub error: Option<String>,
    /// A fix that could not be sure says why (the server shows it as the detail too): unticked,
    /// left out of Fix all, and its own button tries again.
    pub unsure: Option<String>,
    /// False for what only the files can fix: no tick, no button.
    pub fixable: bool,
}

/// One fix's Shelf-side corrections, with Undo.
#[derive(Clone, Debug, PartialEq)]
pub struct Correction {
    pub id: String,
    pub subject: String,
    pub detail: String,
}

/// A library added in Settings › Storage, after its first full sync (spec 2026-10-24).
#[derive(Clone, Debug, PartialEq)]
pub struct Summary {
    pub source_id: i64,
    pub label: String,
    pub songs: u64,
    pub mbid_share: f64,
    pub album_artist_share: f64,
    pub trusted_share: f64,
    pub playlist_files: u64,
}

impl Summary {
    fn from(v: &serde_json::Value) -> Option<Summary> {
        let f = |k: &str| v[k].as_f64().unwrap_or(0.0);
        Some(Summary {
            source_id: v["sourceId"].as_i64()?,
            label: v["label"].as_str().unwrap_or("").to_string(),
            songs: v["songs"].as_u64().unwrap_or(0),
            mbid_share: f("mbidShare"),
            album_artist_share: f("albumArtistShare"),
            trusted_share: f("trustedShare"),
            playlist_files: v["playlistFiles"].as_u64().unwrap_or(0),
        })
    }

    /// "New library: NAS · 1,234 songs · 96 % MusicBrainz ids · ..."
    pub fn text(&self) -> String {
        let pc = |x: f64| format!("{} %", (x * 100.0).round() as i64);
        let files = if self.playlist_files == 1 { "1 playlist file".to_string() } else { format!("{} playlist files", self.playlist_files) };
        format!(
            "New library: {} · {} songs · {} MusicBrainz ids · {} album artists · {} of albums left alone · {files}",
            self.label, thousands(self.songs), pc(self.mbid_share), pc(self.album_artist_share), pc(self.trusted_share)
        )
    }
}

/// 1234 -> "1,234".
fn thousands(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// A kind's heading, as its section says it.
fn kind_heading(kind: &str) -> &'static str {
    SECTIONS.iter().find(|(k, _)| *k == kind).map(|(_, h)| *h).unwrap_or("")
}

/// What the folded Couldn't be sure section says first.
pub const UNSURE_NOTE: &str = "Shelf couldn't work these out from the folders, the file names or MusicBrainz. \
Fix all and Tick all leave these out: try one again, fix it in the files, or Leave it if it's fine as it is.";

/// Playlist files: asked about one at a time, never in Fix all, Fix ticked or Tick all.
fn is_file(f: &Finding) -> bool {
    f.kind == "playlist" || f.kind == "stray"
}

/// A finding left as it is ("Leave it", 2026-11-27): off the list until it changes, with List again.
#[derive(Clone, Debug, PartialEq)]
pub struct Left {
    pub id: String,
    pub kind: String,
    pub subject: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Fixed {
    pub id: String,
    pub subject: String,
    pub fixed_at: String,
}

#[derive(Clone, Debug, Default)]
pub struct Check {
    /// None until the first read comes back.
    pub findings: Option<Vec<Finding>>,
    pub fixed: Vec<Fixed>,
    pub corrections: Vec<Correction>,
    pub left: Vec<Left>,
    /// The folded sections, shown: Couldn't be sure, and Left as they are.
    pub show_unsure: bool,
    pub show_left: bool,
    pub fixing: Option<String>,
    pub checked_at: Option<String>,
    /// Albums carefully tagged and left alone (server catalog/trust.ts): said in the intro.
    pub trusted: u64,
    /// A new library's summary, until Got it.
    pub summary: Option<Summary>,
    pub hide_fixed: bool,
    pub poll_at: Option<f64>,
    /// The read that is out (by its number): the next poll waits for it, and an answer to any
    /// other (one sent before the fold last opened) is dropped.
    pub reading: Option<u64>,
    /// A fix was asked for and the server has not yet said it runs: the poll goes fast.
    asked: bool,
    /// Reads numbered as they are sent (one at a time), and the last one answered.
    sent: u64,
    answered: u64,
    /// The first read that knows the fix was taken (sent after its answer came).
    asked_until: Option<u64>,
    /// The first read sent after the last tick: earlier ones do not know it.
    tick_from: u64,
    /// What was running and fixed as the fold last closed, until its first read here.
    before: Option<Landing>,
    /// A fix landed: Settings reads again what it may have changed (Settings::landed).
    landed: bool,
}

/// What a read said was running, and what was fixed: a fix has landed when a later read says the
/// one running is over, or more is fixed.
type Landing = (Option<String>, Vec<Fixed>);

/// What the check knew as its fold closed, kept by Settings until it opens again.
#[derive(Clone, Debug, Default)]
pub struct Seen {
    /// Its last read's number: the fold opened again numbers on from it, so a late answer to a
    /// read sent before it closed is never taken for one of its own (final review).
    sent: u64,
    /// What its last read said: a fix that lands while the fold is closed is seen by the first
    /// read after it opens again (final review).
    last: Option<Landing>,
}

/// "HH:MM" of an ISO time, on the wall's clock.
pub fn hhmm(iso: &str) -> String {
    match chrono::DateTime::parse_from_rfc3339(iso) {
        Ok(t) => t.with_timezone(&chrono::Local).format("%H:%M").to_string(),
        Err(_) => String::new(),
    }
}

impl Check {
    /// As the fold opens: read at the next poll, at once.
    pub fn new() -> Check {
        Check { poll_at: Some(f64::MIN), ..Default::default() }
    }

    /// As the fold opens again, after `seen`.
    pub fn reopen(seen: Seen) -> Check {
        Check { sent: seen.sent, answered: seen.sent, before: seen.last, ..Check::new() }
    }

    /// As the fold closes: what it knew.
    pub fn seen(self) -> Seen {
        let last = if self.findings.is_some() { Some((self.fixing, self.fixed)) } else { self.before };
        Seen { sent: self.sent, last }
    }

    /// Read number `n`.
    pub fn load(n: u64) -> Effect {
        Effect::Get { tag: Tag::Settings(SetTag::Check(n)), path: "/api/library/check".into() }
    }

    /// A fix has landed since this was last asked.
    pub fn landed(&mut self) -> bool {
        std::mem::take(&mut self.landed)
    }

    fn list(&self) -> &[Finding] {
        self.findings.as_deref().unwrap_or(&[])
    }

    /// The fold's title: the count when there is something to look at.
    pub fn title(&self) -> String {
        self.title_with(0)
    }

    /// The title, counting the lists from elsewhere too.
    pub fn title_with(&self, outside: usize) -> String {
        match self.list().len() + outside {
            0 => "Library check".into(),
            n => format!("Library check · {n} to look at"),
        }
    }

    /// What Fix all fixes and Tick all ticks: not what only the files can fix, and not a fix that
    /// could not be sure (its own button tries it again).
    fn fixable(&self) -> impl Iterator<Item = &Finding> {
        self.list().iter().filter(|f| f.fixable && f.unsure.is_none() && !is_file(f))
    }

    pub fn next_poll(&self) -> Option<f64> {
        self.poll_at
    }

    pub fn poll(&mut self, now: f64) -> Vec<Effect> {
        if !self.poll_at.is_some_and(|t| t <= now) {
            return Vec::new();
        }
        let busy = self.fixing.is_some() || self.asked;
        self.poll_at = Some(now + if busy { FIXING_POLL_MS } else { POLL_MS });
        if self.reading.is_some() {
            return Vec::new();
        }
        self.sent += 1;
        self.reading = Some(self.sent);
        vec![Check::load(self.sent)]
    }

    pub fn tap(&mut self, t: &SetTap, now: f64) -> Option<Vec<Effect>> {
        Some(match t {
            SetTap::CheckTick(id) => {
                self.tick_from = self.sent + 1;
                let f = self.findings.as_mut()?.iter_mut().find(|f| &f.id == id)?;
                f.ticked = !f.ticked;
                vec![tick(vec![id.clone()], f.ticked)]
            }
            SetTap::CheckTickAll(on) => {
                let ids: Vec<String> = self.fixable().map(|f| f.id.clone()).collect();
                if ids.is_empty() {
                    return Some(Vec::new());
                }
                self.tick_from = self.sent + 1;
                for f in self.findings.iter_mut().flatten().filter(|f| ids.contains(&f.id)) {
                    f.ticked = *on;
                }
                vec![tick(ids, *on)]
            }
            // a row's own button: tries a fix that could not be sure once more
            SetTap::CheckFix(id) => self.fix(serde_json::json!({ "ids": [id], "again": true }), now),
            SetTap::CheckUndo(id) => {
                self.asked = true;
                self.poll_at = Some(now + FIXING_POLL_MS);
                vec![Effect::Send { tag: Tag::Settings(SetTag::CheckAct), method: "POST", path: "/api/library/check/undo".into(), body: Some(serde_json::json!({ "id": id })) }]
            }
            SetTap::CheckFixTicked => {
                let ids: Vec<&str> = self.fixable().filter(|f| f.ticked).map(|f| f.id.as_str()).collect();
                if ids.is_empty() {
                    return Some(Vec::new());
                }
                self.fix(serde_json::json!({ "ids": ids }), now)
            }
            // what it lists, not {all: true}: the server's list may have grown since the last read
            // (the design: "Fix all fixes what was listed when it was pressed")
            SetTap::CheckFixAll => {
                let ids: Vec<&str> = self.fixable().map(|f| f.id.as_str()).collect();
                if ids.is_empty() {
                    return Some(Vec::new());
                }
                self.fix(serde_json::json!({ "ids": ids }), now)
            }
            SetTap::CheckHideFixed => {
                self.hide_fixed = !self.hide_fixed;
                Vec::new()
            }
            SetTap::CheckAddAll => {
                self.asked = true;
                self.poll_at = Some(now + FIXING_POLL_MS);
                vec![Effect::Send { tag: Tag::Settings(SetTag::CheckAct), method: "POST", path: "/api/library/check/add-all".into(), body: None }]
            }
            SetTap::CheckIgnore(id) => {
                self.asked = true;
                self.poll_at = Some(now + FIXING_POLL_MS);
                vec![Effect::Send { tag: Tag::Settings(SetTag::CheckAct), method: "POST", path: "/api/library/check/ignore".into(), body: Some(serde_json::json!({ "id": id })) }]
            }
            SetTap::CheckLeave(id) | SetTap::CheckListAgain(id) => {
                let path = if matches!(t, SetTap::CheckLeave(_)) { "/api/library/check/leave" } else { "/api/library/check/list-again" };
                self.asked = true;
                self.poll_at = Some(now + FIXING_POLL_MS);
                vec![Effect::Send { tag: Tag::Settings(SetTag::CheckAct), method: "POST", path: path.into(), body: Some(serde_json::json!({ "id": id })) }]
            }
            SetTap::CheckShowUnsure => {
                self.show_unsure = !self.show_unsure;
                Vec::new()
            }
            SetTap::CheckShowLeft => {
                self.show_left = !self.show_left;
                Vec::new()
            }
            SetTap::CheckSummarySeen(source) => {
                // gone at once: the server forgets it too
                self.summary = None;
                vec![Effect::Send { tag: Tag::Settings(SetTag::CheckAct), method: "POST", path: "/api/library/check/summary/seen".into(), body: Some(serde_json::json!({ "sourceId": source })) }]
            }
            _ => return None,
        })
    }

    fn fix(&mut self, body: serde_json::Value, now: f64) -> Vec<Effect> {
        // the server answers at once and works in the background: read it back fast
        self.asked = true;
        self.poll_at = Some(now + FIXING_POLL_MS);
        vec![Effect::Send { tag: Tag::Settings(SetTag::CheckAct), method: "POST", path: "/api/library/check/fix".into(), body: Some(body) }]
    }

    pub fn answer(&mut self, tag: &SetTag, result: Result<serde_json::Value, Refusal>) -> Option<Vec<Effect>> {
        Some(match (tag, result) {
            (SetTag::Check(n), r) => {
                // only the read that is out counts (final review: an uncounted one put every later
                // answer one ahead, and a read sent before a tick undid it again)
                if self.reading != Some(*n) {
                    return Some(Vec::new());
                }
                self.reading = None;
                self.answered = *n;
                // a read sent before the last tick does not know it: the ticks shown stand
                let held: Option<Vec<(String, bool)>> = (self.answered < self.tick_from)
                    .then(|| self.list().iter().map(|f| (f.id.clone(), f.ticked)).collect());
                if let Ok(v) = r {
                    // what the last read said was running and fixed: here, or before the fold
                    // last closed (none before the first since Settings opened)
                    let was = if self.findings.is_some() { Some((self.fixing.take(), std::mem::take(&mut self.fixed))) } else { self.before.take() };
                    let s = |x: &serde_json::Value| x.as_str().unwrap_or("").to_string();
                    self.findings = Some(v["findings"].as_array().map(|a| a.iter().filter_map(|f| Some(Finding {
                        id: f["id"].as_str()?.into(),
                        kind: s(&f["kind"]),
                        subject: s(&f["subject"]),
                        detail: s(&f["detail"]),
                        fix_label: s(&f["fixLabel"]),
                        ticked: f["ticked"].as_bool().unwrap_or(true),
                        error: f["error"].as_str().map(str::to_string),
                        unsure: f["unsure"].as_str().map(str::to_string),
                        fixable: f["fixable"].as_bool().unwrap_or(true),
                    })).collect()).unwrap_or_default());
                    self.corrections = v["corrections"].as_array().map(|a| a.iter().filter_map(|c| Some(Correction { id: c["id"].as_str()?.into(), subject: s(&c["subject"]), detail: s(&c["detail"]) })).collect()).unwrap_or_default();
                    self.left = v["left"].as_array().map(|a| a.iter().filter_map(|l| Some(Left { id: l["id"].as_str()?.into(), kind: s(&l["kind"]), subject: s(&l["subject"]) })).collect()).unwrap_or_default();
                    self.fixed = v["fixed"].as_array().map(|a| a.iter().filter_map(|f| Some(Fixed { id: f["id"].as_str()?.into(), subject: s(&f["subject"]), fixed_at: s(&f["fixedAt"]) })).collect()).unwrap_or_default();
                    self.fixing = v["fixing"].as_str().map(str::to_string);
                    self.checked_at = v["checkedAt"].as_str().map(str::to_string);
                    self.trusted = v["trusted"].as_u64().unwrap_or(0);
                    self.summary = Summary::from(&v["summary"]);
                    if let Some(held) = held {
                        for f in self.findings.iter_mut().flatten() {
                            if let Some((_, t)) = held.iter().find(|(id, _)| *id == f.id) {
                                f.ticked = *t;
                            }
                        }
                    }
                    // the server has taken the fix up, or a read sent after it answered says
                    // how it stands (a quick fix is over before any read sees it running)
                    if self.fixing.is_some() || self.asked_until.is_some_and(|n| self.answered >= n) {
                        self.asked = false;
                        self.asked_until = None;
                    }
                    // a fix landed (Fixed today grew, or the one running is over): what it may
                    // have changed is read again, as the other folds' writes are (final review:
                    // the shelf kept an undone merge's album, removed copies, a borrowed cover)
                    if let Some((fixing, fixed)) = was {
                        let over = fixing.is_some() && fixing != self.fixing;
                        let grew = self.fixed.iter().any(|f| !fixed.iter().any(|g| g.id == f.id && g.fixed_at == f.fixed_at));
                        self.landed |= over || grew;
                    }
                }
                Vec::new()
            }
            // a fix answered (202): its progress comes by the poll; a refusal is read back too
            (SetTag::CheckAct, r) => {
                if r.is_err() {
                    self.asked = false;
                } else {
                    self.asked_until = Some(self.sent + 1);
                }
                Vec::new()
            }
            // the server may not have it: read back at once, by the poll, which counts it
            (SetTag::CheckTicked, Err(_)) => {
                self.poll_at = Some(f64::MIN);
                Vec::new()
            }
            (SetTag::CheckTicked, Ok(_)) => Vec::new(),
            _ => return None,
        })
    }

    pub fn items(&self) -> Vec<Item> {
        self.items_with(&Outside::default())
    }

    /// The fold: the bar, then a section per kind in the spec's order, the lists from elsewhere
    /// among them, then the Shelf's own corrections and Fixed today.
    pub fn items_with(&self, outside: &Outside) -> Vec<Item> {
        let set = Item::Set;
        let mut v = vec![Item::Begin { testid: "library-check", key: String::new(), state: Vec::new() }];
        let when = self.checked_at.as_deref().map(hhmm).filter(|t| !t.is_empty());
        let Some(list) = &self.findings else {
            v.push(set(SetItem::Para { text: "Loading…".into(), testid: None, look: ParaLook::Note }));
            v.push(Item::End);
            return v;
        };
        if let Some(s) = &self.summary {
            v.push(set(SetItem::Line {
                testid: Some("lc-summary"),
                key: format!("summary:{}", s.source_id),
                lead: Lead::None,
                title: s.text(),
                sub: None,
                now: None,
                score: None,
                btns: vec![Act::new("Got it", Some("lc-summary-seen"), SetTap::CheckSummarySeen(s.source_id)).look(ActLook::Share)],
                merge: Merge::No,
            }));
        }
        let last = when.map(|t| format!(" Last checked {t}.")).unwrap_or_default();
        // trust is shown, so a wrongly trusted album can be noticed (spec 2026-10-24)
        let trusted = match self.trusted {
            0 => String::new(),
            1 => " 1 album looks carefully tagged and is left alone.".into(),
            n => format!(" {n} albums look carefully tagged and are left alone."),
        };
        if list.is_empty() && outside.count() == 0 {
            v.push(set(SetItem::Para { text: format!("Nothing to look at.{trusted}{last}"), testid: Some("lc-nothing"), look: ParaLook::Note }));
        } else {
            v.push(set(SetItem::Para { text: format!("{INTRO}{trusted}{last}"), testid: Some("lc-intro"), look: ParaLook::Note }));
            let busy = self.fixing.is_some() || self.asked;
            let unsure: Vec<&Finding> = list.iter().filter(|f| f.unsure.is_some() && !is_file(f)).collect();
            let all = self.fixable().count();
            let ticked = self.fixable().filter(|f| f.ticked).count();
            if all > 0 {
                v.push(set(SetItem::Acts {
                    btns: vec![
                        Act::new(&format!("Fix all ({all})"), Some("lc-fix-all"), SetTap::CheckFixAll).look(ActLook::White).disabled(busy),
                        Act::new(&format!("Fix ticked ({ticked})"), Some("lc-fix-ticked"), SetTap::CheckFixTicked).look(ActLook::Share).disabled(busy || ticked == 0),
                        Act::new("Tick all", Some("lc-tick-all"), SetTap::CheckTickAll(true)).look(ActLook::Share),
                        Act::new("Tick none", Some("lc-tick-none"), SetTap::CheckTickAll(false)).look(ActLook::Share),
                    ],
                    top: 6.0,
                    bottom: 6.0,
                }));
                if !unsure.is_empty() {
                    v.push(set(SetItem::Para {
                        text: format!("Fix all leaves out the {} Shelf couldn't be sure of: they're under Couldn't be sure.", unsure.len()),
                        testid: Some("lc-unsure-note"),
                        look: ParaLook::Note,
                    }));
                }
            }
            for (kind, heading) in SECTIONS {
                if kind == "@unsure" {
                    if unsure.is_empty() {
                        continue;
                    }
                    v.push(Item::Begin { testid: "lc-section", key: "unsure".into(), state: Vec::new() });
                    v.push(set(SetItem::Sub { text: format!("{heading} · {}", unsure.len()), first: false }));
                    v.push(set(SetItem::Para { text: UNSURE_NOTE.into(), testid: None, look: ParaLook::Note }));
                    v.push(set(SetItem::Acts { btns: vec![Act::new(if self.show_unsure { "Hide" } else { "Show" }, Some("lc-show-unsure"), SetTap::CheckShowUnsure).look(ActLook::Share)], top: 0.0, bottom: 6.0 }));
                    if self.show_unsure {
                        for f in &unsure {
                            self.row(&mut v, f, format!("{}. {}", kind_heading(&f.kind), f.detail), busy);
                        }
                    }
                    v.push(Item::End);
                    continue;
                }
                // a list from elsewhere: its rows as its own fold drew them, buttons and all
                if let Some((n, rows)) = outside.rows(kind) {
                    if *n > 0 {
                        v.push(Item::Begin { testid: "lc-section", key: kind.trim_start_matches('@').into(), state: Vec::new() });
                        v.push(set(SetItem::Sub { text: format!("{heading} · {n}"), first: false }));
                        v.extend(rows.iter().cloned());
                        v.push(Item::End);
                    }
                    continue;
                }
                let of: Vec<&Finding> = list.iter().filter(|f| f.kind == kind && (f.unsure.is_none() || is_file(f))).collect();
                if of.is_empty() {
                    continue;
                }
                v.push(Item::Begin { testid: "lc-section", key: kind.into(), state: Vec::new() });
                v.push(set(SetItem::Sub { text: format!("{heading} · {}", of.len()), first: false }));
                if kind == "playlist" {
                    v.push(set(SetItem::Acts { btns: vec![Act::new("Add all", Some("lc-add-all"), SetTap::CheckAddAll).look(ActLook::White).disabled(busy)], top: 0.0, bottom: 6.0 }));
                }
                for f in of {
                    self.row(&mut v, f, f.detail.clone(), busy);
                }
                v.push(Item::End);
            }
        }
        if !self.corrections.is_empty() {
            let busy = self.fixing.is_some() || self.asked;
            v.push(Item::Begin { testid: "lc-section", key: "corrections".into(), state: Vec::new() });
            v.push(set(SetItem::Sub { text: format!("Shelf's own corrections · {}", self.corrections.len()), first: false }));
            for c in &self.corrections {
                v.push(set(SetItem::Line {
                    testid: Some("lc-correction"),
                    key: c.id.clone(),
                    lead: Lead::None,
                    title: c.subject.clone(),
                    sub: Some(c.detail.clone()),
                    now: None,
                    score: None,
                    btns: vec![Act::new("Undo", Some("lc-undo"), SetTap::CheckUndo(c.id.clone())).look(ActLook::Share).key(c.id.clone()).disabled(busy)],
                    merge: Merge::No,
                }));
            }
            v.push(Item::End);
        }
        if !self.left.is_empty() {
            let busy = self.fixing.is_some() || self.asked;
            v.push(Item::Begin { testid: "lc-section", key: "left".into(), state: Vec::new() });
            v.push(set(SetItem::Sub { text: format!("Left as they are · {}", self.left.len()), first: false }));
            v.push(set(SetItem::Acts { btns: vec![Act::new(if self.show_left { "Hide" } else { "Show" }, Some("lc-show-left"), SetTap::CheckShowLeft).look(ActLook::Share)], top: 0.0, bottom: 6.0 }));
            if self.show_left {
                for l in &self.left {
                    v.push(set(SetItem::Line {
                        testid: Some("lc-left"),
                        key: l.id.clone(),
                        lead: Lead::None,
                        title: l.subject.clone(),
                        sub: Some(kind_heading(&l.kind).to_string()).filter(|h| !h.is_empty()),
                        now: None,
                        score: None,
                        btns: vec![Act::new("List again", Some("lc-list-again"), SetTap::CheckListAgain(l.id.clone())).look(ActLook::Share).key(l.id.clone()).disabled(busy)],
                        merge: Merge::No,
                    }));
                }
            }
            v.push(Item::End);
        }
        if !self.fixed.is_empty() {
            v.push(set(SetItem::Sub { text: format!("Fixed today · {}", self.fixed.len()), first: false }));
            v.push(set(SetItem::Acts { btns: vec![Act::new(if self.hide_fixed { "Show" } else { "Hide" }, Some("lc-hide-fixed"), SetTap::CheckHideFixed).look(ActLook::Share)], top: 0.0, bottom: 6.0 }));
            if !self.hide_fixed {
                for f in &self.fixed {
                    v.push(set(SetItem::Line { testid: Some("lc-fixed"), key: f.id.clone(), lead: Lead::None, title: f.subject.clone(), sub: None, now: None, score: Some((format!("✓ fixed {}", hhmm(&f.fixed_at)), None)), btns: Vec::new(), merge: Merge::No }));
                }
            }
        }
        v.push(Item::End);
        v
    }
}

impl Check {
    /// One finding's row: its tick, its fix and Leave it, and its error under it.
    fn row(&self, v: &mut Vec<Item>, f: &Finding, sub: String, busy: bool) {
        let set = Item::Set;
        let running = self.fixing.as_deref() == Some(f.id.as_str());
        // the bar's look (the mockup's one .btn), so it fades while it waits: a row's
        // buttons keep their colours only where the web wall has such a row (final review).
        // The running row's "Fixing…" fades too, as the kit's other buttons that say they
        // are working do (Repairing…, Testing…, Looking for speakers…)
        v.push(Item::Begin { testid: "lc-row", key: f.id.clone(), state: vec![("ticked", f.ticked.to_string()), ("fixing", running.to_string()), ("unsure", f.unsure.is_some().to_string())] });
        let leave = || Act::new("Leave it", Some("lc-leave"), SetTap::CheckLeave(f.id.clone())).look(ActLook::Share).key(f.id.clone()).disabled(busy);
        let (lead, btns) = if is_file(f) {
            // asked about one at a time: no tick; Add, or Ignore
            let tap = if f.kind == "stray" { SetTap::CheckIgnore(f.id.clone()) } else { SetTap::CheckFix(f.id.clone()) };
            (Lead::None, vec![Act::new(&f.fix_label, Some("lc-fix"), tap).look(ActLook::Share).key(f.id.clone()).disabled(busy)])
        } else if f.fixable && f.unsure.is_some() {
            // no tick: Fix ticked passes over it; its own button tries once more
            (Lead::None, vec![Act::new(if running { "Fixing…" } else { "Try again" }, Some("lc-fix"), SetTap::CheckFix(f.id.clone())).look(ActLook::Share).key(f.id.clone()).disabled(busy), leave()])
        } else if f.fixable {
            (
                Lead::Tick { on: f.ticked, tap: SetTap::CheckTick(f.id.clone()) },
                vec![Act::new(if running { "Fixing…" } else { &f.fix_label }, Some("lc-fix"), SetTap::CheckFix(f.id.clone())).look(ActLook::Share).key(f.id.clone()).disabled(busy), leave()],
            )
        } else {
            // what only the files can fix: no tick, no fix
            (Lead::None, vec![leave()])
        };
        v.push(set(SetItem::Line {
            testid: None,
            key: f.id.clone(),
            lead,
            title: f.subject.clone(),
            sub: Some(sub),
            now: None,
            score: None,
            btns,
            merge: if f.error.is_some() { Merge::Holds } else { Merge::No },
        }));
        if let Some(e) = &f.error {
            v.push(set(SetItem::Para { text: e.clone(), testid: Some("lc-error"), look: ParaLook::Note }));
            v.push(set(SetItem::Rule));
        }
        v.push(Item::End);
    }
}

fn tick(ids: Vec<String>, on: bool) -> Effect {
    Effect::Send { tag: Tag::Settings(SetTag::CheckTicked), method: "POST", path: "/api/library/check/tick".into(), body: Some(serde_json::json!({ "ids": ids, "ticked": on })) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(v: serde_json::Value) -> Check {
        let mut c = Check::new();
        c.poll(0.0);
        c.answer(&SetTag::Check(1), Ok(v));
        c
    }
    fn two() -> serde_json::Value {
        serde_json::json!({
            "checkedAt": "2026-10-21T14:39:00.000Z", "fixing": null,
            "findings": [
                { "id": "merge:greatest hits", "kind": "merge", "subject": "“Greatest Hits” is filed under Various Artists", "detail": "d1", "fixLabel": "Undo the merge", "ticked": true, "error": null },
                { "id": "cover:h1:a", "kind": "cover", "subject": "INXS – Greatest Hits", "detail": "d2", "fixLabel": "Find its cover", "ticked": false, "error": null }
            ],
            "fixed": []
        })
    }
    fn sends(fx: &[Effect]) -> Vec<(String, serde_json::Value)> {
        fx.iter().filter_map(|e| match e { Effect::Send { path, body, .. } => Some((path.clone(), body.clone().unwrap_or_default())), _ => None }).collect()
    }
    fn texts(c: &Check) -> Vec<String> {
        c.items().into_iter().filter_map(|i| match i {
            Item::Set(SetItem::Para { text, .. }) | Item::Set(SetItem::Sub { text, .. }) => Some(text),
            Item::Set(SetItem::Line { title, score, .. }) => Some(format!("{title}{}", score.map(|s| format!(" {}", s.0)).unwrap_or_default())),
            Item::Set(SetItem::Acts { btns, .. }) => Some(btns.iter().map(|b| b.label.clone()).collect::<Vec<_>>().join(" | ")),
            _ => None,
        }).collect()
    }

    #[test]
    fn the_fold_counts_what_there_is_to_look_at() {
        assert_eq!(Check::new().title(), "Library check");
        let c = found(two());
        assert_eq!(c.title(), "Library check · 2 to look at");
        let t = texts(&c);
        assert!(t.iter().any(|x| x == "Fix all (2) | Fix ticked (1) | Tick all | Tick none"), "{t:?}");
        // grouped by kind, merges first, with counts
        let heads: Vec<&String> = t.iter().filter(|x| x.contains(" · ")).collect();
        assert_eq!(heads, ["Merge too broad · 1", "Borrowed cover · 1"]);
        assert!(t.iter().any(|x| x.starts_with(INTRO) && x.contains("Last checked ")));
    }

    #[test]
    fn a_tick_posts_and_survives_a_poll() {
        let mut c = found(two());
        let fx = c.tap(&SetTap::CheckTick("cover:h1:a".into()), 0.0).unwrap();
        assert_eq!(sends(&fx), [("/api/library/check/tick".to_string(), serde_json::json!({ "ids": ["cover:h1:a"], "ticked": true }))]);
        assert!(c.list()[1].ticked);
        // the server answers with what it keeps: the tick it was sent
        let mut v = two();
        v["findings"][1]["ticked"] = true.into();
        c.poll(POLL_MS);
        c.answer(&SetTag::Check(2), Ok(v));
        assert!(c.list()[1].ticked);
        let fx = c.tap(&SetTap::CheckTickAll(false), 0.0).unwrap();
        assert_eq!(sends(&fx)[0].1, serde_json::json!({ "ids": ["merge:greatest hits", "cover:h1:a"], "ticked": false }));
        assert!(c.list().iter().all(|f| !f.ticked));
    }

    #[test]
    fn fix_all_and_fix_ticked_send_the_right_ids() {
        let mut c = found(two());
        assert_eq!(sends(&c.tap(&SetTap::CheckFixTicked, 0.0).unwrap())[0], ("/api/library/check/fix".to_string(), serde_json::json!({ "ids": ["merge:greatest hits"] })));
        assert_eq!(sends(&c.tap(&SetTap::CheckFix("cover:h1:a".into()), 0.0).unwrap())[0].1, serde_json::json!({ "ids": ["cover:h1:a"], "again": true }));
        // nothing ticked: Fix ticked sends nothing
        c.tap(&SetTap::CheckTickAll(false), 0.0);
        assert!(c.tap(&SetTap::CheckFixTicked, 0.0).unwrap().is_empty());
    }

    #[test]
    fn final_review_fix_all_fixes_what_it_lists() {
        // a check that lands between the last read and the press adds a finding the owner never saw:
        // "Fix all (2)" fixes the two shown, not {all: true}, which the server reads as its list now
        let mut c = found(two());
        assert!(texts(&c).iter().any(|x| x.starts_with("Fix all (2)")));
        assert_eq!(sends(&c.tap(&SetTap::CheckFixAll, 0.0).unwrap()), [("/api/library/check/fix".to_string(), serde_json::json!({ "ids": ["merge:greatest hits", "cover:h1:a"] }))]);
    }

    #[test]
    fn the_running_row_says_fixing_and_a_failed_one_its_reason() {
        let mut v = two();
        v["fixing"] = "merge:greatest hits".into();
        v["findings"][1]["error"] = "The lookup found no cover it was sure of.".into();
        let c = found(v);
        let items = c.items();
        let fix_label = |id: &str| items.iter().find_map(|i| match i {
            Item::Set(SetItem::Line { key, btns, .. }) if key == id => Some((btns[0].label.clone(), btns[0].disabled)),
            _ => None,
        }).unwrap();
        assert_eq!(fix_label("merge:greatest hits"), ("Fixing…".to_string(), true));
        assert_eq!(fix_label("cover:h1:a"), ("Find its cover".to_string(), true), "every fix waits while one runs");
        assert!(texts(&c).contains(&"The lookup found no cover it was sure of.".to_string()));
    }

    #[test]
    fn fixed_today_lists_with_the_time_and_hides() {
        let mut v = two();
        v["fixed"] = serde_json::json!([{ "id": "cover:h1:b", "kind": "cover", "subject": "Bob Dylan – Greatest Hits", "fixedAt": "2026-10-21T13:22:00.000Z" }]);
        let mut c = found(v);
        let t = texts(&c);
        assert!(t.contains(&"Fixed today · 1".to_string()));
        assert!(t.iter().any(|x| x.starts_with("Bob Dylan – Greatest Hits ✓ fixed ") && x.ends_with(&hhmm("2026-10-21T13:22:00.000Z"))));
        c.tap(&SetTap::CheckHideFixed, 0.0);
        assert!(!texts(&c).iter().any(|x| x.starts_with("Bob Dylan")));
        assert!(texts(&c).contains(&"Show".to_string()));
    }

    #[test]
    fn nothing_to_look_at_says_so_with_the_time() {
        let c = found(serde_json::json!({ "checkedAt": "2026-10-21T14:39:00.000Z", "fixing": null, "findings": [], "fixed": [] }));
        assert_eq!(texts(&c), [format!("Nothing to look at. Last checked {}.", hhmm("2026-10-21T14:39:00.000Z"))]);
        assert_eq!(c.title(), "Library check");
    }

    fn buttons_enabled(c: &Check) -> bool {
        c.items().iter().any(|i| matches!(i, Item::Set(SetItem::Acts { btns, .. }) if btns.iter().any(|b| b.label.starts_with("Fix all") && !b.disabled)))
    }

    #[test]
    fn review_a_a_fix_that_finished_before_the_first_poll_frees_the_buttons() {
        // a copies fix is one transaction: done before the 1 s poll, so no read ever sees `fixing`
        let mut c = Check::new();
        c.poll(0.0);
        c.answer(&SetTag::Check(1), Ok(two()));
        c.tap(&SetTap::CheckFixAll, 100.0);
        assert!(!buttons_enabled(&c), "asked: they wait");
        c.answer(&SetTag::CheckAct, Ok(serde_json::json!({ "ok": true })));
        c.poll(100.0 + FIXING_POLL_MS);
        c.answer(&SetTag::Check(2), Ok(two()));
        assert!(buttons_enabled(&c), "the first read after the answer: done");
        c.poll(100.0 + 2.0 * FIXING_POLL_MS);
        assert_eq!(c.next_poll(), Some(100.0 + 2.0 * FIXING_POLL_MS + POLL_MS), "back to every 5 s");
    }

    #[test]
    fn review_a_a_read_sent_before_a_tick_does_not_undo_it() {
        let mut c = Check::new();
        c.poll(0.0);
        c.answer(&SetTag::Check(1), Ok(two()));
        c.poll(POLL_MS); // a read out...
        c.tap(&SetTap::CheckTick("cover:h1:a".into()), POLL_MS + 10.0); // ...the tick after it...
        c.answer(&SetTag::Check(2), Ok(two())); // ...and its answer, from before the tick
        assert!(c.list()[1].ticked, "kept");
        c.poll(2.0 * POLL_MS);
        let mut v = two();
        v["findings"][1]["ticked"] = true.into();
        c.answer(&SetTag::Check(3), Ok(v));
        assert!(c.list()[1].ticked);
    }

    /// The reads among `fx`, by their tags.
    fn reads(fx: Vec<Effect>) -> Vec<SetTag> {
        fx.into_iter().filter_map(|e| match e { Effect::Get { tag: Tag::Settings(t), .. } => Some(t), _ => None }).collect()
    }

    #[test]
    fn final_review_a_failed_tick_s_read_back_is_counted() {
        // read back outside the count, every later answer was taken for the next read's: a read
        // sent before a tick undid it again (review A #13)
        let mut c = Check::new();
        for t in reads(c.poll(0.0)) {
            c.answer(&t, Ok(two()));
        }
        c.tap(&SetTap::CheckTick("cover:h1:a".into()), 100.0);
        let fx = c.answer(&SetTag::CheckTicked, Err(Refusal::default())).unwrap();
        // the server never had it: read back, it says so
        for t in reads(fx).into_iter().chain(reads(c.poll(200.0))) {
            c.answer(&t, Ok(two()));
        }
        assert!(!c.list()[1].ticked, "the server's word");
        let out = reads(c.poll(200.0 + POLL_MS)); // a read out...
        c.tap(&SetTap::CheckTick("cover:h1:a".into()), 300.0 + POLL_MS); // ...the tick after it...
        for t in out {
            c.answer(&t, Ok(two())); // ...and its answer, from before the tick
        }
        assert!(c.list()[1].ticked, "kept");
    }

    #[test]
    fn final_review_a_fix_that_lands_is_seen_landing() {
        // a fix runs in the background, so the poll is the only place to see it land; Settings then
        // reads again what it may have changed (its own test)
        let mut v = two();
        v["fixed"] = serde_json::json!([{ "id": "cover:h1:b", "kind": "cover", "subject": "Bob Dylan – Greatest Hits", "fixedAt": "2026-10-21T13:22:00.000Z" }]);
        let mut c = Check::new();
        let mut at = 0.0;
        let mut read = |c: &mut Check, v: &serde_json::Value| {
            at += POLL_MS;
            for t in reads(c.poll(at)) {
                assert!(c.answer(&t, Ok(v.clone())).unwrap().is_empty());
            }
            c.landed()
        };
        assert!(!read(&mut c, &v), "the first read: fixed before the fold opened is no news");
        assert!(!read(&mut c, &v), "nothing new");
        // a quick fix (copies, one transaction): over before any read sees it run; Fixed today grew
        c.tap(&SetTap::CheckFix("merge:greatest hits".into()), 0.0);
        c.answer(&SetTag::CheckAct, Ok(serde_json::json!({ "ok": true })));
        let mut done = v.clone();
        done["findings"] = serde_json::json!([v["findings"][1]]);
        done["fixed"] = serde_json::json!([{ "id": "merge:greatest hits", "kind": "merge", "subject": "s", "fixedAt": "2026-10-21T14:40:00.000Z" }, v["fixed"][0]]);
        assert!(read(&mut c, &done), "it landed");
        assert!(!read(&mut c, &done), "once");
        // a slow one (a cover lookup): seen running, then over, here without a cover
        c.tap(&SetTap::CheckFix("cover:h1:a".into()), 0.0);
        let mut running = done.clone();
        running["fixing"] = "cover:h1:a".into();
        assert!(!read(&mut c, &running), "still running");
        let mut failed = done.clone();
        failed["findings"][0]["error"] = "The lookup found no cover it was sure of.".into();
        assert!(read(&mut c, &failed), "over");
    }

    #[test]
    fn polls_every_5_s_and_every_1_s_while_a_fix_runs_and_waits_for_its_read() {
        let mut c = Check::new();
        assert_eq!(c.poll(0.0).len(), 1, "read at once");
        assert_eq!(c.next_poll(), Some(POLL_MS));
        assert!(c.poll(POLL_MS).is_empty(), "the last read is still out");
        c.answer(&SetTag::Check(1), Ok(two()));
        assert_eq!(c.poll(2.0 * POLL_MS).len(), 1);
        c.answer(&SetTag::Check(2), Ok(two()));
        c.tap(&SetTap::CheckFixAll, 2.0 * POLL_MS);
        assert_eq!(c.next_poll(), Some(2.0 * POLL_MS + FIXING_POLL_MS));
        let mut v = two();
        v["fixing"] = "merge:greatest hits".into();
        c.poll(2.0 * POLL_MS + FIXING_POLL_MS);
        c.answer(&SetTag::Check(3), Ok(v));
        c.poll(2.0 * POLL_MS + 2.0 * FIXING_POLL_MS);
        assert_eq!(c.next_poll(), Some(2.0 * POLL_MS + 3.0 * FIXING_POLL_MS), "still fixing: every second");
        c.answer(&SetTag::Check(4), Ok(two()));
        c.poll(2.0 * POLL_MS + 3.0 * FIXING_POLL_MS);
        assert_eq!(c.next_poll(), Some(2.0 * POLL_MS + 3.0 * FIXING_POLL_MS + POLL_MS), "done: every 5 s again");
    }

    // ---- the overhaul (2026-10-23): one list, a section per kind ----

    fn all_kinds() -> serde_json::Value {
        let f = |id: &str, kind: &str| serde_json::json!({ "id": id, "kind": kind, "subject": id, "detail": format!("{kind} detail"), "fixLabel": "Fix it", "ticked": true, "error": null, "unsure": null, "fixable": kind != "files" });
        serde_json::json!({
            "checkedAt": "2026-10-23T20:00:00.000Z", "fixing": null,
            "findings": [f("cover:c", "cover"), f("files:f", "files"), f("misfiled:x", "misfiled"), f("singer:s", "singer"), f("artist:a", "artist"),
                         f("numbers:n", "numbers"), f("discs:d", "discs"), f("copies:k", "copies"), f("merge:m", "merge")],
            "fixed": [],
            "corrections": [{ "id": "singer:old", "kind": "singer", "subject": "Various Artists – Chronicle", "detail": "Filed under CCR", "madeAt": "2026-10-23T19:00:00.000Z" }]
        })
    }
    fn outside() -> Outside {
        let row = |t: &str| vec![Item::Set(SetItem::Para { text: t.into(), testid: None, look: ParaLook::Note })];
        Outside { no_artist: (2, row("merge rows")), same: (1, row("relink rows")), missing: (3, row("missing rows")) }
    }
    fn texts_with(c: &Check, o: &Outside) -> Vec<String> {
        c.items_with(o).into_iter().filter_map(|i| match i {
            Item::Set(SetItem::Para { text, .. }) | Item::Set(SetItem::Sub { text, .. }) => Some(text),
            Item::Set(SetItem::Line { title, .. }) => Some(title),
            _ => None,
        }).collect()
    }
    fn line<'a>(items: &'a [Item], id: &str) -> &'a SetItem {
        items.iter().find_map(|i| match i { Item::Set(l @ SetItem::Line { key, .. }) if key == id => Some(l), _ => None }).unwrap()
    }

    #[test]
    fn sections_come_in_the_spec_order_with_counts() {
        let c = found(all_kinds());
        let t = texts_with(&c, &outside());
        let heads: Vec<&String> = t.iter().filter(|x| x.contains(" · ") && !x.contains(" – ")).collect();
        assert_eq!(heads, [
            "Merge too broad · 1", "No album artist · 2", "Went missing, looks like · 1", "Duplicate copies · 1",
            "Discs not numbered · 1", "Songs not numbered · 1", "Wrong song artist · 1", "One singer, filed as Various Artists · 1",
            "Song on the wrong album? · 1", "Borrowed cover · 1", "Fix in the files · 1", "Missing · 3", "Shelf's own corrections · 1",
        ]);
        assert_eq!(c.title_with(6), "Library check · 15 to look at");
    }

    #[test]
    fn merges_relink_and_missing_rows_sit_in_the_check_fold_as_they_are() {
        let c = found(all_kinds());
        let t = texts_with(&c, &outside());
        let at = |x: &str| t.iter().position(|y| y == x).unwrap();
        assert!(at("No album artist · 2") < at("merge rows") && at("merge rows") < at("Went missing, looks like · 1"));
        assert!(at("Went missing, looks like · 1") < at("relink rows") && at("relink rows") < at("Duplicate copies · 1"));
        assert!(at("Missing · 3") < at("missing rows") && at("missing rows") < at("Shelf's own corrections · 1"));
        // nothing of the check's own at all, but merges to look at: not "Nothing to look at"
        let empty = found(serde_json::json!({ "checkedAt": null, "fixing": null, "findings": [], "fixed": [], "corrections": [] }));
        let t = texts_with(&empty, &outside());
        assert!(!t.iter().any(|x| x.starts_with("Nothing to look at")), "{t:?}");
        assert!(t.contains(&"merge rows".to_string()));
    }

    fn with_unsure() -> serde_json::Value {
        let mut v = all_kinds();
        for id in ["discs:d", "numbers:n"] {
            let i = v["findings"].as_array().unwrap().iter().position(|f| f["id"] == id).unwrap();
            v["findings"][i]["unsure"] = "Couldn't be sure: no release it was sure of. The files are the place to fix it.".into();
            v["findings"][i]["detail"] = v["findings"][i]["unsure"].clone();
            v["findings"][i]["ticked"] = false.into();
        }
        v
    }

    // 2026-11-27: 166 of 180 rows were ones Shelf couldn't be sure of, mixed in among the five
    // Fix all could fix, and nothing said the buttons passed over them
    #[test]
    fn rows_it_could_not_be_sure_of_fold_into_their_own_section() {
        let mut c = found(with_unsure());
        let t = texts_with(&c, &outside());
        let heads: Vec<&String> = t.iter().filter(|x| x.contains(" · ") && !x.contains(" – ")).collect();
        let at = |h: &str| heads.iter().position(|x| *x == h).unwrap_or_else(|| panic!("{h} in {heads:?}"));
        assert!(at("Fix in the files · 1") < at("Couldn't be sure · 2") && at("Couldn't be sure · 2") < at("Missing · 3"));
        assert!(!heads.iter().any(|h| h.starts_with("Discs not numbered") || h.starts_with("Songs not numbered")), "{heads:?}");
        // the bar says what it leaves out
        assert!(t.iter().any(|x| x == "Fix all leaves out the 2 Shelf couldn't be sure of: they're under Couldn't be sure."), "{t:?}");
        assert!(t.iter().any(|x| x.contains("Fix all and Tick all leave these out")), "{t:?}");
        // folded until shown
        assert!(!t.contains(&"discs:d".to_string()));
        assert_eq!(c.tap(&SetTap::CheckShowUnsure, 0.0), Some(Vec::new()));
        let items = c.items_with(&outside());
        match line(&items, "discs:d") {
            SetItem::Line { sub, lead, btns, .. } => {
                assert_eq!(sub.as_deref(), Some("Discs not numbered. Couldn't be sure: no release it was sure of. The files are the place to fix it."));
                assert!(matches!(lead, Lead::None), "no tick: Fix ticked passes over it");
                assert_eq!(btns.iter().map(|b| b.label.as_str()).collect::<Vec<_>>(), ["Try again", "Leave it"]);
            }
            _ => unreachable!(),
        }
        assert_eq!(sends(&c.tap(&SetTap::CheckFix("discs:d".into()), 0.0).unwrap())[0].1, serde_json::json!({ "ids": ["discs:d"], "again": true }));
        // Fix all leaves it out, and what only the files can fix
        let all = sends(&c.tap(&SetTap::CheckFixAll, 0.0).unwrap())[0].1.clone();
        assert!(!all["ids"].as_array().unwrap().iter().any(|i| i == "discs:d" || i == "files:f"), "{all}");
        c.tap(&SetTap::CheckShowUnsure, 0.0);
        assert!(!texts_with(&c, &outside()).contains(&"discs:d".to_string()), "folded again");
    }

    #[test]
    fn only_rows_it_could_not_be_sure_of_still_say_so_with_no_bar() {
        let mut v = with_unsure();
        v["findings"] = serde_json::Value::Array(v["findings"].as_array().unwrap().iter().filter(|f| f["unsure"].is_string()).cloned().collect());
        let t = texts(&found(v));
        assert!(!t.iter().any(|x| x.starts_with("Fix all")), "{t:?}");
        assert!(t.iter().any(|x| x.contains("Fix all and Tick all leave these out")), "{t:?}");
    }

    #[test]
    fn extra_copies_and_untitled_songs_have_their_own_sections_after_duplicate_copies() {
        let f = |id: &str, kind: &str| serde_json::json!({ "id": id, "kind": kind, "subject": id, "detail": "d", "fixLabel": "Fix it", "ticked": true, "error": null, "unsure": null, "fixable": true });
        let c = found(serde_json::json!({
            "checkedAt": "2026-12-09T20:00:00.000Z", "fixing": null,
            "findings": [f("numbers:n", "numbers"), f("untitled:u", "untitled"), f("extras:e", "extras"), f("copies:k", "copies")], "fixed": [], "corrections": []
        }));
        let t = texts_with(&c, &Outside::default());
        let heads: Vec<&String> = t.iter().filter(|x| x.contains(" · ") && !x.contains(" – ")).collect();
        assert_eq!(heads, ["Duplicate copies · 1", "Extra copies of songs · 1", "Songs with no titles · 1", "Songs not numbered · 1"]);
    }

    #[test]
    fn a_files_row_has_no_tick_and_only_leave_it() {
        let c = found(all_kinds());
        let items = c.items_with(&outside());
        match line(&items, "files:f") {
            SetItem::Line { lead, btns, .. } => {
                assert!(matches!(lead, Lead::None));
                assert_eq!(btns.iter().map(|b| b.label.as_str()).collect::<Vec<_>>(), ["Leave it"]);
            }
            _ => unreachable!(),
        }
        assert!(texts(&c).iter().any(|x| x.starts_with("Fix all (8)")));
    }

    #[test]
    fn leave_it_sits_on_each_row_and_posts_its_id() {
        let mut c = found(all_kinds());
        let items = c.items_with(&outside());
        match line(&items, "cover:c") {
            SetItem::Line { btns, .. } => assert_eq!(btns.iter().map(|b| b.label.as_str()).collect::<Vec<_>>(), ["Fix it", "Leave it"]),
            _ => unreachable!(),
        }
        let fx = c.tap(&SetTap::CheckLeave("cover:c".into()), 0.0).unwrap();
        assert_eq!(sends(&fx), [("/api/library/check/leave".to_string(), serde_json::json!({ "id": "cover:c" }))]);
        assert_eq!(c.next_poll(), Some(FIXING_POLL_MS), "read back fast");
    }

    #[test]
    fn left_rows_fold_under_left_as_they_are_with_list_again() {
        let mut v = all_kinds();
        v["left"] = serde_json::json!([{ "id": "discs:old", "kind": "discs", "subject": "AC/DC – Back in Black", "leftAt": "2026-11-27T10:00:00.000Z" }]);
        let mut c = found(v);
        let t = texts_with(&c, &outside());
        let at = |x: &str| t.iter().position(|y| y == x).unwrap_or_else(|| panic!("{x} in {t:?}"));
        assert!(at("Shelf's own corrections · 1") < at("Left as they are · 1"));
        assert!(!t.contains(&"AC/DC – Back in Black".to_string()), "folded until shown");
        // counted in neither the title nor Fix all
        assert_eq!(c.title_with(0), "Library check · 9 to look at");
        c.tap(&SetTap::CheckShowLeft, 0.0);
        let items = c.items_with(&outside());
        match line(&items, "discs:old") {
            SetItem::Line { title, sub, btns, .. } => {
                assert_eq!(title, "AC/DC – Back in Black");
                assert_eq!(sub.as_deref(), Some("Discs not numbered"));
                assert_eq!(btns.iter().map(|b| b.label.as_str()).collect::<Vec<_>>(), ["List again"]);
            }
            _ => unreachable!(),
        }
        let fx = c.tap(&SetTap::CheckListAgain("discs:old".into()), 0.0).unwrap();
        assert_eq!(sends(&fx), [("/api/library/check/list-again".to_string(), serde_json::json!({ "id": "discs:old" }))]);
    }

    // ---- playlist files and trusted albums (spec 2026-10-24) ----

    fn with_files() -> serde_json::Value {
        let mut v = all_kinds();
        let file = |id: &str, kind: &str, label: &str| serde_json::json!({ "id": id, "kind": kind, "subject": id, "detail": format!("{kind} detail"), "fixLabel": label, "ticked": false, "error": null, "unsure": null, "fixable": true });
        let list = v["findings"].as_array_mut().unwrap();
        list.push(file("playlist:/music/Playlists/Mix.m3u", "playlist", "Add"));
        list.push(file("playlist:/music/Playlists/Road.m3u", "playlist", "Add"));
        list.push(file("stray:/music/Queen/GH/mix.m3u", "stray", "Ignore"));
        v
    }

    #[test]
    fn playlists_found_has_add_and_add_all_and_fix_all_leaves_them_out() {
        let mut c = found(with_files());
        let t = texts_with(&c, &outside());
        let heads: Vec<&String> = t.iter().filter(|x| x.contains(" · ") && !x.contains(" – ")).collect();
        let at = |h: &str| heads.iter().position(|x| *x == h).unwrap_or_else(|| panic!("{h} in {heads:?}"));
        assert!(at("Fix in the files · 1") < at("Playlists found · 2") && at("Playlists found · 2") < at("Lists in album folders · 1") && at("Lists in album folders · 1") < at("Missing · 3"));
        let items = c.items_with(&outside());
        match line(&items, "playlist:/music/Playlists/Mix.m3u") {
            SetItem::Line { lead, btns, .. } => {
                assert!(matches!(lead, Lead::None), "no tick: asked about one at a time");
                assert_eq!(btns.iter().map(|b| b.label.as_str()).collect::<Vec<_>>(), ["Add"]);
            }
            _ => unreachable!(),
        }
        // the section's own Add all
        let add_all = items.iter().find_map(|i| match i { Item::Set(SetItem::Acts { btns, .. }) if btns.iter().any(|b| b.label == "Add all") => Some(btns.clone()), _ => None }).expect("Add all");
        assert_eq!(add_all.len(), 1);
        assert_eq!(sends(&c.tap(&SetTap::CheckAddAll, 0.0).unwrap()), [("/api/library/check/add-all".to_string(), serde_json::Value::Null)]);
        // a row's Add: that one id
        assert_eq!(sends(&c.tap(&SetTap::CheckFix("playlist:/music/Playlists/Mix.m3u".into()), 0.0).unwrap())[0].1["ids"], serde_json::json!(["playlist:/music/Playlists/Mix.m3u"]));
        // Fix all, Fix ticked and Tick all leave them out, and their count with them
        let all = sends(&c.tap(&SetTap::CheckFixAll, 0.0).unwrap())[0].1.clone();
        assert!(!all["ids"].as_array().unwrap().iter().any(|i| i.as_str().unwrap().starts_with("playlist:") || i.as_str().unwrap().starts_with("stray:")), "{all}");
        assert!(texts(&c).iter().any(|x| x.starts_with("Fix all (8)")));
        let ticks = sends(&c.tap(&SetTap::CheckTickAll(true), 0.0).unwrap())[0].1.clone();
        assert!(!ticks["ids"].as_array().unwrap().iter().any(|i| i.as_str().unwrap().contains(".m3u")), "{ticks}");
        assert!(c.list().iter().filter(|f| f.kind == "playlist" || f.kind == "stray").all(|f| !f.ticked));
    }

    #[test]
    fn lists_in_album_folders_have_ignore() {
        let mut c = found(with_files());
        let items = c.items_with(&outside());
        match line(&items, "stray:/music/Queen/GH/mix.m3u") {
            SetItem::Line { lead, btns, .. } => {
                assert!(matches!(lead, Lead::None));
                assert_eq!(btns.iter().map(|b| b.label.as_str()).collect::<Vec<_>>(), ["Ignore"]);
            }
            _ => unreachable!(),
        }
        let fx = c.tap(&SetTap::CheckIgnore("stray:/music/Queen/GH/mix.m3u".into()), 0.0).unwrap();
        assert_eq!(sends(&fx), [("/api/library/check/ignore".to_string(), serde_json::json!({ "id": "stray:/music/Queen/GH/mix.m3u" }))]);
    }

    #[test]
    fn the_intro_counts_trusted_albums() {
        let mut v = two();
        v["trusted"] = 812.into();
        assert!(texts(&found(v)).iter().any(|x| x.starts_with(INTRO) && x.contains(" 812 albums look carefully tagged and are left alone.")));
        let mut one = two();
        one["trusted"] = 1.into();
        assert!(texts(&found(one)).iter().any(|x| x.contains(" 1 album looks carefully tagged and is left alone.")));
        assert!(!texts(&found(two())).iter().any(|x| x.contains("carefully tagged")), "none: not said");
        // shown with nothing to look at too: trust must be seen
        let empty = found(serde_json::json!({ "checkedAt": null, "fixing": null, "findings": [], "fixed": [], "trusted": 3 }));
        assert!(texts(&empty).iter().any(|x| x.starts_with("Nothing to look at.") && x.contains("3 albums look carefully tagged")));
    }

    #[test]
    fn a_new_library_s_summary_shows_at_the_top_and_got_it_sends_seen() {
        let mut v = two();
        v["summary"] = serde_json::json!({ "sourceId": 2, "label": "NAS", "songs": 1234, "mbidShare": 0.961, "albumArtistShare": 0.98, "trustedShare": 0.5, "playlistFiles": 3 });
        let mut c = found(v);
        let items = c.items();
        let first = items.iter().find_map(|i| match i { Item::Set(SetItem::Line { title, btns, testid, .. }) => Some((title.clone(), btns.clone(), *testid)), _ => None }).unwrap();
        assert_eq!(first.0, "New library: NAS · 1,234 songs · 96 % MusicBrainz ids · 98 % album artists · 50 % of albums left alone · 3 playlist files");
        assert_eq!(first.2, Some("lc-summary"));
        assert_eq!(first.1.iter().map(|b| b.label.as_str()).collect::<Vec<_>>(), ["Got it"]);
        let fx = c.tap(&SetTap::CheckSummarySeen(2), 0.0).unwrap();
        assert_eq!(sends(&fx), [("/api/library/check/summary/seen".to_string(), serde_json::json!({ "sourceId": 2 }))]);
        assert!(!texts(&found(two())).iter().any(|x| x.starts_with("New library")));
    }

    #[test]
    fn undo_posts_the_finding_id() {
        let mut c = found(all_kinds());
        let items = c.items_with(&outside());
        match line(&items, "singer:old") {
            SetItem::Line { btns, .. } => assert_eq!(btns[0].label, "Undo"),
            _ => unreachable!(),
        }
        let fx = c.tap(&SetTap::CheckUndo("singer:old".into()), 0.0).unwrap();
        assert_eq!(sends(&fx), [("/api/library/check/undo".to_string(), serde_json::json!({ "id": "singer:old" }))]);
    }
}
