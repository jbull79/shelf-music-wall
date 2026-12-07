//! A list that scrolls up and down under a finger: 1:1 while dragged, coasting after a flick (as
//! the shelf does), stopping at its ends; and whether more is below it (the bottom fade, F2.3).

use crate::scroll::ShelfScroll;

/// More than this left below shows the fade (F2.3: `scrollHeight - scrollTop - clientHeight > 4`).
const MORE_BELOW: f32 = 4.0;

/// A vertical list: the shelf's scroll on its side. `offset` is how far it has scrolled down.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct VList {
    /// The shelf's scroll, with x = -offset (0 at the top, negative scrolled on).
    s: ShelfScroll,
    content_h: f32,
    view_h: f32,
}

impl VList {
    /// The list's whole height and the height it shows; the place is kept, held inside the ends.
    pub fn set_content(&mut self, content_h: f32, view_h: f32) {
        self.content_h = content_h.max(0.0);
        self.view_h = view_h.max(0.0);
        self.s.x = self.s.x.clamp(self.min(), 0.0);
    }
    fn min(&self) -> f32 {
        -(self.content_h - self.view_h).max(0.0)
    }
    pub fn offset(&self) -> f32 {
        -self.s.x
    }
    /// How tall the list's window is.
    pub fn view_h(&self) -> f32 {
        self.view_h
    }
    /// A finger came down on it: any coast stops; the drag is measured from here.
    pub fn drag_start(&mut self) {
        self.s.drag_start();
    }
    /// The finger has moved `dy` since it came down (down is positive: the content follows it).
    pub fn drag(&mut self, dy: f32) {
        let min = self.min();
        self.s.drag(dy, min);
    }
    /// The finger lifted moving at `vy` px/s.
    pub fn fling(&mut self, vy: f32) {
        self.s.fling(vy);
    }
    /// Advance a coast; true while it is still moving.
    pub fn step(&mut self, dt: f32) -> bool {
        let min = self.min();
        self.s.step(dt, min)
    }
    /// Scroll so the content's `y` is in the middle of the view (a found row, F2.4).
    pub fn scroll_to_centre(&mut self, y: f32) {
        self.s = ShelfScroll::at((self.view_h / 2.0 - y).clamp(self.min(), 0.0));
    }
    /// Scroll the least that shows content `top`..`bottom` whole, with `below` clear under it (the
    /// fade over the list's foot): a row already in view stays where it is. The playing track kept
    /// on screen (the owner, 2026-10-26: it had slid off the bottom of an album's list).
    pub fn reveal(&mut self, top: f32, bottom: f32, below: f32) {
        let off = self.offset();
        let foot = self.view_h - below;
        if bottom - off > foot {
            self.set_offset(bottom - foot);
        } else if top < off {
            self.set_offset(top);
        }
    }
    /// Scroll on by `d` (down the list: positive), held inside its ends.
    pub fn scroll_by(&mut self, d: f32) {
        self.s = ShelfScroll::at((self.s.x - d).clamp(self.min(), 0.0));
    }
    /// Scrolled to `y` down the content, held inside its ends.
    pub fn set_offset(&mut self, y: f32) {
        self.s = ShelfScroll::at((-y).clamp(self.min(), 0.0));
    }
    pub fn more_below(&self) -> bool {
        self.content_h - self.offset() - self.view_h > MORE_BELOW
    }
}

/// A tap on a list that was coasting only stops it (the web suppresses the click of a touch that
/// stops a fling): `moved` after each step, `press` as a finger comes down, `tap_ok` on its tap.
#[derive(Clone, Copy, Debug, Default)]
pub struct TapGuard {
    moving: bool,
    stopped: bool,
}

impl TapGuard {
    pub fn moved(&mut self, moving: bool) {
        self.moving = moving;
    }
    /// Whether the list is coasting (a press now would only stop it).
    pub fn coasting(&self) -> bool {
        self.moving
    }
    pub fn press(&mut self) {
        self.stopped = self.moving;
        self.moving = false;
    }
    pub fn tap_ok(&mut self) -> bool {
        !std::mem::take(&mut self.stopped)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reveal_brings_a_row_into_view_clear_of_the_fade_and_moves_no_more_than_it_must() {
        // ten 65 px rows in a 460 px list with a 110 px fade over its foot
        let mut l = VList::default();
        l.set_content(650.0, 460.0);
        l.reveal(130.0, 194.0, 110.0); // already clear of the fade: stays put
        assert_eq!(l.offset(), 0.0);
        l.reveal(455.0, 519.0, 110.0); // track 8, under the fade: its foot comes up to the fade's top
        assert_eq!(l.offset(), 519.0 - 350.0);
        l.set_offset(190.0);
        l.reveal(0.0, 64.0, 110.0); // above the top: its top comes down to the list's top
        assert_eq!(l.offset(), 0.0);
        l.reveal(585.0, 649.0, 110.0); // the last row: no further than the list's end
        assert_eq!(l.offset(), 190.0);
    }

    #[test]
    fn a_guard_knows_a_coast_until_the_press_that_stops_it() {
        let mut g = TapGuard::default();
        assert!(!g.coasting());
        g.moved(true);
        assert!(g.coasting());
        g.press();
        assert!(!g.coasting());
    }

    #[test]
    fn the_tap_that_stops_a_coast_does_nothing_else() {
        let mut g = TapGuard::default();
        g.moved(true);
        g.press();
        g.moved(false); // the press stopped it
        assert!(!g.tap_ok(), "the stopping tap picks nothing");
        g.press();
        assert!(g.tap_ok(), "the next tap on a still list does");
        g.moved(false);
        g.press();
        assert!(g.tap_ok());
    }

    fn list(content: f32, view: f32) -> VList {
        let mut l = VList::default();
        l.set_content(content, view);
        l
    }

    #[test]
    fn a_list_stops_at_its_ends_and_coasts_between() {
        let mut l = list(1000.0, 400.0);
        l.drag_start();
        l.drag(-900.0); // the finger up: the content goes up, the list on
        assert_eq!(l.offset(), 600.0, "no further than its end");
        l.drag(-700.0); // 200 back from the furthest: re-anchored at the end, so straight back
        assert_eq!(l.offset(), 400.0, "and straight back");
        l.fling(-1500.0);
        let mut moving = true;
        let mut n = 0;
        while moving && n < 400 {
            moving = l.step(0.016);
            n += 1;
            assert!((0.0..=600.0).contains(&l.offset()));
        }
        assert!(!moving && l.offset() > 400.0, "it coasted on and stopped: {}", l.offset());
        l.drag_start();
        assert!(!l.step(0.016), "a finger down stops a coast");
    }

    #[test]
    fn the_fade_shows_while_more_is_below() {
        let mut l = list(1000.0, 400.0);
        assert!(l.more_below());
        l.drag_start();
        l.drag(-595.0);
        assert!(l.more_below(), "5 px left");
        l.drag(-597.0); // the drag is measured from where the finger came down
        assert!(!l.more_below(), "3 px left is the end (F2.3: more than 4)");
    }

    #[test]
    fn a_list_that_fits_has_no_fade() {
        let mut l = list(300.0, 400.0);
        assert!(!l.more_below());
        l.drag_start();
        l.drag(-100.0);
        assert_eq!(l.offset(), 0.0);
    }

    #[test]
    fn a_list_keeps_its_place_when_its_content_grows() {
        let mut l = list(1000.0, 400.0);
        l.drag_start();
        l.drag(-200.0);
        l.set_content(2000.0, 400.0);
        assert_eq!(l.offset(), 200.0);
        l.set_content(500.0, 400.0);
        assert_eq!(l.offset(), 100.0, "shrunk under it: held at the new end");
    }

    #[test]
    fn scroll_to_centre_puts_a_row_in_the_middle() {
        let mut l = list(2000.0, 400.0);
        l.scroll_to_centre(1000.0);
        assert_eq!(l.offset(), 800.0);
        l.scroll_to_centre(50.0);
        assert_eq!(l.offset(), 0.0, "never before the start");
    }
}
