//! 🎙️ Podcasts (inventory F8; web podcasts/PodcastsPanel.tsx): search Apple's directory or paste
//! a feed address, the shows subscribed to with − (which asks first), results filed under their
//! groups.

use super::kit::{Btn, BtnStyle, Form, Item, Row};
use super::{Effect, FieldId, PanelTap, Tag};
use crate::field::Field;
use crate::server::http::{enc, Refusal};
use crate::server::model::{DirectoryShow, DirectoryShows, PodcastCategories, PodcastCategory, PodcastShow, PodcastShows};

const SHOWS: &str = "/api/podcasts/shows";
const MIC: &str = "\u{1f399}\u{fe0f}";

#[derive(Clone, Debug, Default)]
pub struct Podcasts {
    /// `None` until they have come.
    shows: Option<Vec<PodcastShow>>,
    query: Field,
    feed: Field,
    /// `None` with nothing searched.
    results: Option<Vec<DirectoryShow>>,
    /// Numbers the searches: only the newest one's answer is taken (ruling 3).
    seq: u64,
    searching: bool,
    /// The feed being subscribed to, held until the shows reload numbered so has come (as the
    /// web's `finally`, so its button never flashes back to Subscribe).
    subscribing: Option<String>,
    subscribed_at: Option<u64>,
    /// The shows being unsubscribed from.
    unsubscribing: Vec<u64>,
    /// Numbers the shows' loads: only the newest is taken.
    loads: u64,
    /// The show whose − is asking (one row at a time).
    confirming: Option<u64>,
    error: Option<String>,
    /// The Top 10s' groups (`None`: not come, or failed: then there is no section).
    categories: Option<Vec<PodcastCategory>>,
    /// Each group's chart once it has come (`None`: it failed).
    tops: Vec<(u64, Option<Vec<DirectoryShow>>)>,
    /// The group a jump went to, held at the top while the charts above it fill in (ruling 9).
    pub pinned: Option<u64>,
}

/// Results filed under their groups (null is Other): groups in the order of their best result,
/// Apple's order inside each (web podcasts/format.ts groupByGenre).
pub fn group_by_genre(results: &[DirectoryShow]) -> Vec<(String, Vec<&DirectoryShow>)> {
    let mut out: Vec<(String, Vec<&DirectoryShow>)> = Vec::new();
    for r in results {
        let name = r.genre.clone().unwrap_or_else(|| "Other".into());
        match out.iter_mut().find(|g| g.0 == name) {
            Some(g) => g.1.push(r),
            None => out.push((name, vec![r])),
        }
    }
    out
}

impl Podcasts {
    pub fn open() -> (Podcasts, Vec<Effect>) {
        let mut p = Podcasts::default();
        let load = p.load();
        (p, vec![load, Effect::Get { tag: Tag::Categories, path: "/api/podcasts/categories".into() }])
    }

    fn load(&mut self) -> Effect {
        self.loads += 1;
        Effect::Get { tag: Tag::Shows(self.loads), path: SHOWS.into() }
    }

    fn busy(&self) -> bool {
        self.searching || self.subscribing.is_some()
    }

    /// Every feed address subscribed to, old ones too.
    fn subscribed(&self) -> Vec<&str> {
        self.shows.iter().flatten().flat_map(|s| std::iter::once(s.feed_url.as_str()).chain(s.former_feed_urls.iter().map(String::as_str))).collect()
    }

    /// A show from the directory with its Subscribe.
    fn result_row(&self, r: &DirectoryShow, subscribed: &[&str]) -> Row {
        let done = subscribed.contains(&r.feed_url.as_str());
        let label = if done {
            "Subscribed"
        } else if self.subscribing.as_deref() == Some(r.feed_url.as_str()) {
            "Subscribing\u{2026}"
        } else {
            "Subscribe"
        };
        let b = Btn::new(label, PanelTap::Subscribe(r.feed_url.clone()), "podcast-subscribe", BtnStyle::Pill).key(r.feed_url.clone()).disabled(done || self.busy());
        Row { key: r.feed_url.clone(), testid: Some("podcast-result"), right: vec![b], ..Row::new(MIC, &r.title, r.author.as_deref().unwrap_or("")) }
    }

    pub fn items(&self) -> Vec<Item> {
        let mut out = vec![Item::H2 { text: "Podcasts".into(), testid: None }];
        let go = Btn::new(if self.searching { "Searching\u{2026}" } else { "Search" }, PanelTap::Go(FieldId::PodcastSearch), "podcast-search-go", BtnStyle::Go).disabled(self.searching);
        out.push(Item::Field { id: FieldId::PodcastSearch, testid: "podcast-search-input", placeholder: "Search podcasts", button: go, form: Form::Search });
        let feed = self.feed.value.trim();
        let adding = !feed.is_empty() && self.subscribing.as_deref() == Some(feed);
        let add = Btn::new(if adding { "Subscribing\u{2026}" } else { "Subscribe" }, PanelTap::Go(FieldId::PodcastFeed), "podcast-feed-add", BtnStyle::Go).disabled(feed.is_empty() || self.busy());
        out.push(Item::Field { id: FieldId::PodcastFeed, testid: "podcast-feed-input", placeholder: "Or paste a feed address", button: add, form: Form::Search });
        if let Some(e) = &self.error {
            out.push(Item::Error { text: e.clone(), testid: Some("podcast-error") });
        }
        out.push(Item::H3("On the shelf".into()));
        if self.shows.as_ref().is_some_and(|s| s.is_empty()) {
            out.push(Item::Empty { text: "No shows yet. Search above, and what you subscribe to appears on the Podcasts shelf.".into(), testid: None });
        } else {
            let rows = self
                .shows
                .iter()
                .flatten()
                .map(|s| {
                    let fresh = (s.new_count > 0).then(|| format!("{} new", s.new_count));
                    let sub = [s.author.clone().filter(|a| !a.is_empty()), fresh].into_iter().flatten().collect::<Vec<_>>().join(" \u{b7} ");
                    let key = s.id.to_string();
                    let right = if self.confirming == Some(s.id) {
                        vec![
                            Btn::new("Unsubscribe?", PanelTap::UnsubscribeConfirm(s.id), "podcast-unsubscribe-confirm", BtnStyle::Remove).key(key.clone()),
                            Btn::new("Cancel", PanelTap::UnsubscribeCancel, "podcast-unsubscribe-cancel", BtnStyle::Pill).key(key.clone()),
                        ]
                    } else {
                        vec![Btn::new("\u{2212}", PanelTap::Unsubscribe(s.id), "podcast-unsubscribe", BtnStyle::Remove).key(key.clone())]
                    };
                    Row { key, right, ..Row::new(MIC, &s.title, &sub) }
                })
                .collect();
            out.push(Item::Rows { testid: Some("podcast-shows"), rows, ranked: false });
        }
        if let Some(results) = &self.results {
            out.push(Item::Head { title: "Results".into(), button: Btn::new("Top 10s", PanelTap::ShowCharts, "podcast-show-charts", BtnStyle::Head) });
            if results.is_empty() {
                out.push(Item::Empty { text: "No shows found.".into(), testid: None });
            } else {
                let subscribed = self.subscribed();
                out.push(Item::Begin { testid: "podcast-results", key: String::new(), state: Vec::new() });
                for (name, group) in group_by_genre(results) {
                    out.push(Item::Begin { testid: "podcast-group", key: name.clone(), state: Vec::new() });
                    out.push(Item::H4(name));
                    let rows = group.into_iter().map(|r| self.result_row(r, &subscribed)).collect();
                    out.push(Item::Rows { testid: None, rows, ranked: false });
                    out.push(Item::End);
                }
                out.push(Item::End);
            }
        }
        if self.results.is_none() {
            self.chart_items(&mut out);
        }
        out
    }

    /// With nothing searched: the UK top 10 in each group, under a row of jumps.
    fn chart_items(&self, out: &mut Vec<Item>) {
        let Some(cats) = self.categories.as_ref().filter(|c| !c.is_empty()) else { return };
        out.push(Item::H3("Top 10 by category".into()));
        let btns = cats.iter().map(|c| Btn::new(&c.name, PanelTap::Jump(c.id), "podcast-category", BtnStyle::Cat).key(c.id.to_string())).collect();
        out.push(Item::Buttons { testid: "podcast-categories", btns });
        let subscribed = self.subscribed();
        for c in cats {
            out.push(Item::Begin { testid: "podcast-chart", key: c.id.to_string(), state: vec![("category", c.name.clone())] });
            out.push(Item::H4(c.name.clone()));
            let empty = |t: String| Item::Empty { text: t, testid: None };
            match self.tops.iter().find(|t| t.0 == c.id).map(|t| &t.1) {
                None => out.push(empty("Loading\u{2026}".into())),
                Some(None) => out.push(empty(format!("Couldn't load the {} chart. Try again later.", c.name))),
                Some(Some(top)) if top.is_empty() => out.push(empty("Nothing in this chart.".into())),
                Some(Some(top)) => {
                    let rows = top.iter().enumerate().map(|(i, r)| Row { rank: Some(i as u32 + 1), ..self.result_row(r, &subscribed) }).collect();
                    out.push(Item::Rows { testid: None, rows, ranked: true });
                }
            }
            out.push(Item::End);
        }
    }

    /// Every group's chart has come (or failed).
    pub fn charts_done(&self) -> bool {
        self.categories.as_ref().is_none_or(|c| c.iter().all(|c| self.tops.iter().any(|t| t.0 == c.id)))
    }

    /// The next chart to ask for, in page order (one at a time, ruling 10); none left lets the pin go.
    fn next_chart(&mut self) -> Vec<Effect> {
        let next = self.categories.iter().flatten().find(|c| !self.tops.iter().any(|t| t.0 == c.id)).map(|c| c.id);
        match next {
            Some(id) => vec![Effect::Get { tag: Tag::Top(id), path: format!("/api/podcasts/categories/{id}/top") }],
            None => Vec::new(), // the pin lets go after its last snap (Panel::step_pin)
        }
    }

    fn subscribe(&mut self, feed: String) -> Vec<Effect> {
        if feed.is_empty() || self.busy() {
            return Vec::new();
        }
        self.subscribing = Some(feed.clone());
        self.error = None;
        vec![Effect::Send { tag: Tag::Subscribe(feed.clone()), method: "POST", path: SHOWS.into(), body: Some(serde_json::json!({ "feedUrl": feed })) }]
    }

    pub fn tap(&mut self, t: PanelTap) -> Vec<Effect> {
        match t {
            PanelTap::Go(FieldId::PodcastSearch) => {
                let q = self.query.value.trim().to_string();
                if q.is_empty() || self.searching {
                    return Vec::new();
                }
                self.seq += 1;
                self.searching = true;
                self.error = None;
                vec![Effect::Get { tag: Tag::PodcastSearch(self.seq), path: format!("/api/podcasts/search?q={}", enc(&q)) }]
            }
            PanelTap::Go(FieldId::PodcastFeed) => {
                let f = self.feed.value.trim().to_string();
                self.subscribe(f)
            }
            PanelTap::Subscribe(feed) => self.subscribe(feed),
            PanelTap::Unsubscribe(id) => {
                self.confirming = Some(id);
                Vec::new()
            }
            PanelTap::UnsubscribeCancel => {
                self.confirming = None;
                Vec::new()
            }
            PanelTap::UnsubscribeConfirm(id) if !self.unsubscribing.contains(&id) => {
                self.confirming = None;
                self.unsubscribing.push(id);
                self.error = None;
                vec![Effect::Send { tag: Tag::Unsubscribe(id), method: "DELETE", path: format!("{SHOWS}/{id}"), body: None }]
            }
            PanelTap::Jump(id) => {
                self.pinned = Some(id);
                Vec::new()
            }
            PanelTap::ShowCharts => {
                self.results = None;
                self.query.clear();
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    pub fn answer(&mut self, tag: Tag, result: Result<serde_json::Value, Refusal>) -> Vec<Effect> {
        match (tag, result) {
            (Tag::Shows(n), _) if n != self.loads => {
                if self.subscribed_at.is_some_and(|at| n >= at) {
                    self.subscribing = None;
                    self.subscribed_at = None;
                }
            }
            (Tag::Shows(_), res) => {
                if self.subscribed_at.take().is_some() {
                    self.subscribing = None;
                }
                match res {
                    Ok(v) => self.shows = Some(serde_json::from_value::<PodcastShows>(v).map(|s| s.shows).unwrap_or_default()),
                    Err(_) => {
                        self.shows = Some(Vec::new());
                        self.error = Some("Couldn't load your shows.".into());
                    }
                }
            }
            (Tag::Categories, Ok(v)) => {
                self.categories = serde_json::from_value::<PodcastCategories>(v).ok().map(|c| c.categories);
                return self.next_chart();
            }
            (Tag::Top(id), res) => {
                let top = res.ok().and_then(|v| serde_json::from_value::<DirectoryShows>(v).ok()).map(|d| d.results);
                self.tops.retain(|t| t.0 != id);
                self.tops.push((id, top));
                return self.next_chart();
            }
            (Tag::PodcastSearch(n), _) if n != self.seq => {}
            (Tag::PodcastSearch(_), res) => {
                self.searching = false;
                match res.ok().and_then(|v| serde_json::from_value::<DirectoryShows>(v).ok()) {
                    Some(d) => self.results = Some(d.results),
                    None => {
                        self.results = Some(Vec::new());
                        self.error = Some("The podcast directory couldn't be reached. Try again in a moment.".into());
                    }
                }
            }
            (Tag::Subscribe(feed), res) => {
                match res {
                    Ok(_) => {
                        if self.feed.value.trim() == feed {
                            self.feed.clear();
                        }
                        let load = self.load();
                        self.subscribed_at = Some(self.loads);
                        return vec![load, Effect::RefreshShelf];
                    }
                    // the server's own words, as the web shows them
                    Err(r) => {
                        self.subscribing = None;
                        self.error = Some(r.reason.filter(|_| r.status.is_some()).unwrap_or_else(|| "Couldn't subscribe to that feed.".into()));
                    }
                }
            }
            (Tag::Unsubscribe(id), res) => {
                self.unsubscribing.retain(|x| *x != id);
                match res {
                    Ok(_) => return vec![self.load(), Effect::RefreshShelf],
                    Err(_) => self.error = Some("Couldn't unsubscribe from that show.".into()),
                }
            }
            _ => {}
        }
        Vec::new()
    }

    pub fn field(&mut self, id: FieldId) -> Option<&mut Field> {
        match id {
            FieldId::PodcastSearch => Some(&mut self.query),
            FieldId::PodcastFeed => Some(&mut self.feed),
            _ => None,
        }
    }
    pub fn fields(&self) -> Vec<(FieldId, &Field)> {
        vec![(FieldId::PodcastSearch, &self.query), (FieldId::PodcastFeed, &self.feed)]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::panels::kit::{Btn, BtnStyle, Row};
    use crate::panels::Model;
    use crate::server::http::Refusal;
    use serde_json::json;

    pub(super) fn shows_json() -> serde_json::Value {
        json!({ "enabled": true, "shows": [
            { "id": 1, "title": "Desert Island Discs", "author": "BBC Radio 4", "newCount": 2, "feedUrl": "https://a/feed", "formerFeedUrls": ["https://old/feed"] },
            { "id": 2, "title": "Quiet", "author": null, "newCount": 0, "feedUrl": "https://q/feed" }
        ] })
    }
    pub(super) fn up() -> Podcasts {
        let (mut p, fx) = Podcasts::open();
        assert!(fx.contains(&Effect::Get { tag: Tag::Shows(1), path: "/api/podcasts/shows".into() }));
        p.answer(Tag::Shows(1), Ok(shows_json()));
        p
    }
    fn all_rows(items: &[Item]) -> Vec<Row> {
        items.iter().filter_map(|i| if let Item::Rows { rows, .. } = i { Some(rows.clone()) } else { None }).flatten().collect()
    }
    fn rows_of(items: &[Item], id: &str) -> Vec<Row> {
        items.iter().filter_map(|i| match i { Item::Rows { testid: Some(t), rows, .. } if *t == id => Some(rows.clone()), _ => None }).flatten().collect()
    }
    fn button(items: &[Item], f: FieldId) -> Btn {
        items.iter().find_map(|i| match i { Item::Field { id, button, .. } if *id == f => Some(button.clone()), _ => None }).unwrap()
    }
    fn said(items: &[Item]) -> Vec<String> {
        items.iter().filter_map(|i| match i { Item::Error { text, .. } | Item::Empty { text, .. } => Some(text.clone()), _ => None }).collect()
    }
    fn results() -> serde_json::Value {
        json!({ "results": [
            { "title": "A", "author": "x", "feedUrl": "https://old/feed", "genre": "History" },
            { "title": "B", "author": null, "feedUrl": "https://b/feed", "genre": "Comedy" },
            { "title": "C", "author": "z", "feedUrl": "https://c/feed", "genre": "History" },
            { "title": "D", "author": "w", "feedUrl": "https://d/feed", "genre": null }
        ] })
    }
    fn searched() -> Podcasts {
        let mut p = up();
        p.field(FieldId::PodcastSearch).unwrap().set_value("history");
        assert_eq!(p.tap(PanelTap::Go(FieldId::PodcastSearch)), vec![Effect::Get { tag: Tag::PodcastSearch(1), path: "/api/podcasts/search?q=history".into() }]);
        p.answer(Tag::PodcastSearch(1), Ok(results()));
        p
    }

    #[test]
    fn group_by_genre_matches_the_web() {
        // format.test.ts: groups in the order of their best result, unknown as Other
        let r = |t: &str, g: Option<&str>| DirectoryShow { title: t.into(), genre: g.map(str::to_string), ..Default::default() };
        let list = [r("A", Some("History")), r("B", Some("Comedy")), r("C", Some("History")), r("D", None)];
        let g = group_by_genre(&list);
        let names: Vec<(String, Vec<String>)> = g.iter().map(|(n, i)| (n.clone(), i.iter().map(|s| s.title.clone()).collect())).collect();
        assert_eq!(names, vec![("History".into(), vec!["A".into(), "C".into()]), ("Comedy".into(), vec!["B".into()]), ("Other".into(), vec!["D".into()])]);
        // drawn so: a section per group, its h4, its rows
        let items = searched().items();
        let begins: Vec<String> = items.iter().filter_map(|i| match i { Item::Begin { testid: "podcast-group", key, .. } => Some(key.clone()), _ => None }).collect();
        assert_eq!(begins, ["History", "Comedy", "Other"]);
        assert!(items.contains(&Item::H4("Comedy".into())));
        assert!(items.iter().any(|i| matches!(i, Item::Begin { testid: "podcast-results", .. })));
        let r = all_rows(&items).into_iter().filter(|r| r.testid == Some("podcast-result")).collect::<Vec<_>>();
        assert_eq!(r.iter().map(|r| r.title.as_str()).collect::<Vec<_>>(), ["A", "C", "B", "D"]);
        assert_eq!((r[0].sub.as_str(), r[0].key.as_str()), ("x", "https://old/feed"));
    }

    #[test]
    fn subscribe_shows_the_server_s_words_and_clears_the_feed() {
        let mut p = up();
        p.field(FieldId::PodcastFeed).unwrap().set_value(" https://n/feed ");
        let fx = p.tap(PanelTap::Go(FieldId::PodcastFeed));
        assert_eq!(fx, vec![Effect::Send { tag: Tag::Subscribe("https://n/feed".into()), method: "POST", path: "/api/podcasts/shows".into(), body: Some(json!({ "feedUrl": "https://n/feed" })) }]);
        let b = button(&p.items(), FieldId::PodcastFeed);
        assert_eq!((b.label.as_str(), b.disabled, b.testid), ("Subscribing\u{2026}", true, "podcast-feed-add"));
        p.answer(Tag::Subscribe("https://n/feed".into()), Err(Refusal { status: Some(400), reason: Some("That address is not a podcast feed".into()) }));
        assert!(said(&p.items()).contains(&"That address is not a podcast feed".to_string()), "the server's own words");
        assert_eq!(p.field(FieldId::PodcastFeed).unwrap().value, " https://n/feed ", "kept to fix");
        p.tap(PanelTap::Go(FieldId::PodcastFeed));
        p.answer(Tag::Subscribe("https://n/feed".into()), Err(Refusal::default()));
        assert!(said(&p.items()).contains(&"Couldn't subscribe to that feed.".to_string()));
        p.tap(PanelTap::Go(FieldId::PodcastFeed));
        assert_eq!(p.answer(Tag::Subscribe("https://n/feed".into()), Ok(json!({ "id": 9 }))), vec![Effect::Get { tag: Tag::Shows(2), path: "/api/podcasts/shows".into() }, Effect::RefreshShelf]);
        p.answer(Tag::Shows(2), Ok(shows_json()));
        assert_eq!(p.field(FieldId::PodcastFeed).unwrap().value, "", "cleared: it came from the field");
        // a result's Subscribe leaves the field alone
        p.field(FieldId::PodcastFeed).unwrap().set_value("typing");
        p.tap(PanelTap::Subscribe("https://b/feed".into()));
        p.answer(Tag::Subscribe("https://b/feed".into()), Ok(json!({})));
        assert_eq!(p.field(FieldId::PodcastFeed).unwrap().value, "typing");
        p.answer(Tag::Shows(3), Ok(shows_json()));
        // review B: Subscribing… holds until the shows reload says Subscribed, as the web's finally
        p.field(FieldId::PodcastSearch).unwrap().set_value("x");
        p.tap(PanelTap::Go(FieldId::PodcastSearch));
        p.answer(Tag::PodcastSearch(1), Ok(json!({ "results": [{ "title": "N", "feedUrl": "https://n2/feed", "genre": "News" }] })));
        p.tap(PanelTap::Subscribe("https://n2/feed".into()));
        let label = |p: &Podcasts| all_rows(&p.items()).into_iter().find(|r| r.key == "https://n2/feed").unwrap().right[0].clone();
        assert_eq!((label(&p).label.as_str(), label(&p).disabled), ("Subscribing\u{2026}", true));
        p.answer(Tag::Subscribe("https://n2/feed".into()), Ok(json!({})));
        assert_eq!(label(&p).label, "Subscribing\u{2026}", "until the shows come");
        let mut with = shows_json();
        with["shows"].as_array_mut().unwrap().push(json!({ "id": 5, "title": "N", "feedUrl": "https://n2/feed", "newCount": 0 }));
        p.answer(Tag::Shows(4), Ok(with));
        assert_eq!((label(&p).label.as_str(), label(&p).disabled), ("Subscribed", true));
    }

    #[test]
    fn the_feed_button_and_enter_wait_while_busy() {
        // Review Focus 1 and ruling 3
        let mut p = up();
        let b = button(&p.items(), FieldId::PodcastFeed);
        assert!(b.disabled, "blank: disabled");
        assert!(p.tap(PanelTap::Go(FieldId::PodcastFeed)).is_empty(), "Enter on a blank feed does nothing");
        p.field(FieldId::PodcastFeed).unwrap().set_value("https://n/feed");
        assert!(!button(&p.items(), FieldId::PodcastFeed).disabled);
        assert_eq!(p.tap(PanelTap::Go(FieldId::PodcastFeed)).len(), 1);
        assert!(p.tap(PanelTap::Go(FieldId::PodcastFeed)).is_empty(), "a second Enter waits");
        assert!(p.tap(PanelTap::Subscribe("https://b/feed".into())).is_empty(), "so does a result's Subscribe");
        // a search in flight: Subscribe waits too, and a second search is ignored
        let mut p = up();
        p.field(FieldId::PodcastSearch).unwrap().set_value("x");
        p.tap(PanelTap::Go(FieldId::PodcastSearch));
        let s = button(&p.items(), FieldId::PodcastSearch);
        assert_eq!((s.label.as_str(), s.disabled, s.testid), ("Searching\u{2026}", true, "podcast-search-go"));
        assert!(p.tap(PanelTap::Go(FieldId::PodcastSearch)).is_empty());
        p.field(FieldId::PodcastFeed).unwrap().set_value("https://n/feed");
        assert!(button(&p.items(), FieldId::PodcastFeed).disabled);
        assert!(p.tap(PanelTap::Go(FieldId::PodcastFeed)).is_empty());
        p.answer(Tag::PodcastSearch(0), Ok(results()));
        assert!(p.items().iter().all(|i| !matches!(i, Item::Head { .. })), "an older answer is dropped");
        p.answer(Tag::PodcastSearch(1), Err(Refusal::default()));
        assert!(said(&p.items()).contains(&"The podcast directory couldn't be reached. Try again in a moment.".to_string()));
        assert!(said(&p.items()).contains(&"No shows found.".to_string()));
    }

    #[test]
    fn subscribed_counts_former_feed_urls() {
        let p = searched();
        let r = all_rows(&p.items()).into_iter().filter(|r| r.testid == Some("podcast-result")).collect::<Vec<_>>();
        let a = &r[0].right[0];
        assert_eq!((a.label.as_str(), a.disabled, a.testid, a.key.as_str(), a.style), ("Subscribed", true, "podcast-subscribe", "https://old/feed", BtnStyle::Pill));
        assert_eq!((r[1].right[0].label.as_str(), r[1].right[0].disabled), ("Subscribe", false));
    }

    #[test]
    fn unsubscribe_asks_first_and_one_row_at_a_time() {
        let mut p = up();
        let ids = |p: &Podcasts| rows_of(&p.items(), "podcast-shows").iter().map(|r| r.right.iter().map(|b| b.testid).collect::<Vec<_>>()).collect::<Vec<_>>();
        assert_eq!(ids(&p), vec![vec!["podcast-unsubscribe"], vec!["podcast-unsubscribe"]]);
        let shows = rows_of(&p.items(), "podcast-shows");
        assert_eq!((shows[0].sub.as_str(), shows[1].sub.as_str()), ("BBC Radio 4 \u{b7} 2 new", ""));
        assert_eq!(shows[0].lead, crate::panels::kit::Lead::Glyph("\u{1f399}\u{fe0f}".into()));
        assert!(p.tap(PanelTap::Unsubscribe(1)).is_empty());
        assert_eq!(ids(&p), vec![vec!["podcast-unsubscribe-confirm", "podcast-unsubscribe-cancel"], vec!["podcast-unsubscribe"]]);
        p.tap(PanelTap::Unsubscribe(2));
        assert_eq!(ids(&p), vec![vec!["podcast-unsubscribe"], vec!["podcast-unsubscribe-confirm", "podcast-unsubscribe-cancel"]]);
        let confirm = rows_of(&p.items(), "podcast-shows")[1].right[0].clone();
        assert_eq!((confirm.label.as_str(), confirm.style), ("Unsubscribe?", BtnStyle::Remove));
        p.tap(PanelTap::UnsubscribeCancel);
        assert_eq!(ids(&p)[1], vec!["podcast-unsubscribe"]);
        p.tap(PanelTap::Unsubscribe(2));
        assert_eq!(p.tap(PanelTap::UnsubscribeConfirm(2)), vec![Effect::Send { tag: Tag::Unsubscribe(2), method: "DELETE", path: "/api/podcasts/shows/2".into(), body: None }]);
        assert_eq!(p.answer(Tag::Unsubscribe(2), Ok(json!({ "ok": true }))), vec![Effect::Get { tag: Tag::Shows(2), path: "/api/podcasts/shows".into() }, Effect::RefreshShelf]);
        p.tap(PanelTap::UnsubscribeConfirm(1));
        p.answer(Tag::Unsubscribe(1), Err(Refusal::default()));
        assert!(said(&p.items()).contains(&"Couldn't unsubscribe from that show.".to_string()));
        // load failure and the empty line
        let (mut q, _) = Podcasts::open();
        q.answer(Tag::Shows(1), Err(Refusal::default()));
        let s = said(&q.items());
        assert!(s.contains(&"Couldn't load your shows.".to_string()));
        assert!(s.contains(&"No shows yet. Search above, and what you subscribe to appears on the Podcasts shelf.".to_string()));
    }

    #[test]
    fn top_10s_clears_the_results() {
        let mut p = searched();
        let items = p.items();
        let head = items.iter().find_map(|i| match i { Item::Head { title, button } => Some((title.clone(), button.clone())), _ => None }).unwrap();
        assert_eq!((head.0.as_str(), head.1.label.as_str(), head.1.testid, head.1.style), ("Results", "Top 10s", "podcast-show-charts", BtnStyle::Head));
        assert!(p.tap(head.1.tap).is_empty());
        assert_eq!(p.field(FieldId::PodcastSearch).unwrap().value, "", "the query goes too");
        assert!(p.items().iter().all(|i| !matches!(i, Item::Head { .. } | Item::Begin { testid: "podcast-results", .. })));
    }

    fn cats() -> serde_json::Value {
        json!({ "categories": [{ "id": 1301, "name": "Arts" }, { "id": 1303, "name": "Comedy" }, { "id": 1489, "name": "News" }] })
    }
    fn chart(n: usize, genre: &str) -> serde_json::Value {
        json!({ "results": (0..n).map(|i| json!({ "title": format!("{genre} {i}"), "author": "a", "feedUrl": format!("https://{genre}/{i}"), "genre": genre })).collect::<Vec<_>>() })
    }
    fn top(id: u64) -> Effect {
        Effect::Get { tag: Tag::Top(id), path: format!("/api/podcasts/categories/{id}/top") }
    }
    fn charts(items: &[Item]) -> Vec<(String, Vec<String>)> {
        let mut out: Vec<(String, Vec<String>)> = Vec::new();
        for i in items {
            match i {
                Item::Begin { testid: "podcast-chart", state, .. } => out.push((state[0].1.clone(), Vec::new())),
                Item::Empty { text, .. } if !out.is_empty() => out.last_mut().unwrap().1.push(text.clone()),
                Item::Rows { rows, ranked: true, .. } => out.last_mut().unwrap().1.extend(rows.iter().map(|r| format!("{} {}", r.rank.unwrap(), r.title))),
                _ => {}
            }
        }
        out
    }

    #[test]
    fn charts_load_one_at_a_time_in_page_order() {
        // ruling 10: as the web, the top of the page fills first
        let (mut p, fx) = Podcasts::open();
        assert_eq!(fx, vec![Effect::Get { tag: Tag::Shows(1), path: "/api/podcasts/shows".into() }, Effect::Get { tag: Tag::Categories, path: "/api/podcasts/categories".into() }]);
        assert_eq!(p.answer(Tag::Categories, Ok(cats())), vec![top(1301)]);
        assert_eq!(p.answer(Tag::Top(1301), Ok(chart(10, "Arts"))), vec![top(1303)]);
        assert_eq!(p.answer(Tag::Top(1303), Err(Refusal::default())), vec![top(1489)], "a failed chart goes on to the next");
        assert!(p.answer(Tag::Top(1489), Ok(chart(2, "News"))).is_empty(), "the last");
        let items = p.items();
        assert!(items.contains(&Item::H3("Top 10 by category".into())));
        let jumps = items.iter().find_map(|i| match i { Item::Buttons { testid: "podcast-categories", btns } => Some(btns.clone()), _ => None }).unwrap();
        assert_eq!(jumps.iter().map(|b| (b.label.as_str(), b.testid, b.style, b.tap.clone())).collect::<Vec<_>>(), vec![("Arts", "podcast-category", BtnStyle::Cat, PanelTap::Jump(1301)), ("Comedy", "podcast-category", BtnStyle::Cat, PanelTap::Jump(1303)), ("News", "podcast-category", BtnStyle::Cat, PanelTap::Jump(1489))]);
    }

    #[test]
    fn a_failed_category_list_hides_the_section() {
        let (mut p, _) = Podcasts::open();
        assert!(p.answer(Tag::Categories, Err(Refusal::default())).is_empty());
        assert!(!p.items().iter().any(|i| matches!(i, Item::H3(t) if t == "Top 10 by category")));
        assert!(p.items().iter().all(|i| !matches!(i, Item::Error { .. })), "and says nothing");
        let (mut p, _) = Podcasts::open();
        p.answer(Tag::Categories, Ok(json!({ "categories": [] })));
        assert!(!p.items().iter().any(|i| matches!(i, Item::Buttons { .. })), "none: no section");
    }

    #[test]
    fn each_chart_says_loading_failed_empty_or_ranks() {
        let (mut p, _) = Podcasts::open();
        p.answer(Tag::Categories, Ok(cats()));
        assert_eq!(charts(&p.items()), vec![("Arts".into(), vec!["Loading\u{2026}".into()]), ("Comedy".into(), vec!["Loading\u{2026}".into()]), ("News".into(), vec!["Loading\u{2026}".into()])]);
        p.answer(Tag::Top(1301), Ok(chart(3, "Arts")));
        p.answer(Tag::Top(1303), Err(Refusal::default()));
        p.answer(Tag::Top(1489), Ok(chart(0, "News")));
        assert_eq!(charts(&p.items()), vec![
            ("Arts".into(), vec!["1 Arts 0".into(), "2 Arts 1".into(), "3 Arts 2".into()]),
            ("Comedy".into(), vec!["Couldn't load the Comedy chart. Try again later.".into()]),
            ("News".into(), vec!["Nothing in this chart.".into()]),
        ]);
        // each under its heading, in a section keyed by its id
        let items = p.items();
        assert!(items.contains(&Item::H4("Comedy".into())));
        assert!(items.iter().any(|i| matches!(i, Item::Begin { testid: "podcast-chart", key, .. } if key == "1303")));
        // ranked rows subscribe as results do
        let r = all_rows(&items).into_iter().find(|r| r.rank == Some(1)).unwrap();
        assert_eq!((r.testid, r.right[0].testid), (Some("podcast-result"), "podcast-subscribe"));
        // a search hides the charts; Top 10s brings them back
        p.field(FieldId::PodcastSearch).unwrap().set_value("x");
        p.tap(PanelTap::Go(FieldId::PodcastSearch));
        p.answer(Tag::PodcastSearch(1), Ok(results()));
        assert!(charts(&p.items()).is_empty());
        p.tap(PanelTap::ShowCharts);
        assert_eq!(charts(&p.items()).len(), 3);
    }

    fn podcasts_panel() -> (crate::panels::Panel, crate::geom::Metrics, crate::text::Text) {
        let (mut panel, _) = crate::panels::Panel::open(crate::panels::PanelKind::Podcasts, 1);
        let a = |tag, v| crate::panels::Answer { serial: 1, tag, result: Ok(v) };
        panel.answer(a(Tag::Shows(1), shows_json()));
        panel.answer(a(Tag::Categories, json!({ "categories": [{ "id": 1, "name": "Arts" }, { "id": 2, "name": "Comedy" }, { "id": 3, "name": "News" }, { "id": 4, "name": "Sport" }] })));
        (panel, crate::geom::metrics(2560.0, 720.0, 1.0, "auto"), crate::text::Text::new(1.0))
    }

    #[test]
    fn a_jump_holds_its_heading_while_charts_land_above_it() {
        // Review Focus 3 and ruling 9
        let (mut panel, m, mut t) = podcasts_panel();
        let a = |tag, v| crate::panels::Answer { serial: 1, tag, result: Ok(v) };
        panel.answer(a(Tag::Top(1), chart(10, "Arts")));
        panel.relayout(&m, &mut t);
        assert!(panel.tap(PanelTap::Jump(3)).is_empty());
        // it eases there over 300 ms
        assert!(panel.step_pin(&m, &mut t, 1000.0), "moving");
        assert!(panel.step_pin(&m, &mut t, 1150.0));
        // its heading 16 from the top (scroll-margin-top), or as near as the list's end allows
        let head = |p: &crate::panels::Panel| {
            let l = p.laid().unwrap();
            (l.anchor("3").unwrap() - 16.0).min(l.content_h - 720.0)
        };
        let mid = panel.list.offset();
        assert!(mid > 0.0 && mid < head(&panel), "on its way: {mid}");
        assert!(!panel.step_pin(&m, &mut t, 1300.0), "there");
        assert!((panel.list.offset() - head(&panel)).abs() < 0.5);
        // a chart lands above it: the heading moves down the page, the panel follows at once
        let before = head(&panel);
        panel.answer(a(Tag::Top(2), chart(10, "Comedy")));
        assert!(!panel.step_pin(&m, &mut t, 1400.0));
        assert!(head(&panel) > before + 100.0, "{} {before}", head(&panel));
        assert!((panel.list.offset() - head(&panel)).abs() < 0.5, "held at its heading");
        // the last chart lets go
        panel.answer(a(Tag::Top(3), chart(10, "News")));
        panel.answer(a(Tag::Top(4), chart(10, "Sport")));
        panel.step_pin(&m, &mut t, 1500.0);
        let Model::Podcasts(p) = &panel.model else { panic!() };
        assert_eq!(p.pinned, None);
    }

    #[test]
    fn a_press_lets_the_pin_go() {
        let (mut panel, m, mut t) = podcasts_panel();
        panel.relayout(&m, &mut t);
        panel.tap(PanelTap::Jump(4));
        panel.step_pin(&m, &mut t, 0.0);
        panel.let_go();
        let at = panel.list.offset();
        let a = |tag, v| crate::panels::Answer { serial: 1, tag, result: Ok(v) };
        panel.answer(a(Tag::Top(1), chart(10, "Arts")));
        assert!(!panel.step_pin(&m, &mut t, 400.0), "no more easing");
        assert_eq!(panel.list.offset(), at, "the panel scrolls freely: it stays where it was let go");
    }

    #[test]
    fn a_closed_panel_stops_asking_for_charts() {
        let (mut panel, _) = crate::panels::Panel::open(crate::panels::PanelKind::Podcasts, 7);
        panel.answer(crate::panels::Answer { serial: 7, tag: Tag::Categories, result: Ok(cats()) });
        let mut up = Some(panel);
        up.take(); // ✕ while the first chart is on its way
        assert!(crate::panels::deliver(&mut up, crate::panels::Answer { serial: 7, tag: Tag::Top(1301), result: Ok(chart(10, "Arts")) }).is_empty(), "no next chart asked for");
    }

    #[test]
    fn a_jump_over_loaded_charts_eases_all_the_way_frame_by_frame() {
        // found on the Mac wall: with every chart in, a jump stopped part way
        let (mut panel, m, mut t) = podcasts_panel();
        let a = |tag, v| crate::panels::Answer { serial: 1, tag, result: Ok(v) };
        for id in 1..=4 {
            panel.answer(a(Tag::Top(id), chart(10, "X")));
        }
        panel.relayout(&m, &mut t);
        // as the app: the finger comes down (the list stops, any hold lets go), then the tap
        panel.guard.press();
        panel.list.drag_start();
        panel.let_go();
        panel.tap(PanelTap::Jump(3));
        let mut now = 5000.0;
        for _ in 0..40 {
            panel.list.step(1.0 / 60.0);
            panel.step_pin(&m, &mut t, now);
            now += 1000.0 / 60.0;
        }
        let l = panel.laid().unwrap();
        let want = (l.anchor("3").unwrap() - 16.0).min(l.content_h - 720.0);
        assert!((panel.list.offset() - want).abs() < 0.5, "{} vs {want}", panel.list.offset());
    }

    #[test]
    fn while_busy_every_subscribe_waits_and_says_so() {
        // review B: no test held the result rows' state while busy
        let mut p = searched();
        let rows = |p: &Podcasts| all_rows(&p.items()).into_iter().filter(|r| r.testid == Some("podcast-result")).map(|r| (r.right[0].label.clone(), r.right[0].disabled)).collect::<Vec<_>>();
        p.tap(PanelTap::Subscribe("https://b/feed".into()));
        let r = rows(&p);
        assert!(r.iter().all(|b| b.1), "every Subscribe waits");
        assert!(r.contains(&("Subscribing\u{2026}".into(), true)));
        // a search in flight holds them too
        let mut q = searched();
        q.field(FieldId::PodcastSearch).unwrap().set_value("y");
        q.tap(PanelTap::Go(FieldId::PodcastSearch));
        assert!(rows(&q).iter().all(|b| b.1));
    }

    #[test]
    fn a_second_unsubscribe_goes_and_an_older_list_is_dropped() {
        let mut p = up();
        assert_eq!(p.tap(PanelTap::UnsubscribeConfirm(1)).len(), 1);
        assert_eq!(p.tap(PanelTap::UnsubscribeConfirm(2)).len(), 1, "another show goes");
        assert!(p.tap(PanelTap::UnsubscribeConfirm(2)).is_empty(), "a repeat waits");
        p.answer(Tag::Unsubscribe(1), Ok(json!({}))); // load 2
        p.answer(Tag::Unsubscribe(2), Ok(json!({}))); // load 3
        p.answer(Tag::Shows(3), Ok(json!({ "shows": [] })));
        p.answer(Tag::Shows(2), Ok(shows_json()));
        assert!(rows_of(&p.items(), "podcast-shows").is_empty(), "the older list is dropped");
    }

    #[test]
    fn its_title_and_fields_are_the_web_s() {
        let items = up().items();
        assert_eq!(items[0], Item::H2 { text: "Podcasts".into(), testid: None });
        assert!(matches!(&items[1], Item::Field { id: FieldId::PodcastSearch, testid: "podcast-search-input", placeholder: "Search podcasts", .. }));
        assert!(matches!(&items[2], Item::Field { id: FieldId::PodcastFeed, testid: "podcast-feed-input", placeholder: "Or paste a feed address", .. }));
    }

    #[test]
    fn a_jump_to_the_last_group_reaches_its_heading_when_its_chart_lands() {
        // review C: the last chart let the pin go before the snap, leaving the heading low
        let (mut panel, m, mut t) = podcasts_panel();
        let a = |tag, v| crate::panels::Answer { serial: 1, tag, result: Ok(v) };
        for id in 1..=3 {
            panel.answer(a(Tag::Top(id), chart(10, "X")));
        }
        panel.relayout(&m, &mut t);
        panel.tap(PanelTap::Jump(4));
        let mut now = 0.0;
        for _ in 0..30 {
            panel.step_pin(&m, &mut t, now);
            now += 16.0;
        }
        panel.answer(a(Tag::Top(4), chart(10, "Sport")));
        panel.step_pin(&m, &mut t, now);
        let l = panel.laid().unwrap();
        let want = (l.anchor("4").unwrap() - 16.0).min(l.content_h - 720.0);
        assert!((panel.list.offset() - want).abs() < 0.5, "{} vs {want}", panel.list.offset());
        let Model::Podcasts(p) = &panel.model else { panic!() };
        assert_eq!(p.pinned, None, "and then it lets go");
    }

    #[test]
    fn a_jump_finishes_its_ease_when_the_last_chart_lands_mid_way() {
        // review C: the ease was dropped with the pin
        let (mut panel, m, mut t) = podcasts_panel();
        let a = |tag, v| crate::panels::Answer { serial: 1, tag, result: Ok(v) };
        for id in 1..=3 {
            panel.answer(a(Tag::Top(id), chart(10, "X")));
        }
        panel.relayout(&m, &mut t);
        panel.tap(PanelTap::Jump(2));
        panel.step_pin(&m, &mut t, 0.0);
        panel.step_pin(&m, &mut t, 100.0);
        panel.answer(a(Tag::Top(4), chart(10, "Sport")));
        let mut now = 116.0;
        while panel.step_pin(&m, &mut t, now) {
            now += 16.0;
        }
        let l = panel.laid().unwrap();
        let want = (l.anchor("2").unwrap() - 16.0).min(l.content_h - 720.0);
        assert!((panel.list.offset() - want).abs() < 0.5, "{} vs {want}", panel.list.offset());
    }
}
