//! Boxes for the open views: a column that stacks its pieces, and the jewel's own geometry — where
//! the cover, the actions column, the track pane, its list and fade, and the ✕ sit for a hinge,
//! from the web wall's CSS (F1.1, F2.3), checked against the web wall's own rects.

pub use crate::geom::Rect;
use crate::geom::Metrics;

/// The actions column (`.album-actions`: 300 wide, padding 0 34).
pub const ACTIONS_W: f32 = 300.0;
const ACTIONS_PAD: f32 = 34.0;
/// The track pane (`.gl-open .track-pane`: 640 × 70vh).
pub const PANE_W: f32 = 640.0;
const PANE_VH: f32 = 0.7;
/// The track head's height, and the list below it (`.track-list` top 44, right 60).
const HEAD_H: f32 = 30.0;
const LIST_TOP: f32 = 44.0;
const LIST_RIGHT: f32 = 60.0;
/// The bottom fade (`.track-fade`, 110 tall).
pub const FADE_H: f32 = 110.0;
/// The ✕ (`.album-close`: 58 round, top 26, right 30 of the view).
const CLOSE: f32 = 58.0;
const CLOSE_TOP: f32 = 26.0;
const CLOSE_RIGHT: f32 = 30.0;

/// A column that hands out the next piece's box and moves down past it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Col {
    pub x: f32,
    pub y: f32,
    pub w: f32,
}

impl Col {
    /// A box `h` tall at the column's place, then `margin_after` of space below it.
    pub fn take(&mut self, h: f32, margin_after: f32) -> Rect {
        let r = Rect { x: self.x, y: self.y, w: self.w, h };
        self.y += h + margin_after;
        r
    }
}

/// Where an open album's parts sit when its hinge is at `hinge` (before any slide).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Jewel {
    /// The whole `.album-view` row: cover, actions, pane; the full height of the screen.
    pub view: Rect,
    /// A square the spines' height, standing on their foot line.
    pub cover: Rect,
    /// The actions column, full height: its content is centred on it (`actions_top`).
    pub actions: Rect,
    pub pane: Rect,
    pub head: Rect,
    pub list: Rect,
    pub fade: Rect,
    pub close: Rect,
}

impl Jewel {
    /// The top of the actions column's content `content_h` tall (centred, as align-items does).
    pub fn actions_top(&self, content_h: f32) -> f32 {
        self.actions.y + (self.actions.h - content_h) / 2.0
    }
    /// The x and width of what is inside the actions column's padding.
    pub fn actions_content(&self) -> (f32, f32) {
        (self.actions.x + ACTIONS_PAD, self.actions.w - 2.0 * ACTIONS_PAD)
    }
}

pub fn jewel(m: &Metrics, hinge: f32) -> Jewel {
    let cw = m.spine_h;
    let view = Rect { x: hinge, y: 0.0, w: cw + ACTIONS_W + PANE_W, h: m.h };
    let cover = Rect { x: hinge, y: m.h - m.shelf_gap - cw, w: cw, h: cw };
    let actions = Rect { x: hinge + cw, y: 0.0, w: ACTIONS_W, h: m.h };
    let ph = m.h * PANE_VH;
    let pane = Rect { x: actions.right(), y: (m.h - ph) / 2.0, w: PANE_W, h: ph };
    let inner_w = PANE_W - LIST_RIGHT;
    let head = Rect { x: pane.x, y: pane.y, w: inner_w, h: HEAD_H };
    let list = Rect { x: pane.x, y: pane.y + LIST_TOP, w: inner_w, h: ph - LIST_TOP };
    let fade = Rect { x: pane.x, y: pane.bottom() - FADE_H, w: inner_w, h: FADE_H };
    let close = Rect { x: view.right() - CLOSE_RIGHT - CLOSE, y: CLOSE_TOP, w: CLOSE, h: CLOSE };
    Jewel { view, cover, actions, pane, head, list, fade, close }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;

    #[test]
    fn the_jewel_matches_the_web_walls_own_rects() {
        for (f, w, h) in [
            (include_str!("../tests/fixtures/web-open-rects-2560x720.json"), 2560.0, 720.0),
            (include_str!("../tests/fixtures/web-open-rects-1920x1080.json"), 1920.0, 1080.0),
        ] {
            let d: serde_json::Value = serde_json::from_str(f).unwrap();
            let n = |v: &serde_json::Value| v.as_f64().unwrap() as f32;
            let m = metrics(w, h, 1.0, "auto");
            let j = jewel(&m, n(&d["hinge"]));
            let near = |r: Rect, k: &str| {
                for (a, b) in [(r.x, "x"), (r.y, "y"), (r.w, "w"), (r.h, "h")] {
                    assert!((a - n(&d[k][b])).abs() <= 1.0, "{w}x{h} {k}.{b}: {a} vs {}", d[k][b]);
                }
            };
            for (r, k) in [(j.view, "view"), (j.cover, "cover"), (j.pane, "pane"), (j.head, "head"), (j.list, "list"), (j.fade, "fade"), (j.close, "close")] {
                near(r, k);
            }
            // the actions column is centred on its content's height; its content is inset 34
            assert!((j.actions.x - n(&d["actions"]["x"])).abs() <= 1.0 && j.actions.w == 300.0);
            assert!((j.actions_top(n(&d["actions"]["h"])) - n(&d["actions"]["y"])).abs() <= 1.0);
            let (cx, cw) = j.actions_content();
            assert!((cx - n(&d["title"]["x"])).abs() <= 1.0 && (cw - n(&d["title"]["w"])).abs() <= 1.0);
        }
    }

    #[test]
    fn a_column_stacks_its_pieces() {
        let mut c = Col { x: 10.0, y: 100.0, w: 232.0 };
        assert_eq!(c.take(28.0, 16.0), Rect { x: 10.0, y: 100.0, w: 232.0, h: 28.0 });
        assert_eq!(c.take(44.0, 12.0), Rect { x: 10.0, y: 144.0, w: 232.0, h: 44.0 });
        assert_eq!(c.y, 200.0);
    }
}
