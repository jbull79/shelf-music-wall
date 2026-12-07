//! Easing and timing shared by everything that moves on its own, and the clock that says when
//! the next frame is needed: a still wall asks for none; looping animations on screen (a
//! marquee, the EQ bars, the splash shimmer, the rescanning pulse) at most every 33 ms; one-shot
//! transitions (the chrome's slide, the rail settling) at once.

use std::time::{Duration, Instant};

/// Why a frame is wanted (the test port's stats report them).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Why {
    Marquee,
    Eq,
    Shimmer,
    Pulse,
    ChromeSlide,
    RailSwell,
    Ambient,
    Moving,
    /// An album opening, closing, sliding; the undo toast rising.
    Open,
    Close,
    Slide,
    Toast,
    /// The player bar sliding up or down (F8.2).
    BarSlide,
    /// A lyric line fading up, the last one down (.25 s).
    LyricsFade,
    /// The wall keyboard sliding up (160 ms).
    KeyboardSlide,
    /// The rest view fading in (600 ms, F14.1).
    RestFade,
    /// A resting meter moving (≤ 30 frames a second, F15.4).
    Meter,
}

impl Why {
    /// Runs for as long as it is on screen, not to an end.
    pub fn looping(self) -> bool {
        matches!(self, Why::Marquee | Why::Eq | Why::Shimmer | Why::Pulse | Why::Meter)
    }
}

/// Looping animations draw no more often than this (30 a second).
pub const LOOP_FRAME: Duration = Duration::from_millis(33);

/// What the frame just built asked for.
#[derive(Clone, Debug, Default)]
pub struct Clock {
    wants: Vec<(Why, Duration)>,
}

impl Clock {
    pub fn clear(&mut self) {
        self.wants.clear();
    }
    /// Something on screen needs a frame within `within`.
    pub fn want(&mut self, why: Why, within: Duration) {
        let within = if why.looping() { within.max(LOOP_FRAME) } else { within };
        self.wants.push((why, within));
    }
    /// When the next frame is due, and why; None for a still wall.
    pub fn next(&self, now: Instant) -> Option<(Instant, Why)> {
        self.wants.iter().min_by_key(|w| w.1).map(|(why, d)| (now + *d, *why))
    }
    pub fn whys(&self) -> Vec<Why> {
        self.wants.iter().map(|w| w.0).collect()
    }
}

/// CSS `cubic-bezier(x1, y1, x2, y2)` at progress `p` (0..1).
pub fn cubic_bezier(x1: f32, y1: f32, x2: f32, y2: f32, p: f32) -> f32 {
    if p <= 0.0 {
        return 0.0;
    }
    if p >= 1.0 {
        return 1.0;
    }
    let bez = |a: f32, b: f32, t: f32| 3.0 * a * t * (1.0 - t).powi(2) + 3.0 * b * t * t * (1.0 - t) + t.powi(3);
    // x(t) rises monotonically for CSS curves: bisect it.
    let (mut lo, mut hi) = (0.0f32, 1.0f32);
    for _ in 0..30 {
        let mid = (lo + hi) / 2.0;
        if bez(x1, x2, mid) < p {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    bez(y1, y2, (lo + hi) / 2.0)
}

/// CSS `ease-in-out`.
pub fn ease_in_out(p: f32) -> f32 {
    cubic_bezier(0.42, 0.0, 0.58, 1.0, p)
}

/// The web wall's shelf controller's ease (shelfController.ts easeInOut): the spines' parting.
pub fn ease_in_out_quad(x: f32) -> f32 {
    let x = x.clamp(0.0, 1.0);
    if x < 0.5 { 2.0 * x * x } else { 1.0 - (-2.0 * x + 2.0).powi(2) / 2.0 }
}

/// 1 − (1 − x)³, clamped (the parting on the close).
pub fn ease_out_cubic(x: f32) -> f32 {
    1.0 - (1.0 - x.clamp(0.0, 1.0)).powi(3)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ease_in_out_is_symmetric_and_pinned_at_the_ends() {
        assert_eq!(ease_in_out(0.0), 0.0);
        assert!((ease_in_out(1.0) - 1.0).abs() < 1e-5);
        assert!((ease_in_out(0.5) - 0.5).abs() < 1e-4);
        assert!((ease_in_out(0.25) + ease_in_out(0.75) - 1.0).abs() < 1e-4);
        assert!(ease_in_out(0.1) < 0.1, "slow start");
    }

    #[test]
    fn looping_animations_ask_for_at_most_30_frames_a_second() {
        let now = Instant::now();
        let mut c = Clock::default();
        c.want(Why::Marquee, Duration::ZERO);
        c.want(Why::Eq, Duration::from_millis(5));
        assert_eq!(c.next(now), Some((now + LOOP_FRAME, Why::Marquee)));
        c.want(Why::ChromeSlide, Duration::ZERO);
        assert_eq!(c.next(now), Some((now, Why::ChromeSlide)), "a one-shot runs at the display's pace");
        assert_eq!(c.whys().len(), 3);
    }

    #[test]
    fn nothing_on_screen_animating_means_no_next_frame() {
        let mut c = Clock::default();
        assert_eq!(c.next(Instant::now()), None);
        c.want(Why::Shimmer, Duration::ZERO);
        c.clear();
        assert_eq!(c.next(Instant::now()), None);
    }

    #[test]
    fn cubic_bezier_matches_css_ease_out_points() {
        // the chrome's cubic-bezier(0.22, 1, 0.36, 1): x(t) = .5 at t ≈ .66, where y ≈ .961 (worked by
        // hand; the plan's .87 was wrong)
        assert!((cubic_bezier(0.22, 1.0, 0.36, 1.0, 0.5) - 0.961).abs() < 0.005, "{}", cubic_bezier(0.22, 1.0, 0.36, 1.0, 0.5));
        // CSS ease at its midpoint
        assert!((cubic_bezier(0.25, 0.1, 0.25, 1.0, 0.5) - 0.8024).abs() < 0.005);
    }
}
