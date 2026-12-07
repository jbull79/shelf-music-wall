//! What an opened spine shows: its route by id (F-16), its detail from the server, and when the
//! detail is fetched again.

use crate::data::{json, Get};
use crate::server::http::{enc, HttpError};
use crate::server::model::{
    AlbumDetail, FavouriteSong, FavouriteSongs, KeptStation, PlaylistDetail, PodcastEpisode, PodcastShow, Schedule, ScheduleEntry, ShowDetail, StationHistory,
    TopPlayed,
};
use std::collections::HashSet;

/// Which view an opened id shows (App.tsx renderSelected).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Route {
    Album(String),
    Playlist(u64),
    Station(u64),
    Show(u64),
    Queue,
    Top,
    Starred,
}

/// The view for a spine's id, by its prefix in the web wall's order; anything else is an album.
pub fn route(id: &str) -> Route {
    let num = |p: &str| id.strip_prefix(p).and_then(|n| n.parse::<u64>().ok());
    if id.starts_with("queue:") {
        Route::Queue
    } else if id.starts_with("top20:") {
        Route::Top
    } else if id.starts_with("favourites:") {
        Route::Starred
    } else if let Some(n) = num("station:") {
        Route::Station(n)
    } else if let Some(n) = num("podcast:") {
        Route::Show(n)
    } else if let Some(n) = num("playlist:") {
        Route::Playlist(n)
    } else {
        Route::Album(id.to_string())
    }
}

/// What a view draws, as the server gave it.
#[derive(Clone, Debug, PartialEq)]
pub enum Detail {
    Album(AlbumDetail),
    /// With the starred songs, so a row shows its real star (bug 6).
    Playlist { detail: PlaylistDetail, starred: HashSet<String> },
    Station { station: KeptStation, schedule: Vec<ScheduleEntry>, history: StationHistory },
    Show { show: PodcastShow, episodes: Vec<PodcastEpisode> },
    /// The queue is the player's state: nothing to fetch.
    Queue,
    Top(TopPlayed),
    Starred(Vec<FavouriteSong>),
}

/// Fetch a view's detail. Only the view's own record failing fails it: a playlist's starred songs
/// failing leaves every row unstarred. A station's schedule and history are fetched apart (F7.1).
pub fn fetch(route: &Route, g: &dyn Get) -> Result<Detail, HttpError> {
    Ok(match route {
        Route::Album(id) => Detail::Album(json(g, &format!("/api/album/{}", enc(id)))?),
        Route::Playlist(id) => {
            let detail: PlaylistDetail = json(g, &format!("/api/playlists/{id}"))?;
            let starred = json::<FavouriteSongs>(g, "/api/favourites/songs").map(|f| f.songs.into_iter().map(|s| s.work_id).collect()).unwrap_or_default();
            Detail::Playlist { detail, starred }
        }
        // the record alone: its schedule and history come on their own (`fetch_schedule`,
        // `fetch_history`), so a slow BBC schedule never holds the view back
        Route::Station(id) => Detail::Station { station: json(g, &format!("/api/radio/stations/{id}"))?, schedule: Vec::new(), history: StationHistory::default() },
        Route::Show(id) => {
            let d: ShowDetail = json(g, &format!("/api/podcasts/shows/{id}"))?;
            Detail::Show { show: d.show, episodes: d.episodes }
        }
        Route::Queue => Detail::Queue,
        // a failure is an empty list, as the web's views catch it (F10.1)
        Route::Top => Detail::Top(json(g, "/api/top-played").unwrap_or_default()),
        Route::Starred => Detail::Starred(json::<FavouriteSongs>(g, "/api/favourites/songs").map(|f| f.songs).unwrap_or_default()),
    })
}

/// A station's schedule or history, come after its record.
#[derive(Clone, Debug, PartialEq)]
pub enum StationPart {
    Schedule(Vec<ScheduleEntry>),
    History(StationHistory),
}

/// A station's programmes today; empty when they cannot be had (F7.1: the server asks the BBC).
pub fn fetch_schedule(id: u64, g: &dyn Get) -> Vec<ScheduleEntry> {
    json::<Schedule>(g, &format!("/api/radio/stations/{id}/schedule")).map(|s| s.schedule).unwrap_or_default()
}

/// What a station has announced; empty when it cannot be had.
pub fn fetch_history(id: u64, g: &dyn Get) -> StationHistory {
    json::<StationHistory>(g, &format!("/api/radio/stations/{id}/history")).unwrap_or_default()
}

/// When an open view fetches its detail again, beyond its own actions (F7.1, F9.1, FA.2, FA.3).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Refetch {
    /// The station's history alone (`fetch_history`), when what it says it is playing changes.
    pub live_title_change: bool,
    /// The show, when what is playing or the player's status changes (a pause saves a place).
    pub player_change: bool,
    /// After every shelf refresh.
    pub shelf_refresh: bool,
}

pub fn refetch_on(route: &Route) -> Refetch {
    match route {
        Route::Station(_) => Refetch { live_title_change: true, ..Refetch::default() },
        Route::Show(_) => Refetch { player_change: true, shelf_refresh: true, ..Refetch::default() },
        Route::Top | Route::Starred => Refetch { shelf_refresh: true, ..Refetch::default() },
        Route::Album(_) | Route::Playlist(_) | Route::Queue => Refetch::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::Get;
    use crate::server::http::HttpError;
    use std::collections::HashMap;

    const ALBUM: &str = include_str!("../tests/fixtures/album.json");
    const PLAYLIST: &str = include_str!("../tests/fixtures/playlist.json");
    const STATION: &str = include_str!("../tests/fixtures/station.json");
    const SCHEDULE: &str = include_str!("../tests/fixtures/station-schedule.json");
    const HISTORY: &str = include_str!("../tests/fixtures/station-history.json");
    const SHOW: &str = include_str!("../tests/fixtures/show.json");
    const FAVOURITES: &str = include_str!("../tests/fixtures/favourites.json");
    const TOP: &str = include_str!("../tests/fixtures/top-played.json");

    /// The server, as fixtures: a path not listed is a 404, one listed as Err is that status.
    struct Fake(HashMap<&'static str, Result<&'static str, u16>>);
    impl Get for Fake {
        fn get_bytes(&self, path: &str) -> Result<Vec<u8>, HttpError> {
            match self.0.get(path) {
                Some(Ok(b)) => Ok(b.as_bytes().to_vec()),
                Some(Err(s)) => Err(HttpError::Status(*s)),
                None => Err(HttpError::Status(404)),
            }
        }
    }
    fn server() -> Fake {
        Fake(HashMap::from([
            ("/api/album/h1%3A2dec047f1a2a65fb", Ok(ALBUM)),
            ("/api/playlists/1", Ok(PLAYLIST)),
            ("/api/radio/stations/2", Ok(STATION)),
            ("/api/radio/stations/2/schedule", Ok(SCHEDULE)),
            ("/api/radio/stations/2/history", Ok(HISTORY)),
            ("/api/podcasts/shows/1", Ok(SHOW)),
            ("/api/favourites/songs", Ok(FAVOURITES)),
            ("/api/top-played", Ok(TOP)),
        ]))
    }

    #[test]
    fn a_failed_top_20_or_starred_fetch_lists_nothing() {
        // F10.1: TopPlayedView and FavouritesView catch a failure and show the empty list (spec bug
        // 9's error view is the album, playlist, station and show's)
        let down = Fake(HashMap::from([("/api/top-played", Err(500)), ("/api/favourites/songs", Err(500))]));
        assert_eq!(fetch(&Route::Top, &down), Ok(Detail::Top(Default::default())));
        assert_eq!(fetch(&Route::Starred, &down), Ok(Detail::Starred(Vec::new())));
        assert!(fetch(&Route::Album("h1:x".into()), &down).is_err(), "an album still says it failed");
    }

    #[test]
    fn routes_follow_the_id_prefix() {
        assert_eq!(route("queue:"), Route::Queue);
        assert_eq!(route("top20:"), Route::Top);
        assert_eq!(route("favourites:"), Route::Starred);
        assert_eq!(route("station:7"), Route::Station(7));
        assert_eq!(route("podcast:3"), Route::Show(3));
        assert_eq!(route("playlist:12"), Route::Playlist(12));
        assert_eq!(route("h1:abc"), Route::Album("h1:abc".into()));
    }

    #[test]
    fn every_detail_parses() {
        let s = server();
        let Detail::Album(a) = fetch(&Route::Album("h1:2dec047f1a2a65fb".into()), &s).unwrap() else { panic!() };
        assert_eq!((a.album.title.as_str(), a.album.album_artist.as_str()), ("The Best Of", "ABBA"));
        assert_eq!((a.album.year, a.album.track_count, a.album.duration_s), (Some(1980), 9, 2132.0));
        assert_eq!((a.tracks.len(), a.starred_count, a.album_starred, a.album.starred), (9, 2, false, true), "albumStarred is its own flag");
        assert_eq!(a.tracks[0].track, Some(1));
        let Detail::Playlist { detail, .. } = fetch(&Route::Playlist(1), &s).unwrap() else { panic!() };
        assert_eq!(detail.name, "new play list");
        assert_eq!(detail.items.iter().map(|i| i.kind.as_str()).collect::<Vec<_>>(), ["track", "track", "album", "track"]);
        assert_eq!(detail.items[2].track_count, Some(60));
        let Detail::Station { station, .. } = fetch(&Route::Station(2), &s).unwrap() else { panic!() };
        assert_eq!((station.name.as_str(), station.bitrate, station.codec.as_deref()), ("BBC Radio 1", Some(101000), Some("AAC+")));
        assert!(station.has_metadata && station.available && station.unplayable_reason.is_none());
        let (schedule, history) = (fetch_schedule(2, &s), fetch_history(2, &s));
        assert_eq!((schedule.len(), history.played.len()), (17, 10));
        assert_eq!(history.played[0].first_heard.as_deref(), Some("2026-10-08 19:29:30"));
        let Detail::Show { show, episodes } = fetch(&Route::Show(1), &s).unwrap() else { panic!() };
        assert_eq!((show.new_count, episodes.len()), (9, 12));
        assert!(episodes[0].is_new && !episodes[0].played && episodes[0].position_s == 0.0);
        let Detail::Top(t) = fetch(&Route::Top, &s).unwrap() else { panic!() };
        assert!(!t.songs.is_empty() && t.songs.iter().all(|s| !s.work_id.is_empty()));
        let Detail::Starred(songs) = fetch(&Route::Starred, &s).unwrap() else { panic!() };
        assert_eq!(songs[0].title, "Waterloo");
        assert!(matches!(fetch(&Route::Queue, &s).unwrap(), Detail::Queue));
    }

    /// The fixtures' server, recording every path asked for.
    struct Logged(Fake, std::cell::RefCell<Vec<String>>);
    impl Get for Logged {
        fn get_bytes(&self, path: &str) -> Result<Vec<u8>, HttpError> {
            self.1.borrow_mut().push(path.to_string());
            self.0.get_bytes(path)
        }
    }

    #[test]
    fn a_station_opens_on_its_own_record_alone() {
        // the schedule can wait on the BBC for seconds; the view must not (the web shows the
        // station as soon as its record comes, and fills "On today" in later)
        let s = Logged(server(), Default::default());
        let Detail::Station { station, schedule, history } = fetch(&Route::Station(2), &s).unwrap() else { panic!() };
        assert_eq!(s.1.borrow().as_slice(), ["/api/radio/stations/2"]);
        assert_eq!(station.name, "BBC Radio 1");
        assert!(schedule.is_empty() && history.played.is_empty());
        assert_eq!(fetch_schedule(2, &s.0).len(), 17);
        assert_eq!(fetch_history(2, &s.0).played.len(), 10);
    }

    #[test]
    fn a_station_without_schedule_or_history_still_loads() {
        let mut s = server();
        s.0.insert("/api/radio/stations/2/schedule", Err(500));
        s.0.insert("/api/radio/stations/2/history", Err(500));
        assert!(fetch_schedule(2, &s).is_empty());
        assert!(fetch_history(2, &s).played.is_empty() && fetch_history(2, &s).current.is_none());
        assert!(fetch(&Route::Station(2), &s).is_ok());
        s.0.insert("/api/radio/stations/2", Err(500));
        assert_eq!(fetch(&Route::Station(2), &s).unwrap_err(), HttpError::Status(500));
    }

    #[test]
    fn a_playlist_knows_which_tracks_are_starred() {
        // bug 6: the rows show the real star, from the starred songs
        let mut s = server();
        let fav: serde_json::Value = serde_json::from_str(FAVOURITES).unwrap();
        let first_fav = fav["songs"][0]["workId"].as_str().unwrap().to_string();
        let mut pl: serde_json::Value = serde_json::from_str(PLAYLIST).unwrap();
        pl["items"][0]["workId"] = first_fav.clone().into();
        let pl: &'static str = Box::leak(pl.to_string().into_boxed_str());
        s.0.insert("/api/playlists/1", Ok(pl));
        let Detail::Playlist { detail, starred } = fetch(&Route::Playlist(1), &s).unwrap() else { panic!() };
        assert!(starred.contains(&first_fav));
        assert!(!starred.contains(&detail.items[1].work_id));
        // the starred songs failing leaves every row unstarred, not the view unopened
        s.0.insert("/api/favourites/songs", Err(500));
        let Detail::Playlist { starred, .. } = fetch(&Route::Playlist(1), &s).unwrap() else { panic!() };
        assert!(starred.is_empty());
    }

    #[test]
    fn refetch_rules_per_route() {
        assert!(refetch_on(&Route::Station(2)).live_title_change);
        let show = refetch_on(&Route::Show(1));
        assert!(show.player_change && show.shelf_refresh && !show.live_title_change);
        assert!(refetch_on(&Route::Top).shelf_refresh && refetch_on(&Route::Starred).shelf_refresh);
        let album = refetch_on(&Route::Album("x".into()));
        assert!(!album.player_change && !album.shelf_refresh && !album.live_title_change);
        assert_eq!(refetch_on(&Route::Queue), Refetch::default(), "the queue is the player state itself");
    }
}
