//! Fingers and the mouse, turned into the wall's gestures.
//!
//! One pointer owns a gesture from down to up. It is a tap until it moves more than 6 px, then it
//! locks to whichever axis it moved along (the current wall's rule, shelfController.ts). The
//! Corsair Edge's touch controller is a mouse too, so a mouse just after a touch is dropped.

use std::collections::VecDeque;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Touch,
    Mouse,
}

/// One pointer reading: logical px, and `t` in seconds on any steady clock.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pointer {
    pub source: Source,
    pub id: u64,
    pub x: f32,
    pub y: f32,
    pub t: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Down,
    Move,
    Up,
    Cancel,
}

/// How long after a touch the mouse is not believed (the Edge's controller reports both).
const MOUSE_AFTER_TOUCH_S: f64 = 0.8;
/// A pointer silent this long has lost its lift (a flaky controller, a test run killed mid-touch):
/// a new finger takes over rather than being locked out.
pub const STALE_POINTER_S: f64 = 1.5;

/// Drops the mouse while a finger is down and for a moment after one.
#[derive(Debug, Default)]
pub struct Filter {
    fingers: usize,
    last_touch: Option<f64>,
    /// A mouse press that was let through: its release always is too.
    mouse_down: bool,
}

impl Filter {
    pub fn new() -> Filter {
        Filter::default()
    }
    pub fn reset(&mut self) {
        *self = Filter::default();
    }
    /// Whether a mouse moving with no button down hovers at `t`: not while a finger is down, nor
    /// just after one (the panel's touch controller moves the mouse too).
    pub fn hover_ok(&self, t: f64) -> bool {
        let stale = self.last_touch.is_some_and(|l| t - l > STALE_POINTER_S);
        (self.fingers == 0 || stale) && self.last_touch.is_none_or(|l| t - l >= MOUSE_AFTER_TOUCH_S)
    }

    pub fn accept(&mut self, phase: Phase, p: &Pointer) -> bool {
        match p.source {
            Source::Touch => {
                match phase {
                    Phase::Down => {
                        if self.last_touch.is_some_and(|t| p.t - t > STALE_POINTER_S) {
                            self.fingers = 0;
                        }
                        self.fingers += 1
                    }
                    Phase::Up | Phase::Cancel => self.fingers = self.fingers.saturating_sub(1),
                    Phase::Move => {}
                }
                self.last_touch = Some(p.t);
                true
            }
            Source::Mouse => {
                let ok = match phase {
                    Phase::Up | Phase::Cancel if self.mouse_down => true,
                    // A finger whose lift never came stops counting once it has been silent a while.
                    _ => {
                        let stale = self.last_touch.is_some_and(|t| p.t - t > STALE_POINTER_S);
                        (self.fingers == 0 || stale) && self.last_touch.map_or(true, |t| p.t - t >= MOUSE_AFTER_TOUCH_S)
                    }
                };
                if ok {
                    match phase {
                        Phase::Down => self.mouse_down = true,
                        Phase::Up | Phase::Cancel => self.mouse_down = false,
                        Phase::Move => {}
                    }
                }
                ok
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Gesture {
    /// The finger that now owns the gesture went down (it stops a coast; a drag is measured from here).
    Press { x: f32, y: f32 },
    Tap { x: f32, y: f32 },
    /// A sideways drag: how far from where the finger went down.
    DragH { dx: f32 },
    DragV { dy: f32 },
    /// The sideways drag ended; `vx` is the flick speed in px/s (0 if the finger had stopped).
    EndH { vx: f32 },
    /// The vertical drag ended: how far it went, and its flick speed in px/s (0 if it had stopped).
    EndV { dy: f32, vy: f32 },
}

/// Past this the pointer is a drag, locked to the axis it moved along.
pub(crate) const AXIS_LOCK_PX: f32 = 6.0;
/// The flick speed is measured over this much of the latest movement...
const FLICK_WINDOW_S: f64 = 0.08;
/// ...and is nothing if the finger was still for this long before lifting.
const FLICK_STALE_S: f64 = 0.06;
/// Movement timed over less than this says nothing about speed (events caught up in a burst).
const FLICK_MIN_SPAN_S: f64 = 0.005;
/// No flick is faster than this.
const FLICK_MAX: f32 = 8000.0;

/// The speed over the latest samples along one axis, px/s: nothing if the finger had stopped
/// before lifting, or the samples came too close together to tell.
fn flick(samples: &VecDeque<(f64, f32, f32)>, up_t: f64, along: impl Fn(&(f64, f32, f32)) -> f32) -> f32 {
    let (Some(a), Some(b)) = (samples.front(), samples.back()) else { return 0.0 };
    if up_t - b.0 > FLICK_STALE_S || b.0 - a.0 < FLICK_MIN_SPAN_S {
        return 0.0;
    }
    (((along(b) - along(a)) as f64 / (b.0 - a.0)) as f32).clamp(-FLICK_MAX, FLICK_MAX)
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Axis {
    None,
    H,
    V,
}

#[derive(Debug)]
struct Down {
    id: u64,
    source: Source,
    x0: f32,
    y0: f32,
    axis: Axis,
    /// Recent (time, x, y): the flick's speed is measured over them.
    samples: VecDeque<(f64, f32, f32)>,
    /// When this pointer was last heard from.
    last_t: f64,
}

#[derive(Debug, Default)]
pub struct Recognizer {
    down: Option<Down>,
}

impl Recognizer {
    pub fn new() -> Recognizer {
        Recognizer::default()
    }
    pub fn reset(&mut self) {
        self.down = None;
    }
    pub fn on(&mut self, phase: Phase, p: &Pointer) -> Option<Gesture> {
        if phase == Phase::Down {
            // A finger takes over from a mouse press the Edge reported a moment before it.
            let free = match &self.down {
                None => true,
                Some(d) => (d.source == Source::Mouse && p.source == Source::Touch) || p.t - d.last_t > STALE_POINTER_S,
            };
            if !free {
                return None;
            }
            self.down = Some(Down { id: p.id, source: p.source, x0: p.x, y0: p.y, axis: Axis::None, samples: VecDeque::from([(p.t, p.x, p.y)]), last_t: p.t });
            return Some(Gesture::Press { x: p.x, y: p.y });
        }
        let d = self.down.as_mut()?;
        if d.id != p.id || d.source != p.source {
            return None;
        }
        d.last_t = p.t;
        let (dx, dy) = (p.x - d.x0, p.y - d.y0);
        match phase {
            Phase::Move => {
                if d.axis == Axis::None && (dx.abs() > AXIS_LOCK_PX || dy.abs() > AXIS_LOCK_PX) {
                    d.axis = if dx.abs() > dy.abs() { Axis::H } else { Axis::V };
                }
                d.samples.push_back((p.t, p.x, p.y));
                while d.samples.len() > 2 && p.t - d.samples[0].0 > FLICK_WINDOW_S {
                    d.samples.pop_front();
                }
                match d.axis {
                    Axis::H => Some(Gesture::DragH { dx }),
                    Axis::V => Some(Gesture::DragV { dy }),
                    Axis::None => None,
                }
            }
            Phase::Up => {
                let d = self.down.take()?;
                match d.axis {
                    Axis::None => Some(Gesture::Tap { x: d.x0, y: d.y0 }),
                    Axis::V => Some(Gesture::EndV { dy, vy: flick(&d.samples, p.t, |s| s.2) }),
                    Axis::H => Some(Gesture::EndH { vx: flick(&d.samples, p.t, |s| s.1) }),
                }
            }
            Phase::Cancel => {
                self.down = None;
                None
            }
            Phase::Down => unreachable!(),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn hover_after_a_touch_is_ignored() {
        // the panel's touch controller also moves the mouse: that is no hover
        let mut f = Filter::new();
        assert!(f.hover_ok(0.0));
        f.accept(Phase::Down, &Pointer { source: Source::Touch, id: 1, x: 5.0, y: 5.0, t: 1.0 });
        assert!(!f.hover_ok(1.0 + MOUSE_AFTER_TOUCH_S + 0.1), "a finger still down");
        f.accept(Phase::Up, &Pointer { source: Source::Touch, id: 1, x: 5.0, y: 5.0, t: 1.1 });
        assert!(!f.hover_ok(1.2));
        assert!(f.hover_ok(1.1 + MOUSE_AFTER_TOUCH_S + 0.01));
    }

    use super::*;

    fn p(source: Source, id: u64, x: f32, y: f32, t: f64) -> Pointer {
        Pointer { source, id, x, y, t }
    }
    fn touch(x: f32, y: f32, t: f64) -> Pointer {
        p(Source::Touch, 1, x, y, t)
    }

    #[test]
    fn small_wobble_is_a_tap() {
        let mut r = Recognizer::default();
        assert_eq!(r.on(Phase::Down, &touch(100.0, 100.0, 0.0)), Some(Gesture::Press { x: 100.0, y: 100.0 }));
        assert_eq!(r.on(Phase::Move, &touch(104.0, 103.0, 0.05)), None);
        assert_eq!(r.on(Phase::Up, &touch(104.0, 103.0, 0.1)), Some(Gesture::Tap { x: 100.0, y: 100.0 }));
    }

    #[test]
    fn sideways_past_6px_locks_horizontal() {
        let mut r = Recognizer::default();
        r.on(Phase::Down, &touch(100.0, 100.0, 0.0));
        assert_eq!(r.on(Phase::Move, &touch(107.0, 101.0, 0.01)), Some(Gesture::DragH { dx: 7.0 }));
        // once locked, a vertical wander is still a sideways drag
        assert_eq!(r.on(Phase::Move, &touch(110.0, 150.0, 0.02)), Some(Gesture::DragH { dx: 10.0 }));
    }

    #[test]
    fn up_and_down_past_6px_locks_vertical() {
        let mut r = Recognizer::default();
        r.on(Phase::Down, &touch(100.0, 100.0, 0.0));
        assert_eq!(r.on(Phase::Move, &touch(101.0, 93.0, 0.01)), Some(Gesture::DragV { dy: -7.0 }));
        assert_eq!(r.on(Phase::Up, &touch(101.0, 40.0, 0.2)), Some(Gesture::EndV { dy: -60.0, vy: 0.0 }), "still for 0.19 s: no flick");
    }

    #[test]
    fn a_vertical_flick_reports_its_speed() {
        // a track list coasts after a flick, as the shelf does
        let mut r = Recognizer::default();
        r.on(Phase::Down, &touch(100.0, 500.0, 0.0));
        let mut y = 500.0;
        for i in 1..=10 {
            y -= 15.0;
            r.on(Phase::Move, &touch(100.0, y, i as f64 * 0.01));
        }
        match r.on(Phase::Up, &touch(100.0, y, 0.1)) {
            Some(Gesture::EndV { dy, vy }) => {
                assert_eq!(dy, -150.0);
                assert!((vy + 1500.0).abs() < 50.0, "vy {vy}");
            }
            g => panic!("{g:?}"),
        }
    }

    #[test]
    fn a_flick_reports_its_speed() {
        let mut r = Recognizer::default();
        r.on(Phase::Down, &touch(500.0, 100.0, 0.0));
        let mut x = 500.0;
        for i in 1..=10 {
            x -= 20.0;
            r.on(Phase::Move, &touch(x, 100.0, i as f64 * 0.01));
        }
        match r.on(Phase::Up, &touch(x, 100.0, 0.1)) {
            Some(Gesture::EndH { vx }) => assert!((vx + 2000.0).abs() < 50.0, "vx {vx}"),
            g => panic!("{g:?}"),
        }
    }

    #[test]
    fn stopping_before_lifting_does_not_coast() {
        let mut r = Recognizer::default();
        r.on(Phase::Down, &touch(500.0, 100.0, 0.0));
        r.on(Phase::Move, &touch(450.0, 100.0, 0.02));
        r.on(Phase::Move, &touch(400.0, 100.0, 0.04));
        assert_eq!(r.on(Phase::Up, &touch(400.0, 100.0, 0.14)), Some(Gesture::EndH { vx: 0.0 }));
    }

    #[test]
    fn second_finger_is_ignored() {
        let mut r = Recognizer::default();
        r.on(Phase::Down, &touch(100.0, 100.0, 0.0));
        assert_eq!(r.on(Phase::Down, &p(Source::Touch, 2, 300.0, 100.0, 0.01)), None);
        assert_eq!(r.on(Phase::Up, &p(Source::Touch, 2, 300.0, 100.0, 0.02)), None);
        assert_eq!(r.on(Phase::Up, &touch(100.0, 100.0, 0.03)), Some(Gesture::Tap { x: 100.0, y: 100.0 }));
    }

    #[test]
    fn cancel_ends_without_a_tap() {
        let mut r = Recognizer::default();
        r.on(Phase::Down, &touch(100.0, 100.0, 0.0));
        assert_eq!(r.on(Phase::Cancel, &touch(100.0, 100.0, 0.01)), None);
        r.on(Phase::Down, &touch(200.0, 100.0, 0.1));
        assert_eq!(r.on(Phase::Up, &touch(200.0, 100.0, 0.2)), Some(Gesture::Tap { x: 200.0, y: 100.0 }));
    }

    #[test]
    fn mouse_right_after_touch_is_dropped() {
        let mut f = Filter::default();
        assert!(f.accept(Phase::Down, &touch(1.0, 1.0, 0.0)));
        assert!(f.accept(Phase::Up, &touch(1.0, 1.0, 0.1)));
        assert!(!f.accept(Phase::Down, &p(Source::Mouse, 0, 1.0, 1.0, 0.5)));
        assert!(f.accept(Phase::Down, &p(Source::Mouse, 0, 1.0, 1.0, 1.0)));
    }

    #[test]
    fn a_mouse_reported_just_before_the_touch_is_one_tap_and_touch_keeps_working() {
        // The Edge's mouse and touch interfaces are separate devices: either may report first.
        let mut f = Filter::new();
        let mut r = Recognizer::new();
        let mut taps = 0;
        let events = [
            (Phase::Down, p(Source::Mouse, 0, 300.0, 300.0, 10.000)),
            (Phase::Down, touch(300.0, 300.0, 10.002)),
            (Phase::Up, touch(300.0, 300.0, 10.100)),
            (Phase::Up, p(Source::Mouse, 0, 300.0, 300.0, 10.110)),
            (Phase::Down, touch(500.0, 300.0, 13.0)),
            (Phase::Up, touch(500.0, 300.0, 13.1)),
        ];
        for (ph, e) in events {
            if f.accept(ph, &e) {
                if let Some(Gesture::Tap { .. }) = r.on(ph, &e) {
                    taps += 1;
                }
            }
        }
        assert_eq!(taps, 2);
    }

    #[test]
    fn an_accepted_mouse_press_always_gets_its_release() {
        let mut f = Filter::new();
        assert!(f.accept(Phase::Down, &p(Source::Mouse, 0, 1.0, 1.0, 0.0)));
        assert!(f.accept(Phase::Down, &touch(1.0, 1.0, 0.01)));
        assert!(f.accept(Phase::Up, &p(Source::Mouse, 0, 1.0, 1.0, 0.05)));
    }

    #[test]
    fn a_flick_measured_over_too_short_a_time_does_not_count() {
        let mut r = Recognizer::new();
        r.on(Phase::Down, &touch(500.0, 100.0, 0.0));
        r.on(Phase::Move, &touch(490.0, 100.0, 0.0002));
        assert_eq!(r.on(Phase::Up, &touch(490.0, 100.0, 0.0003)), Some(Gesture::EndH { vx: 0.0 }));
    }

    #[test]
    fn a_very_fast_flick_is_capped() {
        let mut r = Recognizer::new();
        r.on(Phase::Down, &touch(2000.0, 100.0, 0.0));
        r.on(Phase::Move, &touch(1000.0, 100.0, 0.01));
        match r.on(Phase::Up, &touch(1000.0, 100.0, 0.01)) {
            Some(Gesture::EndH { vx }) => assert_eq!(vx, -8000.0),
            g => panic!("{g:?}"),
        }
    }

    #[test]
    fn mouse_while_finger_down_is_dropped() {
        let mut f = Filter::default();
        f.accept(Phase::Down, &touch(1.0, 1.0, 0.0));
        assert!(!f.accept(Phase::Move, &p(Source::Mouse, 0, 1.0, 1.0, 1.0)));
    }

    #[test]
    fn a_finger_whose_lift_was_lost_does_not_lock_touch_out() {
        let mut f = Filter::new();
        let mut r = Recognizer::new();
        assert!(f.accept(Phase::Down, &touch(100.0, 100.0, 0.0)));
        r.on(Phase::Down, &touch(100.0, 100.0, 0.0));
        // its Up never comes; two seconds later another finger goes down
        let later = p(Source::Touch, 2, 300.0, 100.0, 2.0);
        assert!(f.accept(Phase::Down, &later));
        assert_eq!(r.on(Phase::Down, &later), Some(Gesture::Press { x: 300.0, y: 100.0 }));
        assert!(f.accept(Phase::Up, &p(Source::Touch, 2, 300.0, 100.0, 2.1)));
        assert_eq!(r.on(Phase::Up, &p(Source::Touch, 2, 300.0, 100.0, 2.1)), Some(Gesture::Tap { x: 300.0, y: 100.0 }));
        // and the mouse is believed again once fingers are gone
        assert!(f.accept(Phase::Down, &p(Source::Mouse, 0, 1.0, 1.0, 3.5)));
    }

    #[test]
    fn reset_forgets_every_pointer() {
        let mut f = Filter::new();
        let mut r = Recognizer::new();
        f.accept(Phase::Down, &touch(1.0, 1.0, 0.0));
        r.on(Phase::Down, &touch(1.0, 1.0, 0.0));
        f.reset();
        r.reset();
        assert!(f.accept(Phase::Down, &p(Source::Mouse, 0, 1.0, 1.0, 0.9)));
        assert!(r.on(Phase::Down, &p(Source::Touch, 5, 9.0, 9.0, 0.9)).is_some());
    }

    #[test]
    fn the_mouse_is_believed_again_once_a_lost_lift_has_gone_stale() {
        let mut f = Filter::new();
        f.accept(Phase::Down, &touch(1.0, 1.0, 0.0)); // its Up never comes
        assert!(!f.accept(Phase::Down, &p(Source::Mouse, 0, 1.0, 1.0, 1.0)));
        assert!(f.accept(Phase::Down, &p(Source::Mouse, 0, 1.0, 1.0, 2.0)));
    }
}
