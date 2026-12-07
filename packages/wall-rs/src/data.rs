//! Everything the wall shows, fetched together: the display settings and every shelf's items
//! (inventory F-03, F-04, F-15, F-20, F-21).

use crate::server::http::{Http, HttpError};
use crate::server::model::{Item, PlayerState, Ready, ShelfList, ShelfResponse, TopPlayed};
use serde::de::DeserializeOwned;
use std::time::Duration;

/// Something that answers GETs: the server (`Http`), or a fake in tests.
pub trait Get {
    fn get_bytes(&self, path: &str) -> Result<Vec<u8>, HttpError>;
}

impl Get for Http {
    fn get_bytes(&self, path: &str) -> Result<Vec<u8>, HttpError> {
        Http::get_bytes(self, path)
    }
}

pub(crate) fn json<T: DeserializeOwned>(g: &dyn Get, path: &str) -> Result<T, HttpError> {
    serde_json::from_slice(&g.get_bytes(path)?).map_err(|e| HttpError::Decode(e.to_string()))
}

#[derive(Clone, Debug)]
pub struct ShelfRow {
    pub kind: String,
    pub label: String,
    pub count: usize,
    pub items: Vec<Item>,
}

#[derive(Clone, Debug)]
pub struct WallData {
    pub settings: ShelfResponse,
    pub shelves: Vec<ShelfRow>,
    /// For the Top 20 spine's covers.
    pub top: TopPlayed,
}

/// The display settings, then every shelf (F-20: one shelf failing empties them all; the list
/// failing leaves no shelves), and the most played. The settings failing is an error, so the caller
/// waits for a server that is still starting (`until_up`).
pub fn fetch_all(g: &dyn Get) -> Result<WallData, HttpError> {
    let settings: ShelfResponse = json(g, "/api/shelf?albums=none")?;
    let list: ShelfList = json(g, "/api/shelves").unwrap_or_default();
    let mut shelves: Vec<ShelfRow> = list.shelves.into_iter().map(|s| ShelfRow { kind: s.kind, label: s.label, count: s.count, items: Vec::new() }).collect();
    let mut all = Vec::with_capacity(shelves.len());
    let mut failed = false;
    for s in &shelves {
        match json::<crate::server::model::ShelfItems>(g, &format!("/api/shelves/{}", s.kind)) {
            Ok(i) => all.push(i.items_raw()),
            Err(e) => {
                log::warn!("shelf {}: {e}", s.kind);
                failed = true;
                break;
            }
        }
    }
    if !failed {
        for (s, items) in shelves.iter_mut().zip(all) {
            s.items = items;
        }
    }
    let top: TopPlayed = json(g, "/api/top-played").unwrap_or_default();
    Ok(WallData { settings, shelves, top })
}

/// The Play Queue and Top 20 spines the web wall puts first on the Playlists shelf (F-15).
/// Built fresh for each view, never stored in the shelf, so a player update cannot stack them.
pub fn synthetic_items(player: &PlayerState, _top: &TopPlayed) -> [Item; 2] {
    let n = player.upcoming();
    let subtitle = match n {
        0 => "empty".to_string(),
        1 => "1 track".to_string(),
        n => format!("{n} tracks"),
    };
    let queue = Item {
        id: "queue:".into(),
        kind: "playlists".into(),
        title: "Play Queue".into(),
        subtitle,
        label_colour: "light".into(),
        ..Item::default()
    };
    let top20 = Item {
        id: "top20:".into(),
        kind: "playlists".into(),
        title: "Top 20 Played".into(),
        subtitle: "most played".into(),
        label_colour: "light".into(),
        ..Item::default()
    };
    [queue, top20]
}

/// Wait until the server says it has warmed up (F-03): every 1 s; an error answer (an older
/// server without the route) counts as ready, no answer at all is waited out.
pub fn wait_ready(g: &dyn Get, mut sleep: impl FnMut(Duration)) {
    loop {
        match g.get_bytes("/api/ready") {
            Ok(b) => match serde_json::from_slice::<Ready>(&b) {
                Ok(r) if r.ready => return,
                _ => {}
            },
            Err(HttpError::Status(_)) => return,
            Err(_) => {}
        }
        sleep(Duration::from_secs(1));
    }
}

/// The captured fixtures as one wall (tests elsewhere draw it).
#[cfg(test)]
pub fn fixture_wall() -> WallData {
    fetch_all(&tests::fake(vec![])).unwrap()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::server::http::HttpError;
    use crate::server::model::PlayerState;
    use std::collections::HashMap;
    use std::sync::Mutex;

    /// Answers paths from the captured fixtures; listed paths fail.
    pub(crate) struct Fake {
        failing: Vec<&'static str>,
        asked: Mutex<Vec<String>>,
    }
    impl Get for Fake {
        fn get_bytes(&self, path: &str) -> Result<Vec<u8>, HttpError> {
            self.asked.lock().unwrap().push(path.to_string());
            if self.failing.iter().any(|f| path.starts_with(f)) {
                return Err(HttpError::Status(500));
            }
            let fx: HashMap<&str, &str> = [
                ("/api/shelf?albums=none", include_str!("../tests/fixtures/shelf.json")),
                ("/api/shelves", include_str!("../tests/fixtures/shelves.json")),
                ("/api/shelves/albums", include_str!("../tests/fixtures/shelves-albums.json")),
                ("/api/shelves/recent", include_str!("../tests/fixtures/shelves-recent.json")),
                ("/api/shelves/playlists", include_str!("../tests/fixtures/shelves-playlists.json")),
                ("/api/shelves/radio", include_str!("../tests/fixtures/shelves-radio.json")),
                ("/api/shelves/podcasts", include_str!("../tests/fixtures/shelves-podcasts.json")),
                ("/api/top-played", include_str!("../tests/fixtures/top-played.json")),
                ("/api/ready", r#"{"ready":true,"phase":"ready","elapsedMs":1}"#),
            ]
            .into();
            fx.get(path).map(|s| s.as_bytes().to_vec()).ok_or(HttpError::Status(404))
        }
    }
    pub(crate) fn fake(failing: Vec<&'static str>) -> Fake {
        Fake { failing, asked: Mutex::new(Vec::new()) }
    }

    #[test]
    fn every_shelf_kind_parses() {
        let d = fetch_all(&fake(vec![])).unwrap();
        let kinds: Vec<&str> = d.shelves.iter().map(|s| s.kind.as_str()).collect();
        assert_eq!(kinds, ["albums", "recent", "playlists", "radio", "podcasts"]);
        assert_eq!(d.shelves[0].items.len(), 1387);
        assert_eq!(d.shelves[1].items.len(), 40);
        let radio = &d.shelves[3].items[0];
        assert_eq!((radio.id.as_str(), radio.art_id.as_deref()), ("station:2", Some("st:2")));
        let pods = &d.shelves[4].items;
        assert!(pods[0].bookend && pods[0].title == "Comedy");
        assert_eq!(pods[1].badge.as_deref(), Some("6 new"));
        assert_eq!(d.shelves[2].items[0].covers.len(), 3);
        assert!(!d.top.songs.is_empty());
    }

    #[test]
    fn a_failing_shelf_empties_every_shelf_but_keeps_the_list() {
        let d = fetch_all(&fake(vec!["/api/shelves/radio"])).unwrap();
        assert_eq!(d.shelves.len(), 5);
        assert!(d.shelves.iter().all(|s| s.items.is_empty()));
    }

    #[test]
    fn no_list_no_rows() {
        let d = fetch_all(&fake(vec!["/api/shelves"])).unwrap();
        assert!(d.shelves.is_empty());
    }

    #[test]
    fn no_settings_is_an_error_to_wait_out() {
        assert!(fetch_all(&fake(vec!["/api/shelf?"])).is_err());
    }

    #[test]
    fn synthetic_spines_lead_the_playlists_shelf() {
        let d = fetch_all(&fake(vec![])).unwrap();
        let player = PlayerState::from_value(&serde_json::json!({
            "status": "playing", "index": 1,
            "current": {"workId": "t2", "albumWorkId": "h1:abc"},
            "queue": [{"workId": "t1"}, {"workId": "t2"}, {"workId": "t3"}, {"workId": "t4"}]
        }));
        let pl = synthetic_items(&player, &d.top);
        assert_eq!((pl[0].id.as_str(), pl[0].title.as_str(), pl[0].subtitle.as_str()), ("queue:", "Play Queue", "3 tracks"));
        // plain colours, no sleeves (the owner 2026-11-05)
        assert!(pl[0].covers.is_empty() && pl[1].covers.is_empty());
        assert_eq!((pl[1].id.as_str(), pl[1].title.as_str(), pl[1].subtitle.as_str()), ("top20:", "Top 20 Played", "most played"));
    }

    #[test]
    fn a_stopped_player_has_no_cover_on_the_queue_spine() {
        let stopped = PlayerState::from_value(&serde_json::json!({
            "status": "stopped", "index": 0,
            "current": {"workId": "t1", "albumWorkId": "h1:abc"},
            "queue": [{"workId": "t1"}]
        }));
        let pl = synthetic_items(&stopped, &Default::default());
        assert_eq!(pl[0].subtitle, "1 track");
        assert!(pl[0].covers.is_empty());
        assert_eq!(stopped.current_album(), None);
    }

    #[test]
    fn a_garbled_ready_answer_is_waited_out() {
        struct Seq(Mutex<Vec<Result<Vec<u8>, HttpError>>>);
        impl Get for Seq {
            fn get_bytes(&self, _: &str) -> Result<Vec<u8>, HttpError> {
                self.0.lock().unwrap().remove(0)
            }
        }
        let s = Seq(Mutex::new(vec![Ok(b"<html>".to_vec()), Ok(br#"{"ready":true}"#.to_vec())]));
        let mut slept = 0;
        wait_ready(&s, |_| slept += 1);
        assert_eq!(slept, 1);
    }

    #[test]
    fn the_queue_counts_one_and_none() {
        let one = PlayerState::from_value(&serde_json::json!({"status":"stopped","index":0,"current":null,"queue":[{"workId":"a"}]}));
        assert_eq!(synthetic_items(&one, &Default::default())[0].subtitle, "1 track");
        let none = synthetic_items(&PlayerState::default(), &Default::default());
        assert_eq!(none[0].subtitle, "empty");
        assert!(none[0].covers.is_empty());
    }

    #[test]
    fn ready_is_waited_for_and_a_missing_route_is_ready() {
        struct Seq(Mutex<Vec<Result<Vec<u8>, HttpError>>>);
        impl Get for Seq {
            fn get_bytes(&self, _: &str) -> Result<Vec<u8>, HttpError> {
                self.0.lock().unwrap().remove(0)
            }
        }
        let s = Seq(Mutex::new(vec![
            Err(HttpError::Transport("refused".into())),
            Ok(br#"{"ready":false}"#.to_vec()),
            Ok(br#"{"ready":true}"#.to_vec()),
        ]));
        let mut slept = 0;
        wait_ready(&s, |_| slept += 1);
        assert_eq!(slept, 2);
        let missing = Seq(Mutex::new(vec![Err(HttpError::Status(404))]));
        wait_ready(&missing, |_| panic!("a missing route is ready"));
    }
}
