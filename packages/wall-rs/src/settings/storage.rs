//! Settings > Library > Where the music lives, and Compact disc (inventory 2.1, 2.2; web
//! Storage.tsx, ShareAddress.tsx, Ripping.tsx, addressName.ts).

use super::kit::{Act, ActLook, Card, CardExtra, Lead, Merge, ParaLook, SetItem};
use super::{SetField, SetTag, SetTap};
use crate::field::Field;
use crate::panels::kit::Item;
use crate::panels::{Effect, FieldId, Tag};
use crate::server::http::Refusal;

/// The storage and rip polls' interval (Storage.tsx, Ripping.tsx).
pub const POLL_MS: f64 = 5000.0;

pub const NOTE: &str = "A source that is offline is not a source whose music has gone. Shelf keeps every album it knows about and marks them unavailable until the source is back, and will not treat an unreachable share as a reason to forget anything.";
pub const FORM_NOTE: &str = "Shelf mounts every share read only, and never writes to anyone\u{2019}s music. A share that allows guest access needs no login at all, which is the arrangement to prefer: nothing to type, nothing to send, and nothing anyone could steal.";
pub const HINT: &str = "Use a read-only account on the NAS. The share is mounted read-only either way, and a read-only account means a leaked password can still only read.";

/// One source (api StorageSource).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Source {
    pub id: i64,
    pub kind: String,
    pub label: String,
    pub state: String,
    pub host: Option<String>,
    pub host_in_use: Option<String>,
    pub host_alt: Option<String>,
    pub share: Option<String>,
    pub last_error: Option<String>,
    pub prefer_alt: bool,
    pub on_alt: bool,
}

impl Source {
    fn from(v: &serde_json::Value) -> Option<Source> {
        let s = |k: &str| v[k].as_str().filter(|x| !x.is_empty()).map(str::to_string);
        Some(Source {
            id: v["id"].as_i64()?,
            kind: s("kind").unwrap_or_default(),
            label: s("label").unwrap_or_default(),
            state: s("state").unwrap_or_else(|| "offline".into()),
            host: s("host"),
            host_in_use: s("hostInUse"),
            host_alt: s("hostAlt"),
            share: s("share"),
            last_error: s("lastError"),
            prefer_alt: v["preferAlt"].as_bool().unwrap_or(false),
            on_alt: v["onAlt"].as_bool().unwrap_or(false),
        })
    }

    /// The state in words (Storage.tsx WORDS), where, and why not.
    pub fn words(&self) -> String {
        let mut s = match self.state.as_str() {
            "connected" => "Connected",
            "degraded" => "Not answering",
            "reconnecting" => "Trying to reconnect",
            _ => "Offline",
        }
        .to_string();
        if let Some(h) = &self.host {
            s += &format!(" · {}/{}", self.host_in_use.as_ref().unwrap_or(h), self.share.as_deref().unwrap_or(""));
        }
        if self.state != "connected" {
            if let Some(e) = &self.last_error {
                s += &format!(" · {e}");
            }
        }
        s
    }

    /// The state dot's colour (.storage-dot).
    pub fn dot(&self) -> [f32; 4] {
        let c = |r: u8, g: u8, b: u8| [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0, 1.0];
        match self.state.as_str() {
            "connected" => crate::ui::ACCENT,
            "degraded" | "reconnecting" => c(0xd8, 0xa1, 0x3a),
            "offline" => c(0xe0, 0x89, 0x4a),
            _ => [1.0, 1.0, 1.0, 0.25],
        }
    }
}

/// What the index's scan is doing (api SyncStatus.scan).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Scan {
    pub scanning: bool,
    pub count: Option<u64>,
}

/// What the scan button says (scanLabel): how the scan is getting on, or what it will do.
pub fn scan_label(asking: bool, scan: Option<&Scan>) -> String {
    match scan {
        Some(Scan { scanning: true, count: None }) => "Scanning…".into(),
        Some(Scan { scanning: true, count: Some(n) }) => format!("Scanning… {} songs so far", en_gb(*n)),
        _ if asking => "Starting scan…".into(),
        _ => "Scan for music".into(),
    }
}

/// A count grouped in threes with commas (en-GB).
fn en_gb(n: u64) -> String {
    let d = n.to_string();
    let mut out = String::new();
    for (i, ch) in d.chars().enumerate() {
        if i > 0 && (d.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// What to call one of a share's addresses (addressName): Tailscale's 100.64/10 or .ts.net, else
/// the home network.
pub fn address_name(host: &str) -> &'static str {
    let h = host.trim().to_lowercase();
    if h.ends_with(".ts.net") {
        return "Tailscale";
    }
    let parts: Vec<&str> = h.split('.').collect();
    let num = |p: &str| !p.is_empty() && p.len() <= 3 && p.bytes().all(|b| b.is_ascii_digit());
    if parts.len() == 4 && parts[0] == "100" && parts.iter().all(|p| num(p)) {
        if let Ok(second) = parts[1].parse::<u32>() {
            if (64..=127).contains(&second) {
                return "Tailscale";
            }
        }
    }
    "Home network"
}

/// The add-a-share form.
#[derive(Clone, Debug)]
pub struct AddShare {
    pub label: Field,
    pub host: Field,
    pub share: Field,
    pub subpath: Field,
    pub needs_login: bool,
    pub user: Field,
    pub password: Field,
    pub scan_after: bool,
    pub testing: bool,
    pub tested: Option<String>,
}

impl Default for AddShare {
    fn default() -> AddShare {
        AddShare { label: Field::default(), host: Field::default(), share: Field::default(), subpath: Field::default(), needs_login: false, user: Field::default(), password: Field::password(), scan_after: true, testing: false, tested: None }
    }
}

/// The share as the API wants it (shareFrom): trimmed, the folder only if given, credentials
/// only for a share that needs a login (the password as typed).
pub fn share_input(f: &AddShare) -> serde_json::Value {
    let mut v = serde_json::json!({ "label": f.label.value.trim(), "host": f.host.value.trim(), "share": f.share.value.trim() });
    if !f.subpath.value.trim().is_empty() {
        v["subpath"] = f.subpath.value.trim().into();
    }
    if f.needs_login {
        v["user"] = f.user.value.trim().into();
        v["password"] = f.password.value.clone().into();
    }
    v
}

/// A share's second address, as its row has it.
#[derive(Clone, Debug, Default)]
pub struct Second {
    pub busy: bool,
    pub error: Option<String>,
    pub adding: bool,
    pub draft: Field,
}

/// The drive (api DriveStatus).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Drive {
    pub drive: bool,
    pub disc_ready: bool,
}

/// Storage's own state.
#[derive(Clone, Debug, Default)]
pub struct Storage {
    pub sources: Vec<Source>,
    pub can_add: bool,
    pub error: Option<String>,
    pub scan: Option<Scan>,
    pub asking: bool,
    pub reconnecting: Option<i64>,
    pub password: Field,
    pub adding: bool,
    pub form: AddShare,
    /// One share's second address at a time (ruling: one form open).
    pub second: Second,
    pub second_of: Option<i64>,
    pub drive: Option<Drive>,
    pub poll_at: Option<f64>,
    /// A poll's read is out: the next waits for it (a hung server is not asked again and again).
    pub reading: bool,
}

impl Storage {
    pub fn new() -> Storage {
        Storage { password: Field::password(), ..Default::default() }
    }

    /// The reads made on open and on each poll.
    pub fn load() -> Vec<Effect> {
        vec![
            get(SetTag::Storage, "/api/storage/sources"),
            get(SetTag::Sync, "/api/sync"),
            get(SetTag::Rip, "/api/rip/status"),
        ]
    }

    /// Whether the storage fold shows: with a source, or the means to add one.
    pub fn shows(&self) -> bool {
        !self.sources.is_empty() || self.can_add
    }

    pub fn ripping_shows(&self) -> bool {
        self.drive.as_ref().is_some_and(|d| d.drive)
    }

    /// The reconnect form shows: its share is still listed, an smb share that is not connected.
    fn reconnect_shows(&self) -> bool {
        self.reconnecting.is_some_and(|id| self.sources.iter().any(|s| s.id == id && s.kind == "smb" && s.state != "connected"))
    }

    /// The second-address form shows: its share is still listed, with no second address yet.
    fn second_shows(&self) -> bool {
        self.second.adding && self.second_of.is_some_and(|id| self.sources.iter().any(|s| s.id == id && s.host_alt.is_none()))
    }

    /// The add-a-share form shows.
    fn add_shows(&self) -> bool {
        self.adding && self.can_add
    }

    /// A field is there only while its form is drawn (review B: the keyboard stayed up for a
    /// form that had gone).
    pub fn field(&mut self, f: SetField) -> Option<&mut Field> {
        let (reconnect, second, add) = (self.reconnect_shows(), self.second_shows(), self.add_shows());
        match f {
            SetField::StoragePassword if reconnect => Some(&mut self.password),
            SetField::ShareSecondHost if second => Some(&mut self.second.draft),
            SetField::ShareLabel if add => Some(&mut self.form.label),
            SetField::ShareHost if add => Some(&mut self.form.host),
            SetField::ShareShare if add => Some(&mut self.form.share),
            SetField::ShareSubpath if add => Some(&mut self.form.subpath),
            SetField::ShareUser if add && self.form.needs_login => Some(&mut self.form.user),
            SetField::SharePassword if add && self.form.needs_login => Some(&mut self.form.password),
            _ => None,
        }
    }

    pub fn fields(&self) -> Vec<(SetField, &Field)> {
        let mut v = Vec::new();
        if self.reconnect_shows() {
            v.push((SetField::StoragePassword, &self.password));
        }
        if self.second_shows() {
            v.push((SetField::ShareSecondHost, &self.second.draft));
        }
        if self.add_shows() {
            v.extend([(SetField::ShareLabel, &self.form.label), (SetField::ShareHost, &self.form.host), (SetField::ShareShare, &self.form.share), (SetField::ShareSubpath, &self.form.subpath)]);
            if self.form.needs_login {
                v.extend([(SetField::ShareUser, &self.form.user), (SetField::SharePassword, &self.form.password)]);
            }
        }
        v
    }

    /// A field typed into: a form field edited clears the test's result.
    pub fn edited(&mut self, f: SetField) {
        if matches!(f, SetField::ShareLabel | SetField::ShareHost | SetField::ShareShare | SetField::ShareSubpath | SetField::ShareUser | SetField::SharePassword) {
            self.form.tested = None;
        }
    }

    pub fn tap(&mut self, t: &SetTap) -> Option<Vec<Effect>> {
        Some(match t {
            SetTap::Reconnect(id) => {
                self.reconnecting = Some(*id);
                vec![Effect::Focus(FieldId::Settings(SetField::StoragePassword))]
            }
            SetTap::ReconnectGo(id) => vec![send(SetTag::Reconnect, "POST", &format!("/api/storage/sources/{id}/reconnect"), Some(serde_json::json!({ "password": self.password.value })))],
            SetTap::Rescan => {
                self.asking = true;
                self.error = None;
                vec![send(SetTag::Rescan, "POST", "/api/sync/scan", None)]
            }
            SetTap::ShareOpen => {
                self.adding = true;
                Vec::new()
            }
            SetTap::ShareCancel => {
                // the values stay; only the test's word goes
                self.adding = false;
                self.form.tested = None;
                Vec::new()
            }
            SetTap::NeedsLogin => {
                self.form.needs_login = !self.form.needs_login;
                self.form.tested = None;
                Vec::new()
            }
            SetTap::ScanAfter => {
                self.form.scan_after = !self.form.scan_after;
                Vec::new()
            }
            SetTap::ShareTest => {
                self.form.testing = true;
                self.error = None;
                vec![send(SetTag::ShareTest, "POST", "/api/storage/test", Some(share_input(&self.form)))]
            }
            SetTap::ShareAdd => {
                self.error = None;
                vec![send(SetTag::ShareAdd { scan: self.form.scan_after }, "POST", "/api/storage/sources", Some(share_input(&self.form)))]
            }
            SetTap::SecondOpen(id) => {
                self.second = Second { adding: true, ..Default::default() };
                self.second_of = Some(*id);
                vec![Effect::Focus(FieldId::Settings(SetField::ShareSecondHost))]
            }
            SetTap::SecondCancel => {
                self.second.adding = false;
                self.second.draft = Field::default();
                Vec::new()
            }
            SetTap::SecondSave(id) => {
                self.second.busy = true;
                self.second.error = None;
                vec![send(SetTag::SecondSave(*id), "POST", &format!("/api/storage/sources/{id}/second-address"), Some(serde_json::json!({ "host": self.second.draft.value.trim() })))]
            }
            SetTap::SecondRemove(id) => {
                self.second_of = Some(*id);
                self.second.busy = true;
                self.second.error = None;
                vec![send(SetTag::SecondRemove(*id), "POST", &format!("/api/storage/sources/{id}/second-address"), Some(serde_json::json!({ "host": null })))]
            }
            SetTap::UseAddress { id, second } => {
                let s = self.sources.iter().find(|s| s.id == *id)?;
                // the one in use already, or one switching: nothing
                if s.prefer_alt == *second || self.second.busy {
                    return Some(Vec::new());
                }
                self.second_of = Some(*id);
                self.second.busy = true;
                self.second.error = None;
                vec![send(SetTag::UseAddress { id: *id, second: *second }, "POST", &format!("/api/storage/sources/{id}/use"), Some(serde_json::json!({ "second": second })))]
            }
            _ => return None,
        })
    }

    pub fn answer(&mut self, tag: &SetTag, result: Result<serde_json::Value, Refusal>) -> Option<Vec<Effect>> {
        Some(match (tag, result) {
            (SetTag::Storage, Ok(v)) => {
                self.reading = false;
                self.sources = v["sources"].as_array().map(|a| a.iter().filter_map(Source::from).collect()).unwrap_or_default();
                self.can_add = v["canAddShares"].as_bool().unwrap_or(false);
                Vec::new()
            }
            (SetTag::Storage, Err(_)) => {
                self.reading = false;
                self.error = Some("Could not read storage".into());
                Vec::new()
            }
            (SetTag::Sync, Ok(v)) => {
                self.scan = Some(Scan { scanning: v["scan"]["scanning"].as_bool().unwrap_or(false), count: v["scan"]["count"].as_u64() });
                Vec::new()
            }
            (SetTag::Sync, Err(_)) => {
                self.scan = None;
                Vec::new()
            }
            (SetTag::Rip, Ok(v)) => {
                self.drive = Some(Drive { drive: v["drive"].as_bool().unwrap_or(false), disc_ready: v["disc"].as_str() == Some("ready") });
                Vec::new()
            }
            (SetTag::Rip, Err(_)) => {
                self.drive = None;
                Vec::new()
            }
            (SetTag::Reconnect, r) => {
                if let Ok(v) = &r {
                    if v["ok"].as_bool() != Some(true) {
                        self.error = Some(v["error"].as_str().unwrap_or("Could not reconnect").into());
                    }
                }
                self.password = Field::password();
                self.reconnecting = None;
                if r.is_ok() {
                    Storage::load()
                } else {
                    Vec::new()
                }
            }
            (SetTag::Rescan, r) => {
                if r.is_err() {
                    self.error = Some("Could not ask the music index to rescan".into());
                }
                self.asking = false;
                Storage::load()
            }
            (SetTag::ShareScan, _) => Storage::load(),
            (SetTag::ShareTest, r) => {
                self.form.testing = false;
                self.form.tested = Some(match r {
                    Ok(v) if v["ok"].as_bool() == Some(true) => "Reached it.".into(),
                    Ok(v) => v["error"].as_str().unwrap_or("Could not reach it.").into(),
                    Err(e) if e.status.is_some_and(|s| s >= 500) => "Shelf could not ask its mount service. This is a fault here, not with the share.".into(),
                    Err(_) => "Could not reach it.".into(),
                });
                Vec::new()
            }
            (SetTag::ShareAdd { scan }, r) => {
                let mut fx = Vec::new();
                match r {
                    Ok(v) => {
                        let mounted = v["mounted"].as_bool() == Some(true);
                        if !mounted {
                            self.error = Some(v["error"].as_str().unwrap_or("Saved, but could not mount it yet").into());
                        }
                        if mounted && *scan {
                            // its own tag: a failure here says nothing (Storage.tsx catches it)
                            fx.push(send(SetTag::ShareScan, "POST", "/api/sync/scan", None));
                        }
                        self.adding = false;
                        self.form = AddShare::default();
                    }
                    Err(_) => self.error = Some("Could not add that share".into()),
                }
                fx.extend(Storage::load());
                fx
            }
            (SetTag::SecondSave(_), r) => {
                self.second.busy = false;
                match r {
                    Ok(_) => {
                        self.second.adding = false;
                        self.second.draft = Field::default();
                    }
                    Err(_) => self.second.error = Some("That didn't work. Try again.".into()),
                }
                Storage::load()
            }
            (SetTag::SecondRemove(_), r) => {
                self.second.busy = false;
                if r.is_err() {
                    self.second.error = Some("That didn't work. Try again.".into());
                }
                Storage::load()
            }
            (SetTag::UseAddress { id, second }, r) => {
                self.second.busy = false;
                match r {
                    Ok(v) if v["ok"].as_bool() != Some(true) => {
                        let s = self.sources.iter().find(|s| s.id == *id);
                        let host = |alt: bool| s.and_then(|s| if alt { s.host_alt.clone() } else { s.host.clone() }).unwrap_or_default();
                        self.second.error = Some(format!(
                            "Couldn't reach the NAS by {} ({}). Still using {}.",
                            address_name(&host(*second)),
                            v["error"].as_str().unwrap_or("no answer"),
                            address_name(&host(v["onAlt"].as_bool().unwrap_or(false)))
                        ));
                    }
                    Ok(_) => {}
                    Err(_) => self.second.error = Some("That didn't work. Try again.".into()),
                }
                Storage::load()
            }
            _ => return None,
        })
    }

    /// The storage fold's body.
    pub fn items(&self) -> Vec<Item> {
        let mut v = vec![Item::Begin { testid: "storage", key: String::new(), state: Vec::new() }, set(SetItem::Para { text: NOTE.into(), testid: None, look: ParaLook::Note })];
        for s in &self.sources {
            let mut btns = Vec::new();
            let smb = s.kind == "smb";
            if smb && s.state != "connected" && self.reconnecting != Some(s.id) {
                btns.push(Act::new("Reconnect…", Some("storage-reconnect"), SetTap::Reconnect(s.id)).key(s.id.to_string()));
            }
            // a share's row holds its password form and addresses (.storage-row wraps): its first
            // line only as tall as its words, one hairline under it all (side by side)
            if smb {
                v.push(Item::Begin { testid: "storage-source", key: s.id.to_string(), state: Vec::new() });
            }
            let lead = if s.state == "reconnecting" { Lead::Pulse(s.dot()) } else { Lead::Dot(s.dot()) };
            v.push(set(SetItem::Line { testid: (!smb).then_some("storage-source"), key: s.id.to_string(), lead, title: s.label.clone(), sub: None, now: None, score: Some((s.words(), Some("storage-state"))), btns, merge: if smb { Merge::Holds } else { Merge::No } }));
            if smb && s.state != "connected" && self.reconnecting == Some(s.id) {
                v.push(set(SetItem::Indent(28.0)));
                v.push(set(SetItem::Form { id: FieldId::Settings(SetField::StoragePassword), placeholder: "Password", testid: "storage-password", btns: vec![Act::new("Reconnect", Some("storage-reconnect-go"), SetTap::ReconnectGo(s.id)).look(ActLook::RowBold)], pad: [20.0, 20.0], note: None }));
                v.push(set(SetItem::Indent(-28.0)));
            }
            if smb {
                v.push(set(SetItem::Indent(28.0)));
                v.extend(self.address_items(s));
                v.push(set(SetItem::Indent(-28.0)));
                v.push(set(SetItem::Rule));
                v.push(Item::End);
            }
        }
        let busy_scan = self.asking || self.scan.as_ref().is_some_and(|s| s.scanning);
        v.push(set(SetItem::Acts { btns: vec![Act::new(&scan_label(self.asking, self.scan.as_ref()), Some("storage-scan"), SetTap::Rescan).look(ActLook::Share).disabled(busy_scan)], top: 18.0, bottom: 18.0 }));
        if self.can_add {
            if self.adding {
                v.extend(self.form_items());
            } else {
                v.push(set(SetItem::Acts { btns: vec![Act::new("Add a share…", Some("share-add-open"), SetTap::ShareOpen).look(ActLook::Native)], top: 0.0, bottom: 0.0 }));
            }
        }
        if let Some(e) = &self.error {
            v.push(set(SetItem::Para { text: e.clone(), testid: None, look: ParaLook::Error }));
        }
        v.push(Item::End);
        v
    }

    /// A share's addresses (ShareAddress.tsx).
    fn address_items(&self, s: &Source) -> Vec<Item> {
        let mine = self.second_of == Some(s.id) || self.second_of.is_none();
        let st = if mine { self.second.clone() } else { Second::default() };
        let mut v = Vec::new();
        let Some(alt) = s.host_alt.clone() else {
            if st.adding && self.second_of == Some(s.id) {
                v.push(Item::Begin { testid: "share-second-form", key: s.id.to_string(), state: Vec::new() });
                v.push(set(SetItem::Form {
                    id: FieldId::Settings(SetField::ShareSecondHost),
                    placeholder: "Second address, e.g. 100.64.0.10",
                    testid: "share-second-host",
                    btns: vec![
                        Act::new("Save", Some("share-second-save"), SetTap::SecondSave(s.id)).look(ActLook::RowBold).disabled(st.busy || st.draft.value.trim().is_empty()),
                        Act::new("Cancel", None, SetTap::SecondCancel).look(ActLook::RowBold),
                    ],
                    // .storage-row's padding 0 0 16; its error in the row, after the buttons
                    pad: [0.0, 16.0],
                    note: st.error.clone(),
                }));
                v.push(Item::End);
            } else {
                v.push(set(SetItem::Acts { btns: vec![Act::new("Add a second address…", Some("share-second-add"), SetTap::SecondOpen(s.id))], top: 0.0, bottom: 16.0 }));
            }
            return v;
        };
        let first = s.host.clone().unwrap_or_default();
        let card = |second: bool, host: &str| Card { name: address_name(host).into(), desc: host.into(), testid: if second { "share-use-second" } else { "share-use-first" }, active: s.prefer_alt == second, tap: SetTap::UseAddress { id: s.id, second }, extra: CardExtra::None, disabled: st.busy };
        v.push(Item::Begin { testid: "share-address", key: s.id.to_string(), state: Vec::new() });
        v.push(set(SetItem::RowCards(vec![card(false, &first), card(true, &alt)])));
        let name = |alt_side: bool| address_name(if alt_side { &alt } else { &first });
        let note = if st.busy {
            "Switching…".to_string()
        } else if let Some(e) = &st.error {
            e.clone()
        } else if s.on_alt != s.prefer_alt {
            format!("Using {} for now: {} isn't answering. Shelf moves back by itself when it does.", name(s.on_alt), name(s.prefer_alt))
        } else {
            "If this one stops answering, Shelf switches to the other by itself.".into()
        };
        v.push(set(SetItem::Para { text: note, testid: Some("share-address-note"), look: ParaLook::Note }));
        v.push(set(SetItem::Acts { btns: vec![Act::new("Remove the second address", Some("share-second-remove"), SetTap::SecondRemove(s.id)).disabled(st.busy)], top: 0.0, bottom: 16.0 }));
        v.push(Item::End);
        v
    }

    /// The add-a-share form.
    fn form_items(&self) -> Vec<Item> {
        let f = &self.form;
        let mut v = vec![
            // the cap held round the section, so its box is 640 too (review C)
            set(SetItem::Cap(Some(640.0))),
            Item::Begin { testid: "share-form", key: String::new(), state: Vec::new() },
            set(SetItem::Gap(18.0)),
            set(SetItem::Heading("Add a share".into())),
            set(SetItem::Para { text: FORM_NOTE.into(), testid: None, look: ParaLook::Note }),
        ];
        for (id, ph, t) in [
            (SetField::ShareLabel, "Name it something you will recognise", "share-label"),
            (SetField::ShareHost, "NAS hostname or address", "share-host"),
            (SetField::ShareShare, "Share name", "share-share"),
            (SetField::ShareSubpath, "Folder inside the share (optional)", "share-subpath"),
        ] {
            v.push(set(SetItem::Input { id: FieldId::Settings(id), placeholder: ph, testid: t }));
        }
        v.push(set(SetItem::Check { testid: "share-needs-login", label: "This share needs a username and password".into(), on: f.needs_login, tap: SetTap::NeedsLogin }));
        if f.needs_login {
            v.push(set(SetItem::Input { id: FieldId::Settings(SetField::ShareUser), placeholder: "Username", testid: "share-user" }));
            v.push(set(SetItem::Input { id: FieldId::Settings(SetField::SharePassword), placeholder: "Password", testid: "share-password" }));
            v.push(set(SetItem::Para { text: HINT.into(), testid: Some("share-readonly-hint"), look: ParaLook::HintBold }));
        }
        v.push(set(SetItem::Check { testid: "share-scan-after", label: "Look for music on it once it is connected".into(), on: f.scan_after, tap: SetTap::ScanAfter }));
        let empty = f.label.value.is_empty() || f.host.value.is_empty() || f.share.value.is_empty();
        v.push(set(SetItem::Acts {
            btns: vec![
                Act::new(if f.testing { "Testing…" } else { "Test" }, Some("share-test"), SetTap::ShareTest).look(ActLook::Share).disabled(f.testing),
                Act::new("Add", Some("share-save"), SetTap::ShareAdd).look(ActLook::White).disabled(empty),
                Act::new("Cancel", Some("share-cancel"), SetTap::ShareCancel).look(ActLook::Share),
            ],
            top: 0.0,
            bottom: 0.0,
        }));
        if let Some(t) = &f.tested {
            v.push(set(SetItem::Para { text: t.clone(), testid: Some("share-tested"), look: ParaLook::Tested }));
        }
        v.push(Item::End);
        v.push(set(SetItem::Cap(None)));
        v
    }

    /// The Compact disc fold's body.
    pub fn rip_items(&self) -> Vec<Item> {
        let Some(d) = &self.drive else { return Vec::new() };
        let mut v = vec![Item::Begin { testid: "ripping", key: String::new(), state: Vec::new() }];
        if d.disc_ready {
            v.push(set(SetItem::Para { text: "A disc is loaded.".into(), testid: Some("rip-disc"), look: ParaLook::Disc }));
            // both off until ripping works (Ripping.tsx: disabled)
            v.push(set(SetItem::GrowCards(vec![
                Card { name: "Play it".into(), desc: "Play the disc now. Nothing is added to the collection.".into(), testid: "rip-play", active: false, tap: SetTap::Inert, extra: CardExtra::None, disabled: true },
                Card { name: "Rip it".into(), desc: "Copy to the library as FLAC. You will name it before it is published.".into(), testid: "rip-start", active: false, tap: SetTap::Inert, extra: CardExtra::None, disabled: true },
            ])));
            v.push(set(SetItem::Gap(12.0)));
            v.push(set(SetItem::Para { text: "Ripping is not finished yet — the drive on the bench browns out on spin-up. The controls appear here once it stays attached.".into(), testid: None, look: ParaLook::Small }));
        } else {
            v.push(set(SetItem::Para { text: "The drive is empty. Put a disc in to play or rip it.".into(), testid: Some("rip-empty"), look: ParaLook::Disc }));
        }
        v.push(set(SetItem::Gap(28.0)));
        v.push(Item::End);
        v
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

    fn src(v: serde_json::Value) -> Source {
        Source::from(&v).unwrap()
    }

    #[test]
    fn a_source_s_state_reads_as_the_web_s_words() {
        assert_eq!(src(serde_json::json!({ "id": 1, "kind": "local", "label": "Music", "state": "connected" })).words(), "Connected");
        let nas = src(serde_json::json!({ "id": 2, "kind": "smb", "label": "NAS", "state": "degraded", "host": "nas.local", "share": "music", "lastError": "timed out" }));
        assert_eq!(nas.words(), "Not answering · nas.local/music · timed out");
        let alt = src(serde_json::json!({ "id": 2, "kind": "smb", "label": "NAS", "state": "connected", "host": "nas.local", "hostInUse": "100.90.1.2", "share": "music", "lastError": "old" }));
        assert_eq!(alt.words(), "Connected · 100.90.1.2/music", "the address in use; no error once connected");
        assert_eq!(src(serde_json::json!({ "id": 3, "state": "reconnecting" })).words(), "Trying to reconnect");
        assert_eq!(src(serde_json::json!({ "id": 3, "state": "offline" })).words(), "Offline");
    }

    #[test]
    fn scan_label_counts_songs_in_en_gb() {
        // scanLabel.test.ts
        assert_eq!(scan_label(false, None), "Scan for music");
        assert_eq!(scan_label(true, None), "Starting scan…");
        assert_eq!(scan_label(false, Some(&Scan { scanning: true, count: None })), "Scanning…");
        assert_eq!(scan_label(true, Some(&Scan { scanning: true, count: Some(12345) })), "Scanning… 12,345 songs so far");
        assert_eq!(scan_label(false, Some(&Scan { scanning: true, count: Some(999) })), "Scanning… 999 songs so far");
        assert_eq!(scan_label(false, Some(&Scan { scanning: true, count: Some(1_234_567) })), "Scanning… 1,234,567 songs so far");
        assert_eq!(scan_label(false, Some(&Scan { scanning: false, count: Some(5) })), "Scan for music");
    }

    #[test]
    fn address_name_knows_tailscale_from_home() {
        // addressName.test.ts
        assert_eq!(address_name("nas.tail1234.ts.net"), "Tailscale");
        assert_eq!(address_name(" NAS.TAIL.TS.NET "), "Tailscale");
        assert_eq!(address_name("100.64.0.1"), "Tailscale");
        assert_eq!(address_name("100.127.255.255"), "Tailscale");
        assert_eq!(address_name("100.63.0.1"), "Home network");
        assert_eq!(address_name("100.128.0.1"), "Home network");
        assert_eq!(address_name("192.168.1.10"), "Home network");
        assert_eq!(address_name("nas.local"), "Home network");
    }

    #[test]
    fn share_input_leaves_out_credentials_for_a_guest_share() {
        let mut f = AddShare::default();
        f.label.insert(" Music ");
        f.host.insert("nas.local ");
        f.share.insert("music");
        f.user.insert("pi");
        f.password.insert(" s3cret ");
        assert_eq!(share_input(&f), serde_json::json!({ "label": "Music", "host": "nas.local", "share": "music" }));
        f.needs_login = true;
        f.subpath.insert(" albums ");
        assert_eq!(share_input(&f), serde_json::json!({ "label": "Music", "host": "nas.local", "share": "music", "subpath": "albums", "user": "pi", "password": " s3cret " }));
        assert!(f.password.password, "typed as dots");
    }
}
