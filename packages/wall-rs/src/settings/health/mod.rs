//! Settings > Maintenance > How the wall is doing (inventory 4.1; web SystemHealth.tsx,
//! health.ts, TrendChart.tsx).

pub mod series;
pub mod chart;

use super::kit::{Act, ActLook, ParaLook, SetItem};
use super::{SetTag, SetTap};
use crate::panels::kit::Item;
use crate::panels::{Effect, Tag};
use crate::server::http::Refusal;
use chart::{Chart, Fmt, Line, Shared, Spec, Tone};
use series::Point;

/// How often the panel reads the machine while open.
pub const POLL_MS: f64 = 15_000.0;
/// The history windows: hours and label.
pub const WINDOWS: [(u32, &str); 4] = [(1, "1h"), (6, "6h"), (24, "24h"), (168, "7d")];
const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
/// Bytes a second in a Mbit/s.
const MBIT: f64 = 1e6 / 8.0;

/// How worried to look.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    Ok,
    Warn,
    Bad,
}

/// The throttling flags (api Health.throttling).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Throttling {
    pub raw: String,
    pub under_voltage_now: bool,
    pub throttled_now: bool,
    pub under_voltage_since_boot: bool,
    pub throttled_since_boot: bool,
    pub soft_temp_limit_since_boot: bool,
}

/// A disk (api Health.disks).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Disk {
    pub path: String,
    pub label: String,
    pub total_bytes: f64,
    pub used_bytes: f64,
}

/// `GET /api/system` (api Health), the parts the panel reads.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Health {
    pub disks: Vec<Disk>,
    pub temperature_c: Option<f64>,
    pub throttling: Option<Throttling>,
    pub uptime_s: Option<f64>,
    /// Each link's name and carrier changes.
    pub links: Vec<(String, u64)>,
    pub under_voltage: Option<bool>,
    pub poe_current_ma: Option<f64>,
}

/// Human bytes, binary units and labelled so.
pub fn bytes(n: f64) -> String {
    let units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let (mut v, mut u) = (n, 0);
    while v >= 1024.0 && u < units.len() - 1 {
        v /= 1024.0;
        u += 1;
    }
    if v >= 100.0 || u == 0 {
        format!("{} {}", v.round(), units[u])
    } else {
        format!("{v:.1} {}", units[u])
    }
}

/// Memory and disk on the charts: GB of 1024³, two places.
pub fn gb(n: f64) -> String {
    format!("{:.2} GB", n / 1024f64.powi(3))
}

/// Throughput in bits a second.
pub fn bitrate(bytes_per_s: f64) -> String {
    let bits = bytes_per_s * 8.0;
    if bits >= 1e6 {
        format!("{:.2} Mbit/s", bits / 1e6)
    } else if bits >= 1e3 {
        format!("{} kbit/s", (bits / 1e3).round())
    } else {
        format!("{} bit/s", bits.round())
    }
}

/// "3d 4h", "1h 1m", "5m".
pub fn uptime(seconds: f64) -> String {
    let d = (seconds / 86400.0).floor();
    let h = ((seconds % 86400.0) / 3600.0).floor();
    let m = ((seconds % 3600.0) / 60.0).floor();
    if d > 0.0 {
        format!("{d}d {h}h")
    } else if h > 0.0 {
        format!("{h}h {m}m")
    } else {
        format!("{m}m")
    }
}

/// The dash and gap that draw `fraction` of a circle, clamped (health.ts arc).
pub fn arc(fraction: f64, radius: f64) -> (f64, f64) {
    let c = 2.0 * std::f64::consts::PI * radius;
    let filled = fraction.clamp(0.0, 1.0) * c;
    (filled, c - filled)
}

pub fn level(fraction: f64, warn: f64, bad: f64) -> Level {
    if fraction >= bad {
        Level::Bad
    } else if fraction >= warn {
        Level::Warn
    } else {
        Level::Ok
    }
}

/// Worth noticing at 70, bad at 80 (where a Pi throttles).
pub fn temperature_level(c: f64) -> Level {
    level(c, 70.0, 80.0)
}

/// The throttling flags in words, the present tense first.
pub fn throttle_warnings(t: Option<&Throttling>) -> Vec<String> {
    let Some(t) = t else { return Vec::new() };
    let mut out = Vec::new();
    if t.under_voltage_now {
        out.push("Under-voltage right now — check the power supply".into());
    } else if t.under_voltage_since_boot {
        out.push("Under-voltage has happened since boot".into());
    }
    if t.throttled_now {
        out.push("Throttled right now — it is too hot".into());
    } else if t.throttled_since_boot {
        out.push("Has been throttled since boot".into());
    }
    if t.soft_temp_limit_since_boot {
        out.push("Has hit the temperature limit since boot".into());
    }
    out
}

/// A link that changes carrier this often is a cable, not a network.
pub const FLAPPING: u64 = 10;

/// The one-line verdict: the first of these that holds.
pub fn verdict(h: &Health) -> (Level, String) {
    if let Some(w) = throttle_warnings(h.throttling.as_ref()).into_iter().next() {
        return (Level::Bad, w);
    }
    if h.under_voltage == Some(true) {
        return (Level::Bad, "Under-voltage — the power supply is not keeping up".into());
    }
    if let Some((name, n)) = h.links.iter().find(|l| l.1 > FLAPPING) {
        return (Level::Bad, format!("{name} has dropped {n} times — check the cable"));
    }
    if h.temperature_c.is_some_and(|c| temperature_level(c) == Level::Bad) {
        return (Level::Bad, "Running hot".into());
    }
    if h.under_voltage == Some(false) || h.throttling.is_some() {
        return (Level::Ok, "No overheating or power problems".into());
    }
    (Level::Ok, "Healthy".into())
}

impl Health {
    pub fn from(v: &serde_json::Value) -> Health {
        let t = &v["throttling"];
        let b = |k: &str| t[k].as_bool().unwrap_or(false);
        Health {
            disks: v["disks"]
                .as_array()
                .map(|a| a.iter().filter_map(|d| Some(Disk { path: d["path"].as_str()?.into(), label: d["label"].as_str().unwrap_or("").into(), total_bytes: d["totalBytes"].as_f64().unwrap_or(0.0), used_bytes: d["usedBytes"].as_f64().unwrap_or(0.0) })).collect())
                .unwrap_or_default(),
            temperature_c: v["temperatureC"].as_f64(),
            throttling: t.is_object().then(|| Throttling {
                raw: t["raw"].as_str().unwrap_or("").into(),
                under_voltage_now: b("underVoltageNow"),
                throttled_now: b("throttledNow"),
                under_voltage_since_boot: b("underVoltageSinceBoot"),
                throttled_since_boot: b("throttledSinceBoot"),
                soft_temp_limit_since_boot: b("softTempLimitSinceBoot"),
            }),
            uptime_s: v["uptimeS"].as_f64(),
            links: v["links"].as_array().map(|a| a.iter().filter_map(|l| Some((l["name"].as_str()?.to_string(), l["carrierChanges"].as_u64().unwrap_or(0)))).collect()).unwrap_or_default(),
            under_voltage: v["underVoltage"].as_bool(),
            poe_current_ma: v["poeCurrentMa"].as_f64(),
        }
    }
}

/// A reading in the history (api History.samples).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Sample {
    pub at_ms: f64,
    pub cpu_busy: Option<f64>,
    pub mem_used: Option<f64>,
    pub temperature_c: Option<f64>,
    /// Each disk's path and used bytes.
    pub disks: Vec<(String, f64)>,
    /// Each interface's name and rates (bytes a second).
    pub network: Vec<(String, Option<f64>, Option<f64>)>,
}

/// `GET /api/system/history`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct History {
    pub samples: Vec<Sample>,
    /// The samples (by index) at which the wall had restarted.
    pub reboots: Vec<usize>,
}

impl History {
    pub fn from(v: &serde_json::Value) -> History {
        let samples = v["samples"]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|s| Sample {
                        at_ms: s["atMs"].as_f64().unwrap_or(0.0),
                        cpu_busy: s["cpuBusy"].as_f64(),
                        mem_used: s["memUsedBytes"].as_f64(),
                        temperature_c: s["temperatureC"].as_f64(),
                        disks: s["disks"].as_array().map(|d| d.iter().filter_map(|d| Some((d["path"].as_str()?.to_string(), d["usedBytes"].as_f64()?))).collect()).unwrap_or_default(),
                        network: s["network"].as_array().map(|n| n.iter().filter_map(|n| Some((n["name"].as_str()?.to_string(), n["rxBytesPerS"].as_f64(), n["txBytesPerS"].as_f64()))).collect()).unwrap_or_default(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        History { samples, reboots: v["reboots"].as_array().map(|a| a.iter().filter_map(|i| i.as_u64().map(|i| i as usize)).collect()).unwrap_or_default() }
    }
}

/// A level's colour (.health-pip, .health-verdict).
pub fn level_colour(l: Level) -> [f32; 4] {
    let c = match l {
        Level::Ok => 0x5fd08a,
        Level::Warn => 0xe8b04b,
        Level::Bad => 0xff6b5e,
    };
    [((c >> 16) & 255) as f32 / 255.0, ((c >> 8) & 255) as f32 / 255.0, (c & 255) as f32 / 255.0, 1.0]
}

/// How the wall is doing (SystemHealth.tsx): its state outlives the fold's body, as the web's.
#[derive(Clone, Debug, PartialEq)]
pub struct HealthPanel {
    pub hours: u32,
    now: Option<Health>,
    history: Option<History>,
    failed: bool,
    pub poll_at: Option<f64>,
    /// The load in flight (both its answers are taken together, as Promise.all).
    serial: u64,
    got_now: Option<Health>,
    got_history: Option<History>,
    /// The chart a finger is on, and where across it.
    hover: Option<(&'static str, f32)>,
    /// The charts, worked out once per answer (review C: not on every relayout).
    charts: Vec<Shared>,
}

impl Default for HealthPanel {
    fn default() -> HealthPanel {
        HealthPanel { hours: 6, now: None, history: None, failed: false, poll_at: None, serial: 0, got_now: None, got_history: None, hover: None, charts: Vec::new() }
    }
}

fn get(tag: SetTag, path: &str) -> Effect {
    Effect::Get { tag: Tag::Settings(tag), path: path.into() }
}

impl HealthPanel {
    /// Read the machine and its history now, and every 15 s from `now`.
    pub fn load(&mut self, now: f64) -> Vec<Effect> {
        self.serial += 1;
        self.got_now = None;
        self.got_history = None;
        self.poll_at = Some(now + POLL_MS);
        vec![get(SetTag::HealthNow(self.serial), "/api/system"), get(SetTag::HealthHistory(self.serial), &format!("/api/system/history?hours={}", self.hours))]
    }

    /// The fold closed: no more reads, no finger.
    pub fn stop(&mut self) {
        self.poll_at = None;
        self.hover = None;
    }

    pub fn poll(&mut self, now: f64) -> Vec<Effect> {
        if self.poll_at.is_some_and(|t| t <= now) {
            return self.load(now);
        }
        Vec::new()
    }

    pub fn tap(&mut self, t: &SetTap, now: f64) -> Option<Vec<Effect>> {
        Some(match t {
            SetTap::Window(h) => {
                self.hours = *h;
                self.load(now)
            }
            SetTap::Scrub { chart, frac } => {
                self.hover = frac.map(|f| (*chart, f));
                Vec::new()
            }
            SetTap::ScrubAt { .. } => Vec::new(),
            _ => return None,
        })
    }

    pub fn answer(&mut self, tag: &SetTag, r: Result<serde_json::Value, Refusal>) -> Option<Vec<Effect>> {
        let n = match tag {
            SetTag::HealthNow(n) | SetTag::HealthHistory(n) => *n,
            _ => return None,
        };
        // an answer for an earlier load, or for one whose other half failed
        if n != self.serial {
            return Some(Vec::new());
        }
        match r {
            Err(_) => {
                self.failed = true;
                self.serial += 1;
            }
            Ok(v) => {
                if matches!(tag, SetTag::HealthNow(_)) {
                    self.got_now = Some(Health::from(&v));
                } else {
                    self.got_history = Some(History::from(&v));
                }
                if self.got_now.is_some() && self.got_history.is_some() {
                    self.now = self.got_now.take();
                    self.history = self.got_history.take();
                    self.failed = false;
                    self.charts = self.make_charts();
                }
            }
        }
        Some(Vec::new())
    }

    /// The toggle's pip: the verdict's level, once read.
    pub fn pip(&self) -> Option<[f32; 4]> {
        self.now.as_ref().map(|h| level_colour(verdict(h).0))
    }

    fn make_charts(&self) -> Vec<Shared> {
        let samples: &[Sample] = self.history.as_ref().map_or(&[], |h| &h.samples);
        let reboots: Vec<f64> = self.history.as_ref().map(|h| h.reboots.iter().filter_map(|i| samples.get(*i).map(|s| s.at_ms)).collect()).unwrap_or_default();
        let pts = |pick: &dyn Fn(&Sample) -> Option<f64>| samples.iter().map(|s| Point { at_ms: s.at_ms, value: pick(s) }).collect::<Vec<_>>();
        let chart = |title: &str, unit: &'static str, noise: f64, span: f64, floor: Option<f64>, fmt: Fmt, tone: Level, lines: Vec<Line>| {
            Chart::new(Spec { title: title.into(), unit, noise_floor: noise, min_span: span, floor, fmt, tone, lines, reboots: reboots.clone(), network: None }).data
        };
        let one = |label: &str, points: Vec<Point>| vec![Line { label: label.into(), points, tone: Tone::Level(Level::Ok) }];
        let temp_tone = self.now.as_ref().and_then(|h| h.temperature_c).map_or(Level::Ok, temperature_level);
        let mut out = vec![
            chart("Temperature", "°C", 0.5, 10.0, None, Fmt::Temp, temp_tone, one("Temperature", pts(&|s| s.temperature_c))),
            chart("CPU", "%", 2.0, 20.0, Some(0.0), Fmt::Pct, Level::Ok, one("CPU", pts(&|s| s.cpu_busy.map(|c| c * 100.0)))),
            chart("Memory used", " GB", 0.02, 0.2, None, Fmt::Gb, Level::Ok, one("Memory", pts(&|s| s.mem_used.map(|m| m / GIB)))),
        ];
        // the interfaces added together: what the wall is moving
        if samples.iter().any(|s| !s.network.is_empty()) {
            let total = |s: &Sample, rx: bool| {
                let r: Vec<f64> = s.network.iter().filter_map(|n| if rx { n.1 } else { n.2 }).collect();
                (!r.is_empty()).then(|| r.iter().sum::<f64>() / MBIT)
            };
            let lines = vec![Line { label: "Down".into(), points: pts(&|s| total(s, true)), tone: Tone::Rx }, Line { label: "Up".into(), points: pts(&|s| total(s, false)), tone: Tone::Tx }];
            out.push(Chart::new(Spec { title: "Network".into(), unit: " Mbit/s", noise_floor: 0.5, min_span: 1.0, floor: Some(0.0), fmt: Fmt::Mbit, tone: Level::Ok, lines, reboots: reboots.clone(), network: Some(std::sync::Arc::new(samples.to_vec())) }).data);
        }
        for d in self.now.as_ref().map_or(&[][..], |h| &h.disks) {
            out.push(chart(&format!("{} disk", d.label), " GB", 0.05, 0.2, None, Fmt::Gb, Level::Ok, one(&d.label, pts(&|s| s.disks.iter().find(|x| x.0 == d.path).map(|x| x.1 / GIB)))));
        }
        out
    }

    pub fn items(&self) -> Vec<Item> {
        let note = |t: &str| Item::Set(SetItem::Para { text: t.into(), testid: None, look: ParaLook::HealthNote });
        let mut v = Vec::new();
        if self.failed {
            v.push(note("Could not read the machine just now."));
        }
        if let Some(h) = &self.now {
            let (l, t) = verdict(h);
            v.push(Item::Set(SetItem::Para { text: t, testid: Some("health-verdict"), look: ParaLook::Verdict(l) }));
        }
        v.push(Item::Set(SetItem::Windows(WINDOWS.iter().map(|(h, l)| Act::new(l, Some(super::leak(format!("health-window-{l}"))), SetTap::Window(*h)).look(if *h == self.hours { ActLook::WindowOn } else { ActLook::Window })).collect())));
        let samples = self.history.as_ref().map_or(0, |h| h.samples.len());
        if samples == 0 {
            v.push(note("No history for this window yet — the wall records a reading every 30 seconds."));
        } else {
            let hover = |id: &str| self.hover.filter(|h| h.0 == id).map(|h| h.1);
            v.extend(self.charts.iter().map(|d| Item::Set(SetItem::Chart(Box::new(Chart { hover: hover(d.0.testid), data: d.clone() })))));
        }
        if let Some(h) = &self.now {
            let restarts = self.history.as_ref().map_or(0, |x| x.reboots.iter().filter(|i| **i < x.samples.len()).count());
            let mut facts: Vec<(String, String, bool)> = Vec::new();
            if let Some(u) = h.uptime_s {
                facts.push(("Up for".into(), uptime(u), false));
            }
            if restarts > 0 {
                facts.push(("Restarts in this window".into(), restarts.to_string(), true));
            }
            if let Some(t) = &h.throttling {
                facts.push(("Power & heat flags".into(), t.raw.clone(), false));
            }
            for (name, n) in &h.links {
                facts.push((format!("{name} link drops"), n.to_string(), *n > FLAPPING));
            }
            if let Some(u) = h.under_voltage {
                facts.push(("Power supply".into(), if u { "under-voltage" } else { "within limits" }.into(), u));
            }
            if let Some(ma) = h.poe_current_ma {
                facts.push(("PoE draw".into(), format!("{ma} mA"), false));
            }
            facts.push(("Readings kept".into(), format!("{samples} in this window"), false));
            v.push(Item::Set(SetItem::Facts(facts)));
            v.extend(throttle_warnings(h.throttling.as_ref()).into_iter().map(|w| Item::Set(SetItem::Para { text: w, testid: None, look: ParaLook::HealthWarning })));
        }
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clean() -> Health {
        Health { temperature_c: Some(48.3), throttling: Some(Throttling { raw: "0x0".into(), ..Default::default() }), uptime_s: Some(3600.0), under_voltage: Some(false), ..Default::default() }
    }

    // health.test.ts, every case
    #[test]
    fn the_machine_reads_at_a_glance() {
        assert_eq!(bytes(0.0), "0 B");
        assert_eq!(bytes(1536.0), "1.5 KiB");
        assert_eq!(bytes(8.0 * 1024f64.powi(3)), "8.0 GiB");
        assert_eq!(gb(1.12 * 1024f64.powi(3)), "1.12 GB");
        assert_eq!(gb(300.0 * 1024f64.powi(2)), "0.29 GB");
        assert_eq!(gb(0.0), "0.00 GB");
        assert_eq!(bitrate(1_250_000.0), "10.00 Mbit/s");
        assert_eq!(bitrate(2_500.0), "20 kbit/s");
        assert_eq!(bitrate(10.0), "80 bit/s");
        assert_eq!(uptime(90.0), "1m");
        assert_eq!(uptime(3660.0), "1h 1m");
        assert_eq!(uptime(90000.0), "1d 1h");
        let (dash, gap) = arc(0.5, 40.0);
        assert!((dash - std::f64::consts::PI * 40.0).abs() < 1e-5 && (dash + gap - 2.0 * std::f64::consts::PI * 40.0).abs() < 1e-5);
        assert!((arc(1.4, 40.0).0 - 2.0 * std::f64::consts::PI * 40.0).abs() < 1e-5 && arc(1.4, 40.0).1.abs() < 1e-5);
        assert_eq!(arc(-3.0, 40.0).0, 0.0);
        assert_eq!((level(0.5, 0.8, 0.95), level(0.85, 0.8, 0.95), level(0.99, 0.8, 0.95)), (Level::Ok, Level::Warn, Level::Bad));
        assert_eq!((temperature_level(45.0), temperature_level(72.0), temperature_level(81.0)), (Level::Ok, Level::Warn, Level::Bad));
    }

    #[test]
    fn throttling_is_said_in_words() {
        assert!(throttle_warnings(clean().throttling.as_ref()).is_empty());
        let t = Throttling { under_voltage_since_boot: true, ..Default::default() };
        assert!(throttle_warnings(Some(&t)).join(" ").to_lowercase().contains("since boot"));
        let t = Throttling { under_voltage_now: true, under_voltage_since_boot: true, ..Default::default() };
        let w = throttle_warnings(Some(&t));
        assert_eq!(w.len(), 1);
        assert!(w[0].contains("right now"));
        assert!(throttle_warnings(None).is_empty());
    }

    #[test]
    fn the_verdict_names_the_fault_first() {
        let v = verdict(&clean());
        assert_eq!(v, (Level::Ok, "No overheating or power problems".into()));
        let v = verdict(&Health { throttling: Some(Throttling { throttled_since_boot: true, ..Default::default() }), ..clean() });
        assert_eq!(v.0, Level::Bad);
        assert!(v.1.to_lowercase().contains("throttled"));
        assert_eq!(verdict(&Health { temperature_c: Some(84.0), ..clean() }).0, Level::Bad);
        assert!(!verdict(&Health { throttling: None, under_voltage: None, ..clean() }).1.to_lowercase().contains("overheating"));
        let v = verdict(&Health { links: vec![("eth0".into(), 82), ("wlan0".into(), 2)], ..clean() });
        assert_eq!(v, (Level::Bad, "eth0 has dropped 82 times — check the cable".into()));
        assert_eq!(verdict(&Health { links: vec![("wlan0".into(), 2)], ..clean() }).0, Level::Ok);
        let v = verdict(&Health { under_voltage: Some(true), links: vec![("eth0".into(), 82)], ..clean() });
        assert_eq!(v, (Level::Bad, "Under-voltage — the power supply is not keeping up".into()));
        assert_eq!(verdict(&Health { throttling: None, under_voltage: Some(false), ..clean() }).1, "No overheating or power problems");
        assert_eq!(verdict(&Health { throttling: None, under_voltage: None, ..clean() }).1, "Healthy");
    }
}
