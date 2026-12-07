//! Settings > Devices: paired devices and the pairing QR (inventory 3.1; web Devices.tsx,
//! PairingQr.tsx, PairButton.tsx), and Bluetooth speakers (inventory 3.2; BluetoothFold.tsx).

use super::kit::{Act, ActLook, BtRow, CodecBox, Codecs, ParaLook, SetItem};
use super::{SetTag, SetTap};
use crate::panels::kit::Item;
use crate::panels::{Effect, Tag};
use crate::server::http::{enc, Refusal};

pub const PAIR_NOTE: &str = "Pair a phone, tablet or laptop to control the shelf from across the room.";
pub const SCAN_NOTE: &str = "Scan this with the device you want to pair. The code expires shortly.";
pub const CODE_LEAD: &str = "In the Shelf app on a home screen, type ";
/// A 503 (no network address) or a 403 (not the wall itself).
pub const REFUSED: &str = "Pairing is only available at the wall, and only when the shelf has a network address.";
pub const NO_ANSWER: &str = "Bluetooth didn't answer — try again";
/// How often the pairing looks for the new device.
pub const PAIR_POLL_MS: f64 = 2000.0;
/// How often Bluetooth is read while its fold is open, and while a scan runs.
pub const BT_POLL_MS: f64 = 5000.0;
pub const BT_FAST_MS: f64 = 1500.0;
/// How long "Put the speaker in pairing mode first" (and the fast reads) last after Find speakers.
pub const HINT_MS: f64 = 16_000.0;
/// How long an armed Forget waits for its second tap.
pub const ARMED_MS: f64 = 4000.0;

/// The QR's side and its dark modules (row by row) as qrcode.react makes them: the smallest
/// size at level L, then the best correction that still fits that size (its boostEcl); None for
/// words too long for any QR.
pub fn qr_modules(url: &str) -> Option<(usize, Vec<bool>)> {
    use qrcode::EcLevel;
    let v = qrcode::QrCode::with_error_correction_level(url.as_bytes(), EcLevel::L).ok()?.version();
    let q = [EcLevel::H, EcLevel::Q, EcLevel::M, EcLevel::L].into_iter().find_map(|l| qrcode::QrCode::with_version(url.as_bytes(), v, l).ok())?;
    Some((q.width(), q.to_colors().into_iter().map(|c| c == qrcode::Color::Dark).collect()))
}

/// "123456" as "123 456".
pub fn split_code(code: &str) -> String {
    let head: String = code.chars().take(3).collect();
    let tail: String = code.chars().skip(3).collect();
    format!("{head} {tail}")
}

fn get(tag: SetTag, path: &str) -> Effect {
    Effect::Get { tag: Tag::Settings(tag), path: path.into() }
}

fn post(tag: SetTag, path: &str, body: Option<serde_json::Value>) -> Effect {
    Effect::Send { tag: Tag::Settings(tag), method: "POST", path: path.into(), body }
}

/// A started pairing: the URL its QR holds, the code, when it expires (ms since the epoch).
#[derive(Clone, Debug, PartialEq)]
pub struct Start {
    pub url: String,
    pub code: String,
    pub expires_at: f64,
}

/// The pairing QR (PairingQr.tsx): started, then watching for a new device until it expires.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Pairing {
    pub start: Option<Start>,
    /// How many devices were paired when it opened: one more closes it.
    pub known: usize,
    /// The start refused (403/503) or failed.
    pub error: bool,
    pub poll_at: Option<f64>,
}

impl Pairing {
    pub fn new(known: usize) -> Pairing {
        Pairing { known, ..Default::default() }
    }

    /// `POST /api/pairing/start`.
    pub fn ask(tag: SetTag) -> Effect {
        post(tag, "/api/pairing/start", None)
    }

    /// The start's answer, at `now` on the app's clock: the QR, then a look every 2 s.
    pub fn started(&mut self, r: &Result<serde_json::Value, Refusal>, now: f64) {
        let start = r.as_ref().ok().and_then(|v| Some(Start { url: v["url"].as_str()?.into(), code: v["code"].as_str()?.into(), expires_at: v["expiresAt"].as_f64()? }));
        self.error = start.is_none();
        self.poll_at = start.as_ref().map(|_| now + PAIR_POLL_MS);
        self.start = start;
    }

    /// Whether its look is due at `now` (and the next one set).
    pub fn due(&mut self, now: f64) -> bool {
        if self.poll_at.is_some_and(|t| t <= now) {
            self.poll_at = Some(now + PAIR_POLL_MS);
            return true;
        }
        false
    }

    /// Whether a look that found `count` devices at `epoch_ms` closes it: a new one, or expired.
    pub fn done(&self, count: usize, epoch_ms: f64) -> bool {
        count > self.known || self.start.as_ref().is_some_and(|s| epoch_ms > s.expires_at)
    }

    /// What it shows (PairingQr.tsx), in the page's flow.
    pub fn items(&self) -> Vec<Item> {
        if self.error {
            return vec![
                Item::Begin { testid: "pairing-qr-error", key: String::new(), state: Vec::new() },
                Item::Set(SetItem::Note { text: REFUSED.into(), testid: None }),
                native("Back", "pairing-back"),
                Item::End,
            ];
        }
        let mut v = vec![Item::Begin { testid: "pairing-qr", key: String::new(), state: Vec::new() }];
        if let Some(s) = &self.start {
            v.push(Item::Set(SetItem::Qr { url: s.url.clone(), size: 220.0 }));
        }
        v.push(Item::Set(SetItem::Para { text: SCAN_NOTE.into(), testid: None, look: ParaLook::Plain }));
        if let Some(s) = &self.start {
            v.push(Item::Set(SetItem::Code { lead: CODE_LEAD.into(), code: split_code(&s.code) }));
        }
        v.push(native("Cancel", "pairing-cancel"));
        v.push(Item::End);
        v
    }
}

/// A classless button on a line of its own (Chromium's).
fn native(label: &str, testid: &'static str) -> Item {
    let tap = if testid == "add-device" { SetTap::AddDevice } else { SetTap::PairCancel };
    Item::Set(SetItem::Acts { btns: vec![Act::new(label, Some(testid), tap).look(ActLook::Native)], top: 0.0, bottom: 0.0 })
}

/// The milliseconds since the epoch (the pairing's expiry is the server's clock's).
fn epoch_ms() -> f64 {
    chrono::Utc::now().timestamp_millis() as f64
}

/// Settings > Paired devices (Devices.tsx): the list, read as the fold opens, and the pairing.
#[derive(Clone, Debug, Default)]
pub struct Devices {
    /// Each device's id and name.
    pub list: Vec<(String, String)>,
    pub pairing: Option<Pairing>,
}

impl Devices {
    /// The list, as the fold opens.
    pub fn load() -> Effect {
        get(SetTag::PairList, "/api/pairing/devices")
    }

    pub fn tap(&mut self, t: &SetTap, _now: f64) -> Option<Vec<Effect>> {
        Some(match t {
            SetTap::AddDevice => {
                self.pairing = Some(Pairing::new(self.list.len()));
                vec![Pairing::ask(SetTag::PairStart)]
            }
            // Cancel or Back: it goes, and the list is read again
            SetTap::PairCancel => {
                self.pairing = None;
                vec![Devices::load()]
            }
            SetTap::PairRemove(id) => vec![Effect::Send { tag: Tag::Settings(SetTag::PairRemove), method: "DELETE", path: format!("/api/pairing/devices/{}", enc(id)), body: None }],
            _ => return None,
        })
    }

    pub fn answer(&mut self, tag: &SetTag, r: Result<serde_json::Value, Refusal>, now: f64) -> Option<Vec<Effect>> {
        Some(match tag {
            SetTag::PairList => {
                if let Ok(v) = r {
                    self.list = v["devices"].as_array().map(|a| a.iter().filter_map(|d| Some((d["id"].as_str()?.to_string(), d["name"].as_str().unwrap_or("").to_string()))).collect()).unwrap_or_default();
                    // the QR counts from the list as it is now (the web's prop follows it)
                    if let Some(p) = &mut self.pairing {
                        p.known = self.list.len();
                    }
                }
                Vec::new()
            }
            SetTag::PairStart => {
                if let Some(p) = &mut self.pairing {
                    p.started(&r, now);
                }
                Vec::new()
            }
            SetTag::PairPoll => {
                let count = r.ok().and_then(|v| v["devices"].as_array().map(|a| a.len()));
                match (count, &self.pairing) {
                    (Some(n), Some(p)) if p.done(n, epoch_ms()) => {
                        self.pairing = None;
                        vec![Devices::load()]
                    }
                    _ => Vec::new(),
                }
            }
            // a failed remove leaves the list as it was
            SetTag::PairRemove => match r {
                Ok(_) => vec![Devices::load()],
                Err(_) => Vec::new(),
            },
            _ => return None,
        })
    }

    pub fn items(&self) -> Vec<Item> {
        let mut v = vec![Item::Begin { testid: "devices", key: String::new(), state: Vec::new() }, Item::Set(SetItem::Para { text: PAIR_NOTE.into(), testid: None, look: ParaLook::Plain })];
        match &self.pairing {
            Some(p) => v.extend(p.items()),
            None => v.push(native("Add a device", "add-device")),
        }
        v.push(Item::Set(SetItem::Devices(self.list.iter().map(|(id, name)| (name.clone(), Act::new("Remove", Some("device-remove"), SetTap::PairRemove(id.clone())).key(id.clone()).look(ActLook::Native))).collect())));
        v.push(Item::End);
        v
    }

    pub fn next_poll(&self) -> Option<f64> {
        self.pairing.as_ref().and_then(|p| p.poll_at)
    }

    pub fn poll(&mut self, now: f64) -> Vec<Effect> {
        if self.pairing.as_mut().is_some_and(|p| p.due(now)) {
            return vec![get(SetTag::PairPoll, "/api/pairing/devices")];
        }
        Vec::new()
    }
}

/// A speaker BlueZ knows (api BtSpeaker).
#[derive(Clone, Debug, PartialEq)]
pub struct Speaker {
    pub address: String,
    pub name: String,
    pub paired: bool,
    pub connected: bool,
}

/// What `GET /api/bluetooth` says.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct BtStatus {
    pub available: bool,
    pub error: Option<String>,
    pub scanning: bool,
    pub devices: Vec<Speaker>,
    /// "usb" or "onboard".
    pub bus: Option<String>,
}

impl BtStatus {
    fn from(v: &serde_json::Value) -> BtStatus {
        BtStatus {
            available: v["available"].as_bool().unwrap_or(false),
            error: v["error"].as_str().map(str::to_string),
            scanning: v["scanning"].as_bool().unwrap_or(false),
            devices: v["devices"]
                .as_array()
                .map(|a| a.iter().filter_map(|d| Some(Speaker { address: d["address"].as_str()?.into(), name: d["name"].as_str().unwrap_or("").into(), paired: d["paired"].as_bool().unwrap_or(false), connected: d["connected"].as_bool().unwrap_or(false) })).collect())
                .unwrap_or_default(),
            bus: v["adapter"]["bus"].as_str().map(str::to_string),
        }
    }
}

/// A connected speaker's codecs (api BtCodecs).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CodecInfo {
    pub available: Vec<String>,
    /// A codec, "other", or None.
    pub active: Option<String>,
    pub chosen: Option<String>,
}

/// A codec's name (BluetoothFold.tsx LABEL).
pub fn codec_label(c: &str) -> &'static str {
    match c {
        "ldac" => "LDAC",
        "aptx" => "aptX",
        "sbc_xq" => "SBC-XQ",
        "sbc" => "SBC",
        _ => "",
    }
}

/// A refused action's words: a 409's or a 503's own, else "try again" (api bluetoothAction).
pub fn failure_words(r: &Refusal) -> String {
    match (r.status, &r.reason) {
        (Some(409 | 503), Some(w)) => w.clone(),
        _ => NO_ANSWER.into(),
    }
}

/// Settings > Bluetooth speakers (BluetoothFold.tsx), while its fold is open.
#[derive(Clone, Debug, Default)]
pub struct Bluetooth {
    /// None: "Looking…".
    status: Option<BtStatus>,
    /// The address (or the action) in flight: every button waits.
    busy: Option<String>,
    error: Option<String>,
    /// Until when "Put the speaker in pairing mode first" shows, and reads come fast.
    hint_until: Option<f64>,
    /// The armed Forget's speaker, and when it stands down.
    armed: Option<(String, f64)>,
    pub poll_at: Option<f64>,
    codecs: Vec<(String, CodecInfo)>,
    /// The speaker whose codec is switching.
    switching: Option<String>,
    /// A poll's read is out: the next waits for it.
    reading: bool,
}

impl Bluetooth {
    /// As the fold opens: read at once.
    pub fn new() -> Bluetooth {
        Bluetooth { poll_at: Some(f64::MIN), ..Default::default() }
    }

    fn load() -> Effect {
        get(SetTag::Bt, "/api/bluetooth")
    }

    fn fast(&self, now: f64) -> bool {
        self.status.as_ref().is_some_and(|s| s.scanning) || self.hint_until.is_some_and(|t| now < t)
    }

    /// Reads come every 1.5 s from `now` while fast.
    fn hurry(&mut self, now: f64) {
        if self.fast(now) {
            let at = now + BT_FAST_MS;
            self.poll_at = Some(self.poll_at.map_or(at, |t| t.min(at)));
        }
    }

    fn act(&mut self, action: &str, address: Option<&str>) -> Vec<Effect> {
        self.busy = Some(address.unwrap_or(action).to_string());
        self.error = None;
        let body = match address {
            Some(a) => serde_json::json!({ "address": a }),
            None => serde_json::json!({}),
        };
        vec![post(SetTag::BtAct, &format!("/api/bluetooth/{action}"), Some(body))]
    }

    fn speaker(&self, address: &str) -> Option<&Speaker> {
        self.status.as_ref()?.devices.iter().find(|d| d.address == address)
    }

    /// A press landing on `hit`: anything but the armed Forget stands it down (its blur);
    /// whether it did.
    pub fn touch(&mut self, hit: Option<&SetTap>) -> bool {
        if let Some((a, _)) = &self.armed {
            if !matches!(hit, Some(SetTap::BtForget(h)) if h == a) {
                self.armed = None;
                return true;
            }
        }
        false
    }

    pub fn tap(&mut self, t: &SetTap, now: f64) -> Option<Vec<Effect>> {
        let idle = self.busy.is_none();
        Some(match t {
            SetTap::BtScan if idle && !self.status.as_ref().is_some_and(|s| s.scanning) => {
                self.hint_until = Some(now + HINT_MS);
                self.hurry(now);
                self.act("scan", None)
            }
            SetTap::BtPair(a) if idle => self.act("pair", Some(a)),
            SetTap::BtConnect(a) if idle => {
                let connected = self.speaker(a).is_some_and(|d| d.connected);
                self.act(if connected { "disconnect" } else { "connect" }, Some(a))
            }
            SetTap::BtForget(a) if idle => {
                if self.armed.as_ref().is_some_and(|(x, _)| x == a) {
                    self.armed = None;
                    self.act("forget", Some(a))
                } else {
                    self.armed = Some((a.clone(), now + ARMED_MS));
                    Vec::new()
                }
            }
            SetTap::BtCodec { address, codec } => {
                let active = self.codecs.iter().find(|(a, _)| a == address).and_then(|(_, c)| c.active.clone());
                if active.as_deref() == Some(codec.as_str()) || self.switching.as_deref() == Some(address.as_str()) {
                    return Some(Vec::new());
                }
                self.switching = Some(address.clone());
                self.error = None;
                vec![post(SetTag::BtCodecSet(address.clone()), "/api/bluetooth/codec", Some(serde_json::json!({ "address": address, "codec": codec })))]
            }
            SetTap::BtScan | SetTap::BtPair(_) | SetTap::BtConnect(_) | SetTap::BtForget(_) => Vec::new(),
            _ => return None,
        })
    }

    pub fn answer(&mut self, tag: &SetTag, r: Result<serde_json::Value, Refusal>, now: f64) -> Option<Vec<Effect>> {
        Some(match tag {
            SetTag::Bt => {
                self.reading = false;
                match r {
                    Ok(v) => {
                        let s = BtStatus::from(&v);
                        // a scan that starts or ends starts the hint's 16 s again (the web's effect)
                        if self.hint_until.is_some() && self.status.as_ref().is_some_and(|o| o.scanning != s.scanning) {
                            self.hint_until = Some(now + HINT_MS);
                        }
                        // the codec boxes read again with every status, for the connected speakers
                        let live: Vec<String> = s.devices.iter().filter(|d| d.paired && d.connected).map(|d| d.address.clone()).collect();
                        self.codecs.retain(|(a, _)| live.contains(a));
                        self.status = Some(s);
                        self.hurry(now);
                        live.iter().map(|a| get(SetTag::BtCodec(a.clone()), &format!("/api/bluetooth/codec?address={}", enc(a)))).collect()
                    }
                    // only the first read failing means unavailable
                    Err(_) => {
                        if self.status.is_none() {
                            self.status = Some(BtStatus::default());
                        }
                        Vec::new()
                    }
                }
            }
            SetTag::BtAct => {
                if let Err(e) = &r {
                    self.error = Some(failure_words(e));
                }
                self.busy = None;
                vec![Bluetooth::load()]
            }
            SetTag::BtCodec(a) => {
                let connected = self.speaker(a).is_some_and(|d| d.paired && d.connected);
                if let (Ok(v), true) = (r, connected) {
                    let strs = |k: &str| v[k].as_array().map(|x| x.iter().filter_map(|c| c.as_str().map(str::to_string)).collect()).unwrap_or_default();
                    let info = CodecInfo { available: strs("available"), active: v["active"].as_str().map(str::to_string), chosen: v["chosen"].as_str().map(str::to_string) };
                    match self.codecs.iter_mut().find(|(x, _)| x == a) {
                        Some(slot) => slot.1 = info,
                        None => self.codecs.push((a.clone(), info)),
                    }
                }
                Vec::new()
            }
            SetTag::BtCodecSet(a) => {
                if let Err(e) = &r {
                    self.error = Some(failure_words(e));
                }
                self.switching = None;
                vec![get(SetTag::BtCodec(a.clone()), &format!("/api/bluetooth/codec?address={}", enc(a)))]
            }
            _ => return None,
        })
    }

    pub fn next_poll(&self) -> Option<f64> {
        [self.poll_at, self.armed.as_ref().map(|a| a.1), self.hint_until].into_iter().flatten().reduce(f64::min)
    }

    pub fn poll(&mut self, now: f64) -> Vec<Effect> {
        if self.armed.as_ref().is_some_and(|a| a.1 <= now) {
            self.armed = None;
        }
        if self.hint_until.is_some_and(|t| t <= now) {
            self.hint_until = None;
        }
        if self.poll_at.is_some_and(|t| t <= now) {
            self.poll_at = Some(now + if self.fast(now) { BT_FAST_MS } else { BT_POLL_MS });
            if !self.reading {
                self.reading = true;
                return vec![Bluetooth::load()];
            }
        }
        Vec::new()
    }

    fn codec_line(&self, address: &str) -> Option<Codecs> {
        let info = &self.codecs.iter().find(|(a, _)| a == address)?.1;
        let active = info.active.as_deref()?;
        if info.available.is_empty() {
            return Some(Codecs::Nothing);
        }
        let boxes = info
            .available
            .iter()
            .map(|c| CodecBox {
                label: codec_label(c),
                testid: super::leak(format!("bt-codec-{address}-{c}")),
                on: active == c,
                default: active == c && info.chosen.is_none(),
                disabled: self.switching.as_deref() == Some(address),
                tap: SetTap::BtCodec { address: address.into(), codec: c.clone() },
            })
            .collect();
        Some(Codecs::Boxes { testid: super::leak(format!("bt-codecs-{address}")), boxes, other: active == "other" })
    }

    fn row(&self, d: &Speaker) -> BtRow {
        let off = self.busy.is_some();
        let a = &d.address;
        let btns = if d.paired {
            let armed = self.armed.as_ref().is_some_and(|(x, _)| x == a);
            vec![
                Act::new(if d.connected { "Disconnect" } else { "Connect" }, Some(super::leak(format!("bt-connect-{a}"))), SetTap::BtConnect(a.clone())).look(ActLook::Bt).disabled(off).key(a.clone()),
                Act::new(if armed { "Forget — sure?" } else { "Forget" }, Some(super::leak(format!("bt-forget-{a}"))), SetTap::BtForget(a.clone())).look(if armed { ActLook::BtArmed } else { ActLook::Bt }).disabled(off).key(a.clone()),
            ]
        } else {
            let label = if self.busy.as_deref() == Some(a.as_str()) { "Pairing…" } else { "Pair" };
            vec![Act::new(label, Some(super::leak(format!("bt-pair-{a}"))), SetTap::BtPair(a.clone())).look(ActLook::Bt).disabled(off).key(a.clone())]
        };
        BtRow {
            testid: super::leak(format!("bt-{}-{a}", if d.paired { "paired" } else { "found" })),
            key: a.clone(),
            name: d.name.clone(),
            state: d.paired.then(|| if d.connected { " · Connected" } else { " · Not connected" }.to_string()),
            btns,
            codecs: if d.paired && d.connected { self.codec_line(a) } else { None },
        }
    }

    pub fn items(&self) -> Vec<Item> {
        let plain = |t: &str, testid: Option<&'static str>| Item::Set(SetItem::Para { text: t.into(), testid, look: ParaLook::Plain });
        let Some(s) = &self.status else { return vec![plain("Looking…", None)] };
        if !s.available {
            return vec![plain(s.error.as_deref().unwrap_or("Bluetooth isn't available on this machine"), None)];
        }
        let mut v = Vec::new();
        match s.bus.as_deref() {
            Some("usb") => v.push(plain("USB Bluetooth adapter — LDAC by default", Some("bt-adapter"))),
            Some(_) => v.push(plain("Built-in Bluetooth — aptX by default", Some("bt-adapter"))),
            None => {}
        }
        let paired: Vec<BtRow> = s.devices.iter().filter(|d| d.paired).map(|d| self.row(d)).collect();
        let found: Vec<BtRow> = s.devices.iter().filter(|d| !d.paired).map(|d| self.row(d)).collect();
        if paired.is_empty() {
            v.push(plain("No speakers paired yet.", None));
        } else {
            v.push(Item::Set(SetItem::BtList(paired)));
        }
        let scan = Act::new(if s.scanning { "Looking for speakers…" } else { "Find speakers" }, Some("bt-scan"), SetTap::BtScan).look(ActLook::Bt).disabled(self.busy.is_some() || s.scanning);
        v.push(Item::Set(SetItem::Acts { btns: vec![scan], top: 0.0, bottom: 0.0 }));
        if self.hint_until.is_some() || s.scanning {
            v.push(plain("Put the speaker in pairing mode first", None));
        }
        if !found.is_empty() {
            v.push(Item::Set(SetItem::BtList(found)));
        }
        if let Some(e) = &self.error {
            v.push(Item::Set(SetItem::Para { text: e.clone(), testid: Some("bt-error"), look: ParaLook::Bad }));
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

    fn get(tag: SetTag, path: &str) -> Effect {
        Effect::Get { tag: Tag::Settings(tag), path: path.into() }
    }

    fn send(tag: SetTag, method: &'static str, path: &str, body: Option<serde_json::Value>) -> Effect {
        Effect::Send { tag: Tag::Settings(tag), method, path: path.into(), body }
    }

    #[test]
    fn the_qr_encodes_the_url() {
        let url = "http://192.168.1.217:8081/pair?nonce=0123456789abcdef";
        let (side, m) = qr_modules(url).unwrap();
        let q = qrcode::QrCode::with_error_correction_level(url.as_bytes(), qrcode::EcLevel::L).unwrap();
        assert_eq!(side, q.width());
        assert_eq!(m.len(), side * side);
        // a finder pattern at three corners: a dark ring, a light ring, a dark 3×3 heart
        let at = |x: usize, y: usize| m[y * side + x];
        for (cx, cy) in [(0, 0), (side - 7, 0), (0, side - 7)] {
            for i in 0..7 {
                assert!(at(cx + i, cy) && at(cx + i, cy + 6) && at(cx, cy + i) && at(cx + 6, cy + i), "ring at {cx},{cy}");
            }
            for i in 1..6 {
                assert!(!at(cx + i, cy + 1) && !at(cx + i, cy + 5), "light ring at {cx},{cy}");
            }
            assert!((2..5).all(|y| (2..5).all(|x| at(cx + x, cy + y))), "heart at {cx},{cy}");
        }
        assert!(!(0..7).all(|i| at(side - 7 + i, side - 7)), "no finder at the fourth corner");
        assert_eq!(qr_modules(&"x".repeat(4000)), None);
    }

    #[test]
    fn review_c_the_qr_takes_the_highest_correction_that_fits_its_size() {
        // qrcode.react's boostEcl: the smallest version at L, then the best level at that version
        let url = "http://192.168.1.218:8081/pair#57859545a";
        let v = qrcode::QrCode::with_error_correction_level(url.as_bytes(), qrcode::EcLevel::L).unwrap().version();
        let best = [qrcode::EcLevel::H, qrcode::EcLevel::Q, qrcode::EcLevel::M, qrcode::EcLevel::L].into_iter().find_map(|l| qrcode::QrCode::with_version(url.as_bytes(), v, l).ok()).unwrap();
        assert_ne!(best.error_correction_level(), qrcode::EcLevel::L, "this one fits better than L");
        let (side, m) = qr_modules(url).unwrap();
        assert_eq!(side, best.width());
        assert_eq!(m, best.to_colors().into_iter().map(|c| c == qrcode::Color::Dark).collect::<Vec<_>>());
    }

    #[test]
    fn review_c_the_qr_closes_on_a_new_device_after_one_was_removed() {
        let mut d = Devices::default();
        d.answer(&SetTag::PairList, Ok(json!({ "devices": [{ "id": "a" }, { "id": "b" }] })), 0.0);
        d.tap(&SetTap::AddDevice, 0.0);
        d.answer(&SetTag::PairStart, Ok(json!({ "code": "123456", "url": "http://x/pair", "expiresAt": 9e15 })), 0.0);
        d.tap(&SetTap::PairRemove("a".into()), 0.0);
        d.answer(&SetTag::PairRemove, Ok(json!({})), 0.0);
        d.answer(&SetTag::PairList, Ok(json!({ "devices": [{ "id": "b" }] })), 0.0);
        let fx = d.answer(&SetTag::PairPoll, Ok(json!({ "devices": [{ "id": "b" }, { "id": "c" }] })), 2000.0);
        assert_eq!(fx, Some(vec![Devices::load()]), "two again, but one is new");
        assert!(d.pairing.is_none());
    }

    #[test]
    fn the_pairing_code_is_split_three_and_three() {
        assert_eq!(split_code("123456"), "123 456");
        let mut d = Devices::default();
        d.tap(&SetTap::AddDevice, 0.0);
        d.answer(&SetTag::PairStart, Ok(json!({ "nonce": "n", "code": "042917", "url": "http://x/pair", "expiresAt": 9e15 })), 0.0);
        let items = d.items();
        assert!(sets(&items).iter().any(|i| matches!(i, SetItem::Code { lead, code } if lead == CODE_LEAD && code == "042 917")));
        assert!(sets(&items).iter().any(|i| matches!(i, SetItem::Qr { url, size } if url == "http://x/pair" && *size == 220.0)));
    }

    #[test]
    fn pairing_closes_itself_when_a_device_appears_or_the_code_expires() {
        let mut p = Pairing::new(2);
        p.started(&Ok(json!({ "code": "123456", "url": "http://x/pair", "expiresAt": 10_000.0 })), 0.0);
        assert_eq!(p.poll_at, Some(2000.0));
        assert!(!p.due(1999.0));
        assert!(p.due(2000.0));
        assert_eq!(p.poll_at, Some(4000.0), "every 2 s");
        assert!(!p.done(2, 9_000.0));
        assert!(p.done(3, 9_000.0), "a new device");
        assert!(!p.done(2, 10_000.0));
        assert!(p.done(2, 10_001.0), "the code expired");

        // in the fold: Add a device starts it, a poll that sees a new device closes it and reloads
        let mut d = Devices::default();
        assert_eq!(d.answer(&SetTag::PairList, Ok(json!({ "devices": [{ "id": "a b", "name": "Phone" }] })), 0.0), Some(vec![]));
        assert_eq!(d.tap(&SetTap::AddDevice, 0.0), Some(vec![send(SetTag::PairStart, "POST", "/api/pairing/start", None)]));
        assert!(!sets(&d.items()).iter().any(|i| matches!(i, SetItem::Acts { btns, .. } if btns.iter().any(|b| b.testid == Some("add-device")))), "the QR in its place");
        d.answer(&SetTag::PairStart, Ok(json!({ "code": "123456", "url": "http://x/pair", "expiresAt": 9e15 })), 0.0);
        assert_eq!(d.next_poll(), Some(2000.0));
        assert_eq!(d.poll(2000.0), vec![get(SetTag::PairPoll, "/api/pairing/devices")]);
        assert_eq!(d.answer(&SetTag::PairPoll, Ok(json!({ "devices": [{ "id": "a b", "name": "Phone" }] })), 2100.0), Some(vec![]), "nothing new: still showing");
        assert!(d.pairing.is_some());
        assert_eq!(d.answer(&SetTag::PairPoll, Ok(json!({ "devices": [{ "id": "a b", "name": "Phone" }, { "id": "c", "name": "Pad" }] })), 4100.0), Some(vec![get(SetTag::PairList, "/api/pairing/devices")]));
        assert!(d.pairing.is_none() && d.next_poll().is_none());
        // Remove: no confirm, then the list again
        assert_eq!(d.tap(&SetTap::PairRemove("a b".into()), 0.0), Some(vec![send(SetTag::PairRemove, "DELETE", "/api/pairing/devices/a%20b", None)]));
        assert_eq!(d.answer(&SetTag::PairRemove, Ok(json!({ "ok": true })), 0.0), Some(vec![get(SetTag::PairList, "/api/pairing/devices")]));
        // Cancel closes it with no device
        d.tap(&SetTap::AddDevice, 0.0);
        assert_eq!(d.tap(&SetTap::PairCancel, 0.0), Some(vec![get(SetTag::PairList, "/api/pairing/devices")]));
        assert!(d.pairing.is_none());
    }

    #[test]
    fn pairing_refused_shows_the_web_s_words_and_back() {
        let mut d = Devices::default();
        d.tap(&SetTap::AddDevice, 0.0);
        d.answer(&SetTag::PairStart, Err(Refusal { status: Some(503), reason: None }), 0.0);
        let items = d.items();
        assert!(items.iter().any(|i| matches!(i, Item::Begin { testid: "pairing-qr-error", .. })));
        assert!(sets(&items).iter().any(|i| matches!(i, SetItem::Note { text, .. } if text == REFUSED)));
        assert!(sets(&items).iter().any(|i| matches!(i, SetItem::Acts { btns, .. } if btns[0].label == "Back" && btns[0].tap == SetTap::PairCancel)));
        assert!(d.next_poll().is_none(), "no polling without a code");
        d.tap(&SetTap::PairCancel, 0.0);
        assert!(sets(&d.items()).iter().any(|i| matches!(i, SetItem::Acts { btns, .. } if btns[0].testid == Some("add-device"))));
    }

    fn bt_acts(b: &Bluetooth) -> Vec<Act> {
        let items = b.items();
        let mut v = Vec::new();
        for s in sets(&items) {
            match s {
                SetItem::Acts { btns, .. } => v.extend(btns.iter().cloned()),
                SetItem::BtList(rows) => rows.iter().for_each(|r| v.extend(r.btns.iter().cloned())),
                _ => {}
            }
        }
        v
    }

    fn act<'a>(acts: &'a [Act], testid: &str) -> &'a Act {
        acts.iter().find(|a| a.testid == Some(testid)).unwrap_or_else(|| panic!("no {testid}"))
    }

    const AA: &str = "AA:BB";

    fn with_speaker(connected: bool) -> Bluetooth {
        let mut b = Bluetooth::new();
        b.poll(0.0);
        b.answer(&SetTag::Bt, Ok(json!({ "available": true, "devices": [{ "address": AA, "name": "Echo", "paired": true, "connected": connected }, { "address": "CC", "name": "New", "paired": false, "connected": false }] })), 0.0);
        b
    }

    #[test]
    fn bluetooth_polls_faster_while_scanning_and_for_16_s_after_find() {
        let mut b = Bluetooth::new();
        assert_eq!(b.next_poll(), Some(f64::MIN), "read at once");
        assert_eq!(b.poll(0.0), vec![get(SetTag::Bt, "/api/bluetooth")]);
        assert_eq!(b.next_poll(), Some(5000.0));
        b.answer(&SetTag::Bt, Ok(json!({ "available": true, "devices": [] })), 100.0);
        assert_eq!(b.next_poll(), Some(5000.0));
        assert_eq!(b.tap(&SetTap::BtScan, 1000.0), Some(vec![send(SetTag::BtAct, "POST", "/api/bluetooth/scan", Some(json!({})))]));
        assert_eq!(b.next_poll(), Some(2500.0), "every 1.5 s after Find speakers");
        assert!(sets(&b.items()).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "Put the speaker in pairing mode first")));
        b.poll(2500.0);
        assert_eq!(b.next_poll(), Some(4000.0));
        b.poll(16_900.0);
        assert_eq!(b.next_poll(), Some(17_000.0), "the hint's end wakes it");
        b.poll(17_000.0);
        assert_eq!(b.next_poll(), Some(18_400.0), "the read due from the fast run");
        b.poll(18_400.0);
        assert_eq!(b.next_poll(), Some(23_400.0), "16 s on, back to every 5 s");
        assert!(!sets(&b.items()).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "Put the speaker in pairing mode first")));
        // a scan the server says is running reads fast too
        b.answer(&SetTag::Bt, Ok(json!({ "available": true, "scanning": true, "devices": [] })), 19_000.0);
        assert_eq!(b.next_poll(), Some(20_500.0));
        assert_eq!(act(&bt_acts(&b), "bt-scan").label, "Looking for speakers…");
        assert!(act(&bt_acts(&b), "bt-scan").disabled);
    }

    #[test]
    fn bluetooth_buttons_wait_while_an_action_is_in_flight() {
        let mut b = with_speaker(false);
        assert!(bt_acts(&b).iter().all(|a| !a.disabled));
        assert_eq!(b.tap(&SetTap::BtPair("CC".into()), 0.0), Some(vec![send(SetTag::BtAct, "POST", "/api/bluetooth/pair", Some(json!({ "address": "CC" })))]));
        let acts = bt_acts(&b);
        assert!(acts.iter().all(|a| a.disabled), "{acts:?}");
        assert_eq!(act(&acts, "bt-pair-CC").label, "Pairing…");
        assert_eq!(b.tap(&SetTap::BtConnect(AA.into()), 0.0), Some(vec![]), "nothing while busy");
        assert_eq!(b.answer(&SetTag::BtAct, Ok(json!({ "ok": true })), 0.0), Some(vec![get(SetTag::Bt, "/api/bluetooth")]));
        assert!(bt_acts(&b).iter().all(|a| !a.disabled));
        assert_eq!(act(&bt_acts(&b), "bt-connect-AA:BB").label, "Connect");
        assert_eq!(b.tap(&SetTap::BtConnect(AA.into()), 0.0), Some(vec![send(SetTag::BtAct, "POST", "/api/bluetooth/connect", Some(json!({ "address": AA })))]));
        let b = with_speaker(true);
        assert_eq!(act(&bt_acts(&b), "bt-connect-AA:BB").label, "Disconnect");
    }

    #[test]
    fn forget_is_armed_for_4_s() {
        let mut b = with_speaker(false);
        assert_eq!(b.tap(&SetTap::BtForget(AA.into()), 1000.0), Some(vec![]));
        let f = act(&bt_acts(&b), "bt-forget-AA:BB").clone();
        assert_eq!((f.label.as_str(), f.look), ("Forget — sure?", ActLook::BtArmed));
        assert_eq!(b.next_poll(), Some(5000.0), "it stands down at 1 s + 4 s");
        b.poll(4999.0);
        assert_eq!(act(&bt_acts(&b), "bt-forget-AA:BB").look, ActLook::BtArmed);
        b.poll(5000.0);
        assert_eq!(act(&bt_acts(&b), "bt-forget-AA:BB").label, "Forget");
        // a tap elsewhere stands it down (its blur)
        b.tap(&SetTap::BtForget(AA.into()), 6000.0);
        b.touch(Some(&SetTap::Fold(super::super::FoldId::Logs)));
        assert_eq!(act(&bt_acts(&b), "bt-forget-AA:BB").label, "Forget");
        // the second tap forgets
        b.tap(&SetTap::BtForget(AA.into()), 6000.0);
        b.touch(Some(&SetTap::BtForget(AA.into())));
        assert_eq!(b.tap(&SetTap::BtForget(AA.into()), 6100.0), Some(vec![send(SetTag::BtAct, "POST", "/api/bluetooth/forget", Some(json!({ "address": AA })))]));
        assert_eq!(act(&bt_acts(&b), "bt-forget-AA:BB").label, "Forget");
    }

    fn codecs(b: &Bluetooth) -> Option<Codecs> {
        let items = b.items();
        sets(&items).iter().find_map(|i| if let SetItem::BtList(rows) = i { rows.iter().find_map(|r| r.codecs.clone()) } else { None })
    }

    #[test]
    fn codec_boxes_tick_the_active_one_and_say_default() {
        let mut b = Bluetooth::new();
        b.poll(0.0);
        let fx = b.answer(&SetTag::Bt, Ok(json!({ "available": true, "devices": [{ "address": AA, "name": "Echo", "paired": true, "connected": true }] })), 0.0);
        assert_eq!(fx, Some(vec![get(SetTag::BtCodec(AA.into()), "/api/bluetooth/codec?address=AA%3ABB")]), "a connected speaker's codecs, read with every status");
        assert_eq!(codecs(&b), None, "nothing until they come");
        b.answer(&SetTag::BtCodec(AA.into()), Ok(json!({ "available": ["ldac", "aptx", "sbc"], "active": "ldac", "chosen": null, "default": "ldac" })), 0.0);
        let Some(Codecs::Boxes { boxes, other, .. }) = codecs(&b) else { panic!() };
        assert_eq!(boxes.iter().map(|c| (c.label, c.on, c.default)).collect::<Vec<_>>(), vec![("LDAC", true, true), ("aptX", false, false), ("SBC", false, false)]);
        assert!(!other);
        // chosen: no "(default)"; another codec: none ticked, and it says so
        b.answer(&SetTag::BtCodec(AA.into()), Ok(json!({ "available": ["ldac", "sbc_xq"], "active": "sbc_xq", "chosen": "sbc_xq" })), 0.0);
        let Some(Codecs::Boxes { boxes, .. }) = codecs(&b) else { panic!() };
        assert_eq!(boxes.iter().map(|c| (c.label, c.on, c.default)).collect::<Vec<_>>(), vec![("LDAC", false, false), ("SBC-XQ", true, false)]);
        b.answer(&SetTag::BtCodec(AA.into()), Ok(json!({ "available": ["ldac"], "active": "other", "chosen": null })), 0.0);
        assert!(matches!(codecs(&b), Some(Codecs::Boxes { other: true, .. })));
        b.answer(&SetTag::BtCodec(AA.into()), Ok(json!({ "available": [], "active": "sbc", "chosen": null })), 0.0);
        assert_eq!(codecs(&b), Some(Codecs::Nothing));
        b.answer(&SetTag::BtCodec(AA.into()), Ok(json!({ "available": [], "active": null, "chosen": null })), 0.0);
        assert_eq!(codecs(&b), None, "no active codec: nothing shown");
        // ticking another switches; the ticked one does nothing; the boxes wait meanwhile
        b.answer(&SetTag::BtCodec(AA.into()), Ok(json!({ "available": ["ldac", "sbc"], "active": "ldac", "chosen": null })), 0.0);
        assert_eq!(b.tap(&SetTap::BtCodec { address: AA.into(), codec: "ldac".into() }, 0.0), Some(vec![]));
        assert_eq!(b.tap(&SetTap::BtCodec { address: AA.into(), codec: "sbc".into() }, 0.0), Some(vec![send(SetTag::BtCodecSet(AA.into()), "POST", "/api/bluetooth/codec", Some(json!({ "address": AA, "codec": "sbc" })))]));
        let Some(Codecs::Boxes { boxes, .. }) = codecs(&b) else { panic!() };
        assert!(boxes.iter().all(|c| c.disabled));
        assert_eq!(b.answer(&SetTag::BtCodecSet(AA.into()), Ok(json!({ "ok": true })), 0.0), Some(vec![get(SetTag::BtCodec(AA.into()), "/api/bluetooth/codec?address=AA%3ABB")]));
        // disconnected: its codecs go
        b.answer(&SetTag::Bt, Ok(json!({ "available": true, "devices": [{ "address": AA, "name": "Echo", "paired": true, "connected": false }] })), 0.0);
        assert_eq!(codecs(&b), None);
    }

    #[test]
    fn review_c_one_speaker_s_codec_switch_leaves_the_others_alone() {
        let mut b = Bluetooth::new();
        b.poll(0.0);
        b.answer(&SetTag::Bt, Ok(json!({ "available": true, "devices": [{ "address": AA, "name": "Echo", "paired": true, "connected": true }, { "address": "DD", "name": "P6", "paired": true, "connected": true }] })), 0.0);
        for a in [AA, "DD"] {
            b.answer(&SetTag::BtCodec(a.into()), Ok(json!({ "available": ["ldac", "sbc"], "active": "ldac", "chosen": null })), 0.0);
        }
        b.tap(&SetTap::BtCodec { address: AA.into(), codec: "sbc".into() }, 0.0);
        let rows = b.items();
        let boxes: Vec<(String, bool)> = sets(&rows).iter().filter_map(|i| if let SetItem::BtList(r) = i { Some(r.clone()) } else { None }).flatten().filter_map(|r| match r.codecs { Some(Codecs::Boxes { boxes, .. }) => Some((r.key.clone(), boxes.iter().all(|c| c.disabled))), _ => None }).collect();
        assert_eq!(boxes, vec![(AA.to_string(), true), ("DD".to_string(), false)]);
        assert_eq!(b.tap(&SetTap::BtCodec { address: "DD".into(), codec: "sbc".into() }, 0.0).map(|f| f.len()), Some(1), "the other still switches");
    }

    #[test]
    fn review_c_the_hint_runs_16_s_from_the_scan_s_end() {
        let mut b = Bluetooth::new();
        b.poll(0.0);
        b.answer(&SetTag::Bt, Ok(json!({ "available": true, "devices": [] })), 0.0);
        b.tap(&SetTap::BtScan, 1000.0);
        b.answer(&SetTag::Bt, Ok(json!({ "available": true, "scanning": true, "devices": [] })), 2500.0);
        // the scan ends at 14 s: the hint's 16 s start again from there
        b.answer(&SetTag::Bt, Ok(json!({ "available": true, "scanning": false, "devices": [] })), 14_000.0);
        assert!(b.next_poll().is_some_and(|t| t <= 15_500.0), "still fast");
        b.poll(29_000.0);
        assert!(sets(&b.items()).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "Put the speaker in pairing mode first")), "within 16 s of the scan's end");
        assert!(b.next_poll().is_some_and(|t| t <= 30_000.0), "the hint's end is a wake: {:?}", b.next_poll());
    }

    #[test]
    fn review_c_no_codec_to_choose_is_a_plain_line() {
        let mut b = with_speaker(true);
        b.answer(&SetTag::BtCodec(AA.into()), Ok(json!({ "available": [], "active": "sbc", "chosen": null })), 0.0);
        let laid = crate::panels::kit::layout(&crate::geom::metrics(1600.0, 720.0, 1.0, "auto"), &b.items(), crate::panels::kit::Density::Normal, &mut crate::text::Text::new(1.0), "x");
        let row = laid.ops.iter().find_map(|o| if let crate::panels::kit::Op::El { testid: "bt-paired-AA:BB", r, .. } = o { Some(*r) } else { None }).unwrap();
        // one 16 px line at the face's own line height (1.2 is Helvetica's; the Pi's Liberation Sans is ~1.15)
        assert!((row.h - (40.0 + 8.0 + 16.0 * crate::text::normal_lh())).abs() < 0.5, "{row:?}");
    }

    fn error(b: &Bluetooth) -> Option<String> {
        let items = b.items();
        sets(&items).iter().find_map(|i| if let SetItem::Para { text, look: ParaLook::Bad, .. } = i { Some(text.clone()) } else { None })
    }

    #[test]
    fn a_bluetooth_failure_says_the_server_s_words_or_try_again() {
        let mut b = with_speaker(false);
        let fail = |b: &mut Bluetooth, status: Option<u16>, reason: Option<&str>| {
            b.tap(&SetTap::BtConnect(AA.into()), 0.0);
            b.answer(&SetTag::BtAct, Err(Refusal { status, reason: reason.map(str::to_string) }), 0.0);
            error(b)
        };
        assert_eq!(fail(&mut b, Some(409), Some("The Echo is switched off")).as_deref(), Some("The Echo is switched off"));
        assert_eq!(fail(&mut b, Some(503), Some("No adapter")).as_deref(), Some("No adapter"));
        assert_eq!(fail(&mut b, Some(409), None).as_deref(), Some(NO_ANSWER));
        assert_eq!(fail(&mut b, Some(500), Some("stack trace")).as_deref(), Some(NO_ANSWER));
        assert_eq!(fail(&mut b, None, None).as_deref(), Some(NO_ANSWER));
        // the next action clears it
        b.tap(&SetTap::BtConnect(AA.into()), 0.0);
        assert_eq!(error(&b), None);
        // a codec switch refused says so too
        let mut b = with_speaker(true);
        b.answer(&SetTag::BtCodec(AA.into()), Ok(json!({ "available": ["ldac", "sbc"], "active": "ldac", "chosen": null })), 0.0);
        b.tap(&SetTap::BtCodec { address: AA.into(), codec: "sbc".into() }, 0.0);
        b.answer(&SetTag::BtCodecSet(AA.into()), Err(Refusal { status: Some(409), reason: Some("Not now".into()) }), 0.0);
        assert_eq!(error(&b).as_deref(), Some("Not now"));
        // the first read failing: unavailable; a later one failing keeps what is shown
        let mut b = Bluetooth::new();
        b.poll(0.0);
        b.answer(&SetTag::Bt, Err(Refusal::default()), 0.0);
        assert!(sets(&b.items()).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "Bluetooth isn't available on this machine")));
        let mut b = with_speaker(false);
        b.answer(&SetTag::Bt, Err(Refusal::default()), 0.0);
        assert!(sets(&b.items()).iter().any(|i| matches!(i, SetItem::BtList(_))));
        // what the server says when it is unavailable, and the adapter line
        let mut b = Bluetooth::new();
        b.answer(&SetTag::Bt, Ok(json!({ "available": false, "error": "BlueZ is not running", "devices": [] })), 0.0);
        assert!(sets(&b.items()).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "BlueZ is not running")));
        b.answer(&SetTag::Bt, Ok(json!({ "available": true, "adapter": { "powered": true, "bus": "usb" }, "devices": [] })), 0.0);
        let items = b.items();
        assert!(sets(&items).iter().any(|i| matches!(i, SetItem::Para { text, testid: Some("bt-adapter"), .. } if text == "USB Bluetooth adapter — LDAC by default")));
        assert!(sets(&items).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "No speakers paired yet.")));
    }
}
