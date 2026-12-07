//! Settings > Maintenance > Updates (inventory 4.5; web Updates.tsx, updateText.ts). Logs and
//! Repair join it in Task 7.

/// What the host says about an update (api UpdateStatus / AutoUpdateStatus).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct UpdateState {
    pub state: String,
    pub at: String,
    pub detail: String,
}

impl UpdateState {
    pub fn from(v: &serde_json::Value) -> Option<UpdateState> {
        v.is_object().then(|| UpdateState { state: v["state"].as_str().unwrap_or("").into(), at: v["at"].as_str().unwrap_or("").into(), detail: v["detail"].as_str().unwrap_or("").into() })
    }
}

pub const DESC: &str = "Installs the newest release of Shelf. The wall restarts to use it, so the music stops for a moment.";
/// How often it checks while the host works.
pub const POLL_MS: f64 = 3000.0;

/// The 48 half hours "00:00".."23:30" the overnight update can run at.
pub fn half_hours() -> Vec<String> {
    (0..48).map(|i| format!("{:02}:{}", i / 2, if i % 2 == 1 { "30" } else { "00" })).collect()
}

/// What the Updates section says about the latest update (updateText).
pub fn update_text(s: Option<&UpdateState>) -> Option<String> {
    let s = s?;
    match s.state.as_str() {
        "requested" | "running" => Some("Updating… the wall restarts by itself when the new build is in.".into()),
        "current" => Some("Already up to date.".into()),
        "updated" => Some("Updated.".into()),
        "failed" => Some(format!("The update didn't work{}. Try again later.", if s.detail.is_empty() { String::new() } else { format!(" ({})", s.detail) })),
        _ => None,
    }
}

/// Whether an update is under way (the button waits, the section keeps checking).
pub fn updating(s: Option<&UpdateState>) -> bool {
    s.is_some_and(|s| s.state == "requested" || s.state == "running")
}

/// What the overnight update did last (autoText), its time as the Pi's en-GB locale writes it.
pub fn auto_text(a: Option<&UpdateState>) -> Option<String> {
    let a = a?;
    let when = chrono::DateTime::parse_from_rfc3339(&a.at)
        .map(|t| t.with_timezone(&chrono::Local).format("%a %-d %b, %H:%M").to_string())
        .unwrap_or_else(|_| "Last time".into());
    let paren = |d: &str| if d.is_empty() { String::new() } else { format!(" ({d})") };
    match a.state.as_str() {
        "updated" => Some(format!("{when}: updated to {}.", a.detail)),
        "current" => Some(format!("{when}: already on the newest release{}.", paren(&a.detail))),
        "skipped" => Some(format!("{when}: skipped, {}. It tries again tomorrow.", if a.detail.is_empty() { "the wall was busy" } else { &a.detail })),
        "failed" => Some(format!("{when}: the update didn't work{}. It tries again tomorrow.", paren(&a.detail))),
        _ => None,
    }
}

/// What a repair found (api RepairResult).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Repair {
    pub recovered: u64,
    pub still_missing: u64,
    pub scan_stalled: bool,
}

/// What the Repair button says when it finishes (repairMessage): a stuck scan is admitted
/// rather than reported as a clean zero.
pub fn repair_message(r: &Repair) -> String {
    if r.scan_stalled {
        return "The library scan looks stuck, so results may be incomplete — check the drive or NAS.".into();
    }
    let mut s = match r.recovered {
        0 => "Nothing needed recovering.".to_string(),
        1 => "Recovered 1 album.".to_string(),
        n => format!("Recovered {n} albums."),
    };
    match r.still_missing {
        0 => {}
        1 => s += " 1 album is still missing.",
        n => s += &format!(" {n} albums are still missing."),
    }
    s
}

impl Repair {
    pub fn from(v: &serde_json::Value) -> Repair {
        Repair { recovered: v["recovered"].as_u64().unwrap_or(0), still_missing: v["stillMissing"].as_u64().unwrap_or(0), scan_stalled: v["scanStalled"].as_bool().unwrap_or(false) }
    }
}

/// A log line's time as the Pi's en-GB toLocaleString writes it ("20/10/2026, 14:05:33"); the
/// text itself when it is not a time.
pub fn log_when(iso: &str) -> String {
    match chrono::DateTime::parse_from_rfc3339(iso) {
        Ok(t) => t.with_timezone(&chrono::Local).format("%d/%m/%Y, %H:%M:%S").to_string(),
        Err(_) => iso.to_string(),
    }
}

/// Recent errors (Logs.tsx): read as the fold opens and on Refresh; what it read outlives the
/// fold's body, as the web's.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Logs {
    /// Each line's time, level and message.
    pub entries: Option<Vec<(String, String, String)>>,
    pub failed: bool,
}

impl Logs {
    pub fn load() -> crate::panels::Effect {
        crate::panels::Effect::Get { tag: crate::panels::Tag::Settings(super::SetTag::Logs), path: "/api/logs".into() }
    }

    pub fn answer(&mut self, r: Result<serde_json::Value, crate::server::http::Refusal>) {
        match r {
            Ok(v) => {
                self.entries = Some(v["entries"].as_array().map(|a| a.iter().map(|e| (e["at"].as_str().unwrap_or("").into(), e["level"].as_str().unwrap_or("").into(), e["message"].as_str().unwrap_or("").into())).collect()).unwrap_or_default());
                self.failed = false;
            }
            Err(_) => self.failed = true,
        }
    }

    /// A red pip while any error is held.
    pub fn pip(&self) -> Option<[f32; 4]> {
        self.entries.as_ref().is_some_and(|e| e.iter().any(|e| e.1 == "error")).then(|| super::health::level_colour(super::health::Level::Bad))
    }

    pub fn items(&self) -> Vec<crate::panels::kit::Item> {
        use super::kit::{Act, ActLook, ParaLook, SetItem};
        use crate::panels::kit::Item;
        let note = self.entries.as_ref().map_or(String::new(), |e| format!("{} recent {}", e.len(), if e.len() == 1 { "line" } else { "lines" }));
        let mut v = vec![Item::Set(SetItem::LogsHead { note, refresh: Act::new("Refresh", Some("logs-refresh"), super::SetTap::LogsRefresh).look(ActLook::LogsRefresh) })];
        if self.failed {
            v.push(Item::Set(SetItem::Para { text: "Could not read the log just now.".into(), testid: None, look: ParaLook::HealthNote }));
        }
        match &self.entries {
            Some(e) if e.is_empty() => v.push(Item::Set(SetItem::Para { text: "Nothing logged — no warnings or errors.".into(), testid: Some("logs-empty"), look: ParaLook::HealthNote })),
            Some(e) => {
                v.push(Item::Begin { testid: "log-list", key: String::new(), state: Vec::new() });
                v.extend(e.iter().enumerate().map(|(i, (at, level, message))| Item::Set(SetItem::LogRow { level: level.clone(), when: log_when(at), message: message.clone(), first: i == 0 })));
                v.push(Item::End);
            }
            None => {}
        }
        v
    }
}

/// Missing albums (RepairLibrary.tsx), while its fold is open.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RepairRun {
    /// Which run (its answer is matched by it).
    pub gen: u64,
    pub busy: bool,
    pub message: Option<String>,
}

pub const REPAIR_DESC: &str = "If albums show as missing after a restart, this re-checks them against the library. It waits for any scan to finish first, so it can take a few minutes.";

impl RepairRun {
    pub fn items(&self) -> Vec<crate::panels::kit::Item> {
        use super::kit::{ParaLook, SetItem};
        use crate::panels::kit::Item;
        let mut v = vec![
            Item::Begin { testid: "repair-library", key: String::new(), state: Vec::new() },
            Item::Set(SetItem::Para { text: REPAIR_DESC.into(), testid: None, look: ParaLook::Desc }),
            Item::Set(SetItem::Button { label: if self.busy { "Repairing…" } else { "Repair library" }.into(), testid: "repair-run", disabled: self.busy, tap: super::SetTap::Repair }),
        ];
        if let Some(m) = &self.message {
            v.push(Item::Set(SetItem::Para { text: m.clone(), testid: Some("repair-result"), look: ParaLook::Result }));
        }
        v.push(Item::End);
        v.push(Item::Set(SetItem::Gap(28.0)));
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_and_update_times_read_as_chromium_s() {
        // the Pi runs en_GB: Chromium's toLocaleString() is "21/10/2026, 17:20:05", and Updates'
        // weekday/day/month short with a 2-digit time is "Wed 21 Oct, 17:20" (Logs.tsx, updateText.ts)
        let log = log_when("2026-10-21T16:20:05Z");
        let b = log.as_bytes();
        assert!(log.len() == 20 && b[2] == b'/' && b[5] == b'/' && &log[10..12] == ", " && b[14] == b':' && b[17] == b':', "{log}");
        let up = auto_text(Some(&UpdateState { state: "updated".into(), at: "2026-10-21T12:20:00Z".into(), detail: "v1".into() })).unwrap();
        let (when, rest) = up.split_once(": ").unwrap();
        let parts: Vec<&str> = when.split(' ').collect();
        assert_eq!(parts.len(), 4, "{when}");
        assert!(parts[0].len() == 3 && parts[1].trim_end_matches(',').chars().all(|c| c.is_ascii_digit()) && parts[2] == "Oct," && parts[3].len() == 5, "{when}");
        assert_eq!(rest, "updated to v1.");
    }

    // repair.test.ts, every case
    #[test]
    fn the_repair_result_says_what_it_recovered() {
        let r = |recovered: u64, still_missing: u64, scan_stalled: bool| repair_message(&Repair { recovered, still_missing, scan_stalled });
        assert!(r(37, 0, false).starts_with("Recovered 37 albums."));
        assert_eq!(r(1, 0, false), "Recovered 1 album.");
        assert_eq!(r(0, 0, false), "Nothing needed recovering.");
        assert_eq!(r(40, 3, false), "Recovered 40 albums. 3 albums are still missing.");
        assert_eq!(r(0, 1, false), "Nothing needed recovering. 1 album is still missing.");
        assert!(r(0, 0, true).contains("stuck"));
    }

    #[test]
    fn a_log_line_s_time_is_local_and_en_gb() {
        let t = log_when("2026-10-20T13:05:33.000Z");
        assert!(t.starts_with("20/10/2026, ") && t.len() == "20/10/2026, 14:05:33".len(), "{t}");
        assert_eq!(log_when("not a time"), "not a time");
    }

    fn st(state: &str, detail: &str) -> UpdateState {
        UpdateState { state: state.into(), at: "not a date".into(), detail: detail.into() }
    }

    #[test]
    fn the_update_texts_are_the_web_s() {
        // updateText.test.ts
        assert_eq!(update_text(None), None);
        assert_eq!(update_text(Some(&st("running", ""))).unwrap(), "Updating… the wall restarts by itself when the new build is in.");
        assert_eq!(update_text(Some(&st("requested", ""))).unwrap(), "Updating… the wall restarts by itself when the new build is in.");
        assert_eq!(update_text(Some(&st("current", ""))).unwrap(), "Already up to date.");
        assert_eq!(update_text(Some(&st("updated", ""))).unwrap(), "Updated.");
        assert_eq!(update_text(Some(&st("failed", "no network"))).unwrap(), "The update didn't work (no network). Try again later.");
        assert_eq!(update_text(Some(&st("failed", ""))).unwrap(), "The update didn't work. Try again later.");
        assert!(updating(Some(&st("running", ""))) && !updating(Some(&st("current", ""))) && !updating(None));
        assert_eq!(auto_text(Some(&st("updated", "v0.4.0"))).unwrap(), "Last time: updated to v0.4.0.");
        assert_eq!(auto_text(Some(&st("current", ""))).unwrap(), "Last time: already on the newest release.");
        assert_eq!(auto_text(Some(&st("skipped", ""))).unwrap(), "Last time: skipped, the wall was busy. It tries again tomorrow.");
        assert_eq!(auto_text(Some(&st("failed", "x"))).unwrap(), "Last time: the update didn't work (x). It tries again tomorrow.");
        let dated = UpdateState { at: "2026-10-10T03:30:00Z".into(), ..st("current", "") };
        let t = auto_text(Some(&dated)).unwrap();
        assert!(t.starts_with("Sat 10 Oct, ") || t.starts_with("Fri 9 Oct, ") || t.starts_with("Sat 11 Oct, "), "{t}");
        assert_eq!(half_hours().len(), 48);
        assert_eq!((half_hours()[0].as_str(), half_hours()[47].as_str()), ("00:00", "23:30"));
    }
}
