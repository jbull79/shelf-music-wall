//! Opening a spine (F1.2, F1.4, F1.5, F-38–F-40): one clock turns time into everything that moves
//! — the shelf's scroll, the hinge, the spines parting to the right, the case's two faces, the
//! panels sliding in, the rows appearing — and back again on the close. Pure: the time is given.

use crate::anim::{cubic_bezier, ease_in_out};
use crate::geom::Metrics;
use crate::layout::{ACTIONS_W, PANE_W};
use crate::scroll::spine_cx;

/// The case turns, and the spines part, over this long (`--cover-ms`, OPEN_COVER_MS).
const TURN_MS: f64 = 1300.0;
/// Each panel's slide (`--panel-ms`; bug 4: the list and its parting both take it). The owner's order
/// (2026-10-18): the case turns, then the buttons slide out, then the tracks, the spines moving
/// aside with each; the close is the same backwards.
const PANEL_MS: f64 = 620.0;
const ACTIONS_AT: f64 = TURN_MS;
const PANE_AT: f64 = ACTIONS_AT + PANEL_MS;
/// The rows are laid out as the tracks begin to slide out.
const ROWS_AT: f64 = PANE_AT;
/// The turn starts this long after the tap at the latest, view or no view (VIEW_WAIT_MS).
const VIEW_WAIT_MS: f64 = 1500.0;
/// The whole open, from the tap's turn to the list in (and the close, which plays it backwards).
const OPEN_MS: f64 = PANE_AT + PANEL_MS;
/// The space the parted spines leave either side of the open block, and the block's gaps.
const GAP: f32 = 30.0;
/// A slide stops with the view's right edge this far in from the screen's (OPEN_PAN_MARGIN).
const PAN_MARGIN: f32 = 24.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    /// Tapped; the view's detail and cover are still coming (nothing of the case is drawn yet).
    Waiting,
    Opening,
    Open,
    Closing,
    Closed,
}

/// What the open looks like at one moment.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    pub phase: Phase,
    pub tapped: usize,
    /// The open shelf's scroll, the slide included.
    pub scroll_x: f32,
    /// The tapped spine's right edge: the case turns about it.
    pub hinge: f32,
    /// How far every spine right of the tapped one is pushed.
    pub push_right: f32,
    /// The tapped spine is hidden: the case's spine face has taken its place.
    pub hide_tapped: bool,
    /// The case is out in the tapped spine's place (drawn; the spine not).
    pub case: bool,
    /// The front face: 90° is edge-on, 0° faces the room.
    pub front_deg: f32,
    pub front_alpha: f32,
    /// The case's spine face: 0° faces the room (as the spine on the shelf), −90° edge-on.
    pub spine_deg: f32,
    /// The actions column's and the track pane's (and ✕'s) slide and opacity.
    pub actions: (f32, f32),
    pub pane: (f32, f32),
    /// The ✕'s own slide on the close, on top of the pane's.
    pub close_dx: f32,
    pub rows_shown: bool,
    /// The cover's ▶/⏸ and ☰ show and take taps: an album opened to its cover alone, its turn done,
    /// not yet expanded nor closing (the owner, 2026-10-27).
    pub controls: bool,
    /// ☰ shows on the cover and takes taps: the turn is done and it is not closing, in either mode
    /// -- it brings the buttons and tracks, or folds them back to the cover (the owner, 2026-10-27).
    pub menu: bool,
    /// The open spine has left the shelf.
    pub vanished: bool,
    /// The parting's two progresses (shelfController.ts openP, listP).
    pub open_p: f32,
    pub list_p: f32,
}

impl Pose {
    /// How far spine `index` of the open shelf is pushed: only those right of the tapped one (or,
    /// once it has left the shelf, from its old place on).
    pub fn shift(&self, index: usize) -> f32 {
        if index > self.tapped || (self.vanished && index == self.tapped) { self.push_right } else { 0.0 }
    }
}

/// What happens once the close is done.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Next {
    /// The shelf stays where the open left it (it does not slide back).
    Closed { hold_scroll: f32 },
    /// A tap outside landed on another spine: open it now.
    OpenNext(usize, usize),
}

/// One spine's open, from the tap to the end of its close.
#[derive(Clone, Debug)]
pub struct Open {
    pub shelf: usize,
    pub index: usize,
    m: Metrics,
    instant: bool,
    tapped_ms: f64,
    start_scroll: f32,
    target_scroll: f32,
    /// When the case began to turn: the view was ready, or the wait ran out.
    began: Option<f64>,
    closing: Option<f64>,
    /// How far the open had got when the close began: the close runs back from there.
    close_from: f64,
    pan: f32,
    next: Option<(usize, usize)>,
    finished: bool,
    last: f64,
    /// The open spine has left the shelf (removed while open): nothing is hidden, and the spine
    /// now in its place parts with those after it.
    vanished: bool,
    /// Closed by the search box: the selection is let go at once, so the switcher and the rail
    /// come back while it folds (App.tsx onChange setSelected(null)).
    pub let_go: bool,
    /// Opened to the cover alone (Settings: Cover only): the clock holds at the end of the turn
    /// until `expand`, then today's slides run on from that moment.
    cover_only: bool,
    /// The buttons and tracks moving out (`up`) or back to the cover since `at`, from `from` on
    /// the open's clock; None: as the open began (to the cover, or all the way out).
    panels: Option<Move>,
    /// ☰ asked for the tracks before the turn was done: they come as it ends.
    expand_pending: bool,
}

/// The panels' clock running out or back from a point.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Move {
    from: f64,
    at: f64,
    up: bool,
}

fn clamp01(x: f64) -> f32 {
    x.clamp(0.0, 1.0) as f32
}

impl Open {
    /// Spine `index` of shelf `shelf`, tapped at `now` with the shelf at `scroll_x`. It will slide to
    /// about 11% from the left (not clamped to the shelf's end, as on the web wall).
    pub fn tap(shelf: usize, index: usize, m: &Metrics, scroll_x: f32, now: f64, instant: bool) -> Open {
        let target_centre = (0.11 * m.w).max(90.0) + m.spine_w / 2.0;
        let target_scroll = (scroll_x + target_centre - spine_cx(m, index, scroll_x)).min(0.0);
        Open {
            shelf,
            index,
            m: *m,
            instant,
            tapped_ms: now,
            start_scroll: scroll_x,
            target_scroll,
            began: None,
            closing: None,
            close_from: 0.0,
            pan: 0.0,
            next: None,
            let_go: false,
            finished: false,
            last: now,
            vanished: false,
            cover_only: false,
            panels: None,
            expand_pending: false,
        }
    }

    /// Open to the cover alone: no buttons, no tracks, until `expand` (fixed for this open).
    pub fn with_cover_only(mut self, on: bool) -> Open {
        self.cover_only = on;
        self
    }

    /// ☰ on the cover resting alone: the buttons and the tracks slide out as today's open brings them,
    /// from wherever a fold back had got to. Asked for during a cover-only turn (a song picked in
    /// search), it happens as the turn ends. Anything else ignores it.
    pub fn expand(&mut self, now: f64) {
        if self.closing.is_some() {
            return;
        }
        if self.resting(now) || self.going_back() {
            let el = self.el_at(now);
            self.panels = Some(Move { from: self.out_from(el), at: now, up: true });
        } else if self.cover_only && self.panels.is_none() && !self.turned(now) {
            self.expand_pending = true;
        }
    }

    /// ☰ with the buttons and tracks out (or coming): they fold back to the cover, which rests there
    /// with ▶ and ☰ (the owner, 2026-10-27), in either mode.
    pub fn collapse(&mut self, now: f64) {
        if self.closing.is_some() || !self.turned(now) || self.going_back() {
            return;
        }
        let el = self.el_at(now);
        if el > TURN_MS {
            self.panels = Some(Move { from: self.back_from(el), at: now, up: false });
        }
    }

    /// The turn is done (the case has opened).
    fn turned(&self, now: f64) -> bool {
        self.began.is_some_and(|b| self.instant || now - b >= TURN_MS)
    }

    /// The panels are folding back to the cover.
    fn going_back(&self) -> bool {
        matches!(self.panels, Some(Move { up: false, .. }))
    }

    /// Resting on the cover alone: turned, the panels in, not on their way out.
    fn resting(&self, now: f64) -> bool {
        self.turned(now) && self.el_at(now) <= TURN_MS && !matches!(self.panels, Some(Move { up: true, .. }))
    }

    /// Where on the way out a panel shown as it is now on the way back sits (the eases differ).
    fn out_from(&self, el: f64) -> f64 {
        if !self.going_back() {
            return el;
        }
        let mut el = el;
        for at in [ACTIONS_AT, PANE_AT] {
            let u = (el - at) / PANEL_MS;
            if u > 0.0 && u < 1.0 {
                el = at + slide_out_at(slide_in(u as f32)) as f64 * PANEL_MS;
            }
        }
        el
    }

    /// Where on the way back a panel shown as it is now on the way out sits (as the close does).
    fn back_from(&self, el: f64) -> f64 {
        let mut el = el;
        for at in [ACTIONS_AT, PANE_AT] {
            let u = (el - at) / PANEL_MS;
            if u > 0.0 && u < 1.0 {
                el = at + slide_in_at(slide_out(u as f32)) as f64 * PANEL_MS;
            }
        }
        el
    }

    /// The view has its detail and its cover (or has waited long enough for the cover).
    pub fn ready(&mut self, now: f64) {
        if self.began.is_none() && self.closing.is_none() {
            self.began = Some(now);
        }
    }

    /// The shelf changed under the open (a refresh): the open spine is now at `index`, or gone.
    /// The case stays where it is and the shelf moves under it (review C: it jumped off screen).
    pub fn rebase(&mut self, index: Option<usize>) {
        match index {
            Some(i) => {
                let shift = (self.index as f32 - i as f32) * self.m.pitch;
                self.start_scroll += shift;
                self.target_scroll += shift;
                self.index = i;
            }
            None => self.vanished = true,
        }
    }

    pub fn is_closing(&self) -> bool {
        self.closing.is_some()
    }

    pub fn pan(&self) -> f32 {
        self.pan
    }

    /// Fold it back. A second close is ignored; before the case has begun to turn, at once, and
    /// the shelf stays where it was (it had not moved).
    pub fn close(&mut self, now: f64) {
        if self.closing.is_some() {
            return;
        }
        self.closing = Some(now);
        self.close_from = self.el_at(now);
        // the shelf stays where the turn had got it (it had jumped to where the open was going)
        let turn = ease_in_out(clamp01(self.close_from / TURN_MS));
        self.target_scroll = self.start_scroll + (self.target_scroll - self.start_scroll) * turn;
        if self.began.is_none() {
            self.pan = 0.0;
        }
        // a panel caught mid-slide goes back in on the mirrored ease from where it is, not from
        // where that ease would be at the same moment (it snapped, the spines with it); one already
        // folding back to the cover is on that ease
        for at in [ACTIONS_AT, PANE_AT] {
            if self.going_back() {
                break;
            }
            let u = (self.close_from - at) / PANEL_MS;
            if u > 0.0 && u < 1.0 {
                self.close_from = at + slide_in_at(slide_out(u as f32)) as f64 * PANEL_MS;
            }
        }
        if self.instant || self.began.is_none() {
            self.finished = true;
        }
    }

    /// A tap on the empty area: close, and open the spine under it (if any) once folded. During a
    /// fold a tap on a spine is remembered too, the last one winning (GlShelf.tsx pendingGi).
    /// The screen or the spines changed size: the open's scroll is worked out again for them.
    pub fn set_metrics(&mut self, m: &Metrics) {
        if *m == self.m {
            return;
        }
        let k = m.pitch / self.m.pitch;
        let target_centre = (0.11 * m.w).max(90.0) + m.spine_w / 2.0;
        self.start_scroll *= k;
        self.target_scroll = (target_centre - spine_cx(m, self.index, 0.0)).min(0.0);
        self.pan = 0.0;
        self.m = *m;
    }

    /// The remembered switch's spine as the shelf now has it (a refresh moved or removed it).
    pub fn rebase_next(&mut self, f: impl FnOnce(usize, usize) -> Option<(usize, usize)>) {
        self.next = self.next.and_then(|(s, i)| f(s, i));
    }
    pub fn next(&self) -> Option<(usize, usize)> {
        self.next
    }
    pub fn tap_empty(&mut self, spine: Option<(usize, usize)>, now: f64) {
        // the open's own spine, tapped again while it still shows, is the same pick (review B)
        if spine == Some((self.shelf, self.index)) && !self.vanished && self.closing.is_none() {
            return;
        }
        if spine.is_some() {
            self.next = spine;
        }
        self.close(now);
    }

    /// When the turn starts even if the view has not come (the 1500 ms wait), while waiting: the
    /// loop wakes for it.
    pub fn wake_at(&self) -> Option<f64> {
        (self.began.is_none() && self.closing.is_none()).then_some(self.tapped_ms + VIEW_WAIT_MS)
    }

    /// A sideways slide of `dx`: never right of where it opened, and left only until the view's
    /// right edge (`view_right` at no slide) is `PAN_MARGIN` in from the screen's (F1.5).
    pub fn slide(&mut self, dx: f32, view_right: f32, screen_w: f32) {
        if self.closing.is_some() || self.began.is_none() {
            return;
        }
        let lowest = (screen_w - PAN_MARGIN - view_right).min(0.0);
        self.pan = (self.pan + dx).clamp(lowest, 0.0);
    }

    pub fn done(&self) -> Option<Next> {
        self.finished.then(|| match self.next {
            Some((s, i)) => Next::OpenNext(s, i),
            None => Next::Closed { hold_scroll: self.target_scroll + self.pan },
        })
    }

    /// How far into the open its clock is at `now` (0 before the turn begins), capped at its end.
    fn el_at(&self, now: f64) -> f64 {
        let Some(b) = self.began else { return 0.0 };
        if self.instant {
            return match self.panels {
                Some(m) if !m.up => TURN_MS,
                Some(_) => OPEN_MS,
                None if self.cover_only => TURN_MS,
                None => OPEN_MS,
            };
        }
        let natural = (now - b).clamp(0.0, OPEN_MS);
        match self.panels {
            // as it began: held on the cover, or all the way out
            None if self.cover_only => natural.min(TURN_MS),
            None => natural,
            Some(Move { from, at, up: true }) => (from + (now - at)).clamp(TURN_MS, OPEN_MS),
            Some(Move { from, at, up: false }) => (from - (now - at)).clamp(TURN_MS, OPEN_MS),
        }
    }

    pub fn step(&mut self, now: f64) -> Pose {
        self.last = now;
        if self.began.is_none() && now - self.tapped_ms >= VIEW_WAIT_MS {
            self.began = Some(now); // from this frame, not backdated (review B: it jumped in)
        }
        if let Some(c) = self.closing {
            // the open played backwards from where it had got to (the owner, 2026-10-18); the shelf's
            // scroll stays where the open took it (F1.4)
            let el = if self.instant { 0.0 } else { self.close_from - (now - c) };
            let mut p = self.pose_at(el, true);
            p.scroll_x = self.target_scroll + self.pan;
            p.hinge = self.hinge_at(p.scroll_x);
            if self.finished || el <= 0.0 {
                self.finished = true;
                p.phase = Phase::Closed;
                p.front_alpha = 0.0;
            } else {
                p.phase = Phase::Closing;
            }
            return p;
        }
        if self.began.is_none() {
            let mut p = self.pose_at(0.0, false);
            p.phase = Phase::Waiting;
            return p;
        }
        // an expand asked for during the turn: from the moment the turn ends
        if self.expand_pending && self.resting(now) {
            self.expand_pending = false;
            let b = self.began.unwrap_or(now);
            self.panels = Some(Move { from: TURN_MS, at: if self.instant { now } else { (b + TURN_MS).min(now) }, up: true });
        }
        let el = self.el_at(now);
        let mut p = self.pose_at(el, self.going_back());
        let resting = self.resting(now);
        p.phase = if (el >= OPEN_MS && !self.going_back()) || resting { Phase::Open } else { Phase::Opening };
        p.controls = resting;
        p.menu = self.turned(now);
        p
    }

    fn hinge_at(&self, scroll: f32) -> f32 {
        spine_cx(&self.m, self.index, scroll) + self.m.spine_w / 2.0
    }

    /// The open `el` ms in (0: tapped, not yet turning; OPEN_MS: fully open), the pan included.
    /// `closing`: the slides run their ease mirrored, so they leave quickly as they came in quickly.
    fn pose_at(&self, el: f64, closing: bool) -> Pose {
        let slide = |u: f32| if closing { slide_in(u) } else { slide_out(u) };
        // the spines part and the case folds out of the spine with them, its front's edge on screen
        // going from the hinge to the cover's width as they go from the shelf's spacing to the gap
        // (the owner, 2026-10-18: it had opened over them); then the buttons slide out from behind the
        // case, then the tracks from behind the buttons, the spines moving aside with each
        let turn = ease_in_out(clamp01(el / TURN_MS));
        let act_p = slide(clamp01((el - ACTIONS_AT) / PANEL_MS));
        let list_p = slide(clamp01((el - PANE_AT) / PANEL_MS));
        let natural = self.m.pitch - self.m.spine_w;
        // a cover-only open leaves a spine's width beside the cover, closing to today's gap as the
        // buttons come (the owner, 2026-10-27)
        // once the panels have moved on their own (either mode), the cover rests a spine's width out
        let gap = if self.cover_only || self.panels.is_some() { self.m.spine_w + (GAP - self.m.spine_w) * act_p } else { GAP };
        let case_push = (self.m.spine_h + gap - natural) * turn;
        let front_deg = if turn > 0.0 { crate::cover::front_deg_reaching(self.m.spine_h, self.m.spine_h * turn) } else { None };
        let push_right = (case_push + ACTIONS_W * act_p + PANE_W * list_p).max(0.0);
        let scroll_x = self.start_scroll + (self.target_scroll - self.start_scroll) * turn + self.pan;
        Pose {
            phase: Phase::Opening,
            tapped: self.index,
            scroll_x,
            hinge: self.hinge_at(scroll_x),
            push_right,
            hide_tapped: front_deg.is_some() && !self.vanished,
            case: front_deg.is_some(),
            front_deg: front_deg.unwrap_or(90.0),
            // an album that left the shelf: its case fades as it shuts, over the spine now in its slot
            front_alpha: if self.vanished { turn } else { 1.0 },
            spine_deg: front_deg.unwrap_or(90.0) - 90.0,
            actions: (-ACTIONS_W * (1.0 - act_p), 1.0),
            pane: (-PANE_W * (1.0 - list_p), 1.0),
            close_dx: 0.0,
            rows_shown: el >= ROWS_AT,
            controls: false,
            menu: false,
            vanished: self.vanished,
            open_p: turn,
            list_p,
        }
    }
}

/// A panel's slide out: `cubic-bezier(.22,1,.36,1)`, quick then settling.
fn slide_out(u: f32) -> f32 {
    cubic_bezier(0.22, 1.0, 0.36, 1.0, u)
}

/// A panel's slide back in (`u` running down to 0): the slide out's ease mirrored, so it leaves
/// quickly as it came in quickly.
fn slide_in(u: f32) -> f32 {
    1.0 - slide_out(1.0 - u)
}

/// Where on the slide out a panel `p` of the way out is.
fn slide_out_at(p: f32) -> f32 {
    let (mut lo, mut hi) = (0.0f32, 1.0f32);
    for _ in 0..32 {
        let mid = (lo + hi) / 2.0;
        if slide_out(mid) < p { lo = mid } else { hi = mid }
    }
    (lo + hi) / 2.0
}

/// Where on the slide in a panel `p` of the way out is.
fn slide_in_at(p: f32) -> f32 {
    let (mut lo, mut hi) = (0.0f32, 1.0f32);
    for _ in 0..32 {
        let mid = (lo + hi) / 2.0;
        if slide_in(mid) < p { lo = mid } else { hi = mid }
    }
    (lo + hi) / 2.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::anim::cubic_bezier;
    use crate::geom::metrics;
    use crate::scroll::{min_scroll, spine_cx};

    fn m() -> Metrics {
        metrics(2560.0, 720.0, 1.0, "auto")
    }
    fn near(a: f32, b: f32, what: &str) {
        assert!((a - b).abs() < 0.01, "{what}: {a} vs {b}");
    }
    /// Spine 10 of the first shelf, opened at time 0 with its view ready at once.
    fn opened() -> Open {
        let mut o = Open::tap(0, 10, &m(), 0.0, 0.0, false);
        o.ready(0.0);
        o
    }
    /// Fully open, then closed at `c`, `d` ms later.
    fn closed_after(d: f64) -> Pose {
        let mut o = opened();
        o.step(OPEN_MS);
        o.close(OPEN_MS + 100.0);
        o.step(OPEN_MS + 100.0 + d)
    }
    fn out(at: f64, el: f64) -> f32 {
        cubic_bezier(0.22, 1.0, 0.36, 1.0, ((el - at) / PANEL_MS).clamp(0.0, 1.0) as f32)
    }
    /// The right edge of what has slid out (the case, then the buttons, then the tracks).
    fn out_edge(p: &Pose) -> f32 {
        p.hinge + m().spine_h + ACTIONS_W + PANE_W + p.actions.0 + p.pane.0
    }
    fn next_left(p: &Pose) -> f32 {
        let m = m();
        spine_cx(&m, 11, p.scroll_x) - m.spine_w / 2.0 + p.shift(11)
    }

    #[test]
    fn the_turn_waits_for_the_view_but_not_past_1500ms() {
        let mut o = Open::tap(0, 10, &m(), 0.0, 0.0, false);
        assert_eq!(o.step(1499.0).phase, Phase::Waiting);
        let p = o.step(1500.0);
        assert_eq!(p.phase, Phase::Opening);
        near(p.front_deg, 90.0, "the front starts edge-on");
        let mut o = Open::tap(0, 10, &m(), 0.0, 0.0, false);
        o.ready(400.0);
        near(o.step(1050.0).open_p, 0.5, "650 ms into the turn");
    }

    #[test]
    fn halfway_through_the_turn_the_spines_are_half_parted_and_the_front_fills_the_room() {
        let m = m();
        let p = opened().step(650.0);
        near(p.open_p, 0.5, "the spines half parted");
        near(p.push_right, (m.spine_h + GAP - (m.pitch - m.spine_w)) * 0.5, "half the case's room");
        near(crate::cover::front_reach(m.spine_h, p.front_deg), m.spine_h * 0.5, "the front half out");
        near(p.spine_deg, p.front_deg - 90.0, "the case keeps its shape");
        assert!(p.case && p.hide_tapped);
        assert_eq!((p.actions.0, p.list_p), (-ACTIONS_W, 0.0), "nothing slides out yet");
    }

    #[test]
    fn the_artwork_never_covers_the_spines() {
        // The owner, 2026-10-18: "the artwork is opening over the spines before the move, and in the
        // close the artwork covers the spines as it closes"
        // the gap between the front and the next spine widens from the shelf's own to GAP
        let (w, natural) = (m().spine_h, m().pitch - m().spine_w);
        let clear = |p: &Pose, what: String| {
            if p.case {
                let edge = p.hinge + crate::cover::front_reach(w, p.front_deg);
                let gap = natural + (GAP - natural) * p.open_p;
                assert!(edge + gap <= next_left(p) + 0.01, "{what}: the front reaches {edge}, the next spine is at {}", next_left(p));
            }
        };
        let mut shown = 0;
        for i in 0..=(OPEN_MS as usize / 10) {
            let el = i as f64 * 10.0;
            let p = opened().step(el);
            shown += p.case as usize;
            clear(&p, format!("open at {el}"));
            clear(&closed_after(el), format!("close +{el}"));
        }
        assert!(shown > 200, "the case is out for most of the open");
        // a close begun halfway through the turn
        let mut o = opened();
        o.step(650.0);
        o.close(650.0);
        for d in [0.0, 100.0, 300.0, 500.0, 649.0] {
            clear(&o.step(650.0 + d), format!("close from mid-turn +{d}"));
        }
    }

    #[test]
    fn the_artwork_folds_out_of_the_spine_without_appearing() {
        // The owner, 2026-10-18: "on open the artwork just appears before folding out, and same on close"
        let w = m().spine_h;
        let width = |p: &Pose| if p.case { crate::cover::front_reach(w, p.front_deg) } else { 0.0 };
        let open = |el: f64| opened().step(el);
        let close = |el: f64| closed_after(OPEN_MS - el);
        let runs: [(&str, &dyn Fn(f64) -> Pose); 2] = [("open", &open), ("close", &close)];
        for (what, at) in runs {
            let mut last = width(&at(0.0));
            assert_eq!(last, 0.0, "{what}: nothing at the start");
            for i in 1..=(TURN_MS as usize / 2) {
                let el = i as f64 * 2.0;
                let now = width(&at(el));
                assert!((now - last).abs() < 4.0, "{what} at {el} ms: the front went from {last} to {now} px");
                last = now;
            }
            near(last, w, &format!("{what}: all of it at the end of the turn"));
        }
        let p = opened().step(0.0);
        assert!(!p.case && !p.hide_tapped, "before the turn the spine is still a spine");
        assert!(opened().step(20.0).case, "the case is out as soon as the spines start to part");
    }

    /// Opened in cover-only mode (Settings: Cover only), its turn begun at 0.
    fn cover_only() -> Open {
        let mut o = Open::tap(0, 10, &m(), 0.0, 0.0, false).with_cover_only(true);
        o.ready(0.0);
        o
    }

    #[test]
    fn cover_only_holds_on_the_cover() {
        // The owner 2026-10-27: no buttons, no tracks; the spines start a spine's width from the cover
        let m = m();
        let mut o = cover_only();
        for at in [TURN_MS, TURN_MS + 5_000.0, TURN_MS + 60_000.0] {
            let p = o.step(at);
            assert_eq!(p.phase, Phase::Open, "at {at}");
            assert!(p.controls && !p.rows_shown, "at {at}");
            assert_eq!((p.actions.0, p.pane.0), (-ACTIONS_W, -PANE_W), "at {at}");
            near(p.push_right, m.spine_h + m.spine_w - (m.pitch - m.spine_w), "a spine's width from the cover");
        }
    }

    #[test]
    fn cover_only_shows_no_controls_mid_turn() {
        let mut o = cover_only();
        let p = o.step(TURN_MS / 2.0);
        assert_eq!(p.phase, Phase::Opening);
        assert!(!p.controls);
    }

    #[test]
    fn expand_plays_todays_panels_from_then() {
        let mut o = cover_only();
        let mut today = opened();
        let t = TURN_MS + 4_000.0;
        o.step(t);
        o.expand(t);
        let p = o.step(t + PANEL_MS / 2.0);
        let q = today.step(ACTIONS_AT + PANEL_MS / 2.0);
        assert!(!p.controls);
        near(p.actions.0, q.actions.0, "the buttons slide as today's");
        let p = o.step(t + 2.0 * PANEL_MS);
        let q = today.step(OPEN_MS);
        assert_eq!((p.phase, p.rows_shown, p.actions, p.pane), (q.phase, q.rows_shown, q.actions, q.pane));
        near(p.push_right, q.push_right, "the spines where today's open puts them");
    }

    #[test]
    fn closing_from_cover_only_folds_home_smoothly() {
        let mut o = cover_only();
        let t = TURN_MS + 1_000.0;
        let mut last = o.step(t).push_right;
        o.close(t);
        let mut at = t;
        while o.done().is_none() && at < t + 5_000.0 {
            at += 16.0;
            let p = o.step(at);
            assert!((p.push_right - last).abs() < 40.0, "no jump at {at}: {last} -> {}", p.push_right);
            assert!(!p.controls);
            last = p.push_right;
        }
        assert!(o.done().is_some(), "folded");
    }

    #[test]
    fn the_mode_is_fixed_when_tapped() {
        let mut o = opened();
        o.step(TURN_MS + 10.0);
        o.expand(TURN_MS + 10.0);
        let p = o.step(TURN_MS + 20.0);
        assert!(!p.controls);
        let q = opened().step(TURN_MS + 20.0);
        assert_eq!(p.actions, q.actions, "expand does nothing to today's open");
    }

    #[test]
    fn an_expand_asked_for_during_the_turn_happens_as_it_ends() {
        // a song picked in search opens its album with the tracks (review: the found song was hidden)
        let mut o = cover_only();
        o.step(400.0);
        o.expand(400.0);
        let mut today = opened();
        let p = o.step(TURN_MS + PANEL_MS / 2.0);
        let q = today.step(ACTIONS_AT + PANEL_MS / 2.0);
        assert!(!p.controls);
        near(p.actions.0, q.actions.0, "the buttons come as the turn ends, as today's");
        assert!(o.step(OPEN_MS + 20.0).rows_shown);
    }

    #[test]
    fn todays_open_collapses_to_its_cover_and_comes_back() {
        // The owner 2026-10-27: ☰ folds the buttons and tracks back to the cover, in both modes
        let m = m();
        let mut o = opened();
        let full = o.step(OPEN_MS + 100.0);
        assert!(full.menu && !full.controls, "☰ on today's open; no ▶ while the tracks are out");
        o.collapse(OPEN_MS + 100.0);
        let p = o.step(OPEN_MS + 100.0 + 2.0 * PANEL_MS + 10.0);
        assert!(p.controls && p.menu && !p.rows_shown, "resting on the cover");
        assert_eq!((p.actions.0, p.pane.0), (-ACTIONS_W, -PANE_W));
        near(p.push_right, m.spine_h + m.spine_w - (m.pitch - m.spine_w), "a spine's width from the cover");
        let t = OPEN_MS + 100.0 + 3_000.0;
        o.expand(t);
        let q = o.step(t + 2.0 * PANEL_MS + 10.0);
        assert_eq!((q.actions, q.pane, q.rows_shown, q.controls), (full.actions, full.pane, true, false));
        near(q.push_right, full.push_right, "back where today's open puts the spines");
    }

    #[test]
    fn a_collapse_and_an_expand_turn_back_mid_slide_without_a_jump() {
        let mut o = cover_only();
        let t = TURN_MS + 500.0;
        o.step(t);
        o.expand(t);
        let mut last = o.step(t + 300.0);
        o.collapse(t + 300.0);
        let mut at = t + 300.0;
        for _ in 0..20 {
            at += 16.0;
            let p = o.step(at);
            // the mirrored ease leaves fast (as the close does): a frame's move, not a snap of hundreds
            assert!((p.push_right - last.push_right).abs() < 80.0 && (p.actions.0 - last.actions.0).abs() < 80.0, "no jump at {at}");
            last = p;
        }
        o.expand(at);
        for _ in 0..20 {
            at += 16.0;
            let p = o.step(at);
            // the mirrored ease leaves fast (as the close does): a frame's move, not a snap of hundreds
            assert!((p.push_right - last.push_right).abs() < 80.0 && (p.actions.0 - last.actions.0).abs() < 80.0, "no jump at {at}");
            last = p;
        }
    }

    #[test]
    fn the_menu_shows_once_the_turn_is_done_and_not_while_closing() {
        let mut o = opened();
        assert!(!o.step(TURN_MS / 2.0).menu, "mid-turn");
        assert!(o.step(TURN_MS + 10.0).menu, "the turn done, panels sliding");
        o.close(OPEN_MS + 10.0);
        assert!(!o.step(OPEN_MS + 20.0).menu, "closing");
    }

    #[test]
    fn instant_cover_only_is_on_the_cover_at_once_and_expands_at_once() {
        let mut o = Open::tap(0, 10, &m(), 0.0, 0.0, true).with_cover_only(true);
        o.ready(0.0);
        let p = o.step(1.0);
        assert!(p.controls && p.phase == Phase::Open && !p.rows_shown);
        o.expand(2.0);
        let p = o.step(3.0);
        assert!(!p.controls && p.rows_shown && p.phase == Phase::Open);
    }

    #[test]
    fn the_album_opens_then_the_buttons_then_the_tracks() {
        // The owner, 2026-10-18: "the album should open, the buttons slide out and the spines slide to the
        // side; once the buttons have slid out the tracks slide out, as the spines still slide"
        assert_eq!((ACTIONS_AT, PANE_AT, OPEN_MS), (TURN_MS, TURN_MS + PANEL_MS, TURN_MS + 2.0 * PANEL_MS));
        let mut o = opened();
        let p = o.step(TURN_MS - 1.0);
        assert_eq!((p.actions.0, p.pane.0), (-ACTIONS_W, -PANE_W), "the buttons wait for the case");
        let p = o.step(ACTIONS_AT + 310.0);
        near(p.actions.0, -ACTIONS_W * (1.0 - out(ACTIONS_AT, ACTIONS_AT + 310.0)), "the buttons sliding out");
        assert_eq!(p.pane.0, -PANE_W, "the tracks wait for the buttons");
        assert!(!p.rows_shown);
        let p = o.step(PANE_AT + 310.0);
        assert_eq!(p.actions.0, 0.0, "the buttons are out");
        near(p.pane.0, -PANE_W * (1.0 - out(PANE_AT, PANE_AT + 310.0)), "the tracks sliding out");
        assert!(p.rows_shown);
        let p = o.step(OPEN_MS);
        assert_eq!((p.phase, p.actions, p.pane), (Phase::Open, (0.0, 1.0), (0.0, 1.0)));
    }

    #[test]
    fn the_spines_move_with_what_slides_out() {
        // the next spine keeps the same distance right of the buttons, then of the tracks
        let rest = next_left(&opened().step(OPEN_MS)) - out_edge(&opened().step(OPEN_MS));
        near(rest, GAP, "30 px right of the tracks");
        for el in [TURN_MS, TURN_MS + 100.0, TURN_MS + 400.0, PANE_AT, PANE_AT + 150.0, PANE_AT + 500.0, OPEN_MS] {
            let p = opened().step(el);
            near(next_left(&p) - out_edge(&p), rest, &format!("open at {el}"));
        }
        for d in [50.0, 300.0, 700.0, 1000.0, 1200.0] {
            let p = closed_after(d);
            near(next_left(&p) - out_edge(&p), rest, &format!("close +{d}"));
        }
    }

    #[test]
    fn the_spines_clear_the_case_as_it_turns() {
        // during the turn they make room for the cover: right of it by the gap once it is open
        let p = opened().step(TURN_MS);
        near(next_left(&p) - (p.hinge + m().spine_h), GAP, "the case's edge");
        assert!(next_left(&opened().step(650.0)) < p.hinge + m().spine_h, "halfway there at half the turn");
    }

    #[test]
    fn a_close_during_the_turn_holds_the_shelf_where_it_is() {
        // review 2026-10-18: the close jumped the shelf to where the open was going, in one frame
        for (index, at) in [(10, 50.0), (10, 200.0), (10, 650.0), (10, 1000.0), (30, 200.0)] {
            let mut o = Open::tap(0, index, &m(), 0.0, 0.0, false);
            o.ready(0.0);
            let before = o.step(at);
            o.close(at);
            let after = o.step(at);
            near(after.scroll_x, before.scroll_x, &format!("spine {index} closed at {at}: the shelf"));
            near(after.hinge, before.hinge, &format!("spine {index} closed at {at}: the case"));
            near(o.step(at + 300.0).hinge, before.hinge, "it folds back where it is");
            let mut end = 0.0;
            while o.done().is_none() {
                end += 16.0;
                o.step(at + end);
            }
            assert_eq!(o.done(), Some(Next::Closed { hold_scroll: before.scroll_x }), "and the shelf stays there");
        }
    }

    #[test]
    fn a_close_during_a_slide_starts_from_where_the_panel_is() {
        // review 2026-10-18: the mirrored ease snapped a half-out panel (and the spines riding it)
        let mut o = opened();
        o.step(OPEN_MS);
        o.close(OPEN_MS);
        let quickest = o.step(OPEN_MS).push_right - o.step(OPEN_MS + 16.0).push_right;
        for at in [ACTIONS_AT + 155.0, ACTIONS_AT + 400.0, PANE_AT + 50.0, PANE_AT + 310.0] {
            let mut o = opened();
            let before = o.step(at);
            o.close(at);
            let after = o.step(at);
            near(after.actions.0, before.actions.0, &format!("closed at {at}: the buttons"));
            near(after.pane.0, before.pane.0, &format!("closed at {at}: the tracks"));
            near(after.push_right, before.push_right, &format!("closed at {at}: the spines"));
            let next = o.step(at + 16.0);
            let step = after.push_right - next.push_right;
            assert!(step > 0.0 && step <= quickest + 0.5, "closed at {at}: on its way in no faster than a close from open ({step} vs {quickest} px a frame)");
        }
    }

    #[test]
    fn a_case_whose_album_left_the_shelf_fades_as_it_closes() {
        // the spine that slid into its slot is under it as it folds back: the album is gone, so
        // its case goes as it shuts rather than covering that spine
        let mut o = opened();
        o.step(OPEN_MS);
        o.rebase(None);
        o.close(OPEN_MS);
        let p = o.step(OPEN_MS + (OPEN_MS - TURN_MS / 2.0));
        assert!(p.case && p.vanished);
        near(p.front_alpha, p.open_p, "as faded as it is shut");
        let mut o = opened();
        o.step(OPEN_MS);
        o.close(OPEN_MS);
        near(o.step(OPEN_MS + (OPEN_MS - TURN_MS / 2.0)).front_alpha, 1.0, "an album still there does not fade");
    }

    #[test]
    fn a_new_screen_size_mid_open_keeps_the_case_where_the_open_puts_it() {
        // review B: the metrics were frozen at the tap, so a resize or a new spine width put the
        // case beside where the shelf now draws its spine
        let mut o = opened();
        o.step(OPEN_MS);
        let big = metrics(1920.0, 1080.0, 1.0, "auto");
        o.set_metrics(&big);
        let p = o.step(OPEN_MS + 100.0);
        near(p.hinge, (0.11 * big.w).max(90.0) + big.spine_w, "the tapped spine at the open's place, on the new screen");
        near(p.hinge, spine_cx(&big, 10, p.scroll_x) + big.spine_w / 2.0, "and the shelf agrees");
    }

    #[test]
    fn a_late_frame_starts_the_turn_from_its_beginning() {
        // review B: a step that came after the 1500 ms fallback was backdated to it, so the turn
        // jumped part way in
        let mut o = Open::tap(0, 10, &m(), 0.0, 0.0, false);
        o.step(1400.0);
        let p = o.step(1800.0);
        assert_eq!(p.phase, Phase::Opening);
        assert!(!p.case, "the turn begins now, not 300 ms in");
    }

    #[test]
    fn a_second_tap_on_the_tapped_spine_neither_closes_nor_reopens() {
        // review B: while the spine still shows (waiting, the first frames), a second tap on it
        // closed the album and opened it again
        let mut o = Open::tap(0, 10, &m(), 0.0, 0.0, false);
        o.tap_empty(Some((0, 10)), 50.0);
        assert_eq!(o.step(100.0).phase, Phase::Waiting, "still opening");
        o.tap_empty(Some((0, 11)), 120.0);
        assert_eq!(o.step(130.0).phase, Phase::Closed, "another spine still switches");
    }

    #[test]
    fn a_remembered_switch_follows_its_spine_through_a_refresh() {
        // final review: Remove from shelf, a tap on the next album, then the refresh: every later
        // index drops by one and the old index opened the album beside the one tapped
        let mut o = opened();
        o.step(OPEN_MS);
        o.tap_empty(Some((0, 12)), OPEN_MS);
        o.rebase_next(|s, i| Some((s, i - 1)));
        o.step(OPEN_MS + 4000.0);
        assert_eq!(o.done(), Some(Next::OpenNext(0, 11)));
        let mut o = opened();
        o.step(OPEN_MS);
        o.tap_empty(Some((0, 12)), OPEN_MS);
        o.rebase_next(|_, _| None);
        o.step(OPEN_MS + 4000.0);
        assert!(matches!(o.done(), Some(Next::Closed { .. })), "its album went too: just the close");
    }

    #[test]
    fn rows_appear_with_the_tracks() {
        let mut o = opened();
        assert!(!o.step(PANE_AT - 1.0).rows_shown);
        assert!(o.step(PANE_AT).rows_shown);
    }

    #[test]
    fn the_close_is_the_open_played_backwards() {
        // the tracks slide back in as the spines close over them, then the buttons, then the case
        // turns back; each runs back along its path, leaving quickly (the ease mirrored)
        let back = |at: f64, el: f64| 1.0 - cubic_bezier(0.22, 1.0, 0.36, 1.0, 1.0 - ((el - at) / PANEL_MS).clamp(0.0, 1.0) as f32);
        for d in [100.0, 400.0, 700.0, 1000.0, 1500.0, 2200.0] {
            let p = closed_after(d);
            let el = OPEN_MS - d;
            let q = opened().step(el);
            assert_eq!(p.phase, Phase::Closing, "{d}");
            near(p.front_deg, q.front_deg, &format!("front at close+{d}"));
            near(p.open_p, q.open_p, &format!("openP at close+{d}"));
            near(p.pane.0, -PANE_W * (1.0 - back(PANE_AT, el)), &format!("tracks at close+{d}"));
            near(p.actions.0, -ACTIONS_W * (1.0 - back(ACTIONS_AT, el)), &format!("buttons at close+{d}"));
            assert_eq!((p.rows_shown, p.hide_tapped), (q.rows_shown, q.hide_tapped));
        }
        let p = closed_after(100.0);
        assert!(p.pane.0 < -PANE_W * 0.5, "a tenth of a second in, the tracks are mostly in: {}", p.pane.0);
        let mut o = opened();
        o.step(OPEN_MS);
        o.close(OPEN_MS);
        o.step(2.0 * OPEN_MS);
        assert!(matches!(o.done(), Some(Next::Closed { .. })));
    }

    #[test]
    fn a_close_mid_open_turns_back_from_where_it_is() {
        let mut o = opened();
        o.step(800.0);
        o.close(800.0);
        let p = o.step(1100.0);
        let q = opened().step(500.0);
        near(p.front_deg, q.front_deg, "front");
        near(p.open_p, q.open_p, "openP");
        o.step(1600.0);
        assert!(matches!(o.done(), Some(Next::Closed { .. })), "800 ms of open, 800 ms of close");
    }

    #[test]
    fn the_close_holds_the_scrolled_position() {
        let mut o = opened();
        let target = o.step(OPEN_MS).scroll_x;
        o.slide(-100.0, 5000.0, 2560.0);
        o.close(OPEN_MS);
        near(o.step(OPEN_MS + 500.0).scroll_x, target - 100.0, "held while closing");
        o.step(2.0 * OPEN_MS);
        assert_eq!(o.done(), Some(Next::Closed { hold_scroll: target - 100.0 }));
    }

    #[test]
    fn instant_opens_and_closes_at_once() {
        // it still waits for the view (shelfController.ts: el is 0 until openStart), then is open
        let mut o = Open::tap(0, 10, &m(), 0.0, 0.0, true);
        assert_eq!(o.step(0.0).phase, Phase::Waiting, "the spine stays until the view has come");
        o.ready(300.0);
        let p = o.step(300.0);
        assert_eq!(p.phase, Phase::Open);
        assert!(p.rows_shown && p.open_p == 1.0 && p.list_p == 1.0 && p.actions == (0.0, 1.0) && p.front_deg == 0.0);
        o.close(305.0);
        assert!(matches!(o.done(), Some(Next::Closed { .. })));
    }

    #[test]
    fn only_spines_to_the_right_move() {
        let p = opened().step(700.0);
        assert_eq!((p.shift(0), p.shift(9), p.shift(10)), (0.0, 0.0, 0.0));
        assert!(p.shift(11) > 0.0 && p.shift(11) == p.shift(400));
        assert!(p.hide_tapped && p.tapped == 10);
        assert!(!opened().step(0.0).hide_tapped, "shown until the turn is under way");
        near(p.hinge, spine_cx(&m(), 10, p.scroll_x) + m().spine_w / 2.0, "the hinge is the tapped spine's right edge");
    }

    #[test]
    fn a_slide_stops_24px_from_the_right_and_never_past_where_it_opened() {
        let mut o = opened();
        o.step(OPEN_MS);
        o.slide(-1000.0, 3000.0, 2560.0);
        assert_eq!(o.pan(), 2560.0 - 24.0 - 3000.0);
        o.slide(2000.0, 3000.0, 2560.0);
        assert_eq!(o.pan(), 0.0);
        o.slide(-50.0, 2000.0, 2560.0);
        assert_eq!(o.pan(), 0.0, "a view that fits does not slide left");
        o.close(OPEN_MS + 100.0);
        o.slide(-300.0, 3000.0, 2560.0);
        assert_eq!(o.pan(), 0.0, "nor while closing");
    }

    #[test]
    fn taps_during_an_open_or_close_never_make_two_views() {
        // ✕ twice, a tap outside over another spine, then another: one close, the last switch
        let mut o = opened();
        o.step(900.0);
        o.close(1000.0);
        o.close(1100.0);
        let mut once = opened();
        once.step(900.0);
        once.close(1000.0);
        near(o.step(1120.0).actions.0, once.step(1120.0).actions.0, "timed from the first close");
        o.tap_empty(Some((0, 30)), 1150.0);
        o.tap_empty(None, 1160.0);
        assert_eq!(o.step(1900.0).phase, Phase::Closing, "a tap during the close does not restart it");
        assert_eq!(o.step(2000.0).phase, Phase::Closed);
        assert_eq!(o.done(), Some(Next::OpenNext(0, 30)), "a spine tapped during the fold opens after it (GlShelf pendingGi)");
        let mut o = opened();
        o.step(OPEN_MS);
        o.tap_empty(Some((0, 30)), OPEN_MS);
        o.tap_empty(Some((0, 40)), OPEN_MS + 50.0);
        o.close(OPEN_MS + 60.0);
        assert_eq!(o.done(), None, "not until the fold is done");
        o.step(2.0 * OPEN_MS);
        assert_eq!(o.done(), Some(Next::OpenNext(0, 40)), "the last spine tapped wins");
        // a tap outside before the view has come: closed at once, and the switch
        let mut o = Open::tap(0, 10, &m(), 0.0, 0.0, false);
        o.tap_empty(Some((0, 3)), 200.0);
        assert_eq!(o.done(), Some(Next::OpenNext(0, 3)));
    }

    #[test]
    fn a_close_before_the_turn_leaves_the_shelf_where_it_was() {
        let mut o = Open::tap(0, 40, &m(), -500.0, 0.0, false);
        o.close(200.0);
        assert_eq!(o.step(200.0).scroll_x, -500.0);
        assert_eq!(o.done(), Some(Next::Closed { hold_scroll: -500.0 }));
    }

    #[test]
    fn the_open_spine_vanishing_from_the_shelf_closes_cleanly() {
        // "Remove from shelf": the refresh takes the album out while its case folds. Nothing is
        // hidden any more, the spine that slid into its place parts with the rest, and it lands.
        let mut o = opened();
        o.step(OPEN_MS);
        o.close(OPEN_MS);
        o.rebase(None);
        let p = o.step(OPEN_MS + 300.0);
        assert!(!p.hide_tapped, "no spine is the case's now");
        assert!(p.shift(10) > 0.0 && p.shift(9) == 0.0, "the one now at 10 parts");
        o.step(2.0 * OPEN_MS);
        assert!(matches!(o.done(), Some(Next::Closed { .. })));
        let mut o = opened();
        o.rebase(Some(12));
        let p = o.step(OPEN_MS);
        assert_eq!((p.tapped, o.index), (12, 12));
    }

    #[test]
    fn a_rebase_keeps_the_case_where_it_is() {
        // review C: a refresh that moved the open album (a "played" sort) threw the case off screen;
        // the shelf moves under it instead
        let mut o = opened();
        let before = o.step(OPEN_MS);
        o.rebase(Some(0));
        let after = o.step(OPEN_MS + 100.0);
        assert!((after.hinge - before.hinge).abs() < 0.01, "{} vs {}", after.hinge, before.hinge);
        assert_eq!(after.tapped, 0);
        o.close(OPEN_MS + 100.0);
        o.step(3.0 * OPEN_MS);
        let Some(Next::Closed { hold_scroll }) = o.done() else { panic!() };
        assert!((spine_cx(&m(), 0, hold_scroll) - spine_cx(&m(), 10, before.scroll_x)).abs() < 0.01, "it lands where it was");
    }

    #[test]
    fn opening_the_first_and_the_last_spine() {
        let m = m();
        // the first spine is already left of where it would go: the shelf stays at its start
        let mut o = Open::tap(0, 0, &m, 0.0, 0.0, false);
        o.ready(0.0);
        assert_eq!(o.step(OPEN_MS).scroll_x, 0.0);
        // the last of 100 is scrolled past the end, as the web wall does (not clamped)
        let min = min_scroll(&m, 100);
        let mut o = Open::tap(0, 99, &m, min, 0.0, false);
        o.ready(0.0);
        let p = o.step(OPEN_MS);
        near(spine_cx(&m, 99, p.scroll_x), (0.11 * m.w).max(90.0) + m.spine_w / 2.0, "at 11% from the left");
        assert!(p.scroll_x < min);
        o.close(OPEN_MS);
        o.step(2.0 * OPEN_MS);
        assert_eq!(o.done(), Some(Next::Closed { hold_scroll: p.scroll_x }), "and held there after");
    }
}
