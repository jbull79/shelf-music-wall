//! Settings > Sonos: each speaker's sound, as the Sonos app sets it — a preset, bass and treble,
//! loudness and crossfade, and a soundbar's night sound and speech enhancement. Built from the
//! settings kit as the Network fold is; a change is sent at once and the fold shows what the
//! speaker answers with.

use super::kit::{Ctl, ParaLook, SetItem};
use super::{SetTag, SetTap, Slider};
use crate::panels::kit::Item;
use crate::panels::{Effect, Tag};
use crate::server::http::{enc, Refusal};

pub const NONE: &str = "No Sonos speakers found on this network.";
pub const NO_ANSWER: &str = "The speaker didn't answer — try again";
pub const UNREADABLE: &str = "Couldn't look for Sonos speakers just now.";
/// Speakers come and go: read every 10 s while the fold is open.
pub const POLL_MS: f64 = 10_000.0;
/// The most speakers shown: their test ids live for the life of the wall.
pub const MAX_SPEAKERS: usize = 32;
/// Bass and treble run -10..10, as Sonos's own.
pub const EQ_MIN: i32 = -10;
pub const EQ_MAX: i32 = 10;

/// A speaker's slider.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Knob {
    Bass,
    Treble,
}

impl Knob {
    fn key(self) -> &'static str {
        match self {
            Knob::Bass => "bass",
            Knob::Treble => "treble",
        }
    }
}

/// A speaker's on/off setting.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Switch {
    Loudness,
    Crossfade,
    Night,
    Speech,
}

impl Switch {
    fn key(self) -> &'static str {
        match self {
            Switch::Loudness => "loudness",
            Switch::Crossfade => "crossfade",
            Switch::Night => "nightMode",
            Switch::Speech => "speech",
        }
    }
}

/// A preset (api SonosPreset): bass, treble and loudness together.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Preset {
    pub id: String,
    pub name: String,
    pub bass: i32,
    pub treble: i32,
    pub loudness: bool,
}

/// A speaker's sound (api SonosSound); `error` alone when it is not answering.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Speaker {
    pub id: String,
    pub room: String,
    pub model: String,
    pub ok: bool,
    pub error: Option<String>,
    pub bass: i32,
    pub treble: i32,
    pub loudness: bool,
    pub crossfade: bool,
    /// None when the speaker has no such setting (only soundbars do).
    pub night: Option<bool>,
    pub speech: Option<bool>,
    /// The preset its values match exactly; None is "Custom".
    pub preset: Option<String>,
}

fn eq(v: &serde_json::Value) -> i32 {
    v.as_i64().unwrap_or(0).clamp(EQ_MIN as i64, EQ_MAX as i64) as i32
}

impl Speaker {
    pub fn from(v: &serde_json::Value) -> Option<Speaker> {
        let s = |x: &serde_json::Value| x.as_str().map(str::to_string);
        Some(Speaker {
            id: s(&v["id"])?,
            room: s(&v["room"]).unwrap_or_default(),
            model: s(&v["model"]).unwrap_or_default(),
            ok: v["ok"].as_bool().unwrap_or(false),
            error: s(&v["error"]),
            bass: eq(&v["bass"]),
            treble: eq(&v["treble"]),
            loudness: v["loudness"].as_bool().unwrap_or(false),
            crossfade: v["crossfade"].as_bool().unwrap_or(false),
            night: v["nightMode"].as_bool(),
            speech: v["speech"].as_bool(),
            preset: s(&v["preset"]),
        })
    }
}

impl Preset {
    pub fn from(v: &serde_json::Value) -> Option<Preset> {
        Some(Preset { id: v["id"].as_str()?.into(), name: v["name"].as_str().unwrap_or_default().into(), bass: eq(&v["bass"]), treble: eq(&v["treble"]), loudness: v["loudness"].as_bool().unwrap_or(false) })
    }
}

/// Bass or treble as the readout says it: "+4", "0", "−3".
pub fn signed(v: i32) -> String {
    match v {
        1.. => format!("+{v}"),
        0 => "0".into(),
        _ => format!("\u{2212}{}", -v),
    }
}

/// A refused change's words: the server's own, else "try again".
fn failure_words(r: &Refusal) -> String {
    match (r.status, &r.reason) {
        (Some(400 | 404 | 409), Some(w)) => w.clone(),
        _ => NO_ANSWER.into(),
    }
}

/// A body of one key.
fn one(k: &str, v: serde_json::Value) -> serde_json::Value {
    serde_json::Value::Object([(k.to_string(), v)].into_iter().collect())
}

fn get() -> Effect {
    Effect::Get { tag: Tag::Settings(SetTag::Sonos), path: "/api/sonos/sound".into() }
}

fn put(id: &str, body: serde_json::Value) -> Effect {
    Effect::Send { tag: Tag::Settings(SetTag::SonosPut(id.into())), method: "PUT", path: format!("/api/sonos/sound/{}", enc(id)), body: Some(body) }
}

/// Settings > Sonos, while its fold is open.
#[derive(Clone, Debug, Default)]
pub struct Sonos {
    /// None: "Looking…".
    speakers: Option<Vec<Speaker>>,
    presets: Vec<Preset>,
    /// The first read failed.
    unreadable: bool,
    /// A refused change's words, by speaker id.
    errors: Vec<(String, String)>,
    /// The value under the finger, ahead of the speaker.
    dragged: Option<(String, Knob, i32)>,
    /// Changes still out: a read meanwhile may predate them, so it is not shown.
    out: usize,
    pub poll_at: Option<f64>,
    /// A read is out: the next waits for it.
    reading: bool,
}

impl Sonos {
    /// As the fold opens: read at once.
    pub fn new() -> Sonos {
        Sonos { poll_at: Some(f64::MIN), ..Default::default() }
    }

    fn speaker_mut(&mut self, id: &str) -> Option<&mut Speaker> {
        self.speakers.as_mut()?.iter_mut().find(|s| s.id == id && s.ok)
    }

    /// A change, shown at once and sent: the preset is worked out as the server does, its answer
    /// has the last word.
    fn change(&mut self, id: &str, body: serde_json::Value) -> Vec<Effect> {
        let presets = self.presets.clone();
        let Some(s) = self.speaker_mut(id) else { return Vec::new() };
        let b = |k: &str| body[k].as_bool();
        if let Some(p) = body["preset"].as_str().and_then(|p| presets.iter().find(|x| x.id == p)) {
            (s.bass, s.treble, s.loudness) = (p.bass, p.treble, p.loudness);
        }
        s.bass = body["bass"].as_i64().map_or(s.bass, |v| v as i32);
        s.treble = body["treble"].as_i64().map_or(s.treble, |v| v as i32);
        s.loudness = b("loudness").unwrap_or(s.loudness);
        s.crossfade = b("crossfade").unwrap_or(s.crossfade);
        s.night = b("nightMode").or(s.night);
        s.speech = b("speech").or(s.speech);
        s.preset = presets.iter().find(|p| (p.bass, p.treble, p.loudness) == (s.bass, s.treble, s.loudness)).map(|p| p.id.clone());
        self.errors.retain(|(e, _)| e != id);
        self.out += 1;
        vec![put(id, body)]
    }

    pub fn tap(&mut self, t: &SetTap) -> Option<Vec<Effect>> {
        Some(match t {
            SetTap::SonosPreset { id, preset } => {
                let same = self.speakers.iter().flatten().any(|s| &s.id == id && s.preset.as_ref() == Some(preset));
                if same {
                    return Some(Vec::new());
                }
                self.change(id, serde_json::json!({ "preset": preset }))
            }
            SetTap::SonosSwitch { id, switch, on } => {
                let now = self.speakers.iter().flatten().find(|s| &s.id == id).and_then(|s| match switch {
                    Switch::Loudness => Some(s.loudness),
                    Switch::Crossfade => Some(s.crossfade),
                    Switch::Night => s.night,
                    Switch::Speech => s.speech,
                });
                if now == Some(*on) {
                    return Some(Vec::new());
                }
                self.change(id, one(switch.key(), serde_json::json!(on)))
            }
            _ => return None,
        })
    }

    /// The finger on a speaker's slider at `frac`: shown as it moves, sent as it lifts.
    pub fn slide(&mut self, id: &str, knob: Knob, frac: f32, end: bool) -> Vec<Effect> {
        let v = (EQ_MIN as f32 + frac.clamp(0.0, 1.0) * (EQ_MAX - EQ_MIN) as f32).round() as i32;
        if !end {
            self.dragged = Some((id.into(), knob, v));
            return Vec::new();
        }
        self.dragged = None;
        let now = self.speakers.iter().flatten().find(|s| s.id == id).map(|s| if knob == Knob::Bass { s.bass } else { s.treble });
        if now.is_none_or(|n| n == v) {
            return Vec::new();
        }
        self.change(id, one(knob.key(), serde_json::json!(v)))
    }

    pub fn answer(&mut self, tag: &SetTag, r: Result<serde_json::Value, Refusal>) -> Option<Vec<Effect>> {
        Some(match tag {
            SetTag::Sonos => {
                self.reading = false;
                match r {
                    Ok(_) if self.out > 0 => {}
                    Ok(v) => {
                        let speakers: Vec<Speaker> = v["speakers"].as_array().map(|a| a.iter().take(MAX_SPEAKERS).filter_map(Speaker::from).collect()).unwrap_or_default();
                        self.presets = v["presets"].as_array().map(|a| a.iter().filter_map(Preset::from).collect()).unwrap_or_default();
                        self.errors.retain(|(id, _)| speakers.iter().any(|s| &s.id == id));
                        self.speakers = Some(speakers);
                        self.unreadable = false;
                    }
                    // only the first read failing says so; later, what was read stays
                    Err(_) => self.unreadable = self.speakers.is_none(),
                }
                Vec::new()
            }
            SetTag::SonosPut(id) => {
                self.out = self.out.saturating_sub(1);
                match r {
                    Ok(v) => {
                        if let (Some(s), Some(list)) = (Speaker::from(&v), self.speakers.as_mut()) {
                            if let Some(at) = list.iter_mut().find(|x| x.id == s.id) {
                                *at = s;
                            }
                        }
                        Vec::new()
                    }
                    // refused: say so under that speaker and read what it is now
                    Err(e) => {
                        self.errors.retain(|(x, _)| x != id);
                        self.errors.push((id.clone(), failure_words(&e)));
                        if std::mem::replace(&mut self.reading, true) {
                            Vec::new()
                        } else {
                            vec![get()]
                        }
                    }
                }
            }
            _ => return None,
        })
    }

    pub fn poll(&mut self, now: f64) -> Vec<Effect> {
        if self.poll_at.is_some_and(|t| t <= now) {
            self.poll_at = Some(now + POLL_MS);
            if !self.reading {
                self.reading = true;
                return vec![get()];
            }
        }
        Vec::new()
    }

    /// A Row of On and Off pills for one of a speaker's switches.
    fn switch(label: &str, what: &str, i: usize, id: &str, switch: Switch, on: bool) -> Item {
        let testid = super::leak(format!("sonos-{what}-{i}"));
        let pill = |v: bool, word: &str| Ctl::Pill {
            label: word.into(),
            testid: Some(super::leak(format!("{testid}-{}", if v { "on" } else { "off" }))),
            active: on == v,
            tap: SetTap::SonosSwitch { id: id.into(), switch, on: v },
        };
        Item::Set(SetItem::Row { testid: Some(testid), label: label.into(), hint: None, ctls: vec![pill(true, "On"), pill(false, "Off")] })
    }

    fn range(&self, label: &str, i: usize, s: &Speaker, knob: Knob) -> Item {
        let what = knob.key();
        let v = match &self.dragged {
            Some((id, k, v)) if *id == s.id && *k == knob => *v,
            _ => if knob == Knob::Bass { s.bass } else { s.treble },
        };
        let testid = super::leak(format!("sonos-{what}-{i}"));
        let ctl = Ctl::Range { testid, value: v as f32, min: EQ_MIN as f32, max: EQ_MAX as f32, readout: signed(v), slider: Slider::Sonos { id: s.id.clone(), knob } };
        Item::Set(SetItem::Row { testid: Some(super::leak(format!("sonos-{what}-row-{i}"))), label: label.into(), hint: None, ctls: vec![ctl] })
    }

    /// A speaker's part of the fold; `i` its place in the list. Its test ids come from that place,
    /// never its room: test ids are leaked for the life of the wall.
    fn speaker(&self, i: usize, s: &Speaker) -> Vec<Item> {
        let mut v = vec![
            Item::Begin { testid: super::leak(format!("sonos-speaker-{i}")), key: s.id.clone(), state: vec![("room", s.room.clone())] },
            Item::Set(SetItem::Sub { text: s.room.clone(), first: i == 0 }),
        ];
        if !s.model.is_empty() {
            v.push(Item::Set(SetItem::Para { text: s.model.clone(), testid: Some(super::leak(format!("sonos-model-{i}"))), look: ParaLook::Small }));
        }
        if !s.ok {
            let e = s.error.clone().unwrap_or_else(|| NO_ANSWER.into());
            v.push(Item::Set(SetItem::Para { text: e, testid: Some(super::leak(format!("sonos-unreachable-{i}"))), look: ParaLook::Plain }));
            v.push(Item::End);
            return v;
        }
        let mut pills: Vec<Ctl> = self
            .presets
            .iter()
            .map(|p| Ctl::Pill { label: p.name.clone(), testid: Some(super::leak(format!("sonos-preset-{i}-{}", p.id))), active: s.preset.as_ref() == Some(&p.id), tap: SetTap::SonosPreset { id: s.id.clone(), preset: p.id.clone() } })
            .collect();
        // values no preset matches: shown, not chosen
        if s.preset.is_none() {
            pills.push(Ctl::Pill { label: "Custom".into(), testid: Some(super::leak(format!("sonos-preset-{i}-custom"))), active: true, tap: SetTap::Inert });
        }
        v.push(Item::Set(SetItem::Row { testid: Some(super::leak(format!("sonos-presets-{i}"))), label: "Sound".into(), hint: None, ctls: pills }));
        v.push(self.range("Bass", i, s, Knob::Bass));
        v.push(self.range("Treble", i, s, Knob::Treble));
        v.push(Sonos::switch("Loudness", "loudness", i, &s.id, Switch::Loudness, s.loudness));
        v.push(Sonos::switch("Crossfade", "crossfade", i, &s.id, Switch::Crossfade, s.crossfade));
        if let Some(on) = s.night {
            v.push(Sonos::switch("Night sound", "night", i, &s.id, Switch::Night, on));
        }
        if let Some(on) = s.speech {
            v.push(Sonos::switch("Speech enhancement", "speech", i, &s.id, Switch::Speech, on));
        }
        if let Some((_, e)) = self.errors.iter().find(|(id, _)| *id == s.id) {
            v.push(Item::Set(SetItem::Para { text: e.clone(), testid: Some(super::leak(format!("sonos-error-{i}"))), look: ParaLook::Bad }));
        }
        v.push(Item::End);
        v
    }

    pub fn items(&self) -> Vec<Item> {
        let plain = |t: &str, testid: &'static str| vec![Item::Set(SetItem::Para { text: t.into(), testid: Some(testid), look: ParaLook::Plain })];
        let Some(list) = &self.speakers else {
            return if self.unreadable { plain(UNREADABLE, "sonos-unreadable") } else { plain("Looking…", "sonos-looking") };
        };
        if list.is_empty() {
            return plain(NONE, "sonos-none");
        }
        list.iter().enumerate().flat_map(|(i, s)| self.speaker(i, s)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const KITCHEN: &str = "sonos:RINCON_000E58A0B1C201400";
    const LOUNGE: &str = "sonos:RINCON_48A6B8C0D1E201400";
    const LANDING: &str = "sonos:RINCON_5CAAFD0F1E2D01400";

    fn presets() -> serde_json::Value {
        json!([
            { "id": "flat", "name": "Flat", "bass": 0, "treble": 0, "loudness": false },
            { "id": "bass", "name": "More bass", "bass": 5, "treble": 0, "loudness": true },
            { "id": "bright", "name": "Bright", "bass": 0, "treble": 4, "loudness": false },
            { "id": "warm", "name": "Warm", "bass": 3, "treble": -2, "loudness": true },
            { "id": "night", "name": "Late night", "bass": -4, "treble": 2, "loudness": false },
        ])
    }

    fn kitchen() -> serde_json::Value {
        json!({ "id": KITCHEN, "room": "Kitchen", "model": "Sonos One", "ok": true, "bass": 4, "treble": -3, "loudness": true, "crossfade": false, "nightMode": null, "speech": null, "preset": null })
    }

    fn lounge() -> serde_json::Value {
        json!({ "id": LOUNGE, "room": "Lounge", "model": "Sonos Beam", "ok": true, "bass": 0, "treble": 0, "loudness": false, "crossfade": true, "nightMode": false, "speech": true, "preset": "flat" })
    }

    fn landing() -> serde_json::Value {
        json!({ "id": LANDING, "room": "Landing", "model": "Sonos Era 100", "ok": false, "error": "That speaker isn't responding" })
    }

    fn with(speakers: serde_json::Value) -> Sonos {
        let mut s = Sonos::new();
        s.poll(0.0);
        s.answer(&SetTag::Sonos, Ok(json!({ "speakers": speakers, "presets": presets() })));
        s
    }

    fn sets(items: &[Item]) -> Vec<&SetItem> {
        items.iter().filter_map(|i| if let Item::Set(s) = i { Some(s) } else { None }).collect()
    }

    fn para(s: &Sonos, testid: &str) -> Option<String> {
        s.items().iter().find_map(|i| match i {
            Item::Set(SetItem::Para { text, testid: Some(t), .. }) if *t == testid => Some(text.clone()),
            _ => None,
        })
    }

    fn rows(s: &Sonos) -> Vec<&'static str> {
        sets(&s.items()).iter().filter_map(|x| if let SetItem::Row { testid, .. } = x { *testid } else { None }).collect()
    }

    fn ctls(s: &Sonos, row: &str) -> Vec<Ctl> {
        sets(&s.items()).iter().find_map(|x| match x {
            SetItem::Row { testid: Some(t), ctls, .. } if *t == row => Some(ctls.clone()),
            _ => None,
        }).unwrap_or_default()
    }

    /// A row's pills: label, lit, tap.
    fn pills(s: &Sonos, row: &str) -> Vec<(String, bool, SetTap)> {
        ctls(s, row).into_iter().filter_map(|c| if let Ctl::Pill { label, active, tap, .. } = c { Some((label, active, tap)) } else { None }).collect()
    }

    fn range(s: &Sonos, row: &str) -> (f32, String, Slider) {
        ctls(s, row).into_iter().find_map(|c| if let Ctl::Range { value, readout, slider, .. } = c { Some((value, readout, slider)) } else { None }).unwrap()
    }

    fn put_(id: &str, body: serde_json::Value) -> Effect {
        Effect::Send { tag: Tag::Settings(SetTag::SonosPut(id.into())), method: "PUT", path: format!("/api/sonos/sound/{}", enc(id)), body: Some(body) }
    }

    #[test]
    fn the_fold_sits_between_bluetooth_and_network() {
        use super::super::FoldId;
        let at = |f| FoldId::ALL.iter().position(|x| *x == f).unwrap();
        assert_eq!(at(FoldId::Sonos), at(FoldId::Bluetooth) + 1);
        assert_eq!(at(FoldId::Network), at(FoldId::Sonos) + 1);
        assert_eq!(FoldId::Sonos.testid(), "fold-sonos");
        assert_eq!(FoldId::Sonos.title(), "Sonos");
    }

    #[test]
    fn it_reads_at_once_then_every_10_s() {
        let mut s = Sonos::new();
        assert_eq!(s.poll_at, Some(f64::MIN));
        assert_eq!(s.poll(0.0), vec![get()]);
        assert_eq!(s.poll(10_000.0), vec![], "a read is out");
        s.answer(&SetTag::Sonos, Ok(json!({ "speakers": [], "presets": presets() })));
        assert_eq!(s.poll(19_999.0), vec![]);
        assert_eq!(s.poll(20_000.0), vec![get()]);
    }

    #[test]
    fn the_answer_is_read_speakers_and_presets_in_order() {
        let s = with(json!([kitchen(), lounge(), landing()]));
        let list = s.speakers.clone().unwrap();
        assert_eq!(list.iter().map(|x| x.room.as_str()).collect::<Vec<_>>(), ["Kitchen", "Lounge", "Landing"]);
        assert_eq!(list[0], Speaker { id: KITCHEN.into(), room: "Kitchen".into(), model: "Sonos One".into(), ok: true, error: None, bass: 4, treble: -3, loudness: true, crossfade: false, night: None, speech: None, preset: None });
        assert_eq!((list[1].night, list[1].speech, list[1].preset.as_deref()), (Some(false), Some(true), Some("flat")));
        assert_eq!((list[2].ok, list[2].error.as_deref()), (false, Some("That speaker isn't responding")));
        assert_eq!(s.presets.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["Flat", "More bass", "Bright", "Warm", "Late night"]);
        assert_eq!(s.presets[3], Preset { id: "warm".into(), name: "Warm".into(), bass: 3, treble: -2, loudness: true });
    }

    #[test]
    fn no_speakers_says_so_in_a_line() {
        let s = with(json!([]));
        let items = s.items();
        assert_eq!(items.len(), 1);
        assert_eq!(para(&s, "sonos-none").as_deref(), Some(NONE));
        assert_eq!(para(&Sonos::new(), "sonos-looking").as_deref(), Some("Looking…"));
        let mut s = Sonos::new();
        s.poll(0.0);
        s.answer(&SetTag::Sonos, Err(Refusal::default()));
        assert_eq!(para(&s, "sonos-unreadable").as_deref(), Some(UNREADABLE), "the first read failing");
    }

    #[test]
    fn a_plain_speaker_has_presets_sliders_and_two_switches() {
        let s = with(json!([kitchen()]));
        assert_eq!(rows(&s), ["sonos-presets-0", "sonos-bass-row-0", "sonos-treble-row-0", "sonos-loudness-0", "sonos-crossfade-0"]);
        assert!(sets(&s.items()).contains(&&SetItem::Sub { text: "Kitchen".into(), first: true }));
        assert_eq!(para(&s, "sonos-model-0").as_deref(), Some("Sonos One"));
        assert_eq!(range(&s, "sonos-bass-row-0"), (4.0, "+4".into(), Slider::Sonos { id: KITCHEN.into(), knob: Knob::Bass }));
        assert_eq!(range(&s, "sonos-treble-row-0").1, "\u{2212}3");
        let lit = |row| pills(&s, row).iter().map(|p| (p.0.clone(), p.1)).collect::<Vec<_>>();
        assert_eq!(lit("sonos-loudness-0"), [("On".into(), true), ("Off".into(), false)]);
        assert_eq!(lit("sonos-crossfade-0"), [("On".into(), false), ("Off".into(), true)]);
    }

    #[test]
    fn a_soundbar_has_night_sound_and_speech_enhancement_too() {
        let s = with(json!([kitchen(), lounge()]));
        assert_eq!(&rows(&s)[5..], ["sonos-presets-1", "sonos-bass-row-1", "sonos-treble-row-1", "sonos-loudness-1", "sonos-crossfade-1", "sonos-night-1", "sonos-speech-1"]);
        assert!(sets(&s.items()).contains(&&SetItem::Sub { text: "Lounge".into(), first: false }));
        assert_eq!(pills(&s, "sonos-speech-1")[0], ("On".into(), true, SetTap::SonosSwitch { id: LOUNGE.into(), switch: Switch::Speech, on: true }));
        assert!(sets(&s.items()).iter().any(|x| matches!(x, SetItem::Row { label, .. } if label == "Night sound")));
        assert!(sets(&s.items()).iter().any(|x| matches!(x, SetItem::Row { label, .. } if label == "Speech enhancement")));
    }

    #[test]
    fn an_unreachable_speaker_shows_its_room_and_why_and_no_controls() {
        let s = with(json!([landing()]));
        assert!(rows(&s).is_empty());
        assert!(sets(&s.items()).contains(&&SetItem::Sub { text: "Landing".into(), first: true }));
        assert_eq!(para(&s, "sonos-unreachable-0").as_deref(), Some("That speaker isn't responding"));
    }

    #[test]
    fn the_matching_preset_is_lit_and_custom_shows_when_none_is() {
        let s = with(json!([kitchen(), lounge()]));
        let custom = pills(&s, "sonos-presets-0");
        assert_eq!(custom.iter().map(|p| p.0.as_str()).collect::<Vec<_>>(), ["Flat", "More bass", "Bright", "Warm", "Late night", "Custom"]);
        assert!(custom.iter().all(|p| p.1 == (p.0 == "Custom")), "only Custom lit");
        assert_eq!(custom[5].2, SetTap::Inert, "Custom is not a choice");
        let flat = pills(&s, "sonos-presets-1");
        assert_eq!(flat.len(), 5, "no Custom when a preset matches");
        assert!(flat[0].1 && flat[1..].iter().all(|p| !p.1));
    }

    #[test]
    fn a_preset_tap_sends_it_and_shows_it_at_once() {
        let mut s = with(json!([kitchen()]));
        let tap = SetTap::SonosPreset { id: KITCHEN.into(), preset: "warm".into() };
        assert_eq!(s.tap(&tap), Some(vec![put_(KITCHEN, json!({ "preset": "warm" }))]));
        assert_eq!(range(&s, "sonos-bass-row-0").1, "+3");
        assert!(pills(&s, "sonos-presets-0").iter().any(|p| p.0 == "Warm" && p.1));
        assert_eq!(s.tap(&tap), Some(vec![]), "already Warm");
        assert_eq!(put_(KITCHEN, json!({})), Effect::Send { tag: Tag::Settings(SetTag::SonosPut(KITCHEN.into())), method: "PUT", path: "/api/sonos/sound/sonos%3ARINCON_000E58A0B1C201400".into(), body: Some(json!({})) });
    }

    #[test]
    fn a_switch_sends_its_one_key() {
        let mut s = with(json!([lounge()]));
        assert_eq!(s.tap(&SetTap::SonosSwitch { id: LOUNGE.into(), switch: Switch::Night, on: true }), Some(vec![put_(LOUNGE, json!({ "nightMode": true }))]));
        assert_eq!(s.tap(&SetTap::SonosSwitch { id: LOUNGE.into(), switch: Switch::Crossfade, on: true }), Some(vec![]), "already on");
        assert_eq!(s.tap(&SetTap::SonosSwitch { id: LOUNGE.into(), switch: Switch::Loudness, on: true }), Some(vec![put_(LOUNGE, json!({ "loudness": true }))]));
        assert!(pills(&s, "sonos-presets-0").iter().any(|p| p.0 == "Custom"), "flat with loudness is no preset");
    }

    #[test]
    fn a_slider_shows_the_finger_and_sends_on_the_lift() {
        let mut s = with(json!([kitchen()]));
        assert_eq!(s.slide(KITCHEN, Knob::Bass, 0.0, false), vec![]);
        assert_eq!(range(&s, "sonos-bass-row-0").1, "\u{2212}10");
        assert_eq!(s.slide(KITCHEN, Knob::Bass, 0.81, false), vec![], "nothing sent while it moves");
        assert_eq!(range(&s, "sonos-bass-row-0").1, "+6");
        assert_eq!(s.slide(KITCHEN, Knob::Bass, 0.81, true), vec![put_(KITCHEN, json!({ "bass": 6 }))]);
        assert_eq!(range(&s, "sonos-bass-row-0").0, 6.0, "held where it was let go");
        // let go where it was: nothing to send
        assert_eq!(s.slide(KITCHEN, Knob::Treble, 0.35, true), vec![], "treble is -3 already");
        assert_eq!(s.slide(KITCHEN, Knob::Treble, 0.5, true), vec![put_(KITCHEN, json!({ "treble": 0 }))]);
    }

    #[test]
    fn the_put_answer_replaces_that_speaker() {
        let mut s = with(json!([kitchen(), lounge()]));
        s.slide(KITCHEN, Knob::Bass, 1.0, true);
        let mut back = kitchen();
        back["bass"] = json!(9);
        back["loudness"] = json!(false);
        assert_eq!(s.answer(&SetTag::SonosPut(KITCHEN.into()), Ok(back)), Some(vec![]));
        assert_eq!(range(&s, "sonos-bass-row-0").1, "+9", "the speaker's word, not ours");
        assert_eq!(pills(&s, "sonos-loudness-0")[1].1, true);
        assert_eq!(range(&s, "sonos-bass-row-1").1, "0", "the other speaker untouched");
    }

    #[test]
    fn a_read_while_a_change_is_out_is_not_shown() {
        let mut s = with(json!([kitchen()]));
        s.slide(KITCHEN, Knob::Bass, 1.0, true);
        s.poll(10_000.0);
        s.answer(&SetTag::Sonos, Ok(json!({ "speakers": [kitchen()], "presets": presets() })));
        assert_eq!(range(&s, "sonos-bass-row-0").1, "+10", "the read may predate the change");
        s.answer(&SetTag::SonosPut(KITCHEN.into()), Ok(json!({ "id": KITCHEN, "room": "Kitchen", "model": "Sonos One", "ok": true, "bass": 10, "treble": -3, "loudness": true, "crossfade": false, "nightMode": null, "speech": null, "preset": null })));
        s.answer(&SetTag::Sonos, Ok(json!({ "speakers": [], "presets": presets() })));
        assert_eq!(para(&s, "sonos-none").as_deref(), Some(NONE), "reads count again");
    }

    #[test]
    fn a_refused_change_says_why_under_its_speaker_and_reads_again() {
        let mut s = with(json!([kitchen(), lounge()]));
        s.tap(&SetTap::SonosPreset { id: LOUNGE.into(), preset: "night".into() });
        let fx = s.answer(&SetTag::SonosPut(LOUNGE.into()), Err(Refusal { status: Some(409), reason: Some("That speaker isn't responding".into()) }));
        assert_eq!(fx, Some(vec![get()]));
        assert_eq!(para(&s, "sonos-error-1").as_deref(), Some("That speaker isn't responding"));
        assert!(para(&s, "sonos-error-0").is_none());
        s.answer(&SetTag::Sonos, Ok(json!({ "speakers": [kitchen(), lounge()], "presets": presets() })));
        assert!(pills(&s, "sonos-presets-1")[0].1, "back to what the speaker says: Flat");
        assert_eq!(para(&s, "sonos-error-1").as_deref(), Some("That speaker isn't responding"), "kept until the next change");
        s.tap(&SetTap::SonosSwitch { id: LOUNGE.into(), switch: Switch::Speech, on: false });
        assert!(para(&s, "sonos-error-1").is_none());
        // no words from the server: try again
        s.answer(&SetTag::SonosPut(LOUNGE.into()), Err(Refusal { status: Some(500), reason: Some("trace".into()) }));
        assert_eq!(para(&s, "sonos-error-1").as_deref(), Some(NO_ANSWER));
    }

    #[test]
    fn settings_sends_a_held_finger_to_the_slider_it_pressed() {
        use super::super::{FoldId, Settings};
        let (mut st, _) = Settings::open();
        st.tap(SetTap::Fold(FoldId::Sonos));
        assert!(st.poll(0.0).contains(&get()));
        st.answer(SetTag::Sonos, Ok(json!({ "speakers": [kitchen()], "presets": presets() })));
        // the app hands the press to touch, then the moves to tap
        st.touch(Some(&SetTap::SlideAt { x0: 0.0, w: 100.0, slider: Slider::Sonos { id: KITCHEN.into(), knob: Knob::Treble } }));
        assert_eq!(st.tap(SetTap::Slide { frac: 0.75, end: false, now: 0.0 }), vec![]);
        assert!(!st.slider_focus, "the arrow keys stay the spine width's");
        assert_eq!(st.tap(SetTap::Slide { frac: 0.75, end: true, now: 0.0 }), vec![put_(KITCHEN, json!({ "treble": 5 }))]);
        assert_eq!(st.slider, Slider::SpineWidth, "lifted: the next press says where it is");
        assert!(st.next_poll().is_some_and(|t| t <= POLL_MS));
        st.tap(SetTap::Fold(FoldId::Sonos));
        assert!(st.sonos.is_none(), "closed with its fold");
    }

    #[test]
    fn readouts_are_signed() {
        assert_eq!([4, 0, -3, 10].map(signed), ["+4", "0", "\u{2212}3", "+10"]);
    }

    #[test]
    fn every_state_lays_out_on_the_wall_with_its_test_ids() {
        use crate::panels::kit::{layout, Density, Op};
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let s = with(json!([kitchen(), lounge(), landing()]));
        let laid = layout(&m, &s.items(), Density::Normal, &mut crate::text::Text::new(1.0), "x");
        let shown: Vec<&'static str> = laid.ops.iter().filter_map(|o| if let Op::El { testid, .. } = o { Some(*testid) } else { None }).collect();
        for want in ["sonos-speaker-0", "sonos-preset-0-flat", "sonos-preset-0-custom", "sonos-bass-0", "sonos-treble-0", "sonos-loudness-0-on", "sonos-crossfade-0", "sonos-night-1", "sonos-speech-1-off", "sonos-unreachable-2"] {
            assert!(shown.contains(&want), "{want} missing from {shown:?}");
        }
        // a press on the bass track holds the finger for that speaker's bass
        let at = laid.hits.iter().find_map(|(_, t)| match t {
            crate::panels::PanelTap::Settings(SetTap::SlideAt { slider, .. }) => Some(slider.clone()),
            _ => None,
        });
        assert_eq!(at, Some(Slider::Sonos { id: KITCHEN.into(), knob: Knob::Bass }));
    }
}
