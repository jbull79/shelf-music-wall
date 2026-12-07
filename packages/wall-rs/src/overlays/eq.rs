//! The now-playing mark: three accent bars standing at the foot of the playing spine (F-45;
//! theme.css .gl-eq, @keyframes eq).

use crate::anim::ease_in_out;
use crate::geom::Rect;
use crate::scene::{Quad, Scene, Tex};

const ACCENT: [f32; 3] = [0x7f as f32 / 255.0, 0xc7 as f32 / 255.0, 0x9a as f32 / 255.0];
const BAR_W: f32 = 3.0;
const BAR_H: f32 = 16.0;
const GAP: f32 = 3.0;
const PERIOD_MS: f64 = 900.0;
const DELAYS_MS: [f64; 3] = [0.0, 180.0, 360.0];
/// The bars stand this far above the spine's foot (GlShelf.tsx: top = cy + h/2 - 10).
const ABOVE_FOOT: f32 = 10.0;

/// One bar's height share at `t_ms` since the mark appeared: .35 → 1 → .35 each 900 ms, eased
/// each half; before its delay a bar has no animation yet, so stands full; paused, still at .3.
pub fn bar_scale(bar: usize, active: bool, t_ms: f64) -> f32 {
    if !active {
        return 0.3;
    }
    let t = t_ms - DELAYS_MS[bar.min(2)];
    if t < 0.0 {
        return 1.0;
    }
    let p = (t % PERIOD_MS / PERIOD_MS) as f32;
    if p < 0.5 {
        0.35 + 0.65 * ease_in_out(p / 0.5)
    } else {
        1.0 - 0.65 * ease_in_out((p - 0.5) / 0.5)
    }
}

/// Draw the mark for a spine whose rect on screen is `spine`; `t_ms` since it appeared.
pub fn draw(scene: &mut Scene, spine: Rect, active: bool, t_ms: f64) {
    let foot = spine.y + spine.h - ABOVE_FOOT;
    let left = spine.x + spine.w / 2.0 - (3.0 * BAR_W + 2.0 * GAP) / 2.0;
    for i in 0..3 {
        let h = BAR_H * bar_scale(i, active, t_ms);
        let r = Rect { x: left + i as f32 * (BAR_W + GAP), y: foot - h, w: BAR_W, h };
        // box-shadow 0 1px 3px rgba(0,0,0,.7), as a soft dark pad a pixel down
        let s = Rect { x: r.x - 1.0, y: r.y, w: r.w + 2.0, h: r.h + 2.0 };
        scene.push(Tex::White, Quad::rounded(s, 2.0, [0.0, 0.0, 0.0, 0.35]));
        scene.push(Tex::White, Quad::rounded(r, 1.0, [ACCENT[0], ACCENT[1], ACCENT[2], 1.0]));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bars_pulse_out_of_step() {
        assert!((bar_scale(0, true, 0.0) - 0.35).abs() < 1e-4);
        assert!((bar_scale(0, true, 450.0) - 1.0).abs() < 1e-4);
        assert!((bar_scale(0, true, 900.0) - 0.35).abs() < 1e-4);
        assert_eq!(bar_scale(1, true, 100.0), 1.0, "before its delay");
        assert!((bar_scale(1, true, 180.0) - 0.35).abs() < 1e-4);
        assert!((bar_scale(2, true, 360.0 + 450.0) - 1.0).abs() < 1e-4);
    }

    #[test]
    fn paused_bars_stand_low_and_still() {
        for t in [0.0, 300.0, 5000.0] {
            for b in 0..3 {
                assert_eq!(bar_scale(b, false, t), 0.3);
            }
        }
    }

    #[test]
    fn three_accent_bars_stand_just_above_the_foot() {
        let mut s = Scene::new([0.0; 4]);
        let spine = Rect { x: 100.0, y: 22.0, w: 61.0, h: 676.0 };
        draw(&mut s, spine, false, 0.0);
        let bars: Vec<&Quad> = s.quads().iter().filter(|q| q.colour[3] == 1.0).collect();
        assert_eq!(bars.len(), 3);
        let foot = 22.0 + 676.0 - 10.0;
        for (i, q) in bars.iter().enumerate() {
            let [x0, y0] = q.corners[0];
            let [_, y1] = q.corners[3];
            assert_eq!(y1, foot);
            assert!((y1 - y0 - 16.0 * 0.3).abs() < 1e-4);
            assert_eq!(x0, 100.0 + 30.5 - 7.5 + i as f32 * 6.0);
            assert_eq!(q.colour[..3], ACCENT);
        }
    }
}
