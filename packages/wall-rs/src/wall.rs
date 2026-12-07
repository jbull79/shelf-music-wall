//! The whole wall's motion: shelves stacked one screen apart and swiped between, each with its own
//! sideways scroll, and the dock-style hover over the shelf in view (inventory F-29, F-36, F-37;
//! shelfController.ts).

use crate::geom::Metrics;
use crate::input::Gesture;
use crate::scroll::{min_scroll, ShelfScroll};
use std::collections::HashMap;

/// A vertical drag this long moves one shelf on release (SWIPE_PX).
const SWIPE_PX: f32 = 60.0;
/// The shelf eases to its target with this time constant, s.
const SHELF_TAU: f32 = 0.14;
/// ...and snaps there when this close.
const SHELF_SNAP: f32 = 0.002;
const MAX_STEP_S: f32 = 0.05;
/// Hover: peak extra scale, lift and neighbour push, each a share of the spine height (F-37).
const AMP: f32 = 0.013;
const RISE: f32 = 0.013;
const SPREAD: f32 = 0.013;
const HOVER_TAU: f32 = 0.09;
/// The hover applies only this close to a shelf.
const SETTLED: f32 = 0.08;
/// Past this many spines from the hovered one the push is under a thousandth of a px.
const PUSH_REACH: i64 = 6;

/// How a spine is lifted and moved aside by the hover.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Lift {
    pub scale: f32,
    pub lift_px: f32,
    pub push_px: f32,
}

#[derive(Debug)]
pub struct Wall {
    /// A fractional shelf: 1.5 is half way from the second shelf to the third.
    pub offset: f32,
    target: usize,
    counts: Vec<usize>,
    scrolls: Vec<ShelfScroll>,
    /// Each shelf's end as last clamped to: a shelf whose end has not moved keeps its place,
    /// over-scroll held after a close and all.
    clamped: Vec<f32>,
    /// Where the finger went down: the offset then, and the shelf its sideways drag moves.
    start_offset: f32,
    h_shelf: usize,
    /// The finger now down came onto a moving wall (a coast, the shelves easing): its tap only
    /// stops it.
    stopped: bool,
    v_drag: bool,
    reported: Option<usize>,
    /// Each hovered or pushed spine's (amount lifted 0..1, push px), by (shelf, index).
    hover: HashMap<(usize, usize), (f32, f32)>,
}

impl Wall {
    pub fn new(counts: &[usize]) -> Wall {
        Wall {
            offset: 0.0,
            target: 0,
            counts: counts.to_vec(),
            scrolls: vec![ShelfScroll::default(); counts.len()],
            clamped: Vec::new(),
            start_offset: 0.0,
            h_shelf: 0,
            stopped: false,
            v_drag: false,
            reported: None,
            hover: HashMap::new(),
        }
    }

    /// New counts after a refresh: each shelf keeps its scroll, the wall its shelf (held to the end).
    pub fn set_counts(&mut self, counts: &[usize]) {
        self.counts = counts.to_vec();
        self.scrolls.resize(counts.len(), ShelfScroll::default());
        let last = self.last();
        self.target = self.target.min(last);
        self.offset = self.offset.min(last as f32);
        self.h_shelf = self.h_shelf.min(last);
        self.hover.clear();
    }

    fn last(&self) -> usize {
        self.counts.len().saturating_sub(1)
    }

    pub fn shelves(&self) -> usize {
        self.counts.len()
    }

    pub fn count(&self, shelf: usize) -> usize {
        self.counts.get(shelf).copied().unwrap_or(0)
    }

    /// The shelf in view: the nearest to the offset.
    pub fn current(&self) -> usize {
        (self.offset.round().max(0.0) as usize).min(self.last())
    }

    pub fn target(&self) -> usize {
        self.target
    }

    /// A shelf's scroll, if the shelf is still there.
    pub fn scroll_x(&self, shelf: usize) -> Option<f32> {
        self.scrolls.get(shelf).map(|s| s.x)
    }

    pub fn scroll(&self, shelf: usize) -> &ShelfScroll {
        &self.scrolls[shelf]
    }

    fn min(&self, shelf: usize, m: &Metrics) -> f32 {
        min_scroll(m, self.count(shelf))
    }

    pub fn on(&mut self, g: Gesture, m: &Metrics) {
        if self.counts.is_empty() {
            return;
        }
        match g {
            Gesture::Press { .. } => {
                self.stopped = !self.still();
                // a vertical drag whose lift never came is over
                self.v_drag = false;
                self.start_offset = self.offset;
                self.h_shelf = self.current();
                self.scrolls[self.h_shelf].drag_start();
            }
            Gesture::Tap { .. } => {}
            Gesture::DragH { dx } => {
                let min = self.min(self.h_shelf, m);
                self.scrolls[self.h_shelf].drag(dx, min);
            }
            Gesture::EndH { vx } => self.scrolls[self.h_shelf].fling(vx),
            Gesture::DragV { dy } => {
                // Drag up = on to the next (lower) shelf, like scrolling down a page.
                self.v_drag = true;
                self.offset = (self.start_offset - dy / m.h).clamp(0.0, self.last() as f32);
            }
            Gesture::EndV { dy, .. } => {
                self.v_drag = false;
                let from = self.start_offset.round() as i64;
                let to = if dy.abs() >= SWIPE_PX { from + if dy < 0.0 { 1 } else { -1 } } else { self.offset.round() as i64 };
                self.target = to.clamp(0, self.last() as i64) as usize;
            }
        }
    }

    /// The finger was taken away mid-gesture (a touch cancelled, a lift lost).
    pub fn cancel(&mut self) {
        if self.v_drag {
            self.v_drag = false;
            self.target = (self.offset.round().max(0.0) as usize).min(self.last());
        }
    }

    /// A wheel or trackpad on the shelf in view.
    pub fn wheel(&mut self, dx: f32, dy: f32, m: &Metrics) {
        let cur = self.current();
        if cur < self.scrolls.len() {
            let min = self.min(cur, m);
            self.scrolls[cur].wheel(dx, dy, min);
        }
    }

    /// ArrowDown / ArrowUp: one shelf on or back.
    pub fn key_down(&mut self) {
        self.target = (self.target + 1).min(self.last());
    }
    pub fn key_up(&mut self) {
        self.target = self.target.saturating_sub(1);
    }

    /// Put a shelf's scroll at `x` (an open album moves it, and the close leaves it there), not
    /// clamped: an album opened near the end scrolls past it, as on the web wall.
    pub fn set_scroll(&mut self, shelf: usize, x: f32) {
        if let Some(s) = self.scrolls.get_mut(shelf) {
            *s = ShelfScroll::at(x);
        }
    }

    /// Go to a shelf with spine `index` at the left edge (the A–Z rail, F-29).
    pub fn jump_to(&mut self, shelf: usize, index: usize, m: &Metrics) {
        if shelf >= self.counts.len() {
            return;
        }
        self.target = shelf;
        let min = self.min(shelf, m);
        self.scrolls[shelf] = ShelfScroll::at((-(index as f32) * m.pitch).clamp(min, 0.0));
    }

    /// Hold every shelf's scroll inside its ends (after a resize changes them).
    pub fn clamp_scrolls(&mut self, m: &Metrics) {
        self.clamped.resize(self.scrolls.len(), f32::NAN);
        for s in 0..self.scrolls.len() {
            let min = self.min(s, m);
            // the same end as before (a refresh with the same spines): its place stands (final
            // review: a held over-scroll snapped back on every refresh)
            if self.clamped[s] == min {
                continue;
            }
            self.clamped[s] = min;
            let x = self.scrolls[s].x.clamp(min, 0.0);
            if x != self.scrolls[s].x {
                self.scrolls[s] = ShelfScroll::at(x);
            }
        }
    }

    /// The tap of the finger now down may open what is under it: it did not come down on a
    /// moving wall (final review: the tap that stopped a coast opened the spine sliding under it).
    pub fn tap_opens(&self) -> bool {
        !self.stopped
    }

    /// Nothing moving: no ease, no coast, no finger on a drag.
    pub fn still(&self) -> bool {
        !self.v_drag && self.offset == self.target as f32 && self.scrolls.iter().all(|s| s.vx == 0.0)
    }

    /// Advance the shelf ease and any coast by `dt` s; true while something still moves.
    pub fn step(&mut self, dt: f32, m: &Metrics) -> bool {
        let dt = dt.clamp(0.0, MAX_STEP_S);
        let mut moving = false;
        if !self.v_drag && self.offset != self.target as f32 {
            let t = self.target as f32;
            self.offset += (t - self.offset) * (1.0 - (-dt / SHELF_TAU).exp());
            if (self.offset - t).abs() < SHELF_SNAP {
                self.offset = t;
            }
            moving |= self.offset != t;
        }
        for s in 0..self.scrolls.len() {
            let min = self.min(s, m);
            moving |= self.scrolls[s].step(dt, min);
        }
        moving
    }

    /// The rows on screen: (shelf, top of its row), each shelf one screen below the last.
    pub fn rows(&self, m: &Metrics) -> Vec<(usize, f32)> {
        (0..self.counts.len()).map(|s| (s, (s as f32 - self.offset) * m.h)).filter(|(_, top)| *top > -m.h && *top < m.h).collect()
    }

    /// The shelf in view, once each time it changes (the switcher; stage 2 closes an open album).
    pub fn take_shelf_change(&mut self) -> Option<usize> {
        if self.counts.is_empty() {
            return None;
        }
        let cur = self.current();
        (self.reported != Some(cur)).then(|| {
            self.reported = Some(cur);
            cur
        })
    }

    /// Ease the hover toward the pointer at `x` (None: not over the wall) by `dt` s; true while it
    /// still moves. `is_bookend(shelf, index)`: furniture neither lifts nor pushes.
    pub fn hover(&mut self, x: Option<f32>, dt: f32, m: &Metrics, is_bookend: &dyn Fn(usize, usize) -> bool) -> bool {
        let dt = dt.clamp(0.0, MAX_STEP_S);
        let ease = 1.0 - (-dt / HOVER_TAU).exp();
        let cur = self.current();
        let settled = (self.offset - cur as f32).abs() < SETTLED && !self.v_drag;
        let mut hovered: Option<usize> = None;
        if let (Some(px), true, false) = (x, settled, self.counts.is_empty()) {
            let sx = self.scrolls[cur].x;
            if px >= 0.0 && px - sx <= self.count(cur) as f32 * m.pitch {
                let under = ((px - sx) / m.pitch).floor().max(0.0) as usize;
                if under < self.count(cur) && !is_bookend(cur, under) {
                    hovered = Some(under);
                }
            }
        }
        let push = m.spine_h * SPREAD;
        let mut targets: HashMap<(usize, usize), (f32, f32)> = self.hover.keys().map(|k| (*k, (0.0, 0.0))).collect();
        if let Some(hv) = hovered {
            let lo = (hv as i64 - PUSH_REACH).max(0) as usize;
            let hi = (hv as i64 + PUSH_REACH).min(self.count(cur) as i64 - 1).max(0) as usize;
            for i in lo..=hi {
                let d = i as f32 - hv as f32;
                let amt = if i == hv { 1.0 } else { 0.0 };
                targets.insert((cur, i), (amt, if i == hv { 0.0 } else { push * d * (-(d * d) / 2.0).exp() }));
            }
        }
        let mut moving = false;
        for (k, (ta, tdx)) in targets {
            let (a, dx) = self.hover.get(&k).copied().unwrap_or((0.0, 0.0));
            let mut a = a + (ta - a) * ease;
            let mut dx = dx + (tdx - dx) * ease;
            if (a - ta).abs() < 1e-3 {
                a = ta;
            }
            if (dx - tdx).abs() < 1e-2 {
                dx = tdx;
            }
            moving |= a != ta || dx != tdx;
            if a == 0.0 && dx == 0.0 {
                self.hover.remove(&k);
            } else {
                self.hover.insert(k, (a, dx));
            }
        }
        moving
    }

    /// How spine `index` of `shelf` is lifted and pushed by the hover this frame.
    pub fn lift(&self, shelf: usize, index: usize, m: &Metrics) -> Lift {
        let (a, dx) = self.hover.get(&(shelf, index)).copied().unwrap_or((0.0, 0.0));
        Lift { scale: 1.0 + AMP * a, lift_px: m.spine_h * RISE * a, push_px: dx }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;

    fn edge() -> Metrics {
        metrics(2560.0, 720.0, 1.0, "auto")
    }

    fn settle(w: &mut Wall, m: &Metrics) {
        for _ in 0..600 {
            w.step(1.0 / 60.0, m);
        }
    }

    fn swipe(w: &mut Wall, m: &Metrics, dy: f32) {
        w.on(Gesture::Press { x: 500.0, y: 300.0 }, m);
        w.on(Gesture::DragV { dy }, m);
        w.on(Gesture::EndV { dy, vy: 0.0 }, m);
    }

    #[test]
    fn a_swipe_of_60px_moves_one_shelf_and_less_snaps_back() {
        let m = edge();
        let mut w = Wall::new(&[10, 10, 10]);
        swipe(&mut w, &m, -59.0);
        assert_eq!(w.target(), 0);
        settle(&mut w, &m);
        assert_eq!(w.offset, 0.0);
        swipe(&mut w, &m, -60.0);
        assert_eq!(w.target(), 1);
        settle(&mut w, &m);
        assert_eq!((w.offset, w.current()), (1.0, 1));
        swipe(&mut w, &m, 80.0);
        assert_eq!(w.target(), 0, "down goes back");
        settle(&mut w, &m);
        swipe(&mut w, &m, 300.0);
        assert_eq!(w.target(), 0, "held at the first shelf");
    }

    #[test]
    fn a_long_drag_moves_one_shelf_from_where_it_started() {
        let m = edge();
        let mut w = Wall::new(&[10, 10, 10, 10]);
        swipe(&mut w, &m, -700.0);
        assert_eq!(w.target(), 1, "one shelf per swipe");
    }

    #[test]
    fn a_vertical_drag_follows_the_finger_and_holds_the_ease() {
        let m = edge();
        let mut w = Wall::new(&[10, 10]);
        w.on(Gesture::Press { x: 0.0, y: 0.0 }, &m);
        w.on(Gesture::DragV { dy: -360.0 }, &m);
        assert_eq!(w.offset, 0.5);
        assert!(!w.step(0.1, &m), "no ease while the finger holds it");
        assert_eq!(w.offset, 0.5);
        w.on(Gesture::DragV { dy: -2000.0 }, &m);
        assert_eq!(w.offset, 1.0, "clamped to the last shelf");
    }

    #[test]
    fn the_shelf_eases_there_in_about_half_a_second() {
        let m = edge();
        let mut w = Wall::new(&[10, 10]);
        w.key_down();
        let mut t = 0.0;
        while t < 0.5 - 1e-6 {
            assert!(w.step(1.0 / 60.0, &m));
            t += 1.0 / 60.0;
        }
        assert!((w.offset - 1.0).abs() < 0.03, "{}", w.offset);
        settle(&mut w, &m);
        assert_eq!(w.offset, 1.0);
        assert!(!w.step(1.0 / 60.0, &m), "still once there");
    }

    #[test]
    fn each_shelf_keeps_its_own_scroll() {
        let m = edge();
        let mut w = Wall::new(&[1000, 5, 300, 40]);
        w.on(Gesture::Press { x: 900.0, y: 300.0 }, &m);
        w.on(Gesture::DragH { dx: -5000.0 }, &m);
        w.on(Gesture::EndH { vx: 0.0 }, &m);
        let albums = w.scroll(0).x;
        assert_eq!(albums, -5000.0);
        swipe(&mut w, &m, -100.0);
        settle(&mut w, &m);
        swipe(&mut w, &m, -100.0);
        settle(&mut w, &m);
        assert_eq!(w.current(), 2);
        w.on(Gesture::Press { x: 900.0, y: 300.0 }, &m);
        w.on(Gesture::DragH { dx: -700.0 }, &m);
        assert_eq!(w.scroll(2).x, -700.0);
        swipe(&mut w, &m, 100.0);
        settle(&mut w, &m);
        swipe(&mut w, &m, 100.0);
        settle(&mut w, &m);
        assert_eq!((w.current(), w.scroll(0).x, w.scroll(2).x, w.scroll(1).x), (0, albums, -700.0, 0.0));
    }

    #[test]
    fn a_shelf_of_nothing_is_still_a_shelf() {
        let m = edge();
        let mut w = Wall::new(&[10, 0, 5]);
        swipe(&mut w, &m, -100.0);
        settle(&mut w, &m);
        assert_eq!(w.current(), 1);
        assert!(w.rows(&m).contains(&(1, 0.0)));
        w.on(Gesture::Press { x: 900.0, y: 300.0 }, &m);
        w.on(Gesture::DragH { dx: -300.0 }, &m);
        assert_eq!(w.scroll(1).x, 0.0);
        assert!(!w.hover(Some(10.0), 0.016, &m, &|_, _| false));
        swipe(&mut w, &m, -100.0);
        assert_eq!(w.target(), 2, "and the wall goes on past it");
    }

    #[test]
    fn no_shelves_at_all_is_quiet() {
        let m = edge();
        let mut w = Wall::new(&[]);
        swipe(&mut w, &m, -100.0);
        w.key_down();
        w.wheel(0.0, -40.0, &m);
        assert!(!w.step(0.016, &m));
        assert!(!w.hover(Some(10.0), 0.016, &m, &|_, _| false));
        assert!(w.rows(&m).is_empty());
        assert_eq!(w.take_shelf_change(), None);
    }

    #[test]
    fn jump_to_puts_the_spine_at_the_left_edge() {
        let m = edge();
        let mut w = Wall::new(&[1000, 10]);
        w.key_down();
        settle(&mut w, &m);
        w.jump_to(0, 100, &m);
        assert_eq!(w.target(), 0);
        assert_eq!(w.scroll(0).x, -100.0 * m.pitch);
        w.jump_to(0, 999, &m);
        assert_eq!(w.scroll(0).x, min_scroll(&m, 1000), "held to the end");
        w.jump_to(0, 0, &m);
        assert_eq!(w.scroll(0).x, 0.0);
    }

    #[test]
    fn rows_in_view_while_between_shelves() {
        let m = edge();
        let mut w = Wall::new(&[10, 10, 10]);
        assert_eq!(w.rows(&m), vec![(0, 0.0)]);
        w.on(Gesture::Press { x: 0.0, y: 0.0 }, &m);
        w.on(Gesture::DragV { dy: -360.0 }, &m);
        assert_eq!(w.rows(&m), vec![(0, -360.0), (1, 360.0)]);
    }

    #[test]
    fn the_shelf_change_is_reported_once() {
        let m = edge();
        let mut w = Wall::new(&[10, 10]);
        assert_eq!(w.take_shelf_change(), Some(0));
        assert_eq!(w.take_shelf_change(), None);
        w.key_down();
        settle(&mut w, &m);
        assert_eq!(w.take_shelf_change(), Some(1));
        assert_eq!(w.take_shelf_change(), None);
    }

    #[test]
    fn a_refresh_keeps_each_shelf_where_it_was() {
        let m = edge();
        let mut w = Wall::new(&[1000, 10, 10]);
        w.jump_to(0, 50, &m);
        w.key_down();
        w.key_down();
        settle(&mut w, &m);
        w.set_counts(&[1001, 10, 10, 4]);
        assert_eq!((w.current(), w.scroll(0).x), (2, -50.0 * m.pitch));
        w.set_counts(&[1001]);
        assert_eq!(w.current(), 0, "the shelf it was on has gone");
    }

    fn hover_for(w: &mut Wall, m: &Metrics, x: f32, secs: f32, bookend: &dyn Fn(usize, usize) -> bool) {
        let mut t = 0.0;
        while t < secs {
            w.hover(Some(x), 1.0 / 60.0, m, bookend);
            t += 1.0 / 60.0;
        }
    }

    #[test]
    fn the_spine_under_a_still_finger_lifts_and_its_neighbours_part() {
        let m = edge();
        let mut w = Wall::new(&[40]);
        hover_for(&mut w, &m, 5.0 * m.pitch + m.pitch / 2.0, 2.0, &|_, _| false);
        let push = m.spine_h * 0.013;
        let l = w.lift(0, 5, &m);
        assert!((l.scale - 1.013).abs() < 1e-4 && (l.lift_px - push).abs() < 1e-3 && l.push_px == 0.0, "{l:?}");
        let near = push * (-0.5f32).exp();
        assert!((w.lift(0, 6, &m).push_px - near).abs() < 0.01);
        assert!((w.lift(0, 4, &m).push_px + near).abs() < 0.01);
        assert!((w.lift(0, 7, &m).push_px - push * 2.0 * (-2.0f32).exp()).abs() < 0.01);
        assert_eq!(w.lift(0, 6, &m).scale, 1.0, "only the one under the finger lifts");
        assert!(!w.hover(Some(5.0 * m.pitch + 30.0), 1.0 / 60.0, &m, &|_, _| false), "still once there");
    }

    #[test]
    fn the_hover_eases_in_and_lets_go() {
        let m = edge();
        let mut w = Wall::new(&[40]);
        assert!(w.hover(Some(m.pitch * 2.5), 1.0 / 60.0, &m, &|_, _| false));
        let first = w.lift(0, 2, &m).scale - 1.0;
        assert!(first > 0.0 && first < 0.013 * 0.3, "eases in over ~90 ms: {first}");
        hover_for(&mut w, &m, m.pitch * 2.5, 1.0, &|_, _| false);
        let mut t = 0.0;
        while w.hover(None, 1.0 / 60.0, &m, &|_, _| false) {
            t += 1.0 / 60.0;
            assert!(t < 2.0);
        }
        assert_eq!(w.lift(0, 2, &m), Lift { scale: 1.0, lift_px: 0.0, push_px: 0.0 });
        assert!(w.hover.is_empty(), "nothing kept for spines at rest");
    }

    #[test]
    fn no_lift_while_moving_between_shelves() {
        let m = edge();
        let mut w = Wall::new(&[40, 40]);
        w.on(Gesture::Press { x: 0.0, y: 0.0 }, &m);
        w.on(Gesture::DragV { dy: -30.0 }, &m);
        hover_for(&mut w, &m, m.pitch * 2.5, 0.5, &|_, _| false);
        assert_eq!(w.lift(0, 2, &m).scale, 1.0, "mid vertical drag");
        w.on(Gesture::EndV { dy: -100.0, vy: 0.0 }, &m);
        w.step(0.05, &m);
        assert!(w.offset > 0.08 && w.offset < 0.92);
        hover_for(&mut w, &m, m.pitch * 2.5, 0.016, &|_, _| false);
        assert_eq!(w.lift(0, 2, &m).scale, 1.0, "between shelves");
        assert_eq!(w.lift(1, 2, &m).scale, 1.0);
    }

    #[test]
    fn bookends_never_lift() {
        let m = edge();
        let mut w = Wall::new(&[40]);
        hover_for(&mut w, &m, 5.0 * m.pitch + 1.0, 1.0, &|_, i| i == 5);
        for i in 0..12 {
            assert_eq!(w.lift(0, i, &m), Lift { scale: 1.0, lift_px: 0.0, push_px: 0.0 }, "{i}");
        }
        // next to a hovered spine a bookend still steps aside
        hover_for(&mut w, &m, 6.0 * m.pitch + 1.0, 1.0, &|_, i| i == 5);
        assert!(w.lift(0, 5, &m).push_px < -1.0);
        assert_eq!(w.lift(0, 5, &m).scale, 1.0);
    }

    #[test]
    fn past_the_last_spine_or_off_the_wall_nothing_lifts() {
        let m = edge();
        let mut w = Wall::new(&[3]);
        hover_for(&mut w, &m, 10.0 * m.pitch, 0.5, &|_, _| false);
        assert!(w.hover.is_empty());
        hover_for(&mut w, &m, -5.0, 0.5, &|_, _| false);
        assert!(w.hover.is_empty());
    }

    #[test]
    fn the_hover_follows_the_shelf_scroll() {
        let m = edge();
        let mut w = Wall::new(&[100]);
        w.jump_to(0, 10, &m);
        hover_for(&mut w, &m, m.pitch / 2.0, 1.0, &|_, _| false);
        assert!(w.lift(0, 10, &m).scale > 1.01);
    }

    #[test]
    fn arrow_keys_move_one_shelf() {
        let mut w = Wall::new(&[1, 1, 1]);
        w.key_down();
        w.key_down();
        assert_eq!(w.target(), 2);
        w.key_down();
        assert_eq!(w.target(), 2);
        w.key_up();
        assert_eq!(w.target(), 1);
        w.key_up();
        w.key_up();
        assert_eq!(w.target(), 0);
    }

    #[test]
    fn a_flick_coasts_on_its_own_shelf() {
        let m = edge();
        let mut w = Wall::new(&[1000, 1000]);
        w.on(Gesture::Press { x: 900.0, y: 300.0 }, &m);
        w.on(Gesture::DragH { dx: -100.0 }, &m);
        w.on(Gesture::EndH { vx: -2000.0 }, &m);
        assert!(w.step(1.0 / 60.0, &m));
        assert!(w.scroll(0).x < -100.0);
        assert_eq!(w.scroll(1).x, 0.0);
        w.on(Gesture::Press { x: 900.0, y: 300.0 }, &m);
        assert_eq!(w.scroll(0).vx, 0.0, "a finger down stops it");
    }

    #[test]
    fn a_refresh_leaves_a_held_over_scroll_alone_unless_the_shelf_changed() {
        // final review: after the last album closed, its held over-scroll snapped back on the
        // next shelf refresh (every refresh clamped every shelf)
        let m = edge();
        let mut w = Wall::new(&[100, 100]);
        w.clamp_scrolls(&m);
        let past = min_scroll(&m, 100) - 300.0;
        w.set_scroll(0, past);
        w.set_counts(&[100, 100]);
        w.clamp_scrolls(&m);
        assert_eq!(w.scroll(0).x, past, "the same shelf: held");
        w.set_counts(&[60, 100]);
        w.clamp_scrolls(&m);
        assert_eq!(w.scroll(0).x, min_scroll(&m, 60), "fewer spines: brought in");
    }

    #[test]
    fn a_tap_that_stops_the_wall_opens_nothing() {
        // final review: the tap that stopped a coast opened the spine sliding under it, and one
        // during the shelf-to-shelf ease opened a spine on the row going away
        let m = edge();
        let mut w = Wall::new(&[1000, 1000]);
        w.on(Gesture::Press { x: 900.0, y: 300.0 }, &m);
        assert!(w.tap_opens(), "a still wall: the tap opens");
        w.on(Gesture::DragH { dx: -100.0 }, &m);
        w.on(Gesture::EndH { vx: -2000.0 }, &m);
        w.step(1.0 / 60.0, &m);
        w.on(Gesture::Press { x: 900.0, y: 300.0 }, &m);
        assert!(!w.tap_opens(), "it stopped a coast");
        w.on(Gesture::Tap { x: 900.0, y: 300.0 }, &m);
        w.key_down();
        w.step(1.0 / 60.0, &m);
        w.on(Gesture::Press { x: 900.0, y: 300.0 }, &m);
        assert!(!w.tap_opens(), "the shelves are still easing");
        settle(&mut w, &m);
        w.on(Gesture::Press { x: 900.0, y: 300.0 }, &m);
        assert!(w.tap_opens());
    }

    #[test]
    fn the_wheel_scrolls_the_shelf_in_view() {
        let m = edge();
        let mut w = Wall::new(&[1000, 1000]);
        w.key_down();
        settle(&mut w, &m);
        w.wheel(0.0, -120.0, &m);
        assert_eq!((w.scroll(0).x, w.scroll(1).x), (0.0, -120.0));
    }

    #[test]
    fn a_cancelled_vertical_drag_lets_the_wall_settle() {
        let m = edge();
        let mut w = Wall::new(&[10, 10]);
        w.on(Gesture::Press { x: 0.0, y: 0.0 }, &m);
        w.on(Gesture::DragV { dy: -290.0 }, &m);
        w.cancel();
        settle(&mut w, &m);
        assert_eq!(w.offset, 0.0, "back to the nearest shelf");
        assert!(w.still());
        // a new finger after a lost lift starts afresh too
        w.on(Gesture::Press { x: 0.0, y: 0.0 }, &m);
        w.on(Gesture::DragV { dy: -500.0 }, &m);
        w.on(Gesture::Press { x: 0.0, y: 0.0 }, &m);
        settle(&mut w, &m);
        assert!(w.still(), "{}", w.offset);
    }
}
