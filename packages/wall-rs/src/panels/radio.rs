//! 📻 Radio (inventory F6; web radio/RadioPanel.tsx): find stations in the directory and keep
//! them; the kept ones with ▶ and −, which asks first (the owner, 2026-10-19).

use super::kit::{Btn, BtnStyle, Form, Item, Row};
use super::{Effect, FieldId, PanelTap, Tag};
use crate::field::Field;
use crate::server::http::{enc, Refusal};
use crate::server::model::{DirectoryStation, DirectoryStations, KeptStation, KeptStations};

#[derive(Clone, Debug, Default)]
pub struct Radio {
    /// `None` until they have come.
    kept: Option<Vec<KeptStation>>,
    query: Field,
    /// `None` until a search has been made.
    results: Option<Vec<DirectoryStation>>,
    /// Numbers the searches: only the newest one's answer is taken (ruling 3).
    seq: u64,
    searching: bool,
    /// The stations being kept (by ref, with the kept-list load that will show them once kept)
    /// and removed (by id): one request each (ruling 3).
    keeping: Vec<(String, Option<u64>)>,
    forgetting: Vec<u64>,
    /// Numbers the kept list's loads: only the newest is taken.
    loads: u64,
    /// The kept station whose − is asking (one row at a time).
    confirming: Option<u64>,
    error: Option<String>,
}

const KEPT: &str = "/api/radio/stations";

/// "genre · country", what of them there is.
fn genre_country(genre: &Option<String>, cc: &Option<String>) -> String {
    [genre, cc].into_iter().flatten().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join(" \u{b7} ")
}

impl Radio {
    pub fn open() -> (Radio, Vec<Effect>) {
        let mut r = Radio::default();
        let load = r.load();
        (r, vec![load])
    }

    fn load(&mut self) -> Effect {
        self.loads += 1;
        Effect::Get { tag: Tag::Kept(self.loads), path: KEPT.into() }
    }

    pub fn items(&self) -> Vec<Item> {
        let mut out = vec![Item::H2 { text: "Radio".into(), testid: None }];
        let go = Btn::new(if self.searching { "Searching\u{2026}" } else { "Search" }, PanelTap::Go(FieldId::RadioSearch), "radio-search-go", BtnStyle::Go).disabled(self.searching);
        out.push(Item::Field { id: FieldId::RadioSearch, testid: "radio-search-input", placeholder: "Search stations", button: go, form: Form::Search });
        if let Some(e) = &self.error {
            out.push(Item::Error { text: e.clone(), testid: Some("radio-error") });
        }
        if let Some(results) = &self.results {
            out.push(Item::H3("Results".into()));
            if results.is_empty() {
                out.push(Item::Empty { text: "No stations found.".into(), testid: Some("radio-no-results") });
            } else {
                // matched on the name: a station kept from one directory has another ref in the next
                let names: Vec<String> = self.kept.iter().flatten().map(|k| k.name.to_lowercase()).collect();
                let rows = results
                    .iter()
                    .map(|s| {
                        let kept = names.contains(&s.name.to_lowercase());
                        // as the web: unchanged while its keep is on its way (a repeat is ignored)
                        let b = Btn::new(if kept { "Kept" } else { "Keep" }, PanelTap::Keep { station_ref: s.station_ref.clone(), name: s.name.clone() }, "radio-keep", BtnStyle::Pill).key(s.station_ref.clone()).disabled(kept);
                        Row { key: s.station_ref.clone(), right: vec![b], ..Row::new("\u{1f4fb}", &s.name, &genre_country(&s.genre, &s.country_code)) }
                    })
                    .collect();
                out.push(Item::Rows { testid: Some("radio-results"), rows, ranked: false });
            }
        }
        out.push(Item::H3("On the shelf".into()));
        if self.kept.as_ref().is_some_and(|k| k.is_empty()) {
            out.push(Item::Empty { text: "No stations yet. Search above, and what you keep appears on the radio shelf.".into(), testid: Some("radio-empty") });
        } else {
            let rows = self
                .kept
                .iter()
                .flatten()
                .map(|s| {
                    let mut sub = genre_country(&s.genre, &s.country_code);
                    if !s.available {
                        sub.push_str(" \u{b7} off air");
                    }
                    let key = s.id.to_string();
                    let mut right = vec![Btn::new("\u{25b6}", PanelTap::Play(s.id), "radio-play", BtnStyle::Pill).key(key.clone())];
                    if self.confirming == Some(s.id) {
                        right.push(Btn::new("Remove?", PanelTap::ForgetConfirm(s.id), "radio-forget-confirm", BtnStyle::Remove).key(key.clone()));
                        right.push(Btn::new("Cancel", PanelTap::ForgetCancel, "radio-forget-cancel", BtnStyle::Pill).key(key.clone()));
                    } else {
                        right.push(Btn::new("\u{2212}", PanelTap::Forget(s.id), "radio-forget", BtnStyle::Remove).key(key.clone()));
                    }
                    Row { key, right, missing: !s.available, ..Row::new("\u{1f4fb}", &s.name, &sub) }
                })
                .collect();
            out.push(Item::Rows { testid: Some("radio-kept"), rows, ranked: false });
        }
        out
    }

    pub fn tap(&mut self, t: PanelTap) -> Vec<Effect> {
        match t {
            PanelTap::Go(FieldId::RadioSearch) => {
                let q = self.query.value.trim().to_string();
                if q.is_empty() || self.searching {
                    return Vec::new();
                }
                self.seq += 1;
                self.searching = true;
                self.error = None;
                vec![Effect::Get { tag: Tag::Search(self.seq), path: format!("/api/radio/search?name={}&limit=30", enc(&q)) }]
            }
            PanelTap::Keep { station_ref, name } if !self.keeping.iter().any(|k| k.0 == station_ref) => {
                self.keeping.push((station_ref.clone(), None));
                self.error = None;
                let body = Some(serde_json::json!({ "ref": station_ref }));
                vec![Effect::Send { tag: Tag::Keep { station_ref, name }, method: "POST", path: KEPT.into(), body }]
            }
            PanelTap::Play(id) => vec![Effect::PlayStation(id)],
            PanelTap::Forget(id) => {
                self.confirming = Some(id);
                Vec::new()
            }
            PanelTap::ForgetCancel => {
                self.confirming = None;
                Vec::new()
            }
            PanelTap::ForgetConfirm(id) if !self.forgetting.contains(&id) => {
                self.confirming = None;
                self.forgetting.push(id);
                self.error = None;
                vec![Effect::Send { tag: Tag::Forget(id), method: "DELETE", path: format!("{KEPT}/{id}"), body: None }]
            }
            _ => Vec::new(),
        }
    }

    pub fn answer(&mut self, tag: Tag, result: Result<serde_json::Value, Refusal>) -> Vec<Effect> {
        match (tag, result) {
            (Tag::Kept(n), res) => {
                // a Keep held for this load (or an earlier one) is done, whether it is the newest
                self.keeping.retain(|k| k.1.is_none_or(|at| n < at));
                if n != self.loads {
                    return Vec::new();
                }
                match res {
                    Ok(v) => self.kept = Some(serde_json::from_value::<KeptStations>(v).map(|k| k.stations).unwrap_or_default()),
                    Err(_) => {
                        self.kept = Some(Vec::new());
                        self.error = Some("Could not load your stations".into());
                    }
                }
            }
            (Tag::Search(n), _) if n != self.seq => {}
            (Tag::Search(_), res) => {
                self.searching = false;
                match res.ok().and_then(|v| serde_json::from_value::<DirectoryStations>(v).ok()) {
                    Some(d) => self.results = Some(d.stations),
                    None => {
                        self.results = Some(Vec::new());
                        self.error = Some("The station directory could not be reached. It may be busy \u{2014} try again.".into());
                    }
                }
            }
            (Tag::Keep { station_ref, name }, res) => match res {
                // held until the reload that says Kept (as Podcasts' Subscribing…)
                Ok(_) => {
                    let load = self.load();
                    let at = self.loads;
                    if let Some(k) = self.keeping.iter_mut().find(|k| k.0 == station_ref) {
                        k.1 = Some(at);
                    }
                    return vec![load, Effect::RefreshShelf];
                }
                Err(_) => {
                    self.keeping.retain(|k| k.0 != station_ref);
                    self.error = Some(format!("Could not keep {name}"));
                }
            },
            (Tag::Forget(id), res) => {
                self.forgetting.retain(|x| *x != id);
                match res {
                    Ok(_) => return vec![self.load(), Effect::RefreshShelf],
                    Err(_) => self.error = Some("Could not remove that station".into()),
                }
            }
            _ => {}
        }
        Vec::new()
    }

    pub fn field(&mut self, id: FieldId) -> Option<&mut Field> {
        (id == FieldId::RadioSearch).then_some(&mut self.query)
    }
    pub fn fields(&self) -> Vec<(FieldId, &Field)> {
        vec![(FieldId::RadioSearch, &self.query)]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::panels::kit::{Btn, BtnStyle, Row};
    use serde_json::json;

    fn kept_json() -> serde_json::Value {
        json!({ "stations": [
            { "id": 4, "name": "BBC Radio 6 Music", "genre": "Alternative", "countryCode": "GB", "available": true },
            { "id": 5, "name": "Old FM", "genre": null, "countryCode": "FR", "available": false }
        ] })
    }
    fn up() -> Radio {
        let (mut r, fx) = Radio::open();
        assert_eq!(fx, vec![Effect::Get { tag: Tag::Kept(1), path: "/api/radio/stations".into() }]);
        r.answer(Tag::Kept(1), Ok(kept_json()));
        r
    }
    fn rows_of(items: &[Item], id: &str) -> Vec<Row> {
        items.iter().filter_map(|i| match i { Item::Rows { testid: Some(t), rows, .. } if *t == id => Some(rows.clone()), _ => None }).flatten().collect()
    }
    fn go(items: &[Item]) -> Btn {
        items.iter().find_map(|i| match i { Item::Field { id: FieldId::RadioSearch, button, .. } => Some(button.clone()), _ => None }).unwrap()
    }
    fn said(items: &[Item]) -> Vec<(String, Option<&'static str>)> {
        items.iter().filter_map(|i| match i { Item::Error { text, testid } | Item::Empty { text, testid } => Some((text.clone(), *testid)), _ => None }).collect()
    }
    fn search(r: &mut Radio, q: &str) -> Vec<Effect> {
        r.field(FieldId::RadioSearch).unwrap().set_value(q);
        r.tap(PanelTap::Go(FieldId::RadioSearch))
    }
    fn found() -> serde_json::Value {
        json!({ "stations": [
            { "ref": "rb:1", "name": "bbc radio 6 music", "genre": "Alternative", "countryCode": "GB" },
            { "ref": "rb:2", "name": "BBC Radio 4", "genre": "Talk", "countryCode": null }
        ] })
    }

    #[test]
    fn a_search_in_flight_ignores_another_and_an_older_answer_is_dropped() {
        // Review Focus 1 and ruling 3
        let mut r = up();
        assert!(search(&mut r, "  ").is_empty(), "a blank query does nothing");
        assert_eq!(search(&mut r, " bbc 6 "), vec![Effect::Get { tag: Tag::Search(1), path: "/api/radio/search?name=bbc%206&limit=30".into() }]);
        let b = go(&r.items());
        assert_eq!((b.label.as_str(), b.disabled, b.testid), ("Searching\u{2026}", true, "radio-search-go"));
        assert!(search(&mut r, "jazz").is_empty(), "one at a time");
        assert!(r.tap(PanelTap::Go(FieldId::RadioSearch)).is_empty());
        r.answer(Tag::Search(0), Ok(json!({ "stations": [{ "ref": "x", "name": "Stale" }] })));
        assert!(rows_of(&r.items(), "radio-results").is_empty(), "an older answer is dropped");
        r.answer(Tag::Search(1), Ok(found()));
        assert_eq!(rows_of(&r.items(), "radio-results").len(), 2);
        let b = go(&r.items());
        assert_eq!((b.label.as_str(), b.disabled), ("Search", false));
        assert_eq!(search(&mut r, "jazz"), vec![Effect::Get { tag: Tag::Search(2), path: "/api/radio/search?name=jazz&limit=30".into() }]);
    }

    #[test]
    fn results_say_kept_by_name_and_keep_reloads_and_refreshes() {
        let mut r = up();
        search(&mut r, "bbc");
        r.answer(Tag::Search(1), Ok(found()));
        let items = r.items();
        assert!(items.contains(&Item::H3("Results".into())));
        let rows = rows_of(&items, "radio-results");
        assert_eq!((rows[0].title.as_str(), rows[0].sub.as_str()), ("bbc radio 6 music", "Alternative \u{b7} GB"));
        assert_eq!(rows[1].sub, "Talk");
        assert_eq!(rows[0].lead, crate::panels::kit::Lead::Glyph("\u{1f4fb}".into()));
        let (kept, keep) = (&rows[0].right[0], &rows[1].right[0]);
        assert_eq!((kept.label.as_str(), kept.disabled, kept.testid, kept.style), ("Kept", true, "radio-keep", BtnStyle::Pill), "kept, by name ignoring case");
        assert_eq!((keep.label.as_str(), keep.disabled, keep.key.as_str()), ("Keep", false, "rb:2"));
        let k4 = Tag::Keep { station_ref: "rb:2".into(), name: "BBC Radio 4".into() };
        let fx = r.tap(keep.tap.clone());
        assert_eq!(fx, vec![Effect::Send { tag: k4.clone(), method: "POST", path: "/api/radio/stations".into(), body: Some(json!({ "ref": "rb:2" })) }]);
        assert!(r.tap(keep.tap.clone()).is_empty(), "a repeat waits");
        assert_eq!(r.answer(k4.clone(), Ok(json!({ "id": 9 }))), vec![Effect::Get { tag: Tag::Kept(2), path: "/api/radio/stations".into() }, Effect::RefreshShelf]);
        // the reload says Kept
        let mut more = kept_json();
        more["stations"].as_array_mut().unwrap().push(json!({ "id": 9, "name": "BBC Radio 4", "available": true }));
        r.answer(Tag::Kept(2), Ok(more));
        let b = &rows_of(&r.items(), "radio-results")[1].right[0];
        assert_eq!((b.label.as_str(), b.disabled), ("Kept", true));
        r.tap(keep.tap.clone());
        r.answer(k4, Err(Refusal::default()));
        assert!(said(&r.items()).contains(&("Could not keep BBC Radio 4".into(), Some("radio-error"))));
        // none found
        search(&mut r, "zzqq");
        r.answer(Tag::Search(2), Ok(json!({ "stations": [] })));
        assert!(said(&r.items()).contains(&("No stations found.".into(), Some("radio-no-results"))));
    }

    #[test]
    fn forget_asks_first_and_one_row_at_a_time() {
        let mut r = up();
        let ids = |r: &Radio| rows_of(&r.items(), "radio-kept").iter().map(|k| k.right.iter().map(|b| b.testid).collect::<Vec<_>>()).collect::<Vec<_>>();
        assert_eq!(ids(&r), vec![vec!["radio-play", "radio-forget"], vec!["radio-play", "radio-forget"]]);
        let minus = rows_of(&r.items(), "radio-kept")[0].right[1].clone();
        assert_eq!((minus.label.as_str(), minus.style, minus.key.as_str()), ("\u{2212}", BtnStyle::Remove, "4"));
        assert!(r.tap(minus.tap.clone()).is_empty(), "it only asks");
        assert_eq!(ids(&r), vec![vec!["radio-play", "radio-forget-confirm", "radio-forget-cancel"], vec!["radio-play", "radio-forget"]]);
        let row = &rows_of(&r.items(), "radio-kept")[0];
        assert_eq!((row.right[1].label.as_str(), row.right[1].style), ("Remove?", BtnStyle::Remove));
        assert_eq!((row.right[2].label.as_str(), row.right[2].style), ("Cancel", BtnStyle::Pill));
        r.tap(PanelTap::Forget(5));
        assert_eq!(ids(&r), vec![vec!["radio-play", "radio-forget"], vec!["radio-play", "radio-forget-confirm", "radio-forget-cancel"]], "one row at a time");
        r.tap(PanelTap::ForgetCancel);
        assert_eq!(ids(&r)[1], vec!["radio-play", "radio-forget"]);
        r.tap(PanelTap::Forget(5));
        assert_eq!(r.tap(PanelTap::ForgetConfirm(5)), vec![Effect::Send { tag: Tag::Forget(5), method: "DELETE", path: "/api/radio/stations/5".into(), body: None }]);
        assert_eq!(ids(&r)[1], vec!["radio-play", "radio-forget"], "the confirm goes");
        assert_eq!(r.answer(Tag::Forget(5), Ok(json!({ "ok": true }))), vec![Effect::Get { tag: Tag::Kept(2), path: "/api/radio/stations".into() }, Effect::RefreshShelf]);
        r.tap(PanelTap::ForgetConfirm(4));
        r.answer(Tag::Forget(4), Err(Refusal::default()));
        assert!(said(&r.items()).contains(&("Could not remove that station".into(), Some("radio-error"))));
    }

    #[test]
    fn an_off_air_station_is_faint_and_says_so() {
        let r = up();
        let rows = rows_of(&r.items(), "radio-kept");
        assert_eq!((rows[0].sub.as_str(), rows[0].missing), ("Alternative \u{b7} GB", false));
        assert_eq!((rows[1].sub.as_str(), rows[1].missing), ("FR \u{b7} off air", true));
        assert!(r.items().contains(&Item::H3("On the shelf".into())));
    }

    #[test]
    fn play_sends_the_station_and_nothing_else() {
        let mut r = up();
        let play = rows_of(&r.items(), "radio-kept")[0].right[0].clone();
        assert_eq!((play.label.as_str(), play.style, play.key.as_str()), ("\u{25b6}", BtnStyle::Pill, "4"));
        assert_eq!(r.tap(play.tap), vec![Effect::PlayStation(4)]);
    }

    #[test]
    fn errors_say_what_failed() {
        let (mut r, _) = Radio::open();
        r.answer(Tag::Kept(1), Err(Refusal::default()));
        let s = said(&r.items());
        assert!(s.contains(&("Could not load your stations".into(), Some("radio-error"))));
        assert!(s.contains(&("No stations yet. Search above, and what you keep appears on the radio shelf.".into(), Some("radio-empty"))));
        search(&mut r, "bbc");
        r.answer(Tag::Search(1), Err(Refusal { status: Some(503), reason: None }));
        assert!(said(&r.items()).contains(&("The station directory could not be reached. It may be busy \u{2014} try again.".into(), Some("radio-error"))));
        assert!(said(&r.items()).contains(&("No stations found.".into(), Some("radio-no-results"))), "the web shows an empty result too");
    }

    #[test]
    fn two_stations_keep_and_remove_side_by_side() {
        // review B: a second station's Keep or Remove? was swallowed while the first was on its way
        let mut r = up();
        search(&mut r, "bbc");
        r.answer(Tag::Search(1), Ok(found()));
        assert_eq!(r.tap(PanelTap::Keep { station_ref: "rb:2".into(), name: "BBC Radio 4".into() }).len(), 1);
        assert_eq!(r.tap(PanelTap::Keep { station_ref: "rb:3".into(), name: "Jazz".into() }).len(), 1, "another station goes");
        r.tap(PanelTap::Forget(4));
        assert_eq!(r.tap(PanelTap::ForgetConfirm(4)).len(), 1);
        r.tap(PanelTap::Forget(5));
        assert_eq!(r.tap(PanelTap::ForgetConfirm(5)).len(), 1, "another row's Remove? goes");
        assert!(r.tap(PanelTap::ForgetConfirm(5)).is_empty(), "a repeat waits");
    }

    #[test]
    fn an_older_kept_list_is_dropped() {
        // review B: two reloads in flight; the older landing last put a removed station back
        let mut r = up();
        r.tap(PanelTap::ForgetConfirm(4));
        r.tap(PanelTap::ForgetConfirm(5));
        r.answer(Tag::Forget(4), Ok(json!({}))); // load 2
        r.answer(Tag::Forget(5), Ok(json!({}))); // load 3
        r.answer(Tag::Kept(3), Ok(json!({ "stations": [] })));
        r.answer(Tag::Kept(2), Ok(kept_json()));
        assert!(rows_of(&r.items(), "radio-kept").is_empty());
    }

    #[test]
    fn its_title_field_and_subs_are_the_web_s() {
        let mut r = up();
        let items = r.items();
        assert_eq!(items[0], Item::H2 { text: "Radio".into(), testid: None });
        assert!(matches!(&items[1], Item::Field { id: FieldId::RadioSearch, testid: "radio-search-input", placeholder: "Search stations", form: crate::panels::kit::Form::Search, .. }));
        // two refs with one name both read Kept; an empty genre is left out
        search(&mut r, "6");
        r.answer(Tag::Search(1), Ok(json!({ "stations": [
            { "ref": "a", "name": "BBC Radio 6 Music", "genre": "", "countryCode": "GB" },
            { "ref": "b", "name": "bbc radio 6 music", "genre": null, "countryCode": null }
        ] })));
        let rows = rows_of(&r.items(), "radio-results");
        assert!(rows.iter().all(|r| r.right[0].label == "Kept"));
        assert_eq!((rows[0].sub.as_str(), rows[1].sub.as_str()), ("GB", ""));
    }

    #[test]
    fn a_search_for_a_closed_panel_lands_nowhere() {
        // review B: a reopened panel counts its searches from 1 again; the serial keeps them apart
        use crate::panels::{Answer, Panel, PanelKind};
        let (mut old, _) = Panel::open(PanelKind::Radio, 1);
        old.field(FieldId::RadioSearch).unwrap().set_value("bbc");
        old.enter(FieldId::RadioSearch);
        let (p, _) = Panel::open(PanelKind::Radio, 2);
        let mut up = Some(p);
        let p = up.as_mut().unwrap();
        p.field(FieldId::RadioSearch).unwrap().set_value("jazz");
        p.enter(FieldId::RadioSearch);
        crate::panels::deliver(&mut up, Answer { serial: 1, tag: Tag::Search(1), result: Ok(found()) });
        let items = up.as_ref().unwrap().items();
        assert!(rows_of(&items, "radio-results").is_empty());
        assert_eq!(go(&items).label, "Searching\u{2026}");
    }

    #[test]
    fn keep_looks_as_the_web_s_until_the_reload_says_kept() {
        // review C: greyed while on its way, then a live Keep again before Kept
        let mut r = up();
        search(&mut r, "bbc");
        r.answer(Tag::Search(1), Ok(found()));
        let tap = PanelTap::Keep { station_ref: "rb:2".into(), name: "BBC Radio 4".into() };
        r.tap(tap.clone());
        let b = |r: &Radio| rows_of(&r.items(), "radio-results")[1].right[0].clone();
        assert_eq!((b(&r).label.as_str(), b(&r).disabled), ("Keep", false), "as the web: unchanged while on its way");
        r.answer(Tag::Keep { station_ref: "rb:2".into(), name: "BBC Radio 4".into() }, Ok(json!({})));
        assert!(r.tap(tap.clone()).is_empty(), "still waits, for the reload");
        let mut more = kept_json();
        more["stations"].as_array_mut().unwrap().push(json!({ "id": 9, "name": "BBC Radio 4", "available": true }));
        r.answer(Tag::Kept(2), Ok(more));
        assert_eq!((b(&r).label.as_str(), b(&r).disabled), ("Kept", true));
    }
}
