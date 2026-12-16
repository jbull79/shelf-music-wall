//! Every request an open view makes (play, queue, star, hide, add, remove, mark), run in the order
//! they were asked for on one worker thread, each group's result handed back to the loop.

use crate::detail::Route;
use crate::server::http::{enc, HttpError};
use serde_json::{json, Value};
use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;

/// One request, as the web wall's `api.ts` makes it.
#[derive(Clone, Debug, PartialEq)]
pub enum Call {
    /// `mode`: "all", "favourites" or "track" (F2.2, F2.4).
    Play { work_id: String, mode: String },
    /// A track played from a list (a Top 20 or Starred Play all), saying which: the player's
    /// `source`, so that list's cover knows the play is its own.
    PlayFrom { work_id: String, source: String },
    /// `start_at`: the row to start from (none: Play all); `song`: the one tapped in that row's album.
    PlayPlaylist { id: u64, start_at: Option<u32>, song: Option<String> },
    PlayStation { id: u64 },
    PlayEpisode { id: u64 },
    /// A show's cover: its episode to play next, played or queued last (server podcasts/next.ts).
    PlayShow { id: u64 },
    QueueShow { id: u64 },
    ForgetEpisode { id: u64 },
    Stop,
    /// `at`: "next" or "last" (F4.2).
    Queue { work_id: String, kind: String, at: String },
    /// With the entry's work id, so the server refuses it if the queue changed under it (409).
    QueueRemove { position: u32, work_id: String },
    QueueClear,
    /// Top 20's Clear list: it counts again from now (the play history stays).
    TopClear,
    Star { work_id: String, kind: String, starred: bool },
    Hide { work_id: String, hidden: bool },
    AddToPlaylist { id: u64, work_id: String, kind: String },
    /// The work id is what the server checks the position against (a stale list is refused, 409).
    RemoveFromPlaylist { id: u64, position: u32, work_id: String },
    MarkPlayed { id: u64, played: bool },
    /// The player bar's (F4.1, F4.2, F4.4, F5.2, F6.8).
    Pause,
    Resume,
    Next,
    Previous,
    Seek { position_s: f64 },
    Volume { level: f32 },
    Destination { id: String },
    Shuffle { on: bool },
    /// "off", "all" or "one".
    Repeat { mode: String },
    /// The wall opened Settings for a new library: not again, even after a restart (review M4).
    LibraryOpened { source_id: i64 },
}

impl Call {
    /// Its method, path and JSON body.
    pub fn request(&self) -> (&'static str, String, Option<Value>) {
        let post = |p: &str, b: Value| ("POST", p.to_string(), Some(b));
        match self {
            Call::Play { work_id, mode } => post("/api/player/play", json!({ "workId": work_id, "mode": mode })),
            Call::PlayFrom { work_id, source } => post("/api/player/play", json!({ "workId": work_id, "mode": "track", "source": source })),
            Call::PlayPlaylist { id, start_at: None, .. } => post("/api/player/play-playlist", json!({ "playlistId": id })),
            Call::PlayPlaylist { id, start_at: Some(at), song: Some(song) } => post("/api/player/play-playlist", json!({ "playlistId": id, "startAt": at, "song": song })),
            Call::PlayPlaylist { id, start_at: Some(at), song: None } => post("/api/player/play-playlist", json!({ "playlistId": id, "startAt": at })),
            Call::PlayStation { id } => post("/api/player/play-station", json!({ "stationId": id })),
            Call::PlayEpisode { id } => post("/api/player/play-episode", json!({ "episodeId": id })),
            Call::PlayShow { id } => post("/api/player/play-show", json!({ "id": id })),
            Call::QueueShow { id } => post("/api/player/queue-show", json!({ "id": id })),
            Call::ForgetEpisode { id } => post("/api/player/forget-episode", json!({ "episodeId": id })),
            Call::Stop => ("POST", "/api/player/stop".into(), None),
            Call::Queue { work_id, kind, at } => post("/api/player/queue", json!({ "workId": work_id, "kind": kind, "where": at })),
            Call::QueueRemove { position, work_id } => post("/api/player/queue/remove", json!({ "position": position, "workId": work_id })),
            Call::QueueClear => ("POST", "/api/player/queue/clear".into(), None),
            Call::TopClear => ("POST", "/api/top-played/clear".into(), None),
            Call::Star { work_id, kind, starred } => post("/api/stars", json!({ "workId": work_id, "kind": kind, "starred": starred })),
            Call::Hide { work_id, hidden } => post(&format!("/api/albums/{}/hidden", enc(work_id)), json!({ "hidden": hidden })),
            Call::AddToPlaylist { id, work_id, kind } => post(&format!("/api/playlists/{id}/items"), json!({ "workId": work_id, "kind": kind })),
            Call::RemoveFromPlaylist { id, position, work_id } => ("DELETE", format!("/api/playlists/{id}/items/{position}"), Some(json!({ "workId": work_id }))),
            Call::MarkPlayed { id, played } => post(&format!("/api/podcasts/episodes/{id}/played"), json!({ "played": played })),
            Call::Pause => ("POST", "/api/player/pause".into(), None),
            Call::Resume => ("POST", "/api/player/resume".into(), None),
            Call::Next => ("POST", "/api/player/next".into(), None),
            Call::Previous => ("POST", "/api/player/previous".into(), None),
            Call::Seek { position_s } => post("/api/player/seek", json!({ "positionS": position_s })),
            Call::Volume { level } => post("/api/player/volume", json!({ "level": level })),
            Call::Destination { id } => post("/api/player/destination", json!({ "id": id })),
            Call::Shuffle { on } => post("/api/player/shuffle", json!({ "on": on })),
            Call::Repeat { mode } => post("/api/player/repeat", json!({ "mode": mode })),
            Call::LibraryOpened { source_id } => post("/api/library/check/summary/opened", json!({ "sourceId": source_id })),
        }
    }
}

/// What the loop does once a group of calls has run.
#[derive(Clone, Debug, PartialEq)]
pub enum CallTag {
    /// Fetch the open view's detail again.
    Refetch(Route),
    /// Fetch every shelf again.
    RefreshShelf,
    RefetchAndShelf(Route),
    /// An album taken off the shelf: on success the undo toast, a shelf refresh and the close (F2.2).
    Hidden { work_id: String, title: String },
    /// A playlist item removed: on success fetch the list and the shelf; on failure say why (409:
    /// the list changed elsewhere) and fetch the list again (F3.3).
    PlaylistRemove(Route),
    /// Added to the playlist named: the sheet closes on success, shows the error on failure (bug 8).
    SheetAdd { name: String, sheet: u64 },
    /// The Add sheet's work is done: close it (on success).
    CloseSheet,
    /// The Add sheet stays open with this message if the call failed (bug 8).
    SheetError(String),
    /// A cover's ▶/⏸: refused, the cover goes back to what the player says (its ⏸ was a guess).
    Cover,
    None,
}

/// How a request goes out: `Http::send` on the wall, a fake in tests.
pub type Send_ = Arc<dyn Fn(&str, &str, Option<&Value>) -> Result<Value, HttpError> + Send + Sync>;

/// A group's result: `Err((i, e))` when its call `i` failed (the rest were not sent).
pub type CallResult = Result<(), (usize, HttpError)>;

/// One worker thread running groups of calls in the order they were sent.
pub struct Calls {
    tx: Sender<(CallTag, Vec<Call>)>,
}

impl Calls {
    /// `done` hears every group's result, success or failure (the app wakes its loop with it).
    pub fn new(send: Send_, done: impl Fn(CallTag, CallResult) + Send + 'static) -> Calls {
        let (tx, rx) = channel::<(CallTag, Vec<Call>)>();
        let spawned = std::thread::Builder::new().name("calls".into()).spawn(move || {
            for (tag, group) in rx {
                let mut result = Ok(());
                for (i, c) in group.iter().enumerate() {
                    let (method, path, body) = c.request();
                    if let Err(e) = send(method, &path, body.as_ref()) {
                        log::warn!("{method} {path}: {e}");
                        result = Err((i, e));
                        break;
                    }
                }
                done(tag, result);
            }
        });
        if let Err(e) = spawned {
            log::error!("no calls thread: {e}");
        }
        Calls { tx }
    }

    /// Run `calls` in order after everything sent before; a failure stops the rest of the group.
    pub fn send(&self, tag: CallTag, calls: Vec<Call>) {
        let _ = self.tx.send((tag, calls));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::http::HttpError;
    use serde_json::json;
    use std::sync::mpsc::channel;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    #[test]
    fn each_call_is_the_request_the_web_wall_makes() {
        let s = |v: &str| v.to_string();
        let table: Vec<(Call, &str, &str, Option<serde_json::Value>)> = vec![
            (Call::Play { work_id: s("h1:a"), mode: s("all") }, "POST", "/api/player/play", Some(json!({ "workId": "h1:a", "mode": "all" }))),
            (Call::PlayPlaylist { id: 4, start_at: None, song: None }, "POST", "/api/player/play-playlist", Some(json!({ "playlistId": 4 }))),
            (Call::PlayPlaylist { id: 4, start_at: Some(2), song: Some(s("h1:t")) }, "POST", "/api/player/play-playlist", Some(json!({ "playlistId": 4, "startAt": 2, "song": "h1:t" }))),
            (Call::PlayPlaylist { id: 4, start_at: Some(2), song: None }, "POST", "/api/player/play-playlist", Some(json!({ "playlistId": 4, "startAt": 2 }))),
            (Call::PlayStation { id: 2 }, "POST", "/api/player/play-station", Some(json!({ "stationId": 2 }))),
            (Call::PlayEpisode { id: 9 }, "POST", "/api/player/play-episode", Some(json!({ "episodeId": 9 }))),
            (Call::ForgetEpisode { id: 9 }, "POST", "/api/player/forget-episode", Some(json!({ "episodeId": 9 }))),
            (Call::Stop, "POST", "/api/player/stop", None),
            (Call::Queue { work_id: s("episode:9"), kind: s("episode"), at: s("last") }, "POST", "/api/player/queue", Some(json!({ "workId": "episode:9", "kind": "episode", "where": "last" }))),
            (Call::QueueRemove { position: 3, work_id: s("h1:t3") }, "POST", "/api/player/queue/remove", Some(json!({ "position": 3, "workId": "h1:t3" }))),
            (Call::QueueClear, "POST", "/api/player/queue/clear", None),
            (Call::Star { work_id: s("h1:t"), kind: s("track"), starred: false }, "POST", "/api/stars", Some(json!({ "workId": "h1:t", "kind": "track", "starred": false }))),
            (Call::Hide { work_id: s("h1:a b"), hidden: true }, "POST", "/api/albums/h1%3Aa%20b/hidden", Some(json!({ "hidden": true }))),
            (Call::AddToPlaylist { id: 1, work_id: s("h1:t"), kind: s("track") }, "POST", "/api/playlists/1/items", Some(json!({ "workId": "h1:t", "kind": "track" }))),
            (Call::RemoveFromPlaylist { id: 1, position: 2, work_id: s("h1:t") }, "DELETE", "/api/playlists/1/items/2", Some(json!({ "workId": "h1:t" }))),
            (Call::MarkPlayed { id: 9, played: true }, "POST", "/api/podcasts/episodes/9/played", Some(json!({ "played": true }))),
            // the player bar (stage 3, F4.1, F4.2, F4.4, F5.2, F6.8)
            (Call::Pause, "POST", "/api/player/pause", None),
            (Call::Resume, "POST", "/api/player/resume", None),
            (Call::Next, "POST", "/api/player/next", None),
            (Call::Previous, "POST", "/api/player/previous", None),
            (Call::Seek { position_s: 42.5 }, "POST", "/api/player/seek", Some(json!({ "positionS": 42.5 }))),
            (Call::Volume { level: 0.25 }, "POST", "/api/player/volume", Some(json!({ "level": 0.25 }))),
            (Call::Destination { id: s("browser") }, "POST", "/api/player/destination", Some(json!({ "id": "browser" }))),
            (Call::Shuffle { on: true }, "POST", "/api/player/shuffle", Some(json!({ "on": true }))),
            (Call::Repeat { mode: s("one") }, "POST", "/api/player/repeat", Some(json!({ "mode": "one" }))),
            (Call::LibraryOpened { source_id: 2 }, "POST", "/api/library/check/summary/opened", Some(json!({ "sourceId": 2 }))),
        ];
        for (call, method, path, body) in table {
            assert_eq!(call.request(), (method, path.to_string(), body), "{call:?}");
        }
    }

    type Sent = Arc<Mutex<Vec<(String, String)>>>;
    /// A server that answers 500 to any path in `fail`, and records what it was sent.
    fn server(fail: &'static [&'static str]) -> (Sent, Send_) {
        let sent: Sent = Arc::default();
        let log = sent.clone();
        let send: Send_ = Arc::new(move |m: &str, p: &str, _b: Option<&serde_json::Value>| {
            log.lock().unwrap().push((m.to_string(), p.to_string()));
            if fail.contains(&p) { Err(HttpError::Status(500)) } else { Ok(serde_json::Value::Null) }
        });
        (sent, send)
    }

    #[test]
    fn a_group_runs_in_order_and_stops_at_its_first_failure() {
        let (sent, send) = server(&["/api/player/queue"]);
        let (tx, rx) = channel();
        let calls = Calls::new(send, move |tag, r| tx.send((tag, r)).unwrap());
        let q = |w: &str| Call::Queue { work_id: w.into(), kind: "track".into(), at: "last".into() };
        calls.send(CallTag::None, vec![Call::Play { work_id: "a".into(), mode: "track".into() }, q("b"), q("c")]);
        let (_, r) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(r, Err((1, HttpError::Status(500))), "the second failed");
        let paths: Vec<String> = sent.lock().unwrap().iter().map(|(_, p)| p.clone()).collect();
        assert_eq!(paths, ["/api/player/play", "/api/player/queue"], "the third was never sent");
    }

    #[test]
    fn a_failed_call_reports_and_the_next_still_runs() {
        let (sent, send) = server(&["/api/stars"]);
        let (tx, rx) = channel();
        let calls = Calls::new(send, move |tag, r| tx.send((tag, r)).unwrap());
        calls.send(CallTag::RefreshShelf, vec![Call::Star { work_id: "t".into(), kind: "track".into(), starred: true }]);
        calls.send(CallTag::CloseSheet, vec![Call::QueueClear]);
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), (CallTag::RefreshShelf, Err((0, HttpError::Status(500)))));
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), (CallTag::CloseSheet, Ok(())));
        assert_eq!(sent.lock().unwrap().len(), 2);
    }

    #[test]
    fn every_result_wakes_the_loop() {
        // a failure changes nothing on screen by itself, but the loop must still hear of it
        let (_, send) = server(&["/api/player/stop"]);
        let woke = Arc::new(Mutex::new(0));
        let w = woke.clone();
        let calls = Calls::new(send, move |_, _| *w.lock().unwrap() += 1);
        calls.send(CallTag::None, vec![Call::Stop]);
        calls.send(CallTag::None, vec![Call::QueueClear]);
        let t = std::time::Instant::now();
        while *woke.lock().unwrap() < 2 {
            assert!(t.elapsed() < Duration::from_secs(5), "timed out");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
