//! Pictures: fetched, decoded and resized on worker threads, a few at a time, nearest the middle
//! of the screen first; and the budget that keeps the GPU's picture memory bounded (F-47, F-48).

use crate::server::http::HttpError;
use image::RgbaImage;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// How the bytes are got: `Http::get_bytes` in the wall, fakes in tests.
pub type Fetch = Arc<dyn Fn(&str) -> Result<Vec<u8>, HttpError> + Send + Sync>;
/// How a picture is made from its job, on a worker (fetch and decode, or draw: titles.rs).
pub type Make = Arc<dyn Fn(&Job) -> Result<RgbaImage, Miss> + Send + Sync>;

/// A picture that could not be made, and whether to try again soon (the server is restarting)
/// or later (it is not there, or not a picture).
#[derive(Clone, Debug, PartialEq)]
pub struct Miss {
    pub why: String,
    pub soon: bool,
}

/// Retry waits: soon for a server that did not answer, later for one that said no.
const RETRY_SOON: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, PartialEq)]
pub struct Job {
    pub id: u64,
    pub path: String,
    /// The size it is wanted at, device px.
    pub w: u32,
    pub h: u32,
}

#[derive(Debug)]
pub enum Done {
    Ready { id: u64, img: RgbaImage },
    Failed { id: u64 },
}

/// A failed picture is not asked for again sooner than this (the NAS may be down).
pub fn retry_after() -> Duration {
    Duration::from_secs(30)
}

/// A stable id for a picture's path (FNV-1a).
pub fn job_id(path: &str) -> u64 {
    path.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ b as u64).wrapping_mul(0x0100_0000_01b3))
}

struct Queue {
    jobs: VecDeque<Job>,
    in_flight: HashSet<u64>,
    shutdown: bool,
}

struct Shared {
    q: Mutex<Queue>,
    ready: Condvar,
    /// Bumped by `reset`: results asked for before it are thrown away.
    generation: std::sync::atomic::AtomicU64,
}

/// For the bench: pictures made (fetched and decoded, or baked), and of them made again for an id
/// made before in this run (what a memory cache would have saved). Index 0 pictures, 1 titles.
pub static MADE: [std::sync::atomic::AtomicUsize; 2] = [std::sync::atomic::AtomicUsize::new(0), std::sync::atomic::AtomicUsize::new(0)];
pub static REMADE: [std::sync::atomic::AtomicUsize; 2] = [std::sync::atomic::AtomicUsize::new(0), std::sync::atomic::AtomicUsize::new(0)];
static SEEN: Mutex<Option<HashSet<(usize, u64)>>> = Mutex::new(None);

/// Count a make for the bench (kind 0 pictures, 1 titles).
pub fn count_make(kind: usize, id: u64) {
    use std::sync::atomic::Ordering::Relaxed;
    MADE[kind].fetch_add(1, Relaxed);
    if !SEEN.lock().unwrap().get_or_insert_with(HashSet::new).insert((kind, id)) {
        REMADE[kind].fetch_add(1, Relaxed);
    }
}

pub struct Pictures {
    shared: Arc<Shared>,
    done: Receiver<(u64, Done, Duration)>,
    /// Finished but not yet handed out by `take`.
    arrived: VecDeque<Done>,
    /// Delivered, so on the GPU until `forget`.
    have: HashSet<u64>,
    /// A failed picture is not asked for again before this.
    failed_until: HashMap<u64, Instant>,
    /// Made pictures kept in memory (`keep`).
    kept: Kept,
}

/// Made pictures in memory, bounded in bytes; the least lately used go first.
#[derive(Default)]
struct Kept {
    cap: usize,
    bytes: usize,
    tick: u64,
    map: HashMap<u64, (RgbaImage, u64)>,
}

impl Kept {
    fn put(&mut self, id: u64, img: &RgbaImage) {
        let size = img.as_raw().len();
        if size > self.cap || self.map.contains_key(&id) {
            return;
        }
        while self.bytes + size > self.cap {
            let Some((&old, _)) = self.map.iter().min_by_key(|(_, (_, t))| *t) else { break };
            if let Some((i, _)) = self.map.remove(&old) {
                self.bytes -= i.as_raw().len();
            }
        }
        self.tick += 1;
        self.bytes += size;
        self.map.insert(id, (img.clone(), self.tick));
    }
    fn get(&mut self, id: u64) -> Option<RgbaImage> {
        self.tick += 1;
        let t = self.tick;
        self.map.get_mut(&id).map(|(img, at)| {
            *at = t;
            img.clone()
        })
    }
    fn clear(&mut self) {
        self.map.clear();
        self.bytes = 0;
    }
}

impl Pictures {
    /// `max_in_flight` workers, each fetching one picture at a time; `wake` is called whenever one
    /// is done (the app asks for a frame).
    pub fn new(fetch: Fetch, max_in_flight: usize, wake: impl Fn() + Send + Sync + 'static) -> Pictures {
        let make: Make = Arc::new(move |job: &Job| match fetch(&job.path) {
            Ok(b) => decode(&b, job.w, job.h).ok_or_else(|| Miss { why: "not a picture the wall can show".into(), soon: false }),
            Err(e) => {
                let soon = matches!(e, HttpError::Transport(_)) || matches!(e, HttpError::Status(s) if s >= 500);
                Err(Miss { why: e.to_string(), soon })
            }
        });
        Pictures::with(make, max_in_flight, wake)
    }

    /// Workers that make their pictures with `make` rather than fetching them.
    pub fn with(make: Make, max_in_flight: usize, wake: impl Fn() + Send + Sync + 'static) -> Pictures {
        Pictures::with_waits(make, max_in_flight, wake, RETRY_SOON, retry_after())
    }

    /// As `with`, with the retry waits given (tests).
    pub fn with_waits(make: Make, max_in_flight: usize, wake: impl Fn() + Send + Sync + 'static, soon: Duration, later: Duration) -> Pictures {
        let shared = Arc::new(Shared { q: Mutex::new(Queue { jobs: VecDeque::new(), in_flight: HashSet::new(), shutdown: false }), ready: Condvar::new(), generation: Default::default() });
        let (tx, done) = channel();
        let wake = Arc::new(wake);
        for n in 0..max_in_flight.max(1) {
            let (shared, tx, make, wake) = (shared.clone(), tx.clone(), make.clone(), wake.clone());
            std::thread::Builder::new()
                .name(format!("pictures-{n}"))
                .spawn(move || loop {
                    let (job, gen) = {
                        let mut q = shared.q.lock().unwrap();
                        loop {
                            if q.shutdown {
                                return;
                            }
                            if let Some(j) = q.jobs.pop_front() {
                                q.in_flight.insert(j.id);
                                break (j, shared.generation.load(std::sync::atomic::Ordering::SeqCst));
                            }
                            q = shared.ready.wait(q).unwrap();
                        }
                    };
                    // A panic in a decoder must cost one picture, not a worker.
                    let got = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| make(&job)))
                        .unwrap_or_else(|_| Err(Miss { why: "the decoder panicked".into(), soon: false }));
                    let (done, wait) = match got {
                        Ok(img) => (Done::Ready { id: job.id, img }, Duration::ZERO),
                        Err(m) => {
                            log::warn!("picture {}: {}", job.path, m.why);
                            (Done::Failed { id: job.id }, if m.soon { soon } else { later })
                        }
                    };
                    let arrived = matches!(done, Done::Ready { .. });
                    {
                        // Out of in_flight and into the channel together, so want() never sees it in neither.
                        let mut q = shared.q.lock().unwrap();
                        q.in_flight.remove(&job.id);
                        if tx.send((gen, done, wait)).is_err() {
                            return;
                        }
                    }
                    if arrived {
                        wake(); // a failure changes nothing on screen: no frame for it
                    }
                })
                .expect("picture worker");
        }
        Pictures { shared, done, arrived: VecDeque::new(), have: HashSet::new(), failed_until: HashMap::new(), kept: Kept::default() }
    }

    /// The pictures wanted now, most wanted first; replaces whatever was waiting.
    pub fn want(&mut self, jobs: Vec<Job>) {
        let now = Instant::now();
        self.failed_until.retain(|_, t| *t > now);
        // Collect under the queue's lock: a worker moves a picture from in_flight to the channel
        // under it too, so a finished picture is always seen as finished, never fetched again.
        let shared = self.shared.clone();
        let mut q = shared.q.lock().unwrap();
        self.collect();
        let busy = q.in_flight.clone();
        let mut jobs: Vec<Job> = jobs.into_iter().filter(|j| !busy.contains(&j.id) && !self.have.contains(&j.id) && !self.failed_until.contains_key(&j.id)).collect();
        // what is in memory is ready at once, in the order wanted
        jobs.retain(|j| match self.kept.get(j.id) {
            Some(img) => {
                self.have.insert(j.id);
                self.arrived.push_back(Done::Ready { id: j.id, img });
                false
            }
            None => true,
        });
        q.jobs = jobs.into();
        drop(q);
        shared.ready.notify_all();
    }

    /// Up to `max` finished pictures (the app uploads a few a frame).
    pub fn take(&mut self, max: usize) -> Vec<Done> {
        self.collect();
        let n = max.min(self.arrived.len());
        self.arrived.drain(..n).collect()
    }

    /// As `take`, but a finished picture that is no longer wanted (the shelf jumped past it while
    /// it was made) is dropped and forgotten, not handed out: it would cost an upload for nothing,
    /// and if the shelf comes back it is asked for again. Failures are handed out as they are.
    pub fn take_wanted(&mut self, max: usize, wanted: &HashSet<u64>) -> Vec<Done> {
        self.collect();
        let mut out = Vec::new();
        while out.len() < max {
            let Some(d) = self.arrived.pop_front() else { break };
            match d {
                Done::Ready { id, .. } if !wanted.contains(&id) => {
                    self.have.remove(&id);
                }
                d => out.push(d),
            }
        }
        out
    }

    /// Keep up to `bytes` of made pictures in memory, newest kept, so one dropped from the GPU (or
    /// made for a screen the shelf jumped past) comes back without being made again.
    pub fn keep(&mut self, bytes: usize) {
        self.kept.cap = bytes;
    }
    pub fn kept_bytes(&self) -> usize {
        self.kept.bytes
    }
    /// Finished and still wanted, waiting to be handed out.
    pub fn waiting(&mut self, wanted: &HashSet<u64>) -> usize {
        self.collect();
        self.arrived.iter().filter(|d| matches!(d, Done::Ready { id, .. } if wanted.contains(id))).count()
    }

    /// Move everything finished out of the channel, noting it as had or failed at once.
    fn collect(&mut self) {
        let now_gen = self.shared.generation.load(std::sync::atomic::Ordering::SeqCst);
        while let Ok((gen, d, wait)) = self.done.try_recv() {
            if gen != now_gen {
                continue; // asked for before a reset (the wrong size now)
            }
            match &d {
                Done::Ready { id, img } => {
                    self.have.insert(*id);
                    self.kept.put(*id, img);
                }
                Done::Failed { id } => {
                    self.failed_until.insert(*id, Instant::now() + wait);
                }
            }
            self.arrived.push_back(d);
        }
    }

    /// The picture was dropped from the GPU: it may be wanted again.
    pub fn forget(&mut self, id: u64) {
        self.have.remove(&id);
    }

    /// When the earliest failed picture may be asked for again: an idle wall sets a timer for it.
    /// Failures still in the channel count too: a worker wakes nobody for one, and an idle wall
    /// takes nothing, so this is where its retry is timed.
    pub fn next_retry(&mut self) -> Option<Instant> {
        self.collect();
        self.failed_until.values().min().copied()
    }

    /// Forget everything (the screen changed size): what is waiting or in flight is the wrong size.
    pub fn reset(&mut self) {
        let mut q = self.shared.q.lock().unwrap();
        self.shared.generation.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        q.jobs.clear();
        drop(q);
        while self.done.try_recv().is_ok() {}
        self.arrived.clear();
        self.have.clear();
        self.failed_until.clear();
        self.kept.clear();
    }

    /// Waiting to be fetched.
    pub fn queued(&self) -> usize {
        self.shared.q.lock().unwrap().jobs.len()
    }
    pub fn in_flight(&self) -> usize {
        self.shared.q.lock().unwrap().in_flight.len()
    }
}

impl Drop for Pictures {
    fn drop(&mut self) {
        self.shared.q.lock().unwrap().shutdown = true;
        self.shared.ready.notify_all();
    }
}

/// No spine or cover needs more; a bad file must not take the Pi's memory.
const MAX_SIDE: u32 = 4096;
const MAX_ALLOC: u64 = 64 * 1024 * 1024;

pub fn decode(bytes: &[u8], w: u32, h: u32) -> Option<RgbaImage> {
    let mut r = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_ALLOC);
    r.limits(limits);
    let img = r.decode().ok()?.to_rgba8();
    if img.dimensions() == (w, h) || w == 0 || h == 0 {
        return Some(img);
    }
    Some(image::imageops::resize(&img, w, h, image::imageops::FilterType::Triangle))
}

/// Keeps the GPU's pictures bounded (textureCache.ts): over `cap`, the coldest pictures not on
/// screen and unseen for `min_idle_frames` go.
pub struct Budget {
    cap: usize,
    min_idle_frames: u64,
    seen: HashMap<u64, u64>,
}

impl Budget {
    pub fn new(cap: usize, min_idle_frames: u32) -> Budget {
        Budget { cap, min_idle_frames: min_idle_frames as u64, seen: HashMap::new() }
    }
    /// The picture was uploaded or drawn on `frame`. Call it on upload too, so a picture that is
    /// never drawn (it scrolled away before it arrived) is still counted and can be dropped.
    pub fn touch(&mut self, id: u64, frame: u64) {
        self.seen.insert(id, frame);
    }
    /// The `n` coldest pictures not on screen, however lately seen: room for an upload into a
    /// full array now, rather than a second array made mid-gesture.
    pub fn make_room(&mut self, n: usize, visible: &HashSet<u64>) -> Vec<u64> {
        let mut cold: Vec<(u64, u64)> = self.seen.iter().filter(|(id, _)| !visible.contains(id)).map(|(id, at)| (*at, *id)).collect();
        cold.sort();
        let out: Vec<u64> = cold.into_iter().take(n).map(|(_, id)| id).collect();
        for id in &out {
            self.seen.remove(id);
        }
        out
    }

    /// What to drop now (the caller drops them from the GPU and `forget`s them).
    pub fn evict(&mut self, frame: u64, visible: &HashSet<u64>) -> Vec<u64> {
        let over = self.seen.len().saturating_sub(self.cap);
        if over == 0 {
            return Vec::new();
        }
        let mut cold: Vec<(u64, u64)> = self
            .seen
            .iter()
            .filter(|(id, at)| !visible.contains(id) && frame.saturating_sub(**at) >= self.min_idle_frames)
            .map(|(id, at)| (*at, *id))
            .collect();
        cold.sort();
        let out: Vec<u64> = cold.into_iter().take(over).map(|(_, id)| id).collect();
        for id in &out {
            self.seen.remove(id);
        }
        out
    }
    /// Forget everything (the screen size changed, so every picture is the wrong size): the ids to drop.
    pub fn clear(&mut self) -> Vec<u64> {
        self.seen.drain().map(|(id, _)| id).collect()
    }
    pub fn len(&self) -> usize {
        self.seen.len()
    }
    pub fn is_empty(&self) -> bool {
        self.seen.is_empty()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn making_room_takes_the_coldest_off_screen_picture_even_if_seen_lately() {
        // a full array mid-gesture: room now, not after the 120-frame wait
        let mut b = Budget::new(200, 120);
        b.touch(1, 100);
        b.touch(2, 90);
        b.touch(3, 95);
        let on_screen: HashSet<u64> = [2].into_iter().collect();
        assert_eq!(b.make_room(1, &on_screen), vec![3]);
        assert_eq!(b.make_room(5, &on_screen), vec![1], "never one on screen");
        assert!(b.make_room(1, &on_screen).is_empty());
    }

    use super::*;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut v = Vec::new();
        image::RgbaImage::from_pixel(w, h, image::Rgba([200, 10, 10, 255]))
            .write_to(&mut std::io::Cursor::new(&mut v), image::ImageFormat::Png)
            .unwrap();
        v
    }
    fn job(n: u64) -> Job {
        Job { id: n, path: format!("/p/{n}"), w: 4, h: 8 }
    }
    fn wait_for(mut f: impl FnMut() -> bool) {
        let t = Instant::now();
        while !f() {
            assert!(t.elapsed() < Duration::from_secs(5), "timed out");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// A fetch that blocks until released, recording what it was asked for in order.
    fn gated() -> (Fetch, Arc<Mutex<Vec<String>>>, std::sync::mpsc::Sender<()>) {
        let started = Arc::new(Mutex::new(Vec::new()));
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let rx = Arc::new(Mutex::new(rx));
        let s = started.clone();
        let f: Fetch = Arc::new(move |path: &str| {
            s.lock().unwrap().push(path.to_string());
            rx.lock().unwrap().recv().ok();
            Ok(png(2, 2))
        });
        (f, started, tx)
    }

    /// Makes a 4x8 picture (128 bytes) at once, counting how often each id was made.
    fn counted() -> (Make, Arc<Mutex<HashMap<u64, usize>>>) {
        let n = Arc::new(Mutex::new(HashMap::new()));
        let c = n.clone();
        let m: Make = Arc::new(move |j: &Job| {
            *c.lock().unwrap().entry(j.id).or_insert(0) += 1;
            Ok(RgbaImage::new(4, 8))
        });
        (m, n)
    }
    fn ready_ids(d: Vec<Done>) -> Vec<u64> {
        d.into_iter().filter_map(|d| if let Done::Ready { id, .. } = d { Some(id) } else { None }).collect()
    }

    #[test]
    fn a_forgotten_picture_comes_back_from_memory_without_being_made_again() {
        // rail sweeps made the same pictures and titles over and over (54 % and 72 % repeats)
        let (m, made) = counted();
        let mut p = Pictures::with(m, 1, || {});
        p.keep(1024);
        p.want(vec![job(1)]);
        wait_for(|| !p.take(4).is_empty());
        p.forget(1); // dropped from the GPU
        p.want(vec![job(1)]);
        assert_eq!(ready_ids(p.take(4)), vec![1], "ready at once, from memory");
        assert_eq!(made.lock().unwrap()[&1], 1, "not made again");
    }

    #[test]
    fn a_picture_dropped_as_unwanted_is_kept_for_later() {
        let (m, made) = counted();
        let mut p = Pictures::with(m, 1, || {});
        p.keep(1024);
        p.want(vec![job(2)]);
        wait_for(|| p.waiting(&[2].into_iter().collect()) == 1);
        assert!(p.take_wanted(4, &HashSet::new()).is_empty(), "the shelf jumped past it");
        p.want(vec![job(2)]);
        assert_eq!(ready_ids(p.take(4)), vec![2]);
        assert_eq!(made.lock().unwrap()[&2], 1);
    }

    #[test]
    fn the_memory_keeps_the_latest_within_its_bytes() {
        let (m, made) = counted();
        let mut p = Pictures::with(m, 1, || {});
        p.keep(2 * 128); // room for two
        for n in 1..=3 {
            p.want(vec![job(n)]);
            wait_for(|| !p.take(4).is_empty());
            p.forget(n);
        }
        p.want(vec![job(3), job(2), job(1)]);
        let now = ready_ids(p.take(4));
        // 1 is being made again by now and may already be ready on a fast machine (CI,
        // 2026-10-27), so the memory is judged by what was made, not by what came back first
        assert!(now.starts_with(&[3, 2]), "the two latest are in memory: {now:?}");
        let m = made.lock().unwrap();
        assert_eq!((m[&3], m[&2]), (1, 1), "served from memory, not made again");
        drop(m);
        wait_for(|| made.lock().unwrap()[&1] == 2); // the oldest is made again
        assert_eq!(p.kept_bytes(), 2 * 128);
    }

    #[test]
    fn without_memory_nothing_is_kept_and_a_reset_empties_it() {
        let (m, made) = counted();
        let mut p = Pictures::with(m.clone(), 1, || {});
        p.want(vec![job(1)]);
        wait_for(|| !p.take(4).is_empty());
        p.forget(1);
        p.want(vec![job(1)]);
        wait_for(|| made.lock().unwrap()[&1] == 2);
        let mut q = Pictures::with(m, 1, || {});
        q.keep(1024);
        q.want(vec![job(5)]);
        wait_for(|| !q.take(4).is_empty());
        q.reset(); // the screen changed size: every picture is the wrong size
        assert_eq!(q.kept_bytes(), 0);
    }

    #[test]
    fn waiting_counts_the_finished_and_wanted() {
        let (m, _) = counted();
        let mut p = Pictures::with(m, 1, || {});
        p.want(vec![job(1), job(2)]);
        wait_for(|| p.waiting(&[1, 2].into_iter().collect()) == 2);
        assert_eq!(p.waiting(&[1].into_iter().collect()), 1);
    }

    #[test]
    fn never_more_than_the_limit_in_flight() {
        let (f, _, release) = gated();
        let mut p = Pictures::new(f, 3, || {});
        p.want((1..=10).map(job).collect());
        wait_for(|| p.in_flight() == 3);
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(p.in_flight(), 3);
        drop(release);
    }

    #[test]
    fn a_new_want_reorders_the_queue() {
        let (f, started, release) = gated();
        let mut p = Pictures::new(f, 1, || {});
        p.want((1..=10).map(job).collect());
        wait_for(|| started.lock().unwrap().len() == 1);
        p.want(vec![job(10), job(9)]);
        release.send(()).unwrap();
        wait_for(|| started.lock().unwrap().len() == 2);
        assert_eq!(started.lock().unwrap()[1], "/p/10");
        drop(release);
    }

    #[test]
    fn a_ready_picture_comes_back_at_its_size() {
        let f: Fetch = Arc::new(|_: &str| Ok(png(46, 520)));
        let mut p = Pictures::new(f, 3, || {});
        p.want(vec![Job { id: 5, path: "/s".into(), w: 61, h: 676 }]);
        let mut got = Vec::new();
        wait_for(|| { got.extend(p.take(4)); !got.is_empty() });
        match &got[0] {
            Done::Ready { id, img } => assert_eq!((*id, img.dimensions()), (5, (61, 676))),
            d => panic!("{d:?}"),
        }
        p.want(vec![Job { id: 5, path: "/s".into(), w: 61, h: 676 }]);
        assert_eq!(p.in_flight(), 0, "a picture already delivered is not fetched again");
    }

    #[test]
    fn a_failed_picture_frees_its_slot_and_waits_30s() {
        let calls = Arc::new(Mutex::new(0));
        let c = calls.clone();
        let f: Fetch = Arc::new(move |_: &str| {
            *c.lock().unwrap() += 1;
            Err(HttpError::Status(404))
        });
        let mut p = Pictures::new(f, 3, || {});
        p.want(vec![job(1)]);
        let mut got = Vec::new();
        wait_for(|| { got.extend(p.take(4)); !got.is_empty() });
        assert!(matches!(got[0], Done::Failed { id: 1 }));
        assert_eq!(p.in_flight(), 0);
        p.want(vec![job(1)]);
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(*calls.lock().unwrap(), 1, "asked again too soon");
        assert_eq!(retry_after(), Duration::from_secs(30));
    }

    #[test]
    fn undecodable_bytes_fail_cleanly() {
        let f: Fetch = Arc::new(|_: &str| Ok(b"not a picture".to_vec()));
        let mut p = Pictures::new(f, 3, || {});
        p.want(vec![job(2)]);
        let mut got = Vec::new();
        wait_for(|| { got.extend(p.take(4)); !got.is_empty() });
        assert!(matches!(got[0], Done::Failed { id: 2 }));
    }

    #[test]
    fn a_forgotten_picture_can_be_fetched_again() {
        let f: Fetch = Arc::new(|_: &str| Ok(png(2, 2)));
        let mut p = Pictures::new(f, 3, || {});
        p.want(vec![job(3)]);
        wait_for(|| !p.take(4).is_empty());
        p.forget(3);
        p.want(vec![job(3)]);
        wait_for(|| !p.take(4).is_empty());
    }

    #[test]
    fn budget_keeps_visible_and_recent() {
        let mut b = Budget::new(2, 120);
        for id in 1..=4 {
            b.touch(id, 0);
        }
        b.touch(3, 190); // seen 10 frames ago
        let visible: HashSet<u64> = [1, 2].into();
        assert_eq!(b.evict(200, &visible), vec![4]);
        assert!(b.evict(200, &visible).is_empty(), "already gone");
    }

    #[test]
    fn job_ids_are_stable() {
        assert_eq!(job_id("/a"), job_id("/a"));
        assert_ne!(job_id("/a"), job_id("/b"));
    }

    #[test]
    fn a_finished_picture_not_yet_taken_is_not_fetched_again() {
        let calls = Arc::new(Mutex::new(0));
        let c = calls.clone();
        let f: Fetch = Arc::new(move |_: &str| {
            *c.lock().unwrap() += 1;
            Ok(png(2, 2))
        });
        let mut p = Pictures::new(f, 3, || {});
        p.want(vec![job(1)]);
        wait_for(|| *calls.lock().unwrap() == 1 && p.in_flight() == 0);
        std::thread::sleep(Duration::from_millis(20));
        p.want(vec![job(1)]);
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(p.take(4).len(), 1);
        assert_eq!(*calls.lock().unwrap(), 1);
    }

    #[test]
    fn a_failure_says_when_to_try_again() {
        let f: Fetch = Arc::new(|_: &str| Err(HttpError::Status(404)));
        let mut p = Pictures::new(f, 1, || {});
        assert!(p.next_retry().is_none());
        p.want(vec![job(1)]);
        wait_for(|| !p.take(4).is_empty());
        let at = p.next_retry().expect("a retry time");
        let wait = at.saturating_duration_since(Instant::now());
        assert!(wait > Duration::from_secs(29) && wait <= Duration::from_secs(30), "{wait:?}");
    }

    #[test]
    fn a_fetch_that_panics_fails_and_frees_its_slot() {
        let f: Fetch = Arc::new(|_: &str| panic!("boom"));
        let mut p = Pictures::new(f, 1, || {});
        p.want(vec![job(1)]);
        let mut got = Vec::new();
        wait_for(|| { got.extend(p.take(4)); !got.is_empty() });
        assert!(matches!(got[0], Done::Failed { id: 1 }));
        assert_eq!(p.in_flight(), 0);
        p.want(vec![job(2)]);
        wait_for(|| !p.take(4).is_empty()); // the worker is still alive
    }

    #[test]
    fn an_enormous_picture_is_refused() {
        let f: Fetch = Arc::new(|_: &str| Ok(png(5000, 2)));
        let mut p = Pictures::new(f, 1, || {});
        p.want(vec![job(1)]);
        let mut got = Vec::new();
        wait_for(|| { got.extend(p.take(4)); !got.is_empty() });
        assert!(matches!(got[0], Done::Failed { id: 1 }));
    }

    #[test]
    fn clearing_the_budget_hands_back_everything() {
        let mut b = Budget::new(200, 120);
        b.touch(1, 0);
        b.touch(2, 5);
        let mut all = b.clear();
        all.sort();
        assert_eq!((all, b.len()), (vec![1, 2], 0));
    }

    #[test]
    fn a_picture_asked_for_before_a_reset_is_thrown_away() {
        let (f, started, release) = gated();
        let mut p = Pictures::new(f, 1, || {});
        p.want(vec![job(1)]);
        wait_for(|| started.lock().unwrap().len() == 1);
        p.reset();
        release.send(()).unwrap();
        std::thread::sleep(Duration::from_millis(50));
        assert!(p.take(4).is_empty(), "an old-size picture came through");
        p.want(vec![job(1)]);
        release.send(()).unwrap();
        wait_for(|| !p.take(4).is_empty());
        drop(release);
    }

    #[test]
    fn only_a_picture_that_arrived_wakes_the_wall() {
        let wakes = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let w = wakes.clone();
        let f: Fetch = Arc::new(|path: &str| if path.ends_with('1') { Err(HttpError::Status(404)) } else { Ok(png(2, 2)) });
        let mut p = Pictures::new(f, 1, move || { w.fetch_add(1, std::sync::atomic::Ordering::SeqCst); });
        p.want(vec![job(1), job(2)]);
        let mut got = Vec::new();
        wait_for(|| { got.extend(p.take(4)); got.len() == 2 });
        assert_eq!(wakes.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[test]
    fn queued_counts_what_waits() {
        let (f, _, release) = gated();
        let mut p = Pictures::new(f, 1, || {});
        p.want((1..=5).map(job).collect());
        wait_for(|| p.in_flight() == 1);
        assert_eq!(p.queued(), 4);
        drop(release);
    }

    #[test]
    fn a_picture_the_shelf_has_left_is_dropped_and_can_come_again() {
        let make: Make = Arc::new(|j: &Job| Ok(image::RgbaImage::new(j.w, j.h)));
        let mut p = Pictures::with(make, 2, || {});
        let j = |id: u64| Job { id, path: format!("p{id}"), w: 2, h: 2 };
        p.want(vec![j(1), j(2), j(3)]);
        wait_for(|| p.in_flight() == 0 && p.queued() == 0);
        std::thread::sleep(Duration::from_millis(20));
        let wanted: HashSet<u64> = [2].into();
        let got = p.take_wanted(4, &wanted);
        assert_eq!(got.iter().map(|d| match d { Done::Ready { id, .. } | Done::Failed { id } => *id }).collect::<Vec<_>>(), vec![2]);
        assert!(p.take(4).is_empty(), "1 and 3 are gone, not waiting");
        // the shelf comes back to 1: it is made again
        p.want(vec![j(1)]);
        let mut again = Vec::new();
        wait_for(|| { again.extend(p.take(4)); !again.is_empty() });
        assert!(matches!(again[0], Done::Ready { id: 1, .. }));
    }

    #[test]
    fn workers_can_make_pictures_instead_of_fetching_them() {
        let make: Make = Arc::new(|j: &Job| if j.path == "bad" { Err(Miss { why: "no".into(), soon: false }) } else { Ok(image::RgbaImage::new(j.w, j.h)) });
        let mut p = Pictures::with(make, 1, || {});
        p.want(vec![Job { id: 1, path: "made".into(), w: 3, h: 5 }, Job { id: 2, path: "bad".into(), w: 1, h: 1 }]);
        let mut got = Vec::new();
        wait_for(|| { got.extend(p.take(4)); got.len() == 2 });
        assert!(matches!(&got[0], Done::Ready { id: 1, img } if img.dimensions() == (3, 5)));
        assert!(matches!(got[1], Done::Failed { id: 2 }));
    }

    #[test]
    fn a_failure_no_frame_takes_still_says_when_to_try_again() {
        // an idle wall draws nothing, so nothing takes the failure; it must still set the wake,
        // or a wall left alone through a NAS outage never asks again
        let f: Fetch = Arc::new(|_: &str| Err(HttpError::Status(404)));
        let mut p = Pictures::new(f, 1, || {});
        p.want(vec![job(1)]);
        wait_for(|| p.next_retry().is_some());
        assert_eq!(p.take(4).len(), 1, "still handed out at the next frame");
    }

    #[test]
    fn a_server_that_is_restarting_is_asked_again_soon() {
        let f: Fetch = Arc::new(|path: &str| if path.ends_with('1') { Err(HttpError::Transport("refused".into())) } else { Err(HttpError::Status(404)) });
        let mut p = Pictures::new(f, 1, || {});
        p.want(vec![job(1)]);
        wait_for(|| !p.take(4).is_empty());
        let soon = p.next_retry().unwrap().saturating_duration_since(Instant::now());
        assert!(soon <= Duration::from_secs(5) && soon > Duration::from_secs(4), "{soon:?}");
        p.want(vec![job(2)]);
        wait_for(|| !p.take(4).is_empty());
        // the 404's own retry is 30 s; the earliest is still the soon one
        assert!(p.next_retry().unwrap().saturating_duration_since(Instant::now()) <= Duration::from_secs(5));
    }

    #[test]
    fn a_failed_picture_is_asked_for_again_once_its_wait_is_over() {
        let calls = Arc::new(Mutex::new(0));
        let c = calls.clone();
        let make: Make = Arc::new(move |_: &Job| {
            *c.lock().unwrap() += 1;
            Err(Miss { why: "404".into(), soon: false })
        });
        let mut p = Pictures::with_waits(make, 1, || {}, Duration::from_millis(20), Duration::from_millis(80));
        p.want(vec![job(1)]);
        wait_for(|| !p.take(4).is_empty());
        p.want(vec![job(1)]);
        std::thread::sleep(Duration::from_millis(30));
        assert_eq!(*calls.lock().unwrap(), 1, "too soon");
        std::thread::sleep(Duration::from_millis(80));
        p.want(vec![job(1)]);
        wait_for(|| *calls.lock().unwrap() == 2);
    }

    #[test]
    fn workers_stop_when_their_pictures_are_dropped() {
        let make: Make = Arc::new(|j: &Job| Ok(image::RgbaImage::new(j.w, j.h)));
        let weak = Arc::downgrade(&make);
        let p = Pictures::with(make, 3, || {});
        drop(p);
        wait_for(|| weak.upgrade().is_none());
    }
}
