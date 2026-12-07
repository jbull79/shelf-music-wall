//! A shelf's sideways scroll: 1:1 with the finger, and a coast after a flick (the owner, 2026-10-16;
//! the current wall stops dead). `x` is the wall's scrollX: 0 at the start, negative scrolled on.

use crate::geom::Metrics;
use std::ops::Range;

/// Spare room past the last spine (shelfController.ts minScroll).
const END_SLACK: f32 = 40.0;
/// Spines this far beyond either edge are still placed (pixiRenderer.ts culling).
const CULL_PITCHES: f32 = 4.0;
/// The coast (the spike's, which the owner liked): it slows by e^(-3.2 t) and stops below 8 px/s.
const COAST_DECAY: f32 = 3.2;
const COAST_STOP: f32 = 8.0;
const MAX_STEP_S: f32 = 0.05;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ShelfScroll {
    pub x: f32,
    /// The coast's speed in px/s (negative moves on through the shelf); 0 when still.
    pub vx: f32,
    from: f32,
}

impl ShelfScroll {
    pub fn at(x: f32) -> ShelfScroll {
        ShelfScroll { x, vx: 0.0, from: x }
    }
    /// A finger came down: it stops any coast, and the drag is measured from here.
    pub fn drag_start(&mut self) {
        self.vx = 0.0;
        self.from = self.x;
    }
    /// `dx` from where the finger went down. Past an end the drag is re-anchored, so coming back
    /// moves the shelf at once, as the current wall's add-and-clamp does.
    pub fn drag(&mut self, dx: f32, min: f32) {
        if !dx.is_finite() {
            return;
        }
        self.x = (self.from + dx).clamp(min, 0.0);
        self.from = self.x - dx;
    }
    pub fn fling(&mut self, vx: f32) {
        self.vx = if !vx.is_finite() || vx.abs() < COAST_STOP { 0.0 } else { vx };
    }
    /// Advance a coast by `dt` seconds (a stalled frame counts as at most 50 ms, as in the spike);
    /// true while it is still moving. A step of no time moves nothing and keeps the coast.
    pub fn step(&mut self, dt: f32, min: f32) -> bool {
        if self.vx == 0.0 {
            return false;
        }
        let dt = dt.clamp(0.0, MAX_STEP_S);
        let x = self.x + self.vx * dt;
        self.vx *= (-COAST_DECAY * dt).exp();
        self.x = x.clamp(min, 0.0);
        if self.x != x || self.vx.abs() < COAST_STOP {
            self.vx = 0.0;
        }
        self.vx != 0.0
    }
    /// A wheel or trackpad, in px with winit's sign (`PixelDelta`: positive moves the content right
    /// or down; the caller turns a `LineDelta` into px): the larger of the two, sign kept.
    pub fn wheel(&mut self, dx: f32, dy: f32, min: f32) {
        self.vx = 0.0;
        let d = if dx.abs() > dy.abs() { dx } else { dy };
        self.x = (self.x + d).clamp(min, 0.0);
    }
}

pub fn min_scroll(m: &Metrics, count: usize) -> f32 {
    (m.w - count as f32 * m.pitch - END_SLACK).min(0.0)
}

pub fn spine_cx(m: &Metrics, index: usize, scroll_x: f32) -> f32 {
    index as f32 * m.pitch + m.pitch / 2.0 + scroll_x
}

/// The spines near enough the screen to place.
pub fn visible(m: &Metrics, count: usize, scroll_x: f32) -> Range<usize> {
    // Spine i's centre is i*pitch + pitch/2 + scroll_x; keep those strictly inside the margin.
    let lo = (((-CULL_PITCHES - 0.5) * m.pitch - scroll_x) / m.pitch).floor() + 1.0;
    let hi = ((m.w + (CULL_PITCHES - 0.5) * m.pitch - scroll_x) / m.pitch).ceil();
    let (lo, hi) = (lo.max(0.0) as usize, hi.max(0.0) as usize);
    lo.min(count)..hi.min(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;

    fn edge() -> Metrics {
        metrics(2560.0, 720.0, 1.0, "auto")
    }

    #[test]
    fn drag_is_one_to_one_and_clamped() {
        let min = min_scroll(&edge(), 1387);
        let mut s = ShelfScroll::default();
        s.drag_start();
        s.drag(-500.0, min);
        assert_eq!(s.x, -500.0);
        s.drag(-200.0, min); // dx is from the drag's start, not the last move
        assert_eq!(s.x, -200.0);
        let mut s = ShelfScroll::default();
        s.drag_start();
        s.drag(100.0, min);
        assert_eq!(s.x, 0.0);
        s.drag(-1.0e9, min);
        assert_eq!(s.x, min);
    }

    #[test]
    fn end_leaves_40px_of_slack() {
        assert_eq!(min_scroll(&edge(), 1387), 2560.0 - 1387.0 * 72.0 - 40.0);
        assert_eq!(min_scroll(&edge(), 10), 0.0);
    }

    #[test]
    fn a_fling_coasts_and_slows() {
        let min = min_scroll(&edge(), 1387);
        let mut s = ShelfScroll::at(-10_000.0);
        s.fling(-2000.0);
        let mut last_v = s.vx.abs();
        let mut moving = true;
        for _ in 0..60 {
            moving = s.step(1.0 / 60.0, min);
            assert!(s.vx.abs() <= last_v);
            last_v = s.vx.abs();
        }
        assert!(s.x < -10_000.0 && moving);
        while s.step(1.0 / 60.0, min) {}
        assert_eq!(s.vx, 0.0);
    }

    #[test]
    fn a_coast_stops_at_the_end() {
        let min = min_scroll(&edge(), 1387);
        let mut s = ShelfScroll::at(min + 50.0);
        s.fling(-5000.0);
        while s.step(1.0 / 60.0, min) {}
        assert_eq!((s.x, s.vx), (min, 0.0));
    }

    #[test]
    fn a_finger_stops_the_coast() {
        let min = min_scroll(&edge(), 1387);
        let mut s = ShelfScroll::at(-5000.0);
        s.fling(-3000.0);
        s.step(1.0 / 60.0, min);
        s.drag_start();
        assert_eq!(s.vx, 0.0);
    }

    #[test]
    fn coming_back_from_past_the_end_moves_at_once() {
        // the current wall adds each move and clamps: no dead zone after over-dragging
        let min = min_scroll(&edge(), 1387);
        let mut s = ShelfScroll::default();
        s.drag_start();
        s.drag(300.0, min);
        s.drag(200.0, min);
        assert_eq!(s.x, -100.0);
    }

    #[test]
    fn a_stalled_frame_does_not_throw_the_shelf() {
        let min = min_scroll(&edge(), 1387);
        let mut s = ShelfScroll::at(-10_000.0);
        s.fling(-2000.0);
        s.step(0.5, min);
        assert!(s.x >= -10_000.0 - 2000.0 * 0.05 - 0.01, "x {}", s.x);
    }

    #[test]
    fn a_bad_speed_or_drag_cannot_poison_the_scroll() {
        let min = min_scroll(&edge(), 1387);
        let mut s = ShelfScroll::at(-500.0);
        s.fling(f32::NAN);
        assert!(!s.step(1.0 / 60.0, min));
        s.drag_start();
        s.drag(f32::INFINITY, min);
        assert_eq!(s.x, -500.0);
    }

    #[test]
    fn wheel_takes_the_bigger_delta() {
        let min = min_scroll(&edge(), 1387);
        let mut s = ShelfScroll::at(-1000.0);
        s.wheel(3.0, -40.0, min);
        assert_eq!(s.x, -1040.0);
        s.wheel(25.0, 4.0, min);
        assert_eq!(s.x, -1015.0);
    }

    #[test]
    fn spine_centres_follow_the_wall() {
        assert_eq!(spine_cx(&edge(), 0, 0.0), 36.0);
        assert_eq!(spine_cx(&edge(), 10, -100.0), 10.0 * 72.0 + 36.0 - 100.0);
    }

    #[test]
    fn empty_and_single_shelves() {
        assert_eq!(min_scroll(&edge(), 0), 0.0);
        assert_eq!(visible(&edge(), 0, 0.0), 0..0);
        assert_eq!(visible(&edge(), 1, 0.0), 0..1);
    }

    #[test]
    fn five_thousand_albums_draws_only_the_screen() {
        let m = edge();
        let min = min_scroll(&m, 5000);
        let v = visible(&m, 5000, min / 2.0);
        assert!(v.len() <= (2560.0 / 72.0) as usize + 10, "{v:?}");
        assert!(v.start > 0 && v.end < 5000);
        let v = visible(&m, 5000, min);
        assert_eq!(v.end, 5000);
    }

    #[test]
    fn placed_spines_are_those_whose_middle_is_within_four_spines_of_the_screen() {
        // as pixiRenderer.ts: a spine is kept when its centre is strictly inside +-4 pitches
        let m = edge();
        for x in [0.0f32, -36.0, -37.0, -1000.0, -12_345.6] {
            let v = visible(&m, 5000, x);
            for i in v.clone() {
                let cx = spine_cx(&m, i, x);
                assert!(cx > -4.0 * m.pitch && cx < m.w + 4.0 * m.pitch, "{i} at {cx} kept for scroll {x}");
            }
            if v.start > 0 {
                assert!(spine_cx(&m, v.start - 1, x) <= -4.0 * m.pitch);
            }
            assert!(spine_cx(&m, v.end, x) >= m.w + 4.0 * m.pitch);
        }
    }

    #[test]
    fn a_step_of_no_time_moves_nothing_and_keeps_the_coast() {
        let min = min_scroll(&edge(), 1387);
        let mut s = ShelfScroll::at(-5000.0);
        s.fling(-2000.0);
        assert!(s.step(0.0, min));
        assert_eq!((s.x, s.vx), (-5000.0, -2000.0));
    }
}
