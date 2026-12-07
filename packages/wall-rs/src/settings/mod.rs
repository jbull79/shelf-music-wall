//! Settings (inventory 4-settings.md; web settings/Settings.tsx): a panel of five groups of
//! folds, opened by ⚙ and by the welcome's "Connect music", closed only by its ✕.
//!
//! A pure model, as the other panels: a tap, an answer or a poll changes it and says what to do
//! next (`Effect`), and `items` say what it shows; the panels' kit lays it out and draws it.

pub mod appearance;
pub mod art;
pub mod check;
pub mod dev;
pub mod devices;
pub mod health;
pub mod kit;
pub mod library;
pub mod maintenance;
pub mod network;
pub mod sonos;
pub mod storage;

use crate::panels::kit::Item;
use crate::panels::{Effect, Tag};
use crate::server::http::Refusal;
use crate::server::model::ShelfResponse;
use crate::field::Field;
use kit::{Card, CardExtra, CornerBtn, CornerKind, Ctl, ParaLook, PickerOpen, SetItem};

/// Every fold, in the page's order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FoldId {
    Spines,
    Shelf,
    Opening,
    Rest,
    ScreenOff,
    Search,
    Podcasts,
    Storage,
    Ripping,
    Art,
    LibraryCheck,
    Hidden,
    Playback,
    Devices,
    Bluetooth,
    Sonos,
    Network,
    Health,
    Logs,
    Repair,
    Updates,
    About,
}

impl FoldId {
    // Appearance's ten folds and Dev's rest spike became five (the owner, 2026-10-28); Search and
    // Podcasts moved to Library
    pub const ALL: [FoldId; 22] = [
        FoldId::Spines,
        FoldId::Shelf,
        FoldId::Opening,
        FoldId::Rest,
        FoldId::ScreenOff,
        FoldId::Search,
        FoldId::Podcasts,
        FoldId::Storage,
        FoldId::Ripping,
        FoldId::Art,
        // the merges and relink folds live in the check's list now, as its sections (2026-10-23)
        FoldId::LibraryCheck,
        FoldId::Hidden,
        FoldId::Playback,
        FoldId::Devices,
        FoldId::Bluetooth,
        FoldId::Sonos,
        FoldId::Network,
        FoldId::Health,
        FoldId::Logs,
        FoldId::Repair,
        FoldId::Updates,
        FoldId::About,
    ];

    /// The fold's own test id (its box).
    pub fn testid(self) -> &'static str {
        match self {
            FoldId::Spines => "fold-spines",
            FoldId::Shelf => "fold-shelf",
            FoldId::Opening => "fold-opening",
            FoldId::Rest => "fold-rest",
            FoldId::ScreenOff => "fold-screen-off",
            FoldId::Search => "fold-search",
            FoldId::Podcasts => "fold-podcasts",
            FoldId::Storage => "fold-storage",
            FoldId::Ripping => "fold-ripping",
            FoldId::Art => "fold-art",
            FoldId::LibraryCheck => "library-check",
            FoldId::Hidden => "fold-hidden",
            FoldId::Playback => "fold-playback",
            FoldId::Devices => "fold-devices",
            FoldId::Bluetooth => "fold-bluetooth",
            FoldId::Sonos => "fold-sonos",
            FoldId::Network => "fold-network",
            FoldId::Health => "system-health",
            FoldId::Logs => "logs",
            FoldId::Repair => "fold-repair-library",
            FoldId::Updates => "fold-updates",
            FoldId::About => "fold-about",
        }
    }

    /// Its toggle's test id: `<testid>-toggle`, but the health and logs panels' own.
    pub fn toggle_testid(self) -> &'static str {
        match self {
            FoldId::Health => "health-toggle",
            FoldId::Logs => "logs-toggle",
            other => crate::settings::leak(format!("{}-toggle", other.testid())),
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            FoldId::Spines => "Spines",
            FoldId::Shelf => "Shelf",
            FoldId::Opening => "Opening an album",
            FoldId::Rest => "Rest screen",
            FoldId::ScreenOff => "Screen off",
            FoldId::Search => "Search",
            FoldId::Podcasts => "Podcasts",
            FoldId::Storage => "Where the music lives",
            FoldId::Ripping => "Compact disc",
            FoldId::Art => "Cover artwork",
            FoldId::LibraryCheck => "Library check",
            FoldId::Hidden => "Removed from the shelf",
            FoldId::Playback => "Playback",
            FoldId::Devices => "Paired devices",
            FoldId::Bluetooth => "Bluetooth speakers",
            FoldId::Sonos => "Sonos",
            FoldId::Network => "Network",
            FoldId::Health => "How the wall is doing",
            FoldId::Logs => "Recent errors",
            FoldId::Repair => "Missing albums",
            FoldId::Updates => "Updates",
            FoldId::About => "About Shelf",
        }
    }

    /// Open when Settings opens (the ones that need you to act).
    pub fn default_open(self) -> bool {
        matches!(self, FoldId::Storage | FoldId::Ripping | FoldId::LibraryCheck)
    }
}

/// Where people can find Shelf, and where they can buy its maker a coffee: each a QR code to
/// scan with a phone (the wall has no browser), its address written under it.
pub const ABOUT_REPO: &str = "https://github.com/jbull79/shelf-music-wall";
pub const ABOUT_COFFEE: &str = "https://buymeacoffee.com/joewbull";

fn about_body() -> Vec<Item> {
    let mut v = vec![Item::Set(SetItem::Para { text: "Scan with a phone camera.".into(), testid: None, look: ParaLook::Plain })];
    for (sub, url, testid, first) in [("Shelf's code", ABOUT_REPO, "about-repo-url", true), ("Buy me a coffee", ABOUT_COFFEE, "about-coffee-url", false)] {
        v.push(Item::Set(SetItem::Sub { text: sub.into(), first }));
        v.push(Item::Set(SetItem::Qr { url: url.into(), size: 220.0 }));
        v.push(Item::Set(SetItem::Para { text: url.trim_start_matches("https://").into(), testid: Some(testid), look: ParaLook::Small }));
    }
    v
}

/// A test id made at run time, kept for the life of the wall (there are a bounded few).
pub(crate) fn leak(s: String) -> &'static str {
    use std::collections::HashMap;
    use std::sync::Mutex;
    static IDS: Mutex<Option<HashMap<String, &'static str>>> = Mutex::new(None);
    let mut ids = IDS.lock().unwrap_or_else(|e| e.into_inner());
    let map = ids.get_or_insert_with(HashMap::new);
    if let Some(id) = map.get(&s) {
        return id;
    }
    let id: &'static str = Box::leak(s.clone().into_boxed_str());
    map.insert(s, id);
    id
}

/// What a tap on Settings asks for.
#[derive(Clone, Debug, PartialEq)]
pub enum SetTap {
    Fold(FoldId),
    /// A ChoiceGrid card: PUT the setting `setting` to `value`.
    Card { setting: &'static str, value: String },
    /// A corner button (Task 3 arms them).
    Corner(CornerKind),
    /// A press on a slider, whose track runs `w` from `x0` (the app captures the finger and sends
    /// `Slide`, which goes to the slider pressed).
    SlideAt { x0: f32, w: f32, slider: Slider },
    /// The finger on the slider at `frac` of its track (0..1); `end` on its lift.
    Slide { frac: f32, end: bool, now: f64 },
    /// A picker opened, chosen from, or closed with no change (ruling 2).
    PickOpen(PickerId),
    Pick { id: PickerId, value: String },
    PickClose,
    UpdateNow,
    /// Weather: guess again, choose the n-th place found.
    Guess,
    Place(usize),
    /// Dev > Show it now: the rest view at once.
    ShowRest,
    /// Playback: the speaker in use may go no louder than this percentage (100 = no limit).
    VolumeMax(u8),
    /// Nothing (a disabled card).
    Inert,
    // Where the music lives
    Reconnect(i64),
    ReconnectGo(i64),
    Rescan,
    ShareOpen,
    ShareCancel,
    NeedsLogin,
    ScanAfter,
    ShareTest,
    ShareAdd,
    SecondOpen(i64),
    SecondCancel,
    SecondSave(i64),
    SecondRemove(i64),
    UseAddress { id: i64, second: bool },
    // Cover artwork
    ArtStart,
    ArtStop,
    ArtKeep(String),
    ArtRevert(String),
    ArtEnlarge(String),
    LightboxClose,
    StillToggle,
    LookupEdit(String),
    LookupCancel,
    LookupSave(String),
    LookupReset(String),
    // The library check: a tick, every tick, a fix, the ticked, all, and Fixed today shown or not
    CheckTick(String),
    CheckTickAll(bool),
    CheckFix(String),
    /// Take back one fix's Shelf-side corrections (the check fold's last section).
    CheckUndo(String),
    CheckFixTicked,
    CheckFixAll,
    CheckHideFixed,
    /// Playlist files (spec 2026-10-24): every offered one added, one not to be suggested again,
    /// and a new library's summary seen (by its source's id).
    CheckAddAll,
    CheckIgnore(String),
    CheckSummarySeen(i64),
    /// "Leave it" (2026-11-27): a finding left as it is, and back again; and the two folded
    /// sections (Couldn't be sure, Left as they are) shown or not.
    CheckLeave(String),
    CheckListAgain(String),
    CheckShowUnsure,
    CheckShowLeft,
    // The library's lists
    MergeConfirm(String),
    MergeDismiss(String),
    MergeInspect(String),
    SyncAccept,
    SyncRecheck,
    RelinkConfirm(i64),
    RelinkReject(i64),
    Purge(String),
    PurgeCancel,
    PurgeConfirm(String),
    Restore(String),
    // Devices
    AddDevice,
    /// The pairing's Cancel, or its Back when refused.
    PairCancel,
    PairRemove(String),
    BtScan,
    BtPair(String),
    /// Connect, or Disconnect when connected.
    BtConnect(String),
    BtForget(String),
    BtCodec { address: String, codec: String },
    // Network
    /// The Wi-Fi switch; the Wi-Fi-off-while-cabled switch.
    NetWifi(bool),
    NetHold(bool),
    NetScan,
    /// A network's Join: its password field, or straight in for an open or saved one.
    NetPick(String),
    /// Join with the password typed.
    NetJoin,
    NetCancel,
    NetForget(String),
    NetTs(network::TsAct),
    // Sonos: a speaker's preset, or one of its switches (its sliders are a `Slider`)
    SonosPreset { id: String, preset: String },
    SonosSwitch { id: String, switch: sonos::Switch, on: bool },
    // Maintenance
    /// A press on a chart's plot, which runs `w` from `x0` (the app follows the finger).
    ScrubAt { chart: &'static str, x0: f32, w: f32 },
    /// The finger on a chart at `frac` across its plot; None as it lifts or the page takes it.
    Scrub { chart: &'static str, frac: Option<f32> },
    /// The history window, in hours.
    Window(u32),
    LogsRefresh,
    Repair,
}

/// Which slider a finger holds.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Slider {
    #[default]
    SpineWidth,
    Sonos { id: String, knob: sonos::Knob },
}

/// Which picker.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PickerId {
    NightFrom,
    NightTo,
    AutoUpdateAt,
    /// A merge's File under, by its title.
    MergeArtist(String),
}

/// Settings' text fields.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SetField {
    StoragePassword,
    ShareSecondHost,
    ShareLabel,
    ShareHost,
    ShareShare,
    ShareSubpath,
    ShareUser,
    SharePassword,
    LookupArtist,
    LookupTitle,
    LookupDisc,
    WeatherTown,
    WifiPassword,
}

impl SetField {
    /// A field whose words are shown as dots.
    pub fn password(self) -> bool {
        matches!(self, SetField::StoragePassword | SetField::SharePassword | SetField::WifiPassword)
    }
}

/// What is armed: its first tap taken, its second to act (Settings.tsx ArmedButton, Updates.tsx).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Arm {
    Corner(CornerKind),
    Update,
}

impl Arm {
    /// The tap that is this armed button's second.
    fn tap(self) -> SetTap {
        match self {
            Arm::Corner(k) => SetTap::Corner(k),
            Arm::Update => SetTap::UpdateNow,
        }
    }
}

/// What a Settings request was for.
#[derive(Clone, Debug, PartialEq)]
pub enum SetTag {
    Build,
    /// GET /api/player, POST /api/player/volume-max: the speaker in use and its loudest level.
    Player,
    /// PUT /api/settings/<key>.
    Put(&'static str),
    Corner(CornerKind),
    Updates,
    UpdateNow,
    Weather,
    Guess,
    Places,
    Place,
    Storage,
    Sync,
    Rip,
    Reconnect,
    Rescan,
    ShareTest,
    ShareAdd { scan: bool },
    SecondSave(i64),
    SecondRemove(i64),
    UseAddress { id: i64, second: bool },
    /// The scan after a share is added (its failure says nothing).
    ShareScan,
    ArtStatus,
    ArtChanged,
    ArtStart,
    ArtStop,
    ArtKeep,
    ArtRevert,
    ArtPending,
    ArtLookup,
    /// Merges: its list (numbered), a proposal confirmed or dismissed, one's pieces.
    Merges(u64),
    MergeAct,
    MergeDetail(String),
    /// The library check: its read (numbered), a fix asked for, a tick sent.
    Check(u64),
    CheckAct,
    CheckTicked,
    Relink,
    RelinkCleanup,
    RelinkSync,
    RelinkAct,
    Hidden,
    Restore,
    PairList,
    PairStart,
    PairPoll,
    PairRemove,
    Bt,
    BtAct,
    BtCodec(String),
    BtCodecSet(String),
    /// Network: its status, a change, a join, a Tailscale sign-in (which answers with its link).
    Net,
    NetAct,
    NetJoin,
    NetLogin,
    /// Sonos: every speaker's sound, one speaker's change (by its id).
    Sonos,
    SonosPut(String),
    /// The health panel's two reads, for its load numbered n.
    HealthNow(u64),
    HealthHistory(u64),
    Logs,
    /// A repair, for the run numbered n (a fold reopened starts a new one).
    Repair(u64),
}

impl SetTag {
    /// A request that changes what is on the shelf (refreshed even after Settings closes).
    pub fn writes(&self) -> bool {
        matches!(self, SetTag::Put(_) | SetTag::MergeAct | SetTag::RelinkAct | SetTag::Restore | SetTag::ArtKeep | SetTag::ArtRevert)
    }
}

/// Settings' own state.
#[derive(Clone, Debug, Default)]
pub struct Settings {
    shelf: Option<ShelfResponse>,
    build: Option<String>,
    open: Vec<FoldId>,
    /// The screen's width (what "auto" comes out as).
    pub screen_w: f32,
    /// The spine width under the finger, ahead of the server.
    dragged: Option<f32>,
    /// A finger is on the slider: a refresh does not take the thumb from under it.
    sliding: bool,
    /// The first four albums the wall shows (the spine style previews): id and art hash.
    sample: Vec<(String, Option<String>)>,
    width_saves: appearance::Throttle,
    /// The app's clock (ms) as of the last tap or poll.
    pub now: f64,
    armed: Option<Arm>,
    /// The slider was the last thing pressed: the arrow keys step it.
    slider_focus: bool,
    /// Corner buttons whose route failed: gone until Settings closes.
    corner_hidden: Vec<CornerKind>,
    picker: Option<PickerOpen>,
    /// The speaker in use and its loudest level (0..1), read when Playback opens.
    speaker: Option<(String, f32)>,
    // Updates
    updates_available: bool,
    update: Option<maintenance::UpdateState>,
    auto_update: Option<maintenance::UpdateState>,
    update_asking: bool,
    update_poll_at: Option<f64>,
    // Dev's weather: None loading, Some(None) nowhere yet
    place: Option<Option<dev::Place>>,
    place_asked: bool,
    found: Vec<dev::Place>,
    town: Field,
    storage: storage::Storage,
    art: art::Art,
    library: library::Library,
    /// While its fold is open (it opens with Settings).
    check: Option<check::Check>,
    /// What it knew as its fold last closed.
    check_seen: check::Seen,
    /// While their folds are open.
    devices: Option<devices::Devices>,
    bluetooth: Option<devices::Bluetooth>,
    network: Option<network::Network>,
    sonos: Option<sonos::Sonos>,
    /// The slider the finger last pressed: where its `Slide`s go.
    slider: Slider,
    health: health::HealthPanel,
    logs: maintenance::Logs,
    /// While its fold is open.
    repair: Option<maintenance::RepairRun>,
    /// Counts repair runs (an answer for an earlier one is dropped).
    repair_gen: u64,
}

/// Spine styles (Settings.tsx THEMES).
pub const THEMES: [(&str, &str, &str); 4] = [
    ("slice", "Cover slice", "The left edge of the cover, stretched. Richest colour."),
    ("palette", "Palette", "Two dominant colours from the cover as a gradient."),
    ("jewel", "Jewel case", "Simulated CD case with a plastic edge and paper insert."),
    ("jewelslice", "Jewel + slice", "The cover's edge slice set inside a jewel-case frame."),
];

impl Settings {
    /// Settings as it opens: every fold closed but the default-open ones, and what it asks for.
    pub fn open() -> (Settings, Vec<Effect>) {
        // Storage and the drive are read by the first poll, at once (then every 5 s)
        let mut storage = storage::Storage::new();
        storage.poll_at = Some(f64::MIN);
        // the art status is read at once and every 2 s; the lists once
        let art = art::Art { poll_at: Some(f64::MIN), ..Default::default() };
        let mut s = Settings { open: FoldId::ALL.into_iter().filter(|f| f.default_open()).collect(), updates_available: true, storage, art, check: Some(check::Check::new()), ..Default::default() };
        let mut fx = vec![get(SetTag::Build, "/api/version"), get(SetTag::Updates, "/api/system/update"), s.library.load_merges(), library::Library::load_hidden()];
        fx.extend(library::Library::load_relink());
        (s, fx)
    }

    /// The shelf as it is now (on open, and after every refresh); what that asks for (the weather's place, turned on with Dev open).
    pub fn shelf_changed(&mut self, shelf: &ShelfResponse, sample: Vec<(String, Option<String>)>) -> Vec<Effect> {
        self.sample = sample;
        // an open picker follows the value, and goes with its row (review A)
        if let Some(p) = &mut self.picker {
            match p.id.clone() {
                PickerId::MergeArtist(t) if self.library.merge_picker(&t).is_none() => self.picker = None,
                PickerId::MergeArtist(_) => {}
                PickerId::AutoUpdateAt if shelf.auto_update != "on" => self.picker = None,
                PickerId::AutoUpdateAt => p.current = shelf.auto_update_at.clone(),
                PickerId::NightFrom => p.current = shelf.night_from.clone(),
                PickerId::NightTo => p.current = shelf.night_to.clone(),
            }
        }
        // the weather turned off: its place is asked for again when it comes back on
        if shelf.weather != "on" {
            self.place_asked = false;
            self.place = None;
        }
        // a saved width took over: the thumb follows the setting again
        if !self.sliding && self.shelf.as_ref().is_some_and(|s| s.spine_width != shelf.spine_width) {
            self.dragged = None;
        }
        self.shelf = Some(shelf.clone());
        self.ask_place()
    }

    /// A save the slider's throttle still holds, sent now (Settings is closing).
    pub fn flush_pending(&mut self) -> Vec<Effect> {
        match self.width_saves.take_pending() {
            Some(v) => vec![put_setting("spine_width", &v)],
            None => Vec::new(),
        }
    }

    /// An arrow, Home or End while the slider was the last thing pressed: a step, saved now.
    pub fn slider_key(&mut self, key: &str, now: f64) -> Vec<Effect> {
        let Some(shelf) = self.shelf.clone() else { return Vec::new() };
        if !self.slider_focus || !self.is_open(FoldId::Spines) {
            return Vec::new();
        }
        let v = appearance::snap(self.shown_width(&shelf));
        let next = match key {
            "ArrowRight" | "ArrowUp" => v + appearance::WIDTH_STEP,
            "ArrowLeft" | "ArrowDown" => v - appearance::WIDTH_STEP,
            "Home" => appearance::WIDTH_MIN,
            "End" => appearance::WIDTH_MAX,
            _ => return Vec::new(),
        }
        .clamp(appearance::WIDTH_MIN, appearance::WIDTH_MAX);
        self.dragged = Some(next);
        // held, a key repeats: saved at most every 150 ms, the last as it is let go (the web
        // throttles onChange and flushes on keyup)
        self.width_saves.offer(next.to_string(), now).map(|v| vec![put_setting("spine_width", &v)]).unwrap_or_default()
    }

    /// An arrow key let go: the value its presses held back goes now.
    pub fn slider_key_up(&mut self, _now: f64) -> Vec<Effect> {
        match self.width_saves.take_pending() {
            Some(v) => vec![put_setting("spine_width", &v)],
            None => Vec::new(),
        }
    }

    /// The spine width the slider shows: the drag, else the setting as this screen resolves it.
    fn shown_width(&self, shelf: &ShelfResponse) -> f32 {
        self.dragged.unwrap_or_else(|| crate::geom::metrics(self.screen_w.max(1.0), 720.0, 1.0, &shelf.spine_width).spine_w)
    }

    pub fn is_open(&self, f: FoldId) -> bool {
        self.open.contains(&f)
    }

    /// Whether a fold shows at all (some show nothing until there is something to say).
    fn shows(&self, f: FoldId) -> bool {
        match f {
            FoldId::Updates => self.updates_available,
            FoldId::Storage => self.storage.shows(),
            FoldId::Ripping => self.storage.ripping_shows(),
            FoldId::Art => self.art.shows(),
            FoldId::Hidden => self.library.hidden_shows(),
            _ => true,
        }
    }

    /// What is armed now.
    pub fn armed(&self) -> Option<Arm> {
        self.armed
    }

    /// The open picker, if any (the app draws it over the page).
    pub fn picker(&self) -> Option<&PickerOpen> {
        self.picker.as_ref()
    }

    /// A press on the page landing on `hit`: anything but the armed button disarms it (a blur);
    /// whether an armed button stood down (the page is drawn again).
    pub fn touch(&mut self, hit: Option<&SetTap>) -> bool {
        let was = self.armed;
        if !matches!(hit, Some(SetTap::Slide { .. } | SetTap::SlideAt { .. })) {
            self.slider_focus = false;
        }
        // the app hands the press to `touch` alone: the finger's moves go where it landed
        if let Some(SetTap::SlideAt { slider, .. }) = hit {
            self.slider = slider.clone();
        }
        if let Some(a) = self.armed {
            if hit != Some(&a.tap()) {
                self.armed = None;
            }
        }
        let forget = self.bluetooth.as_mut().is_some_and(|b| b.touch(hit));
        let net = self.network.as_mut().is_some_and(|n| n.touch(hit));
        forget || net || self.armed != was
    }

    /// A wheel scroll: an armed button stands down, but the slider keeps the keys (review B).
    pub fn wheel(&mut self) -> bool {
        let was = self.armed.take().is_some();
        let forget = self.bluetooth.as_mut().is_some_and(|b| b.touch(None));
        let net = self.network.as_mut().is_some_and(|n| n.touch(None));
        was || forget || net
    }

    pub fn field(&mut self, f: SetField) -> Option<&mut Field> {
        match f {
            SetField::WeatherTown if self.weather_on() && self.is_open(FoldId::Rest) => Some(&mut self.town),
            SetField::LookupArtist | SetField::LookupTitle | SetField::LookupDisc if self.is_open(FoldId::Art) => self.art.field(f),
            SetField::WifiPassword => self.network.as_mut().and_then(|n| n.field()),
            _ if self.is_open(FoldId::Storage) && self.shows(FoldId::Storage) => self.storage.field(f),
            _ => None,
        }
    }

    pub fn fields(&self) -> Vec<(SetField, &Field)> {
        let mut v = Vec::new();
        if self.weather_on() && self.is_open(FoldId::Rest) {
            v.push((SetField::WeatherTown, &self.town));
        }
        if self.is_open(FoldId::Storage) && self.shows(FoldId::Storage) {
            v.extend(self.storage.fields());
        }
        if self.is_open(FoldId::Art) {
            v.extend(self.art.fields());
        }
        if let Some(f) = self.network.as_ref().and_then(|n| n.shown_field()) {
            v.push((SetField::WifiPassword, f));
        }
        v
    }

    /// The artwork shown full size, if any (the app draws it over the page), at a square `px`.
    pub fn lightbox_job(&self, px: u32) -> Option<crate::art::Job> {
        self.art.lightbox_job(px)
    }

    /// A field typed into.
    pub fn edited(&mut self, f: SetField) {
        self.storage.edited(f);
    }

    fn weather_on(&self) -> bool {
        self.shelf.as_ref().is_some_and(|s| s.weather == "on")
    }

    /// Go in a field (Enter): the town is searched for.
    pub fn go(&mut self, f: SetField) -> Vec<Effect> {
        match f {
            SetField::WeatherTown => match dev::town_query(&self.town.value) {
                Some(q) => vec![get(SetTag::Places, &format!("/api/weather/places?q={}", crate::server::http::enc(&q)))],
                None => Vec::new(),
            },
            // Enter in the Wi-Fi password: Join
            SetField::WifiPassword => self.network.as_mut().and_then(|n| n.tap(&SetTap::NetJoin, self.now)).unwrap_or_default(),
            _ => Vec::new(),
        }
    }

    /// The weather's place is asked for while Dev is open with the weather on.
    fn ask_place(&mut self) -> Vec<Effect> {
        if self.weather_on() && self.is_open(FoldId::Rest) && !self.place_asked {
            self.place_asked = true;
            return vec![get(SetTag::Weather, "/api/weather")];
        }
        Vec::new()
    }

    pub fn items(&self) -> Vec<Item> {
        let corner = [CornerKind::Restart, CornerKind::Power].into_iter().filter(|k| !self.corner_hidden.contains(k)).map(|k| CornerBtn { kind: k, armed: self.armed == Some(Arm::Corner(k)), tap: SetTap::Corner(k) }).collect();
        let mut out = vec![
            Item::Set(SetItem::Corner(corner)),
            Item::H2 { text: "Settings".into(), testid: None },
            Item::Set(SetItem::Build(self.build.clone())),
        ];
        let groups: [(&str, &str, &[FoldId]); 4] = [
            ("Appearance", "group-appearance", &FoldId::ALL[0..5]),
            ("Library", "group-library", &FoldId::ALL[5..12]),
            ("Devices", "group-devices", &FoldId::ALL[12..17]),
            ("Maintenance", "group-maintenance", &FoldId::ALL[17..22]),
        ];
        for (i, (title, testid, folds)) in groups.into_iter().enumerate() {
            out.push(Item::Set(SetItem::Group { title, testid, first: i == 0 }));
            for f in folds.iter().copied().filter(|f| self.shows(*f)) {
                let open = self.is_open(f);
                let pip = match f {
                    FoldId::Health => self.health.pip(),
                    FoldId::Logs => self.logs.pip(),
                    _ => None,
                };
                let title = match (f, &self.check) {
                    (FoldId::LibraryCheck, Some(c)) => c.title_with(self.library.outside_count()),
                    _ => f.title().into(),
                };
                out.push(Item::Set(SetItem::Fold { testid: f.testid(), toggle: f.toggle_testid(), title, open, pip, tap: SetTap::Fold(f) }));
                if open {
                    out.extend(self.body(f));
                }
                out.push(Item::Set(SetItem::FoldEnd { open }));
            }
            out.push(Item::Set(SetItem::GroupEnd));
        }
        out
    }

    /// An open fold's body.
    fn body(&self, f: FoldId) -> Vec<Item> {
        let Some(shelf) = &self.shelf else { return Vec::new() };
        use appearance as a;
        let plain = |c: &[a::Choice]| c.iter().map(|(v, n, d, t)| (*v, *n, *d, *t, CardExtra::None)).collect::<Vec<_>>();
        match f {
            FoldId::Spines => {
                let mut v = vec![Item::Set(SetItem::Sub { text: "Style".into(), first: true })];
                v.extend({
                    let sample = &self.sample;
                    vec![cards(
                        "spine_theme",
                        &shelf.theme,
                        THEMES.iter().map(|(id, name, desc)| (*id, *name, *desc, leak(format!("theme-{id}")), CardExtra::Previews(sample.iter().map(|(w, h)| crate::server::http::spine_path(w, id, h.as_deref())).collect()))),
                    )]
                });
                v.push(Item::Set(SetItem::Sub { text: "Width".into(), first: false }));
                v.extend({
                    let auto = shelf.spine_width == "auto";
                    let shown = self.shown_width(shelf);
                    vec![
                        Item::Set(SetItem::Note { text: a::WIDTH_NOTE.into(), testid: None }),
                        Item::Set(SetItem::Cards(vec![Card {
                            name: "Automatic".into(),
                            desc: "Scale with the screen, keeping the same number of spines across it.".into(),
                            testid: "spine-width-auto",
                            active: auto && self.dragged.is_none(),
                            tap: SetTap::Card { setting: "spine_width", value: "auto".into() },
                            extra: CardExtra::None,
                            disabled: false,
                        }])),
                        Item::Set(SetItem::Slider { testid: "spine-width-slider", value: shown, readout: a::width_readout(auto, self.dragged, shown) }),
                    ]
                });
                v.push(Item::Set(SetItem::Sub { text: "Titles".into(), first: false }));
                v.push(cards("spine_title_dir", &shelf.title_dir, plain(&a::TITLE_DIRS).into_iter()));
                v
            }
            FoldId::Shelf => vec![
                Item::Set(SetItem::Sub { text: "Sort albums by".into(), first: true }),
                cards("album_sort", &shelf.album_sort, plain(&a::SORTS).into_iter()),
                Item::Set(SetItem::Sub { text: "Bookends".into(), first: false }),
                cards("bookend_style", &shelf.bookend_style, a::BOOKENDS.iter().map(|(v, n, d, t)| (*v, *n, *d, *t, CardExtra::Bookend((*v).into())))),
                Item::Set(SetItem::Sub { text: "Shelf board".into(), first: false }),
                cards("shelf_board", &shelf.board, a::BOARDS.iter().map(|(v, n, d, t)| (*v, *n, *d, *t, CardExtra::Board((*v).into())))),
            ],
            // anything but instant turns (the wall's own reading of it)
            FoldId::Opening => vec![
                Item::Set(SetItem::Sub { text: "Animation".into(), first: true }),
                cards("album_animation", if shelf.animation == "instant" { "instant" } else { "swing" }, plain(&a::ANIMATIONS).into_iter()),
                Item::Set(SetItem::Sub { text: "Show contents when opened".into(), first: false }),
                cards("album_tracks_on_open", if shelf.album_tracks_on_open == "off" { "off" } else { "on" }, plain(&a::TRACKS_ON_OPEN).into_iter()),
                Item::Set(SetItem::Sub { text: "Track rows".into(), first: false }),
                cards("track_rows", &shelf.track_rows, plain(&a::TRACK_ROWS).into_iter()),
            ],
            FoldId::Rest => self.rest_body(shelf),
            FoldId::ScreenOff => self.screen_off_body(shelf),
            FoldId::Search => vec![cards("rich_search", if shelf.rich_search { "on" } else { "off" }, plain(&a::SEARCH).into_iter())],
            FoldId::Podcasts => {
                let mut v = vec![cards("podcasts", if shelf.podcasts { "on" } else { "off" }, plain(&a::PODCASTS).into_iter())];
                if shelf.podcasts {
                    v.push(Item::Set(SetItem::H4("When an episode ends".into())));
                    v.push(cards("podcast_on_end", &shelf.podcast_on_end, plain(&a::PODCAST_END).into_iter()));
                }
                v
            }
            FoldId::Storage => self.storage.items(),
            FoldId::Ripping => self.storage.rip_items(),
            FoldId::Art => self.art.items(),
            FoldId::LibraryCheck => self.check.as_ref().map(|c| c.items_with(&self.library.outside())).unwrap_or_default(),
            FoldId::Hidden => self.library.hidden_items(),
            FoldId::Playback => {
                let mut v: Vec<Item> = dev::PLAYBACK_ROWS.iter().zip([&shelf.gapless, &shelf.volume_levelling]).map(|(r, c)| self.row(r, c)).collect();
                if let Some((name, max)) = &self.speaker {
                    let on = (max * 100.0).round() as u8;
                    let ctls = [100u8, 80, 60, 40, 20].into_iter().map(|p| Ctl::Pill {
                        label: if p == 100 { "No limit".into() } else { format!("{p} %") },
                        testid: Some(leak(format!("dev-volume-max-{p}"))),
                        active: p == on,
                        tap: SetTap::VolumeMax(p),
                    }).collect();
                    v.push(Item::Set(SetItem::Row {
                        testid: Some("dev-volume-max"),
                        label: format!("Loudest on {name}"),
                        hint: Some("Shelf's volume can't go past this on this speaker, from the wall or a phone. The speaker's own buttons and app aren't held to it".into()),
                        ctls,
                    }));
                }
                v
            }
            FoldId::Devices => self.devices.as_ref().map(|d| d.items()).unwrap_or_default(),
            FoldId::Bluetooth => self.bluetooth.as_ref().map(|b| b.items()).unwrap_or_default(),
            FoldId::Sonos => self.sonos.as_ref().map(|s| s.items()).unwrap_or_default(),
            FoldId::Network => self.network.as_ref().map(|n| n.items()).unwrap_or_default(),
            FoldId::Health => self.health.items(),
            FoldId::Logs => self.logs.items(),
            FoldId::Repair => self.repair.as_ref().map(|r| r.items()).unwrap_or_default(),
            FoldId::Updates => self.updates_body(shelf),
            FoldId::About => about_body(),
        }
    }

    fn pills(&self, key: &'static str, current: &str, options: &[(&str, &str)]) -> Vec<Ctl> {
        options.iter().map(|(v, l)| Ctl::Pill { label: (*l).into(), testid: Some(leak(format!("dev-{key}-{v}"))), active: *v == current, tap: SetTap::Card { setting: key, value: (*v).into() } }).collect()
    }

    fn row(&self, r: &dev::Row, current: &str) -> Item {
        Item::Set(SetItem::Row { testid: Some(leak(format!("dev-{}", r.key))), label: r.label.into(), hint: r.hint.map(str::to_string), ctls: self.pills(r.key, current, r.options) })
    }

    /// Rest screen: the rest view's rows, the weather's place, and Show it now.
    fn rest_body(&self, s: &ShelfResponse) -> Vec<Item> {
        let mut v = Vec::new();
        let cur = [&s.rest_mode, &s.rest_after, &s.rest_meter, &s.rest_clock, &s.clock_format, &s.weather];
        for (r, c) in dev::REST_ROWS.iter().zip(cur) {
            v.push(self.row(r, c));
        }
        if s.weather == "on" {
            let mut ctls = vec![
                Ctl::Pill { label: "Guess again".into(), testid: None, active: false, tap: SetTap::Guess },
                Ctl::Field { id: crate::panels::FieldId::Settings(SetField::WeatherTown), placeholder: "Town", testid: "dev-weather-town" },
            ];
            ctls.extend(self.found.iter().enumerate().map(|(i, p)| Ctl::Pill { label: p.name.clone(), testid: None, active: false, tap: SetTap::Place(i) }));
            v.push(Item::Set(SetItem::Row { testid: None, label: dev::place_line(self.place.as_ref()), hint: None, ctls }));
        }
        v.push(Item::Set(SetItem::Row {
            testid: None,
            label: "Preview".into(),
            hint: Some("Shows the rest view now; a touch brings the wall back".into()),
            ctls: vec![Ctl::Pill { label: "Show it now".into(), testid: Some("dev-show-rest"), active: false, tap: SetTap::ShowRest }],
        }));
        v
    }

    /// Screen off: when and how the display goes dark, and the night's hours.
    fn screen_off_body(&self, s: &ShelfResponse) -> Vec<Item> {
        let mut v = Vec::new();
        let cur = [&s.screen_off, &s.screen_off_method, &s.screen_off_after];
        for (r, c) in dev::SCREEN_ROWS.iter().zip(cur) {
            v.push(self.row(r, c));
        }
        let hour = |h: &str| format!("{h}:00");
        v.push(Item::Set(SetItem::Row {
            testid: None,
            label: "Night".into(),
            hint: None,
            ctls: vec![
                Ctl::Picker { label: hour(&s.night_from), value: s.night_from.clone(), widest: dev::hours().into_iter().map(|h| h.1).collect(), testid: Some("dev-night-from"), key: String::new(), tap: SetTap::PickOpen(PickerId::NightFrom) },
                Ctl::Word("to".into()),
                Ctl::Picker { label: hour(&s.night_to), value: s.night_to.clone(), widest: dev::hours().into_iter().map(|h| h.1).collect(), testid: Some("dev-night-to"), key: String::new(), tap: SetTap::PickOpen(PickerId::NightTo) },
            ],
        }));
        v
    }

    fn updates_body(&self, s: &ShelfResponse) -> Vec<Item> {
        let busy = self.update_asking || maintenance::updating(self.update.as_ref());
        let label = if busy {
            "Updating…"
        } else if self.armed == Some(Arm::Update) {
            "Update now? Music will stop"
        } else {
            "Update now"
        };
        let mut v = vec![
            Item::Begin { testid: "updates", key: String::new(), state: Vec::new() },
            Item::Set(SetItem::Para { text: maintenance::DESC.into(), testid: None, look: ParaLook::Desc }),
            Item::Set(SetItem::Button { label: label.into(), testid: "update-now", disabled: busy, tap: SetTap::UpdateNow }),
        ];
        if let Some(t) = maintenance::update_text(self.update.as_ref()) {
            v.push(Item::Set(SetItem::Para { text: t, testid: Some("update-result"), look: ParaLook::Result }));
        }
        v.push(Item::Set(SetItem::Row {
            testid: Some("dev-auto_update"),
            label: "Update automatically".into(),
            hint: Some("New releases only, overnight, never while music plays".into()),
            ctls: self.pills("auto_update", &s.auto_update, dev::ONOFF),
        }));
        if s.auto_update == "on" {
            v.push(Item::Set(SetItem::Row { testid: None, label: "At".into(), hint: None, ctls: vec![Ctl::Picker { label: s.auto_update_at.clone(), value: s.auto_update_at.clone(), widest: maintenance::half_hours(), testid: Some("auto-update-at"), key: String::new(), tap: SetTap::PickOpen(PickerId::AutoUpdateAt) }] }));
        }
        if let Some(t) = maintenance::auto_text(self.auto_update.as_ref()) {
            v.push(Item::Set(SetItem::Para { text: t, testid: Some("auto-update-result"), look: ParaLook::Result }));
        }
        v.push(Item::End);
        v.push(Item::Set(SetItem::Gap(28.0)));
        v
    }

    pub fn tap(&mut self, t: SetTap) -> Vec<Effect> {
        // any tap but the armed button's own disarms it (the web's blur); the slider keeps the
        // keys only while it was the last thing pressed
        self.touch(Some(&t));
        self.slider_focus = matches!(t, SetTap::Slide { .. } | SetTap::SlideAt { .. }) && self.slider == Slider::SpineWidth;
        if let Some(fx) = self.storage.tap(&t) {
            return fx;
        }
        if let Some(fx) = self.art.tap(&t) {
            return fx;
        }
        if let Some(fx) = self.library.tap(&t) {
            return fx;
        }
        let now = self.now;
        if let Some(fx) = self.devices.as_mut().and_then(|d| d.tap(&t, now)) {
            return fx;
        }
        if let Some(fx) = self.bluetooth.as_mut().and_then(|b| b.tap(&t, now)) {
            return fx;
        }
        if let Some(fx) = self.network.as_mut().and_then(|n| n.tap(&t, now)) {
            return fx;
        }
        if let (SetTap::Slide { frac, end, .. }, Slider::Sonos { id, knob }) = (&t, &self.slider) {
            let (frac, end, id, knob) = (*frac, *end, id.clone(), *knob);
            if end {
                self.slider = Slider::SpineWidth;
            }
            return self.sonos.as_mut().map(|s| s.slide(&id, knob, frac, end)).unwrap_or_default();
        }
        if let Some(fx) = self.sonos.as_mut().and_then(|s| s.tap(&t)) {
            return fx;
        }
        if let Some(fx) = self.check.as_mut().and_then(|c| c.tap(&t, now)) {
            return fx;
        }
        if let Some(fx) = self.health.tap(&t, now) {
            return fx;
        }
        match t {
            SetTap::LogsRefresh => return vec![maintenance::Logs::load()],
            // the client waits as long as a scan takes (300 s)
            SetTap::Repair => {
                let Some(r) = self.repair.as_mut().filter(|r| !r.busy) else { return Vec::new() };
                r.busy = true;
                r.message = None;
                return vec![Effect::Send { tag: Tag::Settings(SetTag::Repair(r.gen)), method: "POST", path: "/api/catalog/repair".into(), body: None }];
            }
            _ => {}
        }
        match t {
            SetTap::Fold(f) => {
                if let Some(i) = self.open.iter().position(|o| *o == f) {
                    self.open.remove(i);
                    self.closed(f);
                    Vec::new()
                } else {
                    self.open.push(f);
                    match f {
                        FoldId::Playback => vec![get(SetTag::Player, "/api/player")],
                        FoldId::Devices => {
                            self.devices = Some(devices::Devices::default());
                            vec![devices::Devices::load()]
                        }
                        // read at once by the next poll, then every 5 s
                        FoldId::LibraryCheck => {
                            self.check = Some(check::Check::reopen(std::mem::take(&mut self.check_seen)));
                            Vec::new()
                        }
                        // read at once by the next poll, then every 5 s
                        FoldId::Bluetooth => {
                            self.bluetooth = Some(devices::Bluetooth::new());
                            Vec::new()
                        }
                        // read at once by the next poll, then every 5 s
                        FoldId::Network => {
                            self.network = Some(network::Network::new());
                            Vec::new()
                        }
                        // read at once by the next poll, then every 10 s
                        FoldId::Sonos => {
                            self.sonos = Some(sonos::Sonos::new());
                            Vec::new()
                        }
                        FoldId::Health => self.health.load(self.now),
                        FoldId::Logs => vec![maintenance::Logs::load()],
                        FoldId::Repair => {
                            self.repair_gen += 1;
                            self.repair = Some(maintenance::RepairRun { gen: self.repair_gen, ..Default::default() });
                            Vec::new()
                        }
                        _ => self.ask_place(),
                    }
                }
            }
            SetTap::Corner(k) => {
                // armed, it asks (and stays armed until its blur, as the web's ArmedButton)
                if self.armed == Some(Arm::Corner(k)) {
                    let path = if k == CornerKind::Power { "/api/system/poweroff" } else { "/api/system/reboot" };
                    return vec![Effect::Send { tag: Tag::Settings(SetTag::Corner(k)), method: "POST", path: path.into(), body: None }];
                }
                self.armed = Some(Arm::Corner(k));
                Vec::new()
            }
            SetTap::UpdateNow => {
                if self.update_asking || maintenance::updating(self.update.as_ref()) {
                    return Vec::new();
                }
                if self.armed != Some(Arm::Update) {
                    self.armed = Some(Arm::Update);
                    return Vec::new();
                }
                self.armed = None;
                self.update_asking = true;
                self.update_poll_at = Some(self.now + maintenance::POLL_MS);
                vec![Effect::Send { tag: Tag::Settings(SetTag::UpdateNow), method: "POST", path: "/api/system/update".into(), body: None }]
            }
            SetTap::PickOpen(id) => {
                let Some(s) = &self.shelf else { return Vec::new() };
                let (options, current, testid): (Vec<(String, String)>, String, &'static str) = match &id {
                    PickerId::MergeArtist(title) => match self.library.merge_picker(title) {
                        Some((o, c)) => (o, c, "merge-artist"),
                        None => return Vec::new(),
                    },
                    PickerId::NightFrom => (dev::hours(), s.night_from.clone(), "dev-night-from"),
                    PickerId::NightTo => (dev::hours(), s.night_to.clone(), "dev-night-to"),
                    PickerId::AutoUpdateAt => (maintenance::half_hours().into_iter().map(|t| (t.clone(), t)).collect(), s.auto_update_at.clone(), "auto-update-at"),
                };
                self.picker = Some(PickerOpen { testid, options, current, id });
                Vec::new()
            }
            SetTap::PickClose => {
                self.picker = None;
                Vec::new()
            }
            SetTap::Pick { id, value } => {
                // the same value: a select fires no change
                if self.picker.take().is_some_and(|p| p.current == value) {
                    return Vec::new();
                }
                let key = match id {
                    PickerId::NightFrom => "night_from",
                    PickerId::NightTo => "night_to",
                    PickerId::AutoUpdateAt => "auto_update_at",
                    // local only, until One album is tapped
                    PickerId::MergeArtist(title) => {
                        self.library.file_under(&title, &value);
                        return Vec::new();
                    }
                };
                vec![put_setting(key, &value)]
            }
            SetTap::Guess => vec![Effect::Send { tag: Tag::Settings(SetTag::Guess), method: "POST", path: "/api/weather/guess".into(), body: None }],
            SetTap::Place(i) => match self.found.get(i) {
                Some(p) => vec![Effect::Send { tag: Tag::Settings(SetTag::Place), method: "PUT", path: "/api/weather/place".into(), body: Some(serde_json::json!({ "lat": p.lat, "lon": p.lon, "name": p.name })) }],
                None => Vec::new(),
            },
            SetTap::ShowRest => vec![Effect::ShowRest],
            SetTap::Card { setting: "spine_width", value } => {
                // Automatic: the drag goes, and it is saved at once
                self.dragged = None;
                let v = self.width_saves.flush(value, self.now);
                vec![put_setting("spine_width", &v)]
            }
            SetTap::Card { setting: "podcasts", value } => vec![put_podcasts(serde_json::json!({ "enabled": value == "on" }))],
            SetTap::Card { setting: "podcast_on_end", value } => vec![put_podcasts(serde_json::json!({ "onEnd": value }))],
            SetTap::Card { setting, value } => vec![put_setting(setting, &value)],
            SetTap::VolumeMax(pct) => vec![Effect::Send {
                tag: Tag::Settings(SetTag::Player),
                method: "POST",
                path: "/api/player/volume-max".into(),
                body: Some(serde_json::json!({ "level": pct as f64 / 100.0 })),
            }],
            SetTap::SlideAt { slider: Slider::SpineWidth, .. } => {
                self.sliding = true;
                Vec::new()
            }
            SetTap::Inert => Vec::new(),
            SetTap::Slide { frac, end, now } => {
                self.sliding = !end;
                let px = appearance::width_at(frac);
                self.dragged = Some(px);
                let v = px.to_string();
                let sent = if end { Some(self.width_saves.flush(v, now)) } else { self.width_saves.offer(v, now) };
                sent.map(|v| vec![put_setting("spine_width", &v)]).unwrap_or_default()
            }
            // the storage taps, answered above
            _ => Vec::new(),
        }
    }

    /// A fold closed: what its body held goes (the web unmounts it).
    fn closed(&mut self, f: FoldId) {
        match f {
            FoldId::Updates if self.armed == Some(Arm::Update) => self.armed = None,
            FoldId::Devices => self.devices = None,
            FoldId::LibraryCheck => {
                if let Some(c) = self.check.take() {
                    self.check_seen = c.seen();
                }
                // a merge's open row and its File under choice unmount with the fold (review B)
                self.library.merge_open = None;
                self.library.filed_under.clear();
                self.picker = None;
            }
            FoldId::Health => self.health.stop(),
            FoldId::Repair => self.repair = None,
            // Still to find and its editor unmount with the fold (review B)
            FoldId::Art => {
                self.art.still_open = false;
                self.art.editing = None;
            }
            // the second-address form unmounts with the fold (review B)
            FoldId::Storage => {
                self.storage.second = storage::Second::default();
                self.storage.second_of = None;
            }
            FoldId::Bluetooth => self.bluetooth = None,
            FoldId::Network => self.network = None,
            FoldId::Sonos => self.sonos = None,
            FoldId::Rest => {
                self.found.clear();
                self.town = Field::default();
                self.place = None;
                self.place_asked = false;
            }
            _ => {}
        }
    }

    /// A library check fix landed: what it may have changed is read again, as the folds' own writes
    /// are (final review): the shelf, Merges (an undo brings its proposal back), Relink (an album a
    /// copies fix empties may be kept missing) and the covers' status and lists.
    fn landed(&mut self) -> Vec<Effect> {
        let mut fx = vec![Effect::RefreshShelf, self.library.load_merges()];
        fx.extend(library::Library::load_relink());
        fx.extend(art::Art::load());
        fx.push(art::Art::load_pending());
        fx
    }

    pub fn answer(&mut self, tag: SetTag, result: Result<serde_json::Value, Refusal>) -> Vec<Effect> {
        // each answer to the one part that asked, its JSON moved, not copied (final review)
        use SetTag as T;
        let now = self.now;
        match &tag {
            T::Storage | T::Sync | T::Rip | T::Reconnect | T::Rescan | T::ShareTest | T::ShareAdd { .. } | T::SecondSave(_) | T::SecondRemove(_) | T::UseAddress { .. } | T::ShareScan => {
                return self.storage.answer(&tag, result).unwrap_or_default();
            }
            T::ArtStatus | T::ArtChanged | T::ArtStart | T::ArtStop | T::ArtKeep | T::ArtRevert | T::ArtPending | T::ArtLookup => return self.art.answer(&tag, result).unwrap_or_default(),
            T::Merges(_) | T::MergeAct | T::MergeDetail(_) | T::Relink | T::RelinkCleanup | T::RelinkSync | T::RelinkAct | T::Hidden | T::Restore => {
                let fx = self.library.answer(&tag, result).unwrap_or_default();
                // a File under picker goes with its proposal (review B)
                if let Some(PickerId::MergeArtist(t)) = self.picker.as_ref().map(|p| p.id.clone()) {
                    if self.library.merge_picker(&t).is_none() {
                        self.picker = None;
                    }
                }
                return fx;
            }
            // answered after their fold closed: dropped
            T::PairList | T::PairStart | T::PairPoll | T::PairRemove => return self.devices.as_mut().and_then(|d| d.answer(&tag, result, now)).unwrap_or_default(),
            T::Check(_) | T::CheckAct | T::CheckTicked => {
                let Some(c) = self.check.as_mut() else { return Vec::new() };
                let mut fx = c.answer(&tag, result).unwrap_or_default();
                if c.landed() {
                    fx.extend(self.landed());
                }
                return fx;
            }
            T::Bt | T::BtAct | T::BtCodec(_) | T::BtCodecSet(_) => return self.bluetooth.as_mut().and_then(|b| b.answer(&tag, result, now)).unwrap_or_default(),
            T::Net | T::NetAct | T::NetJoin | T::NetLogin => return self.network.as_mut().and_then(|n| n.answer(&tag, result, now)).unwrap_or_default(),
            T::Sonos | T::SonosPut(_) => return self.sonos.as_mut().and_then(|s| s.answer(&tag, result)).unwrap_or_default(),
            T::HealthNow(_) | T::HealthHistory(_) => return self.health.answer(&tag, result).unwrap_or_default(),
            _ => {}
        }
        let result = match (&tag, result) {
            (SetTag::Logs, r) => {
                self.logs.answer(r);
                return Vec::new();
            }
            // a repair answered after its fold closed is lost, as the web's
            (SetTag::Repair(gen), r) => {
                if let Some(run) = self.repair.as_mut().filter(|run| run.gen == *gen) {
                    run.busy = false;
                    run.message = Some(match r {
                        Ok(v) => maintenance::repair_message(&maintenance::Repair::from(&v)),
                        Err(_) => "Repair could not run just now. Try again in a moment.".into(),
                    });
                }
                return Vec::new();
            }
            (_, r) => r,
        };
        match (tag, result) {
            (SetTag::Player, Ok(v)) => {
                let name = v["sink"].as_str().unwrap_or("").to_string();
                let max = v["volumeMax"].as_f64().unwrap_or(1.0) as f32;
                // no sound output, or a speaker that sets its own volume: a limit would do nothing
                let moot = v["volumeFixed"].as_bool() == Some(true) || v["sinkKind"] == "none";
                self.speaker = (!name.is_empty() && !moot).then_some((name, max));
                Vec::new()
            }
            (SetTag::Player, Err(_)) => Vec::new(),
            (SetTag::Build, Ok(v)) => {
                self.build = v["build"].as_str().filter(|b| !b.is_empty()).map(str::to_string);
                Vec::new()
            }
            (SetTag::Build, Err(_)) => {
                self.build = None;
                Vec::new()
            }
            (SetTag::Put(_), Ok(_)) => vec![Effect::RefreshShelf],
            (SetTag::Put(_), Err(_)) => Vec::new(),
            // the host goes down; nothing to say. Refused: the button goes (no bridge here)
            (SetTag::Corner(_), Ok(_)) => Vec::new(),
            (SetTag::Corner(k), Err(_)) => {
                if self.armed == Some(Arm::Corner(k)) {
                    self.armed = None;
                }
                self.corner_hidden.push(k);
                Vec::new()
            }
            (SetTag::Updates, Ok(v)) => {
                self.update = maintenance::UpdateState::from(&v["status"]);
                self.auto_update = maintenance::UpdateState::from(&v["auto"]);
                if !(self.update_asking || maintenance::updating(self.update.as_ref())) {
                    self.update_poll_at = None;
                } else if self.update_poll_at.is_none() {
                    // one already under way when Settings opened: checked every 3 s (review A)
                    self.update_poll_at = Some(self.now + maintenance::POLL_MS);
                }
                Vec::new()
            }
            (SetTag::Updates, Err(_)) => {
                self.updates_available = false;
                Vec::new()
            }
            (SetTag::UpdateNow, Ok(_)) => {
                self.update_asking = false;
                vec![get(SetTag::Updates, "/api/system/update")]
            }
            (SetTag::UpdateNow, Err(_)) => {
                self.update_asking = false;
                self.update = Some(maintenance::UpdateState { state: "failed".into(), at: String::new(), detail: String::new() });
                self.update_poll_at = None;
                Vec::new()
            }
            (SetTag::Weather, Ok(v)) => {
                self.place = Some(dev::Place::from(&v["place"]));
                Vec::new()
            }
            (SetTag::Weather, Err(_)) => {
                self.place = Some(None);
                Vec::new()
            }
            (SetTag::Guess, Ok(v)) => {
                self.place = Some(dev::Place::from(&v["place"]));
                Vec::new()
            }
            // a place chosen: the results and the search go
            (SetTag::Place, Ok(v)) => {
                self.place = Some(dev::Place::from(&v["place"]));
                self.found.clear();
                self.town = Field::default();
                Vec::new()
            }
            (SetTag::Guess | SetTag::Place, Err(_)) => Vec::new(),
            (SetTag::Places, Ok(v)) => {
                self.found = v["places"].as_array().map(|a| a.iter().filter_map(dev::Place::from).collect()).unwrap_or_default();
                Vec::new()
            }
            (SetTag::Places, Err(_)) => {
                self.found.clear();
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    /// When the next poll is due (ms on the app's clock); None while nothing polls.
    pub fn next_poll(&self) -> Option<f64> {
        let devices = self.devices.as_ref().and_then(|d| d.next_poll());
        let bluetooth = self.bluetooth.as_ref().and_then(|b| b.next_poll());
        let network = self.network.as_ref().and_then(|n| n.next_poll());
        let sonos = self.sonos.as_ref().and_then(|s| s.poll_at);
        let check = self.check.as_ref().and_then(|c| c.next_poll());
        [self.width_saves.due(), self.update_poll_at, self.storage.poll_at, self.art.poll_at, devices, bluetooth, network, sonos, check, self.health.poll_at].into_iter().flatten().reduce(f64::min)
    }

    /// The polls due at `now`.
    pub fn poll(&mut self, now: f64) -> Vec<Effect> {
        let mut fx = Vec::new();
        self.now = now;
        if let Some(v) = self.width_saves.fire(now) {
            fx.push(put_setting("spine_width", &v));
        }
        // each poll waits for its last read (final review: a hung server piled them up)
        if self.art.poll_at.is_some_and(|t| t <= now) {
            // the art status and what Shelf changed, every 2 s while Settings is open
            self.art.poll_at = Some(now + art::POLL_MS);
            if !std::mem::replace(&mut self.art.reading, true) {
                fx.extend(art::Art::load());
            }
        }
        if self.storage.poll_at.is_some_and(|t| t <= now) {
            // a share that comes back says so without anyone reopening Settings (Storage.tsx)
            self.storage.poll_at = Some(now + storage::POLL_MS);
            if !std::mem::replace(&mut self.storage.reading, true) {
                fx.extend(storage::Storage::load());
            }
        }
        if let Some(d) = &mut self.devices {
            fx.extend(d.poll(now));
        }
        if let Some(b) = &mut self.bluetooth {
            fx.extend(b.poll(now));
        }
        if let Some(n) = &mut self.network {
            fx.extend(n.poll(now));
        }
        if let Some(s) = &mut self.sonos {
            fx.extend(s.poll(now));
        }
        if let Some(c) = &mut self.check {
            fx.extend(c.poll(now));
        }
        fx.extend(self.health.poll(now));
        if self.update_poll_at.is_some_and(|t| t <= now) {
            // keeps checking every 3 s while the host works (Updates.tsx)
            self.update_poll_at = Some(now + maintenance::POLL_MS);
            fx.push(get(SetTag::Updates, "/api/system/update"));
        }
        fx
    }


}

fn get(tag: SetTag, path: &str) -> Effect {
    Effect::Get { tag: Tag::Settings(tag), path: path.into() }
}

/// PUT /api/settings/<key> {"value": value}.
pub fn put_setting(key: &'static str, value: &str) -> Effect {
    Effect::Send { tag: Tag::Settings(SetTag::Put(key)), method: "PUT", path: format!("/api/settings/{key}"), body: Some(serde_json::json!({ "value": value })) }
}

/// PUT /api/podcasts/settings (podcasts are not a settings key).
fn put_podcasts(body: serde_json::Value) -> Effect {
    Effect::Send { tag: Tag::Settings(SetTag::Put("podcasts")), method: "PUT", path: "/api/podcasts/settings".into(), body: Some(body) }
}

/// A ChoiceGrid of cards for `setting`, the one at `current` active.
fn cards<'a>(setting: &'static str, current: &str, opts: impl Iterator<Item = (&'a str, &'a str, &'a str, &'static str, CardExtra)>) -> Item {
    Item::Set(SetItem::Cards(
        opts.map(|(value, name, desc, testid, extra)| Card { name: name.into(), desc: desc.into(), testid, active: value == current, tap: SetTap::Card { setting, value: value.into() }, extra, disabled: false }).collect(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::panels::kit::{layout, Density, Op};
    use kit::ParaLook;

    pub(crate) fn shelf() -> ShelfResponse {
        serde_json::from_value(serde_json::json!({ "albums": [], "theme": "palette" })).unwrap()
    }

    /// Settings open, with Storage's polling set aside (tests of other folds' timing).
    fn opened() -> Settings {
        let (mut s, _) = Settings::open();
        s.shelf_changed(&shelf(), Vec::new());
        s.storage.poll_at = None;
        s.art.poll_at = None;
        // the library check has looked and found nothing (its own tests are in check.rs)
        if let Some(c) = &mut s.check {
            c.poll(0.0);
            c.poll_at = None;
        }
        s.answer(SetTag::Check(1), Ok(serde_json::json!({ "checkedAt": null, "fixing": null, "findings": [], "fixed": [] })));
        s
    }

    fn sets(s: &Settings) -> Vec<SetItem> {
        s.items().into_iter().filter_map(|i| if let Item::Set(x) = i { Some(x) } else { None }).collect()
    }

    #[test]
    fn the_groups_come_in_the_web_s_order() {
        let titles: Vec<&str> = sets(&opened()).iter().filter_map(|i| if let SetItem::Group { title, .. } = i { Some(*title) } else { None }).collect();
        // the Dev group went when its rest spike became Rest screen and Screen off (2026-10-28)
        assert_eq!(titles, ["Appearance", "Library", "Devices", "Maintenance"]);
        let ids: Vec<&str> = sets(&opened()).iter().filter_map(|i| if let SetItem::Group { testid, .. } = i { Some(*testid) } else { None }).collect();
        assert_eq!(ids, ["group-appearance", "group-library", "group-devices", "group-maintenance"]);
    }

    #[test]
    fn every_fold_starts_closed_but_the_five_open_ones() {
        let s = opened();
        let open: Vec<FoldId> = FoldId::ALL.into_iter().filter(|f| s.is_open(*f)).collect();
        assert_eq!(open, [FoldId::Storage, FoldId::Ripping, FoldId::LibraryCheck]);
        assert!(!FoldId::ALL.iter().any(|f| f.testid().contains("wall-graphics")), "Wall graphics is dropped");
        assert_eq!(FoldId::Health.toggle_testid(), "health-toggle");
        assert_eq!(FoldId::Spines.toggle_testid(), "fold-spines-toggle");
    }

    #[test]
    fn the_library_check_reads_as_settings_opens_and_stops_with_its_fold() {
        let (mut s, _) = Settings::open();
        s.storage.poll_at = None;
        s.art.poll_at = None;
        assert!(s.poll(0.0).contains(&get(SetTag::Check(1), "/api/library/check")), "read at once");
        assert!(s.next_poll().is_some());
        s.tap(SetTap::Fold(FoldId::LibraryCheck));
        assert_eq!(s.next_poll(), None, "closed: no more reads");
        assert!(s.answer(SetTag::Check(1), Ok(serde_json::json!({ "findings": [] }))).is_empty(), "a late answer is dropped");
        s.tap(SetTap::Fold(FoldId::LibraryCheck));
        assert!(s.poll(1.0).contains(&get(SetTag::Check(2), "/api/library/check")), "reopened: read again at once, numbered on");
    }

    #[test]
    fn final_review_a_read_from_before_the_check_reopened_is_not_counted() {
        // the fold closed and opened again inside a read's round trip: its late answer was counted
        // as the new fold's, and a read sent before a tick undid it again (review A #13)
        let found = serde_json::json!({ "checkedAt": null, "fixing": null, "findings": [{ "id": "cover:h1:a", "kind": "cover", "subject": "INXS – Greatest Hits", "detail": "d", "fixLabel": "Find its cover", "ticked": false, "error": null }], "fixed": [] });
        let reads = |fx: Vec<Effect>| -> Vec<SetTag> { fx.into_iter().filter_map(|e| match e { Effect::Get { tag: Tag::Settings(t), path } if path == "/api/library/check" => Some(t), _ => None }).collect() };
        let ticked = |s: &Settings| s.check.as_ref().and_then(|c| c.findings.as_ref()).is_some_and(|f| f[0].ticked);
        let (mut s, _) = Settings::open();
        s.shelf_changed(&shelf(), Vec::new());
        let old = reads(s.poll(0.0)); // the fold's first read, out...
        s.tap(SetTap::Fold(FoldId::LibraryCheck)); // ...as it closes
        s.tap(SetTap::Fold(FoldId::LibraryCheck)); // and opens again
        let new = reads(s.poll(1.0));
        for t in old.into_iter().chain(new) {
            s.answer(t, Ok(found.clone()));
        }
        let out = reads(s.poll(1.0 + check::POLL_MS)); // a read out...
        s.tap(SetTap::CheckTick("cover:h1:a".into())); // ...the tick after it...
        for t in out {
            s.answer(t, Ok(found.clone())); // ...and its answer, from before the tick
        }
        assert!(ticked(&s), "kept");
    }

    #[test]
    fn final_review_a_slow_read_from_before_the_check_reopened_is_not_taken_for_a_later_one() {
        // the reads were numbered from 1 again as the fold reopened: one sent before it closed and
        // slow to answer was taken for the new fold's read of its number, sent after a tick, and
        // undid the tick (review A #13)
        let found = |ticked: bool| serde_json::json!({ "checkedAt": null, "fixing": null, "findings": [{ "id": "cover:h1:a", "kind": "cover", "subject": "INXS – Greatest Hits", "detail": "d", "fixLabel": "Find its cover", "ticked": ticked, "error": null }], "fixed": [] });
        let reads = |fx: Vec<Effect>| -> Vec<SetTag> { fx.into_iter().filter_map(|e| match e { Effect::Get { tag: Tag::Settings(t), path } if path == "/api/library/check" => Some(t), _ => None }).collect() };
        let ticked = |s: &Settings| s.check.as_ref().and_then(|c| c.findings.as_ref()).is_some_and(|f| f[0].ticked);
        let (mut s, _) = Settings::open();
        s.shelf_changed(&shelf(), Vec::new());
        for t in reads(s.poll(0.0)) {
            s.answer(t, Ok(found(false)));
        }
        let slow = reads(s.poll(check::POLL_MS)); // the fold's second read, out...
        s.tap(SetTap::Fold(FoldId::LibraryCheck)); // ...as it closes
        s.tap(SetTap::Fold(FoldId::LibraryCheck)); // and opens again
        for t in reads(s.poll(check::POLL_MS + 1.0)) {
            s.answer(t, Ok(found(false))); // the new fold's first read
        }
        s.tap(SetTap::CheckTick("cover:h1:a".into())); // a tick...
        let out = reads(s.poll(2.0 * check::POLL_MS + 1.0)); // ...and the new fold's second read, after it
        for t in slow {
            s.answer(t, Ok(found(false))); // the slow one comes in, from before the tick
        }
        assert!(ticked(&s), "kept");
        for t in out {
            s.answer(t, Ok(found(true)));
        }
        assert!(ticked(&s), "the read after the tick");
    }

    #[test]
    fn final_review_a_fix_that_lands_reads_again_what_it_changed() {
        // as the folds' own writes do: the shelf, Merges (an undo brings its proposal back), Relink
        // and the covers' status and lists
        let mut s = with_check(findings(None, "d2"));
        s.tap(SetTap::CheckFix("merge:greatest hits".into()));
        s.answer(SetTag::CheckAct, Ok(serde_json::json!({ "ok": true })));
        let mut done = findings(None, "d2");
        done["findings"] = serde_json::json!([done["findings"][1]]);
        done["fixed"] = serde_json::json!([{ "id": "merge:greatest hits", "kind": "merge", "subject": "s", "fixedAt": "2026-10-21T14:40:00.000Z" }]);
        let mut fx = s.poll(check::FIXING_POLL_MS);
        assert!(fx.contains(&get(SetTag::Check(2), "/api/library/check")));
        fx = s.answer(SetTag::Check(2), Ok(done));
        let mut all = vec![Effect::RefreshShelf, get(SetTag::Merges(2), "/api/merges")];
        all.extend(library::Library::load_relink());
        all.extend(art::Art::load());
        all.push(art::Art::load_pending());
        assert_eq!(fx, all, "Merges numbered on from the one Settings opened with");
    }

    #[test]
    fn final_review_a_fix_that_lands_while_the_check_is_closed_is_seen_as_it_opens_again() {
        // the fold closed while a fix ran: opened again, its first read knew nothing before it, so
        // the shelf kept what the fix changed (an undone merge's album) until something else
        // fetched it
        let reads = |fx: Vec<Effect>| -> Vec<SetTag> { fx.into_iter().filter_map(|e| match e { Effect::Get { tag: Tag::Settings(t), path } if path == "/api/library/check" => Some(t), _ => None }).collect() };
        let mut done = findings(None, "d2");
        done["findings"] = serde_json::json!([done["findings"][1]]);
        done["fixed"] = serde_json::json!([{ "id": "merge:greatest hits", "kind": "merge", "subject": "s", "fixedAt": "2026-10-21T14:40:00.000Z" }]);
        let (mut s, _) = Settings::open();
        s.shelf_changed(&shelf(), Vec::new());
        for t in reads(s.poll(0.0)) {
            s.answer(t, Ok(findings(None, "d2")));
        }
        s.tap(SetTap::CheckFix("merge:greatest hits".into()));
        s.answer(SetTag::CheckAct, Ok(serde_json::json!({ "ok": true })));
        s.tap(SetTap::Fold(FoldId::LibraryCheck)); // closed as it runs...
        s.tap(SetTap::Fold(FoldId::LibraryCheck)); // ...and opened again after it landed
        let mut fx = Vec::new();
        for t in reads(s.poll(1.0)) {
            fx.extend(s.answer(t, Ok(done.clone())));
        }
        assert!(fx.contains(&Effect::RefreshShelf), "it landed: {fx:?}");
        s.tap(SetTap::Fold(FoldId::LibraryCheck));
        s.tap(SetTap::Fold(FoldId::LibraryCheck));
        let mut fx = Vec::new();
        for t in reads(s.poll(2.0)) {
            fx.extend(s.answer(t, Ok(done.clone())));
        }
        assert!(!fx.contains(&Effect::RefreshShelf), "opened again with nothing new: no news");
    }

    #[test]
    fn devices_and_bluetooth_live_only_while_their_folds_are_open() {
        let mut s = opened();
        assert_eq!(s.next_poll(), None);
        assert_eq!(s.tap(SetTap::Fold(FoldId::Devices)), vec![get(SetTag::PairList, "/api/pairing/devices")]);
        assert!(s.items().iter().any(|i| matches!(i, Item::Begin { testid: "devices", .. })));
        s.tap(SetTap::AddDevice);
        s.answer(SetTag::PairStart, Ok(serde_json::json!({ "code": "123456", "url": "http://x/p", "expiresAt": 9e15 })));
        assert!(s.next_poll().is_some(), "the pairing looks every 2 s");
        s.tap(SetTap::Fold(FoldId::Devices));
        assert_eq!(s.next_poll(), None, "closed: the pairing goes");
        assert_eq!(s.answer(SetTag::PairPoll, Ok(serde_json::json!({ "devices": [{ "id": "n" }] }))), vec![], "a late answer is dropped");
        s.tap(SetTap::Fold(FoldId::Bluetooth));
        assert_eq!(s.next_poll(), Some(f64::MIN), "Bluetooth read at once");
        assert_eq!(s.poll(0.0), vec![get(SetTag::Bt, "/api/bluetooth")]);
        s.answer(SetTag::Bt, Ok(serde_json::json!({ "available": true, "devices": [{ "address": "A", "name": "Echo", "paired": true, "connected": false }] })));
        s.tap(SetTap::BtForget("A".into()));
        s.tap(SetTap::Fold(FoldId::Logs));
        let forget = s.items().into_iter().find_map(|i| match i {
            Item::Set(SetItem::BtList(rows)) => rows[0].btns.iter().find(|b| b.testid == Some("bt-forget-A")).map(|b| b.label.clone()),
            _ => None,
        });
        assert_eq!(forget.as_deref(), Some("Forget"), "another tap stands it down");
        s.tap(SetTap::Fold(FoldId::Bluetooth));
        assert_eq!(s.next_poll(), None, "closed: no more reads");
    }

    #[test]
    fn a_fold_s_body_is_laid_out_only_while_open_and_forgets_on_close() {
        let mut s = opened();
        let has_cards = |s: &Settings| sets(s).iter().any(|i| matches!(i, SetItem::Cards(_)));
        assert!(!has_cards(&s));
        assert!(s.tap(SetTap::Fold(FoldId::Spines)).is_empty());
        assert!(has_cards(&s), "open: its cards");
        let SetItem::Cards(c) = sets(&s).into_iter().find(|i| matches!(i, SetItem::Cards(_))).unwrap() else { unreachable!() };
        assert_eq!(c.iter().map(|c| c.testid).collect::<Vec<_>>(), ["theme-slice", "theme-palette", "theme-jewel", "theme-jewelslice"]);
        assert!(c.iter().find(|c| c.testid == "theme-palette").unwrap().active, "the shelf's value");
        s.tap(SetTap::Fold(FoldId::Spines));
        assert!(!has_cards(&s), "closed: gone");
    }

    #[test]
    fn the_card_grid_wraps_at_210_with_the_active_card_bordered() {
        let m = crate::geom::metrics(800.0, 720.0, 1.0, "auto");
        let card = |n: &str, active: bool| Card { name: n.into(), desc: "Short.".into(), testid: "theme-slice", active, tap: SetTap::Corner(CornerKind::Power), extra: CardExtra::None, disabled: false };
        let items = vec![Item::Set(SetItem::Cards(vec![card("A", true), card("B", false), card("C", false)]))];
        let laid = layout(&m, &items, Density::Normal, &mut crate::text::Text::new(1.0), "settings-close");
        let rects: Vec<crate::geom::Rect> = laid.ops.iter().filter_map(|o| if let Op::El { testid: "theme-slice", r, .. } = o { Some(*r) } else { None }).collect();
        assert_eq!(rects.len(), 3);
        assert!(rects.iter().all(|r| (r.w - 210.0).abs() < 0.01), "short words: the 210 least");
        // 688 wide: two of 210 and a 22 gap fit, three (674) fit too; at 600 the third wraps
        assert_eq!(rects[1].x - rects[0].right(), 22.0);
        let m = crate::geom::metrics(600.0, 720.0, 1.0, "auto");
        let laid = layout(&m, &items, Density::Normal, &mut crate::text::Text::new(1.0), "settings-close");
        let rects: Vec<crate::geom::Rect> = laid.ops.iter().filter_map(|o| if let Op::El { testid: "theme-slice", r, .. } = o { Some(*r) } else { None }).collect();
        assert!(rects[2].y > rects[0].y + rects[0].h, "wrapped under");
        assert_eq!(rects[2].y - rects[0].bottom(), 22.0);
        assert!(laid.ops.iter().any(|o| matches!(o, Op::Border2 { width, colour, .. } if *width == 2.0 && *colour == crate::ui::ACCENT)), "the active card's accent border");
        assert_eq!(laid.ops.iter().filter(|o| matches!(o, Op::Border2 { .. })).count(), 1);
    }

    #[test]
    fn a_card_tap_puts_the_setting_then_refreshes_the_shelf() {
        let mut s = opened();
        let fx = s.tap(SetTap::Card { setting: "spine_theme", value: "jewel".into() });
        assert_eq!(fx, vec![Effect::Send { tag: Tag::Settings(SetTag::Put("spine_theme")), method: "PUT", path: "/api/settings/spine_theme".into(), body: Some(serde_json::json!({ "value": "jewel" })) }]);
        assert_eq!(s.answer(SetTag::Put("spine_theme"), Ok(serde_json::json!({ "ok": true }))), vec![Effect::RefreshShelf]);
        assert!(s.answer(SetTag::Put("spine_theme"), Err(Default::default())).is_empty(), "refused: nothing to refresh");
    }

    #[test]
    fn the_build_line_says_build_sha_or_nothing() {
        let (mut s, fx) = Settings::open();
        assert!(fx.contains(&get(SetTag::Build, "/api/version")));
        s.answer(SetTag::Build, Ok(serde_json::json!({ "version": "0.3.0", "build": "abc1234" })));
        assert!(sets(&s).contains(&SetItem::Build(Some("abc1234".into()))));
        s.answer(SetTag::Build, Ok(serde_json::json!({ "version": "0.3.0" })));
        assert!(sets(&s).contains(&SetItem::Build(None)), "no build: hidden");
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        s.answer(SetTag::Build, Ok(serde_json::json!({ "build": "abc1234" })));
        let laid = layout(&m, &s.items(), Density::Normal, &mut crate::text::Text::new(1.0), "settings-close");
        assert!(laid.ops.iter().any(|o| matches!(o, Op::El { testid: "settings-build", text, .. } if text == "Build abc1234")));
    }

    #[test]
    fn closing_drops_late_answers_and_stops_every_poll() {
        // Review Focus 2: an answer for a closed Settings changes nothing, but a write still
        // refreshes the shelf (the web's onThemeChanged runs after its panel goes)
        let mut up: Option<crate::panels::Panel> = None;
        let a = |tag: SetTag| crate::panels::Answer { serial: 1, tag: Tag::Settings(tag), result: Ok(serde_json::json!({ "build": "x" })) };
        assert!(crate::panels::deliver(&mut up, a(SetTag::Build)).is_empty());
        assert_eq!(crate::panels::deliver(&mut up, a(SetTag::Put("spine_theme"))), vec![Effect::RefreshShelf]);
        let (p, _) = crate::panels::Panel::open(crate::panels::PanelKind::Settings, 2);
        up = Some(p);
        assert!(crate::panels::deliver(&mut up, a(SetTag::Build)).is_empty(), "an earlier Settings' answer");
        assert_eq!(up.as_ref().unwrap().next_poll(), Some(f64::MIN), "a fresh Settings reads its storage at once");
    }

    #[test]
    fn settings_counts_as_something_open() {
        let (p, _) = crate::panels::Panel::open(crate::panels::PanelKind::Settings, 1);
        assert_eq!(p.testids(), ("settings", "settings-close"));
    }

    #[test]
    fn a_card_at_its_own_width_keeps_its_words_on_one_line() {
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Spines));
        let laid = layout(&m, &s.items(), Density::Normal, &mut crate::text::Text::new(1.0), "settings-close");
        let desc = "The left edge of the cover, stretched. Richest colour.";
        assert!(laid.ops.iter().any(|o| matches!(o, Op::Text { s, .. } if s == desc)), "one line");
    }

    fn shelf_with(v: serde_json::Value) -> ShelfResponse {
        let mut base = serde_json::json!({ "albums": [
            { "workId": "h1:a", "artHash": "x1" }, { "workId": "h1:b" }, { "workId": "h1:c" }, { "workId": "h1:d" }, { "workId": "h1:e" }
        ] });
        for (k, val) in v.as_object().unwrap() {
            base[k] = val.clone();
        }
        serde_json::from_value(base).unwrap()
    }

    fn open_all(s: &mut Settings) {
        for f in &FoldId::ALL[0..10] {
            s.tap(SetTap::Fold(*f));
        }
    }

    fn all_cards(s: &Settings) -> Vec<Card> {
        sets(s).into_iter().filter_map(|i| match i { SetItem::Cards(c) | SetItem::RowCards(c) | SetItem::GrowCards(c) => Some(c), _ => None }).flatten().collect()
    }

    #[test]
    fn every_appearance_fold_has_the_web_s_cards_and_copy() {
        let mut s = opened();
        s.screen_w = 1920.0;
        { let sh = shelf_with(serde_json::json!({ "podcasts": true })); let sample = sh.albums.iter().take(4).map(|a| (a.work_id.clone(), a.art_hash.clone())).collect(); s.shelf_changed(&sh, sample); }
        open_all(&mut s);
        let ids: Vec<&str> = all_cards(&s).iter().map(|c| c.testid).collect();
        for id in ["theme-slice", "theme-jewelslice", "spine-width-auto", "animation-swing", "animation-instant", "title-dir-down", "title-dir-up", "album-sort-artist", "album-sort-played", "bookend-style-walnut", "bookend-style-none", "track-rows-compact", "track-rows-large", "board-none", "board-pine", "search-mode-classic", "search-mode-rich", "podcasts-on", "podcasts-off", "podcast-end-stop", "podcast-end-next", "podcast-end-queue"] {
            assert!(ids.contains(&id), "{id}");
        }
        assert!(!ids.iter().any(|i| *i == "theme-vinyl" || i.starts_with("animation-slide") || i.starts_with("animation-fade") || i.starts_with("wall-graphics")));
        let c = all_cards(&s);
        let card = |id: &str| c.iter().find(|x| x.testid == id).unwrap().clone();
        assert_eq!((card("board-pine").name.as_str(), card("board-pine").desc.as_str()), ("Pine", "Light, knotty softwood — a country-shelf look."));
        assert_eq!(card("search-mode-rich").name, "Albums, songs & artists");
        assert!(sets(&s).contains(&SetItem::Sub { text: "Sort albums by".into(), first: true }));
        assert!(sets(&s).contains(&SetItem::Sub { text: "Bookends".into(), first: false }));
        assert!(sets(&s).contains(&SetItem::H4("When an episode ends".into())));
    }

    #[test]
    fn the_active_card_follows_the_shelf_s_value() {
        let mut s = opened();
        { let sh = shelf_with(serde_json::json!({ "albumSort": "genre", "board": "oak", "richSearch": true, "animation": "instant", "trackRows": "large", "titleDir": "up", "bookendStyle": "brass" })); let sample = sh.albums.iter().take(4).map(|a| (a.work_id.clone(), a.art_hash.clone())).collect(); s.shelf_changed(&sh, sample); }
        open_all(&mut s);
        let active: Vec<&str> = all_cards(&s).iter().filter(|c| c.active).map(|c| c.testid).collect::<Vec<_>>().into_iter().collect();
        for id in ["album-sort-genre", "board-oak", "search-mode-rich", "animation-instant", "track-rows-large", "title-dir-up", "bookend-style-brass", "podcasts-off", "spine-width-auto"] {
            assert!(active.contains(&id), "{id} active: {active:?}");
        }
        assert_eq!(active.len(), 11, "one per grid: {active:?}");
    }

    #[test]
    fn the_album_open_fold_chooses_tracks_shown_or_cover_only() {
        // The owner 2026-10-27: an album can open to its cover alone
        let mut s = opened();
        { let sh = shelf_with(serde_json::json!({ "albumTracksOnOpen": "off" })); let sample = sh.albums.iter().take(4).map(|a| (a.work_id.clone(), a.art_hash.clone())).collect(); s.shelf_changed(&sh, sample); }
        assert_eq!(FoldId::Opening.title(), "Opening an album");
        open_all(&mut s);
        let c = all_cards(&s);
        let card = |id: &str| c.iter().find(|x| x.testid == id).unwrap_or_else(|| panic!("{id}")).clone();
        assert_eq!((card("album-tracks-on").name.as_str(), card("album-tracks-on").desc.as_str()), ("Contents shown", "An album, playlist, station or show opens with its buttons and its list."));
        assert_eq!((card("album-tracks-off").name.as_str(), card("album-tracks-off").desc.as_str()), ("Cover only", "Just the cover, with play on it. \u{2630} brings the rest."));
        assert!(card("album-tracks-off").active && !card("album-tracks-on").active);
        let fx = s.tap(SetTap::Card { setting: "album_tracks_on_open", value: "on".into() });
        assert!(format!("{fx:?}").contains("/api/settings/album_tracks_on_open"), "{fx:?}");
        // a part of Opening an album since the folds were combined (2026-10-28)
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Sub { text, .. } if text == "Show contents when opened")));
    }

    #[test]
    fn an_album_opens_with_its_tracks_unless_the_server_says_otherwise() {
        assert_eq!(shelf_with(serde_json::json!({})).album_tracks_on_open, "on");
        assert_eq!(shelf_with(serde_json::json!({ "albumTracksOnOpen": "off" })).album_tracks_on_open, "off");
        assert_eq!(shelf_with(serde_json::json!({ "albumTracksOnOpen": null })).album_tracks_on_open, "on", "an empty value is the default, not a failed shelf");
    }

    #[test]
    fn podcast_end_cards_show_only_while_podcasts_are_on() {
        let mut s = opened();
        open_all(&mut s);
        assert!(!all_cards(&s).iter().any(|c| c.testid.starts_with("podcast-end")));
        assert_eq!(s.tap(SetTap::Card { setting: "podcasts", value: "on".into() }), vec![put_podcasts(serde_json::json!({ "enabled": true }))]);
        assert_eq!(s.tap(SetTap::Card { setting: "podcast_on_end", value: "next".into() }), vec![put_podcasts(serde_json::json!({ "onEnd": "next" }))]);
        assert_eq!(s.answer(SetTag::Put("podcasts"), Ok(serde_json::json!({}))), vec![Effect::RefreshShelf]);
    }

    #[test]
    fn automatic_clears_the_drag_and_saves_at_once() {
        let mut s = opened();
        s.screen_w = 1920.0;
        s.tap(SetTap::Fold(FoldId::Spines));
        s.tap(SetTap::Slide { frac: 0.0, end: false, now: 1000.0 });
        s.tap(SetTap::Slide { frac: 1.0, end: false, now: 1010.0 });
        assert!(s.next_poll().is_some(), "84 waits its turn");
        assert_eq!(s.tap(SetTap::Card { setting: "spine_width", value: "auto".into() }), vec![put_setting("spine_width", "auto")]);
        assert_eq!(s.next_poll(), None, "nothing left waiting");
        assert!(all_cards(&s).iter().find(|c| c.testid == "spine-width-auto").unwrap().active);
        assert!(sets(&s).contains(&SetItem::Slider { testid: "spine-width-slider", value: 46.0, readout: "automatic · 46px".into() }), "auto at 1920 is 46");
    }

    #[test]
    fn the_slider_follows_the_finger_and_saves_through_the_throttle() {
        let mut s = opened();
        s.screen_w = 2560.0;
        s.tap(SetTap::Fold(FoldId::Spines));
        assert_eq!(s.tap(SetTap::Slide { frac: 0.5, end: false, now: 0.0 }), vec![put_setting("spine_width", "58")]);
        assert!(s.tap(SetTap::Slide { frac: 0.0, end: false, now: 50.0 }).is_empty());
        assert!(sets(&s).contains(&SetItem::Slider { testid: "spine-width-slider", value: 32.0, readout: "skinny · 32px".into() }), "the thumb is the finger's");
        assert_eq!(s.next_poll(), Some(150.0));
        assert_eq!(s.poll(150.0), vec![put_setting("spine_width", "32")]);
        assert_eq!(s.tap(SetTap::Slide { frac: 0.04, end: true, now: 160.0 }), vec![put_setting("spine_width", "34")], "the lift: now");
        // the saved width lands: the thumb follows the setting again
        // (here another device's 40 lands after it: the setting wins, as the web's reset does)
        { let sh = shelf_with(serde_json::json!({ "spineWidth": "40" })); let sample = sh.albums.iter().take(4).map(|a| (a.work_id.clone(), a.art_hash.clone())).collect(); s.shelf_changed(&sh, sample); }
        assert!(sets(&s).contains(&SetItem::Slider { testid: "spine-width-slider", value: 40.0, readout: "skinny fat · 40px".into() }));
    }

    #[test]
    fn spine_previews_ask_the_first_four_albums_in_each_theme() {
        let mut s = opened();
        { let sh = shelf_with(serde_json::json!({})); let sample = sh.albums.iter().take(4).map(|a| (a.work_id.clone(), a.art_hash.clone())).collect(); s.shelf_changed(&sh, sample); }
        s.tap(SetTap::Fold(FoldId::Spines));
        let jewel = all_cards(&s).into_iter().find(|c| c.testid == "theme-jewel").unwrap();
        assert_eq!(jewel.extra, CardExtra::Previews(vec![
            "/api/art/spine/h1%3Aa/jewel/small.png?v=x1.2".into(),
            "/api/art/spine/h1%3Ab/jewel/small.png?v=0.2".into(),
            "/api/art/spine/h1%3Ac/jewel/small.png?v=0.2".into(),
            "/api/art/spine/h1%3Ad/jewel/small.png?v=0.2".into(),
        ]));
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let laid = layout(&m, &s.items(), Density::Normal, &mut crate::text::Text::new(1.0), "settings-close");
        let pics: Vec<crate::geom::Rect> = laid.ops.iter().filter_map(|o| if let Op::Picture { r, pic: kit::Pic::Spine(_), .. } = o { Some(*r) } else { None }).collect();
        assert_eq!(pics.len(), 16);
        assert!((pics[0].h - 120.0).abs() < 0.01 && (pics[1].x - pics[0].right() - 4.0).abs() < 0.01);
    }

    #[test]
    fn the_swatches_draw_with_the_shelf_s_own_board_and_bookend() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Shelf));
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let laid = layout(&m, &s.items(), Density::Normal, &mut crate::text::Text::new(1.0), "settings-close");
        let woods: Vec<&kit::Pic> = laid.ops.iter().filter_map(|o| if let Op::Picture { pic: p @ kit::Pic::Board(_), .. } = o { Some(p) } else { None }).collect();
        assert_eq!(woods.len(), 4, "white, oak, maple, pine; none is a dashed box");
        assert_eq!(kit::pic_job(woods[1], 1.0).path, "board:oak");
        // a bookend face's shapes, from paint::bookend_face at the swatch's 92
        let quads = laid.ops.iter().filter(|o| matches!(o, Op::Quad { .. })).count();
        let faces: usize = ["walnut", "divider", "brass", "marble", "neon", "colour"].iter().map(|st| crate::paint::bookend_face(st, 92.0, "SOUL", 22.0).shapes.len()).sum::<usize>();
        let shades: usize = ["white", "oak", "maple", "pine"].iter().map(|b| crate::paint::board_shade(b, 100.0, 26.0).len()).sum();
        assert_eq!(quads, faces + shades);
        // a label each, and the neon's eight glow passes under its own
        assert_eq!(laid.ops.iter().filter(|o| matches!(o, Op::VText { s, .. } if s == "Soul")).count(), 7 + 8);
    }

    fn corner_btn(s: &Settings, k: CornerKind) -> Option<CornerBtn> {
        sets(s).into_iter().find_map(|i| if let SetItem::Corner(b) = i { b.into_iter().find(|b| b.kind == k) } else { None })
    }

    #[test]
    fn an_armed_button_disarms_on_any_other_touch_and_never_acts_alone() {
        // Review Focus 1
        let mut s = opened();
        assert!(s.tap(SetTap::Corner(CornerKind::Power)).is_empty(), "the first tap arms");
        assert!(corner_btn(&s, CornerKind::Power).unwrap().armed);
        // a press beside it (a scroll, another button) disarms
        s.touch(None);
        assert!(!corner_btn(&s, CornerKind::Power).unwrap().armed);
        assert!(s.tap(SetTap::Corner(CornerKind::Power)).is_empty(), "armed again, nothing sent");
        // another button's tap disarms too, and does its own thing
        s.tap(SetTap::Fold(FoldId::Spines));
        assert!(!corner_btn(&s, CornerKind::Power).unwrap().armed);
        assert!(s.tap(SetTap::Corner(CornerKind::Restart)).is_empty());
        assert!(s.tap(SetTap::Corner(CornerKind::Power)).is_empty(), "arming one disarms the other");
        assert!(!corner_btn(&s, CornerKind::Restart).unwrap().armed);
        // the press on the armed button itself keeps it armed; its second tap acts
        s.touch(Some(&SetTap::Corner(CornerKind::Power)));
        assert_eq!(s.tap(SetTap::Corner(CornerKind::Power)), vec![Effect::Send { tag: Tag::Settings(SetTag::Corner(CornerKind::Power)), method: "POST", path: "/api/system/poweroff".into(), body: None }]);
        assert!(corner_btn(&s, CornerKind::Power).unwrap().armed, "sent: it stays lit as the host goes down (review A)");
    }

    #[test]
    fn a_failed_corner_button_hides_until_settings_closes() {
        let mut s = opened();
        s.tap(SetTap::Corner(CornerKind::Restart));
        assert_eq!(s.tap(SetTap::Corner(CornerKind::Restart))[0], Effect::Send { tag: Tag::Settings(SetTag::Corner(CornerKind::Restart)), method: "POST", path: "/api/system/reboot".into(), body: None });
        s.answer(SetTag::Corner(CornerKind::Restart), Err(Default::default()));
        assert!(corner_btn(&s, CornerKind::Restart).is_none(), "gone");
        assert!(corner_btn(&s, CornerKind::Power).is_some());
        assert!(corner_btn(&opened(), CornerKind::Restart).is_some(), "back in a new Settings");
    }

    #[test]
    fn a_picker_marks_the_current_value_and_a_tap_outside_changes_nothing() {
        let mut s = opened();
        s.shelf_changed(&shelf_with(serde_json::json!({ "nightFrom": "22" })), Vec::new());
        s.tap(SetTap::Fold(FoldId::ScreenOff));
        s.tap(SetTap::PickOpen(PickerId::NightFrom));
        let p = s.picker().unwrap().clone();
        assert_eq!((p.current.as_str(), p.options.len(), p.testid), ("22", 24, "dev-night-from"));
        assert!(s.tap(SetTap::PickClose).is_empty(), "outside: nothing");
        assert!(s.picker().is_none());
        s.tap(SetTap::PickOpen(PickerId::NightTo));
        assert_eq!(s.tap(SetTap::Pick { id: PickerId::NightTo, value: "06".into() }), vec![put_setting("night_to", "06")]);
        assert!(s.picker().is_none());
        // the grid: 24 hours in 6 columns, the chosen one found by its cell
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut t = crate::text::Text::new(1.0);
        let (card, cells) = kit::picker_cells(&m, &mut t, &p);
        assert_eq!(cells.len(), 24);
        assert!(cells[5].0.y == cells[0].0.y && cells[6].0.y > cells[0].0.y, "six to a row");
        assert!(cells.iter().all(|(r, _)| card.contains(r.x + 1.0, r.y + 1.0) && r.h == 40.0));
        let (r, v) = &cells[7];
        assert_eq!(kit::picker_hit(&m, &mut t, &p, r.x + 2.0, r.y + 2.0).as_deref(), Some(v.as_str()));
        assert_eq!(kit::picker_hit(&m, &mut t, &p, 2.0, 2.0), None);
    }

    #[test]
    fn the_dev_rows_write_their_keys() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Rest));
        s.tap(SetTap::Fold(FoldId::ScreenOff));
        s.tap(SetTap::Fold(FoldId::Playback));
        let pills: Vec<(&'static str, SetTap)> = sets(&s).into_iter().filter_map(|i| if let SetItem::Row { ctls, .. } = i { Some(ctls) } else { None }).flatten().filter_map(|c| if let Ctl::Pill { testid: Some(t), tap, .. } = c { Some((t, tap)) } else { None }).collect();
        for (key, values) in [("gapless", &["on", "off"][..]), ("volume_levelling", &["auto", "album", "track", "off"]), ("rest_mode", &["on", "off"][..]), ("rest_after", &["1", "2", "5", "10", "never"]), ("rest_meter", &["vu", "spectrum"]), ("rest_clock", &["on", "off"]), ("clock_format", &["24", "12"]), ("weather", &["on", "off"]), ("screen_off", &["on", "off"]), ("screen_off_method", &["black", "power"]), ("screen_off_after", &["15", "30", "60", "never"])] {
            for v in values {
                let id = format!("dev-{key}-{v}");
                let (_, tap) = pills.iter().find(|(t, _)| *t == id).unwrap_or_else(|| panic!("{id}"));
                assert_eq!(s.clone().tap(tap.clone()), vec![put_setting(key, v)], "{id}");
            }
        }
        assert_eq!(s.tap(SetTap::ShowRest), vec![Effect::ShowRest]);
    }

    #[test]
    fn playback_sets_the_loudest_level_for_the_speaker_in_use() {
        let mut s = opened();
        let fx = s.tap(SetTap::Fold(FoldId::Playback));
        assert_eq!(fx, vec![get(SetTag::Player, "/api/player")], "which speaker, and its limit");
        s.answer(SetTag::Player, Ok(serde_json::json!({ "sink": "Kitchen", "volumeMax": 0.6 })));
        let row = sets(&s).into_iter().find_map(|i| match i {
            SetItem::Row { testid: Some("dev-volume-max"), label, ctls, .. } => Some((label, ctls)),
            _ => None,
        }).expect("the row");
        assert_eq!(row.0, "Loudest on Kitchen");
        let pills: Vec<(String, bool, SetTap)> = row.1.into_iter().filter_map(|c| if let Ctl::Pill { label, active, tap, .. } = c { Some((label, active, tap)) } else { None }).collect();
        assert_eq!(pills.iter().map(|p| p.0.as_str()).collect::<Vec<_>>(), ["No limit", "80 %", "60 %", "40 %", "20 %"]);
        assert_eq!(pills.iter().filter(|p| p.1).map(|p| p.0.as_str()).collect::<Vec<_>>(), ["60 %"]);
        assert_eq!(s.tap(pills[3].2.clone()), vec![Effect::Send { tag: Tag::Settings(SetTag::Player), method: "POST", path: "/api/player/volume-max".into(), body: Some(serde_json::json!({ "level": 0.4 })) }]);
        // the answer is the player's state: the row follows it
        s.answer(SetTag::Player, Ok(serde_json::json!({ "sink": "Kitchen", "volumeMax": 1.0 })));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Row { ctls, .. } if ctls.iter().any(|c| matches!(c, Ctl::Pill { label, active: true, .. } if label == "No limit")))));
        // where it would do nothing, no row (review M5): no sound output, or a speaker that sets its own
        let row = |s: &Settings| sets(s).iter().any(|i| matches!(i, SetItem::Row { testid: Some("dev-volume-max"), .. }));
        s.answer(SetTag::Player, Ok(serde_json::json!({ "sink": "Echo", "volumeMax": 1.0, "volumeFixed": true })));
        assert!(!row(&s));
        s.answer(SetTag::Player, Ok(serde_json::json!({ "sink": "This screen", "volumeMax": 1.0, "sinkKind": "none" })));
        assert!(!row(&s));
    }

    #[test]
    fn town_search_needs_two_characters_and_enter() {
        let mut s = opened();
        s.shelf_changed(&shelf_with(serde_json::json!({ "weather": "on" })), Vec::new());
        let fx = s.tap(SetTap::Fold(FoldId::Rest));
        assert_eq!(fx, vec![get(SetTag::Weather, "/api/weather")], "the place is asked for");
        s.answer(SetTag::Weather, Ok(serde_json::json!({ "place": { "lat": 51.5, "lon": -0.6, "name": "Slough", "source": "guess" } })));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Row { label, .. } if label == "Weather for Slough (guessed)")));
        s.field(SetField::WeatherTown).unwrap().insert("O");
        assert!(s.go(SetField::WeatherTown).is_empty(), "one letter: nothing");
        s.field(SetField::WeatherTown).unwrap().insert("x");
        assert_eq!(s.go(SetField::WeatherTown), vec![get(SetTag::Places, "/api/weather/places?q=Ox")]);
        s.answer(SetTag::Places, Ok(serde_json::json!({ "places": [{ "lat": 51.75, "lon": -1.25, "name": "Oxford" }] })));
        let fx = s.tap(SetTap::Place(0));
        assert_eq!(fx, vec![Effect::Send { tag: Tag::Settings(SetTag::Place), method: "PUT", path: "/api/weather/place".into(), body: Some(serde_json::json!({ "lat": 51.75, "lon": -1.25, "name": "Oxford" })) }]);
        s.answer(SetTag::Place, Ok(serde_json::json!({ "place": { "lat": 51.75, "lon": -1.25, "name": "Oxford", "source": "chosen" } })));
        assert_eq!(s.fields()[0].1.value, "", "the search cleared");
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Row { label, .. } if label == "Weather for Oxford (chosen)")));
    }

    #[test]
    fn updates_hide_when_the_host_has_no_watcher() {
        let (mut s, fx) = Settings::open();
        s.shelf_changed(&shelf(), Vec::new());
        assert!(fx.contains(&get(SetTag::Updates, "/api/system/update")));
        let has = |s: &Settings| sets(s).iter().any(|i| matches!(i, SetItem::Fold { testid: "fold-updates", .. }));
        assert!(has(&s), "shown until it fails, as the web's");
        s.answer(SetTag::Updates, Err(Default::default()));
        assert!(!has(&s));
    }

    #[test]
    fn update_now_arms_then_sends_and_polls_while_busy() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Updates));
        let label = |s: &Settings| sets(s).into_iter().find_map(|i| if let SetItem::Button { label, testid: "update-now", disabled, .. } = i { Some((label, disabled)) } else { None }).unwrap();
        assert_eq!(label(&s), ("Update now".into(), false));
        assert!(s.tap(SetTap::UpdateNow).is_empty());
        assert_eq!(label(&s), ("Update now? Music will stop".into(), false));
        s.now = 1000.0;
        assert_eq!(s.tap(SetTap::UpdateNow), vec![Effect::Send { tag: Tag::Settings(SetTag::UpdateNow), method: "POST", path: "/api/system/update".into(), body: None }]);
        assert_eq!(label(&s), ("Updating…".into(), true));
        assert_eq!(s.next_poll(), Some(4000.0));
        assert_eq!(s.answer(SetTag::UpdateNow, Ok(serde_json::json!({}))), vec![get(SetTag::Updates, "/api/system/update")]);
        s.answer(SetTag::Updates, Ok(serde_json::json!({ "build": "x", "status": { "state": "running", "at": "", "detail": "" } })));
        assert_eq!(s.poll(4000.0), vec![get(SetTag::Updates, "/api/system/update")]);
        assert_eq!(s.next_poll(), Some(7000.0));
        s.answer(SetTag::Updates, Ok(serde_json::json!({ "status": { "state": "updated", "at": "", "detail": "" } })));
        assert_eq!(s.next_poll(), None, "done: no more checking");
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, testid: Some("update-result"), .. } if text == "Updated.")));
    }

    #[test]
    fn closing_the_updates_fold_disarms_update_now() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Updates));
        s.tap(SetTap::UpdateNow);
        assert_eq!(s.armed(), Some(Arm::Update));
        s.tap(SetTap::Fold(FoldId::Updates));
        assert_eq!(s.armed(), None);
        s.tap(SetTap::Fold(FoldId::Updates));
        assert!(s.tap(SetTap::UpdateNow).is_empty(), "a fresh first tap only arms");
    }

    #[test]
    fn auto_update_at_shows_only_when_on() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Updates));
        let has_at = |s: &Settings| sets(s).iter().any(|i| matches!(i, SetItem::Row { ctls, .. } if ctls.iter().any(|c| matches!(c, Ctl::Picker { testid: Some("auto-update-at"), .. }))));
        assert!(!has_at(&s));
        s.shelf_changed(&shelf_with(serde_json::json!({ "autoUpdate": "on", "autoUpdateAt": "03:30" })), Vec::new());
        assert!(has_at(&s));
        s.tap(SetTap::PickOpen(PickerId::AutoUpdateAt));
        assert_eq!((s.picker().unwrap().options.len(), s.picker().unwrap().current.as_str()), (48, "03:30"));
    }

    #[test]
    fn a_row_s_label_and_hint_wrap_in_its_300_column() {
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut t = crate::text::Text::new(1.0);
        let hint = "Asks ipapi.co once for the town, then Open-Meteo every 30 min with a ~1 km position";
        let items = vec![Item::Set(SetItem::Row { testid: None, label: "Weather and air quality".into(), hint: Some(hint.into()), ctls: vec![] })];
        let laid = layout(&m, &items, Density::Normal, &mut t, "settings-close");
        let hint_lines: Vec<String> = laid.ops.iter().filter_map(|o| if let Op::Text { s, st, .. } = o { (st.size == 12.0).then(|| s.clone()) } else { None }).collect();
        assert!(hint_lines.len() >= 2, "{hint_lines:?}");
        assert!(hint_lines.iter().all(|l| crate::ui::width(&mut t, l, &crate::ui::style(12.0, 400, crate::ui::FG)) <= 300.5));
    }

    fn with_storage(v: serde_json::Value) -> Settings {
        let mut s = opened();
        s.answer(SetTag::Storage, Ok(v));
        s
    }

    #[test]
    fn review_b_a_storage_field_nobody_can_see_is_not_focusable() {
        let src = |state: &str, alt: Option<&str>| serde_json::json!({ "canAddShares": true, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": state, "host": "nas", "hostAlt": alt }] });
        let mut s = with_storage(src("offline", None));
        s.tap(SetTap::Reconnect(3));
        assert!(s.field(SetField::StoragePassword).is_some());
        // the share comes back by itself: the form goes, its field with it
        s.answer(SetTag::Storage, Ok(src("connected", None)));
        assert!(s.field(SetField::StoragePassword).is_none());
        assert!(s.fields().iter().all(|f| f.0 != SetField::StoragePassword));
        // the add form goes when shares can no longer be added
        s.tap(SetTap::ShareOpen);
        assert!(s.field(SetField::ShareLabel).is_some());
        s.answer(SetTag::Storage, Ok(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": "connected", "host": "nas" }] })));
        assert!(s.field(SetField::ShareLabel).is_none() && s.fields().is_empty());
        // the second-address draft goes when the share gains one
        let mut s = with_storage(src("connected", None));
        s.tap(SetTap::SecondOpen(3));
        assert!(s.field(SetField::ShareSecondHost).is_some());
        s.answer(SetTag::Storage, Ok(src("connected", Some("100.1.1.1"))));
        assert!(s.field(SetField::ShareSecondHost).is_none());
        // and nothing at all while the fold does not show
        let mut s = with_storage(src("offline", None));
        s.tap(SetTap::Reconnect(3));
        s.answer(SetTag::Storage, Ok(serde_json::json!({ "canAddShares": false, "sources": [] })));
        assert!(s.fields().is_empty() && s.field(SetField::StoragePassword).is_none());
    }

    fn laid_of(s: &Settings, w: f32) -> crate::panels::kit::Laid {
        layout(&crate::geom::metrics(w, 720.0, 1.0, "auto"), &s.items(), Density::Normal, &mut crate::text::Text::new(1.0), "settings-close")
    }

    fn el_rect(laid: &crate::panels::kit::Laid, testid: &str) -> crate::geom::Rect {
        laid.ops.iter().find_map(|o| if let Op::El { testid: t, r, .. } = o { (*t == testid).then_some(*r) } else { None }).unwrap_or_else(|| panic!("no {testid}"))
    }

    fn el_state(laid: &crate::panels::kit::Laid, testid: &str) -> Vec<(&'static str, String)> {
        laid.ops.iter().find_map(|o| if let Op::El { testid: t, state, .. } = o { (*t == testid).then(|| state.clone()) } else { None }).unwrap()
    }

    /// Settings open, its library check's first read answered `v`.
    fn with_check(v: serde_json::Value) -> Settings {
        let (mut s, _) = Settings::open();
        s.shelf_changed(&shelf(), Vec::new());
        s.storage.poll_at = None;
        s.art.poll_at = None;
        s.poll(0.0);
        s.answer(SetTag::Check(1), Ok(v));
        s
    }

    /// A merge and a cover to look at, the merge's fix running (or none).
    fn findings(fixing: Option<&str>, detail: &str) -> serde_json::Value {
        serde_json::json!({
            "checkedAt": null, "fixing": fixing, "fixed": [],
            "findings": [
                { "id": "merge:greatest hits", "kind": "merge", "subject": "“Greatest Hits” is filed under Various Artists", "detail": "d1", "fixLabel": "Undo the merge", "ticked": true, "error": null },
                { "id": "cover:h1:a", "kind": "cover", "subject": "INXS – Greatest Hits", "detail": detail, "fixLabel": "Find its cover", "ticked": true, "error": null }
            ]
        })
    }

    #[test]
    fn final_review_a_finding_s_fix_looks_disabled_while_a_fix_runs() {
        // they take no touch while one runs: faded as Fix all and Fix ticked above them are (the
        // kit's disabled look), not bright and dead
        let words = |laid: &crate::panels::kit::Laid, label: &str| laid.ops.iter().find_map(|o| if let Op::Text { s, st, .. } = o { (s == label).then_some(st.colour[3]) } else { None }).unwrap_or_else(|| panic!("no {label}"));
        let laid = laid_of(&with_check(findings(Some("merge:greatest hits"), "d2")), 1600.0);
        assert_eq!(words(&laid, "Find its cover"), words(&laid, "Fix ticked (2)"), "faded as the bar's");
        assert!(words(&laid, "Find its cover") < 0.5);
        assert_eq!(words(&laid, "Fixing…"), words(&laid, "Fix ticked (2)"), "the running one's too, as Repairing… and Testing… fade");
        let laid = laid_of(&with_check(findings(None, "d2")), 1600.0);
        assert_eq!(words(&laid, "Find its cover"), 1.0, "nothing running: at full strength");
    }

    #[test]
    fn final_review_a_finding_s_detail_wraps_short_of_its_fix() {
        // the copies detail ends with what is kept: clipped at the button on the 1600 wall (a long
        // album name), that was the part lost (the mockup's .what div wraps)
        let detail = "The same files are also on \u{201c}The Very Best Of Fleetwood Mac (Remastered Deluxe Edition) \u{b7} Various Artists\u{201d}, where they no longer belong. The old copies go; one with a star, a playlist entry or history is kept, marked missing.";
        let laid = laid_of(&with_check(findings(None, detail)), 1600.0);
        let keyed = |testid: &str| laid.ops.iter().find_map(|o| if let Op::El { testid: t, key, r, .. } = o { (*t == testid && key == "cover:h1:a").then_some(*r) } else { None }).unwrap();
        let (fix, row) = (keyed("lc-fix"), keyed("lc-row"));
        let mut tx = crate::text::Text::new(1.0);
        let lines: Vec<(String, f32, f32)> = laid.ops.iter().filter_map(|o| if let Op::Text { s, st, at, .. } = o { (st.size == 19.0 * 0.83 && detail.contains(s.as_str())).then(|| (s.clone(), at[0] + crate::ui::width(&mut tx, s, st), at[1] + st.size * crate::text::normal_lh())) } else { None }).collect();
        assert!(lines.len() > 1, "it wraps: {lines:?}");
        assert_eq!(lines.iter().map(|l| l.0.as_str()).collect::<Vec<_>>().join(" "), detail, "all of it");
        assert!(lines.iter().all(|(_, right, _)| *right <= fix.x - 18.0 + 0.5), "short of the button: {lines:?} {fix:?}");
        assert!(lines.iter().all(|(_, _, bottom)| *bottom <= row.y + row.h + 0.5), "inside its row: {lines:?} {row:?}");
    }

    #[test]
    fn review_b_the_address_cards_are_the_row_s_flat_buttons() {
        let s = with_storage(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": "connected", "host": "192.168.1.200", "hostAlt": "100.90.1.2" }] }));
        let laid = laid_of(&s, 1600.0);
        let (a, b) = (el_rect(&laid, "share-use-first"), el_rect(&laid, "share-use-second"));
        assert!(a.h > 56.0 && a.h < 60.0, "about 58 tall: {a:?}");
        // both outlined in 1 px (the active one in the accent), radius 12, fill .06
        for r in [a, b] {
            assert!(laid.ops.iter().any(|o| matches!(o, Op::Border { r: br, radius, .. } if *br == r && *radius == 12.0)), "{r:?}");
            assert!(laid.ops.iter().any(|o| matches!(o, Op::Fill { r: fr, colour, .. } if *fr == r && (colour[3] - 0.06).abs() < 1e-3)));
        }
        assert!(!laid.ops.iter().any(|o| matches!(o, Op::Border2 { r, .. } if *r == a)));
    }

    #[test]
    fn review_b_the_row_forms_buttons_are_the_row_s_grey_bold_ones() {
        let mut s = with_storage(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": "offline", "host": "nas" }] }));
        s.tap(SetTap::Reconnect(3));
        let a = acts(&s).into_iter().find(|a| a.testid == Some("storage-reconnect-go")).unwrap();
        assert_eq!(a.look, kit::ActLook::RowBold);
        let mut s = with_storage(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": "connected", "host": "nas" }] }));
        s.tap(SetTap::SecondOpen(3));
        let looks: Vec<kit::ActLook> = acts(&s).into_iter().filter(|a| matches!(a.tap, SetTap::SecondSave(_) | SetTap::SecondCancel)).map(|a| a.look).collect();
        assert_eq!(looks, vec![kit::ActLook::RowBold, kit::ActLook::RowBold]);
    }

    #[test]
    fn review_b_the_disc_cards_share_the_row_and_say_they_are_off() {
        let mut s = opened();
        s.answer(SetTag::Rip, Ok(serde_json::json!({ "drive": true, "disc": "ready" })));
        let laid = laid_of(&s, 1600.0);
        let (p, r) = (el_rect(&laid, "rip-play"), el_rect(&laid, "rip-start"));
        assert!((r.x - p.right() - 14.0).abs() < 0.01, "14 apart: {p:?} {r:?}");
        assert!((p.w - r.w).abs() < 0.01 && p.w > 600.0, "they grow alike to fill the row: {p:?}");
        assert!(el_state(&laid, "rip-play").contains(&("disabled", "true".into())));
        assert!(!laid.hits.iter().any(|(h, _)| *h == p), "no tap");
    }

    #[test]
    fn review_b_the_share_form_is_held_to_640_and_says_read_only_in_bold() {
        let mut s = with_storage(serde_json::json!({ "canAddShares": true, "sources": [] }));
        s.tap(SetTap::ShareOpen);
        s.tap(SetTap::NeedsLogin);
        let laid = laid_of(&s, 2560.0);
        assert!(el_rect(&laid, "share-readonly-hint").w <= 640.0);
        assert!(laid.ops.iter().any(|o| matches!(o, Op::Text { s: t, st, .. } if t == "read-only" && st.weight == 700)));
    }

    #[test]
    fn review_b_hidden_rows_are_plain_sheet_rows() {
        let mut s = opened();
        s.answer(SetTag::Hidden, Ok(serde_json::json!({ "albums": [{ "workId": "h1:h", "title": "Blue", "albumArtist": "Joni" }] })));
        s.tap(SetTap::Fold(FoldId::Hidden));
        let laid = laid_of(&s, 1600.0);
        let row = el_rect(&laid, "hidden-row");
        assert!(row.h >= 84.0 && row.h <= 85.0, "{row:?}");
        let btn = el_rect(&laid, "hidden-restore");
        assert!(btn.h < 30.0, "a plain Chromium button: {btn:?}");
        // the title and the artist at 24 px, full strength, 22 apart
        let words: Vec<(String, f32, f32, f32)> = laid.ops.iter().filter_map(|o| if let Op::Text { s: t, st, at, .. } = o { (t == "Blue" || t == "Joni").then(|| (t.clone(), st.size, st.colour[3], at[0])) } else { None }).collect();
        assert_eq!(words.iter().map(|w| (w.0.as_str(), w.1, w.2)).collect::<Vec<_>>(), vec![("Blue", 24.0, 1.0), ("Joni", 24.0, 1.0)]);
        let blue_w = ui_width("Blue", 24.0);
        assert!((words[1].3 - words[0].3 - blue_w - 22.0).abs() < 0.5, "22 apart: {words:?}");
    }

    #[test]
    fn review_b_a_failed_scan_after_adding_says_nothing() {
        let mut s = with_storage(serde_json::json!({ "canAddShares": true, "sources": [] }));
        s.tap(SetTap::ShareOpen);
        let fx = s.answer(SetTag::ShareAdd { scan: true }, Ok(serde_json::json!({ "mounted": true })));
        assert!(fx.contains(&Effect::Send { tag: Tag::Settings(SetTag::ShareScan), method: "POST", path: "/api/sync/scan".into(), body: None }));
        let fx = s.answer(SetTag::ShareScan, Err(Default::default()));
        assert!(fx.contains(&get(SetTag::Storage, "/api/storage/sources")), "it reloads");
        assert!(!sets(&s).iter().any(|i| matches!(i, SetItem::Para { look: ParaLook::Error, .. })), "and says nothing");
    }

    #[test]
    fn review_b_the_second_address_form_sits_as_the_web_s() {
        let mut s = with_storage(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": "connected", "host": "nas" }] }));
        s.tap(SetTap::SecondOpen(3));
        let form = sets(&s).into_iter().find_map(|i| if let SetItem::Form { testid: "share-second-host", pad, note, .. } = i { Some((pad, note)) } else { None }).unwrap();
        assert_eq!(form, ([0.0, 16.0], None), "no padding above, 16 below");
        s.field(SetField::ShareSecondHost).unwrap().insert("100.1.1.1");
        s.tap(SetTap::SecondSave(3));
        s.answer(SetTag::SecondSave(3), Err(Default::default()));
        let laid = laid_of(&s, 1600.0);
        let save = el_rect(&laid, "share-second-save");
        // the error is beside the buttons, in the form's row
        let err = laid.ops.iter().find_map(|o| if let Op::Text { s: t, at, .. } = o { (t.starts_with("That didn't work")).then_some(*at) } else { None }).unwrap();
        assert!(err[0] > save.right() && err[1] < save.bottom(), "{err:?} {save:?}");
        let reconnect = with_storage(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": "offline", "host": "nas" }] }));
        let mut reconnect = reconnect;
        reconnect.tap(SetTap::Reconnect(3));
        assert!(sets(&reconnect).iter().any(|i| matches!(i, SetItem::Form { testid: "storage-password", pad: [20.0, 20.0], .. })));
    }

    #[test]
    fn review_b_the_share_actions_are_24_across() {
        let mut s = with_storage(serde_json::json!({ "canAddShares": true, "sources": [] }));
        s.tap(SetTap::ShareOpen);
        let a = acts(&s);
        let look = |id: &str| a.iter().find(|x| x.testid == Some(id)).unwrap().look;
        assert_eq!((look("share-test"), look("share-cancel"), look("storage-scan")), (kit::ActLook::Share, kit::ActLook::Share, kit::ActLook::Share));
        let laid = laid_of(&s, 1600.0);
        let add = el_rect(&laid, "share-save");
        assert!((add.w - (ui_width("Add", 18.0) + 48.0 + 2.0)).abs() < 0.01, "{add:?}");
        assert!((el_rect(&laid, "share-test").w - (ui_width("Test", 18.0) + 48.0 + 2.0)).abs() < 0.01);
    }

    #[test]
    fn review_b_a_reconnecting_dot_pulses() {
        let s = with_storage(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": "reconnecting", "host": "nas" }] }));
        let laid = laid_of(&s, 1600.0);
        assert!(laid.ops.iter().any(|o| matches!(o, Op::Pulse { .. })));
        assert!((kit::pulse_alpha(0.0) - 0.25).abs() < 1e-4 && (kit::pulse_alpha(0.8) - 1.0).abs() < 1e-4 && (kit::pulse_alpha(1.6) - 0.25).abs() < 1e-4);
        assert!(kit::pulse_alpha(0.4) > 0.25 && kit::pulse_alpha(0.4) < 1.0);
        let calm = with_storage(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": "degraded", "host": "nas" }] }));
        assert!(!laid_of(&calm, 1600.0).ops.iter().any(|o| matches!(o, Op::Pulse { .. })));
    }

    #[test]
    fn review_b_folding_storage_drops_the_second_address_draft() {
        let mut s = with_storage(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": "connected", "host": "nas" }] }));
        s.tap(SetTap::SecondOpen(3));
        s.field(SetField::ShareSecondHost).unwrap().insert("100.1.1.1");
        s.tap(SetTap::Fold(FoldId::Storage));
        s.tap(SetTap::Fold(FoldId::Storage));
        assert!(s.field(SetField::ShareSecondHost).is_none(), "the form went with the fold");
        assert!(acts(&s).iter().any(|a| a.testid == Some("share-second-add")));
    }

    #[test]
    fn review_b_the_check_boxes_are_chromium_s_dark_ones() {
        let mut s = with_storage(serde_json::json!({ "canAddShares": true, "sources": [] }));
        s.tap(SetTap::ShareOpen);
        let laid = laid_of(&s, 1600.0);
        let on = el_rect(&laid, "share-scan-after");
        let off = el_rect(&laid, "share-needs-login");
        let fill = |r: crate::geom::Rect| laid.ops.iter().find_map(|o| if let Op::Fill { r: fr, colour, .. } = o { (*fr == r).then_some(*colour) } else { None }).unwrap();
        let hex = |c: [f32; 4]| ((c[0] * 255.0).round() as u32) << 16 | ((c[1] * 255.0).round() as u32) << 8 | (c[2] * 255.0).round() as u32;
        assert_eq!(hex(fill(on)), 0x99c8ff, "checked: Chromium's dark-scheme blue");
        assert_eq!(hex(fill(off)), 0x3b3b3b);
        let input = laid.fields[0].1;
        assert!((on.x - input.x - 4.0).abs() < 0.01, "the UA's 4 px margin on the left");
    }

    #[test]
    fn review_b_folding_cover_artwork_closes_still_to_find_and_its_editor() {
        let mut s = opened();
        s.answer(SetTag::ArtStatus, Ok(serde_json::json!({ "running": false, "library": { "below900": 1, "measured": 2, "below600": 0 } })));
        s.answer(SetTag::ArtPending, Ok(serde_json::json!({ "albums": [{ "workId": "w1", "title": "T", "lookup": { "artist": "A", "title": "T" } }] })));
        s.tap(SetTap::Fold(FoldId::Art));
        s.tap(SetTap::StillToggle);
        s.tap(SetTap::LookupEdit("w1".into()));
        assert!(s.field(SetField::LookupArtist).is_some());
        s.tap(SetTap::Fold(FoldId::Art));
        s.tap(SetTap::Fold(FoldId::Art));
        assert!(s.field(SetField::LookupArtist).is_none(), "the editor went with the fold");
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Fold { testid: "art-pending", open: false, .. })), "Still to find closed again");
    }

    fn merges_of(titles: &[&str]) -> serde_json::Value {
        serde_json::json!({ "proposals": titles.iter().map(|t| serde_json::json!({ "title": t, "fragmentCount": 2, "distinctCovers": 1, "sample": [], "suggestedArtist": "A", "artistChoices": ["A", "B"] })).collect::<Vec<_>>() })
    }

    #[test]
    fn review_b_merges_forget_their_open_row_with_the_fold_and_a_gone_proposal_s_picker_closes() {
        let mut s = opened();
        s.answer(SetTag::Merges(1), Ok(merges_of(&["Greatest", "Live"])));
        s.tap(SetTap::MergeInspect("Greatest".into()));
        s.tap(SetTap::Fold(FoldId::LibraryCheck));
        s.tap(SetTap::Fold(FoldId::LibraryCheck));
        // the check fold's own first read lands (its "Loading…" is not a merge's)
        if let Some(c) = &mut s.check {
            c.poll(0.0);
            c.poll_at = None;
        }
        s.answer(SetTag::Check(2), Ok(serde_json::json!({ "checkedAt": null, "fixing": null, "findings": [], "fixed": [] })));
        assert!(!sets(&s).iter().any(|i| matches!(i, SetItem::Piece { .. }) || matches!(i, SetItem::Para { text, .. } if text == "Loading…")), "reopened: nothing open, as the web remounts");
        s.tap(SetTap::PickOpen(PickerId::MergeArtist("Greatest".into())));
        assert!(s.picker().is_some());
        s.answer(SetTag::Merges(1), Ok(merges_of(&["Live"])));
        assert!(s.picker().is_none(), "its proposal went");
    }

    #[test]
    fn review_b_a_long_title_wraps_short_of_the_score_and_a_merge_row_wraps_its_buttons() {
        let long = "A very long album title that goes on and on and on and on and on and on and on and on and on and on and further on and on beyond the edge of the row";
        let s = with_storage(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 1, "kind": "local", "label": long, "state": "connected" }] }));
        let laid = laid_of(&s, 1200.0);
        let score = el_rect(&laid, "storage-state");
        let lines: Vec<(f32, f32)> = laid.ops.iter().filter_map(|o| if let Op::Text { s: t, st, at, .. } = o { (st.size == 19.0 && t.len() > 2 && long.contains(t.as_str())).then(|| (at[0] + crate::ui::width(&mut crate::text::Text::new(1.0), t, st), at[1])) } else { None }).collect();
        assert!(lines.len() > 1, "it wraps: {lines:?}");
        assert!(lines.iter().all(|(right, _)| *right <= score.x - 18.0 + 0.5), "short of the score: {lines:?} {score:?}");
        let mut s = opened();
        s.answer(SetTag::Merges(1), Ok(merges_of(&[long])));
        let laid = laid_of(&s, 1200.0);
        let confirm = el_rect(&laid, "merge-confirm");
        let row = el_rect(&laid, "merge-proposal");
        assert!(confirm.y > row.y + 19.0, "the buttons on a line of their own: {confirm:?} {row:?}");
    }

    #[test]
    fn review_b_the_marble_swatch_s_label_is_11_px() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Shelf));
        let laid = laid_of(&s, 2560.0);
        let sizes: Vec<f32> = laid.ops.iter().filter_map(|o| if let Op::VText { st, .. } = o { Some(st.size) } else { None }).collect();
        assert_eq!(sizes.iter().filter(|z| **z == 11.0).count(), 1, "{sizes:?}");
    }

    #[test]
    fn review_b_a_wheel_scroll_keeps_the_slider_s_keys() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Spines));
        s.tap(SetTap::UpdateNow);
        s.wheel();
        assert_eq!(s.armed(), None, "an armed button stands down");
        s.tap(SetTap::SlideAt { x0: 0.0, w: 100.0, slider: Slider::SpineWidth });
        s.wheel();
        assert!(!s.slider_key("ArrowRight", 0.0).is_empty(), "the slider still takes the keys");
    }

    fn health_now() -> serde_json::Value {
        serde_json::json!({ "temperatureC": 48.0, "throttling": null, "underVoltage": false, "uptimeS": 3600, "links": [], "disks": [{ "path": "/", "label": "SD card", "totalBytes": 1e10, "usedBytes": 4e9 }], "poeCurrentMa": null })
    }

    fn history(network: bool) -> serde_json::Value {
        let sample = |i: u64| {
            let mut s = serde_json::json!({ "atMs": 1_000_000.0 + i as f64 * 30_000.0, "cpuBusy": 0.1, "memUsedBytes": 1e9, "memTotalBytes": 8e9, "temperatureC": 48.0, "uptimeS": 100, "disks": [{ "path": "/", "label": "SD card", "totalBytes": 1e10, "usedBytes": 4e9 }] });
            if network {
                s["network"] = serde_json::json!([{ "name": "eth0", "rxBytesPerS": 1000.0, "txBytesPerS": 10.0 }]);
            }
            s
        };
        serde_json::json!({ "samples": (0..10).map(sample).collect::<Vec<_>>(), "reboots": [], "hours": 6 })
    }

    fn health_pip(s: &Settings) -> Option<[f32; 4]> {
        sets(s).into_iter().find_map(|i| if let SetItem::Fold { testid: "system-health", pip, .. } = i { Some(pip) } else { None }).flatten()
    }

    fn charts(s: &Settings) -> Vec<String> {
        sets(s).into_iter().filter_map(|i| if let SetItem::Chart(c) = i { Some(c.title().to_string()) } else { None }).collect()
    }

    #[test]
    fn the_health_pip_shows_only_after_loading() {
        let mut s = opened();
        assert_eq!(health_pip(&s), None);
        let fx = s.tap(SetTap::Fold(FoldId::Health));
        assert_eq!(fx, vec![get(SetTag::HealthNow(1), "/api/system"), get(SetTag::HealthHistory(1), "/api/system/history?hours=6")], "both, at once, 6 h first");
        assert_eq!(health_pip(&s), None, "nothing until it has loaded");
        s.answer(SetTag::HealthNow(1), Ok(health_now()));
        s.answer(SetTag::HealthHistory(1), Ok(history(false)));
        assert!(health_pip(&s).is_some());
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, testid: Some("health-verdict"), .. } if text == "No overheating or power problems")));
        // every 15 s while open; closed, it stops but keeps what it read (the web's state outlives the body)
        assert_eq!(s.next_poll(), Some(15_000.0));
        s.tap(SetTap::Fold(FoldId::Health));
        assert_eq!(s.next_poll(), None);
        assert!(health_pip(&s).is_some());
    }

    #[test]
    fn changing_the_window_refetches_at_once() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Health));
        s.now = 5000.0;
        let fx = s.tap(SetTap::Window(24));
        assert_eq!(fx, vec![get(SetTag::HealthNow(2), "/api/system"), get(SetTag::HealthHistory(2), "/api/system/history?hours=24")]);
        assert_eq!(s.next_poll(), Some(20_000.0), "the 15 s start again");
        // a late answer for the old window is not taken
        s.answer(SetTag::HealthNow(1), Ok(health_now()));
        s.answer(SetTag::HealthHistory(1), Ok(history(false)));
        assert_eq!(health_pip(&s), None);
        // one of a pair failing says so, and keeps what was there
        s.answer(SetTag::HealthNow(2), Ok(health_now()));
        s.answer(SetTag::HealthHistory(2), Err(Default::default()));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "Could not read the machine just now.")));
        let pressed: Vec<(String, bool)> = sets(&s).into_iter().filter_map(|i| if let SetItem::Windows(b) = i { Some(b) } else { None }).flatten().map(|a| (a.label, a.look == kit::ActLook::WindowOn)).collect();
        assert_eq!(pressed, vec![("1h".into(), false), ("6h".into(), false), ("24h".into(), true), ("7d".into(), false)]);
    }

    #[test]
    fn the_network_chart_shows_only_with_network_data() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Health));
        s.answer(SetTag::HealthNow(1), Ok(health_now()));
        s.answer(SetTag::HealthHistory(1), Ok(history(false)));
        assert_eq!(charts(&s), vec!["Temperature", "CPU", "Memory used", "SD card disk"]);
        s.poll(15_000.0);
        s.answer(SetTag::HealthNow(2), Ok(health_now()));
        s.answer(SetTag::HealthHistory(2), Ok(history(true)));
        assert_eq!(charts(&s), vec!["Temperature", "CPU", "Memory used", "Network", "SD card disk"]);
        // no samples: the empty line instead of the charts
        s.poll(30_000.0);
        s.answer(SetTag::HealthNow(3), Ok(health_now()));
        s.answer(SetTag::HealthHistory(3), Ok(serde_json::json!({ "samples": [], "reboots": [], "hours": 6 })));
        assert!(charts(&s).is_empty());
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "No history for this window yet — the wall records a reading every 30 seconds.")));
    }

    #[test]
    fn a_scrub_moves_the_chart_s_finger_and_lifting_clears_it() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Health));
        s.answer(SetTag::HealthNow(1), Ok(health_now()));
        s.answer(SetTag::HealthHistory(1), Ok(history(false)));
        s.tap(SetTap::Scrub { chart: "trend-cpu", frac: Some(0.5) });
        let hover = |s: &Settings, t: &str| sets(s).into_iter().find_map(|i| if let SetItem::Chart(c) = i { (c.testid() == t).then_some(c.hover) } else { None }).flatten();
        assert_eq!(hover(&s, "trend-cpu"), Some(0.5));
        assert_eq!(hover(&s, "trend-temperature"), None, "only its own chart");
        s.tap(SetTap::Scrub { chart: "trend-cpu", frac: None });
        assert_eq!(hover(&s, "trend-cpu"), None);
    }

    #[test]
    fn review_c_a_scrub_does_not_rebuild_the_charts() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Health));
        s.answer(SetTag::HealthNow(1), Ok(health_now()));
        s.answer(SetTag::HealthHistory(1), Ok(history(true)));
        let data = |s: &Settings| sets(s).into_iter().filter_map(|i| if let SetItem::Chart(c) = i { Some(c.data.0.clone()) } else { None }).collect::<Vec<_>>();
        let before = data(&s);
        s.tap(SetTap::Scrub { chart: "trend-cpu", frac: Some(0.3) });
        let after = data(&s);
        assert!(before.iter().zip(&after).all(|(a, b)| std::sync::Arc::ptr_eq(a, b)), "the same charts, the finger alone moved");
    }

    #[test]
    fn review_c_row_looks_follow_the_web() {
        // a disabled row button keeps its colours (no .relink-row :disabled rule); .share-actions fade
        let mut s = opened();
        s.answer(SetTag::Merges(1), Ok(merges_of(&["Greatest"])));
        s.tap(SetTap::MergeDismiss("Greatest".into()));
        let laid = laid_of(&s, 1600.0);
        let confirm = el_rect(&laid, "merge-confirm");
        let fill = laid.ops.iter().find_map(|o| if let Op::Border { r, colour, .. } = o { (*r == confirm).then_some(*colour) } else { None }).unwrap();
        assert_eq!(fill[3], 1.0, "the accent border at full strength while busy");
        // a merge row that holds a picker: its first line no taller than its buttons
        let row = el_rect(&laid, "merge-proposal");
        assert!((confirm.y - row.y).abs() < 0.5, "{confirm:?} {row:?}");
    }

    #[test]
    fn review_c_the_share_form_box_is_640_and_a_row_card_is_its_words_plus_46() {
        let mut s = with_storage(serde_json::json!({ "canAddShares": true, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": "connected", "host": "192.168.1.200", "hostAlt": "nas.example.ts.net.very.long.host.name" }] }));
        s.tap(SetTap::ShareOpen);
        let laid = laid_of(&s, 2560.0);
        assert!(el_rect(&laid, "share-form").w <= 640.0);
        let card = el_rect(&laid, "share-use-second");
        let desc = ui_width("nas.example.ts.net.very.long.host.name", 16.0);
        assert!((card.w - (desc + 46.0)).abs() < 0.5, "{} vs {}", card.w, desc + 46.0);
    }

    #[test]
    fn review_c_a_form_s_note_wraps_on_a_narrow_page() {
        let mut s = with_storage(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 3, "kind": "smb", "label": "NAS", "state": "connected", "host": "nas" }] }));
        s.tap(SetTap::SecondOpen(3));
        s.field(SetField::ShareSecondHost).unwrap().insert("1.2.3.4");
        s.tap(SetTap::SecondSave(3));
        s.answer(SetTag::SecondSave(3), Err(Default::default()));
        let laid = laid_of(&s, 700.0);
        let input = laid.fields.iter().find(|f| f.0 == crate::panels::FieldId::Settings(SetField::ShareSecondHost)).unwrap().1;
        assert!(input.w >= 200.0, "the field keeps its size: {input:?}");
        let right = laid.ops.iter().filter_map(|o| if let Op::Text { s: t, st, at, .. } = o { (st.size == 17.0).then(|| at[0] + ui_width(t, 17.0)) } else { None }).fold(0.0, f32::max);
        assert!(right <= 700.0 - 56.0 + 0.5, "the note wraps inside the page: {right}");
    }

    #[test]
    fn review_c_a_press_elsewhere_redraws_a_disarmed_forget() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Bluetooth));
        s.poll(0.0);
        s.answer(SetTag::Bt, Ok(serde_json::json!({ "available": true, "devices": [{ "address": "A", "name": "Echo", "paired": true, "connected": false }] })));
        s.tap(SetTap::BtForget("A".into()));
        assert!(s.touch(None), "the change is reported, so the page is drawn again");
        assert!(!s.touch(None), "and nothing more to change");
    }

    #[test]
    fn review_c_an_old_repair_answer_does_not_land_on_a_new_run() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Repair));
        let fx = s.tap(SetTap::Repair);
        let Effect::Send { tag: Tag::Settings(old), .. } = fx[0].clone() else { panic!() };
        s.tap(SetTap::Fold(FoldId::Repair));
        s.tap(SetTap::Fold(FoldId::Repair));
        s.tap(SetTap::Repair);
        s.answer(old, Ok(serde_json::json!({ "recovered": 1 })));
        let btn = sets(&s).into_iter().find_map(|i| if let SetItem::Button { testid: "repair-run", disabled, .. } = i { Some(disabled) } else { None }).unwrap();
        assert!(btn, "the new run still waits");
        assert!(s.tap(SetTap::Repair).is_empty(), "no third request");
    }

    #[test]
    fn final_review_the_thumb_follows_the_finger_through_a_refresh() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Spines));
        s.tap(SetTap::SlideAt { x0: 0.0, w: 100.0, slider: Slider::SpineWidth });
        s.tap(SetTap::Slide { frac: 1.0, end: false, now: 0.0 });
        let held = s.dragged;
        assert!(held.is_some());
        // a refresh lands with an older width while the finger is still down
        let mut sh = shelf();
        sh.spine_width = "50".into();
        s.shelf_changed(&sh, Vec::new());
        assert_eq!(s.dragged, held, "the thumb stays under the finger");
        s.tap(SetTap::Slide { frac: 1.0, end: true, now: 500.0 });
        let mut sh2 = shelf();
        sh2.spine_width = "84".into();
        s.shelf_changed(&sh2, Vec::new());
        assert_eq!(s.dragged, None, "lifted: the setting leads again");
    }

    #[test]
    fn final_review_held_arrow_keys_save_at_most_every_150_ms_and_the_last_on_release() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Spines));
        s.tap(SetTap::SlideAt { x0: 0.0, w: 100.0, slider: Slider::SpineWidth });
        s.tap(SetTap::Slide { frac: 0.5, end: true, now: 0.0 });
        let sent: usize = (0..10).map(|i| s.slider_key("ArrowRight", 1000.0 + i as f64 * 33.0).len()).sum();
        assert!(sent <= 3, "auto-repeat at 30 a second is throttled: {sent} PUTs");
        let last = s.slider_key_up(1400.0);
        assert_eq!(last.len(), 1, "the key's release sends the last value");
    }

    #[test]
    fn final_review_a_poll_waits_for_its_last_read() {
        let (mut s, _) = Settings::open();
        s.shelf_changed(&shelf(), Vec::new());
        let reads = |fx: &[Effect], path: &str| fx.iter().filter(|e| matches!(e, Effect::Get { path: p, .. } if p == path)).count();
        let fx = s.poll(0.0);
        assert_eq!((reads(&fx, "/api/storage/sources"), reads(&fx, "/api/art/upgrade")), (1, 1));
        // no answers yet: the next polls ask nothing again
        let fx = s.poll(10_000.0);
        assert_eq!((reads(&fx, "/api/storage/sources"), reads(&fx, "/api/art/upgrade")), (0, 0), "a hung server is not asked again and again");
        s.answer(SetTag::Storage, Ok(serde_json::json!({ "canAddShares": false, "sources": [] })));
        s.answer(SetTag::ArtStatus, Ok(serde_json::json!({ "running": false, "library": {} })));
        let fx = s.poll(20_000.0);
        assert_eq!((reads(&fx, "/api/storage/sources"), reads(&fx, "/api/art/upgrade")), (1, 1), "answered: asked again");
        // Bluetooth too
        s.tap(SetTap::Fold(FoldId::Bluetooth));
        assert_eq!(reads(&s.poll(30_000.0), "/api/bluetooth"), 1);
        assert_eq!(reads(&s.poll(40_000.0), "/api/bluetooth"), 0);
    }

    #[test]
    fn side_by_side_a_share_row_holds_its_addresses_under_one_hairline() {
        let s = with_storage(serde_json::json!({ "canAddShares": false, "sources": [{ "id": 3, "kind": "smb", "label": "Nas", "state": "connected", "host": "192.168.1.200", "hostAlt": "100.90.1.2" }] }));
        let laid = laid_of(&s, 2560.0);
        let row = el_rect(&laid, "storage-source");
        let card = el_rect(&laid, "share-use-first");
        let state = el_rect(&laid, "storage-state");
        // the web: the row's first line only as tall as its words, the cards 18 under it
        assert!(row.h > 150.0, "the row holds the cards: {row:?}");
        assert!((card.y - (state.y + state.h) - 18.0).abs() < 4.0, "{state:?} {card:?}");
        let hairlines: Vec<f32> = laid.ops.iter().filter_map(|o| if let Op::Fill { r, colour, .. } = o { (r.h == 1.0 && r.w > 1000.0 && *colour == crate::ui::LINE).then_some(r.y) } else { None }).collect();
        assert!(hairlines.iter().all(|y| *y > card.bottom()), "no hairline between the name and its cards: {hairlines:?}");
    }

    #[test]
    fn logs_load_on_open_and_refresh_only() {
        let mut s = opened();
        let logs = || get(SetTag::Logs, "/api/logs");
        assert_eq!(s.tap(SetTap::Fold(FoldId::Logs)), vec![logs()]);
        s.answer(SetTag::Logs, Ok(serde_json::json!({ "entries": [{ "at": "2026-10-20T13:05:33Z", "level": "error", "message": "boom\nat x" }, { "at": "x", "level": "warn", "message": "hm" }] })));
        assert_eq!(s.next_poll(), None, "no polling");
        assert_eq!(s.tap(SetTap::LogsRefresh), vec![logs()]);
        let pip = sets(&s).into_iter().find_map(|i| if let SetItem::Fold { testid: "logs", pip, .. } = i { Some(pip) } else { None }).flatten();
        assert!(pip.is_some(), "an error held: the red pip");
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::LogsHead { note, .. } if note == "2 recent lines")));
        assert_eq!(sets(&s).iter().filter(|i| matches!(i, SetItem::LogRow { .. })).count(), 2);
        s.tap(SetTap::Fold(FoldId::Logs));
        assert_eq!(s.tap(SetTap::Fold(FoldId::Logs)), vec![logs()], "each open reads it again");
        s.answer(SetTag::Logs, Ok(serde_json::json!({ "entries": [] })));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, testid: Some("logs-empty"), .. } if text == "Nothing logged — no warnings or errors.")));
        s.answer(SetTag::Logs, Err(Default::default()));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "Could not read the log just now.")));
    }

    #[test]
    fn repair_waits_says_what_it_found_and_forgets_it_with_the_fold() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Repair));
        assert_eq!(s.tap(SetTap::Repair), vec![Effect::Send { tag: Tag::Settings(SetTag::Repair(1)), method: "POST", path: "/api/catalog/repair".into(), body: None }]);
        let btn = |s: &Settings| sets(s).into_iter().find_map(|i| if let SetItem::Button { testid: "repair-run", label, disabled, .. } = i { Some((label, disabled)) } else { None }).unwrap();
        assert_eq!(btn(&s), ("Repairing…".into(), true));
        s.answer(SetTag::Repair(1), Ok(serde_json::json!({ "recovered": 2, "stillMissing": 0, "waitedForScan": true, "scanStalled": false })));
        assert_eq!(btn(&s), ("Repair library".into(), false));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, testid: Some("repair-result"), .. } if text == "Recovered 2 albums.")));
        s.tap(SetTap::Fold(FoldId::Repair));
        s.tap(SetTap::Fold(FoldId::Repair));
        assert!(!sets(&s).iter().any(|i| matches!(i, SetItem::Para { testid: Some("repair-result"), .. })), "lost with the fold, as the web");
        s.tap(SetTap::Repair);
        s.answer(SetTag::Repair(2), Err(Default::default()));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "Repair could not run just now. Try again in a moment.")));
    }

    fn ui_width(t: &str, size: f32) -> f32 {
        crate::ui::width(&mut crate::text::Text::new(1.0), t, &crate::ui::style(size, 400, crate::ui::FG))
    }

    fn acts(s: &Settings) -> Vec<kit::Act> {
        sets(s).into_iter().flat_map(|i| match i {
            SetItem::Acts { btns, .. } | SetItem::Line { btns, .. } | SetItem::Form { btns, .. } => btns,
            _ => Vec::new(),
        }).collect()
    }

    #[test]
    fn reconnect_shows_only_for_an_unconnected_smb_source() {
        let s = with_storage(serde_json::json!({ "canAddShares": false, "sources": [
            { "id": 1, "kind": "local", "label": "Disk", "state": "offline" },
            { "id": 2, "kind": "smb", "label": "NAS", "state": "connected", "host": "nas" },
            { "id": 3, "kind": "smb", "label": "Old", "state": "offline", "host": "old" }
        ] }));
        let r: Vec<String> = acts(&s).into_iter().filter(|a| a.testid == Some("storage-reconnect")).map(|a| a.key).collect();
        assert_eq!(r, ["3"]);
        let mut s = s;
        assert_eq!(s.tap(SetTap::Reconnect(3)), vec![Effect::Focus(crate::panels::FieldId::Settings(SetField::StoragePassword))]);
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Form { testid: "storage-password", .. })));
        s.field(SetField::StoragePassword).unwrap().insert("pw");
        assert_eq!(s.tap(SetTap::ReconnectGo(3)), vec![Effect::Send { tag: Tag::Settings(SetTag::Reconnect), method: "POST", path: "/api/storage/sources/3/reconnect".into(), body: Some(serde_json::json!({ "password": "pw" })) }]);
        let fx = s.answer(SetTag::Reconnect, Ok(serde_json::json!({ "ok": false })));
        assert!(fx.contains(&get(SetTag::Storage, "/api/storage/sources")), "reloaded");
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, look: ParaLook::Error, .. } if text == "Could not reconnect")));
        assert!(s.fields().iter().all(|f| f.0 != SetField::StoragePassword), "the form goes");
    }

    fn form_open() -> Settings {
        let mut s = with_storage(serde_json::json!({ "canAddShares": true, "sources": [] }));
        s.tap(SetTap::ShareOpen);
        s
    }

    #[test]
    fn add_is_disabled_until_label_host_and_share() {
        let mut s = form_open();
        let add = |s: &Settings| acts(s).into_iter().find(|a| a.testid == Some("share-save")).unwrap();
        assert!(add(&s).disabled);
        s.field(SetField::ShareLabel).unwrap().insert("Music");
        s.field(SetField::ShareHost).unwrap().insert("nas");
        assert!(add(&s).disabled);
        s.field(SetField::ShareShare).unwrap().insert("music");
        assert!(!add(&s).disabled);
        assert!(s.fields().iter().all(|f| f.0 != SetField::SharePassword), "no login fields for a guest share");
        s.tap(SetTap::NeedsLogin);
        assert!(s.fields().iter().any(|f| f.0 == SetField::SharePassword && f.1.password));
    }

    #[test]
    fn cancel_keeps_the_typed_values() {
        let mut s = form_open();
        s.field(SetField::ShareHost).unwrap().insert("nas");
        s.answer(SetTag::ShareTest, Ok(serde_json::json!({ "ok": true })));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, testid: Some("share-tested"), .. } if text == "Reached it.")));
        s.tap(SetTap::ShareCancel);
        s.tap(SetTap::ShareOpen);
        assert_eq!(s.fields().iter().find(|f| f.0 == SetField::ShareHost).unwrap().1.value, "nas");
        assert!(!sets(&s).iter().any(|i| matches!(i, SetItem::Para { testid: Some("share-tested"), .. })), "the result went");
        // a test refused by the server's own fault says so
        s.answer(SetTag::ShareTest, Err(Refusal { status: Some(502), reason: None }));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "Shelf could not ask its mount service. This is a fault here, not with the share.")));
        s.edited(SetField::ShareHost);
        assert!(!sets(&s).iter().any(|i| matches!(i, SetItem::Para { testid: Some("share-tested"), .. })), "an edit clears it");
    }

    #[test]
    fn a_mounted_share_with_scan_after_asks_a_scan() {
        let mut s = form_open();
        let fx = s.answer(SetTag::ShareAdd { scan: true }, Ok(serde_json::json!({ "id": 9, "mounted": true })));
        assert_eq!(fx[0], Effect::Send { tag: Tag::Settings(SetTag::ShareScan), method: "POST", path: "/api/sync/scan".into(), body: None });
        assert!(!sets(&s).iter().any(|i| matches!(i, SetItem::Input { .. })), "the form closed");
        let mut s = form_open();
        let fx = s.answer(SetTag::ShareAdd { scan: true }, Ok(serde_json::json!({ "id": 9, "mounted": false, "error": "no route" })));
        assert!(!fx.iter().any(|e| matches!(e, Effect::Send { path, .. } if path == "/api/sync/scan")), "not mounted: no scan");
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, look: ParaLook::Error, .. } if text == "no route")));
        let mut s = form_open();
        assert_eq!(s.tap(SetTap::ScanAfter), Vec::new());
        assert!(matches!(s.tap(SetTap::ShareAdd)[0], Effect::Send { tag: Tag::Settings(SetTag::ShareAdd { scan: false }), .. }));
    }

    #[test]
    fn the_ripping_fold_hides_without_a_drive() {
        let mut s = opened();
        let shows = |s: &Settings| sets(s).iter().any(|i| matches!(i, SetItem::Fold { testid: "fold-ripping", .. }));
        assert!(!shows(&s));
        s.answer(SetTag::Rip, Ok(serde_json::json!({ "drive": false, "disc": null })));
        assert!(!shows(&s));
        s.answer(SetTag::Rip, Ok(serde_json::json!({ "drive": true, "disc": "none" })));
        assert!(shows(&s) && s.is_open(FoldId::Ripping));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { testid: Some("rip-empty"), .. })));
        s.answer(SetTag::Rip, Ok(serde_json::json!({ "drive": true, "disc": "ready" })));
        let c = all_cards(&s);
        assert!(c.iter().any(|c| c.testid == "rip-play") && c.iter().any(|c| c.testid == "rip-start"));
        assert!(s.tap(SetTap::Inert).is_empty(), "the cards do nothing yet");
        s.answer(SetTag::Rip, Err(Default::default()));
        assert!(!shows(&s), "a failed read: nothing");
    }

    #[test]
    fn every_poll_failing_shows_each_fold_s_own_words() {
        // Review Focus 3
        let mut s = with_storage(serde_json::json!({ "canAddShares": true, "sources": [] }));
        s.answer(SetTag::Storage, Err(Default::default()));
        s.answer(SetTag::Sync, Err(Default::default()));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, look: ParaLook::Error, .. } if text == "Could not read storage")));
        assert!(acts(&s).iter().any(|a| a.label == "Scan for music" && !a.disabled), "the scan still offered");
        s.tap(SetTap::Rescan);
        s.answer(SetTag::Rescan, Err(Default::default()));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "Could not ask the music index to rescan")));
        s.answer(SetTag::Updates, Err(Default::default()));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Fold { testid: "fold-spines", .. })), "the rest of the page stands");
    }

    #[test]
    fn a_poll_while_typing_keeps_the_field_and_the_scroll() {
        // Review Focus 4: the 5 s poll lands while a share's host is half typed
        let mut s = form_open();
        s.field(SetField::ShareHost).unwrap().insert("nas.lo");
        s.storage.poll_at = Some(0.0);
        let fx = s.poll(5000.0);
        assert!(fx.contains(&get(SetTag::Storage, "/api/storage/sources")));
        s.answer(SetTag::Storage, Ok(serde_json::json!({ "canAddShares": true, "sources": [{ "id": 1, "kind": "smb", "label": "NAS", "state": "connected", "host": "nas" }] })));
        let f = s.fields().into_iter().find(|f| f.0 == SetField::ShareHost).unwrap().1.clone();
        assert_eq!((f.value.as_str(), f.caret), ("nas.lo", 6), "the field as it was");
        assert_eq!(s.storage.poll_at, Some(10000.0), "and every 5 s");
    }

    #[test]
    fn the_second_address_switches_and_says_why_not() {
        let mut s = with_storage(serde_json::json!({ "canAddShares": false, "sources": [
            { "id": 2, "kind": "smb", "label": "NAS", "state": "connected", "host": "192.168.1.5", "hostAlt": "100.90.1.2", "preferAlt": false, "onAlt": false }
        ] }));
        let c = all_cards(&s);
        assert_eq!((c[0].name.as_str(), c[1].name.as_str(), c[0].active), ("Home network", "Tailscale", true));
        assert!(s.tap(SetTap::UseAddress { id: 2, second: false }).is_empty(), "the one in use: nothing");
        assert!(!s.tap(SetTap::UseAddress { id: 2, second: true }).is_empty());
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, testid: Some("share-address-note"), .. } if text == "Switching…")));
        s.answer(SetTag::UseAddress { id: 2, second: true }, Ok(serde_json::json!({ "ok": false, "onAlt": false, "error": "timed out" })));
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Para { text, .. } if text == "Couldn't reach the NAS by Tailscale (timed out). Still using Home network.")));
    }

    #[test]
    fn review_a_the_podcasts_h4_is_chromium_s_plain_h4() {
        let mut s = opened();
        s.shelf_changed(&shelf_with(serde_json::json!({ "podcasts": true })), Vec::new());
        s.tap(SetTap::Fold(FoldId::Podcasts));
        assert!(sets(&s).contains(&SetItem::H4("When an episode ends".into())));
        assert!(!s.items().contains(&Item::H4("When an episode ends".into())), "not the podcast-group heading");
    }

    #[test]
    fn review_a_the_thumb_and_value_snap_to_the_step_the_readout_does_not() {
        // auto at 2560 is 61: Chromium's range sanitises it to 62; the readout says 61
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let items = vec![Item::Set(SetItem::Slider { testid: "spine-width-slider", value: 61.0, readout: "automatic · 61px".into() })];
        let laid = layout(&m, &items, Density::Normal, &mut crate::text::Text::new(1.0), "settings-close");
        let st = laid.ops.iter().find_map(|o| if let Op::El { testid: "spine-width-slider", state, r, .. } = o { Some((state.clone(), *r)) } else { None }).unwrap();
        assert!(st.0.contains(&("value", "62".to_string())), "{:?}", st.0);
        let thumb = laid.ops.iter().find_map(|o| if let Op::Fill { r, radius, .. } = o { (*radius == 11.0).then_some(*r) } else { None }).unwrap();
        let frac = (62.0 - 32.0) / 52.0;
        assert!((thumb.x + 11.0 - (st.1.x + 11.0 + frac * (st.1.w - 22.0))).abs() < 0.01);
        assert_eq!(appearance::snap(61.0), 62.0);
        assert_eq!(appearance::snap(60.0), 60.0);
    }

    #[test]
    fn review_a_an_update_already_running_is_polled() {
        let mut s = opened();
        s.now = 500.0;
        s.answer(SetTag::Updates, Ok(serde_json::json!({ "status": { "state": "running", "at": "", "detail": "" } })));
        assert_eq!(s.next_poll(), Some(3500.0));
    }

    #[test]
    fn review_a_weather_turned_on_with_dev_open_asks_the_place() {
        let mut s = opened();
        s.shelf_changed(&shelf_with(serde_json::json!({ "weather": "off" })), Vec::new());
        assert!(s.tap(SetTap::Fold(FoldId::Rest)).is_empty(), "off: nothing to ask");
        let fx = s.shelf_changed(&shelf_with(serde_json::json!({ "weather": "on" })), Vec::new());
        assert_eq!(fx, vec![get(SetTag::Weather, "/api/weather")]);
        assert!(s.shelf_changed(&shelf_with(serde_json::json!({ "weather": "on" })), Vec::new()).is_empty(), "once");
    }

    #[test]
    fn review_a_the_picker_ignores_the_current_value_and_follows_the_shelf() {
        let mut s = opened();
        s.shelf_changed(&shelf_with(serde_json::json!({ "autoUpdate": "on", "autoUpdateAt": "04:30" })), Vec::new());
        s.tap(SetTap::PickOpen(PickerId::AutoUpdateAt));
        assert!(s.tap(SetTap::Pick { id: PickerId::AutoUpdateAt, value: "04:30".into() }).is_empty(), "the same value: no change");
        s.tap(SetTap::PickOpen(PickerId::AutoUpdateAt));
        s.shelf_changed(&shelf_with(serde_json::json!({ "autoUpdate": "on", "autoUpdateAt": "05:00" })), Vec::new());
        assert_eq!(s.picker().unwrap().current, "05:00", "follows a change made elsewhere");
        s.shelf_changed(&shelf_with(serde_json::json!({ "autoUpdate": "off" })), Vec::new());
        assert!(s.picker().is_none(), "its row went: it closes");
    }

    #[test]
    fn review_a_a_confirmed_corner_button_stays_lit() {
        let mut s = opened();
        s.tap(SetTap::Corner(CornerKind::Power));
        assert!(!s.tap(SetTap::Corner(CornerKind::Power)).is_empty());
        assert!(corner_btn(&s, CornerKind::Power).unwrap().armed, "Power off? until the wall goes dark");
        // as the web's ArmedButton (review B): a further tap asks again, a press elsewhere disarms it
        assert!(!s.tap(SetTap::Corner(CornerKind::Power)).is_empty(), "a further tap asks again");
        s.touch(None);
        assert!(!corner_btn(&s, CornerKind::Power).unwrap().armed, "a press elsewhere: its blur");
        assert!(s.tap(SetTap::Corner(CornerKind::Power)).is_empty(), "and it must be armed again");
    }

    #[test]
    fn review_a_automatic_flushes_at_the_tap_s_time() {
        let mut s = opened();
        s.now = 10_000.0;
        s.tap(SetTap::Card { setting: "spine_width", value: "auto".into() });
        assert!(s.tap(SetTap::Slide { frac: 0.5, end: false, now: 10_050.0 }).is_empty(), "within 150 ms of the save: held");
    }

    #[test]
    fn review_a_a_pending_save_is_sent_when_settings_closes() {
        let mut s = opened();
        s.tap(SetTap::Slide { frac: 0.0, end: false, now: 0.0 });
        s.tap(SetTap::Slide { frac: 1.0, end: false, now: 10.0 });
        assert_eq!(s.flush_pending(), vec![put_setting("spine_width", "84")]);
        assert!(s.flush_pending().is_empty());
    }

    #[test]
    fn review_a_the_slider_steps_by_key_once_pressed() {
        let mut s = opened();
        s.screen_w = 1920.0;
        s.tap(SetTap::Fold(FoldId::Spines));
        s.tap(SetTap::Slide { frac: 0.27, end: true, now: 0.0 });
        assert_eq!(s.slider_key("ArrowRight", 1000.0), vec![put_setting("spine_width", "48")]);
        assert_eq!(s.slider_key("ArrowLeft", 2000.0), vec![put_setting("spine_width", "46")]);
        assert_eq!(s.slider_key("End", 3000.0), vec![put_setting("spine_width", "84")]);
        assert_eq!(s.slider_key("Home", 4000.0), vec![put_setting("spine_width", "32")]);
        s.tap(SetTap::Fold(FoldId::Search));
        assert!(s.slider_key("ArrowRight", 5000.0).is_empty(), "another tap took the focus");
    }

    #[test]
    fn review_a_updates_has_its_section() {
        let mut s = opened();
        s.tap(SetTap::Fold(FoldId::Updates));
        assert!(s.items().iter().any(|i| matches!(i, Item::Begin { testid: "updates", .. })));
    }

    #[test]
    fn review_a_pickers_carry_their_value_and_widest_option() {
        let mut s = opened();
        s.shelf_changed(&shelf_with(serde_json::json!({ "nightFrom": "22" })), Vec::new());
        s.tap(SetTap::Fold(FoldId::ScreenOff));
        let p = sets(&s).into_iter().filter_map(|i| if let SetItem::Row { ctls, .. } = i { Some(ctls) } else { None }).flatten().find_map(|c| if let Ctl::Picker { testid: Some("dev-night-from"), value, widest, .. } = c { Some((value, widest)) } else { None }).unwrap();
        assert_eq!(p.0, "22");
        assert_eq!(p.1.len(), 24, "every option's label, for the widest");
    }

    #[test]
    fn the_corner_holds_restart_and_power_left_of_the_close() {
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let laid = layout(&m, &opened().items(), Density::Normal, &mut crate::text::Text::new(1.0), "settings-close");
        let r = |id: &str| laid.ops.iter().find_map(|o| if let Op::El { testid, r, .. } = o { (*testid == id).then_some(*r) } else { None }).unwrap();
        let (restart, power, close) = (r("settings-restart"), r("settings-power"), r("settings-close"));
        assert_eq!((power.w, power.h), (58.0, 58.0));
        assert_eq!(close.x - power.right(), 12.0);
        assert_eq!(power.x - restart.right(), 12.0);
        assert_eq!(restart.y, close.y);
    }

    #[test]
    fn about_shelf_ends_maintenance_and_opens_to_the_repo_and_coffee_qr_codes() {
        let mut s = opened();
        assert_eq!(FoldId::ALL.last(), Some(&FoldId::About), "the last fold, in Maintenance");
        assert_eq!(FoldId::About.testid(), "fold-about");
        assert_eq!(FoldId::About.title(), "About Shelf");
        let qrs = |s: &Settings| sets(s).into_iter().filter_map(|i| if let SetItem::Qr { url, size } = i { Some((url, size)) } else { None }).collect::<Vec<_>>();
        assert!(sets(&s).iter().any(|i| matches!(i, SetItem::Fold { testid: "fold-about", open: false, .. })), "shown, closed");
        assert!(qrs(&s).is_empty());
        s.tap(SetTap::Fold(FoldId::About));
        assert_eq!(qrs(&s), vec![("https://github.com/jbull79/shelf-music-wall".to_string(), 220.0), ("https://buymeacoffee.com/joewbull".to_string(), 220.0)]);
        let paras: Vec<(String, Option<&str>)> = sets(&s).into_iter().filter_map(|i| if let SetItem::Para { text, testid, .. } = i { Some((text, testid)) } else { None }).collect();
        assert!(paras.contains(&("github.com/jbull79/shelf-music-wall".into(), Some("about-repo-url"))));
        assert!(paras.contains(&("buymeacoffee.com/joewbull".into(), Some("about-coffee-url"))));
        s.tap(SetTap::Fold(FoldId::About));
        assert!(qrs(&s).is_empty(), "a second tap closes it");
    }
}
