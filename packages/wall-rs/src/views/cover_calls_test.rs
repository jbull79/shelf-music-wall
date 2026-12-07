//! What every kind of cover's ▶ plays, what its long push queues, and whether the player is on it
//! (the owner, 2026-10-27: the album's cover-only open on every shelf).

use super::album::AlbumView;
use super::playlist::PlaylistView;
use super::queue::QueueView;
use super::show::ShowView;
use super::starred::StarredView;
use super::station::StationView;
use super::top::TopView;
use super::{cover_state, CoverState, View};
use crate::calls::Call;
use crate::detail::Route;
use crate::server::model::*;
use serde_json::json;
use std::collections::HashSet;

fn fixture<T: serde::de::DeserializeOwned>(name: &str) -> T {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}
fn player(status: &str, current: serde_json::Value) -> PlayerState {
    PlayerState::from_value(&json!({ "status": status, "current": current, "queue": [current], "index": 0 }))
}
/// The player on `current`, its queue from `source` (PlayerState.source).
fn from(status: &str, current: serde_json::Value, source: &str) -> PlayerState {
    PlayerState::from_value(&json!({ "status": status, "current": current, "queue": [current], "index": 0, "source": source }))
}
fn stopped() -> PlayerState {
    PlayerState::from_value(&json!({ "status": "stopped", "current": null, "queue": [] }))
}
fn q(work_id: &str, kind: &str) -> Call {
    Call::Queue { work_id: work_id.into(), kind: kind.into(), at: "last".into() }
}

#[test]
fn an_album_plays_queues_and_knows_its_songs() {
    let d: AlbumDetail = fixture("album.json");
    let id = d.album.work_id.clone();
    let v = AlbumView::new(Route::Album(id.clone()), d, 64.0, None);
    assert_eq!(v.cover_play(), Some(vec![Call::Play { work_id: id.clone(), mode: "all".into() }]));
    assert_eq!(v.cover_queue(), Some(vec![q(&id, "album")]));
    assert!(v.holds(&player("playing", json!({ "workId": "h1:t", "albumWorkId": id }))));
    assert!(!v.holds(&player("playing", json!({ "workId": "h1:t", "albumWorkId": "h1:other" }))));
}

#[test]
fn a_playlist_plays_from_the_top_and_queues_its_entries() {
    let d: PlaylistDetail = fixture("playlist.json");
    let id = d.id;
    let entries: Vec<(String, String)> = d.items.iter().filter(|e| !e.missing).map(|e| (e.work_id.clone(), e.kind.clone())).collect();
    let v = PlaylistView::new(d, HashSet::new(), 64.0, None);
    assert_eq!(v.cover_play(), Some(vec![Call::PlayPlaylist { id, start_at: None }]));
    assert_eq!(v.cover_queue(), Some(entries.iter().map(|(w, k)| q(w, k)).collect()));
    assert!(v.holds(&from("paused", json!({ "workId": entries[0].0 }), &format!("playlist:{id}"))));
    assert!(!v.holds(&from("playing", json!({ "workId": entries[0].0 }), "album:h1:x")), "its song, played from its album: not the playlist's play");
    let empty = PlaylistView::new(serde_json::from_value(json!({ "id": 9, "name": "Empty", "items": [] })).unwrap(), HashSet::new(), 64.0, None);
    assert_eq!((empty.cover_play(), empty.cover_queue()), (None, None), "nothing to play");
}

#[test]
fn a_station_plays_and_its_long_push_does_nothing() {
    let s: KeptStation = fixture("station.json");
    let id = s.id;
    let v = StationView::new(s, vec![], StationHistory::default(), 64.0, &stopped());
    assert_eq!(v.cover_play(), Some(vec![Call::PlayStation { id }]));
    assert_eq!(v.cover_queue(), None, "the owner: nothing");
    assert!(v.holds(&player("playing", json!({ "workId": format!("station:{id}"), "live": true }))));
    assert!(!v.holds(&player("playing", json!({ "workId": "station:999" }))));
}

#[test]
fn a_show_plays_and_queues_its_episode_to_play_next() {
    let d: ShowDetail = fixture("show.json");
    let id = d.show.id;
    let v = ShowView::new(d.show, d.episodes, 64.0, &stopped());
    assert_eq!(v.cover_play(), Some(vec![Call::PlayShow { id }]));
    assert_eq!(v.cover_queue(), Some(vec![Call::QueueShow { id }]));
    assert!(v.holds(&player("playing", json!({ "workId": "episode:1", "showId": id }))));
    assert!(!v.holds(&player("playing", json!({ "workId": "episode:1", "showId": id + 1 }))));
}

#[test]
fn top_20_and_starred_play_as_their_play_all_and_queue_their_songs() {
    let top: TopPlayed = fixture("top-played.json");
    let ids: Vec<String> = top.songs.iter().map(|s| s.work_id.clone()).collect();
    let v = TopView::new(top, 64.0, &stopped());
    let mut want = vec![Call::PlayFrom { work_id: ids[0].clone(), source: "top20".into() }];
    want.extend(ids[1..].iter().map(|w| q(w, "track")));
    assert_eq!(v.cover_play(), Some(want));
    assert_eq!(v.cover_queue(), Some(ids.iter().map(|w| q(w, "track")).collect()));
    assert!(v.holds(&from("playing", json!({ "workId": ids[1] }), "top20")));
    assert!(!v.holds(&from("playing", json!({ "workId": ids[1] }), "album:h1:x")), "one of its songs from its album: not the Top 20's");

    let songs: FavouriteSongs = fixture("favourites.json");
    let playable: Vec<String> = songs.songs.iter().filter(|s| !s.missing).map(|s| s.work_id.clone()).collect();
    let v = StarredView::new(songs.songs, 64.0, &stopped());
    assert_eq!(v.cover_queue(), Some(playable.iter().map(|w| q(w, "track")).collect()));
    assert_eq!(v.cover_play().map(|c| c.len()), Some(playable.len()));
    assert_eq!(v.cover_play().unwrap()[0], Call::PlayFrom { work_id: playable[0].clone(), source: "favourites".into() });
    assert!(v.holds(&from("paused", json!({ "workId": playable[0] }), "favourites")));
    assert!(!v.holds(&from("paused", json!({ "workId": playable[0] }), "playlist:3")));
}

#[test]
fn the_play_queue_resumes_the_player_and_follows_it() {
    let p = player("paused", json!({ "workId": "h1:t", "albumWorkId": "h1:a" }));
    let v = QueueView::new(64.0, &p);
    assert_eq!(v.cover_play(), Some(vec![Call::Resume]));
    assert_eq!(v.cover_queue(), None);
    assert!(v.holds(&p));
    assert_eq!(cover_state(&v, &p), CoverState::Paused);
    assert_eq!(cover_state(&v, &stopped()), CoverState::Other);
}

#[test]
fn a_cover_shows_pause_only_for_its_own_music() {
    let d: AlbumDetail = fixture("album.json");
    let id = d.album.work_id.clone();
    let v = AlbumView::new(Route::Album(id.clone()), d, 64.0, None);
    assert_eq!(cover_state(&v, &player("playing", json!({ "workId": "h1:t", "albumWorkId": id }))), CoverState::Playing);
    assert_eq!(cover_state(&v, &player("playing", json!({ "workId": "h1:t", "albumWorkId": "h1:else" }))), CoverState::Other, "another album playing: ▶");
}

#[test]
fn a_playlist_of_albums_knows_its_own_play() {
    // review: an album item never matched the current track; now the player says where it came from
    let d: PlaylistDetail = serde_json::from_value(json!({ "id": 5, "name": "Mix", "items": [
        { "position": 0, "workId": "h1:alb", "kind": "album", "missing": false }
    ] })).unwrap();
    let v = PlaylistView::new(d, HashSet::new(), 64.0, None);
    assert!(v.holds(&from("playing", json!({ "workId": "h1:t1", "albumWorkId": "h1:alb" }), "playlist:5")));
    assert!(!v.holds(&from("playing", json!({ "workId": "h1:t1", "albumWorkId": "h1:alb" }), "album:h1:alb")));
}

#[test]
fn a_show_with_nothing_to_play_offers_nothing() {
    // review: ▶ on a show with no episodes yet sent a call the server refused, and left a false ⏸
    let d: ShowDetail = fixture("show.json");
    let v = ShowView::new(d.show, vec![], 64.0, &stopped());
    assert_eq!((v.cover_play(), v.cover_queue()), (None, None));
}
