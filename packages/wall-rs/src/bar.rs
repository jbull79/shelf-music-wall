//! The player bar's state (stage 3): its tuck and the 5 s show (F8), the scrub (F4.3–F4.4) and the
//! volume drag (F5.2–F5.3), driven by time and touches and tested without a GPU. Drawing reads it.

use crate::geom::Rect;

/// The bar shows this long after a tap on its handle or a touch in it (F8.4, `BAR_SHOW_MS`).
pub const SHOW_MS: f64 = 5000.0;
/// The tuck slides (it does not fade) over this, on cubic-bezier(.22,1,.36,1) (F8.2).
pub const SLIDE_MS: f64 = 340.0;

/// The bar's tuck: hidden at first, shown for 5 s by a tap on the handle, kept up while a finger is
/// in it or its menu is open (ruling 7).
#[derive(Clone, Debug, Default)]
pub struct Bar {
    /// When it last came up (the slide in starts there).
    up_at: f64,
    /// When it goes (the slide down starts there); None: never shown.
    hide_at: Option<f64>,
    held: bool,
}

impl Bar {
    pub fn new() -> Bar {
        Bar::default()
    }
    /// A tap on the handle: up, for 5 s (F8.4).
    pub fn show(&mut self, now: f64) {
        if !self.shown(now) {
            // mid-way down, it rises from where it is: the slide up starts as far in as it is up
            let from = self.slide(now);
            let (mut lo, mut hi) = (0.0f64, SLIDE_MS);
            for _ in 0..24 {
                let mid = (lo + hi) / 2.0;
                if (ease(mid) as f64) < from as f64 { lo = mid } else { hi = mid }
            }
            self.up_at = now - lo;
        }
        self.hide_at = Some(now + SHOW_MS);
    }
    /// A touch in the shown bar: 5 s more (F8.5). A tucked bar is not brought up by it.
    pub fn press(&mut self, now: f64) {
        if self.shown(now) {
            self.hide_at = Some(now + SHOW_MS);
        }
    }
    /// A finger down in the bar, or its menu open: it stays; let go, it hides 5 s later (ruling 7).
    pub fn hold(&mut self, held: bool, now: f64) {
        if self.held && !held && self.shown(now) {
            self.hide_at = Some(now + SHOW_MS);
        }
        self.held = held && self.shown(now);
    }
    /// A finger comes down, `last` what the previous touch was on: a hold it left (its lift was
    /// lost) lets go.
    pub fn new_touch(&mut self, last: BarTouch, now: f64) {
        if last != BarTouch::None && self.held {
            self.hold(false, now);
        }
    }
    pub fn shown(&self, now: f64) -> bool {
        self.held || self.hide_at.is_some_and(|t| now < t)
    }
    /// A swipe down on it: tucked now, sliding away from here (the owner, 2026-10-27), finger or no.
    pub fn hide_now(&mut self, now: f64) {
        if self.shown(now) {
            self.held = false;
            self.hide_at = Some(now);
        }
    }
    /// How far up it is: 0 tucked, 1 shown, sliding over 340 ms each way (F8.2).
    pub fn slide(&self, now: f64) -> f32 {
        let Some(hide) = self.hide_at else { return 0.0 };
        if self.shown(now) { ease(now - self.up_at) } else { 1.0 - ease(now - hide) }
    }
    /// Sliding in or out now.
    pub fn sliding(&self, now: f64) -> bool {
        self.hide_at.is_some_and(|h| (0.0..SLIDE_MS).contains(&(now - self.up_at)) || (!self.held && (0.0..SLIDE_MS).contains(&(now - h))))
    }
    /// When it hides: one timed wake (none while held).
    pub fn wake_at(&self) -> Option<f64> {
        if self.held { None } else { self.hide_at }
    }
}

/// The slide's curve, `since` ms into it: cubic-bezier(.22,1,.36,1) over 340 ms (F8.2).
fn ease(since: f64) -> f32 {
    crate::anim::cubic_bezier(0.22, 1.0, 0.36, 1.0, (since / SLIDE_MS).clamp(0.0, 1.0) as f32)
}

/// The bar's height (F3.2).
pub const HEIGHT: f32 = 74.0;
/// The handle's strip at the bottom while the bar is tucked (F8.3).
pub const HANDLE_H: f32 = 40.0;

/// The bar's box, `up` of the way up (0: tucked below the screen).
pub fn bar_rect(m: &crate::geom::Metrics, up: f32) -> Rect {
    Rect { x: 0.0, y: m.h - HEIGHT * up, w: m.w, h: HEIGHT }
}

/// The handle's strip (it takes touches only while the bar is tucked).
pub fn handle_rect(m: &crate::geom::Metrics) -> Rect {
    Rect { x: 0.0, y: m.h - HANDLE_H, w: m.w, h: HANDLE_H }
}

/// What a touch at (x, y) lands on.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum BarTouch {
    /// The tucked bar's handle: a tap shows the bar; a drag moves nothing (ruling 10).
    Handle,
    /// The shown bar: its own.
    Bar,
    None,
}

/// The scrub's hit area reaches this far above the bar's top edge (F4.3: top −14, 30 tall, less
/// the 1 px border).
pub const SCRUB_ABOVE: f32 = 13.0;

/// Where a touch goes, bar-wise: nothing without a current track (F3.1). `scrub`: the bar has one
/// (not for a live stream), whose strip straddles its top edge.
pub fn touch_target(bar: &Bar, m: &crate::geom::Metrics, has_current: bool, scrub: bool, x: f32, y: f32, now: f64) -> BarTouch {
    touch_target_with(bar, m, has_current, scrub, None, x, y, now)
}

/// As `touch_target`, with the lyrics panel riding on the shown bar: a touch on it is the bar's
/// (the web's panel is inside the bar), never the shelf's behind it.
#[allow(clippy::too_many_arguments)]
pub fn touch_target_with(bar: &Bar, m: &crate::geom::Metrics, has_current: bool, scrub: bool, panel: Option<Rect>, x: f32, y: f32, now: f64) -> BarTouch {
    if !has_current {
        return BarTouch::None;
    }
    if bar.shown(now) {
        if panel.is_some_and(|p| p.contains(x, y)) {
            return BarTouch::Bar;
        }
        let mut r = bar_rect(m, 1.0);
        if scrub {
            r.y -= SCRUB_ABOVE;
            r.h += SCRUB_ABOVE;
        }
        return if r.contains(x, y) { BarTouch::Bar } else { BarTouch::None };
    }
    if handle_rect(m).contains(x, y) { BarTouch::Handle } else { BarTouch::None }
}

/// Where a finger at `x` puts the volume's thumb: its centre runs 9 px in from each end (an 18 px
/// thumb, as a range input maps the pointer).
pub fn thumb_fraction(x: f32, track: Rect) -> f32 {
    fraction(x, Rect { x: track.x + THUMB / 2.0, w: track.w - THUMB, ..track })
}
const THUMB: f32 = 18.0;
/// A drag sends the finger's level at most this often (the one calls worker runs them in turn).
const SEND_EVERY_MS: f64 = 100.0;

/// Where `x` falls along `track`, 0..1.
pub fn fraction(x: f32, track: Rect) -> f32 {
    if track.w <= 0.0 { 0.0 } else { ((x - track.x) / track.w).clamp(0.0, 1.0) }
}

/// A 15 s back or 30 s on, never past the start and never to the episode's end (F4.6).
pub fn skip(pos: f64, delta: f64, duration: Option<f64>) -> f64 {
    let to = (pos + delta).max(0.0);
    duration.map_or(to, |d| to.min((d - 1.0).max(0.0)))
}

/// The scrub: the finger's own position until it lifts, then one seek (F4.4).
#[derive(Clone, Debug, Default)]
pub struct Scrub {
    track: Rect,
    duration: f64,
    at: Option<f64>,
    work_id: Option<String>,
    /// Lifted here, at this time: shown until the player reports near it.
    settling: std::cell::Cell<Option<(f64, f64)>>,
}

impl Scrub {
    /// A finger on the scrub: false (and nothing) when there is no length to scrub.
    pub fn down(&mut self, x: f32, track: Rect, duration: f64, work_id: Option<&str>) -> bool {
        if duration <= 0.0 {
            return false;
        }
        self.track = track;
        self.duration = duration;
        self.work_id = work_id.map(str::to_string);
        self.at = Some(fraction(x, track) as f64 * duration);
        true
    }
    /// The finger moved, on the bar or off it (pointer capture).
    pub fn move_to(&mut self, x: f32) {
        if self.at.is_some() {
            self.at = Some(fraction(x, self.track) as f64 * self.duration);
        }
    }
    /// The finger lifted: where to seek, once.
    pub fn up(&mut self) -> Option<f64> {
        self.work_id = None;
        self.at.take()
    }
    pub fn cancel(&mut self) {
        self.at = None;
        self.work_id = None;
        self.settling.set(None);
    }
    /// The track playing now: a different one ends the scrub with no seek (Review Focus 4).
    pub fn follow(&mut self, work_id: Option<&str>) {
        if self.at.is_some() && self.work_id.as_deref() != work_id {
            self.cancel();
        }
    }
    pub fn active(&self) -> bool {
        self.at.is_some()
    }
    /// The position to show: the finger's while scrubbing, the player's otherwise.
    pub fn shown(&self, position: f64) -> f64 {
        self.at.unwrap_or(position)
    }
    /// The finger lifted at `now`: where to seek, once; that place shows until the player is there.
    pub fn up_at(&mut self, now: f64) -> Option<f64> {
        let at = self.up();
        self.settling.set(at.map(|a| (a, now)));
        at
    }
    /// As `shown`, with a lifted scrub's place held until the player reports near it (or 1.5 s).
    pub fn shown_at(&self, position: f64, now: f64) -> f64 {
        if let Some(a) = self.at {
            return a;
        }
        match self.settling.get() {
            Some((a, t)) if (a - position).abs() > 1.0 && now - t < SETTLE_MS => a,
            Some(_) => {
                self.settling.set(None);
                position
            }
            None => position,
        }
    }
}

/// The range's step, 0.01 (F5.1).
fn step(level: f32) -> f32 {
    (level * 100.0).round() / 100.0
}

/// A released drag's level is shown until the server reports it, or this long.
const SETTLE_MS: f64 = 1500.0;

/// The volume drag: its own level while the finger is down and until the server catches up, sent at
/// most once a frame (ruling 8).
#[derive(Clone, Debug, Default)]
pub struct VolumeDrag {
    track: Rect,
    level: Option<f32>,
    pending: bool,
    sent_at: Option<f64>,
    /// Lifted at this level, at this time: shown until the server says so.
    settling: std::cell::Cell<Option<(f32, f64)>>,
}

impl VolumeDrag {
    pub fn down(&mut self, x: f32, track: Rect) {
        self.track = track;
        self.level = Some(step(thumb_fraction(x, track)));
        self.pending = true;
        self.settling.set(None);
    }
    pub fn move_to(&mut self, x: f32) {
        if self.level.is_some() {
            self.level = Some(step(thumb_fraction(x, self.track)));
            self.pending = true;
        }
    }
    /// A level is waiting to be sent (held back by the 100 ms).
    pub fn waiting(&self) -> bool {
        self.pending
    }
    /// The level to send now, if it changed and none went in the last 100 ms.
    pub fn take_send(&mut self, now: f64) -> Option<f32> {
        if !self.pending || self.sent_at.is_some_and(|t| now - t < SEND_EVERY_MS) {
            return None;
        }
        self.pending = false;
        self.sent_at = Some(now);
        self.level
    }

    /// The finger lifted: the last level, to send.
    pub fn up(&mut self, now: f64) -> Option<f32> {
        let level = self.level.take()?;
        self.pending = false;
        self.settling.set(Some((level, now)));
        Some(level)
    }
    pub fn active(&self) -> bool {
        self.level.is_some()
    }
    /// The touch was cancelled or lost: what was sent stands, nothing more goes.
    pub fn cancel(&mut self) {
        self.level = None;
        self.pending = false;
        self.settling.set(None);
    }
    /// The level to show (F5.2: the drag's own, else the server's).
    pub fn shown(&self, server: f32, now: f64) -> f32 {
        if let Some(l) = self.level {
            return l;
        }
        match self.settling.get() {
            Some((l, at)) if (l - server).abs() > 0.005 && now - at < SETTLE_MS => l,
            Some(_) => {
                self.settling.set(None);
                server
            }
            None => server,
        }
    }
}

/// The mute toggle's memory (F5.3): this mount only.
#[derive(Clone, Copy, Debug, Default)]
pub struct Mute {
    remembered: Option<f32>,
}

impl Mute {
    /// Sounding: remember the level and go to 0. Silent: back to it, else 0.6.
    pub fn toggle(&mut self, level: f32) -> f32 {
        if level > 0.0 {
            self.remembered = Some(level);
            0.0
        } else {
            self.remembered.filter(|l| *l > 0.0).unwrap_or(0.6) // kept, as the web's beforeMute is
        }
    }
}

/// The scrub's fill, gliding to each new width over 180 ms, linear (.np-scrub-fill's transition,
/// F4.3): a seek or a report slides rather than jumps.
#[derive(Clone, Copy, Debug, Default)]
pub struct Glide {
    from: f32,
    to: f32,
    start: f64,
    set: bool,
}

pub const GLIDE_MS: f64 = 180.0;

impl Glide {
    /// What to show now for `target`: a new target glides from what is shown.
    pub fn at(&mut self, target: f32, now_ms: f64) -> f32 {
        if !self.set {
            *self = Glide { from: target, to: target, start: now_ms, set: true };
        } else if target != self.to {
            let shown = self.value(now_ms);
            *self = Glide { from: shown, to: target, start: now_ms, set: true };
        }
        self.value(now_ms)
    }
    fn value(&self, now_ms: f64) -> f32 {
        let p = ((now_ms - self.start) / GLIDE_MS).clamp(0.0, 1.0) as f32;
        self.from + (self.to - self.from) * p
    }
    /// `target`, gliding only when it moved more than `jump` (a seek, a new song); the ordinary
    /// advance between reports snaps, so playing costs no extra frames (Review B: a glide per
    /// report kept the Pi at ~11 frames a second while music played).
    pub fn follow(&mut self, target: f32, now_ms: f64, jump: f32) -> f32 {
        if self.set && (target - self.value(now_ms)).abs() <= jump && !self.moving(now_ms) {
            return self.jump(target, now_ms);
        }
        self.at(target, now_ms)
    }

    /// Straight to `target`, no glide: a finger is on the scrub, and the fill follows it.
    pub fn jump(&mut self, target: f32, now_ms: f64) -> f32 {
        *self = Glide { from: target, to: target, start: now_ms, set: true };
        target
    }

    /// Still gliding: frames are needed.
    pub fn moving(&self, now_ms: f64) -> bool {
        self.set && self.from != self.to && now_ms - self.start < GLIDE_MS
    }

    /// The bar is tucked: nothing is shown, so there is nothing to glide from. It comes back in
    /// where the song is, as the web's width kept up while the bar was off screen (final review).
    pub fn tucked(&mut self) {
        *self = Glide::default();
    }
}

/// The scrub's knob, fading in as a finger takes it and out as it lets go, over 140 ms (F4.3).
#[derive(Clone, Copy, Debug, Default)]
pub struct Fade {
    on: bool,
    /// When it last turned, and the opacity it turned from.
    since: f64,
    from: f32,
}

pub const FADE_MS: f64 = 140.0;

impl Fade {
    pub fn at(&mut self, on: bool, now_ms: f64) -> f32 {
        if on != self.on {
            self.from = self.value(now_ms);
            self.on = on;
            self.since = now_ms;
        }
        self.value(now_ms)
    }
    fn value(&self, now_ms: f64) -> f32 {
        let p = crate::anim::cubic_bezier(0.25, 0.1, 0.25, 1.0, ((now_ms - self.since) / FADE_MS).clamp(0.0, 1.0) as f32);
        let to = if self.on { 1.0 } else { 0.0 };
        self.from + (to - self.from) * p
    }
    pub fn moving(&self, now_ms: f64) -> bool {
        now_ms - self.since < FADE_MS && self.value(now_ms) != if self.on { 1.0 } else { 0.0 }
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn a_swipe_down_on_the_bar_tucks_it_at_once() {
        // The owner 2026-10-27: swipe the bars away rather than wait for their time-out
        let mut b = Bar::new();
        b.show(0.0);
        b.hold(true, 500.0); // a finger on it
        assert!(b.shown(600.0));
        b.hide_now(600.0);
        assert!(!b.shown(600.0), "tucked from the swipe, not 5 s later");
        assert!(b.slide(600.0 + SLIDE_MS) < 0.01, "and slid away");
        b.hold(false, 700.0);
        assert!(!b.shown(700.0), "the lift does not bring it back");
    }

    #[test]
    fn the_scrub_fill_glides_only_on_a_jump() {
        // Review B: a glide on every one-second report cost the Pi ~11 frames a second while
        // music plays; the ordinary advance snaps, a seek or a new song glides
        let mut g = Glide::default();
        g.follow(0.10, 0.0, 0.02);
        assert_eq!(g.follow(0.11, 1000.0, 0.02), 0.11, "a second on: snaps");
        assert!(!g.moving(1000.0));
        assert_eq!(g.follow(0.60, 2000.0, 0.02), 0.11, "a seek: glides from where it was");
        assert!(g.moving(2000.0));
    }

    #[test]
    fn final_review_the_bar_slides_back_in_with_its_fill_where_the_song_is() {
        // tucked at 20 % of a song and summoned two minutes on at 75 %: the fill swept 0.55 of the
        // line as the bar rose; the web's width kept up while the bar was off screen
        let mut g = Glide::default();
        g.follow(0.20, 0.0, 0.01);
        g.tucked(); // no frames while it is tucked
        assert_eq!(g.follow(0.75, 120_000.0, 0.01), 0.75, "where the song is");
        assert!(!g.moving(120_000.0), "no sweep");
        // shown, a seek still glides
        assert_eq!(g.follow(0.10, 121_000.0, 0.01), 0.75);
        assert!(g.moving(121_000.0));
    }

    #[test]
    fn the_scrub_fill_eases_and_the_knob_fades() {
        // F4.3: .np-scrub-fill transition width 180ms linear; the knob's opacity 140ms
        let mut g = Glide::default();
        assert_eq!(g.at(0.2, 0.0), 0.2, "the first value is where it starts");
        assert_eq!(g.at(0.6, 100.0), 0.2, "a jump starts from what is shown");
        assert!((g.at(0.6, 190.0) - 0.4).abs() < 1e-6, "halfway at 90 ms");
        assert_eq!(g.at(0.6, 280.0), 0.6);
        assert!(!g.moving(280.0) && g.moving(200.0));
        // a finger on the scrub: no glide, it follows the finger (.scrubbing: transition none)
        assert_eq!(g.jump(0.9, 300.0), 0.9);
        assert!(!g.moving(300.0));
        let mut k = Fade::default();
        assert_eq!(k.at(false, 0.0), 0.0);
        assert_eq!(k.at(true, 1000.0), 0.0, "fading in from the press");
        // opacity 140ms ease
        let mid = k.at(true, 1070.0);
        assert!((mid - crate::anim::cubic_bezier(0.25, 0.1, 0.25, 1.0, 0.5)).abs() < 1e-6, "{mid}");
        assert_eq!(k.at(true, 1140.0), 1.0);
        assert_eq!(k.at(false, 2000.0), 1.0);
        let out = k.at(false, 2070.0);
        assert!(out > 0.0 && out < 1.0);
        assert_eq!(k.at(false, 2140.0), 0.0);
        assert!(!k.moving(2140.0));
    }

    use super::*;

    fn near(a: f32, b: f32) -> bool {
        (a - b).abs() < 1e-3
    }
    const TRACK: Rect = Rect { x: 0.0, y: 0.0, w: 1000.0, h: 30.0 };

    #[test]
    fn the_bar_starts_hidden_and_playing_never_shows_it() {
        // F8.1: hidden by default; nothing but a touch shows it
        let b = Bar::new();
        assert!(!b.shown(0.0) && !b.shown(100_000.0));
        assert_eq!(b.wake_at(), None);
    }

    #[test]
    fn a_tap_shows_it_for_5s_and_a_press_restarts_the_5s() {
        let mut b = Bar::new();
        b.show(1000.0);
        assert!(b.shown(1000.0) && b.shown(5999.0) && !b.shown(6000.0));
        assert_eq!(b.wake_at(), Some(6000.0), "one timed wake");
        b.show(1000.0);
        b.press(4000.0);
        assert!(b.shown(8999.0) && !b.shown(9000.0), "F8.5: a touch in it restarts the 5 s");
        let mut hidden = Bar::new();
        hidden.press(500.0);
        assert!(!hidden.shown(500.0), "a press does not show a tucked bar");
    }

    #[test]
    fn a_finger_in_the_bar_or_the_open_menu_keeps_it_up() {
        // Review Focus 3 / ruling 7: held, it does not hide; let go, 5 s from then
        let mut b = Bar::new();
        b.show(0.0);
        b.hold(true, 1000.0);
        assert!(b.shown(20_000.0));
        assert_eq!(b.wake_at(), None, "no wake while held");
        b.hold(false, 21_000.0);
        assert!(b.shown(25_999.0) && !b.shown(26_000.0));
    }

    #[test]
    fn it_slides_in_340ms_on_the_web_curve() {
        let mut b = Bar::new();
        b.show(0.0);
        assert!(near(b.slide(0.0), 0.0));
        assert!(near(b.slide(170.0), crate::anim::cubic_bezier(0.22, 1.0, 0.36, 1.0, 0.5)));
        assert!(near(b.slide(340.0), 1.0) && near(b.slide(4000.0), 1.0));
        assert!(near(b.slide(5000.0 + 170.0), 1.0 - crate::anim::cubic_bezier(0.22, 1.0, 0.36, 1.0, 0.5)), "and back down, sliding, not fading");
        assert!(near(b.slide(5400.0), 0.0));
    }

    #[test]
    fn a_report_during_the_scrub_does_not_move_the_knob() {
        // Review Focus 2: the finger's position shows until it lifts, then one seek
        let mut s = Scrub::default();
        assert!(s.down(250.0, TRACK, 200.0, Some("h1:t")));
        assert!((s.shown(12.0) - 50.0).abs() < 1e-6, "a quarter of 200 s, whatever the server says");
        s.move_to(500.0);
        assert!((s.shown(13.0) - 100.0).abs() < 1e-6);
        s.move_to(5000.0);
        assert!((s.shown(14.0) - 200.0).abs() < 1e-6, "off the bar: clamped, still scrubbing");
        assert_eq!(s.up(), Some(200.0));
        assert!(!s.active() && (s.shown(14.0) - 14.0).abs() < 1e-6);
        assert!(!Scrub::default().down(10.0, TRACK, 0.0, None), "no length: no scrub");
    }

    #[test]
    fn a_touch_on_the_lyrics_panel_is_the_bars_while_it_is_up() {
        // stage 3 minor (review D): it went through to the shelf behind
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut b = Bar::new();
        b.show(0.0);
        let panel = Some(Rect { x: 830.0, y: 483.0, w: 900.0, h: 149.0 });
        assert_eq!(touch_target_with(&b, &m, true, true, panel, 1000.0, 550.0, 1000.0), BarTouch::Bar);
        assert_eq!(touch_target_with(&b, &m, true, true, None, 1000.0, 550.0, 1000.0), BarTouch::None);
        assert_eq!(touch_target_with(&b, &m, true, true, panel, 1000.0, 550.0, 9000.0), BarTouch::None, "tucked: it takes no touches");
    }

    #[test]
    fn a_new_touch_lets_go_of_a_hold_whose_lift_was_lost() {
        // stage 3 minor (review B): the panel can drop a lift; the bar then stayed up for good
        let mut b = Bar::new();
        b.show(0.0);
        b.hold(true, 100.0);
        assert!(b.shown(60_000.0), "held");
        b.new_touch(BarTouch::Bar, 60_000.0);
        assert!(b.shown(60_000.0 + SHOW_MS - 1.0) && !b.shown(60_000.0 + SHOW_MS + 1.0), "5 s from the new touch");
        let mut c = Bar::new();
        c.show(0.0);
        c.new_touch(BarTouch::None, 100.0);
        assert_eq!(c.wake_at(), Some(SHOW_MS), "nothing held, nothing changed");
    }

    #[test]
    fn shown_again_while_sliding_down_it_rises_from_where_it_is() {
        // stage 3 minor (review B): it jumped to the bottom and slid all the way up again
        let mut b = Bar::new();
        b.show(0.0);
        let hide = SHOW_MS;
        let mid = hide + SLIDE_MS * 0.3;
        let at = b.slide(mid);
        assert!(at > 0.05 && at < 0.95, "{at}");
        b.show(mid);
        assert!((b.slide(mid) - at).abs() < 0.02, "no jump: {} vs {at}", b.slide(mid));
        assert!(b.slide(mid + 50.0) > at, "and it rises");
        assert!((b.slide(mid + SLIDE_MS) - 1.0).abs() < 1e-3);
    }

    #[test]
    fn the_volume_thumb_lands_under_the_finger() {
        // stage 3 minor (review C): the thumb's centre runs 9..w-9 (an 18 px thumb), as a range
        // input maps the pointer; taps mapped across 0..w put it off the finger at the ends
        let track = Rect { x: 100.0, y: 0.0, w: 130.0, h: 30.0 };
        let mut v = VolumeDrag::default();
        for (x, level) in [(100.0 + 9.0, 0.0), (100.0 + 65.0, 0.5), (100.0 + 121.0, 1.0), (100.0, 0.0), (240.0, 1.0)] {
            v.down(x, track);
            assert_eq!(v.up(0.0), Some(level), "x {x}");
        }
    }

    #[test]
    fn a_cancelled_volume_drag_ends_and_shows_the_server() {
        // Review C: a cancelled or lost touch left the drag armed, so the next tap set the volume
        let track = Rect { x: 0.0, y: 0.0, w: 130.0, h: 30.0 };
        let mut v = VolumeDrag::default();
        v.down(65.0, track);
        v.move_to(13.0);
        v.cancel();
        assert!(!v.active());
        assert_eq!(v.take_send(1000.0), None, "nothing more is sent");
        assert_eq!(v.up(0.0), None, "no level on a later lift");
        assert_eq!(v.shown(0.8, 0.0), 0.8, "the server's level, at once");
    }

    #[test]
    fn a_lifted_scrub_shows_where_it_seeked_until_the_player_gets_there() {
        // stage 3 minor (review D): the knob jumped back to the old position until the next report
        let track = Rect { x: 0.0, y: 0.0, w: 100.0, h: 30.0 };
        let mut s = Scrub::default();
        s.down(50.0, track, 200.0, Some("h1:t"));
        assert_eq!(s.up_at(1000.0), Some(100.0));
        assert_eq!(s.shown_at(20.0, 1100.0), 100.0, "the old report: the seek's place");
        assert_eq!(s.shown_at(100.4, 1300.0), 100.4, "the player is there: its own");
        assert_eq!(s.shown_at(20.0, 1400.0), 20.0, "and it is done");
        s.down(80.0, track, 200.0, Some("h1:t"));
        s.up_at(5000.0);
        assert_eq!(s.shown_at(20.0, 5000.0 + 1600.0), 20.0, "never caught up: the player's after 1.5 s");
    }

    #[test]
    fn a_cancelled_scrub_seeks_nothing() {
        let mut s = Scrub::default();
        s.down(250.0, TRACK, 200.0, Some("h1:t"));
        s.cancel();
        assert_eq!(s.up(), None);
    }

    #[test]
    fn a_new_track_mid_scrub_seeks_nothing() {
        let mut s = Scrub::default();
        s.down(250.0, TRACK, 200.0, Some("h1:t"));
        s.follow(Some("h1:t"));
        assert!(s.active(), "the same track goes on");
        s.follow(Some("h1:u"));
        assert!(!s.active());
        assert_eq!(s.up(), None);
    }

    #[test]
    fn skips_never_end_an_episode() {
        assert_eq!(skip(100.0, 30.0, Some(120.0)), 119.0);
        assert_eq!(skip(10.0, -15.0, Some(120.0)), 0.0);
        assert_eq!(skip(40.0, 30.0, Some(120.0)), 70.0);
        assert_eq!(skip(40.0, 30.0, None), 70.0);
    }

    #[test]
    fn the_drag_shows_its_own_level_until_the_server_catches_up() {
        // Review Focus 2: an older server level arriving mid-drag or just after does not pull it back
        let mut v = VolumeDrag::default();
        v.down(300.0, TRACK);
        assert!(near(v.shown(0.8, 0.0), 0.3));
        v.move_to(600.0);
        assert!(near(v.shown(0.3, 10.0), 0.6), "a report of the earlier level");
        assert_eq!(v.up(20.0), Some(0.6), "the last level goes on lift");
        assert!(near(v.shown(0.3, 100.0), 0.6), "still its own until the server says 0.6");
        assert!(near(v.shown(0.6, 150.0), 0.6));
        assert!(near(v.shown(0.42, 200.0), 0.42), "caught up once: the server's again");
        let mut w = VolumeDrag::default();
        w.down(300.0, TRACK);
        w.up(0.0);
        assert!(near(w.shown(0.9, 2000.0), 0.9), "never caught up: the server's after 1.5 s");
    }

    #[test]
    fn the_drag_sends_at_most_ten_levels_a_second() {
        // stage 3 minor (review D): one a frame queued sixty POSTs a second behind the one calls
        // worker, so a pause tapped mid-drag waited behind them
        let mut v = VolumeDrag::default();
        v.down(100.0, TRACK);
        v.move_to(200.0);
        v.move_to(300.0);
        let first = v.take_send(0.0);
        assert!(first.is_some(), "the first at once");
        v.move_to(400.0);
        assert_eq!(v.take_send(16.0), None, "not again within 100 ms");
        assert_eq!(v.take_send(99.0), None);
        let second = v.take_send(100.0);
        assert!(second.is_some() && second != first, "the latest, 100 ms on");
        assert_eq!(v.take_send(300.0), None, "nothing new");
    }

    #[test]
    fn the_slider_drags_and_sends_the_latest_level() {
        // F5.2: each frame of a drag sends where the finger is now; the lift sends the last
        let track = Rect { x: 2160.0, y: 668.5, w: 130.0, h: 30.0 };
        let mut v = VolumeDrag::default();
        // the thumb's travel is 9..121 (the_volume_thumb_lands_under_the_finger)
        v.down(2160.0 + 9.0 + 11.2, track);
        assert_eq!(v.take_send(0.0), Some(0.1));
        v.move_to(2160.0 + 65.0);
        v.move_to(2160.0 + 9.0 + 89.6);
        assert_eq!(v.take_send(100.0), Some(0.8), "the latest, not every move");
        v.move_to(2160.0 + 9.0 + 100.8);
        assert_eq!(v.up(0.0), Some(0.9), "the last level on lift, even mid-frame");
        assert_eq!(v.take_send(200.0), None, "and nothing after");
    }

    #[test]
    fn unmute_keeps_the_remembered_level() {
        // stage 3 minor (review C): it forgot the level after one unmute, so a later unmute (the
        // volume dragged to 0) came back at 0.6; the web keeps it (NowPlaying beforeMute)
        let mut m = Mute::default();
        assert_eq!(m.toggle(0.4), 0.0);
        assert_eq!(m.toggle(0.0), 0.4);
        assert_eq!(m.toggle(0.0), 0.4, "dragged to 0 since: back to the remembered level");
    }

    #[test]
    fn mute_remembers_and_falls_back_to_0_6() {
        let mut m = Mute::default();
        assert_eq!(m.toggle(0.35), 0.0);
        assert_eq!(m.toggle(0.0), 0.35);
        assert_eq!(Mute::default().toggle(0.0), 0.6, "nothing remembered");
    }

    fn m() -> crate::geom::Metrics {
        crate::geom::metrics(2560.0, 720.0, 1.0, "auto")
    }

    #[test]
    fn the_handle_reveals_the_bar_and_takes_no_drag() {
        // F8.3: a 40 px strip at the bottom while tucked; ruling 10: it takes the touch, so a drag
        // that starts on it moves nothing
        let (m, mut b) = (m(), Bar::new());
        assert_eq!(touch_target(&b, &m, true, false, 900.0, 715.0, 0.0), BarTouch::Handle);
        assert_eq!(touch_target(&b, &m, true, false, 900.0, 720.0 - 41.0, 0.0), BarTouch::None, "above the strip: the wall's");
        b.show(0.0);
        assert_eq!(touch_target(&b, &m, true, false, 900.0, 715.0, 1000.0), BarTouch::Bar, "shown: the bar's own 74 px");
        assert_eq!(touch_target(&b, &m, true, false, 900.0, 720.0 - 70.0, 1000.0), BarTouch::Bar);
        assert_eq!(touch_target(&b, &m, true, false, 900.0, 720.0 - 90.0, 1000.0), BarTouch::None);
        // the scrub's 30 px straddle the top edge, 13 px above the bar (F4.3): a touch there is the bar's
        assert_eq!(touch_target(&b, &m, true, true, 900.0, 646.0 - 8.0, 1000.0), BarTouch::Bar);
        assert_eq!(touch_target(&b, &m, true, false, 900.0, 646.0 - 8.0, 1000.0), BarTouch::None, "no scrub (live): the wall's");
        assert_eq!(handle_rect(&m), Rect { x: 0.0, y: 680.0, w: 2560.0, h: 40.0 });
        assert_eq!(bar_rect(&m, 1.0), Rect { x: 0.0, y: 646.0, w: 2560.0, h: 74.0 });
        assert_eq!(bar_rect(&m, 0.0).y, 720.0, "tucked: below the screen");
    }

    #[test]
    fn no_bar_and_no_handle_without_a_current_track() {
        let (m, mut b) = (m(), Bar::new());
        assert_eq!(touch_target(&b, &m, false, false, 900.0, 715.0, 0.0), BarTouch::None);
        b.show(0.0);
        assert_eq!(touch_target(&b, &m, false, false, 900.0, 715.0, 100.0), BarTouch::None);
    }

    #[test]
    fn fraction_is_clamped_to_the_track() {
        let t = Rect { x: 100.0, y: 0.0, w: 200.0, h: 30.0 };
        assert!(near(fraction(150.0, t), 0.25) && near(fraction(0.0, t), 0.0) && near(fraction(900.0, t), 1.0));
    }
}
