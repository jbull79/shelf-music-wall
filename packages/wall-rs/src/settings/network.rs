//! Settings > Network (spec 2026-10-27-network-settings-design.md): the connection now, the Wi-Fi
//! switch and search, joining with the wall's own keyboard, forgetting, holding Wi-Fi off while
//! the cable is in, and Tailscale on, off, sign in (a QR of its link) and sign out. Built from the
//! settings kit as the Bluetooth fold is; the phone remote has the same controls.

use super::kit::{Act, ActLook, BtRow, Ctl, ParaLook, SetItem};
use super::{SetField, SetTag, SetTap};
use crate::field::Field;
use crate::panels::kit::Item;
use crate::panels::{Effect, FieldId, Tag};
use crate::server::http::Refusal;

pub const UNAVAILABLE: &str = "Not available on this machine";
pub const HELD: &str = "Off while the cable is connected";
pub const HOLD_LABEL: &str = "Turn Wi-Fi off while the cable is connected";
pub const NO_ANSWER: &str = "The network didn't answer — try again";
/// What turning Tailscale off, or signing out, also stops (spec goal 7).
pub const TS_WARN: &str = "This also stops reaching Shelf over Tailscale, and the NAS at its Tailscale address.";
pub const SIGN_IN_NOTE: &str = "Scan this with a phone to sign in. This updates by itself once you have.";
/// How often the fold reads the network while open, and while a search or sign-in is under way.
pub const POLL_MS: f64 = 5000.0;
pub const FAST_MS: f64 = 1500.0;
/// The most networks shown (the server sends at most as many, strongest first): the names come from
/// whoever broadcasts nearby, so nothing about them may grow without bound.
pub const MAX_NETWORKS: usize = 30;
/// How long an armed Forget, Tailscale off or Sign out waits for its second tap.
pub const ARMED_MS: f64 = 4000.0;

/// A Tailscale action.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TsAct {
    Up,
    Down,
    Login,
    Logout,
}

impl TsAct {
    fn word(self) -> &'static str {
        match self {
            TsAct::Up => "up",
            TsAct::Down => "down",
            TsAct::Login => "login",
            TsAct::Logout => "logout",
        }
    }
}

/// A Wi-Fi network in range (api WifiNetwork).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct WifiNet {
    pub ssid: String,
    pub bars: u8,
    pub secure: bool,
    pub connected: bool,
    pub saved: bool,
}

/// What `GET /api/network` says.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct NetStatus {
    pub available: bool,
    pub error: Option<String>,
    /// NetworkManager answered.
    pub nm: bool,
    pub cable_present: bool,
    pub cable: bool,
    pub cable_address: Option<String>,
    pub wifi_present: bool,
    pub wifi_on: bool,
    pub held: bool,
    pub ssid: Option<String>,
    pub signal: Option<u8>,
    pub wifi_address: Option<String>,
    pub off_when_cabled: bool,
    pub scanning: bool,
    pub networks: Vec<WifiNet>,
    /// "on", "off", "signed-out", "starting" or "unavailable".
    pub ts: String,
    pub tailnet: Option<String>,
    pub ts_address: Option<String>,
    pub login_url: Option<String>,
}

impl NetStatus {
    pub fn from(v: &serde_json::Value) -> NetStatus {
        let s = |x: &serde_json::Value| x.as_str().map(str::to_string);
        let b = |x: &serde_json::Value| x.as_bool().unwrap_or(false);
        NetStatus {
            available: b(&v["available"]),
            error: s(&v["error"]),
            nm: b(&v["nm"]),
            cable_present: b(&v["wired"]["present"]),
            cable: b(&v["wired"]["connected"]),
            cable_address: s(&v["wired"]["address"]),
            wifi_present: b(&v["wifi"]["present"]),
            wifi_on: b(&v["wifi"]["enabled"]),
            held: b(&v["wifi"]["held"]),
            ssid: s(&v["wifi"]["ssid"]),
            signal: v["wifi"]["signal"].as_u64().map(|x| x.min(100) as u8),
            wifi_address: s(&v["wifi"]["address"]),
            off_when_cabled: b(&v["offWhenCabled"]),
            scanning: b(&v["scanning"]),
            networks: v["networks"]
                .as_array()
                .map(|a| a.iter().take(MAX_NETWORKS).filter_map(|n| Some(WifiNet { ssid: n["ssid"].as_str()?.into(), bars: n["bars"].as_u64().unwrap_or(0).min(4) as u8, secure: b(&n["secure"]), connected: b(&n["connected"]), saved: b(&n["saved"]) })).collect())
                .unwrap_or_default(),
            ts: s(&v["tailscale"]["state"]).unwrap_or_else(|| "unavailable".into()),
            tailnet: s(&v["tailscale"]["tailnet"]),
            ts_address: s(&v["tailscale"]["address"]),
            login_url: s(&v["tailscale"]["loginUrl"]),
        }
    }
}

/// Bars as the wall draws them: filled ones, then low ones for the rest ("▂▄▁▁" is two of four).
pub fn bars_text(bars: u8) -> String {
    ["▂", "▄", "▆", "█"].iter().enumerate().map(|(i, b)| if (i as u8) < bars { *b } else { "▁" }).collect()
}

/// Signal (0-100) as bars, as the helper counts them.
pub fn bars_of(signal: u8) -> u8 {
    match signal {
        75.. => 4,
        50.. => 3,
        30.. => 2,
        10.. => 1,
        _ => 0,
    }
}

/// A refused action's words: a 409's or 503's own, else "try again".
pub fn failure_words(r: &Refusal) -> String {
    match (r.status, &r.reason) {
        (Some(409 | 503), Some(w)) => w.clone(),
        _ => NO_ANSWER.into(),
    }
}

/// What is armed: a Forget, or Tailscale off / Sign out.
#[derive(Clone, Debug, PartialEq)]
enum Armed {
    Forget(String),
    Ts(TsAct),
}

impl Armed {
    fn tap(&self) -> SetTap {
        match self {
            Armed::Forget(s) => SetTap::NetForget(s.clone()),
            Armed::Ts(a) => SetTap::NetTs(*a),
        }
    }
}

fn get() -> Effect {
    Effect::Get { tag: Tag::Settings(SetTag::Net), path: "/api/network".into() }
}

fn post(tag: SetTag, path: &str, body: serde_json::Value) -> Effect {
    Effect::Send { tag: Tag::Settings(tag), method: "POST", path: path.into(), body: Some(body) }
}

/// Settings > Network, while its fold is open.
#[derive(Clone, Debug, Default)]
pub struct Network {
    /// None: "Looking…".
    status: Option<NetStatus>,
    /// What is in flight (a network's name, or the action): every button waits.
    busy: Option<String>,
    error: Option<String>,
    /// The network whose password field is open.
    picked: Option<String>,
    password: Field,
    armed: Option<(Armed, f64)>,
    /// The sign-in link the login answered with, until the status carries one or signs in.
    login_url: Option<String>,
    pub poll_at: Option<f64>,
    /// A read is out: the next waits for it.
    reading: bool,
}

impl Network {
    /// As the fold opens: read at once.
    pub fn new() -> Network {
        Network { poll_at: Some(f64::MIN), password: Field::password(), ..Default::default() }
    }

    /// The password field, while a network's is open.
    pub fn field(&mut self) -> Option<&mut Field> {
        self.picked.as_ref()?;
        Some(&mut self.password)
    }

    pub fn shown_field(&self) -> Option<&Field> {
        self.picked.as_ref().map(|_| &self.password)
    }

    fn fast(&self) -> bool {
        self.status.as_ref().is_some_and(|s| s.scanning || (s.ts == "signed-out" && self.url().is_some()))
    }

    /// The sign-in link to show: the status's, else the one the login answered with.
    fn url(&self) -> Option<&str> {
        let s = self.status.as_ref()?;
        if s.ts != "signed-out" {
            return None;
        }
        s.login_url.as_deref().or(self.login_url.as_deref())
    }

    fn hurry(&mut self, now: f64) {
        if self.fast() {
            let at = now + FAST_MS;
            self.poll_at = Some(self.poll_at.map_or(at, |t| t.min(at)));
        }
    }

    fn act(&mut self, what: &str, tag: SetTag, path: &str, body: serde_json::Value) -> Vec<Effect> {
        self.busy = Some(what.into());
        self.error = None;
        vec![post(tag, path, body)]
    }

    fn net(&self, ssid: &str) -> Option<&WifiNet> {
        self.status.as_ref()?.networks.iter().find(|n| n.ssid == ssid)
    }

    /// A press landing on `hit`: anything but the armed button stands it down; whether it did.
    pub fn touch(&mut self, hit: Option<&SetTap>) -> bool {
        if let Some((a, _)) = &self.armed {
            if hit != Some(&a.tap()) {
                self.armed = None;
                return true;
            }
        }
        false
    }

    /// The first tap arms, the second (within 4 s) goes.
    fn arm_or(&mut self, a: Armed, now: f64) -> bool {
        if self.armed.as_ref().is_some_and(|(x, _)| *x == a) {
            self.armed = None;
            return true;
        }
        self.armed = Some((a, now + ARMED_MS));
        false
    }

    pub fn tap(&mut self, t: &SetTap, now: f64) -> Option<Vec<Effect>> {
        let idle = self.busy.is_none();
        let s = self.status.clone().unwrap_or_default();
        Some(match t {
            // held off for the cable: the switch shows off and does nothing
            SetTap::NetWifi(on) if idle && !s.held && *on != s.wifi_on => self.act("wifi", SetTag::NetAct, "/api/network/wifi", serde_json::json!({ "on": on })),
            SetTap::NetHold(on) if idle && *on != s.off_when_cabled => self.act("hold", SetTag::NetAct, "/api/network/off-when-cabled", serde_json::json!({ "on": on })),
            SetTap::NetScan if idle && !s.scanning => {
                let fx = self.act("scan", SetTag::NetAct, "/api/network/scan", serde_json::json!({}));
                self.poll_at = Some(now + FAST_MS);
                fx
            }
            SetTap::NetPick(ssid) if idle => {
                let n = self.net(ssid).cloned().unwrap_or_default();
                if n.secure && !n.saved {
                    // its password, typed on the wall's keyboard
                    self.picked = Some(ssid.clone());
                    self.password = Field::password();
                    self.error = None;
                    vec![Effect::Focus(FieldId::Settings(SetField::WifiPassword))]
                } else {
                    self.picked = None;
                    self.act(ssid, SetTag::NetJoin, "/api/network/join", serde_json::json!({ "ssid": ssid }))
                }
            }
            SetTap::NetJoin if idle => {
                let Some(ssid) = self.picked.clone() else { return Some(Vec::new()) };
                if self.password.value.is_empty() {
                    return Some(Vec::new());
                }
                let body = serde_json::json!({ "ssid": ssid, "password": self.password.value });
                self.act(&ssid, SetTag::NetJoin, "/api/network/join", body)
            }
            SetTap::NetCancel => {
                self.picked = None;
                self.password = Field::password();
                Vec::new()
            }
            SetTap::NetForget(ssid) if idle => {
                if self.arm_or(Armed::Forget(ssid.clone()), now) {
                    self.act(ssid, SetTag::NetAct, "/api/network/forget", serde_json::json!({ "ssid": ssid }))
                } else {
                    Vec::new()
                }
            }
            SetTap::NetTs(a) if idle => {
                // off and sign out are confirmed: they also stop the way in over Tailscale
                if matches!(a, TsAct::Down | TsAct::Logout) && !self.arm_or(Armed::Ts(*a), now) {
                    return Some(Vec::new());
                }
                if *a == TsAct::Login {
                    self.login_url = None;
                }
                let tag = if *a == TsAct::Login { SetTag::NetLogin } else { SetTag::NetAct };
                self.act(a.word(), tag, "/api/network/tailscale", serde_json::json!({ "action": a.word() }))
            }
            SetTap::NetWifi(_) | SetTap::NetHold(_) | SetTap::NetScan | SetTap::NetPick(_) | SetTap::NetJoin | SetTap::NetForget(_) | SetTap::NetTs(_) => Vec::new(),
            _ => return None,
        })
    }

    pub fn answer(&mut self, tag: &SetTag, r: Result<serde_json::Value, Refusal>, now: f64) -> Option<Vec<Effect>> {
        Some(match tag {
            SetTag::Net => {
                self.reading = false;
                match r {
                    Ok(v) => {
                        let s = NetStatus::from(&v);
                        // signed in (or no longer asking): the link has done its job
                        if s.ts != "signed-out" {
                            self.login_url = None;
                        }
                        // the network whose password is open went out of range, or was joined elsewhere
                        if let Some(p) = &self.picked {
                            if !s.networks.iter().any(|n| &n.ssid == p && !n.connected) && self.busy.is_none() {
                                self.picked = None;
                            }
                        }
                        self.status = Some(s);
                        self.hurry(now);
                    }
                    // only the first read failing means unavailable
                    Err(_) => {
                        if self.status.is_none() {
                            self.status = Some(NetStatus::default());
                        }
                    }
                }
                Vec::new()
            }
            SetTag::NetAct | SetTag::NetLogin => {
                match &r {
                    Err(e) => self.error = Some(failure_words(e)),
                    Ok(v) if *tag == SetTag::NetLogin => self.login_url = v["url"].as_str().map(str::to_string),
                    Ok(_) => {}
                }
                self.busy = None;
                vec![get()]
            }
            SetTag::NetJoin => {
                match &r {
                    Ok(_) => {
                        self.picked = None;
                        self.password = Field::password();
                    }
                    // a wrong password keeps its field, and what was typed, to try again
                    Err(e) => self.error = Some(failure_words(e)),
                }
                self.busy = None;
                vec![get()]
            }
            _ => return None,
        })
    }

    pub fn next_poll(&self) -> Option<f64> {
        [self.poll_at, self.armed.as_ref().map(|a| a.1)].into_iter().flatten().reduce(f64::min)
    }

    pub fn poll(&mut self, now: f64) -> Vec<Effect> {
        if self.armed.as_ref().is_some_and(|a| a.1 <= now) {
            self.armed = None;
        }
        if self.poll_at.is_some_and(|t| t <= now) {
            self.poll_at = Some(now + if self.fast() { FAST_MS } else { POLL_MS });
            if !self.reading {
                self.reading = true;
                return vec![get()];
            }
        }
        Vec::new()
    }

    fn is_armed(&self, a: &Armed) -> bool {
        self.armed.as_ref().is_some_and(|(x, _)| x == a)
    }

    /// A network's row; `i` its place in the list. Its test ids come from that place, never its
    /// name: test ids are leaked for the life of the wall, and the names are whatever is broadcast.
    fn row(&self, i: usize, n: &WifiNet) -> BtRow {
        let off = self.busy.is_some();
        let joining = self.busy.as_deref() == Some(n.ssid.as_str());
        let mut state = format!(" · {}", bars_text(n.bars));
        if n.secure {
            state.push_str(" · 🔒");
        }
        if n.connected {
            state.push_str(" · Connected");
        } else if n.saved {
            state.push_str(" · Saved");
        }
        let id = |what: &str| super::leak(format!("net-{what}-{i}"));
        let mut btns = Vec::new();
        if !n.connected {
            btns.push(Act::new(if joining { "Joining…" } else { "Join" }, Some(id("join")), SetTap::NetPick(n.ssid.clone())).look(ActLook::Bt).disabled(off).key(n.ssid.clone()));
        }
        if n.saved {
            let armed = self.is_armed(&Armed::Forget(n.ssid.clone()));
            btns.push(Act::new(if armed { "Forget — sure?" } else { "Forget" }, Some(id("forget")), SetTap::NetForget(n.ssid.clone())).look(if armed { ActLook::BtArmed } else { ActLook::Bt }).disabled(off).key(n.ssid.clone()));
        }
        BtRow { testid: id("row"), key: n.ssid.clone(), name: n.ssid.clone(), state: Some(state), btns, codecs: None }
    }

    /// A Row of two pills, On and Off, `on` lit; inert ones do nothing.
    fn switch(label: &str, testid: &'static str, hint: Option<String>, on: bool, tap: fn(bool) -> SetTap, inert: bool) -> Item {
        let pill = |v: bool, word: &str| Ctl::Pill { label: word.into(), testid: Some(super::leak(format!("{testid}-{}", if v { "on" } else { "off" }))), active: on == v, tap: if inert { SetTap::Inert } else { tap(v) } };
        Item::Set(SetItem::Row { testid: Some(testid), label: label.into(), hint, ctls: vec![pill(true, "On"), pill(false, "Off")] })
    }

    pub fn items(&self) -> Vec<Item> {
        let plain = |t: String, testid: Option<&'static str>| Item::Set(SetItem::Para { text: t, testid, look: ParaLook::Plain });
        let Some(s) = &self.status else { return vec![plain("Looking…".into(), None)] };
        if !s.available {
            return vec![plain(s.error.clone().unwrap_or_else(|| UNAVAILABLE.into()), Some("net-unavailable"))];
        }
        let mut v = vec![Item::Set(SetItem::Sub { text: "Connection".into(), first: true })];
        // the connection now
        if !s.nm {
            v.push(plain(format!("Wi-Fi: {UNAVAILABLE}"), Some("net-wifi-now")));
        } else {
            if s.cable_present {
                let line = match (&s.cable, &s.cable_address) {
                    (true, Some(a)) => format!("Cable: connected · {a}"),
                    (true, None) => "Cable: connected".into(),
                    _ => "Cable: not connected".into(),
                };
                v.push(plain(line, Some("net-cable")));
            }
            if s.wifi_present {
                let line = match (&s.ssid, s.wifi_on) {
                    (Some(n), _) => {
                        let mut l = format!("Wi-Fi: {n}");
                        if let Some(sig) = s.signal {
                            l.push_str(&format!(" · {}", bars_text(bars_of(sig))));
                        }
                        if let Some(a) = &s.wifi_address {
                            l.push_str(&format!(" · {a}"));
                        }
                        l
                    }
                    (None, true) => "Wi-Fi: not connected".into(),
                    (None, false) => "Wi-Fi: off".into(),
                };
                v.push(plain(line, Some("net-wifi-now")));
            }
        }
        // Wi-Fi
        if s.nm && s.wifi_present {
            v.push(Item::Set(SetItem::Sub { text: "Wi-Fi".into(), first: false }));
            let off = self.busy.is_some();
            v.push(Network::switch("Wi-Fi", "net-wifi", s.held.then(|| HELD.into()), s.wifi_on && !s.held, SetTap::NetWifi, s.held || off));
            v.push(Network::switch(HOLD_LABEL, "net-hold", None, s.off_when_cabled, SetTap::NetHold, off));
            if s.held {
                v.push(plain(HELD.into(), Some("net-held")));
            } else if s.wifi_on {
                let scan = Act::new(if s.scanning { "Searching…" } else { "Search" }, Some("net-scan"), SetTap::NetScan).look(ActLook::Bt).disabled(off || s.scanning);
                v.push(Item::Set(SetItem::Acts { btns: vec![scan], top: 0.0, bottom: 0.0 }));
                // the list, split around the open password field so it sits under its network
                let at = self.picked.as_ref().and_then(|p| s.networks.iter().position(|n| &n.ssid == p));
                let rows: Vec<BtRow> = s.networks.iter().enumerate().map(|(i, n)| self.row(i, n)).collect();
                let (head, tail) = match at {
                    Some(i) => rows.split_at(i + 1),
                    None => (&rows[..], &[][..]),
                };
                if !head.is_empty() {
                    v.push(Item::Set(SetItem::BtList(head.to_vec())));
                }
                if let (Some(p), Some(_)) = (&self.picked, at) {
                    v.push(Item::Set(SetItem::Heading(format!("Password for {p}"))));
                    let btns = vec![
                        Act::new(if self.busy.as_deref() == Some(p.as_str()) { "Joining…" } else { "Join" }, Some("net-join-go"), SetTap::NetJoin).look(ActLook::RowBold).disabled(off),
                        Act::new("Cancel", Some("net-join-cancel"), SetTap::NetCancel).look(ActLook::RowBold),
                    ];
                    v.push(Item::Set(SetItem::Form { id: FieldId::Settings(SetField::WifiPassword), placeholder: "Password", testid: "net-password", btns, pad: [12.0, 12.0], note: None }));
                }
                if !tail.is_empty() {
                    v.push(Item::Set(SetItem::BtList(tail.to_vec())));
                }
                if s.networks.is_empty() && !s.scanning {
                    v.push(plain("No networks found yet — tap Search.".into(), Some("net-none")));
                }
            }
        }
        if let Some(e) = &self.error {
            v.push(Item::Set(SetItem::Para { text: e.clone(), testid: Some("net-error"), look: ParaLook::Bad }));
        }
        // Tailscale
        v.push(Item::Set(SetItem::Sub { text: "Tailscale".into(), first: false }));
        v.extend(self.tailscale_items(s));
        v
    }

    fn tailscale_items(&self, s: &NetStatus) -> Vec<Item> {
        let plain = |t: String, testid: Option<&'static str>| Item::Set(SetItem::Para { text: t, testid, look: ParaLook::Plain });
        let off = self.busy.is_some();
        let mut v = Vec::new();
        let state = match s.ts.as_str() {
            "on" => {
                let mut l = "On".to_string();
                for x in [&s.tailnet, &s.ts_address].into_iter().flatten() {
                    l.push_str(&format!(" · {x}"));
                }
                l
            }
            "off" => "Off — signed in, not connected".into(),
            "starting" => "Starting…".into(),
            "signed-out" => "Signed out".into(),
            _ => return vec![plain(UNAVAILABLE.into(), Some("ts-state"))],
        };
        v.push(plain(state, Some("ts-state")));
        if s.ts == "signed-out" {
            let login = Act::new("Sign in", Some("ts-login"), SetTap::NetTs(TsAct::Login)).look(ActLook::Bt).disabled(off);
            v.push(Item::Set(SetItem::Acts { btns: vec![login], top: 0.0, bottom: 0.0 }));
            if let Some(url) = self.url() {
                v.push(Item::Begin { testid: "ts-login-qr", key: String::new(), state: Vec::new() });
                v.push(Item::Set(SetItem::Qr { url: url.into(), size: 220.0 }));
                v.push(Item::Set(SetItem::Para { text: SIGN_IN_NOTE.into(), testid: None, look: ParaLook::Plain }));
                v.push(Item::Set(SetItem::Para { text: url.into(), testid: Some("ts-login-url"), look: ParaLook::Small }));
                v.push(Item::End);
            }
            return v;
        }
        let down_armed = self.is_armed(&Armed::Ts(TsAct::Down));
        let running = s.ts == "on" || s.ts == "starting";
        let pills = vec![
            Ctl::Pill { label: "On".into(), testid: Some("ts-on"), active: running, tap: if off { SetTap::Inert } else { SetTap::NetTs(TsAct::Up) } },
            Ctl::Pill { label: if down_armed { "Off — sure?".into() } else { "Off".into() }, testid: Some("ts-off"), active: !running || down_armed, tap: if off { SetTap::Inert } else { SetTap::NetTs(TsAct::Down) } },
        ];
        v.push(Item::Set(SetItem::Row { testid: Some("ts-switch"), label: "Tailscale".into(), hint: None, ctls: pills }));
        let out_armed = self.is_armed(&Armed::Ts(TsAct::Logout));
        let logout = Act::new(if out_armed { "Sign out — sure?" } else { "Sign out" }, Some("ts-logout"), SetTap::NetTs(TsAct::Logout)).look(if out_armed { ActLook::BtArmed } else { ActLook::Bt }).disabled(off);
        v.push(Item::Set(SetItem::Acts { btns: vec![logout], top: 0.0, bottom: 0.0 }));
        if down_armed || out_armed {
            v.push(Item::Set(SetItem::Para { text: TS_WARN.into(), testid: Some("ts-warn"), look: ParaLook::Bad }));
        }
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sets(items: &[Item]) -> Vec<&SetItem> {
        items.iter().filter_map(|i| if let Item::Set(s) = i { Some(s) } else { None }).collect()
    }

    fn paras(n: &Network) -> Vec<(String, Option<&'static str>)> {
        n.items().iter().filter_map(|i| if let Item::Set(SetItem::Para { text, testid, .. }) = i { Some((text.clone(), *testid)) } else { None }).collect()
    }

    fn para(n: &Network, testid: &str) -> Option<String> {
        paras(n).into_iter().find(|(_, t)| *t == Some(testid)).map(|(x, _)| x)
    }

    fn acts(n: &Network) -> Vec<Act> {
        let mut v = Vec::new();
        for s in sets(&n.items()) {
            match s {
                SetItem::Acts { btns, .. } | SetItem::Form { btns, .. } => v.extend(btns.iter().cloned()),
                SetItem::BtList(rows) => rows.iter().for_each(|r| v.extend(r.btns.iter().cloned())),
                _ => {}
            }
        }
        v
    }

    fn act(n: &Network, testid: &str) -> Option<Act> {
        acts(n).into_iter().find(|a| a.testid == Some(testid))
    }

    fn pills(n: &Network, row: &str) -> Vec<(String, bool, SetTap)> {
        sets(&n.items()).iter().find_map(|s| match s {
            SetItem::Row { testid: Some(t), ctls, .. } if *t == row => Some(ctls.iter().filter_map(|c| if let Ctl::Pill { label, active, tap, .. } = c { Some((label.clone(), *active, tap.clone())) } else { None }).collect()),
            _ => None,
        }).unwrap_or_default()
    }

    fn post_(tag: SetTag, path: &str, body: serde_json::Value) -> Effect {
        Effect::Send { tag: Tag::Settings(tag), method: "POST", path: path.into(), body: Some(body) }
    }

    fn status(over: serde_json::Value) -> serde_json::Value {
        let mut v = json!({
            "available": true, "nm": true,
            "wired": { "present": true, "connected": true, "address": "192.168.1.217" },
            "wifi": { "present": true, "enabled": true, "held": false, "ssid": "Home Wi-Fi", "signal": 70, "address": "192.168.1.218" },
            "offWhenCabled": false, "scanning": false,
            "networks": [
                { "ssid": "Home Wi-Fi", "signal": 70, "bars": 3, "secure": true, "connected": true, "saved": true },
                { "ssid": "Neighbour", "signal": 80, "bars": 4, "secure": true, "connected": false, "saved": false },
                { "ssid": "Cafe", "signal": 40, "bars": 2, "secure": false, "connected": false, "saved": false },
            ],
            "tailscale": { "state": "on", "tailnet": "pi@example.com", "address": "100.101.102.103", "loginUrl": null },
        });
        if let (Some(m), Some(o)) = (v.as_object_mut(), over.as_object()) {
            for (k, x) in o {
                m.insert(k.clone(), x.clone());
            }
        }
        v
    }

    fn with(over: serde_json::Value) -> Network {
        let mut n = Network::new();
        n.poll(0.0);
        n.answer(&SetTag::Net, Ok(status(over)), 0.0);
        n
    }

    #[test]
    fn the_fold_sits_between_sonos_and_the_health_panel() {
        let all = super::super::FoldId::ALL;
        let at = |f| all.iter().position(|x| *x == f).unwrap();
        assert_eq!(at(super::super::FoldId::Network), at(super::super::FoldId::Sonos) + 1);
        assert_eq!(at(super::super::FoldId::Health), at(super::super::FoldId::Network) + 1);
        assert_eq!(super::super::FoldId::Network.testid(), "fold-network");
    }

    #[test]
    fn it_reads_at_once_then_every_5_s_and_fast_while_searching() {
        let mut n = Network::new();
        assert_eq!(n.next_poll(), Some(f64::MIN));
        assert_eq!(n.poll(0.0), vec![get()]);
        assert_eq!(n.poll(1.0), vec![], "a read is out");
        n.answer(&SetTag::Net, Ok(status(json!({}))), 100.0);
        assert_eq!(n.next_poll(), Some(5000.0));
        assert_eq!(n.tap(&SetTap::NetScan, 1000.0), Some(vec![post_(SetTag::NetAct, "/api/network/scan", json!({}))]));
        assert_eq!(n.next_poll(), Some(2500.0));
        n.answer(&SetTag::Net, Ok(status(json!({ "scanning": true }))), 2500.0);
        assert_eq!(act(&n, "net-scan").unwrap().label, "Searching…");
    }

    #[test]
    fn it_says_the_connection_now() {
        let n = with(json!({}));
        assert_eq!(para(&n, "net-cable").as_deref(), Some("Cable: connected · 192.168.1.217"));
        assert_eq!(para(&n, "net-wifi-now").as_deref(), Some("Wi-Fi: Home Wi-Fi · ▂▄▆▁ · 192.168.1.218"));
        let n = with(json!({ "wired": { "present": true, "connected": false, "address": null }, "wifi": { "present": true, "enabled": false, "held": false, "ssid": null } }));
        assert_eq!(para(&n, "net-cable").as_deref(), Some("Cable: not connected"));
        assert_eq!(para(&n, "net-wifi-now").as_deref(), Some("Wi-Fi: off"));
    }

    #[test]
    fn networks_list_with_bars_lock_and_their_state() {
        let n = with(json!({}));
        let rows: Vec<BtRow> = sets(&n.items()).iter().filter_map(|s| if let SetItem::BtList(r) = s { Some(r.clone()) } else { None }).flatten().collect();
        let st: Vec<(String, String)> = rows.iter().map(|r| (r.name.clone(), r.state.clone().unwrap())).collect();
        assert_eq!(st, vec![
            ("Home Wi-Fi".to_string(), " · ▂▄▆▁ · 🔒 · Connected".to_string()),
            ("Neighbour".to_string(), " · ▂▄▆█ · 🔒".to_string()),
            ("Cafe".to_string(), " · ▂▄▁▁".to_string()),
        ]);
        assert!(act(&n, "net-join-0").is_none(), "the connected one has no Join");
        assert!(act(&n, "net-forget-0").is_some(), "a saved one can be forgotten");
        assert!(act(&n, "net-forget-1").is_none());
    }

    #[test]
    fn a_secured_network_asks_for_its_password_and_joins_with_it() {
        let mut n = with(json!({}));
        assert_eq!(n.tap(&SetTap::NetPick("Neighbour".into()), 0.0), Some(vec![Effect::Focus(FieldId::Settings(SetField::WifiPassword))]));
        assert!(n.shown_field().is_some_and(|f| f.password));
        let items = n.items();
        assert!(sets(&items).iter().any(|s| matches!(s, SetItem::Form { testid: "net-password", .. })));
        // the field sits under its network: Home Wi-Fi and Neighbour, the form, then Cafe
        let order: Vec<&str> = sets(&items).iter().filter_map(|s| match s {
            SetItem::BtList(_) => Some("list"),
            SetItem::Form { .. } => Some("form"),
            _ => None,
        }).collect();
        assert_eq!(order, vec!["list", "form", "list"]);
        assert_eq!(n.tap(&SetTap::NetJoin, 0.0), Some(vec![]), "nothing typed: nothing sent");
        n.field().unwrap().insert("hunter22");
        assert_eq!(n.tap(&SetTap::NetJoin, 0.0), Some(vec![post_(SetTag::NetJoin, "/api/network/join", json!({ "ssid": "Neighbour", "password": "hunter22" }))]));
        assert_eq!(act(&n, "net-join-go").unwrap().label, "Joining…");
        assert!(acts(&n).iter().filter(|a| a.testid != Some("net-join-cancel")).all(|a| a.disabled));
        assert_eq!(n.answer(&SetTag::NetJoin, Ok(json!({ "ok": true })), 0.0), Some(vec![get()]));
        assert!(n.shown_field().is_none(), "joined: the field goes");
    }

    #[test]
    fn a_wrong_password_says_so_and_keeps_the_field() {
        let mut n = with(json!({}));
        n.tap(&SetTap::NetPick("Neighbour".into()), 0.0);
        n.field().unwrap().insert("wrong");
        n.tap(&SetTap::NetJoin, 0.0);
        n.answer(&SetTag::NetJoin, Err(Refusal { status: Some(409), reason: Some("Wrong password".into()) }), 0.0);
        assert_eq!(para(&n, "net-error").as_deref(), Some("Wrong password"));
        assert_eq!(n.shown_field().map(|f| f.value.as_str()), Some("wrong"), "to try again");
        // the status read after it keeps the field open too
        n.answer(&SetTag::Net, Ok(status(json!({}))), 0.0);
        assert!(n.shown_field().is_some());
        assert_eq!(n.tap(&SetTap::NetCancel, 0.0), Some(vec![]));
        assert!(n.shown_field().is_none());
    }

    #[test]
    fn an_open_or_saved_network_joins_at_once() {
        let mut n = with(json!({}));
        assert_eq!(n.tap(&SetTap::NetPick("Cafe".into()), 0.0), Some(vec![post_(SetTag::NetJoin, "/api/network/join", json!({ "ssid": "Cafe" }))]));
        let mut n = with(json!({ "networks": [{ "ssid": "Home", "signal": 50, "bars": 3, "secure": true, "connected": false, "saved": true }] }));
        assert_eq!(n.tap(&SetTap::NetPick("Home".into()), 0.0), Some(vec![post_(SetTag::NetJoin, "/api/network/join", json!({ "ssid": "Home" }))]));
    }

    #[test]
    fn forget_is_armed_for_4_s() {
        let mut n = with(json!({}));
        assert_eq!(n.tap(&SetTap::NetForget("Home Wi-Fi".into()), 1000.0), Some(vec![]));
        assert_eq!(act(&n, "net-forget-0").unwrap().label, "Forget — sure?");
        assert_eq!(n.next_poll(), Some(5000.0));
        n.poll(5000.0);
        assert_eq!(act(&n, "net-forget-0").unwrap().label, "Forget");
        n.tap(&SetTap::NetForget("Home Wi-Fi".into()), 6000.0);
        assert_eq!(n.tap(&SetTap::NetForget("Home Wi-Fi".into()), 6100.0), Some(vec![post_(SetTag::NetAct, "/api/network/forget", json!({ "ssid": "Home Wi-Fi" }))]));
        // a tap elsewhere stands it down
        let mut n = with(json!({}));
        n.tap(&SetTap::NetForget("Home Wi-Fi".into()), 0.0);
        assert!(n.touch(Some(&SetTap::NetScan)));
        assert_eq!(act(&n, "net-forget-0").unwrap().label, "Forget");
    }

    #[test]
    fn held_off_for_the_cable_the_switch_shows_off_and_search_goes() {
        let mut n = with(json!({ "offWhenCabled": true, "wifi": { "present": true, "enabled": false, "held": true, "ssid": null } }));
        let w = pills(&n, "net-wifi");
        assert_eq!(w.iter().map(|p| (p.0.as_str(), p.1)).collect::<Vec<_>>(), vec![("On", false), ("Off", true)]);
        assert!(w.iter().all(|p| p.2 == SetTap::Inert), "the switch does nothing while held");
        assert_eq!(para(&n, "net-held").as_deref(), Some(HELD));
        assert!(act(&n, "net-scan").is_none(), "no Search while held");
        assert_eq!(n.tap(&SetTap::NetWifi(true), 0.0), Some(vec![]));
        assert_eq!(pills(&n, "net-hold").iter().map(|p| (p.0.as_str(), p.1)).collect::<Vec<_>>(), vec![("On", true), ("Off", false)]);
        assert_eq!(n.tap(&SetTap::NetHold(false), 0.0), Some(vec![post_(SetTag::NetAct, "/api/network/off-when-cabled", json!({ "on": false }))]));
        // the row carries the label verbatim
        assert!(sets(&n.items()).iter().any(|s| matches!(s, SetItem::Row { label, .. } if label == HOLD_LABEL)));
    }

    #[test]
    fn the_wifi_switch_turns_it_off_and_on_and_says_why_it_was_refused() {
        let mut n = with(json!({}));
        assert_eq!(n.tap(&SetTap::NetWifi(true), 0.0), Some(vec![]), "already on");
        assert_eq!(n.tap(&SetTap::NetWifi(false), 0.0), Some(vec![post_(SetTag::NetAct, "/api/network/wifi", json!({ "on": false }))]));
        n.answer(&SetTag::NetAct, Err(Refusal { status: Some(409), reason: Some("This would cut Shelf off the network. Connect the cable first.".into()) }), 0.0);
        assert_eq!(para(&n, "net-error").as_deref(), Some("This would cut Shelf off the network. Connect the cable first."));
        n.tap(&SetTap::NetWifi(false), 0.0);
        n.answer(&SetTag::NetAct, Err(Refusal { status: Some(500), reason: Some("trace".into()) }), 0.0);
        assert_eq!(para(&n, "net-error").as_deref(), Some(NO_ANSWER));
    }

    #[test]
    fn tailscale_off_and_sign_out_are_confirmed_with_what_they_stop() {
        let mut n = with(json!({}));
        assert_eq!(para(&n, "ts-state").as_deref(), Some("On · pi@example.com · 100.101.102.103"));
        assert_eq!(n.tap(&SetTap::NetTs(TsAct::Down), 0.0), Some(vec![]));
        assert_eq!(para(&n, "ts-warn").as_deref(), Some(TS_WARN));
        assert_eq!(pills(&n, "ts-switch")[1].0, "Off — sure?");
        assert_eq!(n.tap(&SetTap::NetTs(TsAct::Down), 100.0), Some(vec![post_(SetTag::NetAct, "/api/network/tailscale", json!({ "action": "down" }))]));
        let mut n = with(json!({}));
        n.tap(&SetTap::NetTs(TsAct::Logout), 0.0);
        assert_eq!(act(&n, "ts-logout").unwrap().label, "Sign out — sure?");
        assert_eq!(para(&n, "ts-warn").as_deref(), Some(TS_WARN));
        assert_eq!(n.tap(&SetTap::NetTs(TsAct::Logout), 0.0), Some(vec![post_(SetTag::NetAct, "/api/network/tailscale", json!({ "action": "logout" }))]));
        // on is not confirmed
        let mut n = with(json!({ "tailscale": { "state": "off" } }));
        assert_eq!(n.tap(&SetTap::NetTs(TsAct::Up), 0.0), Some(vec![post_(SetTag::NetAct, "/api/network/tailscale", json!({ "action": "up" }))]));
    }

    #[test]
    fn sign_in_shows_its_link_as_a_qr_until_signed_in() {
        let mut n = with(json!({ "tailscale": { "state": "signed-out" } }));
        assert_eq!(para(&n, "ts-state").as_deref(), Some("Signed out"));
        assert_eq!(n.tap(&SetTap::NetTs(TsAct::Login), 0.0), Some(vec![post_(SetTag::NetLogin, "/api/network/tailscale", json!({ "action": "login" }))]));
        n.answer(&SetTag::NetLogin, Ok(json!({ "ok": true, "url": "https://login.tailscale.com/a/abc" })), 0.0);
        n.answer(&SetTag::Net, Ok(status(json!({ "tailscale": { "state": "signed-out" } }))), 0.0);
        let items = n.items();
        assert!(sets(&items).iter().any(|s| matches!(s, SetItem::Qr { url, .. } if url == "https://login.tailscale.com/a/abc")));
        assert_eq!(para(&n, "ts-login-url").as_deref(), Some("https://login.tailscale.com/a/abc"));
        assert!(n.next_poll().is_some_and(|t| t <= FAST_MS), "it watches for the sign-in");
        // signed in elsewhere: the QR goes by itself
        n.answer(&SetTag::Net, Ok(status(json!({}))), 0.0);
        assert!(!sets(&n.items()).iter().any(|s| matches!(s, SetItem::Qr { .. })));
        // the status's own link serves as well
        let n = with(json!({ "tailscale": { "state": "signed-out", "loginUrl": "https://login.tailscale.com/a/x" } }));
        assert_eq!(para(&n, "ts-login-url").as_deref(), Some("https://login.tailscale.com/a/x"));
    }

    #[test]
    fn what_is_not_on_this_machine_says_so() {
        let n = with(json!({ "nm": false, "tailscale": { "state": "unavailable" } }));
        assert_eq!(para(&n, "net-wifi-now").as_deref(), Some(format!("Wi-Fi: {UNAVAILABLE}").as_str()));
        assert_eq!(para(&n, "ts-state").as_deref(), Some(UNAVAILABLE));
        assert!(pills(&n, "net-wifi").is_empty());
        let mut n = Network::new();
        n.answer(&SetTag::Net, Ok(json!({ "available": false, "error": UNAVAILABLE })), 0.0);
        assert_eq!(para(&n, "net-unavailable").as_deref(), Some(UNAVAILABLE));
        let mut n = Network::new();
        n.poll(0.0);
        n.answer(&SetTag::Net, Err(Refusal::default()), 0.0);
        assert_eq!(para(&n, "net-unavailable").as_deref(), Some(UNAVAILABLE), "the first read failing");
    }

    #[test]
    fn every_state_lays_out_on_the_wall_with_its_test_ids() {
        use crate::panels::kit::{layout, Density, Op};
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let ids = |n: &Network| -> Vec<&'static str> {
            let laid = layout(&m, &n.items(), Density::Normal, &mut crate::text::Text::new(1.0), "x");
            laid.ops.iter().filter_map(|o| match o {
                Op::El { testid, .. } | Op::Field { testid, .. } => Some(*testid),
                _ => None,
            }).collect()
        };
        let mut n = with(json!({}));
        n.tap(&SetTap::NetPick("Neighbour".into()), 0.0);
        let shown = ids(&n);
        for want in ["net-cable", "net-wifi-now", "net-wifi", "net-hold", "net-scan", "net-row-0", "net-row-2", "net-password", "net-join-go", "ts-state", "ts-switch", "ts-logout"] {
            assert!(shown.contains(&want), "{want} missing from {shown:?}");
        }
        let n = with(json!({ "tailscale": { "state": "signed-out", "loginUrl": "https://login.tailscale.com/a/x" } }));
        let shown = ids(&n);
        assert!(shown.contains(&"ts-login-qr") && shown.contains(&"ts-login"), "{shown:?}");
        let n = with(json!({ "offWhenCabled": true, "wifi": { "present": true, "enabled": false, "held": true, "ssid": null } }));
        assert!(ids(&n).contains(&"net-held"));
    }

    #[test]
    fn scans_of_ever_changing_names_make_no_new_test_ids() {
        // A neighbour's (or an attacker's) broadcast names must not grow anything that lives for the
        // life of the wall: test ids are leaked, so they come from a row's place, not its name.
        let mut seen = std::collections::HashSet::new();
        let mut n = Network::new();
        for scan in 0..200 {
            let nets: Vec<serde_json::Value> = (0..40).map(|i| json!({ "ssid": format!("evil-{scan}-{i}-{}", "x".repeat(20)), "bars": 2, "secure": true, "connected": false, "saved": i % 2 == 0 })).collect();
            n.answer(&SetTag::Net, Ok(status(json!({ "networks": nets }))), 0.0);
            for s in sets(&n.items()) {
                if let SetItem::BtList(rows) = s {
                    for r in rows {
                        seen.insert(r.testid);
                        seen.extend(r.btns.iter().filter_map(|b| b.testid));
                    }
                }
            }
        }
        assert!(seen.len() <= 3 * MAX_NETWORKS, "{} ids from 8000 names", seen.len());
        assert!(seen.iter().all(|id| !id.contains("evil")), "no name in an id");
    }

    #[test]
    fn at_most_30_networks_are_taken_strongest_first() {
        let nets: Vec<serde_json::Value> = (0..50).map(|i| json!({ "ssid": format!("n{i}"), "bars": 1, "secure": false })).collect();
        let s = NetStatus::from(&status(json!({ "networks": nets })));
        assert_eq!(s.networks.len(), MAX_NETWORKS);
        assert_eq!(MAX_NETWORKS, 30);
        assert_eq!(s.networks[0].ssid, "n0", "in the server's order, which is strongest first");
    }

    #[test]
    fn bars_match_the_helper() {
        assert_eq!([80u8, 60, 40, 20, 5].map(bars_of), [4, 3, 2, 1, 0]);
        assert_eq!(bars_text(0), "▁▁▁▁");
        assert_eq!(bars_text(4), "▂▄▆█");
    }
}
