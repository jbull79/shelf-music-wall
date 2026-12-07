//! Rectangles and the wall's measurements, by the current wall's rules
//! (packages/web/src/shelf/gl/spineMetrics.ts and types.ts).

/// A rectangle in logical (CSS) pixels: x, y is the top-left corner.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    pub fn right(&self) -> f32 {
        self.x + self.w
    }
    pub fn bottom(&self) -> f32 {
        self.y + self.h
    }
    /// The part of both (an empty rect at the overlap's corner when they miss).
    pub fn intersect(&self, o: &Rect) -> Rect {
        let (x0, y0) = (self.x.max(o.x), self.y.max(o.y));
        let (x1, y1) = (self.right().min(o.right()), self.bottom().min(o.bottom()));
        Rect { x: x0, y: y0, w: (x1 - x0).max(0.0), h: (y1 - y0).max(0.0) }
    }
    /// The far edges are outside, so neighbouring rectangles never both claim a point.
    pub fn contains(&self, x: f32, y: f32) -> bool {
        x >= self.x && x < self.right() && y >= self.y && y < self.bottom()
    }
}

/// The wall's measurements for one screen size and spine-width setting.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Metrics {
    /// The screen, in logical pixels.
    pub w: f32,
    pub h: f32,
    /// Device pixels per logical pixel (1 on the Pi, 2 on a Retina Mac).
    pub scale: f32,
    pub spine_w: f32,
    /// The gap beside a spine.
    pub gap: f32,
    /// One spine plus its gap.
    pub pitch: f32,
    /// The margin above and below the spines (and the board's thickness).
    pub shelf_gap: f32,
    pub spine_h: f32,
}

/// The ends of the Settings slider (SPINE_WIDTH_MIN / MAX).
const WIDTH_MIN: f32 = 32.0;
const WIDTH_MAX: f32 = 84.0;
/// "auto" holds the spine count the wall was drawn with: 46 px across 1920.
const AUTO_WIDTH: f32 = 46.0;
const AUTO_VIEWPORT: f32 = 1920.0;
/// The gap beside a spine, as a share of its width: the 8 px beside a 46 px spine.
const GAP_RATIO: f32 = 8.0 / 46.0;
const SHELF_GAP_FRAC: f32 = 0.03;

/// A whole number of px inside the slider's ends is taken as it stands; anything else ("auto", a
/// retired word, a width off the ends) scales with the screen, held to the slider's ends.
fn resolve_width(w: f32, setting: &str) -> f32 {
    if !setting.is_empty() && setting.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(n) = setting.parse::<f32>() {
            if (WIDTH_MIN..=WIDTH_MAX).contains(&n) {
                return n;
            }
        }
    }
    (w * AUTO_WIDTH / AUTO_VIEWPORT).round().clamp(WIDTH_MIN, WIDTH_MAX)
}

pub fn metrics(w: f32, h: f32, scale: f32, spine_width_setting: &str) -> Metrics {
    let spine_w = resolve_width(w, spine_width_setting);
    let gap = (spine_w * GAP_RATIO).round();
    let shelf_gap = (h * SHELF_GAP_FRAC).ceil();
    Metrics { w, h, scale, spine_w, gap, pitch: spine_w + gap, shelf_gap, spine_h: h - 2.0 * shelf_gap }
}

/// How long a spine's title box is: even, so it centres on whole pixels (GlShelf.tsx).
pub fn title_len(spine_h: f32) -> f32 {
    (2.0 * ((spine_h - 10.0) / 2.0).round()).max(20.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_width_on_the_edge() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        assert_eq!((m.spine_w, m.gap, m.pitch), (61.0, 11.0, 72.0));
        assert_eq!(m.shelf_gap, 22.0);
        assert_eq!(m.spine_h, 676.0);
    }

    #[test]
    fn width_setting_in_range_is_taken() {
        assert_eq!(metrics(2560.0, 720.0, 1.0, "40").spine_w, 40.0);
    }

    #[test]
    fn width_setting_out_of_range_or_junk_is_auto() {
        for s in ["30", "86", "wide", "", "45.5"] {
            assert_eq!(metrics(2560.0, 720.0, 1.0, s).spine_w, 61.0, "{s}");
        }
    }

    #[test]
    fn auto_is_held_to_the_slider() {
        assert_eq!(metrics(800.0, 480.0, 1.0, "auto").spine_w, 32.0);
        assert_eq!(metrics(6000.0, 1600.0, 1.0, "auto").spine_w, 84.0);
    }

    #[test]
    fn title_length_is_even_and_at_least_20() {
        assert_eq!(title_len(676.0), 666.0);
        assert_eq!(title_len(12.0), 20.0);
    }

    #[test]
    fn rect_contains_its_inside_not_its_far_edge() {
        let r = Rect { x: 10.0, y: 10.0, w: 5.0, h: 5.0 };
        assert!(r.contains(10.0, 10.0) && r.contains(14.9, 14.9));
        assert!(!r.contains(15.0, 12.0) && !r.contains(9.9, 12.0));
        assert_eq!((r.right(), r.bottom()), (15.0, 15.0));
    }

    #[test]
    fn rects_intersect() {
        let a = Rect { x: 0.0, y: 0.0, w: 10.0, h: 10.0 };
        assert_eq!(a.intersect(&Rect { x: 5.0, y: 5.0, w: 10.0, h: 10.0 }), Rect { x: 5.0, y: 5.0, w: 5.0, h: 5.0 });
        assert_eq!(a.intersect(&Rect { x: 20.0, y: 0.0, w: 5.0, h: 5.0 }).w, 0.0);
    }
}
