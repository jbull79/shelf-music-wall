//! The JSON the wall reads (a subset of packages/web/src/api.ts). Unknown fields are ignored and
//! missing optional ones default, so a newer or older server never stops the wall.

use serde::{Deserialize, Deserializer};

/// A field that is missing or null takes its default, so one odd album cannot stop the shelf.
fn nullable<'de, D: Deserializer<'de>, T: Default + Deserialize<'de>>(d: D) -> Result<T, D::Error> {
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}
fn light_or_null<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(d)?.unwrap_or_else(light))
}

fn slice() -> String { "slice".into() }
fn down() -> String { "down".into() }
fn auto() -> String { "auto".into() }
fn none() -> String { "none".into() }
fn neon() -> String { "neon".into() }
fn artist() -> String { "artist".into() }
fn turn() -> String { "turn".into() }
fn compact() -> String { "compact".into() }
fn yes() -> bool { true }
fn light() -> String { "light".into() }
fn off() -> String { "off".into() }
fn on() -> String { "on".into() }
fn two() -> String { "2".into() }
fn twenty_four() -> String { "24".into() }
fn vu() -> String { "vu".into() }
fn black() -> String { "black".into() }
fn thirty() -> String { "30".into() }
fn eleven_pm() -> String { "23".into() }
fn stop() -> String { "stop".into() }
fn half_past_four() -> String { "04:30".into() }
fn seven_am() -> String { "07".into() }

/// `GET /api/shelf`: the display settings the shelf needs and the albums, in shelf order.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfResponse {
    #[serde(default = "slice")]
    pub theme: String,
    /// "down" (reads top to bottom) or "up".
    #[serde(default = "down")]
    pub title_dir: String,
    #[serde(default = "auto")]
    pub spine_width: String,
    /// The shelf material under each row: none | white | oak | maple | pine (F-42).
    #[serde(default = "none")]
    pub board: String,
    #[serde(default = "neon")]
    pub bookend_style: String,
    #[serde(default = "artist")]
    pub album_sort: String,
    /// Podcasts switched on: the chrome has its 🎙️ button (F-06).
    #[serde(default)]
    pub podcasts: bool,
    /// What happens when an episode ends: stop | next | queue (Settings > Podcasts).
    #[serde(default = "stop")]
    pub podcast_on_end: String,
    /// Settings > Updates: install releases overnight ("on"/"off"), at this "HH:MM".
    #[serde(default = "off")]
    pub auto_update: String,
    #[serde(default = "half_past_four")]
    pub auto_update_at: String,
    /// The album open: "instant" skips every open and close animation (F0.2); anything else turns.
    #[serde(default = "turn", deserialize_with = "turn_or_null")]
    pub animation: String,
    /// An album opens with its buttons and tracks ("on") or to its cover alone ("off").
    #[serde(default = "on", deserialize_with = "on_or_null")]
    pub album_tracks_on_open: String,
    /// Open-view track rows: "compact" (64 px) or "large" (76 px) (F0.2, F2.4).
    #[serde(default = "compact", deserialize_with = "compact_or_null")]
    pub track_rows: String,
    /// Search shows grouped results (rich) instead of filtering the shelves (classic) (F-08).
    #[serde(default, deserialize_with = "nullable")]
    pub rich_search: bool,
    // the resting wall (F13.1), as strings the server sends; defaults are display.ts's
    #[serde(default = "off")]
    pub rest_mode: String,
    #[serde(default = "two")]
    pub rest_after: String,
    #[serde(default = "vu")]
    pub rest_meter: String,
    #[serde(default = "on")]
    pub rest_clock: String,
    #[serde(default = "twenty_four")]
    pub clock_format: String,
    #[serde(default = "off")]
    pub gapless: String,
    #[serde(default = "auto")]
    pub volume_levelling: String,
    #[serde(default = "on")]
    pub weather: String,
    #[serde(default = "off")]
    pub screen_off: String,
    #[serde(default = "black")]
    pub screen_off_method: String,
    #[serde(default = "thirty")]
    pub screen_off_after: String,
    #[serde(default = "eleven_pm")]
    pub night_from: String,
    #[serde(default = "seven_am")]
    pub night_to: String,
    #[serde(default)]
    pub albums: Vec<ShelfAlbum>,
}

fn turn_or_null<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(d)?.unwrap_or_else(turn))
}
fn on_or_null<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(d)?.unwrap_or_else(on))
}
fn compact_or_null<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(d)?.unwrap_or_else(compact))
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShelfAlbum {
    pub work_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default, deserialize_with = "nullable")]
    pub album_artist: String,
    #[serde(default)]
    pub art_hash: Option<String>,
    /// "light" or "dark": the colour the title must be over this spine (decided by the server).
    #[serde(default = "light", deserialize_with = "light_or_null")]
    pub label_colour: String,
    #[serde(default, deserialize_with = "nullable")]
    pub starred: bool,
    /// Missing from the catalogue, or (from /api/shelves) its source offline for now (NAS off).
    #[serde(default, deserialize_with = "nullable")]
    pub missing: bool,
    #[serde(default)]
    pub year: Option<u32>,
    #[serde(default, deserialize_with = "nullable")]
    pub track_count: u32,
    #[serde(default, deserialize_with = "nullable")]
    pub duration_s: f64,
}

/// `GET /api/album/:workId` (F2.1).
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AlbumDetail {
    pub album: ShelfAlbum,
    #[serde(default)]
    pub tracks: Vec<TrackDetail>,
    #[serde(default, deserialize_with = "nullable")]
    pub starred_count: u32,
    #[serde(default, deserialize_with = "nullable")]
    pub album_starred: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrackDetail {
    pub work_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default, deserialize_with = "nullable")]
    pub artist: String,
    #[serde(default)]
    pub disc: Option<u32>,
    #[serde(default)]
    pub track: Option<u32>,
    #[serde(default, deserialize_with = "nullable")]
    pub duration_s: f64,
    #[serde(default, deserialize_with = "nullable")]
    pub starred: bool,
    #[serde(default, deserialize_with = "nullable")]
    pub missing: bool,
}

/// `GET /api/playlists/:id` (F3.1).
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct PlaylistDetail {
    pub id: u64,
    #[serde(default, deserialize_with = "nullable")]
    pub name: String,
    #[serde(default)]
    pub items: Vec<PlaylistEntry>,
    /// Set when Shelf fills this playlist itself ("recent", "sunday", ...): no edits.
    #[serde(default)]
    pub auto: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistEntry {
    pub position: u32,
    pub work_id: String,
    /// "album" or "track".
    #[serde(default, deserialize_with = "nullable")]
    pub kind: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub artist: Option<String>,
    #[serde(default)]
    pub album_work_id: Option<String>,
    #[serde(default)]
    pub art_hash: Option<String>,
    #[serde(default)]
    pub track_count: Option<u32>,
    #[serde(default)]
    pub duration_s: Option<f64>,
    #[serde(default, deserialize_with = "nullable")]
    pub missing: bool,
    /// An album's songs, as they play; none for a song.
    #[serde(default, deserialize_with = "nullable")]
    pub songs: Vec<PlaylistSong>,
}

/// A song of an album in a playlist.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistSong {
    pub work_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default, deserialize_with = "nullable")]
    pub artist: String,
    #[serde(default)]
    pub duration_s: Option<f64>,
}

/// `GET /api/playlists` (F4.3).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct PlaylistList {
    #[serde(default)]
    pub playlists: Vec<PlaylistSummary>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistSummary {
    pub id: u64,
    #[serde(default, deserialize_with = "nullable")]
    pub name: String,
    #[serde(default, deserialize_with = "nullable")]
    pub item_count: u32,
    #[serde(default)]
    pub auto: Option<String>,
}

/// `GET /api/radio/stations/:id` (F7.1, F7.2).
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeptStation {
    pub id: u64,
    #[serde(default)]
    pub art_hash: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    pub name: String,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    pub tags: Vec<String>,
    #[serde(default)]
    pub country_code: Option<String>,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub homepage: Option<String>,
    #[serde(default = "yes")]
    pub available: bool,
    #[serde(default)]
    pub unplayable_reason: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    pub has_metadata: bool,
    #[serde(default)]
    pub codec: Option<String>,
    #[serde(default)]
    pub bitrate: Option<u64>,
}

/// One programme on the station's schedule (F7.3): ISO start and end.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct ScheduleEntry {
    #[serde(default, deserialize_with = "nullable")]
    pub start: String,
    #[serde(default, deserialize_with = "nullable")]
    pub end: String,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default)]
    pub subtitle: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Schedule {
    #[serde(default)]
    pub schedule: Vec<ScheduleEntry>,
}

/// `GET /api/radio/stations/:id/history` (F7.1).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct StationHistory {
    #[serde(default)]
    pub current: Option<StationPlay>,
    #[serde(default)]
    pub played: Vec<StationPlay>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StationPlay {
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default)]
    pub artist: Option<String>,
    /// "YYYY-MM-DD HH:MM:SS" as the server stores it; the view shows its HH:MM (F7.3).
    #[serde(default)]
    pub first_heard: Option<String>,
}

/// `GET /api/podcasts/shows/:id` (F9.1).
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct ShowDetail {
    pub show: PodcastShow,
    #[serde(default)]
    pub episodes: Vec<PodcastEpisode>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PodcastShow {
    pub id: u64,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub art_hash: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    pub new_count: u32,
    #[serde(default)]
    pub last_refreshed_at: Option<String>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    pub feed_url: String,
    /// Old addresses of the same feed, which the directory may still list.
    #[serde(default, deserialize_with = "nullable")]
    pub former_feed_urls: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PodcastEpisode {
    pub id: u64,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub duration_s: Option<f64>,
    #[serde(default, deserialize_with = "nullable")]
    pub position_s: f64,
    #[serde(default, deserialize_with = "nullable")]
    pub played: bool,
    #[serde(default, deserialize_with = "nullable")]
    pub is_new: bool,
    #[serde(default, deserialize_with = "nullable")]
    pub unavailable: bool,
}

/// `GET /api/favourites/songs` (FA.3).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct FavouriteSongs {
    #[serde(default)]
    pub songs: Vec<FavouriteSong>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FavouriteSong {
    pub work_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default, deserialize_with = "nullable")]
    pub artist: String,
    #[serde(default, deserialize_with = "nullable")]
    pub album_work_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub album_title: String,
    #[serde(default)]
    pub album_art_hash: Option<String>,
    #[serde(default)]
    pub duration_s: Option<f64>,
    #[serde(default, deserialize_with = "nullable")]
    pub missing: bool,
}

/// One entry of the player's queue (api.ts QueueEntry).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueueEntry {
    pub work_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default, deserialize_with = "nullable")]
    pub artist: String,
    #[serde(default, deserialize_with = "nullable")]
    pub album: String,
    /// None for a live stream.
    #[serde(default)]
    pub duration_s: Option<f64>,
    #[serde(default, deserialize_with = "nullable")]
    pub live: bool,
    #[serde(default)]
    pub album_work_id: Option<String>,
    #[serde(default)]
    pub show_id: Option<u64>,
}

/// `GET /api/shelves/albums`: the albums shelf in the order the server sorted it (the album_sort
/// setting), as the current wall draws it (Shelves.tsx). `/api/shelf`'s own album list is not
/// sorted that way.
#[derive(Clone, Debug, Deserialize)]
pub struct ShelfItems {
    #[serde(default)]
    pub items: Vec<ShelfItem>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfItem {
    pub id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub kind: String,
    #[serde(default)]
    pub art_id: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    pub covers: Vec<Cover>,
    #[serde(default)]
    pub badge: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default, deserialize_with = "nullable")]
    pub subtitle: String,
    #[serde(default)]
    pub art_hash: Option<String>,
    #[serde(default = "light", deserialize_with = "light_or_null")]
    pub label_colour: String,
    /// Missing from the catalogue, or its source offline (NAS down).
    #[serde(default, deserialize_with = "nullable")]
    pub unavailable: bool,
    #[serde(default, deserialize_with = "nullable")]
    pub starred: bool,
    #[serde(default, deserialize_with = "nullable")]
    pub bookend: bool,
}

impl ShelfItems {
    /// Every item as the server sent it (all kinds, bookends included).
    pub fn items_raw(self) -> Vec<Item> {
        self.items.into_iter().map(Item::from).collect()
    }

    /// The albums, in shelf order. Bookends (a grouped sort's dividers) are left out until stage 1.
    pub fn albums(&self) -> Vec<ShelfAlbum> {
        self.items
            .iter()
            .filter(|i| !i.bookend)
            .map(|i| ShelfAlbum {
                work_id: i.id.clone(),
                title: i.title.clone(),
                album_artist: i.subtitle.clone(),
                art_hash: i.art_hash.clone(),
                label_colour: i.label_colour.clone(),
                starred: i.starred,
                missing: i.unavailable,
                year: None,
                track_count: 0,
                duration_s: 0.0,
            })
            .collect()
    }
}

impl From<ShelfItem> for Item {
    fn from(i: ShelfItem) -> Item {
        Item {
            id: i.id,
            kind: i.kind,
            title: i.title,
            subtitle: i.subtitle,
            art_id: i.art_id,
            art_hash: i.art_hash,
            covers: i.covers,
            label_colour: i.label_colour,
            unavailable: i.unavailable,
            starred: i.starred,
            bookend: i.bookend,
            badge: i.badge,
        }
    }
}

/// `GET /api/shelves`: the shelves, in order, with their counts.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct ShelfList {
    #[serde(default)]
    pub shelves: Vec<ShelfInfo>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct ShelfInfo {
    pub kind: String,
    #[serde(default, deserialize_with = "nullable")]
    pub label: String,
    #[serde(default, deserialize_with = "nullable")]
    pub count: usize,
}

/// One thing on a shelf, any kind (`GET /api/shelves/:kind` items; web api.ts ShelfItem).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub kind: String,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default, deserialize_with = "nullable")]
    pub subtitle: String,
    /// The id its art is kept under when it differs from `id` (a station's `st:<n>`).
    #[serde(default)]
    pub art_id: Option<String>,
    #[serde(default)]
    pub art_hash: Option<String>,
    /// A playlist with no single sleeve: the first few album covers.
    #[serde(default, deserialize_with = "nullable")]
    pub covers: Vec<Cover>,
    #[serde(default = "light", deserialize_with = "light_or_null")]
    pub label_colour: String,
    #[serde(default, deserialize_with = "nullable")]
    pub unavailable: bool,
    #[serde(default, deserialize_with = "nullable")]
    pub starred: bool,
    #[serde(default, deserialize_with = "nullable")]
    pub bookend: bool,
    /// A short note beside the title (a podcast's "3 new").
    #[serde(default)]
    pub badge: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cover {
    pub id: String,
    #[serde(default)]
    pub art_hash: Option<String>,
}

/// `GET /api/top-played`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct TopPlayed {
    #[serde(default)]
    pub songs: Vec<TopSong>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopSong {
    #[serde(default, deserialize_with = "nullable")]
    pub work_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default, deserialize_with = "nullable")]
    pub artist: String,
    #[serde(default, deserialize_with = "nullable")]
    pub album_work_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub album_title: String,
    #[serde(default)]
    pub album_art_hash: Option<String>,
    #[serde(default)]
    pub duration_s: Option<f64>,
    #[serde(default, deserialize_with = "nullable")]
    pub play_count: u32,
    #[serde(default, deserialize_with = "nullable")]
    pub missing: bool,
}

/// `GET /api/sync`: whether the library is being re-read (the chrome's pill, F-25).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct SyncStatus {
    #[serde(default)]
    pub scan: Scan,
    #[serde(default, deserialize_with = "nullable")]
    pub albums: u64,
    /// A library added in Settings, its first sync done and its summary not yet seen: the wall
    /// opens the Library check for it once (spec 2026-10-24).
    #[serde(default, rename = "newLibrary")]
    pub new_library: Option<NewLibrary>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct NewLibrary {
    #[serde(rename = "sourceId")]
    pub source_id: i64,
    #[serde(default)]
    pub label: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Scan {
    #[serde(default, deserialize_with = "nullable")]
    pub scanning: bool,
    #[serde(default)]
    pub count: Option<u64>,
}

/// `GET /api/art/progress` (the "artwork is still coming in" pill, F-26).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct ArtProgress {
    #[serde(default)]
    pub art: Option<ArtCount>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
pub struct ArtCount {
    #[serde(default)]
    pub done: u64,
    #[serde(default)]
    pub total: u64,
}

/// `GET /api/ready` (the server's warm-up gate, F-03).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Ready {
    #[serde(default, deserialize_with = "nullable")]
    pub ready: bool,
}

/// The player, from `{type:"state"}` or `GET /api/player`. Stage 0 only needs what is playing;
/// the rest stays as JSON until the player bar (stage 3) wants it.
#[derive(Clone, Debug, Default)]
pub struct PlayerState {
    pub status: String,
    pub raw: serde_json::Value,
}

impl PlayerState {
    /// The current entry's work id, playing, paused or stopped.
    pub fn current_work_id(&self) -> Option<&str> {
        self.raw["current"]["workId"].as_str()
    }
    /// What may be marked as playing: the current work id unless stopped (F0.3).
    pub fn playing_work_id(&self) -> Option<&str> {
        (self.status != "stopped").then(|| self.current_work_id()).flatten()
    }
    pub fn index(&self) -> usize {
        self.raw["index"].as_i64().unwrap_or(0).max(0) as usize
    }
    /// What a station says it is playing (F7.1).
    pub fn live_title(&self) -> Option<&str> {
        self.raw["liveTitle"].as_str()
    }
    /// The proxy path to the current track's artwork from a station, if any (F7.3).
    pub fn live_art(&self) -> Option<&str> {
        self.raw["liveArt"].as_str()
    }
    pub fn queue_entries(&self) -> Vec<QueueEntry> {
        self.raw["queue"].as_array().map(|q| q.iter().filter_map(|e| serde_json::from_value(e.clone()).ok()).collect()).unwrap_or_default()
    }

    pub fn from_value(v: &serde_json::Value) -> PlayerState {
        PlayerState { status: v["status"].as_str().unwrap_or("").to_string(), raw: v.clone() }
    }
    /// The entries still to come, counting the current one (web player/queue.ts `upcoming`).
    pub fn upcoming(&self) -> usize {
        let n = self.raw["queue"].as_array().map(|q| q.len()).unwrap_or(0);
        let i = self.raw["index"].as_i64().unwrap_or(0).max(0) as usize;
        n.saturating_sub(i)
    }

    /// The title of the song after this one, if one will follow (not on repeat one).
    pub fn next_title(&self) -> Option<&str> {
        if self.raw["repeat"] == "one" {
            return None;
        }
        self.raw["queue"].get(self.index() + 1).and_then(|e| e["title"].as_str())
    }

    /// Which spine is playing (F-17): the album, else the station, else the podcast show; none
    /// while stopped. `active` while it plays rather than pauses.
    pub fn playing_ref(&self) -> Option<(String, bool)> {
        if self.status == "stopped" {
            return None;
        }
        let c = &self.raw["current"];
        let id = if let Some(a) = c["albumWorkId"].as_str() {
            a.to_string()
        } else if let Some(w) = c["workId"].as_str().filter(|w| w.starts_with("station:")) {
            w.to_string()
        } else if let Some(s) = c.get("showId").filter(|v| !v.is_null()) {
            format!("podcast:{}", s.as_str().map(str::to_string).unwrap_or_else(|| s.to_string()))
        } else {
            return None;
        };
        Some((id, self.status == "playing"))
    }

    /// Whether the wall would look any different after `new`.
    pub fn shows_differently(&self, new: &PlayerState) -> bool {
        self.playing_ref() != new.playing_ref() || self.current_album() != new.current_album() || self.upcoming() != new.upcoming()
    }

    /// Where the current track is, seconds (F1.4).
    pub fn position_s(&self) -> f64 {
        self.raw["positionS"].as_f64().unwrap_or(0.0).max(0.0)
    }
    /// The current track's length; none for a live stream or none known.
    pub fn duration_s(&self) -> Option<f64> {
        self.raw["current"]["durationS"].as_f64()
    }
    /// The level, 0..1 (1 with no player, as the web's default).
    pub fn volume(&self) -> f32 {
        self.raw["volume"].as_f64().map_or(1.0, |v| v.clamp(0.0, 1.0) as f32)
    }
    /// The output has no volume of its own that Shelf can move (F5.4).
    pub fn shuffle(&self) -> bool {
        self.raw["shuffle"].as_bool().unwrap_or(false)
    }
    /// "off", "all" or "one".
    pub fn repeat(&self) -> &str {
        self.raw["repeat"].as_str().unwrap_or("off")
    }
    pub fn volume_fixed(&self) -> bool {
        self.raw["volumeFixed"].as_bool().unwrap_or(false)
    }
    /// What went wrong last, until the next action clears it (F3.8).
    /// Nothing is decoding the music (the native wall's This screen with no output on the Pi).
    pub fn no_output(&self) -> bool {
        self.raw["audioOutput"].as_str() == Some("none")
    }
    pub fn last_error(&self) -> Option<&str> {
        self.raw["lastError"].as_str().filter(|s| !s.is_empty())
    }
    /// Where the playing queue came from ("playlist:3", "top20", ...): a cover's own play.
    pub fn source(&self) -> Option<&str> {
        self.raw["source"].as_str().filter(|s| !s.is_empty())
    }
    /// The song is held while its music is not answering (a NAS gone quiet): the note's words.
    pub fn waiting(&self) -> Option<&str> {
        self.raw["waiting"].as_str().filter(|s| !s.is_empty())
    }
    pub fn has_current(&self) -> bool {
        self.raw["current"].is_object()
    }
    /// A live stream: no length, no scrub, the Live badge (F3.7).
    pub fn is_live(&self) -> bool {
        self.raw["current"]["live"].as_bool().unwrap_or(false)
    }
    /// A podcast episode: the 15 and 30 s skips (F4.6).
    pub fn is_episode(&self) -> bool {
        self.current_work_id().is_some_and(|w| w.starts_with("episode:"))
    }
    pub fn current_title(&self) -> &str {
        self.raw["current"]["title"].as_str().unwrap_or("")
    }
    pub fn current_artist(&self) -> &str {
        self.raw["current"]["artist"].as_str().unwrap_or("")
    }
    pub fn current_album_title(&self) -> &str {
        self.raw["current"]["album"].as_str().unwrap_or("")
    }

    /// Whether the player bar would look any different after `new`: what it shows, the position
    /// to the whole second (reports come several a second).
    pub fn bar_differs(&self, new: &PlayerState) -> bool {
        let key = |p: &PlayerState| {
            (
                p.status.clone(),
                p.current_work_id().map(str::to_string),
                p.position_s().floor() as i64,
                p.duration_s().map(|d| d.floor() as i64),
                (p.volume() * 100.0).round() as i32,
                p.volume_fixed(),
                p.last_error().map(str::to_string),
                p.no_output(),
                p.live_title().map(str::to_string),
                p.live_art().map(str::to_string),
            )
        };
        key(self) != key(new)
    }

    /// The album of the current track; none while stopped, as the web wall's
    /// `status !== "stopped" ? current : null`.
    pub fn current_album(&self) -> Option<String> {
        if self.status == "stopped" {
            return None;
        }
        let c = &self.raw["current"];
        c["albumWorkId"].as_str().map(str::to_string)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_bar_reads_the_player_state() {
        // stage 3: what the player bar shows (F1.4, F3.4–F3.8, F5.4)
        let p = PlayerState::from_value(&serde_json::json!({
            "status": "playing", "positionS": 61.7, "volume": 0.35, "volumeFixed": true, "lastError": "Can't reach the speaker",
            "liveTitle": null, "liveArt": null,
            "current": { "workId": "episode:9", "title": "Ep", "artist": "Show", "album": "Feed", "durationS": 1800, "live": false }
        }));
        assert_eq!((p.position_s(), p.duration_s(), p.volume(), p.volume_fixed()), (61.7, Some(1800.0), 0.35, true));
        assert_eq!(p.last_error(), Some("Can't reach the speaker"));
        assert!(p.has_current() && p.is_episode() && !p.is_live());
        assert_eq!((p.current_title(), p.current_artist(), p.current_album_title()), ("Ep", "Show", "Feed"));
        let live = PlayerState::from_value(&serde_json::json!({ "status": "playing", "current": { "workId": "station:2", "title": "R1", "durationS": null, "live": true } }));
        assert!(live.is_live() && live.duration_s().is_none() && !live.is_episode());
        let none = PlayerState::from_value(&serde_json::json!({ "status": "stopped", "current": null }));
        assert!(!none.has_current());
        assert_eq!((none.volume(), none.volume_fixed(), none.last_error()), (1.0, false, None));
    }

    #[test]
    fn a_song_held_for_its_music_says_so() {
        let p = PlayerState::from_value(&serde_json::json!({ "status": "paused", "waiting": "Waiting for the music connection\u{2026}" }));
        assert_eq!(p.waiting(), Some("Waiting for the music connection\u{2026}"));
        assert_eq!(PlayerState::from_value(&serde_json::json!({ "status": "paused", "waiting": null })).waiting(), None);
    }

    #[test]
    fn a_report_that_changes_only_the_positions_fraction_draws_nothing() {
        // the bar shows whole seconds: a report several times a second must not redraw it
        let at = |pos: f64| PlayerState::from_value(&serde_json::json!({ "status": "playing", "positionS": pos, "volume": 0.5, "current": { "workId": "h1:t", "title": "T", "durationS": 200 } }));
        assert!(!at(12.2).bar_differs(&at(12.7)));
        assert!(at(12.7).bar_differs(&at(13.1)));
        let mut v = serde_json::json!({ "status": "playing", "positionS": 12.2, "volume": 0.6, "current": { "workId": "h1:t", "title": "T", "durationS": 200 } });
        assert!(at(12.2).bar_differs(&PlayerState::from_value(&v)), "the volume");
        v["volume"] = serde_json::json!(0.5);
        v["status"] = serde_json::json!("paused");
        assert!(at(12.2).bar_differs(&PlayerState::from_value(&v)), "the status");
        let quiet = serde_json::json!({ "status": "playing", "positionS": 12.2, "volume": 0.5, "audioOutput": "none", "current": { "workId": "h1:t", "title": "T", "durationS": 200 } });
        assert!(at(12.2).bar_differs(&PlayerState::from_value(&quiet)), "no output: the bar says so");
    }

    use super::*;

    #[test]
    fn a_stopped_player_plays_nothing() {
        // F0.3: stopping keeps `current`, so no row may claim to be playing
        let v = serde_json::json!({ "status": "stopped", "index": 0, "liveTitle": null, "liveArt": null,
            "current": { "workId": "h1:t", "title": "T", "artist": "A", "album": "Al", "durationS": 100, "albumWorkId": "h1:a" },
            "queue": [{ "workId": "h1:t", "title": "T", "artist": "A", "album": "Al", "durationS": 100 },
                      { "workId": "h1:u", "title": "U", "artist": "A", "album": "Al", "durationS": null, "live": true }] });
        let p = PlayerState::from_value(&v);
        assert_eq!(p.current_work_id(), Some("h1:t"));
        assert_eq!(p.playing_work_id(), None);
        let mut v2 = v.clone();
        v2["status"] = "paused".into();
        v2["liveTitle"] = "Song - Artist".into();
        let p = PlayerState::from_value(&v2);
        assert_eq!(p.playing_work_id(), Some("h1:t"), "paused counts");
        assert_eq!((p.index(), p.live_title()), (0, Some("Song - Artist")));
        let q = p.queue_entries();
        assert_eq!(q.len(), 2);
        assert_eq!((q[1].duration_s, q[1].live), (None, true));
    }

    #[test]
    fn the_real_shelf_parses() {
        let r: ShelfResponse = serde_json::from_str(include_str!("../../tests/fixtures/shelf.json")).unwrap();
        assert!(r.albums.len() > 1000);
        assert!(!r.albums[0].work_id.is_empty());
        assert_eq!(r.theme, "slice");
    }

    #[test]
    fn missing_optional_fields_default() {
        let r: ShelfResponse = serde_json::from_str(r#"{"albums":[{"workId":"a","title":"t","albumArtist":"x"}]}"#).unwrap();
        let a = &r.albums[0];
        assert_eq!((a.starred, a.missing, a.art_hash.as_deref()), (false, false, None));
        assert_eq!((r.theme.as_str(), r.title_dir.as_str(), r.spine_width.as_str(), a.label_colour.as_str()), ("slice", "down", "auto", "light"));
    }

    #[test]
    fn the_real_player_state_parses() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/state.json")).unwrap();
        let p = PlayerState::from_value(&v);
        assert!(!p.status.is_empty());
    }

    #[test]
    fn what_is_playing_names_its_album() {
        let v = serde_json::json!({"status":"playing","current":{"workId":"t1","albumWorkId":"a1"}});
        assert_eq!(PlayerState::from_value(&v).current_album().as_deref(), Some("a1"));
        let v = serde_json::json!({"status":"stopped","current":null});
        assert_eq!(PlayerState::from_value(&v).current_album(), None);
    }

    #[test]
    fn a_null_field_in_one_album_does_not_stop_the_shelf() {
        let r: ShelfResponse = serde_json::from_str(r#"{"albums":[{"workId":"a","title":null,"albumArtist":null,"labelColour":null,"artHash":null}]}"#).unwrap();
        assert_eq!((r.albums[0].title.as_str(), r.albums[0].label_colour.as_str()), ("", "light"));
    }

    #[test]
    fn the_shelf_is_in_the_order_the_server_sorted_it() {
        let items: ShelfItems = serde_json::from_str(include_str!("../../tests/fixtures/shelves-albums.json")).unwrap();
        let albums = items.albums();
        assert_eq!(albums.len(), 1387);
        assert_eq!(albums[0].title, "...But Seriously"); // shelf sorts by title
        assert_eq!(albums[0].album_artist, "Phil Collins");
        assert!(albums[0].starred);
    }

    #[test]
    fn bookends_and_unavailable_albums_are_read_right() {
        let items: ShelfItems = serde_json::from_str(r#"{"kind":"albums","items":[
            {"id":"bookend:decade:1990s","kind":"albums","title":"1990s","subtitle":"","artHash":null,"labelColour":"light","unavailable":false,"starred":false,"bookend":true},
            {"id":"a","kind":"albums","title":"T","subtitle":"S","artHash":"h","labelColour":"dark","unavailable":true,"starred":false}]}"#).unwrap();
        let albums = items.albums();
        assert_eq!(albums.len(), 1, "bookends are stage 1");
        assert_eq!((albums[0].work_id.as_str(), albums[0].missing, albums[0].label_colour.as_str(), albums[0].art_hash.as_deref()), ("a", true, "dark", Some("h")));
    }

    #[test]
    fn sync_and_art_progress_parse() {
        let s: SyncStatus = serde_json::from_str(include_str!("../../tests/fixtures/sync.json")).unwrap();
        assert!(!s.scan.scanning && s.albums == 1387 && s.scan.count == Some(28126));
        assert!(s.new_library.is_none());
        let n: SyncStatus = serde_json::from_str(r#"{"scan":{"scanning":false,"count":1},"albums":1,"newLibrary":{"sourceId":2,"label":"NAS"}}"#).unwrap();
        assert_eq!(n.new_library.map(|l| (l.source_id, l.label)), Some((2, "NAS".to_string())));
        let a: ArtProgress = serde_json::from_str(r#"{"art":{"done":3,"total":12}}"#).unwrap();
        assert_eq!(a.art.map(|c| (c.done, c.total)), Some((3, 12)));
        let none: ArtProgress = serde_json::from_str(r#"{"art":null}"#).unwrap();
        assert!(none.art.is_none());
    }

    #[test]
    fn art_progress_with_a_missing_count_still_parses() {
        let a: ArtProgress = serde_json::from_str(r#"{"art":{"done":3}}"#).unwrap();
        assert_eq!(a.art.map(|c| (c.done, c.total)), Some((3, 0)));
    }

    #[test]
    fn the_playing_spine_is_the_album_else_the_station_else_the_show() {
        let p = |v: serde_json::Value| PlayerState::from_value(&v).playing_ref();
        assert_eq!(p(serde_json::json!({"status":"playing","current":{"workId":"t","albumWorkId":"h1:a"}})), Some(("h1:a".into(), true)));
        assert_eq!(p(serde_json::json!({"status":"paused","current":{"workId":"station:7"}})), Some(("station:7".into(), false)));
        assert_eq!(p(serde_json::json!({"status":"playing","current":{"workId":"ep:1","showId":"42"}})), Some(("podcast:42".into(), true)));
        assert_eq!(p(serde_json::json!({"status":"playing","current":{"workId":"ep:1","showId":42}})), Some(("podcast:42".into(), true)));
        assert_eq!(p(serde_json::json!({"status":"stopped","current":{"workId":"t","albumWorkId":"h1:a"}})), None);
        assert_eq!(p(serde_json::json!({"status":"playing","current":{"workId":"t"}})), None);
    }

    #[test]
    fn the_wall_settings_come_with_the_shelf() {
        let r: ShelfResponse = serde_json::from_str(include_str!("../../tests/fixtures/shelf.json")).unwrap();
        assert_eq!((r.board.as_str(), r.bookend_style.as_str(), r.album_sort.as_str(), r.podcasts), ("none", "walnut", "title", true));
        let d: ShelfResponse = serde_json::from_str("{}").unwrap();
        assert_eq!((d.board.as_str(), d.bookend_style.as_str(), d.album_sort.as_str()), ("none", "neon", "artist"));
    }

    #[test]
    fn a_player_report_that_changes_nothing_on_the_wall_draws_nothing() {
        let p = |v: serde_json::Value| PlayerState::from_value(&v);
        let a = p(serde_json::json!({"status":"playing","index":0,"positionMs":1000,"current":{"workId":"t","albumWorkId":"h1:a"},"queue":[{"workId":"t"}]}));
        let later = p(serde_json::json!({"status":"playing","index":0,"positionMs":2000,"current":{"workId":"t","albumWorkId":"h1:a"},"queue":[{"workId":"t"}]}));
        assert!(!a.shows_differently(&later), "the position moving on");
        let paused = p(serde_json::json!({"status":"paused","index":0,"current":{"workId":"t","albumWorkId":"h1:a"},"queue":[{"workId":"t"}]}));
        assert!(a.shows_differently(&paused));
        let next = p(serde_json::json!({"status":"playing","index":0,"current":{"workId":"u","albumWorkId":"h1:b"},"queue":[{"workId":"u"}]}));
        assert!(a.shows_differently(&next));
        let more = p(serde_json::json!({"status":"playing","index":0,"current":{"workId":"t","albumWorkId":"h1:a"},"queue":[{"workId":"t"},{"workId":"v"}]}));
        assert!(a.shows_differently(&more), "the Play Queue's count");
    }
}

/// An album as search and the artist route give it (`/api/search`, `/api/artist`).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchAlbum {
    pub work_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default, deserialize_with = "nullable")]
    pub artist: String,
    #[serde(default)]
    pub art_hash: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    pub missing: bool,
    #[serde(default, deserialize_with = "nullable")]
    pub degraded: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchSong {
    pub work_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default, deserialize_with = "nullable")]
    pub artist: String,
    pub album_work_id: String,
    #[serde(default, deserialize_with = "nullable")]
    pub album_title: String,
    #[serde(default)]
    pub album_art_hash: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchArtist {
    pub name: String,
    #[serde(default)]
    pub album_count: u32,
}

/// `GET /api/search?q=`: what a query finds, in three groups.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct SearchAnswer {
    #[serde(default)]
    pub albums: Vec<SearchAlbum>,
    #[serde(default)]
    pub songs: Vec<SearchSong>,
    #[serde(default)]
    pub artists: Vec<SearchArtist>,
}

/// `GET /api/artist?name=`: every album by one album artist.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct ArtistAnswer {
    #[serde(default)]
    pub albums: Vec<SearchAlbum>,
}

/// A station in the directory, not yet kept (`GET /api/radio/search`): `ref` means something only
/// to its own provider.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryStation {
    #[serde(rename = "ref", default, deserialize_with = "nullable")]
    pub station_ref: String,
    #[serde(default, deserialize_with = "nullable")]
    pub name: String,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default)]
    pub country_code: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct DirectoryStations {
    #[serde(default)]
    pub stations: Vec<DirectoryStation>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct KeptStations {
    #[serde(default)]
    pub stations: Vec<KeptStation>,
}

/// `GET /api/podcasts/shows`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct PodcastShows {
    #[serde(default)]
    pub shows: Vec<PodcastShow>,
}

/// A show in Apple's directory: a search result or a chart entry.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryShow {
    #[serde(default, deserialize_with = "nullable")]
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    pub feed_url: String,
    #[serde(default)]
    pub genre: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct DirectoryShows {
    #[serde(default)]
    pub results: Vec<DirectoryShow>,
}

/// A podcast group the panel lists: Apple's name and genre id.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct PodcastCategory {
    pub id: u64,
    #[serde(default, deserialize_with = "nullable")]
    pub name: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct PodcastCategories {
    #[serde(default)]
    pub categories: Vec<PodcastCategory>,
}

/// `GET /api/weather` (F14.5): the place and the latest reading, either may be missing.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Weather {
    #[serde(default)]
    pub place: Option<WeatherPlace>,
    #[serde(default)]
    pub reading: Option<WeatherReading>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct WeatherPlace {
    #[serde(default, deserialize_with = "nullable")]
    pub name: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WeatherReading {
    #[serde(default, deserialize_with = "nullable")]
    pub temp_c: f64,
    #[serde(default, deserialize_with = "nullable")]
    pub wind_kph: f64,
    #[serde(default)]
    pub aqi: Option<f64>,
    #[serde(default, deserialize_with = "nullable")]
    pub word: String,
    #[serde(default, deserialize_with = "nullable")]
    pub icon: String,
    #[serde(default)]
    pub aqi_band: Option<String>,
}
