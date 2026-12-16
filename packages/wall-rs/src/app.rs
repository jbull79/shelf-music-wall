//! The wall's loop: window and touch in, the shelf drawn out, only when something changed.
//!
//! Threads: the window and GPU here; the socket (server/ws.rs), the first shelf fetch and the
//! picture workers (art.rs) on their own, each handing results back through the event loop's proxy.

use crate::art::{Budget, Done, Fetch, Make, Pictures};
use crate::automation::{self, element_json, Command, Request};
use crate::config::Config;
use crate::field::Field;
use crate::geom::{metrics, Metrics};
use crate::keyboard::{KeyKind, KeyOut, Keyboard};
use crate::gpu::{FrameError, Gpu};
use crate::input::{Filter, Gesture, Phase, Pointer, Recognizer, Source};
use crate::data::{self, WallData};
use crate::overlays::ambient::{self, Ambient};
use crate::scene::{Element, Scene, Tex};
use crate::server::http::{until_up, Http};
use crate::server::model::{PlayerState, TopPlayed};
use crate::server::ws::{rss_mb, Beat, Ws, WsEvent};
use crate::shelf::{Frame, PlayingRef, WallView};
use crate::text::{Rotate, Style, Text};
use crate::wall::Wall;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use winit::application::ApplicationHandler;
use winit::dpi::LogicalSize;
use winit::event::{ElementState, MouseButton, MouseScrollDelta, StartCause, TouchPhase, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop, EventLoopProxy};
use winit::window::{Fullscreen, Window, WindowId};

/// Pictures fetched and decoded at once. Measured on the Pi 4 (2026-10-17, --bench, the whole
/// stage 1 wall): 1 / 2 / 3 / 4 at once gave rail jumps of 2 / 4-11 / 5-7 / 6-10 % slow frames and
/// loads of 1 / 3-6 / 3-4 / 4-10 %, with the first screen in 1.28 / 1.25 / 1.33 / 1.35 s. More
/// decoders only take memory bandwidth from the GPU: what paces the pictures is the per-frame upload
/// budget. (Stage 0, with far cheaper frames, chose 4 from 3 / 4 / 6.)
pub const PICTURES_IN_FLIGHT: usize = 1;
/// Pictures uploaded to the GPU in one frame, never a pile at once (the spike's budget).
const UPLOADS_PER_FRAME: usize = 4;

/// The time a frame may spend putting pictures on the GPU (the Pi 4 takes ~2 ms each).
const UPLOAD_BUDGET: Duration = Duration::from_millis(4);

/// Whether another picture goes up this frame, `done` already up and `spent` on them.
pub fn keep_uploading(done: usize, cap: usize, spent: Duration) -> bool {
    done < cap && (done == 0 || spent < UPLOAD_BUDGET)
}

/// How many baked titles go up this frame after `pictures` spine pictures: what is left of the
/// one budget, and never none (a title waiting behind a long run of pictures still comes).
pub fn title_share(pictures: usize) -> usize {
    UPLOADS_PER_FRAME.saturating_sub(pictures).max(1)
}
/// Spine pictures kept in memory, in bytes: most of a big library (1387 albums is ~130 MB). It
/// saves the fetch and the decode on a return; it does not make a rail sweep smoother (2026-10-19,
/// Pi bench: the sweep's slow frames are the GPU's).
const KEEP_PICTURES: usize = 128 << 20;
/// The bar's live art (F3.5): 50 px, under its own id (the station view asks for the same
/// picture at 64 px).
fn bar_art_job(path: &str, scale: f32) -> crate::art::Job {
    let px = (50.0 * scale).round() as u32;
    crate::art::Job { id: crate::art::job_id(&format!("{path}#bar{px}")), path: crate::paint::fit_path(path), w: px, h: px }
}
/// GPU picture budget (textureCache.ts).
const TEXTURE_CAP: usize = 200;
const MIN_IDLE_FRAMES: u32 = 120;
/// The loop wakes at least this often, idle or not, to show it is alive.
const TICK: Duration = Duration::from_secs(10);
/// No loop turn for this long: the heartbeat stops and the host's watchdog restarts the wall.
const STALE_MS: u64 = 30_000;
/// A frame the screen would not take is tried again after this.
const SKIP_RETRY: Duration = Duration::from_millis(250);
/// theme.css --bg
const BG: [f32; 4] = [10.0 / 255.0, 10.0 / 255.0, 12.0 / 255.0, 1.0];
const LOG_EVERY: Duration = Duration::from_secs(15 * 60);
/// The ambient gradient's picture id (kept apart from job ids, which are FNV hashes of paths).
const GRADIENT_ID: u64 = 0x5348_454c_4600_0001;
/// The splash's and the chrome's pictures, made once.
const SHIMMER_ID: u64 = 0x5348_454c_4600_0002;
const WASH_ID: u64 = 0x5348_454c_4600_0003;
const BAND_ID: u64 = 0x5348_454c_4600_0004;
const WORD_ID: u64 = 0x5348_454c_4600_0005;
const WORD_MASK_ID: u64 = 0x5348_454c_4600_0006;
const FADE_ID: u64 = 0x5348_454c_4600_0007;
/// The open case's joint shade and the shadows under its two faces (cover.rs).
const FRONT_MASK_ID: u64 = 0x5348_454c_4600_0008;
const SHADOW_FRONT_ID: u64 = 0x5348_454c_4600_0009;
const SHADOW_SPINE_ID: u64 = 0x5348_454c_4600_000a;
/// The bottom fade over an open view's list (views/album.rs).
const TRACK_FADE_ID: u64 = 0x5348_454c_4600_000b;
const SPINE_MASK_ID: u64 = 0x5348_454c_4600_000c;

pub enum AppEvent {
    /// Every shelf, and which fetch it answers (only the newest is taken).
    Wall(Box<WallData>, u64),
    Player(PlayerState),
    SocketOpen,
    SocketClosed,
    /// A phone changed something other than the player (a star, a playlist, a setting).
    Changed,
    /// A picture finished (wake to upload it).
    Picture,
    /// How far the artwork for new albums has come (F-26).
    Art(Option<crate::server::model::ArtCount>),
    /// Whether the library is being re-read (F-25).
    Sync(Option<crate::server::model::SyncStatus>),
    /// From the dev-only test port.
    Automation(Command),
    /// The playlists the Add sheet offers (`GET /api/playlists`).
    Playlists(Result<crate::server::model::PlaylistList, crate::server::http::HttpError>),
    /// An opened spine's detail (`serial` tells it from one opened before it).
    Detail { serial: u64, seq: u64, result: Result<crate::detail::Detail, crate::server::http::HttpError> },
    /// An open station's schedule or history (fetched after its record).
    StationPart { serial: u64, part: crate::detail::StationPart },
    /// A song's lyrics (`None`: none, or the route is off).
    Lyrics { work: String, data: Option<crate::lyrics::Lyrics> },
    /// `GET /api/destinations`: `None` when it failed (the last list is kept, F6.2).
    Destinations(Option<crate::overlays::destinations::DestinationList>),
    /// A destination chosen: taken, or refused with the server's reason (F6.8).
    DestinationChosen(Result<(), Option<String>>),
    /// The pairing overlay's answer, for the overlay numbered `serial`.
    Pair { serial: u64, ask: crate::overlays::pairing::Ask, result: Result<serde_json::Value, crate::server::http::Refusal> },
    /// An artist's albums (`None`: the fetch failed), for the fetch numbered `seq`.
    Artist { name: String, seq: u64, albums: Option<Vec<crate::server::model::SearchAlbum>> },
    /// The Add sheet's new playlist made and added to, or what to say (for sheet `sheet`).
    PlaylistCreated { sheet: u64, result: Result<(), String> },
    /// What a rich search found (`None`: the fetch failed), for the query numbered `seq`.
    Search { seq: u64, answer: Option<crate::server::model::SearchAnswer> },
    /// The albums whose songs match `query` (classic search), for the fetch numbered `seq`.
    SongHits { seq: u64, query: String, answer: Option<crate::server::model::SearchAnswer> },
    /// A panel's request has been answered.
    PanelAnswer(crate::panels::Answer),
    /// The server cannot switch this wall's display (a 404, F14.7).
    /// The server's answer to a display ask: taken, or its status (404: this wall cannot).
    DisplayAnswer { ask: crate::rest::PowerAsk, ok: bool, status: Option<u16> },
    /// A frame of the server's meter feed (F15.3).
    Meter(crate::rest::meter::MeterFrame),
    /// `GET /api/weather` for the resting clock (`None`: it failed, so the block hides).
    Weather(Option<crate::server::model::Weather>),
    /// A group of an open view's calls has run (`calls.rs`).
    Called { tag: crate::calls::CallTag, result: crate::calls::CallResult },
}

/// What the socket thread's heartbeat reads: when the loop last ran, and how late its frames are.
struct Live {
    started: Instant,
    stamp: AtomicU64,
    /// ms a requested frame has waited; u32::MAX when none is waiting.
    frame_ago: AtomicU32,
}

impl Live {
    fn now_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }
    fn stamp(&self) {
        self.stamp.store(self.now_ms(), Ordering::SeqCst);
    }
}

pub fn run(cfg: Config) -> Result<(), String> {
    let el = EventLoop::<AppEvent>::with_user_event().build().map_err(|e| format!("event loop: {e}"))?;
    el.set_control_flow(ControlFlow::Wait);
    let proxy = el.create_proxy();
    let http = Http::new(&cfg.server);

    // Every shelf, however long the server takes to come up (it blocks: not on this thread).
    let shelf_seq = std::cell::Cell::new(crate::newest::Newest::default());
    spawn_fetch(http.clone(), proxy.clone(), bump(&shelf_seq));
    spawn_art_poll(http.clone(), proxy.clone());
    spawn_sync_poll(http.clone(), proxy.clone());
    // What the open views ask the server to do, in order; every result wakes the loop.
    let calls = {
        let h = http.clone();
        let p = proxy.clone();
        crate::calls::Calls::new(Arc::new(move |m: &str, path: &str, b: Option<&serde_json::Value>| h.send(m, path, b)), move |tag, result| {
            let _ = p.send_event(AppEvent::Called { tag, result });
        })
    };

    let fetch: Fetch = {
        let h = http.clone();
        Arc::new(move |path: &str| h.get_bytes(path))
    };
    let p = proxy.clone();
    let made = crate::paint::make(fetch);
    let made: Make = Arc::new(move |job: &crate::art::Job| {
        crate::art::count_make(0, job.id);
        made(job)
    });
    let mut pictures = Pictures::with(made, cfg.pictures_in_flight.unwrap_or(PICTURES_IN_FLIGHT), move || {
        let _ = p.send_event(AppEvent::Picture);
    });

    // Titles are drawn, not fetched: one worker, with its own fonts (titles.rs).
    let p = proxy.clone();
    let make: Make = Arc::new(|job: &crate::art::Job| {
        thread_local!(static TEXT: std::cell::RefCell<Option<Text>> = const { std::cell::RefCell::new(None) });
        // a nameless case's sleeve (views::face_jobs): the seeded gradient and its name
        if let Some(spec) = job.path.strip_prefix("sleeve:") {
            let v: serde_json::Value = serde_json::from_str(spec).map_err(|_| crate::art::Miss { why: "not a sleeve".into(), soon: false })?;
            let (side, scale) = (v["side"].as_f64().unwrap_or(0.0) as f32, v["scale"].as_f64().unwrap_or(1.0) as f32);
            return Ok(TEXT.with(|t| {
                let mut t = t.borrow_mut();
                let text = t.get_or_insert_with(|| Text::new(scale));
                crate::paint::drawn_sleeve(v["seed"].as_str().unwrap_or(""), v["title"].as_str().unwrap_or(""), side, scale, text)
            }));
        }
        crate::art::count_make(1, job.id);
        let spec = crate::titles::TitleSpec::from_path(&job.path).ok_or(crate::art::Miss { why: "not a title".into(), soon: false })?;
        Ok(TEXT.with(|t| {
            let mut t = t.borrow_mut();
            let text = t.get_or_insert_with(|| {
                let mut x = Text::new(spec.scale);
                x.set_layout_cache(false); // each title is laid out once here
                x
            });
            crate::titles::render_timed(text, &spec)
        }))
    });
    let titles = Pictures::with(make, 1, move || {
        let _ = p.send_event(AppEvent::Picture);
    });
    // spine pictures stay in memory: a rail sweep fetched and decoded the same ones again and
    // again (54 % repeats). Titles are not kept: they are cheap to bake and large to keep.
    pictures.keep(KEEP_PICTURES);

    let live = Arc::new(Live { started: Instant::now(), stamp: AtomicU64::new(0), frame_ago: AtomicU32::new(0) });
    let url = format!("{}/api/ws", cfg.server.replacen("http://", "ws://", 1));
    let (p, l) = (proxy.clone(), live.clone());
    let ws = Ws::spawn(
        url,
        move |e| {
            if let Some(ev) = app_event(e) {
                let _ = p.send_event(ev);
            }
        },
        move || {
            if l.now_ms().saturating_sub(l.stamp.load(Ordering::SeqCst)) > STALE_MS {
                None
            } else {
                let ago = l.frame_ago.load(Ordering::SeqCst);
                Some(Beat { rss_mb: rss_mb(), frame_ago_ms: (ago != u32::MAX).then_some(ago) })
            }
        },
    );

    if let Some(port) = cfg.automation_port {
        let p = proxy.clone();
        let port = automation::serve(port, move |c| {
            let _ = p.send_event(AppEvent::Automation(c));
        })
        .map_err(|e| format!("test port {port}: {e}"))?;
        log::warn!("test port open on 127.0.0.1:{port} (dev only)");
    }

    let bench = cfg.bench.then(bench_script);
    let mut app = App {
        sheet_serial: 0,
        bar: crate::bar::Bar::new(),
        bar_touch: crate::bar::BarTouch::None,
        scrub: crate::bar::Scrub::default(),
        vol: crate::bar::VolumeDrag::default(),
        mute: crate::bar::Mute::default(),
        bar_layout: crate::overlays::player::BarLayout::default(),
        picker: Default::default(),
        icons_scale: None,
        picker_menu: None,
        pair: None,
        pair_serial: 0,
        pair_press: None,
        picker_up: true,
        picker_touch: false,
        lyrics: Default::default(),
        smooth: Default::default(),
        lyrics_at: None,
        bar_pressed: None,
        scrub_glide: crate::bar::Glide::default(),
        knob_fade: crate::bar::Fade::default(),
        bar_press_x: 0.0,
        shelf_seq,
        detail_seq: std::cell::Cell::new(crate::newest::Newest::default()),
        cfg,
        http,
        proxy,
        calls,
        ws,
        window: None,
        gpu: None,
        text: {
            let mut t = Text::new(1.0);
            if t.load_font(crate::splash::RUBIK_TTF.to_vec()).is_none() {
                log::warn!("the wordmark's face would not load");
            }
            t
        },
        m: metrics(1600.0, 450.0, 1.0, "auto"),
        view: None,
        wall: Wall::new(&[]),
        player: PlayerState::default(),
        top: TopPlayed::default(),
        hover_x: None,
        ambient: Ambient::default(),
        ambient_album: None,
        ambient_colours: HashMap::new(),
        ambient_jobs: ambient::Jobs::default(),
        board: None,
        gradient: false,
        anim_at: None,
        socket_dropped: false,
        rail: crate::overlays::rail::Rail::default(),
        rail_first: None,
        query: String::new(),
        rail_cap: crate::overlays::rail::Capture::default(),
        shell: None,
        shell_serial: 0,
        shell_faces: crate::views::FaceJobs::default(),
        shell_view_pics: Vec::new(),
        shell_face: None,
        open_pose: None,
        jewel_statics: None,
        toast: None,
        toast_held: false,
        sheet: None,
        focus: None,
        kb: Keyboard::default(),
        kb_touches: Default::default(),
        search: Field::default(),
        results: Default::default(),
        song_search: Default::default(),
        results_rows: Vec::new(),
        travel: None,
        frame_dt: 1.0 / 60.0,
        artist_seq: 0,
        artist: None,
        panel: None,
        panel_serial: 0,
        resting: crate::rest::Resting::default(),
        rest: crate::rest::Rest::Awake,
        rest_since: 0.0,
        rest_at: None,
        waker: Waker::default(),
        weather: None,
        weather_at: None,
        clock_at: None,
        power: crate::rest::Power::default(),
        display_retry_at: None,
        waker_at: None,
        meter_stale_at: None,
        slider_finger: None,
        chart_finger: None,
        rest_laid: None,
        rest_asked: None,
        meter: None,
        meter_on: false,
        rest_as_playing: false,
        bench_meter: None,
        prewarmed: false,
        frame_note: FrameNote::default(),
        refreshing: Vec::new(),
        bench_wake: None,
        title_ink: HashMap::new(),
        continued: Continued::No,
        tabs: Vec::new(),
        welcome: None,
        link: crate::overlays::banner::Link::default(),
        art: None,
        chrome: crate::chrome::Chrome::default(),
        sync: None,
        new_library: NewLibraryOpener::default(),
        statics: false,
        wordmark: None,
        splash_was_up: true,
        chrome_at: None,
        bar_at: None,
        filter: Filter::new(),
        recog: Recognizer::new(),
        pictures,
        budget: Budget::new(TEXTURE_CAP, MIN_IDLE_FRAMES),
        titles,
        title_budget: Budget::new(TEXTURE_CAP, MIN_IDLE_FRAMES),
        frame: 0,
        clock: crate::anim::Clock::default(),
        live,
        playing: None,
        dragging: false,
        cursor: (0.0, 0.0),
        mouse_down: false,
        last_tick: Instant::now(),
        request_at: None,
        last_frame_took: None,
        retry_at: None,
        bench,
        stats: Stats::default(),
        last_present: None,
        pending_input: None,
        log_at: Instant::now(),
        frames_since_log: 0,
        exit_code: None,
        elements: Vec::new(),
        first_full: None,
        spare_scene: Scene::new(BG),
        after_frame: Vec::new(),
        shot: None,
        presented: 0,
    };
    el.run_app(&mut app).map_err(|e| format!("run: {e}"))?;
    match app.exit_code {
        Some(0) | None => Ok(()),
        Some(c) => Err(format!("stopped (exit {c})")),
    }
}

/// Ask how far the artwork has come every 15 s (F-26); errors are ignored.
fn spawn_art_poll(h: Http, p: EventLoopProxy<AppEvent>) {
    let spawned = std::thread::Builder::new().name("art-progress".into()).spawn(move || loop {
        if let Ok(a) = h.get_json::<crate::server::model::ArtProgress>("/api/art/progress") {
            if p.send_event(AppEvent::Art(a.art)).is_err() {
                return;
            }
        }
        std::thread::sleep(Duration::from_millis(crate::overlays::pills::ART_POLL_MS));
    });
    if let Err(e) = spawned {
        log::error!("no art-progress thread: {e}");
    }
}

/// Ask whether the library is being re-read every 5 s, forever (F-25); an error clears the pill.
fn spawn_sync_poll(h: Http, p: EventLoopProxy<AppEvent>) {
    let spawned = std::thread::Builder::new().name("sync".into()).spawn(move || loop {
        let s = h.get_json::<crate::server::model::SyncStatus>("/api/sync").ok();
        if p.send_event(AppEvent::Sync(s)).is_err() {
            return;
        }
        std::thread::sleep(Duration::from_millis(crate::chrome::SYNC_POLL_MS));
    });
    if let Err(e) = spawned {
        log::error!("no sync thread: {e}");
    }
}

/// A sheet's call result whose sheet has gone (or another took its place).
fn sheet_gone(now: u64, up: bool, tag: &crate::calls::CallTag) -> bool {
    matches!(tag, crate::calls::CallTag::SheetAdd { sheet, .. } if !up || *sheet != now)
}

/// A request's number, from its counter (review D: answers on threads land out of order).
fn bump(c: &std::cell::Cell<crate::newest::Newest>) -> u64 {
    let mut n = c.get();
    let s = n.send();
    c.set(n);
    s
}
/// Whether answer `seq` is the newest so far (and take it if so).
fn took(c: &std::cell::Cell<crate::newest::Newest>, seq: u64) -> bool {
    let mut n = c.get();
    let ok = n.take(seq);
    c.set(n);
    ok
}

/// Fetch everything the wall shows on its own thread, once the server says it is ready.
fn spawn_fetch(h: Http, p: EventLoopProxy<AppEvent>, seq: u64) {
    let spawned = std::thread::Builder::new().name("shelf".into()).spawn(move || {
        data::wait_ready(&h, std::thread::sleep);
        let d = until_up(|| data::fetch_all(&h), std::thread::sleep);
        let _ = p.send_event(AppEvent::Wall(Box::new(d), seq));
    });
    if let Err(e) = spawned {
        log::error!("no shelf thread: {e}");
    }
}

/// The first four albums the albums shelf shows, for Settings' spine style previews (the wall
/// fetches no album list of its own; ruling: the shelf's first four, not /api/shelf's).
fn album_sample(v: &WallView) -> Vec<(String, Option<String>)> {
    v.all_rows().iter().find(|r| r.kind == "albums").map(|r| r.spines.iter().filter(|s| !s.item.bookend).take(4).map(|s| (s.item.id.clone(), s.item.art_hash.clone())).collect()).unwrap_or_default()
}

/// The board's wood picture job (paint.rs), if the material has a board.
fn board_job(material: &str) -> Option<crate::art::Job> {
    let path = format!("board:{}", crate::paint::board_wood(material)?);
    Some(crate::art::Job { id: crate::art::job_id(&path), path, w: 0, h: 0 })
}

struct App {
    /// Which Add sheet is (or was last) up: a result for an earlier one is not this one's.
    sheet_serial: u64,
    /// The player bar's tuck (stage 3).
    bar: crate::bar::Bar,
    /// What the touch now down began on, bar-wise: it is the bar's until it lifts.
    bar_touch: crate::bar::BarTouch,
    scrub: crate::bar::Scrub,
    vol: crate::bar::VolumeDrag,
    mute: crate::bar::Mute,
    /// Where the bar's items were last drawn, for its taps.
    bar_layout: crate::overlays::player::BarLayout,
    /// The destination picker (F6), its menu as last drawn, and whether it hangs from the bar
    /// (upward) or the welcome (downward).
    picker: crate::overlays::destinations::Picker,
    /// The density the bar's transport icons were baked at.
    icons_scale: Option<f32>,
    picker_menu: Option<crate::overlays::destinations::Menu>,
    picker_up: bool,
    /// The pairing QR over the wall (📱), and the count its answers are matched by.
    pair: Option<crate::overlays::pairing::PairOverlay>,
    pair_serial: u64,
    /// Where the finger came down on the pairing QR.
    pair_press: Option<(f32, f32)>,
    /// A touch that began while the menu was open: all the picker's (ruling 7).
    picker_touch: bool,
    /// The song's lyrics and the ≡ button (Task 9); the position between reports; the 200 ms tick.
    lyrics: crate::lyrics::LyricsState,
    smooth: crate::lyrics::SmoothPosition,
    lyrics_at: Option<Instant>,
    /// The bar control a finger pressed, easing down and back (F3.9).
    bar_pressed: Option<crate::overlays::player::Press>,
    /// The scrub's fill gliding to its width, and its knob fading (F4.3).
    scrub_glide: crate::bar::Glide,
    knob_fade: crate::bar::Fade,
    /// Where the finger came down on the bar (the scrub and the volume follow it from there).
    bar_press_x: f32,
    shelf_seq: std::cell::Cell<crate::newest::Newest>,
    detail_seq: std::cell::Cell<crate::newest::Newest>,
    cfg: Config,
    http: Http,
    proxy: EventLoopProxy<AppEvent>,
    calls: crate::calls::Calls,
    ws: Ws,
    window: Option<Arc<Window>>,
    gpu: Option<Gpu>,
    text: Text,
    m: Metrics,
    view: Option<WallView>,
    wall: Wall,
    player: PlayerState,
    top: TopPlayed,
    /// Where a pointer is over the wall (the hover), if it is.
    hover_x: Option<f32>,
    ambient: Ambient,
    ambient_album: Option<String>,
    ambient_colours: HashMap<String, [u8; 3]>,
    ambient_jobs: ambient::Jobs,
    /// The board wood on the GPU: its job id and size.
    board: Option<(u64, [u32; 2])>,
    gradient: bool,
    /// A looping animation is on screen: the next frame is due then.
    anim_at: Option<Instant>,
    socket_dropped: bool,
    rail: crate::overlays::rail::Rail,
    /// Each letter's first album on the albums shelf, while the rail shows (F-29).
    rail_first: Option<[Option<usize>; 27]>,
    /// What is typed in the search box (F-08): classic mode filters the shelves by it.
    query: String,
    /// A finger came down on the rail: it scrubs until it lifts, and the wall does not see it.
    rail_cap: crate::overlays::rail::Capture,
    /// The spine open now, its faces' pictures, and how it looked on the last frame.
    shell: Option<crate::views::Shell>,
    shell_serial: u64,
    shell_faces: crate::views::FaceJobs,
    /// The open view's own pictures (a station's live art), dropped when it no longer wants them.
    shell_view_pics: Vec<crate::art::Job>,
    shell_face: Option<crate::cover::Face>,
    open_pose: Option<crate::open::Pose>,
    /// The cover height the case's shadow pictures were made for.
    jewel_statics: Option<f32>,
    /// "Removed <title>" with Undo, for 6 s (F2.6).
    toast: Option<crate::overlays::toast::Undo>,
    /// The touch now down began on the toast.
    toast_held: bool,
    /// The Add sheet, over everything but the toast (F4).
    sheet: Option<crate::overlays::sheet::AddSheet>,
    /// The text field with focus, if any (ruling 5): the wall keyboard shows while one has.
    focus: Option<Focus>,
    kb: Keyboard,
    /// The fingers on the keyboard (each takes its whole touch, ruling 6) and their keys.
    kb_touches: crate::keyboard::Touches,
    /// The chrome's search box (F-08).
    search: Field,
    /// Rich search's results (F10.3) and their rows as laid out for the screen.
    results: crate::overlays::search_results::Results,
    /// Classic search's song half: the server's song matches keep their albums on the shelves.
    song_search: crate::overlays::search_results::Results,
    results_rows: Vec<crate::overlays::search_results::Row>,
    /// An album asked for from search or the artist view, on its way to opening (F-40).
    travel: Option<Travel>,
    /// Seconds since the last frame, for the panels' coasts.
    frame_dt: f32,
    /// Numbers the artist view's fetches across views.
    artist_seq: u64,
    /// An artist's albums, from a results tap (F10.4).
    artist: Option<crate::overlays::artist::ArtistView>,
    /// The chrome's panel that is up (♫, 📻, 🎙️), and the counter that numbers them.
    panel: Option<crate::panels::Panel>,
    panel_serial: u64,
    /// The resting wall (F13–F15): the last touch, the state, when it began, when it can next
    /// change, and the finger that is waking it.
    resting: crate::rest::Resting,
    rest: crate::rest::Rest,
    rest_since: f64,
    rest_at: Option<Instant>,
    waker: Waker,
    /// The resting clock's weather (`GET /api/weather`), when the next is due, and the clock's
    /// next minute (F14.4, F14.5).
    weather: Option<crate::server::model::Weather>,
    weather_at: Option<Instant>,
    clock_at: Option<Instant>,
    /// The resting meter (F15), whether the server's feed has been asked for, rest "as if playing"
    /// (ruling 9), and the bench's synthetic feed (its kind, while it runs).
    /// The display's power, asked off by "power" screen-off (F14.7).
    power: crate::rest::Power,
    /// When to ask a display ask the server did not take again (reviews B and C).
    display_retry_at: Option<Instant>,
    /// When a silent waking finger stops holding the rest state (review C).
    waker_at: Option<Instant>,
    /// When a settled meter's feed may have gone stale (review C).
    meter_stale_at: Option<Instant>,
    /// The finger on Settings' slider, and its track (x0, w).
    slider_finger: Option<((u8, u64), f32, f32)>,
    /// A finger on a health chart: who, the chart, its plot's x and width, where it came down,
    /// and whether it has gone across (scrubbing) or down (the page's).
    chart_finger: Option<((u8, u64), &'static str, f32, f32, (f32, f32), crate::settings::health::chart::Scrub)>,
    /// The resting album view as last laid out: what it showed, at what size.
    rest_laid: Option<(crate::rest::playing::NowResting, [f32; 2], crate::rest::playing::PlayingLaid)>,
    /// The resting cover's picture last asked for (asked once, not on every meter frame).
    rest_asked: Option<u64>,
    meter: Option<crate::rest::meter::Meter>,
    meter_on: bool,
    rest_as_playing: bool,
    bench_meter: Option<crate::rest::meter::MeterKind>,
    /// The overlays' glyphs are in the atlas (rasterised behind the splash, not on the shelf's
    /// first frames).
    prewarmed: bool,
    /// What this frame did, for the bench's slow-frame lines.
    frame_note: FrameNote,
    /// Test-port refreshes waiting for their shelves.
    refreshing: Vec<std::sync::mpsc::Sender<serde_json::Value>>,
    /// The bench's idle stretch ends then.
    bench_wake: Option<Instant>,
    /// Where each baked title on the GPU has ink along its length (titles::ink_span).
    title_ink: HashMap<u64, (f32, f32, f32)>,
    /// Why the last frame asked for the next at once (count_frame reads it before this frame sets it).
    continued: Continued,
    /// The switcher's tabs and the welcome as last drawn (taps are tested against them).
    tabs: Vec<crate::overlays::switcher::Tab>,
    welcome: Option<crate::overlays::welcome::Layout>,
    link: crate::overlays::banner::Link,
    art: Option<crate::server::model::ArtCount>,
    chrome: crate::chrome::Chrome,
    sync: Option<crate::server::model::SyncStatus>,
    /// Which new libraries have opened the Library check already.
    new_library: NewLibraryOpener,
    /// The splash's and chrome's pictures are on the GPU.
    statics: bool,
    /// The baked wordmark's box (w, h, pad) and the scale it was baked at.
    wordmark: Option<((f32, f32, f32), f32)>,
    splash_was_up: bool,
    /// The chrome's timer runs out then: a frame to slide it away.
    chrome_at: Option<Instant>,
    /// When the player bar hides: one timed wake (F8.4), set at each frame.
    bar_at: Option<Instant>,
    filter: Filter,
    recog: Recognizer,
    pictures: Pictures,
    budget: Budget,
    /// Baked spine titles (titles.rs): drawn on a worker, uploaded and budgeted like pictures.
    titles: Pictures,
    title_budget: Budget,
    frame: u64,
    /// What the last frame on screen asked frames for (anim.rs).
    clock: crate::anim::Clock,
    live: Arc<Live>,
    playing: Option<PlayingRef>,
    dragging: bool,
    cursor: (f32, f32),
    mouse_down: bool,
    last_tick: Instant,
    /// A redraw asked for and not yet presented (for the heartbeat's frame lateness).
    request_at: Option<Instant>,
    /// How long the last frame asked for took to come (the heartbeat's, when none is waiting).
    last_frame_took: Option<Duration>,
    retry_at: Option<Instant>,
    bench: Option<Bench>,
    stats: Stats,
    last_present: Option<Instant>,
    pending_input: Option<Instant>,
    log_at: Instant,
    frames_since_log: u64,
    exit_code: Option<i32>,
    /// What the last frame showed (the test port reads it).
    elements: Vec<Element>,
    first_full: Option<f32>,
    /// Last frame's scene, kept for its room (build_scene empties and reuses it).
    spare_scene: Scene,
    /// Test-port answers that wait for the next presented frame.
    after_frame: Vec<std::sync::mpsc::Sender<serde_json::Value>>,
    shot: Option<(String, std::sync::mpsc::Sender<serde_json::Value>)>,
    presented: u64,
}

/// What the open case is drawn with: its faces' pictures once they are on the GPU, else their fill.
fn cover_pics(gpu: Option<&Gpu>, faces: &crate::views::FaceJobs, face: Option<&crate::cover::Face>) -> crate::cover::CoverPics {
    use crate::cover::Face;
    let has = |id: u64| gpu.is_some_and(|g| g.has_image(id));
    let ground = [0x16 as f32 / 255.0, 0x16 as f32 / 255.0, 0x1a as f32 / 255.0, 1.0];
    let fill = match face {
        Some(Face::Drawn { seed, .. }) => {
            let c = crate::look::seeded_fill(seed);
            [c[0] as f32 / 255.0, c[1] as f32 / 255.0, c[2] as f32 / 255.0, 1.0]
        }
        _ => ground,
    };
    let spine = match face {
        Some(Face::Art { spine_tex: Some(t), .. }) if has(*t) => Some(Tex::Image(*t)),
        Some(Face::Art { spine: Some(_), .. }) => faces.strip.as_ref().map(|j| j.id).filter(|id| has(*id)).map(Tex::Image),
        Some(Face::Mosaic { .. }) => faces.strip.as_ref().map(|j| j.id).filter(|id| has(*id)).map(Tex::Image),
        _ => None,
    };
    crate::cover::CoverPics {
        front: faces.front_id().filter(|id| has(*id)).map(Tex::Image),
        spine,
        front_fill: fill,
        spine_fill: fill,
        front_mask: Tex::Image(FRONT_MASK_ID),
        spine_mask: Tex::Image(SPINE_MASK_ID),
        front_shadow: Tex::Image(SHADOW_FRONT_ID),
        spine_shadow: Tex::Image(SHADOW_SPINE_ID),
        tiles: match face {
            Some(Face::Mosaic { covers }) => covers.len(),
            _ => 0,
        },
    }
}

/// Whether a pointer at (x, y) is the rail's: it is above the chrome, as on the web wall.
/// The text fields the wall has: one has focus at a time (ruling 5).
#[derive(Clone, Copy, Debug, PartialEq)]
enum Focus {
    Search,
    /// The Add sheet's New playlist name.
    NewPlaylist,
    /// A field on the panel that is up.
    Panel(crate::panels::FieldId),
}

/// The panel's field `id`, while the panel still shows it.
fn panel_field(panel: Option<&mut crate::panels::Panel>, id: crate::panels::FieldId) -> Option<&mut Field> {
    panel.and_then(|p| p.field(id))
}

/// Focus is on a field that is no longer there (`there`: the focused field still is), so it and
/// the keyboard go.
fn focus_gone(focus: Option<Focus>, there: bool) -> bool {
    focus.is_some() && !there
}

/// The wall's shelves have these many spines now: a shelf scrolled past its new end (a filter
/// keeping a few) comes back to it (review B).
fn counts_changed(wall: &mut Wall, counts: &[usize], m: &Metrics) {
    wall.set_counts(counts);
    wall.clamp_scrolls(m);
}

/// Typing in the search box closes an open album, with its fold back (ruling 2).
fn query_closes(open: Option<&mut crate::open::Open>, travel: &mut Option<Travel>, now: f64) {
    *travel = None;
    if let Some(o) = open {
        o.rebase_next(|_, _| None);
        o.let_go = true;
        o.close(now);
    }
}

/// The shelf drawn only above the keyboard's top, if it is up: the keyboard hides what is under
/// it (stage 4 bench: drawing the shelf there too took the Pi's GPU over its frame).
fn shelf_clip(kb_top: Option<f32>, m: &Metrics) -> Option<[crate::geom::Rect; 3]> {
    use crate::geom::Rect;
    let p = crate::keyboard::panel(m);
    // the shared edges on whole device pixels, so neighbouring scissors meet exactly; the middle
    // reaches down past the body's rounded top corners, which show what is under them
    let snap = |x: f32| (x * m.scale).round() / m.scale;
    let (l, r) = (snap(p.x), snap(p.right()));
    kb_top.filter(|t| *t < m.h).map(|t| {
        [
            Rect { x: 0.0, y: 0.0, w: l, h: m.h },
            Rect { x: l, y: 0.0, w: r - l, h: snap(t.max(0.0) + crate::keyboard::RADIUS) },
            Rect { x: r, y: 0.0, w: (m.w - r).max(0.0), h: m.h },
        ]
    })
}

/// What covers the whole wall, if anything: the rich results, or the artist view above them.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Cover {
    Nothing,
    Results,
    Artist,
    /// The Add sheet and its scrim, over everything but the toast.
    Sheet,
    /// A chrome panel (♫, 📻, 🎙️): z-panel, as the artist view.
    Panel,
    /// The resting wall (z 2147482000): over everything but the keyboard, once faded in.
    Rest,
}

/// What a key from the test port does: Escape anywhere; an arrow, Home or End as the keyboard's
/// (Settings' slider, else ↑/↓ between shelves); the rest goes to the focused field.
#[derive(Clone, Copy, Debug, PartialEq)]
enum PortKey {
    Escape,
    Arrow(&'static str),
    Field,
}

fn port_key(key: &str) -> PortKey {
    match key {
        "Escape" => PortKey::Escape,
        "ArrowLeft" => PortKey::Arrow("ArrowLeft"),
        "ArrowRight" => PortKey::Arrow("ArrowRight"),
        "ArrowUp" => PortKey::Arrow("ArrowUp"),
        "ArrowDown" => PortKey::Arrow("ArrowDown"),
        "Home" => PortKey::Arrow("Home"),
        "End" => PortKey::Arrow("End"),
        _ => PortKey::Field,
    }
}

/// What is drawn over the player bar, each over the ones before it.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Over {
    Menu,
    Artist,
    Panel,
    Pair,
    Sheet,
    Toast,
}

/// The overlays over the bar, from the bottom up, as the web wall stacks them (theme.css): the
/// destination menu's z 40 is inside the bar's z-control (.now-playing, 5), so it is over the bar
/// and under the artist view and the panels (z-panel), the pairing QR, the Add sheet and the undo
/// toast (z-sheet). A touch goes to the topmost: the QR and the toast take it before the picker
/// (final review: drawn over the toast, the menu hid the Undo its tap pressed).
const OVER_THE_BAR: [Over; 6] = [Over::Menu, Over::Artist, Over::Panel, Over::Pair, Over::Sheet, Over::Toast];

/// ↑/↓ move between shelves: not under a cover, and not while a field has the keys (F-36).
fn arrows_move_shelves(cover: Cover, focused: bool) -> bool {
    cover.arrows() && !focused
}

fn covering(results: bool, artist: bool, sheet: bool, panel: bool, rest: bool) -> Cover {
    if rest {
        Cover::Rest
    } else if sheet {
        Cover::Sheet
    } else if panel {
        Cover::Panel
    } else if artist {
        Cover::Artist
    } else if results {
        Cover::Results
    } else {
        Cover::Nothing
    }
}

impl Cover {
    /// The shelf is drawn only when nothing opaque covers it (review C minor: its EQ and marquees
    /// drew 30 hidden frames a second under the results).
    fn shelf_drawn(self) -> bool {
        matches!(self, Cover::Nothing | Cover::Sheet) // the sheet's scrim lets the wall show
    }
    /// The arrow keys move the shelves only when they show.
    fn arrows(self) -> bool {
        self == Cover::Nothing
    }
    /// The chrome takes a press unless the artist view (z-panel) is over it.
    fn chrome_press(self) -> bool {
        matches!(self, Cover::Nothing | Cover::Results)
    }
    /// What it hides cannot be seen, so nothing under it asks for frames (the chrome sliding, the
    /// bar tucking, a lyric line, the rescan pulse, the ambient fade, hover).
    fn hides_frames(self) -> bool {
        matches!(self, Cover::Panel | Cover::Rest)
    }
}

/// Where a finger goes while the wall rests (F14.6): the press that wakes it is swallowed, and so is
/// every reading of that finger until its lift, which wakes the wall; nothing reaches beneath.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Waker {
    /// The waking finger, and when it was last heard from (s).
    finger: Option<((u8, u64), f64)>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum WakeRoute {
    Pass,
    Swallow,
    Wake,
}

/// A new library's summary opens Settings on the Library check, once per library (spec
/// 2026-10-24): the server names it on GET /api/sync until the wall says it opened for it
/// (POST .../summary/opened), so a restart does not open it again (review M4).
#[derive(Default)]
pub(crate) struct NewLibraryOpener {
    opened: std::collections::HashSet<i64>,
}

/// What the wall is doing when a new library is named.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Opening {
    pub awake: bool,
    pub settings_open: bool,
    /// An album, a search, a sheet, an artist or another panel is open.
    pub busy: bool,
}

impl NewLibraryOpener {
    /// The library to record as opened, and whether Settings should open for it: never over what
    /// a person is doing, nor out of rest; with Settings already up the check shows it there.
    pub(crate) fn decide(&mut self, s: Option<&crate::server::model::SyncStatus>, at: Opening) -> Option<(i64, bool)> {
        let id = s.and_then(|s| s.new_library.as_ref())?.source_id;
        if self.opened.contains(&id) || !at.awake {
            return None;
        }
        if at.settings_open {
            self.opened.insert(id);
            return Some((id, false));
        }
        if at.busy {
            return None;
        }
        self.opened.insert(id);
        Some((id, true))
    }
}

impl Waker {
    /// Whether a waking finger holds the rest state at `t` (s): not once it has been silent past
    /// the input layer's stale time (its lift was lost, review C).
    fn holding_at(&self, t: f64) -> bool {
        self.finger.is_some_and(|(_, last)| t - last <= crate::input::STALE_POINTER_S)
    }
    #[cfg(test)]
    fn holding(&self) -> bool {
        self.finger.is_some()
    }
    /// When the held finger goes stale (s).
    fn lets_go_at(&self) -> Option<f64> {
        self.finger.map(|(_, last)| last + crate::input::STALE_POINTER_S)
    }
    /// A lift that will never come (the window lost focus): let go.
    fn reset(&mut self) {
        self.finger = None;
    }
    #[cfg(test)]
    fn route(&mut self, phase: Phase, who: (u8, u64), resting: bool) -> WakeRoute {
        self.route_at(phase, who, resting, 0.0)
    }
    /// Where a reading at time `t` (s) goes. A press while one is held takes over when it is the
    /// same id pressing again or the held finger has been silent past the input layer's stale
    /// time (its lift was lost), so the wall can always be woken (review A).
    fn route_at(&mut self, phase: Phase, who: (u8, u64), resting: bool, t: f64) -> WakeRoute {
        match (self.finger, phase) {
            (None, Phase::Down) if resting => {
                self.finger = Some((who, t));
                WakeRoute::Swallow
            }
            (None, _) if resting => WakeRoute::Swallow,
            (None, _) => WakeRoute::Pass,
            (Some((f, last)), Phase::Down) if f == who || t - last > crate::input::STALE_POINTER_S => {
                self.finger = Some((who, t));
                WakeRoute::Swallow
            }
            // the lift wakes; so does a cancel, its press having been someone there (the web's
            // pointerdown resets the idle time whatever follows)
            (Some((f, _)), Phase::Up | Phase::Cancel) if f == who => {
                self.finger = None;
                WakeRoute::Wake
            }
            (Some((f, _)), Phase::Move) if f == who => {
                self.finger = Some((f, t));
                WakeRoute::Swallow
            }
            (Some(_), _) => WakeRoute::Swallow,
        }
    }
}

/// The wall is in use (App.tsx somethingOpen): a panel, the Add sheet, an album, a query.
fn something_open(panel: bool, sheet: bool, album: bool, query: &str) -> bool {
    panel || sheet || album || !query.is_empty()
}

/// Entering rest takes focus off a field, so the keyboard never floats over it (ruling 3).
fn rest_blurs(prev: crate::rest::Rest, next: crate::rest::Rest) -> bool {
    prev == crate::rest::Rest::Awake && next != crate::rest::Rest::Awake
}

/// A change to what the resting album view shows (a radio's new song, its art, where it plays):
/// drawn, since a still meter draws nothing else (review B).
/// The note over the resting wall: "Reconnecting…" or a song waiting for its music, in the same
/// place as when awake. Only while resting -- awake, it is drawn with the shelf; off at night,
/// nothing lights the screen.
fn rest_note<'a>(rest: crate::rest::Rest, link: &crate::overlays::banner::Link, waiting: Option<&'a str>) -> Option<(&'static str, &'a str)> {
    if rest != crate::rest::Rest::Rest {
        return None;
    }
    crate::overlays::banner::note(link, waiting)
}

fn rest_redraws(rest: crate::rest::Rest, was: Option<&crate::rest::playing::NowResting>, now: Option<&crate::rest::playing::NowResting>) -> bool {
    rest == crate::rest::Rest::Rest && was != now
}

/// Whether the wall plays on This screen, for "Playing on" (ruling 5): what the destinations say,
/// or, before they have loaded, any local output (it may be the screen's own) but never a Sonos.
fn this_screen(list: &crate::overlays::destinations::DestinationList, sink_kind: &str) -> bool {
    match crate::overlays::destinations::selected(list) {
        Some(d) => d.id == crate::overlays::destinations::THIS_SCREEN,
        None => sink_kind == "local",
    }
}

/// Whether the resting clock is what shows (its weather is wanted only then).
fn clock_showing(rest: crate::rest::Rest, album_up: bool) -> bool {
    rest == crate::rest::Rest::Rest && !album_up
}

/// When the rest state can next change, as ms on the app's clock (ruling 1); `None`: only an event.
fn rest_wake(r: &crate::rest::Resting, now_ms: f64, local: chrono::NaiveDateTime, playing: bool, open: bool, s: &crate::rest::RestSettings) -> Option<f64> {
    r.next_change(now_ms, local, playing, open, s).map(|ms| now_ms + ms as f64)
}

/// A straight stroke from `a` to `b`, `w` wide, with round ends (a canvas line with round caps): a
/// turned quad and a round dot at each end.
fn stroke(scene: &mut Scene, a: [f32; 2], b: [f32; 2], w: f32, colour: [f32; 4]) {
    band(scene, a, b, w, colour);
    for p in [a, b] {
        crate::ui::fill(scene, crate::geom::Rect { x: p[0] - w / 2.0, y: p[1] - w / 2.0, w, h: w }, w / 2.0, colour);
    }
}

/// A straight band from `a` to `b`, `w` wide, with square ends: one turned quad.
fn band(scene: &mut Scene, a: [f32; 2], b: [f32; 2], w: f32, colour: [f32; 4]) {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let len = (dx * dx + dy * dy).sqrt();
    if len > 0.0 {
        let (nx, ny) = (-dy / len * w / 2.0, dx / len * w / 2.0);
        let q = crate::scene::Quad { corners: [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny]], size: [len, w], ..crate::scene::Quad::rect(crate::geom::Rect { x: 0.0, y: 0.0, w: len, h: w }, colour) };
        scene.push(crate::scene::Tex::White, q);
    }
}

/// What to tell the server about the meter feed (F15.3): on when it becomes wanted, off when it
/// stops, and on again after a reconnect while wanted (the server forgets a socket's ask).
fn meter_message(on: bool, wanted: bool, reopened: bool) -> Option<bool> {
    match (on, wanted) {
        (false, true) => Some(true),
        (true, false) => Some(false),
        (true, true) if reopened => Some(true),
        _ => None,
    }
}

/// What a socket event means to the app; `None` for what it ignores.
fn app_event(e: WsEvent) -> Option<AppEvent> {
    Some(match e {
        WsEvent::Open => AppEvent::SocketOpen,
        WsEvent::Closed => AppEvent::SocketClosed,
        WsEvent::State(v) => AppEvent::Player(PlayerState::from_value(&v)),
        WsEvent::Message(v) if v["type"] == "meter" => AppEvent::Meter(meter_frame(&v)?),
        WsEvent::Message(v) if v["type"] == "changed" => AppEvent::Changed,
        WsEvent::Message(_) => return None,
    })
}

fn meter_frame(v: &serde_json::Value) -> Option<crate::rest::meter::MeterFrame> {
    let f = &v["frame"];
    Some(crate::rest::meter::MeterFrame {
        left: f["left"].as_f64()? as f32,
        right: f["right"].as_f64()? as f32,
        bands: f["bands"].as_array().map(|a| a.iter().filter_map(serde_json::Value::as_f64).map(|x| x as f32).collect()).unwrap_or_default(),
    })
}

/// The rest view's opacity `now`, since it began at `since` (F14.1: 600 ms, ease).
fn rest_fade(since: f64, now: f64) -> f32 {
    let t = ((now - since) / 600.0).clamp(0.0, 1.0) as f32;
    if t >= 1.0 {
        1.0
    } else {
        crate::anim::cubic_bezier(0.25, 0.1, 0.25, 1.0, t) // CSS `ease`
    }
}

/// The switcher and the A–Z rail are hidden while an album is open (F-40), except while a case
/// typing closed folds away: the web's selection is let go at once.
/// The "artwork is still coming in" pill's words, but none while an album is open (F-26).
fn art_pill(art: Option<crate::server::model::ArtCount>, sides_hidden: bool) -> Option<String> {
    if sides_hidden { None } else { crate::overlays::pills::art_text(art) }
}

fn side_controls_hidden(open: Option<&crate::open::Open>) -> bool {
    open.is_some_and(|o| !(o.is_closing() && o.let_go))
}

/// What is up when Escape comes, for `escape_plan`.
#[derive(Clone, Copy, Debug, Default)]
struct EscapeState {
    picker: bool,
    sheet: bool,
    panel: bool,
    search_focused: bool,
    artist: bool,
    travel: bool,
    album: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum EscapeStep {
    ClosePicker,
    CloseSheet,
    ClosePanel,
    ClearSearch,
    CloseArtist,
    CancelTravel,
    CloseAlbum,
}

/// What Escape does: the topmost thing closes (ruling 3). The picker, then the sheet alone (bug
/// 5); the focused search box clears, and the same key goes on to the album, as the web's keydown
/// bubbles to its close; the artist view (ruling 8); an album on its way (a travel) is called
/// off; the open album closes.
fn escape_plan(s: EscapeState) -> Vec<EscapeStep> {
    use EscapeStep::*;
    if s.picker {
        return vec![ClosePicker];
    }
    if s.sheet {
        return vec![CloseSheet];
    }
    // a panel closes, its field (if focused) and the keyboard with it (ruling 6); the album under
    // it closes too, as the web's two window listeners both hear the key (final review)
    if s.panel {
        let mut out = vec![ClosePanel];
        if s.travel {
            out.push(CancelTravel);
        }
        if s.album {
            out.push(CloseAlbum);
        }
        return out;
    }
    if s.artist && !s.search_focused {
        return vec![CloseArtist];
    }
    let mut out = Vec::new();
    if s.search_focused {
        out.push(ClearSearch);
    }
    if s.travel {
        out.push(CancelTravel);
    }
    if s.album {
        out.push(CloseAlbum);
    }
    out
}

/// A finger coming down anywhere but the focused field moves focus off it (ruling 5), whatever
/// takes the touch (the rail too).
fn down_blurs(phase: Phase, focused: bool, on_field: bool) -> bool {
    phase == Phase::Down && focused && !on_field
}

/// Escape in the focused search box clears it and moves focus off it; true if it took the key.
fn search_escape(search: &mut Field, focus: &mut Option<Focus>) -> bool {
    if *focus != Some(Focus::Search) {
        return false;
    }
    search.clear();
    *focus = None;
    true
}

/// An album asked for from outside the wall (search, the artist view): it opens where it is,
/// travelling to its shelf first, after any other open album has folded (F-40).
#[derive(Clone, Debug, PartialEq)]
struct Travel {
    work_id: String,
    found: Option<String>,
    jumped: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum TravelStep {
    /// Nothing to do this frame.
    Wait,
    /// Fold the open album first.
    CloseOpen,
    /// Take the wall to this shelf, this spine in view.
    Jump(usize, usize),
    /// Open this spine now.
    Open(usize, usize),
    /// Finished: opened, already open, or on no shelf (ruling 10).
    Done,
    /// Already open: mark its found song (a pick for the album the person opened themselves).
    MarkOpen,
}

impl Travel {
    fn new(work_id: &str, found: Option<String>) -> Travel {
        Travel { work_id: work_id.to_string(), found, jumped: false }
    }

    fn found(&self) -> Option<&str> {
        self.found.as_deref()
    }

    /// One frame: `open` is the open album's id and whether it is folding; `current` the shelf
    /// in view; `still` whether the wall has stopped.
    fn step(&mut self, v: &WallView, open: Option<(&str, bool)>, current: usize, still: bool) -> TravelStep {
        match open {
            Some((id, false)) if id == self.work_id => return if self.found.is_some() { TravelStep::MarkOpen } else { TravelStep::Done },
            Some((_, false)) => return TravelStep::CloseOpen,
            Some((_, true)) => return TravelStep::Wait,
            None => {}
        }
        let Some((s, i)) = v.find_spine(&self.work_id, current) else {
            log::warn!("search: {} is on no shelf", self.work_id);
            return TravelStep::Done;
        };
        if s != current && !self.jumped {
            self.jumped = true;
            return TravelStep::Jump(s, i);
        }
        if s == current && still {
            return TravelStep::Open(s, i);
        }
        if still && self.jumped {
            return TravelStep::Done; // the wall was taken elsewhere on the way: let it be
        }
        TravelStep::Wait
    }
}

/// The open case follows its item after the shown spines changed (a new shelf, a filter, the
/// queue's spine coming or going), and a remembered switch its target; gone, it closes.
fn follow_open(open: &mut crate::open::Open, v: &WallView, id: &str, next_id: Option<&str>, now: f64) {
    let at = v.index_of(open.shelf, id);
    open.rebase(at);
    open.rebase_next(|s, _| next_id.and_then(|n| v.index_of(s, n)).map(|j| (s, j)));
    if at.is_none() {
        open.close(now);
    }
}

/// The albums shelf's first spine per letter, as shown (filtered or not), if it has a rail.
fn rail_first_of(v: &WallView) -> Option<[Option<usize>; 27]> {
    v.rows()
        .iter()
        .find(|r| r.kind == "albums")
        .and_then(|r| crate::overlays::rail::first_spines(&r.spines.iter().map(|s| s.item.clone()).collect::<Vec<_>>(), &v.settings().album_sort))
}

fn rail_takes(rail_shown: bool, m: &Metrics, x: f32, y: f32, bar_takes: bool) -> bool {
    !bar_takes && rail_shown && crate::overlays::rail::rect(m).contains(x, y)
}

/// The earliest of the wall's timed wakes, in ms from `now` (0 when one is overdue).
fn wake_in_ms(now: Instant, wakes: &[Option<Instant>]) -> Option<u64> {
    wakes.iter().flatten().min().map(|t| t.saturating_duration_since(now).as_millis() as u64)
}

/// Before an upload into a full shared array, drop the coldest pictures off screen to make room,
/// so a second array (~40 ms on the Pi 4) is not made in the middle of a gesture.
fn make_room(g: &mut Gpu, budget: &mut Budget, pictures: &mut Pictures, (w, h): (u32, u32), on_screen: &HashSet<u64>) {
    for _ in 0..8 {
        if g.free_layers(w, h) != Some(0) {
            return;
        }
        let Some(old) = budget.make_room(1, on_screen).pop() else { return };
        g.drop_image(old);
        pictures.forget(old);
    }
}

/// What the loop sleeps until: the next frame of an animation, and the one-off timed wakes.
struct Wakes {
    anim_at: Option<Instant>,
    /// A retry, the chrome hiding, the bench: what the test port reports as `wakeInMs`.
    timed: Vec<Option<Instant>>,
}

impl Wakes {
    fn all(&self) -> Vec<Option<Instant>> {
        let mut v = self.timed.clone();
        v.push(self.anim_at);
        v
    }
}

impl App {
    fn wakes(&mut self) -> Wakes {
        let at = |t: f64| self.live.started + Duration::from_secs_f64(t.max(0.0) / 1000.0);
        let open_wait = self.shell.as_ref().and_then(|s| s.wake_at()).map(at);
        let toast_goes = self.toast.as_ref().map(|t| at(t.expires_at()));
        let search_due = match (self.results.due_at(), self.song_search.due_at()) {
            (Some(a), Some(b)) => Some(at(a.min(b))),
            (a, b) => a.or(b).map(at),
        };
        Wakes { anim_at: self.anim_at, timed: vec![self.retry_at, self.chrome_at, self.bench_wake, self.pictures.next_retry(), self.titles.next_retry(), open_wait, toast_goes, self.bar_at, self.lyrics_at, search_due, self.rest_at, self.weather_at, self.clock_at, self.display_retry_at, self.waker_at, self.meter_stale_at, self.panel.as_ref().and_then(|p| p.next_poll()).map(|ms| self.live.started + Duration::from_secs_f64(ms.max(0.0) / 1000.0)), self.pair.as_ref().and_then(|o| o.next_poll()).map(|ms| self.live.started + Duration::from_secs_f64(ms.max(0.0) / 1000.0))] }
    }

    /// Open spine `i` of shelf `s` (F-38, F-39): its case, its detail, its faces' pictures.
    fn open_spine(&mut self, s: usize, i: usize) {
        let Some(v) = self.view.as_ref() else { return };
        let Some(item) = v.item(s, i).filter(|it| !it.bookend).cloned() else { return };
        let now = self.now_ms();
        let instant = v.settings().animation == "instant";
        let route = crate::detail::route(&item.id);
        let face = crate::cover::face_of(&route, None, &item, v.picture_id(s, i), self.player.current_album().as_deref(), &v.settings().theme);
        self.shell_faces = crate::views::face_jobs(&face, &self.m);
        self.shell_face = Some(face);
        self.wall.cancel();
        // every kind opens to its cover alone when Settings says so (the owner, 2026-10-27)
        let cover_only = v.settings().album_tracks_on_open == "off";
        let open = crate::open::Open::tap(s, i, &self.m, self.wall.scroll(s).x, now, instant).with_cover_only(cover_only);
        self.shell = Some(crate::views::Shell::new(open, route.clone(), item));
        self.shell_serial += 1;
        self.open_pose = None;
        self.fetch_detail(route);
        self.upload_jewel_statics();
        self.want();
        self.request();
    }

    /// Fetch every shelf again (only the newest answer is taken).
    fn refresh_shelf(&self) {
        spawn_fetch(self.http.clone(), self.proxy.clone(), bump(&self.shelf_seq));
    }

    /// Ask for an open view's detail on a thread of its own.
    fn fetch_detail(&self, route: crate::detail::Route) {
        let (h, p, serial, seq) = (self.http.clone(), self.proxy.clone(), self.shell_serial, bump(&self.detail_seq));
        let spawned = std::thread::Builder::new().name("detail".into()).spawn(move || {
            let result = crate::detail::fetch(&route, &h);
            let _ = p.send_event(AppEvent::Detail { serial, seq, result });
        });
        if let Err(e) = spawned {
            log::error!("no detail thread: {e}");
        }
    }

    /// The open case's faces are now `face`: the old pictures are dropped (review D: a face that
    /// changed while open leaked them), the new ones asked for.
    fn set_shell_face(&mut self, face: crate::cover::Face) {
        let jobs = crate::views::face_jobs(&face, &self.m);
        for id in self.shell_faces.ids().filter(|id| !jobs.ids().any(|n| n == *id)).collect::<Vec<_>>() {
            if let Some(g) = self.gpu.as_mut() {
                g.drop_image(id);
            }
            self.pictures.forget(id);
            self.titles.forget(id);
        }
        self.shell_faces = jobs;
        self.shell_face = Some(face);
        self.want();
    }

    /// Forget the open view's pictures that are not in `keep` (its live art changed, or it closed).
    fn drop_view_pics(&mut self, keep: &[crate::art::Job]) {
        for id in self.shell_view_pics.iter().map(|j| j.id).filter(|id| keep.iter().all(|k| k.id != *id)).collect::<Vec<_>>() {
            if let Some(g) = self.gpu.as_mut() {
                g.drop_image(id);
            }
            self.pictures.forget(id);
        }
    }

    /// An open station's schedule (with `schedule`) and history, each on its own thread (F7.1).
    fn fetch_station_parts(&self, id: u64, schedule: bool) {
        let jobs: &[bool] = if schedule { &[true, false] } else { &[false] };
        for &sched in jobs {
            let (h, p, serial) = (self.http.clone(), self.proxy.clone(), self.shell_serial);
            let spawned = std::thread::Builder::new().name("station".into()).spawn(move || {
                let part = if sched { crate::detail::StationPart::Schedule(crate::detail::fetch_schedule(id, &h)) } else { crate::detail::StationPart::History(crate::detail::fetch_history(id, &h)) };
                let _ = p.send_event(AppEvent::StationPart { serial, part });
            });
            if let Err(e) = spawned {
                log::error!("no station thread: {e}");
            }
        }
    }

    /// The case's joint shade and shadows, made for this cover size.
    fn upload_jewel_statics(&mut self) {
        if self.jewel_statics == Some(self.m.spine_h) {
            return;
        }
        if let Some(g) = self.gpu.as_mut() {
            g.upload(FRONT_MASK_ID, &crate::cover::face_mask(self.m.spine_h, self.m.spine_h, self.m.scale, true));
            g.upload(SPINE_MASK_ID, &crate::cover::face_mask(crate::cover::SPINE_FACE_W, self.m.spine_h, self.m.scale, false));
            g.upload(SHADOW_FRONT_ID, &crate::cover::shadow_picture(self.m.spine_h, self.m.spine_h));
            g.upload(SHADOW_SPINE_ID, &crate::cover::shadow_picture(crate::cover::SPINE_FACE_W, self.m.spine_h));
            g.upload(TRACK_FADE_ID, &crate::views::album::fade_image());
            self.jewel_statics = Some(self.m.spine_h);
        }
    }

    /// The fold is done: the shelf stays where the open left it, the case's pictures go, and a
    /// spine tapped outside it opens.
    fn finish_open(&mut self, next: crate::open::Next) {
        use crate::open::Next;
        let Some(sh) = self.shell.take() else { return };
        let hold = match next {
            Next::Closed { hold_scroll } => hold_scroll,
            Next::OpenNext(..) => self.open_pose.map(|p| p.scroll_x).or_else(|| self.wall.scroll_x(sh.open.shelf)).unwrap_or(0.0),
        };
        self.wall.set_scroll(sh.open.shelf, hold);
        for id in self.shell_faces.ids().collect::<Vec<_>>() {
            if let Some(g) = self.gpu.as_mut() {
                g.drop_image(id);
            }
            self.pictures.forget(id);
            self.titles.forget(id);
        }
        self.shell_faces = crate::views::FaceJobs::default();
        // the bar's live art stays: it is not the view's (stage 3 minor, review B)
        // the panels' covers stay too (final review minor: a case typing closed folded shut under
        // the results and took their covers with it)
        let mut keep: Vec<crate::art::Job> = self.player.live_art().filter(|_| self.player.has_current()).map(|p| bar_art_job(p, self.m.scale)).into_iter().collect();
        keep.extend(self.overlay_pics());
        self.drop_view_pics(&keep);
        self.shell_view_pics = keep;
        self.shell_face = None;
        self.open_pose = None;
        if let Next::OpenNext(s, i) = next {
            self.open_spine(s, i);
        }
        self.want();
        self.request();
    }

    /// A gesture while a view is open: the chrome first (it is above the case), then the case.
    fn open_gesture(&mut self, g: Gesture, podcasts: bool) {
        let now = self.now_ms();
        if let Gesture::Tap { x, y } = g {
            if let Some(a) = self.chrome.hit(x, y, &self.m, podcasts, !self.search.value.is_empty(), now) {
                self.act(a);
                self.request();
                return;
            }
        }
        let Some(pose) = self.open_pose else { return };
        let slot = match (g, self.view.as_ref(), self.shell.as_ref()) {
            (Gesture::Tap { x, y }, Some(v), Some(sh)) => v.hit_slot(&self.m, &self.wall, Some((sh.open.shelf, &pose)), x, y),
            _ => None,
        };
        let out = match self.shell.as_mut() {
            Some(sh) => sh.gesture(g, &self.m, &pose, now, &|_, _| slot),
            None => return,
        };
        self.view_out(out);
        self.request();
    }

    /// What a tap on the open view asked for.
    fn view_out(&mut self, out: crate::views::Out) {
        use crate::views::{Out, ViewTap};
        match out {
            Out::Nothing | Out::Close => {}
            Out::Tap(ViewTap::Retry) => {
                if let Some(r) = self.shell.as_ref().map(|s| s.route.clone()) {
                    self.fetch_detail(r);
                }
            }
            Out::Tap(ViewTap::Calls(tag, calls)) => self.calls.send(tag, calls),
            Out::Tap(ViewTap::Add(target)) => self.open_sheet(target),
            Out::Tap(ViewTap::Redraw | ViewTap::Toggle(_)) => self.request(),
        }
    }

    /// The Add sheet for `target`, and its playlists fetched.
    fn open_sheet(&mut self, target: crate::views::AddTarget) {
        self.sheet_serial += 1;
        self.sheet = Some(crate::overlays::sheet::AddSheet::new(target));
        let (h, p) = (self.http.clone(), self.proxy.clone());
        let spawned = std::thread::Builder::new().name("playlists".into()).spawn(move || {
            let r = h.get_json::<crate::server::model::PlaylistList>("/api/playlists");
            let _ = p.send_event(AppEvent::Playlists(r));
        });
        if let Err(e) = spawned {
            log::error!("no playlists thread: {e}");
        }
        self.request();
    }

    /// What a tap on the sheet asked for.
    fn sheet_tap(&mut self, t: crate::overlays::sheet::SheetTap) {
        use crate::calls::{Call, CallTag};
        use crate::overlays::sheet::SheetTap;
        let Some(target) = self.sheet.as_ref().map(|s| s.target.clone()) else { return };
        match t {
            SheetTap::Close => self.sheet = None,
            // fire and close: the socket's state carries the new queue (F4.2)
            SheetTap::Queue(at) => {
                self.calls.send(CallTag::None, vec![Call::Queue { work_id: target.work_id, kind: target.kind, at: at.into() }]);
                self.sheet = None;
            }
            SheetTap::AddTo { id, name } => self.calls.send(CallTag::SheetAdd { name, sheet: self.sheet_serial }, vec![Call::AddToPlaylist { id, work_id: target.work_id, kind: target.kind }]),
            SheetTap::NewPlaylist => {
                if let Some(sh) = self.sheet.as_mut() {
                    sh.open_form();
                }
                self.focus_on(Focus::NewPlaylist); // autoFocus
            }
            SheetTap::NameField(x) => {
                if let Some(sh) = self.sheet.as_mut() {
                    let laid = self.text.layout(&sh.name.value, &crate::overlays::sheet::AddSheet::name_style(), None);
                    let at = x - sh.name_rect().x - crate::overlays::sheet::NAME_PAD + sh.name.scroll();
                    sh.name.caret = sh.name.caret_at(&laid, at);
                    sh.name.sel = None;
                }
                self.focus_on(Focus::NewPlaylist);
            }
            SheetTap::Create => self.create_playlist(),
        }
        self.request();
    }

    /// The destination button's words, or `None` with nothing to choose (F6.3, F6.4).
    fn picker_label(&self) -> Option<String> {
        use crate::overlays::destinations::{label, worth_showing};
        worth_showing(&self.picker.list).then(|| label(&self.picker.list))
    }

    /// Ask for the destinations when they are wanted: a track on the player, the welcome showing,
    /// the menu open (F6.2).
    fn poll_destinations(&mut self) {
        let now = self.now_ms();
        // kept whenever there is a track, every 30 s as the web's picker does, so the pill is there
        // when the bar comes up rather than appearing as it slides in (stage 3 minor, review C)
        let wanted = self.picker.open || self.welcome.is_some() || self.player.has_current();
        if !self.picker.due(now, wanted) {
            return;
        }
        let (h, p) = (self.http.clone(), self.proxy.clone());
        let spawned = std::thread::Builder::new().name("destinations".into()).spawn(move || {
            let r = h.get_json::<crate::overlays::destinations::DestinationList>("/api/destinations");
            if let Err(e) = &r {
                log::warn!("destinations: {e}");
            }
            let _ = p.send_event(AppEvent::Destinations(r.ok()));
        });
        if let Err(e) = spawned {
            log::error!("no destinations thread: {e}");
        }
    }

    /// A song's lyrics, on a worker; a failure or no route is none.
    fn fetch_lyrics(&mut self, work: String) {
        let (h, p) = (self.http.clone(), self.proxy.clone());
        let spawned = std::thread::Builder::new().name("lyrics".into()).spawn(move || {
            let path = format!("/api/lyrics/{}", crate::server::http::enc(&work));
            let data = h.get_json::<crate::lyrics::LyricsAnswer>(&path).ok().and_then(|a| a.lyrics);
            let _ = p.send_event(AppEvent::Lyrics { work, data });
        });
        if let Err(e) = spawned {
            log::error!("no lyrics thread: {e}");
        }
    }

    /// Send the choice.
    fn choose_destination(&mut self, id: String) {
        let (h, p) = (self.http.clone(), self.proxy.clone());
        let spawned = std::thread::Builder::new().name("destination".into()).spawn(move || {
            let r = h.post_saying_why("/api/player/destination", &serde_json::json!({ "id": id }));
            let _ = p.send_event(AppEvent::DestinationChosen(r));
        });
        if let Err(e) = spawned {
            log::error!("no destination thread: {e}");
            self.picker.chosen(Err(None));
        }
    }

    fn close_picker(&mut self) {
        self.picker.close();
        self.picker_menu = None;
        let now = self.now_ms();
        // a finger still on the bar keeps it held (stage 3 minor, review C)
        if self.bar_touch == crate::bar::BarTouch::None {
            self.bar.hold(false, now);
        }
        self.request();
    }

    /// What a touch at (x, y) is, bar-wise: nothing under the Add sheet; the lyrics panel riding on
    /// the shown bar is the bar's.
    fn bar_target(&self, x: f32, y: f32, now: f64) -> crate::bar::BarTouch {
        if self.sheet.is_some() {
            return crate::bar::BarTouch::None;
        }
        let panel = self.lyrics.showing().then(|| crate::lyrics::panel_at(&self.m, 1.0));
        crate::bar::touch_target_with(&self.bar, &self.m, self.player.has_current(), !self.player.is_live(), panel, x, y, now)
    }

    /// The pressed bar control lets go: it eases back to its size (F3.9).
    fn release_bar_press(&mut self) {
        let now = self.now_ms();
        if let Some(p) = &mut self.bar_pressed {
            p.release(now);
        }
    }

    /// A finger down on the shown bar: the scrub and the volume take it from here; a button squashes.
    fn bar_press(&mut self, x: f32, y: f32) {
        use crate::overlays::player::BarHit;
        self.bar_press_x = x;
        self.bar_pressed = None;
        match crate::overlays::player::hit(&self.bar_layout, x, y, &self.player) {
            Some(BarHit::Scrub(r)) => {
                let dur = self.player.duration_s().unwrap_or(0.0);
                self.scrub.down(x, r, dur, self.player.current_work_id()); // F4.4
            }
            Some(BarHit::Volume(r)) if !self.player.volume_fixed() => self.vol.down(x, r),
            Some(BarHit::Call(_) | BarHit::Mute | BarHit::Lyrics | BarHit::Destination) => {
                let now = self.now_ms();
                self.bar_pressed = crate::overlays::player::pressed_at(&self.bar_layout, x, y).map(|id| crate::overlays::player::Press::new(id, now));
            }
            _ => {}
        }
    }

    /// The rest of a touch on the bar: the scrub and the volume follow the finger and send on lift;
    /// a tap on a button does what it says (F4, F5).
    fn bar_gesture(&mut self, g: Gesture, now: f64) {
        use crate::calls::{Call, CallTag};
        use crate::overlays::player::BarHit;
        match g {
            Gesture::DragH { dx } => {
                self.scrub.move_to(self.bar_press_x + dx);
                self.vol.move_to(self.bar_press_x + dx);
                self.release_bar_press();
            }
            // a swipe down on the bar tucks it at once, rather than its 5 s (the owner, 2026-10-27)
            Gesture::DragV { dy } => {
                self.release_bar_press();
                if dy >= crate::chrome::SWIPE_PX && self.bar.shown(now) {
                    self.scrub.cancel();
                    self.vol.cancel();
                    self.bar.hide_now(now);
                    self.request();
                }
            }
            Gesture::Tap { x, y } => {
                if self.scrub.active() || self.vol.active() {
                    self.bar_lift(now);
                } else {
                    match crate::overlays::player::hit(&self.bar_layout, x, y, &self.player) {
                        Some(BarHit::Call(c)) => self.calls.send(CallTag::None, vec![c]),
                        Some(BarHit::Lyrics) => self.lyrics.toggle(),
                        Some(BarHit::Destination) => {
                            if let Some(anchor) = self.bar_layout.get("np-destination-button") {
                                self.picker_up = true;
                                self.picker.toggle(anchor);
                                self.poll_destinations();
                            }
                        }
                        // F5.3: remember the level and go to 0, or back
                        Some(BarHit::Mute) if !self.player.volume_fixed() => {
                            let level = self.mute.toggle(self.player.volume());
                            self.calls.send(CallTag::None, vec![Call::Volume { level }]);
                        }
                        _ => {}
                    }
                }
            }
            Gesture::EndH { .. } | Gesture::EndV { .. } => self.bar_lift(now),
            Gesture::Press { .. } => {}
        }
    }

    /// The finger lifted from the scrub or the volume: one seek, or the last level.
    fn bar_lift(&mut self, now: f64) {
        use crate::calls::{Call, CallTag};
        if let Some(position_s) = self.scrub.up_at(now) {
            self.calls.send(CallTag::None, vec![Call::Seek { position_s }]);
        }
        if let Some(level) = self.vol.up(now) {
            self.calls.send(CallTag::None, vec![Call::Volume { level }]);
        }
    }

    /// Escape: close what is open, topmost first; false when nothing was.
    // ---- text fields and the wall keyboard ----

    /// A finger on the keyboard: its key acts as it goes down (ruling 6), and the rest of the
    /// touch is the keyboard's. True when the keyboard took it.
    fn keyboard_pointer(&mut self, phase: Phase, p: &Pointer) -> bool {
        use crate::keyboard::Route;
        let who = (if p.source == Source::Touch { 1 } else { 0 }, p.id);
        let on_panel = crate::keyboard::panel(&self.m).contains(p.x, p.y);
        let key = if phase == Phase::Down && on_panel { crate::keyboard::hit(&self.m, self.kb.layer, p.x, p.y).map(|k| k.kind) } else { None };
        match self.kb_touches.route(phase, who, on_panel, self.kb.shown(), key) {
            Route::Pass => false,
            Route::Taken => {
                self.request();
                true
            }
            Route::Press(k) => {
                self.key_press(k);
                self.request();
                true
            }
        }
    }

    /// Is (x, y) on the field that has focus?
    fn on_focused_field(&self, x: f32, y: f32) -> bool {
        let podcasts = self.view.as_ref().is_some_and(|v| v.settings().podcasts);
        match self.focus {
            Some(Focus::Search) => self.chrome.shown(self.now_ms()) && crate::chrome::search_rect(podcasts).contains(x, y),
            Some(Focus::NewPlaylist) => self.sheet.as_ref().is_some_and(|s| s.name_rect().contains(x, y)),
            Some(Focus::Panel(id)) => self.panel.as_ref().is_some_and(|p| p.laid().and_then(|l| l.field(id)).is_some_and(|(r, _, _)| r.contains(x, y + p.list.offset()))),
            None => false,
        }
    }

    fn focus_on(&mut self, f: Focus) {
        self.focus = Some(f);
        let now = self.now_ms();
        self.kb.follow(true, now);
        self.chrome.keep_while(f == Focus::Search, now);
        self.request();
    }

    /// No field has focus, and the keyboard goes.
    fn blur(&mut self) {
        self.focus = None;
        let now = self.now_ms();
        self.kb.follow(false, now);
        self.chrome.keep_while(false, now);
        self.kb_touches.clear();
        self.request();
    }

    /// The focused field, if it is still there.
    fn focused_field(&mut self) -> Option<&mut Field> {
        match self.focus? {
            Focus::Search => Some(&mut self.search),
            Focus::NewPlaylist => self.sheet.as_mut().filter(|s| s.has_form()).map(|s| &mut s.name),
            Focus::Panel(id) => panel_field(self.panel.as_mut(), id),
        }
    }

    /// A wall keyboard key on the focused field.
    fn key_press(&mut self, k: KeyKind) {
        let mut kb = std::mem::take(&mut self.kb);
        let out = kb.press(k, self.focused_field());
        self.kb = kb;
        self.key_out(out);
    }

    /// The New playlist form's Create (or Go): a blank name is said so; else the playlist is made
    /// and added to on a thread, and the answer closes the sheet or says what went wrong.
    fn create_playlist(&mut self) {
        let Some(sh) = self.sheet.as_mut() else { return };
        let name = match crate::overlays::sheet::name_to_create(&sh.name.value) {
            Ok(_) if !sh.begin_create() => return, // one in flight (review D minor)
            Ok(n) => n,
            Err(e) => {
                sh.set_error(Some(e));
                self.request();
                return;
            }
        };
        let (h, p, target, serial) = (self.http.clone(), self.proxy.clone(), sh.target.clone(), self.sheet_serial);
        let _ = std::thread::Builder::new().name("new-playlist".into()).spawn(move || {
            let send = |path: &str, body: &serde_json::Value| h.send("POST", path, Some(body));
            let result = crate::overlays::sheet::create_and_add(&send, &name, &target);
            let _ = p.send_event(AppEvent::PlaylistCreated { sheet: serial, result });
        });
    }

    fn key_out(&mut self, out: KeyOut) {
        match out {
            KeyOut::Edited => self.field_changed(),
            KeyOut::Enter => self.field_enter(),
            KeyOut::Hide => self.blur(),
            KeyOut::None => {}
        }
        self.request();
    }

    /// The focused field's value changed.
    fn field_changed(&mut self) {
        match self.focus {
            Some(Focus::Search) => self.query_edited(),
            Some(Focus::NewPlaylist) => {
                if let Some(sh) = self.sheet.as_mut() {
                    sh.edited();
                }
            }
            Some(Focus::Panel(id)) => {
                if let Some(p) = self.panel.as_mut() {
                    p.edited(id);
                }
            }
            None => {}
        }
    }

    /// A field whose panel has gone takes focus, and the keyboard, with it (F12.1).
    fn sync_focus(&mut self) {
        // (a panel's field is looked for without marking the panel changed: this runs every frame)
        let there = match self.focus {
            Some(Focus::Panel(id)) => self.panel.as_ref().is_some_and(|p| p.has_field(id)),
            _ => self.focused_field().is_some(),
        };
        if focus_gone(self.focus, there) {
            self.blur();
        }
    }

    /// The search box's value changed (typed, cleared): the shelves follow, and an open album
    /// closes, folding back (F-08; ruling 2: the web drops it at once).
    fn query_edited(&mut self) {
        let q = self.search.value.clone();
        let now = self.now_ms();
        query_closes(self.shell.as_mut().map(|sh| &mut sh.open), &mut self.travel, now);
        self.artist = None; // F-08: a query change clears the artist
        self.set_query(&q);
    }

    /// Go, or Enter on a real keyboard: the search box does nothing with it (an input of type
    /// search); the playlist name creates it.
    fn field_enter(&mut self) {
        match self.focus {
            Some(Focus::NewPlaylist) => self.create_playlist(),
            Some(Focus::Panel(id)) => {
                let fx = self.panel.as_mut().map(|p| p.enter(id)).unwrap_or_default();
                self.panel_effects(fx);
            }
            _ => {}
        }
    }

    /// Text from a real keyboard or the test port into the focused field (ruling 7).
    fn type_text(&mut self, s: &str) {
        let s: String = s.chars().filter(|c| !c.is_control()).collect();
        if s.is_empty() {
            return;
        }
        let out = match self.focused_field() {
            Some(f) => {
                f.insert(&s);
                KeyOut::Edited
            }
            None => KeyOut::None,
        };
        self.key_out(out);
    }

    /// A named key from a real keyboard or the test port. True if the focused field took it.
    fn field_key(&mut self, key: &str) -> bool {
        if self.focus.is_none() {
            return false;
        }
        match key {
            "Backspace" => self.key_press(KeyKind::Backspace),
            "Enter" => self.key_press(KeyKind::Enter),
            _ => return false,
        }
        true
    }

    /// An arrow, Home or End, from the keyboard or the test port: Settings' slider, last pressed,
    /// steps by it (review A); otherwise ↑/↓ move between shelves. Whether it did anything.
    fn arrow_key(&mut self, k: &str) -> bool {
        if let Some(p) = self.panel.as_mut() {
            let now = self.live.started.elapsed().as_secs_f64() * 1000.0;
            let fx = p.slider_key(k, now);
            if !fx.is_empty() {
                self.panel_effects(fx);
                return true;
            }
        }
        // the pairing QR covers the wall (review C)
        if self.pair.is_some() || !arrows_move_shelves(covering(self.results_shown(), self.artist.is_some(), self.sheet.is_some(), self.panel.is_some(), self.rest_covers()), self.focus.is_some()) {
            return false;
        }
        match k {
            "ArrowDown" => self.wall.key_down(),
            "ArrowUp" => self.wall.key_up(),
            _ => return false,
        }
        true
    }

    fn escape(&mut self) -> bool {
        // the pairing QR has no Escape (the web's), and nothing under it is reached (final review)
        if self.pair.is_some() {
            return true;
        }
        // Settings has no Escape of its own (the web's); it closes its open picker, and nothing
        // under it is reached (ruling 1)
        if let Some(p) = self.panel.as_mut().filter(|p| p.kind() == crate::panels::PanelKind::Settings) {
            let close = if p.picker().is_some() {
                Some(crate::settings::SetTap::PickClose)
            } else if p.lightbox_job(1).is_some() {
                Some(crate::settings::SetTap::LightboxClose)
            } else {
                None
            };
            if let Some(t) = close {
                let fx = p.tap(crate::panels::PanelTap::Settings(t));
                self.panel_effects(fx);
                self.want();
                self.request();
            }
            return true;
        }
        let plan = escape_plan(EscapeState {
            picker: self.picker.open,
            sheet: self.sheet.is_some(),
            panel: self.panel.is_some(),
            search_focused: self.focus == Some(Focus::Search),
            artist: self.artist.is_some(),
            travel: self.travel.is_some(),
            album: self.shell.as_ref().is_some_and(|sh| !sh.open.is_closing()),
        });
        let now = self.now_ms();
        for step in &plan {
            match step {
                EscapeStep::ClosePicker => self.close_picker(),
                EscapeStep::CloseSheet => {
                    if let Some(t) = self.sheet.as_mut().and_then(|s| s.key("Escape")) {
                        self.sheet_tap(t);
                    }
                }
                EscapeStep::ClearSearch => {
                    // the query goes, and so do focus and the keyboard (F-08)
                    search_escape(&mut self.search, &mut self.focus);
                    self.kb.follow(false, now);
                    self.chrome.keep_while(false, now);
                    self.kb_touches.clear();
                    self.set_query("");
                }
                EscapeStep::ClosePanel => self.close_panel(),
                EscapeStep::CloseArtist => {
                    self.artist = None;
                    self.want();
                }
                EscapeStep::CancelTravel => self.travel = None,
                EscapeStep::CloseAlbum => {
                    if let Some(sh) = self.shell.as_mut() {
                        sh.escape(now);
                    }
                }
            }
        }
        self.request();
        !plan.is_empty() || self.shell.is_some()
    }

    fn request(&mut self) {
        if let Some(w) = &self.window {
            self.request_at.get_or_insert_with(Instant::now);
            w.request_redraw();
        }
    }

    fn pointer(&mut self, phase: Phase, p: Pointer) {
        if !self.filter.accept(phase, &p) {
            return;
        }
        self.pending_input.get_or_insert_with(Instant::now);
        // Behind the splash there is nothing to touch yet (the web shows only <Loading/>).
        if self.splash_was_up {
            return;
        }
        // someone is there (F13.3); while the wall rests, the finger is the rest view's alone, and
        // its lift wakes the wall (F14.6)
        let now = self.now_ms();
        if phase == Phase::Down {
            self.resting.touched(now);
        }
        let who = (if p.source == Source::Touch { 1 } else { 0 }, p.id);
        match self.waker.route_at(phase, who, self.rest != crate::rest::Rest::Awake, p.t) {
            WakeRoute::Pass => {}
            // nothing on screen changes (a test port's reading asks its own frame, review C)
            WakeRoute::Swallow => return,
            WakeRoute::Wake => {
                self.resting.touched(now);
                self.update_rest();
                return;
            }
        }
        // the wall keyboard is above everything, and a finger on it is all its own (F12.1)
        if self.keyboard_pointer(phase, &p) {
            return;
        }
        // the pairing QR is over the wall, the panels and the bar (z-panel, full screen)
        if self.pair_pointer(phase, &p) {
            return;
        }
        // a finger on Settings' slider is the slider's to its lift (touch-action: none); not under
        // the keyboard, an open picker or the toast, which own their touches (review A)
        if self.slider_pointer(phase, &p) {
            return;
        }
        // a finger on a health chart reads it off as it goes across; it goes on to the page too
        self.chart_pointer(phase, &p);
        // a touch while an album is on its way: the person has taken the wall, it is called off
        // (final review minor: their own taps were undone by it)
        if phase == Phase::Down {
            self.travel = None;
        }
        // a touch anywhere but the focused field moves focus off it, and goes on (ruling 5)
        if down_blurs(phase, self.focus.is_some(), self.on_focused_field(p.x, p.y)) {
            self.blur();
        }
        // The rail takes the finger that comes down on it, and keeps it as it slides off (pointer
        // capture); other fingers go on to the wall. The rail is above the chrome, as on the web.
        let now_ms = self.now_ms();
        // no rail while something is open (F-40)
        let sides_hidden = side_controls_hidden(self.shell.as_ref().map(|sh| &sh.open));
        let on_rail = !sides_hidden && self.artist.is_none() && self.panel.is_none() && rail_takes(self.rail_first.is_some(), &self.m, p.x, p.y, self.bar_target(p.x, p.y, now_ms) != crate::bar::BarTouch::None);
        match self.rail_cap.route(phase, p.source, p.id, on_rail, now_ms) {
            crate::overlays::rail::Route::Rail => {
                if let Some(a) = self.rail_first.and_then(|first| self.rail.touch(&self.m, &first, p.y, now_ms)) {
                    self.act(a);
                }
                self.request();
                return;
            }
            crate::overlays::rail::Route::Release => {
                self.rail.release(now_ms);
                self.request();
                return;
            }
            crate::overlays::rail::Route::Lost => {
                self.rail.release(now_ms);
                self.request();
            }
            crate::overlays::rail::Route::Pass => {}
        }
        // A pointer moving over the shelf hovers, a finger too (F-37: pointermove); a lifted finger
        // leaves. A still tap lifts nothing.
        match (phase, p.source) {
            // nothing hovers under a panel (review A: the hidden shelf animated its lift)
            (Phase::Move, _) if self.panel.is_none() && self.rest == crate::rest::Rest::Awake => self.hover_x = Some(p.x),
            (Phase::Up | Phase::Cancel, Source::Touch) => self.hover_x = None,
            _ => {}
        }
        if phase == Phase::Cancel {
            self.wall.cancel();
            if let Some(sh) = self.shell.as_mut() {
                sh.cancel_press(); // review D: the squash stuck
            }
            // a cancelled touch on the bar seeks nothing (F4.4) and lets the bar go
            self.scrub.cancel();
            self.vol.cancel(); // review C: a drag left armed ate the next tap
            self.release_bar_press();
            self.picker_touch = false;
            if self.bar_touch != crate::bar::BarTouch::None {
                self.bar.hold(false, self.now_ms());
                self.bar_touch = crate::bar::BarTouch::None;
            }
        }
        let podcasts = self.view.as_ref().is_some_and(|v| v.settings().podcasts);
        let was_swallowing = self.chrome.swallowing();
        match phase {
            Phase::Down if covering(self.results_shown(), self.artist.is_some(), self.sheet.is_some(), self.panel.is_some(), self.rest_covers()).chrome_press() => self.chrome.press(p.x, p.y, podcasts, !self.search.value.is_empty(), self.now_ms()),
            // a swipe up on the chrome hides it at once (the owner, 2026-10-27); what the shelf had begun
            // to make of the finger is let go
            Phase::Move if self.chrome.swipe_to(p.y, self.now_ms()) => {
                self.wall.cancel();
                self.request();
            }
            Phase::Up | Phase::Cancel => self.chrome.release(self.now_ms()),
            _ => {}
        }
        // a scrub or volume drag follows the finger's x whatever axis the recogniser locked to: a
        // drag that set off vertically stopped following, then seeked where it landed (stage 3 minors)
        if phase == Phase::Move && self.bar_touch == crate::bar::BarTouch::Bar && (self.scrub.active() || self.vol.active()) {
            self.scrub.move_to(p.x);
            self.vol.move_to(p.x);
            self.release_bar_press();
            self.request();
        }
        let g = self.recog.on(phase, &p);
        // the rest of a touch that swiped the chrome away is the swipe's
        if self.chrome.swallowing() || (was_swallowing && matches!(phase, Phase::Up | Phase::Cancel)) {
            return;
        }
        let Some(g) = g else {
            if matches!(phase, Phase::Up | Phase::Cancel) {
                self.dragging = false;
                self.request();
            }
            return;
        };
        // the toast is above everything (z-sheet): a touch that starts on it is all its own
        if let Gesture::Press { x, y } = g {
            self.toast_held = self.toast.as_ref().is_some_and(|t| t.covers(x, y));
            // a press on the toast over Settings blurs an armed button there (review A)
            if self.toast_held {
                if let Some(p) = self.panel.as_mut() {
                    p.touch(None);
                }
            }
        }
        if self.toast_held {
            if let Gesture::Tap { x, y } = g {
                if let Some((tag, calls)) = self.toast.as_ref().and_then(|t| t.hit(x, y)) {
                    self.calls.send(tag, calls);
                    self.toast = None;
                }
            }
            if matches!(g, Gesture::Tap { .. } | Gesture::EndH { .. } | Gesture::EndV { .. }) {
                self.toast_held = false;
            }
            self.request();
            return;
        }
        // a new touch: a drag whose lift was lost ends here, sending nothing more (review C)
        if let Gesture::Press { .. } = g {
            self.scrub.cancel();
            self.vol.cancel();
        }
        // then the open destination picker (z 40 in the bar): every touch is its own; one that
        // lands outside it closes it (F6.9). Nothing opens over it while it is open (a touch is its
        // own), so only the QR and the toast can be over it, and they took the touch above
        // (OVER_THE_BAR)
        if let Gesture::Press { x, y } = g {
            self.picker_touch = self.picker.open;
            if let Some(m) = self.picker_menu.as_ref().filter(|_| self.picker.open) {
                if m.tap(x, y, self.picker.anchor) == crate::overlays::destinations::MenuTap::Outside {
                    self.close_picker();
                }
            }
        }
        if self.picker_touch {
            if let (Gesture::Tap { x, y }, Some(m)) = (g, self.picker_menu.as_ref().filter(|_| self.picker.open)) {
                use crate::overlays::destinations::MenuTap;
                match m.tap(x, y, self.picker.anchor) {
                    MenuTap::Row(id) => {
                        if let Some(id) = self.picker.choose(&id) {
                            self.choose_destination(id);
                        }
                    }
                    MenuTap::Button => self.close_picker(),
                    MenuTap::Inside | MenuTap::Outside => {}
                }
            }
            if matches!(g, Gesture::Tap { .. } | Gesture::EndH { .. } | Gesture::EndV { .. }) {
                self.picker_touch = false;
            }
            self.request();
            return;
        }
        // a panel is above the bar and the chrome (z-panel): every gesture is its own
        if self.panel.is_some() {
            self.panel_gesture(g);
            return;
        }
        // the artist view is above the bar and the chrome (z-panel): every gesture is its own
        if self.artist.is_some() {
            self.artist_gesture(g);
            return;
        }
        // then the player bar (z-control, above the open view): a touch that starts on it is its own
        if let Gesture::Press { x, y } = g {
            let now = self.now_ms();
            self.bar.new_touch(self.bar_touch, now); // a hold whose lift was lost lets go
            self.bar_touch = self.bar_target(x, y, now);
            if self.bar_touch == crate::bar::BarTouch::Bar {
                self.bar.press(now);
                self.bar.hold(true, now);
                self.bar_press(x, y);
            }
        }
        if self.bar_touch != crate::bar::BarTouch::None {
            let now = self.now_ms();
            if self.bar_touch == crate::bar::BarTouch::Bar {
                self.bar_gesture(g, now);
            }
            if matches!(g, Gesture::Tap { .. } | Gesture::EndH { .. } | Gesture::EndV { .. }) {
                if let (Gesture::Tap { .. }, crate::bar::BarTouch::Handle) = (g, self.bar_touch) {
                    self.bar.show(now); // F8.4
                }
                // the open picker holds the bar up (ruling 7)
                self.bar.hold(self.picker.open && self.picker_up, now);
                self.bar_touch = crate::bar::BarTouch::None;
                self.release_bar_press();
            }
            self.request();
            return;
        }
        // then the Add sheet, whose scrim covers the rest: every gesture is its own
        if self.sheet.is_some() {
            if let Some(t) = self.sheet.as_mut().and_then(|s| s.gesture(&g)) {
                self.sheet_tap(t);
            }
            self.request();
            return;
        }
        // then rich search's results, over the shelf (and a case folding away under them)
        if self.results_shown() {
            self.results_gesture(g, podcasts);
            return;
        }
        if self.shell.is_some() {
            self.open_gesture(g, podcasts);
            return;
        }
        match g {
            Gesture::DragH { .. } | Gesture::DragV { .. } => self.dragging = true,
            Gesture::EndH { .. } | Gesture::EndV { .. } => self.dragging = false,
            Gesture::Tap { x, y } => {
                // the chrome, then the overlays, then the wall
                let now_ms = self.now_ms();
                let over = self
                    .chrome
                    .hit(x, y, &self.m, podcasts, !self.search.value.is_empty(), now_ms)
                    .or_else(|| self.welcome.as_ref().and_then(|w| w.hit(x, y)))
                    .or_else(|| crate::overlays::switcher::hit(&self.tabs, x, y));
                if let Some(a) = over {
                    self.act(a);
                } else if let Some((s, i)) = self.view.as_ref().and_then(|v| v.hit_slot(&self.m, &self.wall, None, x, y)).filter(|_| self.wall.tap_opens()) {
                    self.open_spine(s, i); // F-38
                }
            }
            Gesture::Press { .. } => {}
        }
        self.wall.on(g, &self.m);
        self.request();
    }

    /// Rasterise the glyphs the overlays will draw (the chrome's emoji are slow to make), into
    /// a scene that is thrown away.
    fn prewarm(&mut self) {
        let mut scratch = Scene::new(BG);
        let mut gpu = self.gpu.as_mut();
        for b in crate::chrome::buttons(true) {
            crate::ui::centred(&mut scratch, &mut self.text, gpu.as_deref_mut(), b.glyph, &crate::ui::style(24.0, 400, crate::ui::FG), 0.0, 0.0);
        }
        let letters: String = crate::overlays::rail::LETTERS.iter().collect();
        for size in [17.0, 9.0] {
            crate::ui::centred(&mut scratch, &mut self.text, gpu.as_deref_mut(), &letters, &crate::ui::style(size, 700, crate::ui::FG), 0.0, 0.0);
        }
        crate::ui::centred(&mut scratch, &mut self.text, gpu.as_deref_mut(), "0123456789", &crate::ui::style(15.0, 400, crate::ui::FG), 0.0, 0.0);
        // the player bar's emoji are slow to make the first time (ruling 9)
        for (g, size) in [("🔊", 20.0), ("🔇", 20.0), ("🔈", 20.0), ("🖥", 20.0)] {
            crate::ui::centred(&mut scratch, &mut self.text, gpu.as_deref_mut(), g, &crate::ui::style(size, 400, crate::ui::FG), 0.0, 0.0);
        }
        // the wall keyboard's labels, each in the style it is drawn in (review B minor)
        for (l, st) in crate::keyboard::every_label() {
            crate::ui::centred(&mut scratch, &mut self.text, gpu.as_deref_mut(), &l, &st, 0.0, 0.0);
        }
        self.prewarmed = true;
    }

    /// The bench keeps frames coming, except while it waits on an idle wall.
    fn bench_forces(&self) -> bool {
        // until an idle stretch has begun (it starts on a frame, and sets its own wake-up)
        self.bench.as_ref().is_some_and(|b| !matches!(b.steps.front(), Some(Step::Idle(_))) || b.idle_from.is_none())
    }

    /// Do what an overlay asked for.
    fn act(&mut self, a: crate::overlays::Action) {
        use crate::overlays::Action;
        let shelf_of = |kind: &str| self.view.as_ref().and_then(|v| v.rows().iter().position(|r| r.kind == kind));
        match a {
            Action::ShowShelf(i) => self.wall.jump_to(i, 0, &self.m),
            Action::JumpAlbums(i) => {
                if let Some(s) = shelf_of("albums") {
                    self.wall.jump_to(s, i, &self.m);
                }
            }
            // the view is in before the welcome can be drawn, so there is no renderer to wait for
            Action::GoToRadio => {
                if let Some(s) = shelf_of("radio") {
                    self.wall.jump_to(s, 0, &self.m);
                }
            }
            Action::Surprise => {
                let h = self.http.clone();
                let _ = std::thread::Builder::new().name("surprise".into()).spawn(move || {
                    if let Err(e) = h.post("/api/player/surprise") {
                        log::warn!("surprise: {e}");
                    }
                });
            }
            Action::RevealChrome => self.chrome.reveal(self.now_ms()),
            Action::FocusSearch(x) => {
                // the caret where the finger is, along the line as it is scrolled
                let laid = self.text.layout(&self.search.value, &crate::chrome::search_style(1.0), None);
                let podcasts = self.view.as_ref().is_some_and(|v| v.settings().podcasts);
                let at = x - crate::chrome::search_rect(podcasts).x - crate::chrome::SEARCH_TEXT_PAD + self.search.scroll();
                self.search.caret = self.search.caret_at(&laid, at);
                self.search.sel = None;
                self.focus_on(Focus::Search);
            }
            Action::ClearSearch => {
                self.search.clear();
                self.query_edited();
            }
            Action::Destinations => {
                if let Some(anchor) = self.welcome.as_ref().and_then(|w| w.speaker()) {
                    self.picker_up = false;
                    self.picker.toggle(anchor);
                    self.poll_destinations();
                }
            }
            Action::OpenPanel(kind) => self.open_panel(kind),
            Action::Pairing => {
                self.pair_serial += 1;
                let (o, asks) = crate::overlays::pairing::PairOverlay::open(self.pair_serial);
                self.pair = Some(o);
                asks.into_iter().for_each(|a| self.pair_request(a));
            }
        }
        self.request();
    }

    fn now_s(&self) -> f64 {
        self.live.started.elapsed().as_secs_f64()
    }

    /// The pictures wanted now; `still` when nothing is moving (then it fetches ahead).
    fn now_ms(&self) -> f64 {
        self.live.started.elapsed().as_secs_f64() * 1000.0
    }

    fn still(&self) -> bool {
        !self.dragging && self.wall.still()
    }

    /// The pictures wanted now, ahead of time when nothing moves; with them the board's wood and
    /// the playing sleeve's colour until they have come.
    /// What the search box holds now (F-08). In classic mode the shelves are filtered by it and
    /// the rail counts what is left; in rich mode they stay whole.
    fn set_query(&mut self, query: &str) {
        if self.query == query {
            return;
        }
        self.query = query.to_string();
        let q = self.query.clone();
        self.rows_change(|v| v.set_query(crate::search::shelf_query(v.settings().rich_search, &q)));
        let classic = self.view.as_ref().map(|v| crate::search::shelf_query(v.settings().rich_search, &q).to_string()).unwrap_or_default();
        let now = self.now_ms();
        self.song_search.want(&classic, now);
        self.follow_results();
        self.request();
    }

    /// Rich search: the results follow the query (classic mode has none).
    fn follow_results(&mut self) {
        let rich = self.view.as_ref().is_some_and(|v| v.settings().rich_search);
        let q = crate::overlays::search_results::query_for(rich, &self.query).to_string();
        if self.results.query == q {
            return;
        }
        let now = self.now_ms();
        self.results.want(&q, now);
        self.results_laid();
    }

    /// The results' rows for what is found now, and the pictures they want.
    fn results_laid(&mut self) {
        self.results_rows = crate::overlays::search_results::layout(&self.m, &self.results.data);
        self.results.list.set_content(crate::overlays::search_results::content_h(&self.results_rows), self.m.h);
        self.want();
        self.request();
    }

    /// The results' panel is up: rich, a query, nothing open (a case folding away under it aside).
    fn results_shown(&self) -> bool {
        self.results.shown() && self.artist.is_none() && self.shell.as_ref().is_none_or(|sh| sh.open.is_closing())
    }

    /// Fetch the query typing has paused on, if its 200 ms are up.
    fn search_due(&mut self) {
        if let Some((seq, query)) = self.song_search.due(self.now_ms()) {
            let (h, p) = (self.http.clone(), self.proxy.clone());
            let _ = std::thread::Builder::new().name("song-search".into()).spawn(move || {
                let answer = h.get_json::<crate::server::model::SearchAnswer>(&format!("/api/search?q={}", crate::server::http::enc(&query)));
                if let Err(e) = &answer {
                    log::warn!("song search: {e}");
                }
                let _ = p.send_event(AppEvent::SongHits { seq, query, answer: answer.ok() });
            });
        }
        let Some((seq, q)) = self.results.due(self.now_ms()) else { return };
        let (h, p) = (self.http.clone(), self.proxy.clone());
        let _ = std::thread::Builder::new().name("search".into()).spawn(move || {
            let answer = h.get_json::<crate::server::model::SearchAnswer>(&format!("/api/search?q={}", crate::server::http::enc(&q)));
            if let Err(e) = &answer {
                log::warn!("search: {e}");
            }
            let _ = p.send_event(AppEvent::Search { seq, answer: answer.ok() });
        });
    }

    /// A result tapped: an album opens, a song opens its album marked, an artist shows their
    /// albums (F10.3). The query goes either way.
    fn pick(&mut self, p: crate::overlays::search_results::Pick) {
        use crate::overlays::search_results::Pick;
        match p {
            Pick::Album(id) => self.open_work(&id, None),
            Pick::Song { album, track } => self.open_work(&album, Some(track)),
            Pick::Artist(name) => {
                self.clear_query();
                self.artist_seq += 1;
                let a = crate::overlays::artist::ArtistView::new_with(&name, self.artist_seq);
                self.fetch_artist(&name, a.seq);
                self.artist = Some(a);
                self.want();
                self.request();
            }
        }
    }

    /// Every album by an artist, on its own thread (`/api/artist`, the owner 2026-10-19).
    fn fetch_artist(&self, name: &str, seq: u64) {
        let (h, p, name) = (self.http.clone(), self.proxy.clone(), name.to_string());
        let _ = std::thread::Builder::new().name("artist".into()).spawn(move || {
            let r = h.get_json::<crate::server::model::ArtistAnswer>(&format!("/api/artist?name={}", crate::server::http::enc(&name)));
            if let Err(e) = &r {
                log::warn!("artist {name}: {e}");
            }
            let _ = p.send_event(AppEvent::Artist { name, seq, albums: r.ok().map(|a| a.albums) });
        });
    }

    /// A gesture on the artist view: it is above the chrome and the bar (z-panel), so it takes
    /// every touch; taps close it, retry, or open an album; vertical drags scroll it.
    fn artist_gesture(&mut self, g: Gesture) {
        use crate::overlays::artist::{hit, ArtistTap};
        let Some(a) = self.artist.as_mut() else { return };
        match g {
            Gesture::Press { .. } => {
                a.guard.press();
                a.list.drag_start();
            }
            Gesture::DragV { dy } => a.list.drag(dy),
            Gesture::EndV { vy, .. } => a.list.fling(vy),
            Gesture::Tap { x, y } if !a.guard.tap_ok() && !crate::overlays::artist::close_rect(&self.m).contains(x, y) => {}
            Gesture::Tap { x, y } => match hit(&self.m, a, x, y) {
                ArtistTap::Close => self.artist = None,
                ArtistTap::Retry => {
                    let seq = a.retry();
                    let name = a.name.clone();
                    self.fetch_artist(&name, seq);
                }
                ArtistTap::Open(id) => {
                    self.artist = None;
                    self.open_work(&id, None);
                }
                ArtistTap::Nothing => {}
            },
            _ => {}
        }
        self.want();
        self.request();
    }

    /// The rest state as it is now (F13.4): the settings (off unless full screen, ruling 2), idle,
    /// the music, what is open. A change is drawn; entering rest takes focus off a field; the next
    /// wake is when it can next change (ruling 1). While the waking finger is down it holds.
    fn update_rest(&mut self) {
        use crate::rest::{Rest, RestSettings};
        let t = self.now_s();
        if self.waker.holding_at(t) {
            // until its lift, or until it has been silent too long (a lost lift, review C)
            self.waker_at = self.waker.lets_go_at().map(|s| self.live.started + Duration::from_secs_f64(s.max(0.0) + 0.01));
            return;
        }
        self.waker_at = None;
        let Some(v) = self.view.as_ref() else { return };
        let mut s = RestSettings::from(v.settings());
        if !self.cfg.fullscreen {
            s.rest_mode = "off".into();
        }
        let now = self.now_ms();
        let local = chrono::Local::now().naive_local();
        let playing = self.player.status == "playing";
        let album = self.shell.as_ref().is_some_and(|sh| !sh.open.is_closing());
        let open = something_open(self.panel.is_some(), self.sheet.is_some(), album, &self.search.value);
        let next = self.resting.state(now, local, playing, open, &s);
        self.rest_at = rest_wake(&self.resting, now, local, playing, open, &s).map(|t| self.live.started + Duration::from_secs_f64(t.max(0.0) / 1000.0));
        if next != self.rest {
            if rest_blurs(self.rest, next) {
                self.blur();
                // a finger held on the wall as it rests lets go of what it was doing, so its
                // lift after waking taps or drags nothing (review A)
                let now_ms = self.now_ms();
                self.recog.reset();
                self.dragging = false;
                self.chrome.release(now_ms);
                self.rail.release(now_ms);
                self.rail_cap = crate::overlays::rail::Capture::default();
                self.scrub.cancel();
                self.vol.cancel();
                self.release_bar_press();
                self.picker_touch = false;
                if self.bar_touch != crate::bar::BarTouch::None {
                    self.bar.hold(false, now_ms);
                    self.bar_touch = crate::bar::BarTouch::None;
                }
                // an open speaker menu goes too: it holds the bar up, which would redraw the
                // resting wall every second (review C)
                if self.picker.open {
                    self.close_picker();
                }
                // the shelf's own drag, the album's press and a raised spine too, as a cancel does
                // (review B)
                self.wall.cancel();
                if let Some(sh) = self.shell.as_mut() {
                    sh.cancel_press();
                }
                self.hover_x = None;
            }
            if self.rest == Rest::Awake {
                self.rest_since = now;
            }
            if next == Rest::Awake {
                self.rest_as_playing = false;
                self.bench_meter = None;
            }
            if next != Rest::Rest {
                // the clock is gone (awake, or off): its wakes go, and its weather is fetched
                // afresh when it next shows, as the web's mounts do (review A)
                self.weather = None;
                self.weather_at = None;
                self.clock_at = None;
            }
            self.rest = next;
            self.want();
            self.request();
        }
        // asked on a change of state, and of the method while off (review B)
        let ask = self.power.change(self.rest, &s.screen_off_method);
        self.ask_display(ask);
        self.sync_meter(false);
    }

    /// Ask the server for its meter feed while a meter shows on an output it can read, and stop
    /// asking when it goes (F15.1, F15.3); `reopened`: the socket came back, so ask again.
    fn sync_meter(&mut self, reopened: bool) {
        let resting_playing = self.rest == crate::rest::Rest::Rest && self.now_resting().is_some() && self.bench_meter.is_none();
        let kind = self.player.raw["sinkKind"].as_str().unwrap_or("").to_string();
        let wanted = crate::rest::meter::wanted(resting_playing, &kind);
        if let Some(on) = meter_message(self.meter_on, wanted, reopened) {
            self.ws.send(serde_json::json!({ "type": "meter", "on": on }));
            self.meter_on = on;
        }
        if !(resting_playing || self.bench_meter.is_some()) {
            self.meter = None;
        }
    }

    /// The music to rest with (F14.3), "Playing on" hidden for This screen (ruling 5).
    fn now_resting(&self) -> Option<crate::rest::playing::NowResting> {
        let this_screen = this_screen(&self.picker.list, self.player.raw["sinkKind"].as_str().unwrap_or(""));
        if self.rest_as_playing && self.player.status != "playing" {
            let mut p = self.player.clone();
            p.status = "playing".into();
            return crate::rest::playing::now_resting(&p, this_screen);
        }
        crate::rest::playing::now_resting(&self.player, this_screen)
    }

    /// The resting cover's picture, at its box's size.
    fn rest_cover_job(&self, n: &crate::rest::playing::NowResting) -> Option<crate::art::Job> {
        let px = ((self.m.h - 120.0).max(1.0) * self.m.scale).round() as u32;
        n.art.as_deref().map(|a| crate::rest::playing::cover_job(a, px))
    }

    /// The album and the track's words while music plays (the meter comes with it).
    fn draw_playing_rest(&mut self, scene: &mut Scene, n: &crate::rest::playing::NowResting, fade: f32) {
        // laid out once per song and screen, not on every meter frame (review C)
        let size = [self.m.w, self.m.h];
        let laid = match self.rest_laid.take() {
            Some((was, at, l)) if was == *n && at == size => l,
            _ => crate::rest::playing::layout_playing(&self.m, &mut self.text, n),
        };
        self.rest_laid = Some((n.clone(), size, laid.clone()));
        let job = self.rest_cover_job(n);
        let has = |id: u64| self.gpu.as_ref().is_some_and(|g| g.has_image(id));
        let shown = job.as_ref().is_some_and(|j| has(j.id));
        let ids: HashSet<u64> = job.iter().map(|j| j.id).filter(|id| has(*id)).collect();
        if fade < 1.0 {
            scene.layer(0.0, fade);
        }
        crate::rest::playing::draw_playing(scene, &mut self.text, self.gpu.as_mut(), &laid, job.as_ref().map(|j| j.id), &|id| ids.contains(&id));
        self.draw_meter(scene, laid.meter);
        if fade < 1.0 {
            scene.end_layer();
        }
        // the clock is gone: its minute, and its weather (fetched afresh when it is back, review B)
        self.clock_at = None;
        self.weather = None;
        self.weather_at = None;
        let id = job.as_ref().map(|j| j.id);
        if id.is_some() && !shown && self.rest_asked != id {
            self.rest_asked = id;
            self.want(); // its picture, asked for once (a retry comes with the pictures' own)
        }
    }

    /// The meter in `r` (F15.4–F15.6): VU needles or the spectrum by the setting, still with no
    /// output; stepped each frame, and wanted at up to 30 frames a second only while it moves.
    fn draw_meter(&mut self, scene: &mut Scene, r: crate::geom::Rect) {
        use crate::rest::meter::{spectrum, vu_face, Meter, MeterKind, Prim};
        let set = self.view.as_ref().map(|v| v.settings().rest_meter.clone()).unwrap_or_default();
        let kind = self.bench_meter.unwrap_or(if set == "spectrum" { MeterKind::Spectrum } else { MeterKind::Vu });
        let still = self.bench_meter.is_none() && crate::rest::meter::still_for(self.player.raw["sinkKind"].as_str().unwrap_or(""));
        if self.meter.as_ref().is_none_or(|m| m.kind != kind || m.still != still) {
            self.meter = Some(Meter::new(kind, still));
        }
        let now = self.now_ms();
        let dt = self.frame_dt * 1000.0;
        let m = self.meter.as_mut().unwrap();
        if m.step_frame(self.frame, now, dt) {
            self.clock.want(crate::anim::Why::Meter, Duration::from_millis(33));
        } else if let Some(ms) = m.stale_in(now) {
            // settled on a level: a look when the feed may have gone stale, and a frame only if
            // it has, to fall (reviews B and C)
            self.meter_stale_at = Some(Instant::now() + Duration::from_secs_f64(ms / 1000.0));
        }
        // each VU face clipped to itself, as the canvas clips to the face (labels and arcs never
        // spill into the next); the spectrum within its box
        let faces: Vec<(Vec<Prim>, crate::geom::Rect)> = match kind {
            MeterKind::Vu => {
                let half = crate::geom::Rect { w: r.w / 2.0, ..r };
                [(half, m.needles[0], "L"), (crate::geom::Rect { x: r.x + r.w / 2.0, ..half }, m.needles[1], "R")]
                    .into_iter()
                    .map(|(h, level, label)| {
                        let p = vu_face(h, level, label);
                        let clip = match p.first() {
                            Some(Prim::Rect { r, .. }) => *r,
                            _ => h,
                        };
                        (p, clip)
                    })
                    .collect()
            }
            MeterKind::Spectrum => vec![(spectrum(r, &m.bars, &m.peaks), r)],
        };
        for (prims, clip) in &faces {
            let before = scene.clip_now();
            scene.clip_within(*clip);
            // the shapes, then the labels
            for p in prims {
                match p {
                    Prim::Rect { r, radius, colour } => crate::ui::fill(scene, *r, *radius, *colour),
                    Prim::Line { a, b, width, colour } => stroke(scene, *a, *b, *width, *colour),
                    Prim::Arc { c, r, from, to, width, colour } => {
                        // plain chords, round only at the arc's two ends (review B)
                        let chords = crate::rest::meter::arc_chords(*c, *r, *from, *to);
                        for (a, b) in &chords {
                            band(scene, *a, *b, *width, *colour);
                        }
                        for p in [chords.first().map(|c| c.0), chords.last().map(|c| c.1)].into_iter().flatten() {
                            crate::ui::fill(scene, crate::geom::Rect { x: p[0] - width / 2.0, y: p[1] - width / 2.0, w: *width, h: *width }, width / 2.0, *colour);
                        }
                    }
                    Prim::Text { .. } => {}
                }
            }
            for p in prims {
                if let Prim::Text { s, st, at } = p {
                    // the baseline on at[1], as fillText's alphabetic baseline (review B)
                    let l = self.text.layout(s, st, None);
                    self.text.draw(scene, self.gpu.as_mut(), &l, [at[0] - l.width / 2.0, at[1] - l.ascent], crate::text::Rotate::None, None);
                }
            }
            scene.restore_clip(before);
        }
        if scene.tracking() {
            let mut st = serde_json::Map::new();
            st.insert("source".into(), if still { "still" } else { "server" }.into());
            st.insert("kind".into(), if kind == MeterKind::Vu { "vu" } else { "spectrum" }.into());
            // how high it reads now (the needles, bars and peaks), for the e2e to see it fed
            let level = m.needles.iter().chain(&m.bars).chain(&m.peaks).fold(0.0f32, |a, v| a.max(*v));
            st.insert("level".into(), serde_json::json!(level));
            scene.element(Element { testid: "rest-meter", key: String::new(), rect: r, text: String::new(), state: st });
        }
    }

    /// The resting clock and its weather, at opacity `fade` while it comes in; the next minute's
    /// frame, and the weather asked for when due (every 10 min while it shows, F14.5).
    fn draw_clock(&mut self, scene: &mut Scene, fade: f32) {
        let weather_on = self.view.as_ref().is_some_and(|v| v.settings().weather == "on");
        let format = self.view.as_ref().map_or_else(|| "24".to_string(), |v| v.settings().clock_format.clone());
        if weather_on && self.weather_at.is_none() {
            self.weather_at = Some(Instant::now() + Duration::from_secs(600));
            let (h, p) = (self.http.clone(), self.proxy.clone());
            let _ = std::thread::Builder::new().name("weather".into()).spawn(move || {
                let w = h.get_json::<crate::server::model::Weather>("/api/weather").map_err(|e| log::warn!("weather: {e}")).ok();
                let _ = p.send_event(AppEvent::Weather(w));
            });
        }
        let local = chrono::Local::now().naive_local();
        self.clock_at = Some(Instant::now() + Duration::from_millis(crate::rest::clock::ms_to_next_minute(local)));
        let wx = self.weather.as_ref().filter(|_| weather_on).and_then(crate::rest::clock::weather_lines);
        let laid = crate::rest::clock::layout_clock(&self.m, &mut self.text, &crate::rest::clock::clock_text(local, &format), wx.as_ref());
        if fade < 1.0 {
            scene.layer(0.0, fade);
        }
        crate::rest::clock::draw_clock(scene, &mut self.text, self.gpu.as_mut(), &laid);
        if fade < 1.0 {
            scene.end_layer();
        }
    }

    /// Ask the server to switch the display (F14.7), on a thread; the answer comes back as
    /// DisplayAnswer (a 404: this wall cannot, black from then on; a failed On: asked again).
    fn ask_display(&self, ask: crate::rest::PowerAsk) {
        let on = match ask {
            crate::rest::PowerAsk::None => return,
            crate::rest::PowerAsk::Off => false,
            crate::rest::PowerAsk::On => true,
        };
        let (h, p) = (self.http.clone(), self.proxy.clone());
        let _ = std::thread::Builder::new().name("display".into()).spawn(move || {
            let r = h.send_saying_why("POST", "/api/display/power", Some(&serde_json::json!({ "on": on })));
            let status = r.as_ref().err().and_then(|r| r.status);
            if r.is_err() {
                log::warn!("display power {on}: {status:?}");
            }
            let _ = p.send_event(AppEvent::DisplayAnswer { ask, ok: r.is_ok(), status });
        });
    }

    /// A key pressed: someone is there. True if it woke the resting wall (and does nothing else).
    fn key_touch(&mut self) -> bool {
        self.waker.reset(); // a key is someone there, whatever a finger left held
        let now = self.now_ms();
        self.resting.touched(now);
        let was = self.rest;
        self.update_rest();
        was != crate::rest::Rest::Awake
    }

    /// The rest view covers the wall: it is up and faded in.
    fn rest_covers(&self) -> bool {
        self.rest != crate::rest::Rest::Awake && rest_fade(self.rest_since, self.now_ms()) >= 1.0
    }

    /// Open the chrome's panel `kind` (F0.3), and ask for what it shows.
    fn open_panel(&mut self, kind: crate::panels::PanelKind) {
        let (mut p, mut fx) = crate::panels::next_panel(&mut self.panel_serial, kind);
        if let Some(v) = &self.view {
            fx.extend(p.shelf_changed(v.settings(), album_sample(v))); // Settings reads its values from the shelf
        }
        self.panel = Some(p);
        self.hover_x = None;
        self.panel_effects(fx);
        self.want();
        self.request();
    }

    /// The panel goes (✕, Escape), its field and the keyboard with it.
    fn close_panel(&mut self) {
        // a slider save the throttle still holds goes now (the web's timer outlives its panel)
        let fx = self.panel.as_mut().map(|p| p.flush_pending()).unwrap_or_default();
        self.panel_effects(fx);
        self.panel = None;
        self.sync_focus();
        self.want();
        self.request();
    }

    /// Do what the panel asked: requests on threads of their own, whose answers come back as
    /// `PanelAnswer`; the shelf fetched again; a station played; a field focused.
    fn panel_effects(&mut self, fx: Vec<crate::panels::Effect>) {
        use crate::panels::Effect;
        // (a write answered after its panel went still refreshes the shelf: no panel needed)
        let serial = self.panel.as_ref().map(|p| p.serial);
        for e in fx {
            match e {
                Effect::Get { tag, path } => serial.into_iter().for_each(|s| self.panel_request(s, tag.clone(), "GET", path.clone(), None)),
                Effect::Send { tag, method, path, body } => serial.into_iter().for_each(|s| self.panel_request(s, tag.clone(), method, path.clone(), body.clone())),
                Effect::RefreshShelf => self.refresh_shelf(),
                Effect::PlayStation(id) => self.calls.send(crate::calls::CallTag::None, vec![crate::calls::Call::PlayStation { id }]),
                Effect::Focus(id) => self.focus_on(Focus::Panel(id)),
                // the playlist open on the wall under the panel follows it (its rows, its name)
                Effect::ShowRest => {
                    self.resting.show_now();
                    self.update_rest();
                }
                Effect::PlaylistChanged(id) => {
                    let route = crate::detail::Route::Playlist(id);
                    if self.shell.as_ref().is_some_and(|sh| sh.route == route && !sh.closing()) {
                        self.fetch_detail(route);
                    }
                }
            }
        }
    }

    /// The pairing overlay's request, answered as `AppEvent::Pair`.
    fn pair_request(&self, ask: crate::overlays::pairing::Ask) {
        let (h, p, serial) = (self.http.clone(), self.proxy.clone(), self.pair_serial);
        let (method, path) = ask.request();
        let spawned = std::thread::Builder::new().name("pairing".into()).spawn(move || {
            let result = h.send_saying_why(method, path, None);
            let _ = p.send_event(AppEvent::Pair { serial, ask, result });
        });
        if let Err(e) = spawned {
            log::error!("no pairing thread: {e}");
            let _ = self.proxy.send_event(AppEvent::Pair { serial, ask, result: Err(Default::default()) });
        }
    }

    /// A finger while the pairing QR is up: all its own. A lift on its Cancel (or Back), or
    /// outside its box, closes it.
    fn pair_pointer(&mut self, phase: Phase, p: &Pointer) -> bool {
        let Some(o) = self.pair.as_ref() else {
            self.pair_press = None;
            return false;
        };
        match phase {
            Phase::Down => self.pair_press = Some((p.x, p.y)),
            Phase::Up => {
                // a click lands on what holds both the press and the lift (review C)
                if let Some(down) = self.pair_press.take() {
                    let l = o.layout(&mut self.text, &self.m);
                    if l.click(down, (p.x, p.y)) {
                        self.pair = None;
                    }
                }
                self.request();
            }
            Phase::Cancel => self.pair_press = None,
            _ => {}
        }
        true
    }

    fn panel_request(&self, serial: u64, tag: crate::panels::Tag, method: &'static str, path: String, body: Option<serde_json::Value>) {
        let (h, p) = (self.http.clone(), self.proxy.clone());
        let failed = tag.clone();
        // a repair waits for a whole scan; everything else as long as the server's own work
        let timeout = crate::panels::timeout_for(&tag, method);
        let spawned = std::thread::Builder::new().name("panel".into()).spawn(move || {
            let result = h.send_within(method, &path, body.as_ref(), timeout);
            let _ = p.send_event(AppEvent::PanelAnswer(crate::panels::Answer { serial, tag, result }));
        });
        if let Err(e) = spawned {
            // answered as a failure, so the panel's busy label goes and it says so (review B)
            log::error!("no panel thread: {e}");
            let _ = self.proxy.send_event(AppEvent::PanelAnswer(crate::panels::Answer { serial, tag: failed, result: Err(Default::default()) }));
        }
    }

    /// Settings' spine width slider: a press on it jumps the thumb there and holds the finger,
    /// whose moves set the width and whose lift saves it. True if the reading was the slider's.
    fn slider_pointer(&mut self, phase: Phase, p: &Pointer) -> bool {
        use crate::settings::SetTap;
        let who = (if p.source == Source::Touch { 1u8 } else { 0 }, p.id);
        let now = self.now_ms();
        let Some(panel) = self.panel.as_mut() else {
            self.slider_finger = None;
            return false;
        };
        let held = self.slider_finger.filter(|h| h.0 == who);
        let (x0, w) = match (phase, held) {
            (Phase::Down, None) if self.slider_finger.is_none() && !panel.holds() && !self.toast.as_ref().is_some_and(|t| t.covers(p.x, p.y)) => {
                let off = panel.list.offset();
                match panel.laid().and_then(|l| crate::panels::kit::hit(l, off, p.x, p.y)) {
                    // a press that stops the page's coast does nothing else (final review): the
                    // page's own gesture takes it
                    Some(crate::panels::PanelTap::Settings(SetTap::SlideAt { .. })) if panel.guard.coasting() => return false,
                    Some(crate::panels::PanelTap::Settings(t @ SetTap::SlideAt { x0, w, .. })) => {
                        // the range takes focus: an armed button and a field blur, a coast stops
                        panel.touch(Some(&crate::panels::PanelTap::Settings(t)));
                        panel.list.drag_start();
                        panel.guard.press();
                        self.slider_finger = Some((who, x0, w));
                        (x0, w)
                    }
                    _ => return false,
                }
            }
            (_, Some((_, x0, w))) => (x0, w),
            _ => return false,
        };
        let end = matches!(phase, Phase::Up | Phase::Cancel);
        if end {
            self.slider_finger = None;
        }
        if phase == Phase::Down {
            self.blur(); // the range takes focus from a field
        }
        let Some(panel) = self.panel.as_mut() else { return true };
        let fx = panel.tap(crate::panels::PanelTap::Settings(SetTap::Slide { frac: ((p.x - x0) / w.max(1.0)).clamp(0.0, 1.0), end, now }));
        self.panel_effects(fx);
        self.request();
        true
    }

    /// A finger on a health chart (touch-action: pan-y): coming down, it reads the chart there;
    /// across, it scrubs; down the page, the page has it and the read-out goes; lifted, it goes.
    fn chart_pointer(&mut self, phase: Phase, p: &Pointer) {
        use crate::settings::health::chart::Scrub;
        use crate::settings::SetTap;
        let who = (if p.source == Source::Touch { 1u8 } else { 0 }, p.id);
        let Some(panel) = self.panel.as_mut() else {
            self.chart_finger = None;
            return;
        };
        let frac = |x: f32, x0: f32, w: f32| Some(((x - x0) / w.max(1.0)).clamp(0.0, 1.0));
        // a new press while an old finger's lift was lost: that one goes first (review C)
        if phase == Phase::Down {
            if let Some((_, chart, ..)) = self.chart_finger.filter(|f| f.0 != who) {
                self.chart_finger = None;
                let fx = panel.tap(crate::panels::PanelTap::Settings(SetTap::Scrub { chart, frac: None }));
                self.panel_effects(fx);
                self.request();
            }
        }
        let Some(panel) = self.panel.as_mut() else { return };
        let on_toast = self.toast.as_ref().is_some_and(|t| t.covers(p.x, p.y));
        let tap = match (phase, self.chart_finger) {
            // the toast is above the page: a press on it is its own (review C)
            (Phase::Down, None) if !panel.holds() && !on_toast => {
                let off = panel.list.offset();
                match panel.laid().and_then(|l| crate::panels::kit::hit(l, off, p.x, p.y)) {
                    Some(crate::panels::PanelTap::Settings(SetTap::ScrubAt { chart, x0, w })) => {
                        self.chart_finger = Some((who, chart, x0, w, (p.x, p.y), Scrub::Undecided));
                        SetTap::Scrub { chart, frac: frac(p.x, x0, w) }
                    }
                    _ => return,
                }
            }
            (Phase::Move, Some((h, chart, x0, w, start, state))) if h == who => {
                let next = state.moved(p.x - start.0, p.y - start.1);
                if next == Scrub::Page {
                    self.chart_finger = None;
                    SetTap::Scrub { chart, frac: None }
                } else {
                    self.chart_finger = Some((h, chart, x0, w, start, next));
                    SetTap::Scrub { chart, frac: frac(p.x, x0, w) }
                }
            }
            (Phase::Up | Phase::Cancel, Some((h, chart, ..))) if h == who => {
                self.chart_finger = None;
                SetTap::Scrub { chart, frac: None }
            }
            _ => return,
        };
        let fx = panel.tap(crate::panels::PanelTap::Settings(tap));
        self.panel_effects(fx);
        self.request();
    }

    /// A gesture on the panel: it is above the chrome and the bar (z-panel), so it takes every
    /// touch; vertical drags scroll it, and the tap that stops its coast does nothing else.
    fn panel_gesture(&mut self, g: Gesture) {
        let Some(p) = self.panel.as_mut() else { return };
        match g {
            Gesture::Press { x, y } => {
                // an open picker or the artwork full size holds the page still under it
                if !p.holds() {
                    p.guard.press();
                    p.list.drag_start();
                    p.let_go(); // a jump's hold (ruling 9)
                    // a press beside an armed button disarms it (the web's blur)
                    let off = p.list.offset();
                    let hit = p.laid().and_then(|l| crate::panels::kit::hit(l, off, x, y));
                    p.touch(hit.as_ref());
                }
            }
            Gesture::Tap { x, y } if p.picker().is_some() => {
                use crate::settings::SetTap;
                let pick = p.picker().cloned().unwrap();
                let tap = match crate::settings::kit::picker_hit(&self.m, &mut self.text, &pick, x, y) {
                    Some(value) => SetTap::Pick { id: pick.id, value },
                    None => SetTap::PickClose,
                };
                let fx = p.tap(crate::panels::PanelTap::Settings(tap));
                self.panel_effects(fx);
            }
            // the artwork full size: any tap closes it (ArtUpgrade.tsx's lightbox)
            Gesture::Tap { .. } if p.lightbox_job(1).is_some() => {
                let fx = p.tap(crate::panels::PanelTap::Settings(crate::settings::SetTap::LightboxClose));
                self.panel_effects(fx);
            }
            Gesture::DragV { .. } | Gesture::EndV { .. } if p.holds() => {}
            Gesture::DragV { dy } => p.list.drag(dy),
            Gesture::EndV { vy, .. } => p.list.fling(vy),
            Gesture::Tap { x, y } => {
                use crate::panels::Route;
                let off = p.list.offset();
                let ok = p.guard.tap_ok();
                let tap = p.laid().and_then(|l| crate::panels::kit::hit(l, off, x, y));
                match crate::panels::route_tap(tap, ok) {
                    Route::Close => self.close_panel(),
                    Route::Field(id, x) => {
                        if let Some((r, pad, st)) = p.laid().and_then(|l| l.field(id)) {
                            if let Some(f) = p.field(id) {
                                // a password is placed by the dots it draws (review A)
                                let shown = f.shown();
                                let laid = self.text.layout(&shown.value, &st, None);
                                let at = x - r.x - pad + f.scroll();
                                f.caret = f.caret_from_shown(shown.caret_at(&laid, at));
                                f.sel = None;
                            }
                        }
                        self.focus_on(Focus::Panel(id));
                    }
                    Route::Model(t) => {
                        p.set_now(self.live.started.elapsed().as_secs_f64() * 1000.0);
                        let fx = p.tap(t);
                        self.panel_effects(fx);
                    }
                    Route::Nothing => {}
                }
            }
            _ => {}
        }
        self.want();
        self.request();
    }

    /// The covers the results panel and the artist view show now: kept with the open view's
    /// pictures, dropped when they go.
    fn overlay_pics(&self) -> Vec<crate::art::Job> {
        let mut out = Vec::new();
        if let Some(a) = &self.artist {
            out.extend(crate::overlays::artist::pictures(&self.m, a));
        }
        if let Some(l) = self.panel.as_ref().and_then(|p| p.laid().map(|l| (l, p.list.offset()))) {
            out.extend(crate::panels::kit::pictures(&self.m, l.0, l.1));
        }
        // Settings' artwork shown full size
        let side = (crate::settings::kit::lightbox_rect(self.m.w, self.m.h).w * self.m.scale).round() as u32;
        if let Some(j) = self.panel.as_ref().and_then(|p| p.lightbox_job(side)) {
            out.push(j);
        }
        // the resting cover, while music plays: kept across a wake and ready before the next
        // rest, as the web's image stays in its cache (review C)
        if let Some(j) = self.now_resting().and_then(|n| self.rest_cover_job(&n)) {
            out.push(j);
        }
        if self.results_shown() {
            out.extend(crate::overlays::search_results::pictures(&self.m, &self.results_rows, self.results.list.offset()));
        }
        out
    }

    /// A wheel: the panel on top scrolls, else the wall (review C minor).
    fn wheel(&mut self, dx: f32, dy: f32) {
        // nothing under the rest view moves (a wheel is not someone there on the web either), nor
        // under the pairing QR (review C)
        if self.rest != crate::rest::Rest::Awake || self.pair.is_some() {
            return;
        }
        let list = match covering(self.results_shown(), self.artist.is_some(), self.sheet.is_some(), self.panel.is_some(), self.rest_covers()) {
            Cover::Sheet => self.sheet.as_mut().map(|s| s.list()),
            Cover::Artist => self.artist.as_mut().map(|a| &mut a.list),
            // under an open picker the page holds still; a wheel scroll disarms, as a press does
            Cover::Panel if self.panel.as_ref().is_some_and(|p| p.holds()) => None,
            Cover::Panel => self.panel.as_mut().map(|p| {
                p.let_go();
                p.wheel();
                &mut p.list
            }),
            Cover::Results => Some(&mut self.results.list),
            Cover::Nothing | Cover::Rest => None,
        };
        match list {
            Some(l) => {
                l.drag_start();
                l.drag(dy);
                self.want();
            }
            None => self.wall.wheel(dx, dy, &self.m),
        }
        self.request();
    }

    /// The search box emptied by the wall itself (a result opened): nothing else closes.
    fn clear_query(&mut self) {
        self.search.clear();
        self.set_query("");
    }

    /// Open an album from outside the wall (F-40): the query goes, and the wall takes it from
    /// there, folding what is open and travelling to its shelf.
    fn open_work(&mut self, work_id: &str, found: Option<String>) {
        self.clear_query();
        self.travel = Some(Travel::new(work_id, found));
        self.request();
    }

    /// One frame of an album's travel to opening.
    fn step_travel(&mut self) {
        let (Some(t), Some(v)) = (self.travel.as_mut(), self.view.as_ref()) else { return };
        let open = self.shell.as_ref().map(|sh| (sh.item.id.as_str(), sh.open.is_closing()));
        let still = !self.dragging && self.wall.still();
        let step = t.step(v, open, self.wall.current(), still);
        let found = t.found().map(str::to_string);
        let now = self.now_ms();
        match step {
            TravelStep::Wait => self.request(),
            TravelStep::CloseOpen => {
                if let Some(sh) = self.shell.as_mut() {
                    sh.open.close(now);
                }
                self.request();
            }
            TravelStep::Jump(s, i) => {
                // the spine in the middle of the screen, as a tap would leave it
                let half = (self.m.w / self.m.pitch / 2.0).floor() as usize;
                self.wall.jump_to(s, i.saturating_sub(half), &self.m);
                self.request();
            }
            TravelStep::Open(s, i) => {
                self.travel = None;
                self.open_spine(s, i);
                if let Some(sh) = self.shell.as_mut() {
                    sh.set_found(found);
                }
            }
            TravelStep::Done => self.travel = None,
            TravelStep::MarkOpen => {
                self.travel = None;
                if let Some(sh) = self.shell.as_mut() {
                    sh.set_found(found);
                    sh.mark_found_now();
                }
            }
        }
    }

    /// A gesture on the results panel: taps pick, vertical drags scroll it.
    fn results_gesture(&mut self, g: Gesture, podcasts: bool) {
        let now = self.now_ms();
        match g {
            Gesture::Press { .. } => {
                self.results.guard.press();
                self.results.list.drag_start();
            }
            Gesture::DragV { dy } => self.results.list.drag(dy),
            Gesture::EndV { vy, .. } => self.results.list.fling(vy),
            Gesture::Tap { x, y } => {
                let picks = self.results.guard.tap_ok();
                let over = self.chrome.hit(x, y, &self.m, podcasts, !self.search.value.is_empty(), now).or_else(|| crate::overlays::switcher::hit(&self.tabs, x, y));
                if let Some(a) = over {
                    self.act(a);
                } else if let Some(p) = crate::overlays::search_results::hit(&self.results_rows, self.results.list.offset(), x, y).filter(|_| picks) {
                    self.pick(p);
                }
            }
            _ => {}
        }
        self.want();
        self.request();
    }

    /// Change the shown spines with `f` (true if they changed): the wall's counts, the rail and
    /// the open case follow.
    fn rows_change(&mut self, f: impl FnOnce(&mut WallView) -> bool) {
        let Some(v) = self.view.as_mut() else { return };
        let next_id = self.shell.as_ref().and_then(|sh| sh.open.next()).and_then(|(s, i)| v.item(s, i).map(|it| it.id.clone()));
        if !f(v) {
            return;
        }
        counts_changed(&mut self.wall, &v.counts(), &self.m);
        self.rail_first = rail_first_of(v);
        let now = self.now_ms();
        if let (Some(sh), Some(v)) = (self.shell.as_mut(), self.view.as_ref()) {
            follow_open(&mut sh.open, v, &sh.item.id, next_id.as_deref(), now);
        }
        self.want();
    }

    fn want(&mut self) {
        let still = self.still();
        let mut view_pics = self.shell.as_ref().map(|s| s.pictures(&self.m)).unwrap_or_default();
        // the bar's live art (F3.5), kept with the open view's own pictures
        if let Some(path) = self.player.live_art().filter(|_| self.player.has_current()) {
            view_pics.push(bar_art_job(path, self.m.scale));
        }
        view_pics.extend(self.overlay_pics());
        self.drop_view_pics(&view_pics);
        self.shell_view_pics = view_pics;
        if let Some(v) = &self.view {
            let mut jobs = v.wanted(&self.m, &self.wall, still, TEXTURE_CAP);
            if let Some(b) = board_job(&v.settings().board).filter(|b| self.board.map(|x| x.0) != Some(b.id)) {
                jobs.insert(0, b);
            }
            if let Some(a) = self.ambient_album.as_ref().filter(|a| !self.ambient_colours.contains_key(*a)) {
                jobs.insert(0, self.ambient_jobs.ask(a));
            }
            // an open case's faces (and its view's pictures) before anything on the shelf
            for j in self.shell_view_pics.iter().chain([&self.shell_faces.strip, &self.shell_faces.front].into_iter().flatten()) {
                jobs.insert(0, j.clone());
            }
            self.pictures.want(jobs);
            let mut tj = v.title_jobs(&self.m, &self.wall, &mut self.text, self.playing.as_ref(), still, TEXTURE_CAP);
            if let Some(j) = &self.shell_faces.sleeve {
                tj.insert(0, j.clone());
            }
            self.titles.want(tj);
        }
    }

    fn resize_to(&mut self, w: u32, h: u32, scale: f32) {
        if let Some(g) = &mut self.gpu {
            g.resize(w, h);
        }
        let setting = self.view.as_ref().map(|v| v.settings().spine_width.clone()).unwrap_or_else(|| "auto".into());
        let m = metrics(w as f32 / scale, h as f32 / scale, scale, &setting);
        let size_changed = (m.spine_w, m.spine_h, m.scale) != (self.m.spine_w, self.m.spine_h, self.m.scale);
        self.m = m;
        if let Some(sh) = self.shell.as_mut() {
            sh.open.set_metrics(&m); // review B: the open kept the metrics of its tap
        }
        self.text.set_scale(scale);
        self.results_rows = crate::overlays::search_results::layout(&self.m, &self.results.data);
        self.results.list.set_content(crate::overlays::search_results::content_h(&self.results_rows), self.m.h);
        if let Some(a) = self.artist.as_mut() {
            a.measure(&self.m, &mut self.text); // review C minor
        }
        if size_changed {
            // Every picture is now the wrong size, including those still on their way.
            self.pictures.reset();
            self.titles.reset();
            for id in self.budget.clear().into_iter().chain(self.title_budget.clear()) {
                if let Some(g) = &mut self.gpu {
                    g.drop_image(id);
                }
            }
            if let Some(g) = &mut self.gpu {
                g.trim_pages(); // pages for the old size
            }
        }
        self.wall.clamp_scrolls(&self.m);
        // The shared arrays for spine pictures and titles this size, made now (behind the splash on
        // a real start) rather than on the frame the first picture arrives (~40 ms on the Pi 4).
        if let (Some(g), Some(v)) = (self.gpu.as_mut(), self.view.as_ref()) {
            g.reserve((self.m.spine_w * self.m.scale).round() as u32, (self.m.spine_h * self.m.scale).round() as u32);
            let along = (crate::geom::title_len(self.m.spine_h) * self.m.scale).round() as u32;
            let across = (crate::titles::TITLE_H * self.m.scale).round() as u32;
            match v.rotate() {
                crate::text::Rotate::None => g.reserve(along, across),
                _ => g.reserve(across, along),
            }
        }
    }

    fn redraw(&mut self, el: &ActiveEventLoop) {
        let now = Instant::now();
        self.live.stamp();
        let dt = now.duration_since(self.last_tick).as_secs_f32();
        self.last_tick = now;
        // the lists' coasts by the time that passed, as the shelf's (review C minor), held to
        // a frame or two after a still spell
        self.frame_dt = dt.clamp(0.0, 0.05);
        if self.step_bench(now) {
            el.exit();
            return;
        }
        let moving = self.wall.step(dt, &self.m);
        let hovering = match &self.view {
            Some(v) => self.wall.hover(self.hover_x, dt, &self.m, &|s, i| v.is_bookend(s, i)),
            None => false,
        };
        if let Some(s) = self.wall.take_shelf_change() {
            log::debug!("shelf {s}"); // the switcher follows it (stage 1, task 7)
            let now = self.now_ms();
            if let Some(sh) = self.shell.as_mut() {
                sh.open.close(now); // F1.4
            }
        }
        self.step_travel();

        let mut parts = [0f32; 5]; // pictures, want, scene, budget, present (ms) -- for the bench
        let mark = |since: Instant| since.elapsed().as_secs_f32() * 1000.0;
        let t = Instant::now();
        // A few finished pictures onto the GPU, one at a time until the frame's upload time is
        // spent (pictures first, then titles from the same budget).
        let t_up = Instant::now();
        let mut more_waiting = false;
        let mut pictures_up = 0;
        // What is still wanted: a picture made for a screen the shelf has jumped past is dropped,
        // not uploaded (on the Pi 4 each upload costs the GPU; a rail sweep made dozens for nothing).
        let (pics_wanted, titles_wanted): (HashSet<u64>, HashSet<u64>) = match &self.view {
            Some(v) => {
                let still = self.still();
                let mut p: HashSet<u64> = v.wanted(&self.m, &self.wall, still, TEXTURE_CAP).iter().map(|j| j.id).collect();
                p.extend(v.picture_ids_on_screen(&self.m, &self.wall));
                p.extend(self.ambient_jobs.asked());
                p.extend(board_job(&v.settings().board).map(|b| b.id));
                let mut t: HashSet<u64> = v.title_jobs(&self.m, &self.wall, &mut self.text, self.playing.as_ref(), still, TEXTURE_CAP).iter().map(|j| j.id).collect();
                t.extend(v.title_ids_on_screen(&self.m, &self.wall, &mut self.text, self.playing.as_ref()));
                p.extend(self.shell_faces.front.iter().chain(&self.shell_faces.strip).chain(&self.shell_view_pics).map(|j| j.id));
                t.extend(self.shell_faces.sleeve.iter().map(|j| j.id));
                (p, t)
            }
            None => (self.ambient_jobs.asked().collect(), HashSet::new()),
        };
        let board_id = self.view.as_ref().and_then(|v| board_job(&v.settings().board)).map(|b| b.id);
        let now_ms = self.now_ms();
        // Spine pictures and titles of the usual size share atlas pages, so a shelf draws in a few
        // calls (one texture each cost the Pi 4 a frame in fifty); odd sizes keep their own.
        let spine_px = ((self.m.spine_w * self.m.scale).round() as u32, (self.m.spine_h * self.m.scale).round() as u32);
        let (along, across) = (((crate::geom::title_len(self.m.spine_h)) * self.m.scale).round() as u32, (crate::titles::TITLE_H * self.m.scale).round() as u32);
        let title_px = [(along, across), (across, along)];
        loop {
            if !keep_uploading(pictures_up, UPLOADS_PER_FRAME, t_up.elapsed()) {
                more_waiting = true;
                break;
            }
            let Some(d) = self.pictures.take_wanted(1, &pics_wanted).pop() else { break };
            pictures_up += 1;
            let (id, img) = match &d {
                Done::Ready { id, img } => (*id, Some(img)),
                Done::Failed { id } => (*id, None),
            };
            // an album's colour, perhaps one that has stopped playing since it was asked for
            if let Some((album, c)) = self.ambient_jobs.take(id, img) {
                self.pictures.forget(id);
                if let Some(c) = c {
                    self.ambient_colours.insert(album.clone(), c);
                }
                if self.ambient_album.as_ref() == Some(&album) {
                    self.ambient.set(c, now_ms);
                }
                continue;
            }
            match d {
                Done::Ready { id, img } if Some(id) == board_id => {
                    if let Some(g) = self.gpu.as_mut() {
                        g.upload_tiled(id, &img);
                        self.board = Some((id, [img.width(), img.height()]));
                    }
                }
                // Settings' board swatches: the wood tiled, as the shelf's
                Done::Ready { id, img } if ["white", "oak", "maple", "pine"].iter().any(|m| crate::settings::kit::pic_job(&crate::settings::kit::Pic::Board((*m).into()), 1.0).id == id) => {
                    if let Some(g) = self.gpu.as_mut() {
                        g.upload_tiled(id, &img);
                    }
                }
                Done::Ready { id, img } if self.shell_faces.ids().any(|j| j == id) || self.shell_view_pics.iter().any(|j| j.id == id) => {
                    // the open case's own: not the shelf's budget, dropped when it closes
                    if let Some(g) = self.gpu.as_mut() {
                        g.upload(id, &img);
                        self.frame_note.uploads.push((img.width(), img.height()));
                    }
                    if self.shell_faces.front_id() == Some(id) {
                        if let Some(s) = self.shell.as_mut() {
                            s.cover_arrived(now_ms);
                        }
                    }
                }
                Done::Ready { id, img } => {
                    if let Some(g) = self.gpu.as_mut() {
                        if img.dimensions() == spine_px {
                            make_room(g, &mut self.budget, &mut self.pictures, spine_px, &pics_wanted);
                            g.upload_atlas(id, &img);
                        } else {
                            g.upload(id, &img);
                        }
                        self.budget.touch(id, self.frame);
                        self.frame_note.uploads.push((img.width(), img.height()));
                    }
                }
                Done::Failed { id } => {
                    // a cover that will not come does not hold the turn back
                    if self.shell_faces.front_id() == Some(id) {
                        if let Some(s) = self.shell.as_mut() {
                            s.cover_arrived(now_ms);
                        }
                    }
                }
            }
        }
        if !self.gradient {
            if let Some(g) = self.gpu.as_mut() {
                g.upload(GRADIENT_ID, &ambient::gradient());
                self.gradient = true;
            }
        }
        if !self.statics {
            if let Some(g) = self.gpu.as_mut() {
                g.upload(SHIMMER_ID, &crate::splash::shimmer_image());
                g.upload(WASH_ID, &crate::splash::wash_image());
                g.upload(BAND_ID, &crate::splash::band_image(92.0));
                g.upload(FADE_ID, &crate::chrome::fade_image());
                self.statics = true;
            }
        }
        // The bar's transport icons, baked once for this screen's density (soft edges).
        if self.icons_scale != Some(self.m.scale) {
            if let Some(g) = self.gpu.as_mut() {
                for (name, id) in crate::overlays::player::ICONS {
                    g.upload(id, &crate::overlays::player::icon_picture(name, self.m.scale));
                }
                self.icons_scale = Some(self.m.scale);
            }
        }
        // The wordmark, baked once for this screen's density while the splash is up.
        if self.splash_was_up && self.wordmark.is_none_or(|w| w.1 != self.m.scale) {
            if let Some(g) = self.gpu.as_mut() {
                let wm = crate::splash::wordmark(&mut self.text, self.m.scale);
                g.upload(WORD_ID, &wm.picture);
                g.upload(WORD_MASK_ID, &wm.mask);
                self.wordmark = Some(((wm.w, wm.h, wm.pad), self.m.scale));
            }
        }
        let share = title_share(pictures_up);
        let mut titles_up = 0;
        loop {
            // the one time budget: a title goes up anyway only when no picture did
            if !keep_uploading(pictures_up + titles_up, pictures_up + share, t_up.elapsed()) {
                more_waiting = true;
                break;
            }
            let Some(d) = self.titles.take_wanted(1, &titles_wanted).pop() else { break };
            titles_up += 1;
            // an open case's drawn sleeve is made on this worker, for its fonts
            let sleeve = self.shell_faces.sleeve.as_ref().map(|j| j.id);
            let d = match d {
                Done::Ready { id, img } if Some(id) == sleeve => {
                    if let Some(g) = self.gpu.as_mut() {
                        g.upload(id, &img);
                    }
                    if let Some(s) = self.shell.as_mut() {
                        s.cover_arrived(now_ms);
                    }
                    continue;
                }
                Done::Failed { id } if Some(id) == sleeve => {
                    if let Some(s) = self.shell.as_mut() {
                        s.cover_arrived(now_ms);
                    }
                    continue;
                }
                d => d,
            };
            if let (Done::Ready { id, img }, Some(g)) = (d, self.gpu.as_mut()) {
                if let Some(rot) = self.view.as_ref().map(|v| v.rotate()) {
                    if let Some((a, b)) = crate::titles::ink_span(&img, rot) {
                        let along = if rot == crate::text::Rotate::None { img.width() } else { img.height() };
                        self.title_ink.insert(id, (a, b, along as f32 / self.m.scale));
                    }
                }
                if title_px.contains(&img.dimensions()) {
                    make_room(g, &mut self.title_budget, &mut self.titles, img.dimensions(), &titles_wanted);
                    g.upload_atlas(id, &img);
                } else {
                    g.upload(id, &img); // a marquee's whole line
                }
                self.title_budget.touch(id, self.frame);
                self.frame_note.uploads.push((img.width(), img.height()));
            }
        }
        parts[0] = mark(t);
        let t = Instant::now();
        self.want();
        parts[1] = mark(t);
        let t = Instant::now();

        // The frame (built again if the glyph atlas filled up while building it).
        let mut scene = self.build_scene();
        if self.text.take_dirty() {
            self.spare_scene = scene;
            scene = self.build_scene();
            self.frame_note.rebuilt = true;
        }
        self.frame += 1;
        parts[2] = mark(t);
        let t = Instant::now();

        // The texture budget: what is on screen, and what is wanted next, stays.
        let still = self.still();
        if let Some(v) = &self.view {
            let on: HashSet<u64> = v.picture_ids_on_screen(&self.m, &self.wall);
            let keep: HashSet<u64> = v.wanted(&self.m, &self.wall, still, TEXTURE_CAP).iter().map(|j| j.id).chain(on.iter().copied()).collect();
            for id in &on {
                if self.gpu.as_ref().is_some_and(|g| g.has_image(*id)) {
                    self.budget.touch(*id, self.frame);
                }
            }
            if self.first_full.is_none() && !on.is_empty() && on.iter().all(|id| self.gpu.as_ref().is_some_and(|g| g.has_image(*id))) {
                self.first_full = Some(self.live.started.elapsed().as_secs_f32());
                log::info!("first screen of pictures in {:.2} s", self.first_full.unwrap());
            }
            for id in self.budget.evict(self.frame, &keep) {
                if let Some(g) = &mut self.gpu {
                    g.drop_image(id);
                }
                self.pictures.forget(id);
            }
            // The same for the titles, by the same spines.
            let title_on: HashSet<u64> = v.title_ids_on_screen(&self.m, &self.wall, &mut self.text, self.playing.as_ref());
            for id in &title_on {
                if self.gpu.as_ref().is_some_and(|g| g.has_image(*id)) {
                    self.title_budget.touch(*id, self.frame);
                }
            }
            let title_keep: HashSet<u64> =
                v.title_jobs(&self.m, &self.wall, &mut self.text, self.playing.as_ref(), still, TEXTURE_CAP).iter().map(|j| j.id).chain(title_on.iter().copied()).collect();
            for id in self.title_budget.evict(self.frame, &title_keep) {
                if let Some(g) = &mut self.gpu {
                    g.drop_image(id);
                }
                self.title_ink.remove(&id);
                self.titles.forget(id);
            }
        }

        if let (Some((path, reply)), Some(g)) = (self.shot.take(), self.gpu.as_mut()) {
            let r = g.read_back(&scene, [self.m.w, self.m.h]).save(&path);
            let _ = reply.send(match r {
                Ok(()) => serde_json::json!({ "ok": true, "path": path }),
                Err(e) => serde_json::json!({ "error": e.to_string() }),
            });
        }
        parts[3] = mark(t);
        let t = Instant::now();
        let window = self.window.clone().unwrap();
        window.pre_present_notify();
        let logical = [self.m.w, self.m.h];
        if let Some(g) = self.gpu.as_mut() {
            self.frame_note.upload_ms = g.take_upload_ms();
        }
        self.frame_note.quads = scene.quads().len();
        self.frame_note.batches = scene.batches().len();
        let presented_ok = self.gpu.as_mut().unwrap().present(&scene, logical);
        parts[4] = mark(t);
        if let Some(b) = &mut self.bench {
            b.parts.push(parts);
        }
        match presented_ok {
            Ok(()) => {
                let presented = Instant::now();
                if let Some(t) = self.request_at.take() {
                    self.last_frame_took = Some(presented.duration_since(t));
                }
                self.count_frame(presented);
                self.retry_at = None;
                self.presented += 1;
                for r in self.after_frame.drain(..) {
                    let _ = r.send(serde_json::json!({ "ok": true }));
                }
                self.elements = scene.elements().to_vec();
                self.spare_scene = scene;
            }
            Err(FrameError::Skip) => {
                // The screen would not take it: try again on the timer, not at once.
                self.retry_at = Some(now + SKIP_RETRY);
                return;
            }
            Err(FrameError::Lost) => {
                log::error!("the GPU is gone; stopping so the wall is started again");
                self.exit_code = Some(1);
                el.exit();
                return;
            }
        }
        // A finger held still needs no frames: each move asks for its own.
        // under a panel the ambient's fade is not seen (an open panel at rest draws nothing)
        let ambient = self.ambient.fading(now_ms) && self.panel.is_none() && self.rest == crate::rest::Rest::Awake;
        self.continued = if moving || hovering || ambient {
            Continued::Moving
        } else if more_waiting {
            Continued::Uploads
        } else if self.clock.next(now).is_some_and(|(t, _)| t <= now) {
            Continued::Animating
        } else if self.bench_forces() {
            Continued::Bench
        } else {
            Continued::No
        };
        if moving || hovering || more_waiting || ambient || self.bench_forces() {
            self.request();
        } else {
            // a looping animation at no more than 30 frames a second, a one-shot at once
            match self.clock.next(now) {
                Some((t, _)) if t <= now => self.request(),
                Some((t, _)) => self.anim_at = Some(t),
                None => {}
            }
        }
    }

    fn build_scene(&mut self) -> Scene {
        // One scene, emptied and refilled each frame: its room is kept, nothing is allocated anew.
        let mut scene = std::mem::replace(&mut self.spare_scene, Scene::new(BG));
        scene.reset(BG);
        scene.set_tracking(self.cfg.automation_port.is_some());
        self.update_rest(); // something opened or closed, a field focused: rest follows
        let now_ms = self.now_ms();
        self.clock.clear();
        // The splash: until the shelf is in, and for its first 4.5 s (not in the bench, which
        // measures the shelf).
        let splash = if self.bench.is_some() { self.view.is_none() } else { crate::splash::up(self.view.is_some(), now_ms) };
        if splash != self.splash_was_up {
            self.splash_was_up = splash;
            if !splash {
                // the chrome shows at first sight of the shelf, then hides (F-06)
                self.chrome.reveal(now_ms);
            }
        }
        if splash {
            if let Some((word, _)) = self.wordmark {
                let p = crate::splash::Pictures { shimmer: Tex::Image(SHIMMER_ID), wash: Tex::Image(WASH_ID), band: Tex::Image(BAND_ID), word: Tex::Image(WORD_ID), word_mask: Tex::Image(WORD_MASK_ID) };
                crate::splash::draw(&mut scene, &self.m, &p, word, now_ms);
            }
            if !self.prewarmed && self.gpu.is_some() {
                self.prewarm();
            }
            self.clock.want(crate::anim::Why::Shimmer, Duration::ZERO);
            return scene;
        }
        let mut open_now = self.shell.as_mut().map(|s| (s.open.shelf, s.step(&self.m, now_ms)));
        if let Some((_, p)) = open_now {
            self.open_pose = Some(p);
        }
        // the fold is done on this frame: finish now (no frame may come after it), so the shelf
        // stays where it was left and a spine tapped outside opens
        if let Some(next) = self.shell.as_ref().and_then(|s| s.open.done()) {
            self.finish_open(next);
            open_now = self.shell.as_mut().map(|s| (s.open.shelf, s.step(&self.m, now_ms)));
        }
        if let Some((s, p)) = open_now {
            self.wall.set_scroll(s, p.scroll_x);
        }
        self.open_pose = open_now.map(|o| o.1);
        let mut results_coasting = false;
        let cover = covering(self.results_shown(), self.artist.is_some(), self.sheet.is_some(), self.panel.is_some(), self.rest_covers());
        let sides_hidden = side_controls_hidden(self.shell.as_ref().map(|sh| &sh.open));
        // the rest view fading in: the wall under it fades out over the rest colour instead of a
        // translucent full-screen layer going over it (the same picture, without a second pass
        // over every pixel the Pi's GPU could not afford, stage 6 Review A bench)
        let rest_fading = (self.rest != crate::rest::Rest::Awake).then(|| rest_fade(self.rest_since, now_ms)).filter(|f| *f < 1.0);
        if let Some(f) = rest_fading {
            scene.clear = crate::rest::base_colour(self.rest);
            scene.fade(1.0 - f); // over any layer drawn inside it (review C)
        }
        // the rest view opaque: nothing under it is seen, so none of it is laid out (review C)
        let rest_opaque = self.rest_covers();
        let gpu = self.gpu.as_mut();
        match self.view.as_ref() {
            Some(v) => {
                let has = |id: u64| gpu.as_ref().is_some_and(|g| g.has_image(id));
                // `has` borrows the GPU immutably; titles need it mutably, so take a snapshot.
                let on: HashSet<u64> = if !cover.shelf_drawn() { HashSet::new() } else { v
                    .picture_ids_on_screen(&self.m, &self.wall)
                    .into_iter()
                    .chain(v.title_ids_on_screen(&self.m, &self.wall, &mut self.text, self.playing.as_ref()))
                    .filter(|id| has(*id))
                    .collect() };
                let board = self.board.filter(|(id, _)| board_job(&v.settings().board).map(|b| b.id) == Some(*id)).map(|(id, size)| (Tex::Image(id), size));
                let f = Frame { m: &self.m, wall: &self.wall, playing: self.playing.as_ref(), now_ms, board, ambient: self.ambient.tint(now_ms).filter(|_| self.gradient).map(|c| (Tex::Image(GRADIENT_ID), c)), title_ink: &|id| self.title_ink.get(&id).copied(), open: open_now };
                let shelf_from = scene.quad_count();
                let drawn = if cover.shelf_drawn() { v.scene(&f, &|id| on.contains(&id), &mut self.text, gpu, &mut scene) } else { crate::shelf::Drawn::default() };
                self.frame_note.shelf = (drawn.ms, drawn.plain, drawn.shaped);
                // the case and its panels over the shelf, below the chrome (F0.1: gl-open is z 3)
                if let (Some(sh), Some((_, pose))) = (self.shell.as_mut(), open_now) {
                    let pics = cover_pics(self.gpu.as_ref(), &self.shell_faces, self.shell_face.as_ref());
                    let press = sh.press();
                    let track_fade = (self.jewel_statics == Some(self.m.spine_h)).then_some(Tex::Image(TRACK_FADE_ID));
                    let mut cx = crate::views::Ctx { scene: &mut scene, text: &mut self.text, gpu: self.gpu.as_mut(), m: &self.m, now_ms, press, track_fade, layers: crate::views::Layers::REST, now_local: chrono::Local::now().fixed_offset(), rows_since: None };
                    if cover.shelf_drawn() {
                        sh.draw(&mut cx, &pose, Some(&pics));
                    }
                    if sh.animating(&pose) {
                        let why = if pose.phase == crate::open::Phase::Closing { crate::anim::Why::Close } else { crate::anim::Why::Open };
                        self.clock.want(why, Duration::ZERO);
                    }
                    if sh.looping() && cover.shelf_drawn() {
                        self.clock.want(crate::anim::Why::Marquee, Duration::ZERO); // a row's title, at 30 fps
                    }
                }
                if let Some(c) = shelf_clip(crate::keyboard::top_now(&self.m, &self.kb, now_ms), &self.m) {
                    scene.reclip(shelf_from, &c);
                }
                if scene.tracking() {
                    let mut state = serde_json::Map::new();
                    state.insert("shelf".into(), v.rows().get(self.wall.current()).map(|r| r.kind.clone()).unwrap_or_default().into());
                    let full = crate::geom::Rect { x: 0.0, y: 0.0, w: self.m.w, h: self.m.h };
                    scene.element(Element { testid: "shelves", key: String::new(), rect: full, text: String::new(), state });
                    if let Some(c) = self.ambient.tint(now_ms) {
                        let mut state = serde_json::Map::new();
                        state.insert("colour".into(), serde_json::json!(c));
                        scene.element(Element { testid: "ambient", key: String::new(), rect: full, text: String::new(), state });
                    }
                }
                if drawn.marquee {
                    self.clock.want(crate::anim::Why::Marquee, Duration::ZERO);
                }
                if drawn.eq {
                    self.clock.want(crate::anim::Why::Eq, Duration::ZERO);
                }
                if drawn.letters_waiting {
                    self.clock.want(crate::anim::Why::Moving, Duration::ZERO); // the next few titles' letters
                }
                // rich search's results over the shelf and the case, under the switcher, rail,
                // bar and chrome (theme.css .search-results z 3)
                let results = self.results.shown() && self.artist.is_none() && self.panel.is_none() && self.shell.as_ref().is_none_or(|sh| sh.open.is_closing());
                if results {
                    // the coast stepped before the frame, so its last step is drawn too (review C minor)
                    let was = self.results.list.offset();
                    let coasting = self.results.list.step(self.frame_dt);
                    self.results.guard.moved(coasting);
                    if coasting {
                        self.clock.want(crate::anim::Why::Slide, Duration::ZERO);
                    }
                    results_coasting = self.results.list.offset() != was; // the covers coming into view are wanted
                    let gpu = self.gpu.as_mut();
                    let has = |id: u64| gpu.as_ref().is_some_and(|g| g.has_image(id));
                    let ids: HashSet<u64> = crate::overlays::search_results::pictures(&self.m, &self.results_rows, self.results.list.offset()).iter().map(|j| j.id).filter(|id| has(*id)).collect();
                    crate::overlays::search_results::draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, &self.results, &self.results_rows, &|id| ids.contains(&id));
                }
                if !rest_opaque {
                    // The overlays, over the shelves.
                    let cur = self.wall.current();
                    let row = v.rows().get(cur);
                    self.welcome = None;
                    let q = crate::search::shelf_query(v.settings().rich_search, &self.query);
                    if results {
                        // the panel covers the shelf: nothing to say about it
                    } else if crate::overlays::welcome::shown(row.map(|r| r.kind.as_str()), row.map(|r| r.spines.len()).unwrap_or(0), q) {
                        let speaker = self.picker_label();
                        let w = crate::overlays::welcome::layout(&mut self.text, &self.m, speaker.as_deref());
                        w.draw(&mut scene, &mut self.text, self.gpu.as_mut());
                        self.welcome = Some(w);
                    } else if row.is_some_and(|r| r.spines.is_empty()) {
                        crate::overlays::empty::draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, Some(q));
                    }
                    let shelves: Vec<(String, String, usize)> = v.rows().iter().map(|r| (r.kind.clone(), r.label.clone(), r.count)).collect();
                    let rail = self.rail_first.map(|_| crate::overlays::rail::rect(&self.m));
                    let gap = crate::overlays::switcher::right_gap(rail, &self.m);
                    // no switcher while something is open (F-40)
                    self.tabs = crate::overlays::switcher::layout(&mut self.text, &self.m, if sides_hidden { &[] } else { &shelves }, gap);
                    crate::overlays::switcher::draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.tabs, cur);
                    if let Some(s) = art_pill(self.art, sides_hidden) {
                        crate::overlays::pills::draw_art(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, &s);
                    }
                }
            }
            None => {
                // theme.css .loading: 18 px, white at 0.75
                let l = self.text.layout("Loading…", &Style { size: 18.0, colour: [1.0, 1.0, 1.0, 0.75], letter_spacing_em: 0.02, ..Style::default() }, None);
                self.text.draw_centred(&mut scene, gpu, &l, [self.m.w / 2.0, self.m.h / 2.0], Rotate::None, None);
            }
        }
        if results_coasting {
            self.want();
        }
        if let Some(v) = &self.view {
            if !rest_opaque {
                // the reconnecting pill (z auto) in the web wall's DOM order: over the shelf, under the
                // chrome, the bar, the artist view, a panel, the sheet and the toast (review B), and
                // under the rest view, which fades in over it (review A)
                // (the results, z 3 and opaque, cover it as a panel does: review C)
                // and in its place, a song waiting for its music to answer (2026-10-26)
                if let Some(n) = crate::overlays::banner::note(&self.link, self.player.waiting()).filter(|_| self.panel.is_none() && !self.results_shown()) {
                    crate::overlays::banner::draw_note(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, n);
                }
                self.chrome.draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, Tex::Image(FADE_ID), v.settings().podcasts, self.sync.as_ref(), Some((&self.search, self.focus == Some(Focus::Search))), now_ms);
                // the rail after the chrome: the web wall's DOM order at the same z; none while open
                if let Some(first) = self.rail_first.as_ref().filter(|_| !sides_hidden) {
                    self.rail.draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, first, now_ms);
                    if self.rail.animating(now_ms) {
                        self.clock.want(crate::anim::Why::RailSwell, Duration::ZERO);
                    }
                }
                // the player bar (z-control): over the shelf and the open view, under the sheet and toast
                if self.player.has_current() {
                    // the handle first: the bar sliding down covers its grabber, as the web's DOM order does
                    crate::overlays::player::draw_handle(&mut scene, &self.m, &self.bar, self.bar_touch == crate::bar::BarTouch::Handle, now_ms);
                    let up = self.bar.slide(now_ms);
                    if up > 0.0 {
                        let position = self.scrub.shown_at(self.player.position_s(), now_ms);
                        let parts = crate::overlays::player::parts_of(&self.player, position, self.lyrics.button(), self.picker_label());
                        let art = self.player.live_art().map(|p| bar_art_job(p, self.m.scale).id).filter(|id| self.gpu.as_ref().is_some_and(|g| g.has_image(*id))).map(Tex::Image);
                        // the fill glides 180 ms to each new width, but follows a finger at once;
                        // the knob fades in and out over 140 ms (F4.3)
                        let dur = self.player.duration_s().unwrap_or(0.0);
                        let pct = if dur > 0.0 { (position / dur).clamp(0.0, 1.0) as f32 } else { 0.0 };
                        // a jump: more than 2 s of the song, or 1 % of the line
                        let jump = if dur > 0.0 { (2.0 / dur as f32).max(0.01) } else { 1.0 };
                        let fill = if self.scrub.active() { self.scrub_glide.jump(pct, now_ms) } else { self.scrub_glide.follow(pct, now_ms, jump) };
                        let knob = self.knob_fade.at(self.scrub.active(), now_ms);
                        if self.scrub_glide.moving(now_ms) || self.knob_fade.moving(now_ms) {
                            self.clock.want(crate::anim::Why::BarSlide, Duration::ZERO);
                        }
                        let d = crate::overlays::player::BarDraw {
                            player: &self.player, parts, up, position, scrubbing: self.scrub.active(), fill, knob,
                            volume: self.vol.shown(self.player.volume(), now_ms), lyrics_on: self.lyrics.on, pressed: self.bar_pressed, now_ms, art, icons: self.icons_scale == Some(self.m.scale),
                        };
                        let drawn = crate::overlays::player::draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, &d);
                        // taps hit where the bar settles, as its touch area does: sliding in, the drawn
                        // layout is part way up (stage 3 minor, review D)
                        self.bar_layout = if up < 1.0 {
                            let text = &mut self.text;
                            crate::overlays::player::layout(&self.m, 1.0, &d.parts, &mut |s, st| text.estimate_width(s, st))
                        } else {
                            drawn
                        };
                    } else {
                        // tucked: the fill keeps no place to glide from (the slide out ends on a
                        // frame here), so the bar comes back in with it where the song is
                        self.scrub_glide.tucked();
                        if scene.tracking() {
                            // the test port still sees the bar, marked tucked, as the web's page has it
                            let position = self.player.position_s();
                            let parts = crate::overlays::player::parts_of(&self.player, position, self.lyrics.button(), self.picker_label());
                            let d = crate::overlays::player::BarDraw {
                                player: &self.player, parts, up: 0.0, position, scrubbing: false, fill: 0.0, knob: 0.0,
                                volume: self.player.volume(), lyrics_on: self.lyrics.on, pressed: None, now_ms, art: None, icons: false,
                            };
                            let mut off = Scene::new(BG);
                            off.set_tracking(true);
                            crate::overlays::player::draw(&mut off, &mut self.text, None, &self.m, &d);
                            for e in off.elements() {
                                scene.element(e.clone());
                            }
                        }
                    }
                    // the words ride on the bar (lyrics.css .lyrics-panel), and stay readable 14 px
                    // above the bottom edge while it is tucked (Review D: theme.css .now-playing.tucked)
                    if self.lyrics.showing() {
                        let playing = self.player.status == "playing";
                        let at = crate::lyrics::current_line(self.lyrics.lines(), self.smooth.at(now_ms, playing));
                        self.lyrics.follow(at, now_ms);
                        let r = crate::lyrics::panel_at(&self.m, up);
                        crate::lyrics::draw(&mut scene, &mut self.text, self.gpu.as_mut(), r, &self.lyrics, now_ms);
                        if self.lyrics.fading(now_ms) && !cover.hides_frames() {
                            self.clock.want(crate::anim::Why::LyricsFade, Duration::ZERO);
                        }
                    }
                    // under a panel the lyrics' line is not seen: no tick (review A); closing it draws
                    self.lyrics_at = self.lyrics.tick_ms(self.player.status == "playing").filter(|_| !cover.hides_frames()).map(|ms| Instant::now() + Duration::from_millis(ms));
                    // a volume drag sends where the finger is, at most once a frame (ruling 8)
                    if let Some(level) = self.vol.take_send(now_ms) {
                        self.calls.send(crate::calls::CallTag::None, vec![crate::calls::Call::Volume { level }]);
                    }
                    if self.vol.waiting() {
                        self.clock.want(crate::anim::Why::BarSlide, Duration::from_millis(100)); // send it even if the finger stays still
                    }
                    if self.bar.sliding(now_ms) && !cover.hides_frames() {
                        self.clock.want(crate::anim::Why::BarSlide, Duration::ZERO);
                    }
                }
                // the destination menu, hung from the bar's button or the welcome's; it goes when they do
                let anchor_gone = if self.picker_up { !(self.player.has_current() && self.bar.shown(now_ms)) } else { self.welcome.is_none() };
                if self.picker.open && anchor_gone {
                    self.close_picker();
                }
                // what is over the bar, from the bottom up (OVER_THE_BAR)
                for over in OVER_THE_BAR {
                    match over {
                        Over::Artist => {
                            // the artist view over the chrome and the bar (z-panel)
                            if let Some(a) = self.artist.as_mut() {
                                // opaque over everything drawn so far: none of it is drawn, and its background is
                                // the clear colour (final review minor)
                                scene.drop_quads();
                                let was = a.list.offset();
                                let coasting = a.list.step(self.frame_dt);
                                a.guard.moved(coasting);
                                if coasting {
                                    self.clock.want(crate::anim::Why::Slide, Duration::ZERO);
                                }
                                let moved = a.list.offset() != was;
                                let gpu = self.gpu.as_ref();
                                let ids: HashSet<u64> = crate::overlays::artist::pictures(&self.m, a).iter().map(|j| j.id).filter(|id| gpu.is_some_and(|g| g.has_image(*id))).collect();
                                crate::overlays::artist::draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, a, &|id| ids.contains(&id));
                                if moved {
                                    self.want();
                                }
                            }
                        }
                        Over::Panel => {
                            // a chrome panel over the chrome and the bar (z-panel)
                            let now_s = self.now_s();
                            if let Some(p) = self.panel.as_mut() {
                                // opaque over everything drawn so far: none of it is drawn
                                scene.drop_quads();
                                let was = p.list.offset();
                                let coasting = p.list.step(self.frame_dt);
                                p.guard.moved(coasting);
                                if coasting {
                                    self.clock.want(crate::anim::Why::Slide, Duration::ZERO);
                                }
                                if p.step_pin(&self.m, &mut self.text, now_ms) {
                                    self.clock.want(crate::anim::Why::Slide, Duration::ZERO);
                                }
                                let moved = p.list.offset() != was;
                                // laid out again (an answer, a tap): its covers are wanted now, not at the next touch
                                let relaid = p.relayout(&self.m, &mut self.text);
                                let Some(laid) = p.laid() else { unreachable!("laid out above") };
                                let gpu = self.gpu.as_ref();
                                let ids: HashSet<u64> = crate::panels::kit::pictures(&self.m, laid, p.list.offset()).iter().map(|j| j.id).filter(|id| gpu.is_some_and(|g| g.has_image(*id))).collect();
                                let focused = match self.focus {
                                    Some(Focus::Panel(id)) => Some(id),
                                    _ => None,
                                };
                                crate::panels::kit::draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, laid, p.list.offset(), p.testids().0, &p.fields(), focused, &|id| ids.contains(&id), now_s);
                                // a reconnecting share's dot pulses (30 frames a second while it shows)
                                if crate::panels::kit::pulsing(laid, p.list.offset(), self.m.h) {
                                    self.clock.want(crate::anim::Why::Pulse, Duration::ZERO);
                                }
                                // Settings' open picker over its page (ruling 2)
                                if let Some(pick) = p.picker() {
                                    crate::settings::kit::draw_picker(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, pick);
                                }
                                // the artwork full size: the room dimmed, the cover min(80vw, 80vh), centred, its
                                // shadow under it (review B)
                                let r = crate::settings::kit::lightbox_rect(self.m.w, self.m.h);
                                if let Some(j) = p.lightbox_job((r.w * self.m.scale).round() as u32) {
                                    crate::ui::fill(&mut scene, crate::geom::Rect { x: 0.0, y: 0.0, w: self.m.w, h: self.m.h }, 0.0, [0.0, 0.0, 0.0, 0.82]);
                                    for (sr, radius, colour) in crate::settings::kit::lightbox_shadow(r) {
                                        crate::ui::fill(&mut scene, sr, radius, colour);
                                    }
                                    if self.gpu.as_ref().is_some_and(|g| g.has_image(j.id)) {
                                        scene.push(Tex::Image(j.id), crate::scene::Quad::rounded(r, 6.0, [1.0; 4]));
                                    }
                                    if scene.tracking() {
                                        scene.element(Element { testid: "art-lightbox", key: String::new(), rect: crate::geom::Rect { x: 0.0, y: 0.0, w: self.m.w, h: self.m.h }, text: String::new(), state: Default::default() });
                                    }
                                }
                                if moved || relaid {
                                    self.want();
                                }
                            }
                        }
                        Over::Pair => {
                            // the pairing QR over the wall (z-panel, after the panels)
                            if let Some(o) = self.pair.as_ref() {
                                let l = o.layout(&mut self.text, &self.m);
                                l.draw(&mut scene, &mut self.text, self.gpu.as_mut());
                            }
                        }
                        Over::Sheet => {
                            // the Add sheet, then the undo toast, over everything (z-sheet, in the web wall's order)
                            self.sync_focus(); // the sheet closed: its field and the keyboard go
                            if let Some(sh) = self.sheet.as_mut() {
                                sh.focused = self.focus == Some(Focus::NewPlaylist);
                                sh.keyboard_top = self.kb.shown().then(|| crate::keyboard::panel(&self.m).y);
                                sh.draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m);
                                if sh.step(self.frame_dt) {
                                    self.clock.want(crate::anim::Why::Slide, Duration::ZERO);
                                }
                            }
                        }
                        Over::Toast => {
                            if self.toast.as_ref().is_some_and(|t| !t.alive(now_ms)) {
                                self.toast = None;
                            }
                            if let Some(t) = self.toast.as_mut() {
                                t.draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, now_ms);
                                if t.rising(now_ms) {
                                    self.clock.want(crate::anim::Why::Toast, Duration::ZERO);
                                }
                            }
                        }
                        Over::Menu => {
                            // the destination menu, in the bar (z 40 inside its z-control): over the bar and
                            // the lyrics, under the rest (OVER_THE_BAR)
                            if self.picker.open {
                                let anchor = if self.picker_up { self.bar_layout.get("np-destination-button") } else { self.welcome.as_ref().and_then(|w| w.speaker()) };
                                if let Some(a) = anchor {
                                    self.picker.anchor = a;
                                }
                                let text = &mut self.text;
                                let screen = (self.m.w, self.m.h);
                                let m = crate::overlays::destinations::menu_on(self.picker.anchor, self.picker_up, &self.picker.list.destinations, self.picker.problem.as_deref(), &mut |s, st| text.estimate_width(s, st), screen);
                                crate::overlays::destinations::draw(&mut scene, &mut self.text, self.gpu.as_mut(), &m, &self.picker);
                                self.picker_menu = Some(m);
                            }
                        }
                    }
                }
            }
            // the resting wall, over everything but the keyboard (z 2147482000, F14.1)
            if rest_fading.is_some() {
                scene.fade(1.0);
            }
            if self.rest != crate::rest::Rest::Awake {
                let fade = rest_fade(self.rest_since, now_ms);
                if fade >= 1.0 {
                    scene.drop_quads(); // opaque: nothing under it is drawn
                } else {
                    self.clock.want(crate::anim::Why::RestFade, Duration::ZERO);
                }
                crate::rest::draw_base(&mut scene, &self.m, self.rest, fade >= 1.0);
                if self.rest == crate::rest::Rest::Rest {
                    match self.now_resting() {
                        Some(n) => self.draw_playing_rest(&mut scene, &n, fade),
                        None => self.draw_clock(&mut scene, fade),
                    }
                }
                // over it, what the wall would say awake: the rest view hid it (the owner, 2026-10-26)
                if let Some(n) = rest_note(self.rest, &self.link, self.player.waiting()) {
                    crate::overlays::banner::draw_note(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, n);
                }
            }
            // the wall keyboard, over everything (z 2147483000)
            if self.kb.shown() {
                let pressed = self.kb_touches.pressed();
                crate::keyboard::draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m, &self.kb, pressed, now_ms);
                if self.kb.moving(now_ms) {
                    self.clock.want(crate::anim::Why::KeyboardSlide, Duration::ZERO);
                }
            }
            let scanning = crate::chrome::rescanning_text(self.sync.as_ref()).is_some();
            // under a panel the chrome's slide is not seen: no frames for it (an open panel at rest
            // draws nothing)
            if self.chrome.animating(now_ms) && !cover.hides_frames() {
                self.clock.want(crate::anim::Why::ChromeSlide, Duration::ZERO);
            }
            // a bar button easing down or back (F3.9); once back it is let go
            if self.bar_pressed.is_some_and(|p| p.done(now_ms)) {
                self.bar_pressed = None;
            }
            if self.bar_pressed.is_some_and(|p| p.animating(now_ms)) {
                self.clock.want(crate::anim::Why::BarSlide, Duration::ZERO);
            }
            if scanning && self.chrome.shown(now_ms) && !cover.hides_frames() {
                self.clock.want(crate::anim::Why::Pulse, Duration::ZERO);
            }
            // (under a panel the chrome's hiding is not seen: no frame for it; the close draws it)
            self.chrome_at = self.chrome.hides_at().filter(|t| *t > now_ms && !cover.hides_frames()).map(|t| self.live.started + Duration::from_secs_f64(t / 1000.0));
            self.bar_at = self.bar.wake_at().filter(|t| *t > now_ms && self.player.has_current() && !cover.hides_frames()).map(|t| self.live.started + Duration::from_secs_f64(t / 1000.0));
            self.poll_destinations();
        }
        // the panel (z-panel) covers the pill as the web's does (final review)
        // with no shelf yet (the server down at start), the pill on its own
        if self.view.is_none() && self.link.banner() {
            crate::overlays::banner::draw(&mut scene, &mut self.text, self.gpu.as_mut(), &self.m);
        }
        if self.cfg.hud {
            let line = format!(
                "{} · {} spines · {} pictures · {} loading · rss {} MB",
                self.gpu.as_ref().map(|g| g.info.as_str()).unwrap_or("?"),
                self.view.as_ref().map(|v| v.spines()).unwrap_or(0),
                self.budget.len(),
                self.pictures.in_flight(),
                rss_mb().map(|v| v.to_string()).unwrap_or_else(|| "?".into())
            );
            let l = self.text.layout(&line, &Style { size: 13.0, colour: [0.7, 1.0, 0.7, 0.9], ..Style::default() }, None);
            self.text.draw(&mut scene, self.gpu.as_mut(), &l, [8.0, self.m.h - 20.0], Rotate::None, None);
        }
        scene
    }

    fn count_frame(&mut self, presented: Instant) {
        self.frames_since_log += 1;
        let gap = self.last_present.map(|l| presented.duration_since(l).as_secs_f32() * 1000.0);
        let stats = match &mut self.bench {
            Some(b) => {
                if b.by_phase.last().map(|p| p.0) != Some(b.phase) {
                    b.by_phase.push((b.phase, Stats::default()));
                }
                &mut b.by_phase.last_mut().unwrap().1
            }
            None => &mut self.stats,
        };
        if let Some(gap) = gap.filter(|g| *g < 100.0 && timed(self.continued)) {
            stats.frame(gap); // frames drawn back to back: the wall moving
        }
        if let Some(t) = self.pending_input.take() {
            stats.input(presented.duration_since(t).as_secs_f32() * 1000.0);
        }
        // The bench names each slow frame and what it did, so a stutter can be traced.
        if let (Some(b), Some(gap)) = (self.bench.as_ref(), gap.filter(|g| *g > 25.0 && *g < 100.0)) {
            let n = &self.frame_note;
            let px: u32 = n.uploads.iter().map(|(w, h)| w * h).sum();
            let p = b.parts.last().copied().unwrap_or_default();
            println!(
                "slow frame [{}] {gap:.1} ms after {:?}: pictures {:.1} (staging {:.1}, new arrays {:.1}) want {:.1} scene {:.1} budget {:.1} present {:.1} ms; {} uploads ({} kpx); {} quads, {} batches, {} draws{}; shelf: spines {:.1} titles {:.1} letters {:.1} ms, {} plain ({} shaped)",
                b.phase, self.continued, p[0], n.upload_ms[0], n.upload_ms[2], p[1], p[2], p[3], p[4], n.uploads.len(), px / 1000, n.quads, n.batches, self.gpu.as_ref().map(|g| g.draws()).unwrap_or(0), if n.rebuilt { "; scene built twice (glyphs)" } else { "" },
                n.shelf.0[0], n.shelf.0[1], n.shelf.0[2], n.shelf.1, n.shelf.2
            );
        }
        self.frame_note = FrameNote::default();
        self.last_present = Some(presented);
    }

    // ---- the test port ----

    fn automate(&mut self, c: Command) {
        let t = self.now_s();
        let touch = |phase, x, y, id| (phase, Pointer { source: Source::Touch, id, x, y, t });
        match c.req {
            Request::Tree => {
                let _ = c.reply.send(serde_json::json!({ "elements": self.elements.iter().map(element_json).collect::<Vec<_>>() }));
                return;
            }
            Request::Stats => {
                let mut f: Vec<f32> = self.stats.frames.iter().copied().collect();
                f.sort_by(|a, b| a.total_cmp(b));
                let p90 = f.get((f.len() as f32 * 0.9) as usize).copied().unwrap_or(0.0);
                let over = f.iter().filter(|v| **v > 25.0).count() as f32 / f.len().max(1) as f32;
                let _ = c.reply.send(serde_json::json!({
                    "frames": self.presented, "p90": p90, "over25": over, "rssMB": rss_mb(),
                    "inFlight": self.pictures.in_flight() + self.titles.in_flight(), "queued": self.pictures.queued() + self.titles.queued(),
                    "animating": animating_now(&self.clock, self.continued),
                    "wakeInMs": wake_in_ms(Instant::now(), &self.wakes().timed),
                }));
                return;
            }
            Request::Tap { x, y } => {
                let (p1, d) = touch(Phase::Down, x, y, 99);
                self.pointer(p1, d);
                let (p2, u) = touch(Phase::Up, x, y, 99);
                self.pointer(p2, u);
            }
            Request::Touch { phase, x, y, finger } => {
                let ph = match phase.as_str() {
                    "down" => Phase::Down,
                    "move" => Phase::Move,
                    _ => Phase::Up,
                };
                let (ph, p) = touch(ph, x, y, finger);
                self.pointer(ph, p);
            }
            Request::Wheel { dx, dy } => self.wheel(dx, dy),
            Request::Shot { path } => {
                self.shot = Some((path, c.reply));
                self.request();
                return;
            }
            Request::Meter { left, right, bands } => {
                let now = self.now_ms();
                if let Some(m) = self.meter.as_mut() {
                    m.push(crate::rest::meter::MeterFrame { left, right, bands }, now);
                }
                self.after_frame.push(c.reply);
                self.request();
                return;
            }
            Request::RestNow { as_playing } => {
                self.rest_as_playing = as_playing;
                self.resting.show_now();
                self.update_rest();
                self.after_frame.push(c.reply);
                self.request();
                return;
            }
            Request::Type { text } => {
                if self.key_touch() {
                    // answered once the woken wall is on screen (review A)
                    self.after_frame.push(c.reply);
                    self.request();
                    return;
                }
                self.type_text(&text)
            }
            Request::Key { key } => {
                if self.key_touch() {
                    self.after_frame.push(c.reply);
                    self.request();
                    return;
                }
                match port_key(&key) {
                    PortKey::Escape => {
                        self.escape();
                    }
                    PortKey::Arrow(k) => {
                        self.arrow_key(k);
                    }
                    PortKey::Field => {
                        self.field_key(&key);
                    }
                }
                self.after_frame.push(c.reply);
                self.request();
                return;
            }
            Request::Refresh => {
                // answered once the shelves it fetches are on screen
                self.refreshing.push(c.reply);
                self.refresh_shelf();
                return;
            }
            Request::Scrub { ys } => {
                let r = crate::overlays::rail::rect(&self.m);
                let x = r.x + r.w / 2.0;
                let last = ys.len() - 1;
                for (i, y) in ys.into_iter().enumerate() {
                    let ph = if i == 0 { Phase::Down } else { Phase::Move };
                    let (ph, p) = touch(ph, x, y, 98);
                    self.pointer(ph, p);
                    if i == last {
                        let (ph, p) = touch(Phase::Up, x, y, 98);
                        self.pointer(ph, p);
                    }
                }
            }
        }
        self.after_frame.push(c.reply);
        self.request();
    }

    // ---- the scripted run (--bench) ----

    fn step_bench(&mut self, now: Instant) -> bool {
        if self.view.is_none() {
            if self.bench.is_some() && bench_gave_up(self.live.started.elapsed(), false) {
                println!("bench: the shelf never came in {} s; giving up", BENCH_WAIT.as_secs());
                self.exit_code = Some(1);
                return true;
            }
            return false; // the run starts once the shelf is in
        }
        let presented = self.presented;
        let Some(b) = &mut self.bench else { return false };
        let Some(step) = b.steps.front() else {
            for (label, s) in &b.by_phase {
                if !s.frames.is_empty() && !label.starts_with("idle") {
                    println!("{}", s.summary(label));
                }
            }
            for (label, frames, secs) in &b.idles {
                println!("{label}: {frames} frames in {secs:.1} s = {:.1} frames a second", *frames as f32 / secs);
            }
            if let Some(t) = self.first_full {
                println!("first screen of pictures in {t:.2} s");
            }
            let names = ["pictures", "want", "scene", "budget", "present"];
            for (k, name) in names.iter().enumerate() {
                let mut v: Vec<f32> = b.parts.iter().map(|p| p[k]).collect();
                v.sort_by(|a, b| a.total_cmp(b));
                let at = |q: f32| v.get(((v.len() as f32 * q) as usize).min(v.len().saturating_sub(1))).copied().unwrap_or(0.0);
                println!("  {name:>8}: p50 {:.2} ms, p90 {:.2} ms, p99 {:.2} ms, max {:.2} ms", at(0.5), at(0.9), at(0.99), v.last().copied().unwrap_or(0.0));
            }
            let mut tr: Vec<f32> = crate::titles::RENDER_MS.lock().unwrap().iter().copied().collect();
            tr.sort_by(|a, b| a.total_cmp(b));
            if let Some(max) = tr.last() {
                println!("  title bake: {} titles, p50 {:.2} ms, p90 {:.2} ms, max {:.2} ms", tr.len(), tr[tr.len() / 2], tr[(tr.len() * 9) / 10], max);
            }
            let cpu: Vec<f32> = b.parts.iter().map(|p| p[0] + p[1] + p[2] + p[3]).collect();
            let slow = cpu.iter().filter(|c| **c > 10.0).count();
            println!("  frames whose work before present took over 10 ms: {slow} of {}", cpu.len());
            {
                use std::sync::atomic::Ordering::Relaxed;
                let (m, r) = (&crate::art::MADE, &crate::art::REMADE);
                println!("  made: {} pictures ({} again), {} titles ({} again)", m[0].load(Relaxed), r[0].load(Relaxed), m[1].load(Relaxed), r[1].load(Relaxed));
            }
            return true;
        };
        let at = *b.at.get_or_insert(now);
        let el = now.duration_since(at).as_secs_f32();
        let (cx, cy) = (self.m.w / 2.0, self.m.h / 2.0);
        let mut next = true;
        let mut pointer: Option<(Phase, f32, f32)> = None;
        let mut rail_touch: Option<(Phase, f32, f32)> = None;
        let mut to_marquee = false;
        let mut idle_until: Option<Instant> = None;
        let mut pointer_tap: Option<(f32, f32)> = None;
        let mut rest_now = false;
        let mut rest_playing: Option<crate::rest::meter::MeterKind> = None;
        let mut feed: Option<crate::rest::meter::MeterFrame> = None;
        let mut skip_rest = false;
        match step {
            Step::Phase(p) => b.phase = p,
            Step::Wait(s) => next = el >= *s,
            Step::RestPlaying(k) => {
                rest_playing = Some(*k);
            }
            Step::FeedMeter(s) => {
                // a beat of levels and a moving spectrum, at the feed's own 30 a second
                let t = el;
                let beat = (0.5 + 0.45 * (t * 7.0).sin()).abs();
                let bands = (0..48).map(|i| (0.5 + 0.45 * (t * 5.0 + i as f32 * 0.4).sin()).clamp(0.0, 1.0)).collect();
                feed = Some(crate::rest::meter::MeterFrame { left: beat, right: (beat * 0.9).min(1.0), bands });
                next = el >= *s;
            }
            Step::Idle(s) => {
                if b.idle_from.is_none() {
                    idle_until = Some(now + Duration::from_secs_f32(*s));
                }
                let from = *b.idle_from.get_or_insert(presented);
                next = el >= *s;
                if next {
                    b.idles.push((b.phase, presented - from, *s));
                    b.idle_from = None;
                }
            }
            Step::ToMarquee => to_marquee = true,
            Step::OpenAt(_) | Step::Close | Step::TapAt(..) => {}
            Step::TapHandle => pointer_tap = Some((cx, 20.0)),
            Step::TapSearch => {
                let podcasts = self.view.as_ref().is_some_and(|v| v.settings().podcasts);
                let rich = self.view.as_ref().is_some_and(|v| v.settings().rich_search);
                println!("bench: searching in {} mode", if rich { "rich" } else { "classic" });
                let r = crate::chrome::search_rect(podcasts);
                pointer_tap = Some((r.x + r.w / 2.0, r.y + r.h / 2.0));
            }
            Step::RestNow => rest_now = true,
            Step::TapButton(id) => {
                let podcasts = self.view.as_ref().is_some_and(|v| v.settings().podcasts);
                match crate::chrome::buttons(podcasts).into_iter().find(|b| b.testid == *id) {
                    Some(b) => pointer_tap = Some((b.rect.x + b.rect.w / 2.0, b.rect.y + b.rect.h / 2.0)),
                    None => println!("bench: no button {id}"),
                }
            }
            Step::TapPanel(id) => {
                // scrolled into view first when it is off the screen
                let h = self.m.h;
                let at = self.panel.as_mut().and_then(|p| {
                    let r = p.laid()?.ops.iter().find_map(|o| match o {
                        crate::panels::kit::Op::El { testid, r, .. } if testid == id => Some(*r),
                        _ => None,
                    })?;
                    if r.y - p.list.offset() < 0.0 || r.bottom() - p.list.offset() > h {
                        p.list.scroll_to_centre(r.y + r.h / 2.0);
                    }
                    let off = p.list.offset();
                    Some((r.x + r.w / 2.0, r.y - off + r.h / 2.0))
                });
                match at {
                    Some(p) => pointer_tap = Some(p),
                    None => println!("bench: no panel element {id}"),
                }
            }
            Step::TapKey(c) => {
                let k = crate::keyboard::keys(&self.m, self.kb.layer).into_iter().find(|(_, k)| k.kind == crate::keyboard::KeyKind::Char(*c));
                match k {
                    Some((r, _)) => pointer_tap = Some((r.x + r.w / 2.0, r.y + r.h / 2.0)),
                    None => println!("bench: no key {c}"),
                }
            }
            Step::TapHide => {
                let k = crate::keyboard::keys(&self.m, self.kb.layer).into_iter().find(|(_, k)| k.kind == crate::keyboard::KeyKind::Hide);
                if let Some((r, _)) = k.filter(|_| self.kb.shown()) {
                    pointer_tap = Some((r.x + r.w / 2.0, r.y + r.h / 2.0));
                }
            }
            Step::TapClear => {
                let podcasts = self.view.as_ref().is_some_and(|v| v.settings().podcasts);
                let r = crate::chrome::clear_rect(podcasts);
                pointer_tap = Some((r.x + r.w / 2.0, r.y + r.h / 2.0));
            }
            Step::ShowBar => {
                if self.player.has_current() {
                    let h = crate::bar::handle_rect(&self.m);
                    pointer_tap = Some((h.x + h.w / 2.0, h.y + h.h / 2.0));
                } else {
                    println!("bench: nothing is playing or paused, so no bar: its phase is skipped");
                    skip_rest = true;
                }
            }
            Step::ScrubDrag(dir) => match self.bar_layout.get("scrub") {
                Some(r) => {
                    let p = (el / 0.3).min(1.0);
                    let (ox, oy) = (r.x + r.w / 2.0 - dir * 150.0, r.y + r.h / 2.0);
                    let x = ox + dir * 300.0 * p;
                    if !b.swiping {
                        b.swiping = true;
                        pointer = Some((Phase::Down, ox, oy));
                        next = false;
                    } else if p < 1.0 {
                        pointer = Some((Phase::Move, x, oy));
                        next = false;
                    } else {
                        b.swiping = false;
                        pointer = Some((Phase::Cancel, x, oy));
                    }
                }
                None => println!("bench: no scrub (a live stream?): drag skipped"),
            },
            Step::Rail(from, to, secs) => {
                let r = crate::overlays::rail::rect(&self.m);
                let p = (el / secs).min(1.0);
                let y = r.y + r.h * (from + (to - from) * p);
                let x = r.x + r.w / 2.0;
                let phase = if !b.swiping {
                    b.swiping = true;
                    Phase::Down
                } else if p < 1.0 {
                    Phase::Move
                } else {
                    b.swiping = false;
                    Phase::Up
                };
                next = phase == Phase::Up;
                rail_touch = Some((phase, x, y));
            }
            Step::ScrubChart(id) => {
                let off = self.panel.as_ref().map_or(0.0, |p| p.list.offset());
                let r = self.panel.as_ref().and_then(|p| {
                    p.laid()?.ops.iter().find_map(|o| match o {
                        crate::panels::kit::Op::El { testid, r, .. } if testid == id => Some(*r),
                        _ => None,
                    })
                });
                match r {
                    None => println!("bench: no panel element {id}"),
                    Some(r) => {
                        // across the plot (74 in, 120 tall, 18 of time under it), from 10 % to 80 %
                        let pw = r.w - 74.0;
                        let (ox, oy) = (r.x + 74.0 + 0.1 * pw, r.bottom() - off - 18.0 - 60.0);
                        let p = el.min(1.0);
                        let x = ox + 0.7 * pw * p;
                        if !b.swiping {
                            b.swiping = true;
                            pointer = Some((Phase::Down, ox, oy));
                            next = false;
                        } else if p < 1.0 {
                            pointer = Some((Phase::Move, x, oy));
                            next = false;
                        } else {
                            b.swiping = false;
                            pointer = Some((Phase::Up, x, oy));
                        }
                    }
                }
            }
            Step::Swipe(_) | Step::SwipeV(_) | Step::ListSwipe(_) | Step::SlideH(_) => {
                let p = (el / 0.3).min(1.0);
                let list = self.shell.as_ref().and_then(|s| s.jewel()).map(|j| (j.list.x + j.list.w / 2.0, j.list.y + j.list.h / 2.0)).unwrap_or((cx, cy));
                let ((ox, oy), (vx, vy)) = match step {
                    Step::Swipe(dir) => ((cx, cy), (dir * self.m.w * 0.4, 0.0)),
                    Step::SwipeV(dir) => ((cx, cy), (0.0, dir * 160.0)),
                    Step::ListSwipe(dir) => (list, (0.0, dir * 250.0)),
                    Step::SlideH(dir) => ((self.m.w * 0.75, self.m.h - 80.0), (dir * 400.0, 0.0)),
                    _ => ((cx, cy), (0.0, 0.0)),
                };
                let (x, y) = (ox + vx * p, oy + vy * p);
                if !b.swiping {
                    b.swiping = true;
                    pointer = Some((Phase::Down, ox, oy));
                } else if p < 1.0 {
                    pointer = Some((Phase::Move, x, y));
                    next = false;
                } else {
                    b.swiping = false;
                    pointer = Some((Phase::Up, x, y));
                }
                if b.swiping && pointer.map(|p| p.0) == Some(Phase::Down) {
                    next = false;
                }
            }
        }
        let open_step = match step {
            Step::OpenAt(share) => Some((Some(*share), None)),
            Step::Close => Some((None, None)),
            Step::TapAt(x, y) => Some((None, Some((*x, *y)))),
            _ => None,
        };
        if next {
            let b = self.bench.as_mut().unwrap();
            b.steps.pop_front();
            b.at = None;
            if skip_rest {
                while b.steps.front().is_some_and(|s| !matches!(s, Step::Phase(_))) {
                    b.steps.pop_front();
                }
            }
        }
        if rest_now {
            self.resting.show_now();
            self.update_rest();
        }
        if let Some(k) = rest_playing {
            self.bench_meter = Some(k);
            self.meter = None;
            self.rest_as_playing = true;
            self.resting.show_now();
            self.update_rest();
        }
        if let Some(f) = feed {
            let now = self.now_ms();
            if let Some(m) = self.meter.as_mut() {
                m.push(f, now);
            }
        }
        if let Some((x, y)) = pointer_tap {
            let t = self.now_s();
            self.pointer(Phase::Down, Pointer { source: Source::Touch, id: 4, x, y, t });
            self.pointer(Phase::Up, Pointer { source: Source::Touch, id: 4, x, y, t });
        }
        match open_step {
            Some((Some(share), _)) if self.shell.is_none() => {
                // the spine nearest the point (review C: it often fell in a gap and opened nothing)
                let s = self.wall.current();
                match self.view.as_ref().and_then(|v| v.nearest_slot(&self.m, &self.wall, s, self.m.w * share)) {
                    Some(i) => self.open_spine(s, i),
                    None => println!("bench: nothing to open at {share} of the screen"),
                }
            }
            Some((None, None)) => {
                // say whether the panel's flick had anything to scroll (review A)
                if let Some(l) = self.panel.as_ref().and_then(|p| p.laid()) {
                    println!("bench: panel {:.0} px tall on a {:.0} px screen ({})", l.content_h, self.m.h, if l.content_h > self.m.h { "it scrolls" } else { "too short to scroll" });
                }
                self.escape();
            }
            Some((None, Some((x, y)))) => {
                let (x, y, t) = (self.m.w * x, self.m.h * y, self.now_s());
                self.pointer(Phase::Down, Pointer { source: Source::Touch, id: 3, x, y, t });
                self.pointer(Phase::Up, Pointer { source: Source::Touch, id: 3, x, y, t });
            }
            _ => {}
        }
        if idle_until.is_some() {
            self.bench_wake = idle_until; // nothing is touched: the bench only comes back at the end
        }
        if let Some((ph, x, y)) = rail_touch {
            let t = self.now_s();
            self.pointer(ph, Pointer { source: Source::Touch, id: 2, x, y, t });
        }
        if to_marquee {
            let albums = self.view.as_ref().and_then(|v| v.rows().iter().position(|r| r.kind == "albums"));
            if let (Some(v), Some(a)) = (self.view.as_ref(), albums) {
                if let Some(i) = v.first_marquee(&self.m, &mut self.text, a) {
                    let half = (self.m.w / 2.0 / self.m.pitch) as usize;
                    self.wall.jump_to(a, i.saturating_sub(half), &self.m);
                }
            }
        }
        if let Some((ph, x, y)) = pointer {
            let t = self.now_s();
            if ph == Phase::Up {
                // the last move, then the lift: a flick, as a finger leaves it
                self.pointer(Phase::Move, Pointer { source: Source::Touch, id: 1, x, y, t });
            }
            self.pointer(ph, Pointer { source: Source::Touch, id: 1, x, y, t });
        }
        false
    }
}

impl ApplicationHandler<AppEvent> for App {
    /// The wall is closing on its own (the GPU gone, the dev window's Escape): a display it turned
    /// off comes back on before it goes (spec "Details"; a kill is the unit's stop step's to undo).
    fn exiting(&mut self, _el: &ActiveEventLoop) {
        if self.power.exit() == crate::rest::PowerAsk::On {
            // the ordinary 10 s request: a server that is down must not hold the wall's exit
            if let Err(e) = self.http.send("POST", "/api/display/power", Some(&serde_json::json!({ "on": true }))) {
                log::warn!("display power on at exit: {e}");
            }
        }
    }

    fn resumed(&mut self, el: &ActiveEventLoop) {
        if self.window.is_some() {
            return;
        }
        let mut attrs = Window::default_attributes().with_title("Shelf").with_inner_size(self.cfg.window.map_or(LogicalSize::new(1600.0, 450.0), |(w, h)| LogicalSize::new(w, h)));
        if self.cfg.fullscreen {
            attrs = attrs.with_fullscreen(Some(Fullscreen::Borderless(None)));
        }
        let window = match el.create_window(attrs) {
            Ok(w) => Arc::new(w),
            Err(e) => {
                log::error!("no window: {e}");
                self.exit_code = Some(1);
                el.exit();
                return;
            }
        };
        if self.cfg.fullscreen {
            window.set_cursor_visible(false);
        }
        match Gpu::new(window.clone()) {
            Ok(g) => {
                log::info!("GPU: {}", g.info);
                self.gpu = Some(g);
            }
            Err(e) => {
                log::error!("no GPU: {e}");
                self.exit_code = Some(1);
                el.exit();
                return;
            }
        }
        let size = window.inner_size();
        self.window = Some(window.clone());
        self.resize_to(size.width, size.height, window.scale_factor() as f32);
        self.request();
    }

    fn new_events(&mut self, _el: &ActiveEventLoop, cause: StartCause) {
        self.live.stamp();
        if let StartCause::ResumeTimeReached { .. } = cause {
            let now = Instant::now();
            if self.retry_at.is_some_and(|t| t <= now) {
                self.retry_at = None;
                self.request();
            }
            if self.anim_at.is_some_and(|t| t <= now) {
                self.anim_at = None;
                self.request();
            }
            self.poll_destinations(); // the 30 s refresh while the bar is up (F6.2)
            self.search_due(); // a query typing has paused on
            // the lyrics' tick: a frame only when the line changes (ruling)
            if self.lyrics_at.is_some_and(|t| t <= now) {
                self.lyrics_at = None;
                let playing = self.player.status == "playing";
                let at = crate::lyrics::current_line(self.lyrics.lines(), self.smooth.at(self.now_ms(), playing));
                if self.lyrics.differs(at) {
                    self.request();
                } else {
                    self.lyrics_at = self.lyrics.tick_ms(playing && self.player.has_current()).map(|ms| now + Duration::from_millis(ms));
                }
            }
            if self.clock_at.is_some_and(|t| t <= now) {
                self.clock_at = None;
                self.request(); // the minute changed
            }
            if self.weather_at.is_some_and(|t| t <= now) {
                self.weather_at = None;
                self.request(); // the frame asks for it again
            }
            if self.rest_at.is_some_and(|t| t <= now) {
                self.rest_at = None;
                self.update_rest(); // draws only if the state changed
            }
            // Settings' polls (storage, art, Bluetooth, health…), only while it is open
            let poll_due = self.panel.as_ref().and_then(|p| p.next_poll()).is_some_and(|ms| ms <= self.now_ms());
            if poll_due {
                let at = self.now_ms();
                let fx = self.panel.as_mut().map(|p| p.poll(at)).unwrap_or_default();
                self.panel_effects(fx);
            }
            // the pairing QR looks for its new device every 2 s
            if self.pair.as_ref().and_then(|o| o.next_poll()).is_some_and(|ms| ms <= self.now_ms()) {
                let at = self.now_ms();
                let epoch = chrono::Utc::now().timestamp_millis() as f64;
                match self.pair.as_mut().map(|o| o.poll(at, epoch)) {
                    Some(Some(asks)) => asks.into_iter().for_each(|a| self.pair_request(a)),
                    Some(None) => {
                        self.pair = None;
                        self.request();
                    }
                    None => {}
                }
            }
            if self.meter_stale_at.is_some_and(|t| t <= now) {
                self.meter_stale_at = None;
                let at = self.now_ms();
                match self.meter.as_ref() {
                    Some(m) if m.gone_stale(at) => self.request(),
                    // a steady level still coming: look again when it may go stale
                    Some(m) => self.meter_stale_at = m.stale_in(at).map(|ms| now + Duration::from_secs_f64(ms / 1000.0)),
                    None => {}
                }
            }
            if self.waker_at.is_some_and(|t| t <= now) {
                self.waker_at = None;
                self.update_rest(); // the waking finger went silent: the state may change now
            }
            if self.display_retry_at.is_some_and(|t| t <= now) {
                self.display_retry_at = None;
                self.power.retry();
                if self.power.on_pending {
                    self.ask_display(crate::rest::PowerAsk::On);
                }
                self.update_rest(); // a failed Off, asked again if still off
            }
            if self.bar_at.is_some_and(|t| t <= now) {
                self.bar_at = None;
                self.request(); // the bar's 5 s are up: a frame to slide it down
            }
            if self.chrome_at.is_some_and(|t| t <= now) {
                self.chrome_at = None;
                self.request();
            }
            if self.bench_wake.is_some_and(|t| t <= now) {
                self.bench_wake = None;
                self.request();
            }
            // an open's timed waits (the 1500 ms fallback, the cover's 500 ms cap) have no frame of
            // their own: draw one when they are due (review C)
            let now_ms = self.now_ms();
            if self.shell.as_ref().and_then(|s| s.wake_at()).is_some_and(|t| t <= now_ms) {
                self.request();
            }
            // nor does the toast's going (review D: on a still wall it stayed, the loop waking
            // every 10 ms for it)
            if self.toast.as_ref().is_some_and(|t| !t.alive(now_ms)) {
                self.request();
            }
            if [self.pictures.next_retry(), self.titles.next_retry()].into_iter().flatten().any(|t| t <= now) {
                self.want(); // pictures that failed (NAS down) are asked for again, without a touch
            }
        }
    }

    fn user_event(&mut self, _el: &ActiveEventLoop, ev: AppEvent) {
        match ev {
            AppEvent::Wall(d, seq) => {
                if !took(&self.shelf_seq, seq) {
                    return; // an older fetch than one already shown (review D)
                }
                let d = *d;
                log::info!("{} shelves, {} items", d.shelves.len(), d.shelves.iter().map(|s| s.items.len()).sum::<usize>());
                let mut v = WallView::new(d.settings, d.shelves);
                v.set_synthetic(data::synthetic_items(&self.player, &d.top));
                v.set_query(crate::search::shelf_query(v.settings().rich_search, &self.query));
                self.top = d.top;
                self.wall.set_counts(&v.counts());
                self.rail_first = rail_first_of(&v);
                // the remembered switch's album, to find it again on the new shelf (final review)
                let next_id = self.shell.as_ref().and_then(|sh| sh.open.next()).and_then(|(s, i)| self.view.as_ref()?.item(s, i).map(|it| it.id.clone()));
                self.view = Some(v);
                // Settings shows the shelf's values as they are now (the web re-renders from it)
                if let (Some(p), Some(v)) = (self.panel.as_mut(), self.view.as_ref()) {
                    let fx = p.shelf_changed(v.settings(), album_sample(v));
                    self.panel_effects(fx);
                }
                let now = self.now_ms();
                if let (Some(sh), Some(v)) = (self.shell.as_mut(), self.view.as_ref()) {
                    follow_open(&mut sh.open, v, &sh.item.id, next_id.as_deref(), now);
                }
                if let Some(route) = self.shell.as_ref().and_then(|sh| sh.refetch_on_shelf_refresh()) {
                    self.fetch_detail(route);
                }
                self.follow_results(); // rich search turned on or off in Settings, mid-query
                self.after_frame.append(&mut self.refreshing);
                if let Some(w) = self.window.clone() {
                    let s = w.inner_size();
                    self.resize_to(s.width, s.height, w.scale_factor() as f32);
                }
                self.request();
            }
            AppEvent::Player(p) => {
                let was_playing = self.player.status == "playing";
                let was_resting = self.now_resting();
                let sink_moved = self.player.raw["sink"] != p.raw["sink"] || self.player.raw["sinkKind"] != p.raw["sinkKind"];
                // Reports come several a second while playing: only one the wall shows draws.
                // the bar shows the second, the volume, the error: only while it is up (stage 3)
                let now = self.now_ms();
                let changed = self.player.shows_differently(&p) || (self.bar.shown(now) && self.player.bar_differs(&p)) || self.player.has_current() != p.has_current();
                self.playing = p.playing_ref().map(|(id, active)| PlayingRef { id, active });
                let items = data::synthetic_items(&p, &self.top);
                self.rows_change(|v| v.set_synthetic(items));
                let album = p.current_album();
                if album != self.ambient_album {
                    let now_ms = self.now_ms();
                    match album.as_ref().map(|a| self.ambient_colours.get(a).copied()) {
                        Some(Some(c)) => self.ambient.set(Some(c), now_ms),
                        Some(None) => {} // its colour comes with the next pictures (want)
                        None => self.ambient.set(None, now_ms),
                    }
                    self.ambient_album = album;
                    self.want();
                }
                let was = self.player.playing_work_id().map(str::to_string);
                self.scrub.follow(p.current_work_id()); // a new track ends a scrub, with no seek
                // lyrics: the new song's asked for, the last one's gone at once (Review Focus 4)
                let had = self.lyrics.button();
                self.smooth.report(p.position_s(), now, p.status == "playing");
                if let Some(work) = self.lyrics.track(p.current_work_id()) {
                    self.fetch_lyrics(work);
                }
                if self.lyrics.button() != had {
                    self.request();
                }
                self.player = p;
                if was_playing != (self.player.status == "playing") {
                    if was_playing {
                        self.resting.music_stopped(now); // dark only its time after the music (2026-11-17)
                    }
                    self.update_rest(); // the music started or stopped: rest follows at once
                }
                if sink_moved {
                    // "Playing on" follows the list: asked for now, not in 30 s (review B)
                    self.picker.sink_moved();
                    self.poll_destinations();
                }
                // a move between a Sonos and an output it can read turns the feed on or off
                self.sync_meter(false);
                if rest_redraws(self.rest, was_resting.as_ref(), self.now_resting().as_ref()) {
                    self.want(); // a new cover is asked for at once
                    self.request();
                }
                let now_playing = self.player.playing_work_id().map(str::to_string);
                let news = self.shell.as_mut().map(|sh| {
                    sh.set_playing(now_playing.as_deref());
                    sh.player_said(&self.player);
                    (sh.set_player(&self.player), sh.route.clone())
                });
                // the open Play Queue's cover is the playing album's (F9.3)
                let queue_face = self.shell.as_ref().filter(|s| s.route == crate::detail::Route::Queue && !s.closing()).map(|s| crate::cover::face_of(&s.route, None, &s.item, None, self.player.current_album().as_deref(), &self.view.as_ref().map(|v| v.settings().theme.clone()).unwrap_or_default()));
                if let Some(face) = queue_face.filter(|f| Some(f) != self.shell_face.as_ref()) {
                    self.set_shell_face(face);
                    self.request();
                }
                match news {
                    Some((crate::views::ViewNews::Refetch, crate::detail::Route::Station(id))) => {
                        self.fetch_station_parts(id, false); // its history alone (F7.1)
                        self.request();
                    }
                    Some((crate::views::ViewNews::Refetch, route)) => {
                        self.fetch_detail(route);
                        self.want();
                        self.request();
                    }
                    Some((crate::views::ViewNews::Redraw, _)) => {
                        self.want(); // its pictures may have changed (a station's live art)
                        self.request();
                    }
                    _ => {}
                }
                if changed || was != now_playing {
                    self.request();
                }
            }
            AppEvent::SocketOpen => {
                log::info!("socket open");
                self.sync_meter(true); // the server forgot this socket's meter
                // it may be able to switch the display now: what failed while it was gone is
                // asked at once (review C)
                self.display_retry_at = None;
                if self.power.reconnected() {
                    self.ask_display(crate::rest::PowerAsk::On);
                }
                self.update_rest();
                self.link.opened();
                self.request();
                if std::mem::take(&mut self.socket_dropped) {
                    // the server came back (a restart): its shelves may have changed
                    self.refresh_shelf();
                }
            }
            // a phone starred, edited or changed a setting: the shelves (and Settings) follow
            AppEvent::Changed => self.refresh_shelf(),
            AppEvent::SocketClosed => {
                log::warn!("socket closed; reconnecting");
                self.socket_dropped = true;
                self.link.closed();
                self.request();
            }
            AppEvent::Picture => self.request(),
            AppEvent::Artist { name, seq, albums } => {
                if let Some(a) = self.artist.as_mut().filter(|a| a.name == name) {
                    a.loaded(seq, albums);
                    a.measure(&self.m, &mut self.text);
                    self.want();
                    self.request();
                }
            }
            AppEvent::DisplayAnswer { ask, ok, status } => {
                if status == Some(404) {
                    self.power.refused();
                    self.display_retry_at = None;
                } else if let Some(ms) = self.power.answered(ask, ok) {
                    self.display_retry_at = Some(Instant::now() + Duration::from_millis(ms));
                }
            }
            AppEvent::Meter(f) => {
                let now = self.now_ms();
                if let Some(m) = self.meter.as_mut() {
                    // a meter at rest starts its frames again on a frame that changes something;
                    // one moving draws on its own clock, and silence draws nothing
                    if m.push(f, now) && !self.clock.whys().contains(&crate::anim::Why::Meter) {
                        self.request();
                    }
                }
            }
            AppEvent::Weather(w) => {
                // an answer for a clock that has gone is dropped (reviews A and B)
                if clock_showing(self.rest, self.now_resting().is_some()) {
                    self.weather = w;
                    self.request();
                }
            }
            AppEvent::Pair { serial, ask, result } => {
                let now = self.now_ms();
                if let Some(o) = self.pair.as_mut().filter(|o| o.serial == serial) {
                    match o.answer(ask, result, now) {
                        Some(asks) => asks.into_iter().for_each(|a| self.pair_request(a)),
                        // a new device came, or the code ran out
                        None => self.pair = None,
                    }
                    self.request();
                }
            }
            AppEvent::PanelAnswer(a) => {
                let fx = crate::panels::deliver(&mut self.panel, a);
                self.panel_effects(fx);
                self.want();
                self.request();
            }
            AppEvent::PlaylistCreated { sheet, result } => {
                if sheet == self.sheet_serial {
                    match result {
                        Ok(()) => self.sheet = None,
                        Err(e) => {
                            if let Some(sh) = self.sheet.as_mut() {
                                sh.create_failed(e);
                            }
                        }
                    }
                    self.sync_focus();
                    self.request();
                }
            }
            AppEvent::Search { seq, answer } => {
                self.results.loaded(seq, answer);
                self.results_laid();
            }
            AppEvent::SongHits { seq, query, answer } => {
                self.song_search.loaded(seq, answer);
                let albums: std::collections::HashSet<String> = self.song_search.data.songs.iter().map(|s| s.album_work_id.clone()).collect();
                self.rows_change(|v| v.set_song_hits(&query, albums));
                self.request();
            }
            AppEvent::Lyrics { work, data } => {
                let was = self.lyrics.button();
                self.lyrics.loaded(&work, data);
                if self.lyrics.button() != was {
                    self.request();
                }
            }
            AppEvent::Destinations(list) => {
                self.picker.loaded(list);
                self.request();
            }
            AppEvent::DestinationChosen(r) => {
                let was_open = self.picker.open;
                self.picker.chosen(r);
                // closed by the answer (a late one for an earlier opening leaves the menu be)
                if was_open && !self.picker.open {
                    self.close_picker();
                }
                self.poll_destinations();
                self.request();
            }
            AppEvent::Playlists(r) => {
                if let Some(s) = self.sheet.as_mut() {
                    s.set_playlists(r.map(|l| l.playlists).unwrap_or_default());
                }
                self.request();
            }
            AppEvent::Detail { serial, seq, result } => {
                if serial != self.shell_serial || !took(&self.detail_seq, seq) {
                    return; // for a view since closed, or older than one already shown (review D)
                }
                let now = self.now_ms();
                let now_album = self.player.current_album();
                let mut pending_face = None;
                // a station's schedule and history come after its record, on their own (F7.1)
                let station = match (&result, self.shell.as_ref().map(|s| &s.route)) {
                    (Ok(_), Some(crate::detail::Route::Station(id))) => Some(*id),
                    _ => None,
                };
                if let Some(sh) = self.shell.as_mut() {
                    match result {
                        Ok(d) => {
                            // a playlist's faces come from its own items once they are here; not for an
                            // open that is folding or whose spine has left (review C: a stale index)
                            let here = self.view.as_ref().and_then(|v| v.item(sh.open.shelf, sh.open.index)).is_some_and(|it| it.id == sh.item.id);
                            if here && !sh.closing() {
                                let spine_tex = self.view.as_ref().and_then(|v| v.picture_id(sh.open.shelf, sh.open.index));
                                let theme = self.view.as_ref().map(|v| v.settings().theme.clone()).unwrap_or_default();
                                let face = crate::cover::face_of(&sh.route, Some(&d), &sh.item, spine_tex, now_album.as_deref(), &theme);
                                if Some(&face) != self.shell_face.as_ref() {
                                    pending_face = Some(face);
                                }
                            }
                            let row_h = crate::views::rows::row_h(self.view.as_ref().map_or("compact", |v| v.settings().track_rows.as_str()));
                            sh.set_view(crate::views::build(&sh.route, d, row_h, &self.player), now);
                            sh.view_came(&self.player);
                        }
                        Err(e) => {
                            log::warn!("{:?}: {e}", sh.route);
                            sh.failed(now);
                        }
                    }
                }
                if let Some(face) = pending_face {
                    self.set_shell_face(face);
                }
                if let Some(id) = station {
                    self.fetch_station_parts(id, true);
                }
                self.want();
                self.request();
            }
            AppEvent::StationPart { serial, part } => {
                if serial != self.shell_serial {
                    return;
                }
                if self.shell.as_mut().map(|s| s.station_part(part)) == Some(crate::views::ViewNews::Redraw) {
                    self.want(); // On now's art may be wanted now
                    self.request();
                }
            }
            AppEvent::Called { tag, result } => {
                use crate::calls::CallTag;
                if let Err((i, e)) = &result {
                    log::warn!("call {i} of {tag:?} failed: {e}");
                }
                let now = self.now_ms();
                let refetch = |me: &mut App, r: &crate::detail::Route| {
                    if me.shell.as_ref().is_some_and(|s| &s.route == r) {
                        me.fetch_detail(r.clone()); // what the server says now, failure or not
                    }
                };
                match tag {
                    CallTag::RefreshShelf => self.refresh_shelf(),
                    CallTag::Refetch(r) => refetch(self, &r),
                    CallTag::RefetchAndShelf(r) => {
                        refetch(self, &r);
                        self.refresh_shelf();
                    }
                    // taken off the shelf: the undo toast, the shelf again, the close (F2.2)
                    CallTag::Hidden { work_id, title } => {
                        if result.is_ok() {
                            self.toast = Some(crate::overlays::toast::Undo::new(&work_id, &title, now));
                            self.refresh_shelf();
                            // the album taken off, if it is still the open one (review D: a switch
                            // in the meantime closed whatever was open now)
                            if let Some(sh) = self.shell.as_mut().filter(|s| s.item.id == work_id) {
                                sh.open.close(now);
                            }
                        }
                    }
                    // a playlist item removed: say why if not, and show the list as it is (F3.3)
                    CallTag::PlaylistRemove(r) => {
                        let note = result.as_ref().err().map(|(_, e)| crate::views::playlist::remove_note(e).to_string());
                        if let Some(sh) = self.shell.as_mut().filter(|s| s.route == r) {
                            sh.set_note(note);
                        }
                        refetch(self, &r);
                        if result.is_ok() {
                            self.refresh_shelf();
                        }
                    }
                    // added to a playlist: the sheet closes, or stays and says so (bug 8)
                    // only the sheet it came from (review D: an earlier sheet's result closed a later one)
                    CallTag::SheetAdd { .. } if sheet_gone(self.sheet_serial, self.sheet.is_some(), &tag) => {}
                    CallTag::SheetAdd { name, .. } => match &result {
                        Ok(()) => self.sheet = None,
                        Err(_) => {
                            if let Some(s) = self.sheet.as_mut() {
                                s.add_failed(&name);
                            }
                        }
                    },
                    CallTag::CloseSheet => self.sheet = None,
                    CallTag::Cover => {
                        if result.is_err() {
                            if let Some(sh) = self.shell.as_mut() {
                                sh.view_came(&self.player);
                            }
                            self.request();
                        }
                    }
                    CallTag::SheetError(_) | CallTag::None => {}
                }
                self.request();
            }
            AppEvent::Sync(s) => {
                let was = crate::chrome::rescanning_text(self.sync.as_ref());
                self.sync = s;
                // a new library's first sync is done: Settings opens, its Library check open at
                // the top with the summary (the check fold opens with Settings)
                let settings_open = self.panel.as_ref().is_some_and(|p| p.kind() == crate::panels::PanelKind::Settings);
                let album = self.shell.as_ref().is_some_and(|sh| !sh.open.is_closing());
                let at = Opening {
                    awake: self.rest == crate::rest::Rest::Awake,
                    settings_open,
                    busy: something_open(self.panel.is_some(), self.sheet.is_some(), album, &self.search.value) || self.artist.is_some() || self.pair.is_some(),
                };
                if let Some((source_id, open)) = self.new_library.decide(self.sync.as_ref(), at) {
                    if open {
                        self.open_panel(crate::panels::PanelKind::Settings);
                    }
                    self.calls.send(crate::calls::CallTag::None, vec![crate::calls::Call::LibraryOpened { source_id }]);
                }
                if crate::chrome::rescanning_text(self.sync.as_ref()) != was && self.chrome.shown(self.now_ms()) {
                    self.request();
                }
            }
            AppEvent::Art(a) => {
                let was = crate::overlays::pills::art_text(self.art);
                self.art = a;
                if crate::overlays::pills::art_text(a) != was {
                    self.request();
                }
            }
            AppEvent::Automation(c) => self.automate(c),
        }
    }

    fn about_to_wait(&mut self, el: &ActiveEventLoop) {
        self.live.stamp();
        let now = Instant::now();
        let ago = frame_lateness(self.request_at.map(|t| now.duration_since(t)), self.last_frame_took);
        self.live.frame_ago.store(ago.map(|v| v.min(u32::MAX - 1)).unwrap_or(u32::MAX), Ordering::SeqCst);
        if self.log_at.elapsed() >= LOG_EVERY {
            log::info!("rss {} MB, {} frames in {} min", rss_mb().map(|v| v.to_string()).unwrap_or_else(|| "?".into()), self.frames_since_log, LOG_EVERY.as_secs() / 60);
            self.log_at = Instant::now();
            self.frames_since_log = 0;
        }
        let mut wake = now + TICK;
        for t in self.wakes().all().into_iter().flatten() {
            wake = wake.min(t.max(now + Duration::from_millis(10)));
        }
        el.set_control_flow(ControlFlow::WaitUntil(wake));
    }

    fn window_event(&mut self, el: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {
        let scale = self.m.scale.max(0.5);
        // a key is someone there (F13.3); one that wakes the resting wall does nothing else
        if let WindowEvent::KeyboardInput { event: k, .. } = &event {
            if k.state == ElementState::Pressed && self.key_touch() {
                return;
            }
        }
        match event {
            WindowEvent::CloseRequested => el.exit(),
            WindowEvent::KeyboardInput { event, .. }
                if event.state == ElementState::Pressed && event.logical_key == winit::keyboard::Key::Named(winit::keyboard::NamedKey::Escape) =>
            {
                // the topmost open thing closes (ruling 3); with nothing open the dev window quits
                if !self.escape() && !self.cfg.fullscreen {
                    el.exit()
                }
            }
            WindowEvent::Resized(size) => {
                let s = self.window.as_ref().map(|w| w.scale_factor() as f32).unwrap_or(1.0);
                self.resize_to(size.width, size.height, s);
                self.request();
            }
            WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                if let Some(w) = self.window.clone() {
                    let s = w.inner_size();
                    self.resize_to(s.width, s.height, scale_factor as f32);
                    self.request();
                }
            }
            WindowEvent::Focused(false) => {
                // A lift that never comes must not lock the wall's touch out.
                self.filter.reset();
                self.waker.reset();
                self.recog.reset();
                self.dragging = false;
                // the dropped finger was someone there: the wall wakes for it (review B)
                self.update_rest();
            }
            WindowEvent::RedrawRequested => self.redraw(el),
            WindowEvent::Touch(t) => {
                let phase = match t.phase {
                    TouchPhase::Started => Phase::Down,
                    TouchPhase::Moved => Phase::Move,
                    TouchPhase::Ended => Phase::Up,
                    TouchPhase::Cancelled => Phase::Cancel,
                };
                let p = Pointer { source: Source::Touch, id: t.id, x: t.location.x as f32 / scale, y: t.location.y as f32 / scale, t: self.now_s() };
                self.pointer(phase, p);
            }
            WindowEvent::KeyboardInput { event, .. } if event.state == ElementState::Pressed && self.focus.is_some() => {
                if event.repeat && matches!(event.logical_key, winit::keyboard::Key::Named(winit::keyboard::NamedKey::Enter)) {
                    return; // a held Enter creates once (review D minor)
                }
                // a real keyboard types into the focused field (ruling 7); arrows do nothing there
                use winit::keyboard::{Key, NamedKey};
                match &event.logical_key {
                    Key::Named(NamedKey::Backspace) => {
                        self.field_key("Backspace");
                    }
                    Key::Named(NamedKey::Enter) => {
                        self.field_key("Enter");
                    }
                    _ => {
                        if let Some(t) = event.text.as_ref() {
                            self.type_text(t);
                        }
                    }
                }
            }
            // a slider key let go sends what its repeats held back (final review)
            WindowEvent::KeyboardInput { event, .. } if event.state == ElementState::Released => {
                use winit::keyboard::{Key, NamedKey};
                if matches!(event.logical_key, Key::Named(NamedKey::ArrowLeft | NamedKey::ArrowRight | NamedKey::ArrowUp | NamedKey::ArrowDown)) {
                    let now = self.now_ms();
                    let fx = self.panel.as_mut().map(|p| p.slider_key_up(now)).unwrap_or_default();
                    if !fx.is_empty() {
                        self.panel_effects(fx);
                        self.request();
                    }
                }
            }
            WindowEvent::KeyboardInput { event, .. } if event.state == ElementState::Pressed => {
                use winit::keyboard::{Key, NamedKey};
                // the arrows, Home and End: Settings' slider or the shelves (arrow_key)
                let nav = match &event.logical_key {
                    Key::Named(NamedKey::ArrowLeft) => Some("ArrowLeft"),
                    Key::Named(NamedKey::ArrowRight) => Some("ArrowRight"),
                    Key::Named(NamedKey::ArrowUp) => Some("ArrowUp"),
                    Key::Named(NamedKey::ArrowDown) => Some("ArrowDown"),
                    Key::Named(NamedKey::Home) => Some("Home"),
                    Key::Named(NamedKey::End) => Some("End"),
                    _ => None,
                };
                if let Some(k) = nav {
                    if self.arrow_key(k) {
                        self.request();
                    }
                }
            }
            WindowEvent::CursorLeft { .. } => {
                self.hover_x = None;
                self.request();
            }
            WindowEvent::CursorMoved { position, .. } => {
                self.cursor = (position.x as f32 / scale, position.y as f32 / scale);
                if self.filter.hover_ok(self.now_s()) && self.panel.is_none() && self.rest == crate::rest::Rest::Awake {
                    self.hover_x = Some(self.cursor.0);
                    self.request();
                }
                if self.mouse_down {
                    let p = Pointer { source: Source::Mouse, id: 0, x: self.cursor.0, y: self.cursor.1, t: self.now_s() };
                    self.pointer(Phase::Move, p);
                }
            }
            WindowEvent::MouseInput { state, button: MouseButton::Left, .. } => {
                let phase = if state == ElementState::Pressed { Phase::Down } else { Phase::Up };
                self.mouse_down = phase == Phase::Down;
                let p = Pointer { source: Source::Mouse, id: 0, x: self.cursor.0, y: self.cursor.1, t: self.now_s() };
                self.pointer(phase, p);
            }
            WindowEvent::MouseWheel { delta, .. } => {
                let (dx, dy) = match delta {
                    MouseScrollDelta::PixelDelta(p) => (p.x as f32 / scale, p.y as f32 / scale),
                    MouseScrollDelta::LineDelta(x, y) => (x * 60.0, y * 60.0),
                };
                self.wheel(dx, dy);
                // resting, a wheel does nothing: no frame (review C)
                if self.rest == crate::rest::Rest::Awake {
                    self.pending_input.get_or_insert_with(Instant::now);
                    self.request();
                }
            }
            // another button: someone there, and its release wakes a resting wall, as the web's
            // pointerdown and the rest view's pointerup take any button (review C); the shelf
            // takes only the left
            WindowEvent::MouseInput { state, .. } => {
                let now = self.now_ms();
                self.resting.touched(now);
                if state == ElementState::Released && self.rest != crate::rest::Rest::Awake {
                    self.waker.reset();
                    self.update_rest();
                }
            }
            _ => {}
        }
    }
}

// ---- timing ----

#[derive(Default)]
struct Stats {
    frames: VecDeque<f32>,
    latency: VecDeque<f32>,
}

impl Stats {
    fn frame(&mut self, ms: f32) {
        push_bounded(&mut self.frames, ms);
    }
    fn input(&mut self, ms: f32) {
        push_bounded(&mut self.latency, ms);
    }
    fn summary(&self, label: &str) -> String {
        let pct = |v: &VecDeque<f32>, p: f32| -> f32 {
            if v.is_empty() {
                return 0.0;
            }
            let mut s: Vec<f32> = v.iter().copied().collect();
            s.sort_by(|a, b| a.total_cmp(b));
            s[((s.len() as f32 * p) as usize).min(s.len() - 1)]
        };
        let over = self.frames.iter().filter(|f| **f > 25.0).count() as f32 / self.frames.len().max(1) as f32;
        format!(
            "{label}: {} frames, p50 {:.1} ms, p90 {:.1} ms, p99 {:.1} ms, {:.0}% over 25 ms | input->frame p50 {:.1} ms, p90 {:.1} ms | rss {} MB",
            self.frames.len(),
            pct(&self.frames, 0.5),
            pct(&self.frames, 0.9),
            pct(&self.frames, 0.99),
            over * 100.0,
            pct(&self.latency, 0.5),
            pct(&self.latency, 0.9),
            rss_mb().map(|v| v.to_string()).unwrap_or_else(|| "?".into())
        )
    }
}

/// The heartbeat's frame figure: how long a frame that was asked for has waited, or none when
/// nothing is waiting (an idle wall draws nothing, so it has no lateness to report).
/// The heartbeat's frameAgoMs: how long the frame asked for has waited, else how long the last
/// one took to come (F12.2); none before the first.
pub fn frame_lateness(waiting: Option<Duration>, last: Option<Duration>) -> Option<u32> {
    waiting.or(last).map(|d| d.as_millis().min(u32::MAX as u128) as u32)
}

/// How long the bench waits for the shelf before it gives up (exit 1).
const BENCH_WAIT: Duration = Duration::from_secs(60);

pub fn bench_gave_up(waited: Duration, shelf_in: bool) -> bool {
    !shelf_in && waited > BENCH_WAIT
}

/// Only the latest frames are kept: the wall runs for weeks.
const STATS_KEPT: usize = 4096;

fn push_bounded(v: &mut VecDeque<f32>, x: f32) {
    v.push_back(x);
    while v.len() > STATS_KEPT {
        v.pop_front();
    }
}

enum Step {
    Wait(f32),
    /// A swipe across 40% of the screen in 0.3 s: -1 moves on into the shelf.
    Swipe(f32),
    /// A swipe up (-1, on to the next shelf) or down 160 px in 0.3 s.
    SwipeV(f32),
    /// A finger down the A–Z rail from one share of its height to another, over this long (s).
    Rail(f32, f32, f32),
    /// Put the albums shelf's first marquee title in the middle of the screen.
    ToMarquee,
    /// Nothing touched for this long (s): the frames drawn are counted, not timed.
    Idle(f32),
    Phase(&'static str),
    /// Open the spine at this share of the screen's width (as a tap would).
    OpenAt(f32),
    /// Close what is open (as Escape).
    Close,
    /// A finger down and up at these shares of the screen (a tap outside an open album).
    TapAt(f32, f32),
    /// A drag up (-1) or down 250 px in 0.3 s in the open album's track list.
    ListSwipe(f32),
    /// A sideways drag of 400 px in 0.3 s across the bottom of the screen (slides an open album).
    SlideH(f32),
    /// Tap the bar's handle (stage 3). With no track there is no bar: the rest is skipped.
    ShowBar,
    /// A drag of 300 px in 0.3 s along the scrub, ended by a cancel: it seeks nothing (F4.4).
    ScrubDrag(f32),
    /// Tap the chrome's handle, then the search box (stage 4); says which search mode runs.
    TapHandle,
    TapSearch,
    /// Tap a key of the wall keyboard, and the search's ✕.
    TapKey(char),
    TapClear,
    /// The keyboard's ⌄: focus off the box, the keyboard away.
    TapHide,
    /// Tap the chrome's button with this test id (stage 5: a panel).
    TapButton(&'static str),
    /// Tap the open panel's element with this test id, where it is on screen (stage 7).
    TapPanel(&'static str),
    /// A finger across a health chart's plot (its test id), 70 % of it in 1 s: a scrub.
    ScrubChart(&'static str),
    /// Rest now (stage 6), as the test port's rest-now.
    RestNow,
    /// Rest as if the paused track played, with this meter (ruling 9).
    RestPlaying(crate::rest::meter::MeterKind),
    /// Feed the meter synthetic frames for this long (s), as the server's feed would.
    FeedMeter(f32),
}

/// What one frame did (the bench prints it for a slow one).
#[derive(Default)]
struct FrameNote {
    uploads: Vec<(u32, u32)>,
    quads: usize,
    batches: usize,
    rebuilt: bool,
    /// The shelf's own part of the scene: ms in spines, baked titles, plain letters; plain titles, shaped.
    shelf: ([f32; 3], usize, usize),
    /// Upload time in the GPU: staging, (unused), new arrays (ms).
    upload_ms: [f32; 3],
}

/// Why frames are coming, for the test port's stats: the clock's reasons and any frame asked for
/// at once (a move, a hover easing, pictures arriving).
fn animating_now(clock: &crate::anim::Clock, c: Continued) -> Vec<String> {
    let mut v: Vec<String> = clock.whys().iter().map(|w| format!("{w:?}")).collect();
    match c {
        Continued::Moving => v.push("Moving".into()),
        Continued::Uploads => v.push("Uploads".into()),
        Continued::Bench => v.push("Bench".into()),
        Continued::Animating | Continued::No => {} // the clock's own reasons say which
    }
    v
}

/// Whether a frame's gap counts toward smoothness: only when the frame before asked for it at once.
fn timed(c: Continued) -> bool {
    c != Continued::No
}

/// Why the frame before this one asked for this one at once (None: it did not; this frame came
/// when something arrived, so its gap is waiting, not drawing).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Continued {
    #[default]
    No,
    /// A one-shot animation asked for the next frame at once (an album opening, the chrome sliding).
    Animating,
    Moving,
    Uploads,
    Bench,
}

struct Bench {
    steps: VecDeque<Step>,
    at: Option<Instant>,
    phase: &'static str,
    swiping: bool,
    by_phase: Vec<(&'static str, Stats)>,
    /// An idle stretch running: the frames presented when it began.
    idle_from: Option<u64>,
    /// Each idle stretch: its phase, frames drawn, seconds.
    idles: Vec<(&'static str, u64, f32)>,
    /// Each frame's time in its parts: pictures, want, scene, budget, present (ms).
    parts: Vec<[f32; 5]>,
}

/// The spike's run: settle, six swipes on into new pictures, six back and forth.
/// The bench's Settings phase (stage 7): opened, three folds opened, the page flicked, closed.
/// How the wall is doing: its charts flicked past and one scrubbed, while it reads every 15 s.
fn health_phase() -> Vec<Step> {
    use Step::*;
    vec![
        Phase("health charts"), TapHandle, Wait(0.6), TapButton("settings-open"), Wait(1.0),
        TapPanel("health-toggle"), Wait(3.0), TapPanel("trend-cpu"), Wait(1.5),
        ScrubChart("trend-cpu"), Wait(0.5), ScrubChart("trend-cpu"), Wait(0.8),
        ListSwipe(-1.0), Wait(0.8), ListSwipe(-1.0), Wait(0.8), ListSwipe(1.0), Wait(0.8), ListSwipe(1.0), Wait(2.5),
        TapPanel("settings-close"), Wait(0.8),
    ]
}

fn settings_phase() -> Vec<Step> {
    use Step::*;
    vec![
        Phase("settings"), TapHandle, Wait(0.6), TapButton("settings-open"), Wait(1.0),
        TapPanel("fold-shelf-toggle"), Wait(1.0), TapPanel("fold-opening-toggle"), Wait(1.0), TapPanel("fold-spines-toggle"), Wait(1.5),
        ListSwipe(-1.0), Wait(0.8), ListSwipe(-1.0), Wait(0.8), ListSwipe(1.0), Wait(0.8), ListSwipe(1.0), Wait(2.5),
        // Still to find (after the coast: a tap that stops one does nothing else): hundreds of rows, while the art status polls (review B)
        TapPanel("fold-art-toggle"), Wait(2.5), TapPanel("art-pending-toggle"), Wait(2.5),
        ListSwipe(-1.0), Wait(0.8), ListSwipe(-1.0), Wait(0.8), ListSwipe(-1.0), Wait(0.8), ListSwipe(1.0), Wait(0.8), ListSwipe(1.0), Wait(0.8),
        TapPanel("settings-close"), Wait(0.8),
    ]
}

fn bench_script() -> Bench {
    use Step::*;
    // SHELF_BENCH=rail: the rail's sweeps alone, to ten places, new and seen before (for working on them)
    if std::env::var("SHELF_BENCH").as_deref() == Ok("rail") {
        let mut s = vec![Phase("load"), Wait(3.0), Phase("jump with the rail")];
        for (a, b) in [(0.05, 0.95), (0.9, 0.2), (0.3, 0.7), (0.65, 0.4), (0.45, 0.85), (0.8, 0.1), (0.15, 0.55), (0.5, 0.25), (0.35, 0.75), (0.7, 0.05)] {
            s.extend([Rail(a, b, 1.0), Wait(1.5)]);
        }
        return Bench { steps: s.into(), at: None, phase: "load", swiping: false, by_phase: Vec::new(), idle_from: None, idles: Vec::new(), parts: Vec::new() };
    }
    // SHELF_BENCH=switch: switching while open, many times over (a phase too short to judge)
    if std::env::var("SHELF_BENCH").as_deref() == Ok("switch") {
        let mut s = vec![Phase("load"), Wait(3.0), Phase("switch while open"), OpenAt(0.5), Wait(2.2)];
        for _ in 0..24 {
            s.extend([TapAt(0.04, 0.5), Wait(3.4)]);
        }
        s.extend([Close, Wait(1.2)]);
        return Bench { steps: s.into(), at: None, phase: "load", swiping: false, by_phase: Vec::new(), idle_from: None, idles: Vec::new(), parts: Vec::new() };
    }
    // SHELF_BENCH=settings: the Settings phase alone, three times
    if std::env::var("SHELF_BENCH").as_deref() == Ok("settings") {
        let mut s = vec![Phase("load"), Wait(3.0)];
        for _ in 0..3 {
            s.extend(settings_phase());
    s.extend(health_phase());
            s.extend(health_phase());
        }
        return Bench { steps: s.into(), at: None, phase: "load", swiping: false, by_phase: Vec::new(), idle_from: None, idles: Vec::new(), parts: Vec::new() };
    }
    // SHELF_BENCH=rest: the rest phases alone, three times (for working on them)
    if std::env::var("SHELF_BENCH").as_deref() == Ok("rest") {
        let mut s = vec![Phase("load"), Wait(3.0)];
        for _ in 0..3 {
            s.extend([Phase("rest with the clock"), RestNow, Wait(1.0), Idle(5.0), TapAt(0.5, 0.5), Wait(1.0)]);
            s.extend([Phase("rest with a meter"), RestPlaying(crate::rest::meter::MeterKind::Vu), Wait(1.0), FeedMeter(8.0), TapAt(0.5, 0.5), Wait(1.0)]);
            s.extend([RestPlaying(crate::rest::meter::MeterKind::Spectrum), Wait(1.0), FeedMeter(8.0), TapAt(0.5, 0.5), Wait(1.0)]);
        }
        return Bench { steps: s.into(), at: None, phase: "load", swiping: false, by_phase: Vec::new(), idle_from: None, idles: Vec::new(), parts: Vec::new() };
    }
    // SHELF_BENCH=search: the search phase alone, three times (for working on it)
    if std::env::var("SHELF_BENCH").as_deref() == Ok("search") {
        let mut s = vec![Phase("load"), Wait(3.0), Phase("type a search")];
        for _ in 0..3 {
            s.extend([TapHandle, Wait(0.6), TapSearch, Wait(0.5)]);
            for c in "the".chars() {
                s.extend([TapKey(c), Wait(0.15)]);
            }
            s.extend([Wait(1.5), TapClear, Wait(0.5), TapHide, Wait(1.0)]);
        }
        return Bench { steps: s.into(), at: None, phase: "load", swiping: false, by_phase: Vec::new(), idle_from: None, idles: Vec::new(), parts: Vec::new() };
    }
    let mut s = vec![Phase("load"), Wait(3.0), Phase("scroll into new art")];
    for _ in 0..6 {
        s.extend([Swipe(-1.0), Wait(1.5)]);
    }
    s.push(Phase("scroll back and forth"));
    for i in 0..6 {
        s.extend([Swipe(if i % 2 == 0 { 1.0 } else { -1.0 }), Wait(1.5)]);
    }
    s.push(Phase("swipe between shelves"));
    for dir in [-1.0, -1.0, -1.0, -1.0, 1.0, 1.0, 1.0, 1.0] {
        s.extend([SwipeV(dir), Wait(1.5)]);
    }
    s.extend([Phase("jump with the rail"), Rail(0.05, 0.95, 1.2), Wait(1.5), Rail(0.9, 0.2, 0.8), Wait(1.5)]);
    s.extend([Phase("idle where it stopped"), Wait(1.0), Idle(4.0), ToMarquee, Phase("idle with a marquee in view"), Wait(1.5), Idle(4.0)]);
    // opening things (stage 2): twenty albums, three of them scrolled; switching; sliding
    s.extend([Phase("open and close"), Wait(1.0)]);
    for k in 0..20 {
        s.extend([OpenAt(0.5), Wait(2.2)]);
        if k < 3 {
            s.extend([ListSwipe(-1.0), Wait(0.8), ListSwipe(1.0), Wait(0.8)]);
        }
        s.extend([Close, Wait(1.2)]);
    }
    s.extend([Phase("switch while open"), OpenAt(0.5), Wait(2.2)]);
    for _ in 0..4 {
        s.extend([TapAt(0.04, 0.5), Wait(3.4)]);
    }
    s.extend([Close, Wait(1.2), Phase("slide an open album"), OpenAt(0.5), Wait(2.2)]);
    for _ in 0..2 {
        s.extend([SlideH(-1.0), Wait(0.6), SlideH(1.0), Wait(0.6)]);
    }
    s.extend([Close, Wait(1.2)]);
    // search (stage 4): the box focused, "the" on the wall keyboard a key at a time, then ✕
    s.extend([Phase("type a search"), TapHandle, Wait(0.6), TapSearch, Wait(0.5)]);
    for c in "the".chars() {
        s.extend([TapKey(c), Wait(0.15)]);
    }
    s.extend([Wait(1.5), TapClear, Wait(0.5), TapHide, Wait(1.0)]);
    // a panel (stage 5): ♫ open, its list flicked down and up, closed; 📻 open and closed. Silent.
    // (the flick on 📻, whose kept stations are long enough to scroll; the owner's ♫ list is short)
    s.extend([Phase("a panel"), TapHandle, Wait(0.6), TapButton("playlists-open"), Wait(1.0), Close, Wait(0.8)]);
    s.extend([TapHandle, Wait(0.6), TapButton("radio-open"), Wait(1.5), ListSwipe(-1.0), Wait(0.8), ListSwipe(1.0), Wait(0.8), Phase("idle with a panel open"), Wait(0.5), Idle(3.0), Close, Wait(0.8)]);
    // Settings (stage 7): opened, three folds opened (their cards, previews and swatches), the
    // page flicked down and back, closed. Silent: nothing is chosen.
    s.extend(settings_phase());
    // resting (stage 6): the clock comes in, sits still (frames counted: one a minute at most),
    // and a tap wakes the wall
    s.extend([Phase("rest with the clock"), RestNow, Wait(1.0), Idle(5.0), TapAt(0.5, 0.5), Wait(1.0)]);
    // a meter (stage 6): as if the paused track played, fed 30 frames a second; VU, then the
    // spectrum; skipped with nothing on the player
    s.extend([Phase("rest with a meter"), RestPlaying(crate::rest::meter::MeterKind::Vu), Wait(1.0), FeedMeter(8.0), TapAt(0.5, 0.5), Wait(1.0)]);
    s.extend([RestPlaying(crate::rest::meter::MeterKind::Spectrum), Wait(1.0), FeedMeter(8.0), TapAt(0.5, 0.5), Wait(1.0)]);
    // playing (stage 3): the bar up, two scrubs that seek nothing, then its tuck
    s.extend([Phase("show the bar and scrub"), ShowBar, Wait(1.0), ScrubDrag(1.0), Wait(0.6), ScrubDrag(-1.0), Wait(6.0)]);
    Bench { steps: s.into(), at: None, phase: "load", swiping: false, by_phase: Vec::new(), idle_from: None, idles: Vec::new(), parts: Vec::new() }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_bench_rests_with_the_clock_and_wakes() {
        let b = super::bench_script();
        let steps: Vec<&super::Step> = b.steps.iter().collect();
        let at = steps.iter().position(|s| matches!(s, super::Step::Phase("rest with the clock"))).expect("the phase");
        assert!(matches!(steps[at + 1], super::Step::RestNow));
        assert!(steps[at..].iter().take(6).any(|s| matches!(s, super::Step::Idle(_))));
        assert!(steps[at..].iter().take(6).any(|s| matches!(s, super::Step::TapAt(..))), "woken before the bar's phase");
    }

    #[test]
    fn the_bench_opens_two_panels_silently() {
        let b = super::bench_script();
        let steps: Vec<&super::Step> = b.steps.iter().collect();
        let at = steps.iter().position(|s| matches!(s, super::Step::Phase("a panel"))).expect("the phase");
        let ids: Vec<&str> = steps[at..].iter().filter_map(|s| if let super::Step::TapButton(id) = s { Some(*id) } else { None }).collect();
        assert_eq!(ids, ["playlists-open", "radio-open", "settings-open"]);
        let bar = steps.iter().position(|s| matches!(s, super::Step::Phase("show the bar and scrub"))).unwrap();
        assert_eq!(steps[at..bar].iter().filter(|s| matches!(s, super::Step::Close)).count(), 2, "each closed before the bar");
    }

    #[test]
    fn a_new_library_opens_the_library_check_once() {
        use super::Opening;
        let sync = |id: Option<i64>| -> crate::server::model::SyncStatus {
            let v = match id {
                Some(id) => serde_json::json!({ "scan": { "scanning": false, "count": 1 }, "albums": 1, "newLibrary": { "sourceId": id, "label": "NAS" } }),
                None => serde_json::json!({ "scan": { "scanning": false, "count": 1 }, "albums": 1, "newLibrary": null }),
            };
            serde_json::from_value(v).unwrap()
        };
        let free = Opening { awake: true, settings_open: false, busy: false };
        let mut o = super::NewLibraryOpener::default();
        assert_eq!(o.decide(None, free), None);
        assert_eq!(o.decide(Some(&sync(None)), free), None);
        assert_eq!(o.decide(Some(&sync(Some(2))), free), Some((2, true)), "the first time: Settings opens on the check");
        assert_eq!(o.decide(Some(&sync(Some(2))), free), None, "the same library again: once");
        assert_eq!(o.decide(Some(&sync(Some(3))), free), Some((3, true)), "another library: its own once");
    }

    #[test]
    fn a_new_library_waits_for_a_free_wall() {
        // review M4: never over an album, a search, a sheet or another panel, nor out of rest
        use super::Opening;
        let sync: crate::server::model::SyncStatus = serde_json::from_value(serde_json::json!({
            "scan": { "scanning": false, "count": 1 }, "albums": 1, "newLibrary": { "sourceId": 2, "label": "NAS" } })).unwrap();
        let mut o = super::NewLibraryOpener::default();
        assert_eq!(o.decide(Some(&sync), Opening { awake: true, settings_open: false, busy: true }), None, "something open: wait");
        assert_eq!(o.decide(Some(&sync), Opening { awake: false, settings_open: false, busy: false }), None, "resting: wait");
        assert_eq!(o.decide(Some(&sync), Opening { awake: true, settings_open: false, busy: false }), Some((2, true)), "then it opens");
        let mut o = super::NewLibraryOpener::default();
        assert_eq!(o.decide(Some(&sync), Opening { awake: true, settings_open: true, busy: true }), Some((2, false)),
                   "Settings already up: the check shows it there, recorded as opened");
    }

    #[test]
    fn a_sheets_result_is_for_that_sheet_only() {
        // review D: an earlier sheet's add result closed or marked a later sheet
        let add = |sheet| crate::calls::CallTag::SheetAdd { name: "Mix".into(), sheet };
        assert!(!super::sheet_gone(3, true, &add(3)), "its own sheet, still up");
        assert!(super::sheet_gone(4, true, &add(3)), "another sheet is up now");
        assert!(super::sheet_gone(3, false, &add(3)), "it closed");
        assert!(!super::sheet_gone(3, true, &crate::calls::CallTag::None));
    }

    use super::*;

    #[test]
    fn the_open_case_follows_its_item_when_the_shown_spines_change() {
        // review A: a filter (or the queue's spine coming and going) moves indices on a shelf
        let d = crate::data::fixture_wall();
        let mut v = WallView::new(d.settings, d.shelves);
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let it = v.item(0, 10).unwrap().clone();
        let mut o = crate::open::Open::tap(0, 10, &m, 0.0, 0.0, false);
        let words = crate::search::words(&it.title);
        assert!(v.set_query(&words[0]));
        let at = v.index_of(0, &it.id).expect("its own title keeps it");
        assert_ne!(at, 10, "the test needs it to move");
        follow_open(&mut o, &v, &it.id, None, 0.0);
        assert_eq!((o.index, o.is_closing()), (at, false));
        assert!(v.set_query("zzzzqqq"));
        follow_open(&mut o, &v, &it.id, None, 0.0);
        assert!(o.is_closing(), "filtered away: it closes");
    }

    #[test]
    fn a_filter_brings_a_shelf_scrolled_past_its_new_end_back() {
        // review B: scrolled far along Albums, a search keeping five left them off screen
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut w = Wall::new(&[1000]);
        w.set_scroll(0, -40000.0);
        counts_changed(&mut w, &[5], &m);
        assert!(w.scroll(0).x >= crate::scroll::min_scroll(&m, 5), "{}", w.scroll(0).x);
        // and an unfiltered shelf keeps its place
        let mut w = Wall::new(&[1000]);
        w.set_scroll(0, -40000.0);
        counts_changed(&mut w, &[1000], &m);
        assert_eq!(w.scroll(0).x, -40000.0);
    }

    #[test]
    fn an_album_on_another_shelf_closes_the_open_one_travels_and_opens() {
        // Review Focus 2 (F-40): a result for an album on another shelf, another album open
        let d = crate::data::fixture_wall();
        let v = WallView::new(d.settings, d.shelves);
        let recent = v.rows().iter().position(|r| r.kind == "recent").unwrap();
        let radio = v.rows().iter().position(|r| r.kind == "radio").unwrap();
        let id = v.rows()[recent].spines.iter().find(|s| !s.item.bookend).unwrap().item.id.clone();
        let target = v.find_spine(&id, radio).unwrap();
        let mut t = Travel::new(&id, Some("h1:track".into()));
        // another album is open on the radio shelf: it closes first, and the travel waits for it
        assert_eq!(t.step(&v, Some(("st:1", false)), radio, true), TravelStep::CloseOpen);
        assert_eq!(t.step(&v, Some(("st:1", true)), radio, true), TravelStep::Wait);
        // shut: the wall travels to the album's shelf...
        assert_eq!(t.step(&v, None, radio, true), TravelStep::Jump(target.0, target.1));
        assert_eq!(t.step(&v, None, radio, false), TravelStep::Wait, "still moving");
        // ...and once it is there and still, the album opens, with the song to mark
        assert_eq!(t.step(&v, None, target.0, true), TravelStep::Open(target.0, target.1));
        assert_eq!(t.found(), Some("h1:track"));
        // taken to another shelf on the way: it gives up rather than wait for ever
        let mut t = Travel::new(&id, None);
        t.step(&v, None, radio, true);
        assert_eq!(t.step(&v, None, radio, true), TravelStep::Done);
        // already open (asked twice): nothing more to do
        let mut t = Travel::new(&id, None);
        assert_eq!(t.step(&v, Some((&id, false)), target.0, true), TravelStep::Done);
        // on no shelf (ruling 10): nothing opens
        let mut t = Travel::new("h1:nowhere", None);
        assert_eq!(t.step(&v, None, 0, true), TravelStep::Done);
        // on the shelf in view: it opens at once, no travel
        let albums = v.rows().iter().position(|r| r.kind == "albums").unwrap();
        let first = v.rows()[albums].spines.iter().position(|s| !s.item.bookend).unwrap();
        let aid = v.rows()[albums].spines[first].item.id.clone();
        let mut t = Travel::new(&aid, None);
        assert_eq!(t.step(&v, None, albums, true), TravelStep::Open(albums, first));
    }

    #[test]
    fn escape_acts_on_the_topmost_and_the_box_takes_the_album_with_it() {
        use EscapeStep::*;
        let st = EscapeState::default();
        assert_eq!(escape_plan(EscapeState { picker: true, sheet: false, album: true, ..st }), vec![ClosePicker]);
        assert_eq!(escape_plan(EscapeState { sheet: true, album: true, search_focused: true, ..st }), vec![CloseSheet], "bug 5: the sheet alone");
        // review B minor: the web's keydown clears the box and bubbles on to close the album
        assert_eq!(escape_plan(EscapeState { search_focused: true, album: true, ..st }), vec![ClearSearch, CloseAlbum]);
        assert_eq!(escape_plan(EscapeState { search_focused: true, ..st }), vec![ClearSearch]);
        assert_eq!(escape_plan(EscapeState { artist: true, album: true, ..st }), vec![CloseArtist]);
        // review C minor: a travel on its way is called off
        assert_eq!(escape_plan(EscapeState { travel: true, album: true, ..st }), vec![CancelTravel, CloseAlbum]);
        assert_eq!(escape_plan(EscapeState { search_focused: true, travel: true, ..st }), vec![ClearSearch, CancelTravel]);
        assert_eq!(escape_plan(EscapeState { album: true, ..st }), vec![CloseAlbum]);
        assert_eq!(escape_plan(st), vec![]);
    }

    #[test]
    fn a_touch_anywhere_but_the_field_blurs_as_it_comes_down() {
        // review B minor: a finger on the rail never made a Press, so it kept the box focused
        assert!(down_blurs(Phase::Down, true, false));
        assert!(!down_blurs(Phase::Down, true, true), "on the field itself");
        assert!(!down_blurs(Phase::Down, false, false), "nothing focused");
        assert!(!down_blurs(Phase::Move, true, false));
    }

    #[test]
    fn a_panel_over_the_wall_takes_what_the_wall_would() {
        // review C minors: under the results or the artist view the shelf is not drawn (no 30
        // fps of hidden EQ and marquees); the wheel scrolls the panel on top; the arrows and the
        // chrome's press are not the hidden wall's
        assert_eq!(covering(false, false, false, false, false), Cover::Nothing);
        assert_eq!(covering(true, false, false, false, false), Cover::Results);
        assert_eq!(covering(true, true, false, false, false), Cover::Artist, "the artist view is above the results");
        // review D minor: the Add sheet's scrim too: the wheel scrolls its playlists, the arrows
        // and the chrome are not the wall's; the shelf shows through its scrim
        assert_eq!(covering(true, true, true, false, false), Cover::Sheet);
        assert!(Cover::Sheet.shelf_drawn() && !Cover::Sheet.arrows() && !Cover::Sheet.chrome_press());
        assert!(Cover::Nothing.shelf_drawn() && !Cover::Results.shelf_drawn() && !Cover::Artist.shelf_drawn());
        assert!(Cover::Nothing.arrows() && !Cover::Results.arrows() && !Cover::Artist.arrows());
        assert!(Cover::Nothing.chrome_press() && Cover::Results.chrome_press() && !Cover::Artist.chrome_press(), "the chrome is above the results, under the artist view");
    }

    #[test]
    fn close_and_escape_close_the_panel() {
        use EscapeStep::*;
        let st = EscapeState::default();
        // final review: the web's panel and the album both listen on the window: both close
        assert_eq!(escape_plan(EscapeState { panel: true, album: true, ..st }), vec![ClosePanel, CloseAlbum]);
        assert_eq!(escape_plan(EscapeState { panel: true, travel: true, album: true, ..st }), vec![ClosePanel, CancelTravel, CloseAlbum]);
        assert_eq!(escape_plan(EscapeState { panel: true, ..st }), vec![ClosePanel]);
        // ruling 6: even with one of its fields focused (the web's window listener)
        // (a field of its own focused is no search box: the plan is the same, and closing it takes
        // the field and the keyboard with it, sync_focus)
        assert_eq!(escape_plan(EscapeState { panel: true, travel: true, ..st }), vec![ClosePanel, CancelTravel]);
        assert_eq!(escape_plan(EscapeState { sheet: true, panel: true, ..st }), vec![CloseSheet], "the sheet is above it");
        // its ✕
        let (mut p, _) = crate::panels::Panel::open(crate::panels::PanelKind::Radio, 1);
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        p.relayout(&m, &mut crate::text::Text::new(1.0));
        let laid = p.laid().unwrap().clone();
        let c = crate::panels::kit::close_rect(&m);
        assert_eq!(crate::panels::kit::hit(&laid, 0.0, c.x + 29.0, c.y + 29.0), Some(crate::panels::PanelTap::Close));
    }

    #[test]
    fn the_keyboard_goes_when_the_panel_goes() {
        // Review Focus 4: a field of a panel that has gone is no field, so the keyboard goes with
        // it (sync_focus) and no key acts on it
        use crate::panels::{FieldId, Panel, PanelKind};
        let mut none: Option<Panel> = None;
        assert!(panel_field(none.as_mut(), FieldId::RadioSearch).is_none());
        let (mut p, _) = Panel::open(PanelKind::Playlists, 1);
        assert!(panel_field(Some(&mut p), FieldId::RadioSearch).is_none(), "another panel's field");
        assert!(focus_gone(Some(Focus::Panel(FieldId::RadioSearch)), false));
        assert!(!focus_gone(Some(Focus::Panel(FieldId::RadioSearch)), true));
        assert!(!focus_gone(None, false));
    }

    #[test]
    fn final_review_the_destination_menu_is_under_the_toast_that_takes_its_touch() {
        // the web's menu is z 40 inside the bar's z-control (theme.css .now-playing, 5): under the
        // artist view and the panels (z-panel), the pairing QR, the Add sheet and the undo toast
        // (z-sheet). Drawn over them all (F0.3), it covered the toast's Undo while the toast still
        // took the touch first: a tap on the menu's row there put the removed album back.
        let at = |o: Over| OVER_THE_BAR.iter().position(|x| *x == o).unwrap();
        for o in [Over::Artist, Over::Panel, Over::Pair, Over::Sheet, Over::Toast] {
            assert!(at(Over::Menu) < at(o), "the menu is under {o:?}: {OVER_THE_BAR:?}");
        }
        assert!(at(Over::Sheet) < at(Over::Toast) && at(Over::Panel) < at(Over::Pair) && at(Over::Artist) < at(Over::Panel), "the rest as before: {OVER_THE_BAR:?}");
    }

    #[test]
    fn the_panel_is_a_cover() {
        // above the results and the artist view's place, under the Add sheet; the shelf is not
        // drawn under it, the wheel is its list's, the arrows and the chrome are not the wall's
        assert_eq!(covering(true, false, false, true, false), Cover::Panel);
        assert_eq!(covering(false, false, true, true, false), Cover::Sheet);
        assert!(!Cover::Panel.shelf_drawn() && !Cover::Panel.arrows() && !Cover::Panel.chrome_press());
    }

    #[test]
    fn the_rest_view_is_a_cover_over_everything_but_the_keyboard() {
        // over a panel, the sheet, the artist view and the results; the shelf not drawn under it,
        // no arrows, no chrome
        assert_eq!(covering(true, true, true, true, true), Cover::Rest);
        assert_eq!(covering(false, false, false, false, true), Cover::Rest);
        assert!(!Cover::Rest.shelf_drawn() && !Cover::Rest.arrows() && !Cover::Rest.chrome_press());
        assert!(Cover::Rest.hides_frames() && Cover::Panel.hides_frames() && !Cover::Nothing.hides_frames());
    }

    #[test]
    fn the_resting_wall_still_shows_reconnecting_or_waiting_but_a_dark_one_stays_dark() {
        // The owner 2026-10-26: the pill never showed -- the wall was resting, and the pill was under it
        use crate::overlays::banner::Link;
        use crate::rest::Rest;
        let mut up = Link::default();
        up.opened();
        let mut down = up;
        down.closed();
        let w = Some("Waiting for the music connection\u{2026}");
        assert_eq!(rest_note(Rest::Rest, &down, None), Some(("offline-banner", crate::overlays::banner::TEXT)));
        assert_eq!(rest_note(Rest::Rest, &up, w), Some(("waiting-banner", w.unwrap())));
        assert_eq!(rest_note(Rest::Rest, &up, None), None);
        assert_eq!(rest_note(Rest::Awake, &down, w), None, "awake: drawn with the shelf, not here");
        assert_eq!(rest_note(Rest::Off, &down, w), None, "the screen is off at night: nothing lights it");
    }

    #[test]
    fn the_waking_touch_reaches_nothing_beneath() {
        // Review Focus 1 (F14.6): a tap, a drag or a flick while resting is the rest view's alone,
        // from its press to its lift, and the lift wakes the wall
        use crate::input::Phase::*;
        for moves in [0, 3, 12] {
            let mut w = Waker::default();
            assert_eq!(w.route_at(Down, (1, 7), true, 0.0), WakeRoute::Swallow);
            for _ in 0..moves {
                assert_eq!(w.route(Move, (1, 7), true), WakeRoute::Swallow);
            }
            assert_eq!(w.route(Down, (1, 8), true), WakeRoute::Swallow, "another finger meanwhile too");
            assert_eq!(w.route(Up, (1, 8), true), WakeRoute::Swallow, "only the first finger's lift wakes");
            assert_eq!(w.route(Up, (1, 7), true), WakeRoute::Wake);
            assert!(!w.holding());
            assert_eq!(w.route(Down, (1, 9), false), WakeRoute::Pass, "awake: the wall's");
        }
        // a cancelled finger wakes the wall too: its press was someone there (the web's pointerdown
        // resets the idle time whatever follows; review A)
        let mut w = Waker::default();
        w.route(Down, (0, 0), true);
        assert!(w.holding());
        assert_eq!(w.route(Cancel, (0, 0), true), WakeRoute::Wake);
        assert!(!w.holding());
        // a finger that came down before the rest began is the wall's to the end
        let mut w = Waker::default();
        assert_eq!(w.route(Move, (1, 3), true), WakeRoute::Swallow, "but its moves reach nothing under the rest view");
        assert_eq!(w.route(Up, (1, 3), true), WakeRoute::Swallow);
    }

    #[test]
    fn a_waking_finger_whose_lift_is_lost_lets_go() {
        // review A (Critical): a lift that never came left the wall resting for good
        use crate::input::Phase::*;
        let mut w = Waker::default();
        w.route_at(Down, (1, 7), true, 10.0);
        assert_eq!(w.route_at(Down, (1, 8), true, 10.5), WakeRoute::Swallow, "a second finger meanwhile");
        // the first falls silent past the input layer's stale time: a new press takes over
        let later = 10.0 + crate::input::STALE_POINTER_S + 0.1;
        assert_eq!(w.route_at(Down, (1, 9), true, later), WakeRoute::Swallow);
        assert_eq!(w.route_at(Up, (1, 9), true, later + 0.1), WakeRoute::Wake);
        // the same id pressing again is a new press
        let mut w = Waker::default();
        w.route_at(Down, (0, 0), true, 0.0);
        assert_eq!(w.route_at(Down, (0, 0), true, 0.2), WakeRoute::Swallow);
        assert_eq!(w.route_at(Up, (0, 0), true, 0.3), WakeRoute::Wake);
        // and the window losing focus lets go
        let mut w = Waker::default();
        w.route_at(Down, (1, 7), true, 0.0);
        w.reset();
        assert!(!w.holding());
    }

    #[test]
    fn something_open_holds_the_wall_awake() {
        // App.tsx's somethingOpen: a panel, the Add sheet, an album, a query
        assert!(!something_open(false, false, false, ""));
        assert!(something_open(true, false, false, ""));
        assert!(something_open(false, true, false, ""));
        assert!(something_open(false, false, true, ""));
        assert!(something_open(false, false, false, "a"));
    }

    #[test]
    fn resting_takes_focus_off_a_field() {
        // ruling 3: the keyboard never floats over the rest view
        assert!(rest_blurs(crate::rest::Rest::Awake, crate::rest::Rest::Rest));
        assert!(rest_blurs(crate::rest::Rest::Awake, crate::rest::Rest::Off));
        assert!(!rest_blurs(crate::rest::Rest::Rest, crate::rest::Rest::Off));
        assert!(!rest_blurs(crate::rest::Rest::Rest, crate::rest::Rest::Awake));
    }

    #[test]
    fn the_wall_sleeps_until_the_next_change() {
        // ruling 1: a wake when the state can next change, none in between (no 1 s tick)
        let s = crate::rest::RestSettings { rest_mode: "on".into(), rest_after: "2".into(), rest_meter: "vu".into(), rest_clock: "on".into(), weather: "on".into(), screen_off: "off".into(), screen_off_method: "black".into(), screen_off_after: "30".into(), night_from: "23".into(), night_to: "07".into() };
        let noon = chrono::NaiveDate::from_ymd_opt(2026, 10, 20).unwrap().and_hms_opt(12, 0, 0).unwrap();
        let mut r = crate::rest::Resting::default();
        r.touched(1_000.0);
        assert_eq!(rest_wake(&r, 31_000.0, noon, false, false, &s), Some(31_000.0 + 90_000.0));
        assert_eq!(rest_wake(&r, 200_000.0, noon, false, false, &s), None, "resting with nothing ahead: no wake");
        assert_eq!(rest_wake(&r, 31_000.0, noon, false, true, &s), None, "open: an event wakes it");
    }

    #[test]
    fn the_wall_wakes_to_go_dark_its_time_after_the_music_stops() {
        // 2026-11-17: the screen-off wake counts from the music stopping, not the last touch alone
        let s = crate::rest::RestSettings { rest_mode: "on".into(), rest_after: "2".into(), rest_meter: "vu".into(), rest_clock: "on".into(), weather: "on".into(), screen_off: "on".into(), screen_off_method: "black".into(), screen_off_after: "30".into(), night_from: "23".into(), night_to: "07".into() };
        let noon = chrono::NaiveDate::from_ymd_opt(2026, 10, 20).unwrap().and_hms_opt(12, 0, 0).unwrap();
        let mut r = crate::rest::Resting::default();
        r.touched(0.0);
        let stop = 40.0 * 60_000.0;
        r.music_stopped(stop);
        assert_eq!(rest_wake(&r, stop + 20.0 * 60_000.0, noon, false, false, &s), Some(stop + 30.0 * 60_000.0));
    }

    #[test]
    fn the_fade_draws_the_wall_until_it_is_done() {
        // F14.1: 600 ms ease from 0 to 1; the wall under it is drawn until then
        assert_eq!(rest_fade(1000.0, 1000.0), 0.0);
        let mid = rest_fade(1000.0, 1300.0);
        assert!(mid > 0.0 && mid < 1.0);
        assert_eq!(rest_fade(1000.0, 1600.0), 1.0);
        assert_eq!(rest_fade(1000.0, 9000.0), 1.0);
    }

    #[test]
    fn stopping_the_music_turns_the_meter_off_and_shows_the_clock() {
        // Review Focus 2: the feed is asked for while resting with music on a readable output, and
        // asked off when that stops (the clock then shows: now_resting is None)
        assert_eq!(meter_message(false, true, false), Some(true));
        assert_eq!(meter_message(true, true, false), None, "already on");
        assert_eq!(meter_message(true, false, false), Some(false), "the music stopped, or the wall woke");
        assert_eq!(meter_message(false, false, false), None);
        let mut p = crate::server::model::PlayerState::from_value(&serde_json::json!({ "status": "paused", "current": { "workId": "t", "title": "x" } }));
        assert!(crate::rest::playing::now_resting(&p, true).is_none(), "paused: the clock");
        p.status = "playing".into();
        assert!(crate::rest::playing::now_resting(&p, true).is_some());
    }

    #[test]
    fn a_silent_waking_finger_stops_holding_the_rest_state() {
        // review C: the rest state must still change (night, music) under a finger gone silent
        use crate::input::Phase::Down;
        let mut w = Waker::default();
        w.route_at(Down, (1, 7), true, 10.0);
        assert!(w.holding_at(10.5));
        assert!(!w.holding_at(10.0 + crate::input::STALE_POINTER_S + 0.01));
        assert_eq!(w.lets_go_at(), Some(10.0 + crate::input::STALE_POINTER_S));
        assert_eq!(Waker::default().lets_go_at(), None);
    }

    #[test]
    fn a_new_live_title_while_resting_is_drawn() {
        // review B: a Sonos rest has no moving meter to redraw it
        let p = |title: &str| crate::server::model::PlayerState::from_value(&serde_json::json!({ "status": "playing", "sink": "Kitchen", "sinkKind": "sonos", "liveTitle": title, "current": { "workId": "s:1", "title": "Radio X" } }));
        let (a, b) = (crate::rest::playing::now_resting(&p("One - A"), false), crate::rest::playing::now_resting(&p("Two - B"), false));
        assert!(rest_redraws(crate::rest::Rest::Rest, a.as_ref(), b.as_ref()));
        assert!(!rest_redraws(crate::rest::Rest::Rest, a.as_ref(), a.as_ref()), "the same: nothing");
        assert!(!rest_redraws(crate::rest::Rest::Awake, a.as_ref(), b.as_ref()), "awake: the bar's own rules");
    }

    #[test]
    fn playing_on_is_judged_without_a_list() {
        // review B: no list (never loaded) is not This screen; a Sonos says where
        use crate::overlays::destinations::{Destination, DestinationList};
        let empty = DestinationList::default();
        assert!(!this_screen(&empty, "sonos"));
        assert!(this_screen(&empty, "local"), "a local output may be the screen's own: hidden till the list says");
        let d = |id: &str, sel: bool| Destination { id: id.into(), selected: sel, ..Destination::default() };
        let l = DestinationList { destinations: vec![d("browser", false), d("sonos:1", true)], selected: None };
        assert!(!this_screen(&l, "local"), "the list says the Sonos");
        let l = DestinationList { destinations: vec![d("browser", true), d("sonos:1", false)], selected: None };
        assert!(this_screen(&l, "sonos"));
    }

    #[test]
    fn weather_is_kept_only_while_the_clock_shows() {
        // review B: the album view drops it, so the clock fetches afresh as the web's remount does
        assert!(clock_showing(crate::rest::Rest::Rest, false));
        assert!(!clock_showing(crate::rest::Rest::Rest, true), "the album is up");
        assert!(!clock_showing(crate::rest::Rest::Off, false));
        assert!(!clock_showing(crate::rest::Rest::Awake, false));
    }

    #[test]
    fn a_change_from_a_phone_fetches_the_shelves_again() {
        assert!(matches!(app_event(WsEvent::Message(serde_json::json!({ "type": "changed" }))), Some(AppEvent::Changed)));
        assert!(app_event(WsEvent::Message(serde_json::json!({ "type": "other" }))).is_none());
        assert!(app_event(WsEvent::Message(serde_json::json!({ "type": "meter" }))).is_none(), "a meter frame with no frame");
    }

    #[test]
    fn a_reconnect_asks_for_the_meter_again() {
        // Review Focus 3: the server forgets a socket's meter on reconnect
        assert_eq!(meter_message(true, true, true), Some(true));
        assert_eq!(meter_message(false, false, true), None);
    }

    #[test]
    fn the_open_cover_says_how_many_sleeves_its_mosaic_has() {
        // shelves.spec's playlist mosaic: up to four of its albums' covers
        use crate::cover::Face;
        let faces = crate::views::FaceJobs::default();
        let mosaic = Face::Mosaic { covers: vec!["/a".into(), "/b".into(), "/c".into()] };
        assert_eq!(cover_pics(None, &faces, Some(&mosaic)).tiles, 3);
        let art = Face::Art { cover: "/a".into(), spine_tex: None, spine: None };
        assert_eq!(cover_pics(None, &faces, Some(&art)).tiles, 0);
    }

    #[test]
    fn the_test_port_s_arrows_are_the_keyboard_s() {
        // shelves.spec's "arrow keys move between shelves" through the test port: an arrow (or
        // Home/End) takes the keyboard's path, not the focused field's
        assert_eq!(port_key("ArrowDown"), PortKey::Arrow("ArrowDown"));
        assert_eq!(port_key("ArrowUp"), PortKey::Arrow("ArrowUp"));
        assert_eq!(port_key("Home"), PortKey::Arrow("Home"));
        assert_eq!(port_key("Escape"), PortKey::Escape);
        assert_eq!(port_key("Backspace"), PortKey::Field);
        assert_eq!(port_key("Enter"), PortKey::Field);
    }

    #[test]
    fn arrows_do_nothing_while_a_field_has_focus() {
        // F-36: ArrowUp/ArrowDown "ignored when the focus is in an INPUT" (inventory 1)
        assert!(arrows_move_shelves(Cover::Nothing, false));
        assert!(!arrows_move_shelves(Cover::Nothing, true), "the search box has focus");
        assert!(!arrows_move_shelves(Cover::Results, false));
    }

    #[test]
    fn the_art_pill_hides_while_an_album_is_open() {
        // F-26: "Hidden while an album is open" (inventory 1)
        let art = Some(crate::server::model::ArtCount { done: 3, total: 40 });
        assert!(art_pill(art, false).is_some());
        assert_eq!(art_pill(art, true), None, "an album open");
        assert_eq!(art_pill(None, false), None);
    }

    #[test]
    fn a_case_closed_by_typing_leaves_the_switcher_and_rail_up() {
        // review C and D minors: they vanished for the 2.5 s fold, under the results and in
        // classic mode alike; typing lets the web's selection go at once
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut o = crate::open::Open::tap(0, 10, &m, 0.0, 0.0, false);
        o.ready(0.0);
        o.step(3000.0);
        assert!(side_controls_hidden(Some(&o)), "an album open");
        o.close(3000.0);
        assert!(side_controls_hidden(Some(&o)), "folding shut by itself: the web's selection holds till it ends");
        let mut o = crate::open::Open::tap(0, 10, &m, 0.0, 0.0, false);
        o.ready(0.0);
        o.step(3000.0);
        query_closes(Some(&mut o), &mut None, 3000.0);
        assert!(!side_controls_hidden(Some(&o)), "closed by typing");
        assert!(!side_controls_hidden(None));
    }

    #[test]
    fn the_shelf_is_drawn_only_above_the_keyboard() {
        // the keyboard (.97 opaque) hides what is under it: drawing the shelf there too took the
        // Pi's GPU over its frame in classic search (stage 4 bench)
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        assert_eq!(shelf_clip(None, &m), None);
        let p = crate::keyboard::panel(&m);
        // only behind it: the shelf beside it is drawn to the bottom (the side by side: a clip
        // the screen's width cut the spines either side of it in half), and under its rounded
        // top corners (final review: they showed the clear colour)
        assert_eq!(shelf_clip(Some(p.y), &m), Some([
            crate::geom::Rect { x: 0.0, y: 0.0, w: p.x, h: 720.0 },
            crate::geom::Rect { x: p.x, y: 0.0, w: p.w, h: p.y + 14.0 },
            crate::geom::Rect { x: p.right(), y: 0.0, w: 2560.0 - p.right(), h: 720.0 },
        ]));
        // edges on whole device pixels, so neighbouring scissors share them (final review)
        let m15 = crate::geom::metrics(2559.0 / 1.5, 480.0, 1.5, "auto");
        let c = shelf_clip(Some(crate::keyboard::panel(&m15).y), &m15).unwrap();
        for e in [c[1].x, c[1].right(), c[2].x] {
            assert!(((e * 1.5).round() - e * 1.5).abs() < 1e-3, "{e}");
        }
        assert_eq!(shelf_clip(Some(800.0), &m), None, "slid away below the screen: nothing hidden");
    }

    #[test]
    fn a_pick_for_the_album_already_open_still_marks_its_song() {
        // final review minor: Done there skipped the found song
        let d = crate::data::fixture_wall();
        let v = WallView::new(d.settings, d.shelves);
        let albums = v.rows().iter().position(|r| r.kind == "albums").unwrap();
        let first = v.rows()[albums].spines.iter().position(|s| !s.item.bookend).unwrap();
        let id = v.rows()[albums].spines[first].item.id.clone();
        let mut t = Travel::new(&id, Some("h1:t".into()));
        assert_eq!(t.step(&v, Some((&id, false)), albums, true), TravelStep::MarkOpen);
        let mut t = Travel::new(&id, None);
        assert_eq!(t.step(&v, Some((&id, false)), albums, true), TravelStep::Done);
    }

    #[test]
    fn the_bench_hides_the_keyboard_after_its_search() {
        // final review minor: left up, it took the bar phase's tap on the handle
        let b = bench_script();
        let steps: Vec<&Step> = b.steps.iter().collect();
        let clear = steps.iter().position(|s| matches!(s, Step::TapClear)).unwrap();
        assert!(steps[clear..].iter().any(|s| matches!(s, Step::TapHide)));
        let bar = steps.iter().position(|s| matches!(s, Step::ShowBar)).unwrap();
        assert!(steps[clear..bar].iter().any(|s| matches!(s, Step::TapHide)));
    }

    #[test]
    fn escape_clears_and_blurs() {
        let mut f = Field::new("abba");
        let mut focus = Some(Focus::Search);
        assert!(search_escape(&mut f, &mut focus));
        assert_eq!((f.value.as_str(), focus), ("", None));
        // not focused: Escape is the rest of the wall's
        let mut f = Field::new("abba");
        assert!(!search_escape(&mut f, &mut None));
        assert_eq!(f.value, "abba");
    }

    #[test]
    fn typing_closes_an_open_album_with_its_animation() {
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut o = crate::open::Open::tap(0, 10, &m, 0.0, 0.0, false);
        o.ready(0.0);
        o.step(3000.0);
        query_closes(Some(&mut o), &mut None, 3000.0);
        assert!(o.is_closing());
        // it folds back over time, not at once
        let p = o.step(3100.0);
        assert!(!matches!(p.phase, crate::open::Phase::Closed), "{:?}", p.phase);
        query_closes(None, &mut None, 0.0); // nothing open: nothing to do
        // review B minor: a switch remembered during the fold is forgotten too (the web's
        // setSelected(null) leaves nothing to open)
        let mut o = crate::open::Open::tap(0, 10, &m, 0.0, 0.0, false);
        o.ready(0.0);
        o.step(3000.0);
        o.tap_empty(Some((0, 14)), 3000.0);
        assert_eq!(o.next(), Some((0, 14)));
        query_closes(Some(&mut o), &mut None, 3100.0);
        assert_eq!(o.next(), None);
        // review C minor: an album on its way from a result is called off too
        let mut t = Some(Travel::new("h1:a", None));
        query_closes(None, &mut t, 0.0);
        assert_eq!(t, None);
    }

    #[test]
    fn the_rail_takes_a_tap_where_the_chrome_covers_it() {
        // the web wall draws the rail after the chrome at the same z: the rail is on top
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let r = crate::overlays::rail::rect(&m);
        let (x, y) = (r.x + r.w / 2.0, r.y + 2.0);
        assert!(y <= crate::chrome::HEIGHT, "the test needs a point under the chrome: {y}");
        assert!(rail_takes(true, &m, x, y, false));
        assert!(!rail_takes(false, &m, x, y, false), "no rail, no taps");
        // stage 3 minor (review D): the bar (z-control) is above the rail where they meet
        let r = crate::overlays::rail::rect(&m);
        assert!(!rail_takes(true, &m, r.x + r.w / 2.0, r.bottom() - 2.0, true), "the bar's");
    }

    #[test]
    fn a_looping_animations_tick_is_no_timed_wake() {
        // the marquee's 33 ms frames are reported in `animating`; `wakeInMs` is for one-off wakes
        // (the chrome hiding, a retry), or settled() would never see a wall with a marquee settle
        let now = Instant::now();
        let w = Wakes { anim_at: Some(now + Duration::from_millis(33)), timed: vec![None, Some(now + Duration::from_secs(4))] };
        assert_eq!(wake_in_ms(now, &w.timed), Some(4000));
        assert_eq!(w.all().into_iter().flatten().min(), Some(now + Duration::from_millis(33)), "the loop still wakes for it");
    }

    #[test]
    fn stats_say_when_the_next_wake_is() {
        let now = Instant::now();
        assert_eq!(wake_in_ms(now, &[None, None]), None);
        assert_eq!(wake_in_ms(now, &[Some(now + Duration::from_millis(1500)), None, Some(now + Duration::from_millis(400))]), Some(400));
        assert_eq!(wake_in_ms(now, &[Some(now - Duration::from_millis(5))]), Some(0), "an overdue wake is due now");
    }

    #[test]
    fn frame_records_are_bounded() {
        let mut s = Stats::default();
        for i in 0..10_000 {
            s.frame(i as f32);
            s.input(1.0);
        }
        assert!(s.frames.len() <= 4096 && s.latency.len() <= 4096);
        assert_eq!(*s.frames.back().unwrap(), 9999.0);
    }

    #[test]
    fn an_idle_wall_reports_the_last_frame_s_lateness() {
        // F12.2: frameAgoMs is the frame asked for's wait, else how long the last one took (the
        // web's), not null on a still wall
        assert_eq!(frame_lateness(None, None), None, "no frame yet");
        assert_eq!(frame_lateness(None, Some(Duration::from_millis(17))), Some(17));
        assert_eq!(frame_lateness(Some(Duration::from_millis(40)), Some(Duration::from_millis(17))), Some(40));
        assert_eq!(frame_lateness(Some(Duration::from_secs(100_000_000)), None), Some(u32::MAX));
    }

    #[test]
    fn the_bench_gives_up_on_a_shelf_that_never_comes() {
        assert!(!bench_gave_up(Duration::from_secs(59), false));
        assert!(bench_gave_up(Duration::from_secs(61), false));
        assert!(!bench_gave_up(Duration::from_secs(600), true));
    }

    #[test]
    fn the_bars_live_art_is_its_own_picture() {
        // stage 3 minor (review B): the bar's 50 px job and the station view's 64 px job had one
        // id, so whichever came first showed at the other's size
        let j = bar_art_job("/api/art/live?u=x", 2.0);
        assert_eq!((j.w, j.h), (100, 100));
        assert_ne!(j.id, crate::art::job_id("/api/art/live?u=x"));
        assert_eq!(j.path, "fit:/api/art/live?u=x", "cropped as object-fit: cover (review C)");
    }

    #[test]
    fn pictures_and_titles_share_one_upload_budget_a_frame() {
        // eight a frame (four of each) made the Pi 4's GPU miss frames while the shelf filled in
        assert_eq!(title_share(4), 1, "titles still get one");
        assert_eq!(title_share(1), 3);
        assert_eq!(title_share(0), 4);
        assert!((0..=4).all(|p| p + title_share(p) <= 5));
    }

    #[test]
    fn uploads_stop_at_four_ms_but_always_one_goes() {
        let ms = Duration::from_millis;
        assert!(keep_uploading(0, 4, ms(50)), "one always goes, however slow");
        assert!(keep_uploading(1, 4, ms(3)));
        assert!(!keep_uploading(1, 4, ms(4)), "the frame's upload time is spent");
        assert!(!keep_uploading(4, 4, ms(0)), "and never more than the count");
    }

    #[test]
    fn a_frame_paced_on_purpose_is_not_a_slow_frame() {
        assert!(!timed(Continued::No), "a marquee's 33 ms or a picture arriving: waiting, not drawing late");
        assert!(timed(Continued::Moving) && timed(Continued::Uploads) && timed(Continued::Bench));
        assert!(timed(Continued::Animating), "an album opening is drawn at once: its frames count");
    }

    #[test]
    fn the_stats_say_when_a_frame_was_wanted_at_once() {
        let mut c = crate::anim::Clock::default();
        c.want(crate::anim::Why::Marquee, Duration::ZERO);
        assert_eq!(animating_now(&c, Continued::No), vec!["Marquee"]);
        assert_eq!(animating_now(&c, Continued::Moving), vec!["Marquee", "Moving"], "a hover easing out is not still");
        assert_eq!(animating_now(&crate::anim::Clock::default(), Continued::Uploads), vec!["Uploads"]);
        assert!(animating_now(&crate::anim::Clock::default(), Continued::No).is_empty());
    }
}
