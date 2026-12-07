//! The startup splash: the SHELF wordmark over a shimmering skeleton shelf, up until the shelf is
//! in and for at least 4.5 s (F-02, F-03; Loading.tsx, theme.css .loading). The skeleton, the
//! caption wash and the shine band are pictures made once; the wordmark is baked once with its
//! grey fill and drop shadows, and the shine is drawn through its letters with a mask (Task 2).

use crate::anim::ease_in_out;
use crate::geom::{Metrics, Rect};
use crate::scene::{Element, Quad, Scene, Tex};
use crate::text::{Style, Text};
use image::RgbaImage;

/// The splash stays at least this long from start (App.tsx MIN_SPLASH_MS).
pub const MIN_MS: f64 = 4500.0;
pub const RUBIK: &str = "Rubik Light";
pub const RUBIK_TTF: &[u8] = include_bytes!("../assets/fonts/Rubik-ExtraBold.ttf");

/// Up while the shelf has not come in, and for the first 4.5 s whatever happens. (The shelf comes
/// in only once the server is ready, so the ready gate is in that.)
pub fn up(shelf_in: bool, since_start_ms: f64) -> bool {
    !shelf_in || since_start_ms < MIN_MS
}

/// The skeleton's widths and shimmer delays (Loading.tsx PLACEHOLDERS).
pub const PLACEHOLDERS: [(f32, f64); 30] = [
    (64.0, 0.0), (72.0, 90.0), (58.0, 40.0), (80.0, 200.0), (64.0, 140.0), (68.0, 260.0), (56.0, 60.0), (76.0, 320.0),
    (62.0, 180.0), (66.0, 240.0), (84.0, 110.0), (58.0, 300.0), (70.0, 160.0), (62.0, 220.0), (74.0, 70.0), (60.0, 280.0),
    (66.0, 130.0), (78.0, 340.0), (64.0, 20.0), (72.0, 190.0), (58.0, 250.0), (68.0, 100.0), (62.0, 310.0), (76.0, 150.0),
    (60.0, 210.0), (66.0, 50.0), (82.0, 270.0), (64.0, 170.0), (70.0, 230.0), (58.0, 120.0),
];
const GAP: f32 = 5.0;
const PAD: f32 = 40.0;
const SHIMMER_MS: f64 = 1700.0;
/// The shimmer picture is 340 % of a spine's width.
const SHIMMER_SIZE: f32 = 3.4;

/// All sixty: the thirty, then the same reversed with their delays 45 ms later.
pub fn fill() -> Vec<(f32, f64)> {
    PLACEHOLDERS.iter().copied().chain(PLACEHOLDERS.iter().rev().map(|(w, d)| (*w, d + 45.0))).collect()
}

/// The skeleton spines on this screen: top to bottom, 5 px apart, 40 px in.
pub fn skeleton(m: &Metrics) -> Vec<Rect> {
    let mut x = PAD;
    fill()
        .iter()
        .map(|(w, _)| {
            let r = Rect { x, y: 0.0, w: *w, h: m.h };
            x += w + GAP;
            r
        })
        .collect()
}

/// The shimmer's background-position (140 % → -40 % over 1.7 s, ease-in-out, again and again).
pub fn shimmer_pos(t_ms: f64, delay_ms: f64) -> f32 {
    let p = ((t_ms - delay_ms).max(0.0) % SHIMMER_MS / SHIMMER_MS) as f32;
    1.4 - 1.8 * ease_in_out(p)
}

/// A colour ramp through stops (position 0..1, rgba), evaluated at `t`.
fn ramp(stops: &[(f32, [f32; 4])], t: f32) -> [f32; 4] {
    if t <= stops[0].0 {
        return stops[0].1;
    }
    for w in stops.windows(2) {
        let ((a, ca), (b, cb)) = (w[0], w[1]);
        if t <= b {
            let k = if b > a { (t - a) / (b - a) } else { 1.0 };
            return std::array::from_fn(|i| ca[i] + (cb[i] - ca[i]) * k);
        }
    }
    stops[stops.len() - 1].1
}

fn px(c: [f32; 4]) -> image::Rgba<u8> {
    image::Rgba(c.map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8))
}

/// CSS linear-gradient position of (x, y) in a w×h box at `deg` (0 up, clockwise): 0..1 along the
/// gradient line.
fn along(deg: f32, w: f32, h: f32, x: f32, y: f32) -> f32 {
    let a = deg.to_radians();
    let (dx, dy) = (a.sin(), -a.cos());
    let len = (w * dx).abs() + (h * dy).abs();
    ((x - w / 2.0) * dx + (y - h / 2.0) * dy) / len + 0.5
}

/// The shimmer gradient, 100°, in the proportions of a middling skeleton spine (3.4 × 70 by 720):
/// stretched onto every spine, the slant is near enough the web's for each width.
pub fn shimmer_image() -> RgbaImage {
    let (w, h) = (SHIMMER_SIZE * 70.0, 720.0);
    let stops = [(0.3, [1.0, 1.0, 1.0, 0.045]), (0.5, [1.0, 1.0, 1.0, 0.105]), (0.7, [1.0, 1.0, 1.0, 0.045])];
    RgbaImage::from_fn(256, 128, |x, y| px(ramp(&stops, along(100.0, w, h, (x as f32 + 0.5) / 256.0 * w, (y as f32 + 0.5) / 128.0 * h))))
}

/// The caption wash, `ellipse 46% 62%` from the ground colour at .92 to clear at 78 %, as the
/// picture over its bounding box (it is clear beyond).
pub fn wash_image() -> RgbaImage {
    let bg = [10.0 / 255.0, 10.0 / 255.0, 12.0 / 255.0];
    let stops = [(0.0, [bg[0], bg[1], bg[2], 0.92]), (0.45, [bg[0], bg[1], bg[2], 0.72]), (0.78, [bg[0], bg[1], bg[2], 0.0])];
    RgbaImage::from_fn(128, 128, |x, y| {
        let u = (x as f32 + 0.5) / 128.0 * 2.0 - 1.0;
        let v = (y as f32 + 0.5) / 128.0 * 2.0 - 1.0;
        px(ramp(&stops, (u * u + v * v).sqrt() * 0.78))
    })
}

/// Where the wash goes: the ellipse's box out to 78 %.
pub fn wash_rect(m: &Metrics) -> Rect {
    let (rx, ry) = (0.46 * m.w * 0.78, 0.62 * m.h * 0.78);
    Rect { x: m.w / 2.0 - rx, y: m.h / 2.0 - ry, w: 2.0 * rx, h: 2.0 * ry }
}

/// The shine band, 400 px across the wordmark's height at 102°, white through .55 and .98.
pub fn band_image(h: f32) -> RgbaImage {
    let w = BAND_W;
    let stops = [(0.4, [1.0, 1.0, 1.0, 0.0]), (0.47, [1.0, 1.0, 1.0, 0.55]), (0.5, [1.0, 1.0, 1.0, 0.98]), (0.53, [1.0, 1.0, 1.0, 0.55]), (0.6, [1.0, 1.0, 1.0, 0.0])];
    RgbaImage::from_fn(200, 32, |x, y| px(ramp(&stops, along(102.0, w, h, (x as f32 + 0.5) / 200.0 * w, (y as f32 + 0.5) / 32.0 * h))))
}

const BAND_W: f32 = 400.0;
const SHINE_MS: f64 = 5500.0;
const NAME_SIZE: f32 = 92.0;
/// Room round the letters for their widest drop shadow (0 14px 34px).
const SHADOW_PAD: f32 = 72.0;

/// The band's left edge from the wordmark's, px: -400 → 760 in the first 34 % of each 5.5 s, eased,
/// then still.
pub fn shine_x(t_ms: f64) -> f32 {
    let p = (t_ms.max(0.0) % SHINE_MS / SHINE_MS) as f32;
    -BAND_W + (760.0 + BAND_W) * ease_in_out((p / 0.34).min(1.0))
}

/// The baked wordmark: letters in their grey fill with their shadows, the letters' own alpha for
/// the shine's mask (both `pad` larger than the word's box each side), and the box, logical px.
pub struct Wordmark {
    pub picture: RgbaImage,
    pub mask: RgbaImage,
    pub w: f32,
    pub h: f32,
    pub pad: f32,
}

pub fn style() -> Style {
    Style { size: NAME_SIZE, weight: 800, letter_spacing_em: 0.14, uppercase: true, colour: [1.0; 4], family: Some(RUBIK) }
}

/// Bake "SHELF" (the Rubik face must be loaded into `text`).
pub fn wordmark(text: &mut Text, scale: f32) -> Wordmark {
    text.set_scale(scale);
    let st = style();
    let laid = text.layout("Shelf", &st, None);
    let ink = text.raster(&laid, [255, 255, 255]);
    // text-indent .14em before the word balances the tracking after its last letter
    let indent = NAME_SIZE * 0.14;
    let (w, h) = (indent + laid.width, NAME_SIZE);
    let (pw, ph) = (((w + 2.0 * SHADOW_PAD) * scale).ceil() as u32, ((h + 2.0 * SHADOW_PAD) * scale).ceil() as u32);
    let mut mask = RgbaImage::new(pw, ph);
    // line-height 1: the glyphs centred on the 92 px box
    let x0 = ((SHADOW_PAD + indent) * scale).round() as i64 - text.raster_left as i64;
    let y0 = ((SHADOW_PAD + (h - laid.height) / 2.0) * scale).round() as i64;
    image::imageops::replace(&mut mask, &ink, x0, y0);
    let a: Vec<f32> = mask.pixels().map(|p| p[3] as f32 / 255.0).collect();
    let grey = [(0.0, [0xc8, 0xcb, 0xd2]), (0.3, [0x9b, 0x9e, 0xa7]), (0.58, [0x6b, 0x6e, 0x77]), (1.0, [0x4c, 0x4f, 0x57])]
        .map(|(t, c): (f32, [u8; 3])| (t, [c[0] as f32 / 255.0, c[1] as f32 / 255.0, c[2] as f32 / 255.0, 1.0]));
    // drop-shadow(0 1px 0 rgba(255,255,255,.14)) drop-shadow(0 3px 5px rgba(0,0,0,.55)) drop-shadow(0 14px 34px rgba(0,0,0,.45))
    let shadows: [(f32, f32, [f32; 3], f32); 3] = [(1.0, 0.0, [1.0; 3], 0.14), (3.0, 5.0, [0.0; 3], 0.55), (14.0, 34.0, [0.0; 3], 0.45)];
    let blurred: Vec<Vec<f32>> = shadows.iter().map(|(dy, b, _, _)| crate::titles::blur(&a, pw, ph, b / 2.0 * scale, dy * scale)).collect();
    let mut picture = RgbaImage::new(pw, ph);
    for (i, p) in picture.pixels_mut().enumerate() {
        let (x, y) = ((i as u32 % pw) as f32 / scale - SHADOW_PAD, (i as u32 / pw) as f32 / scale - SHADOW_PAD);
        let (mut c, mut al) = ([0f32; 3], 0f32);
        let mut over = |rgb: [f32; 3], la: f32| {
            let oa = la + al * (1.0 - la);
            if oa > 0.0 {
                for k in 0..3 {
                    c[k] = (rgb[k] * la + c[k] * al * (1.0 - la)) / oa;
                }
            }
            al = oa;
        };
        for ((_, _, rgb, sa), b) in shadows.iter().zip(&blurred).rev() {
            over(*rgb, (b[i] * sa).min(1.0));
        }
        let g = ramp(&grey, along(178.0, w, h, x, y));
        over([g[0], g[1], g[2]], a[i]);
        *p = px([c[0], c[1], c[2], al]);
    }
    Wordmark { picture, mask, w, h, pad: SHADOW_PAD }
}

/// The pictures the splash draws with, uploaded under these ids.
#[derive(Clone, Copy, Debug)]
pub struct Pictures {
    pub shimmer: Tex,
    pub wash: Tex,
    pub band: Tex,
    pub word: Tex,
    pub word_mask: Tex,
}

/// Draw the splash at `t_ms` since start; `word` is the wordmark's box (its picture `pad` larger).
pub fn draw(scene: &mut Scene, m: &Metrics, p: &Pictures, word: (f32, f32, f32), t_ms: f64) {
    for (r, (w, d)) in skeleton(m).iter().zip(fill()) {
        if r.x > m.w {
            break;
        }
        let pos = shimmer_pos(t_ms, d);
        let img_w = SHIMMER_SIZE * w;
        let off = -(SHIMMER_SIZE - 1.0) * w * pos; // background-position % of (box - picture)
        let uv = [-off / img_w, 0.0, (w - off) / img_w, 1.0];
        scene.push(p.shimmer, Quad { radii: [2.0; 4], ..Quad::rect_uv(*r, uv, [1.0; 4]) });
        if scene.tracking() {
            scene.element(Element { testid: "loading-spine", key: String::new(), rect: *r, text: String::new(), state: Default::default() });
        }
    }
    scene.push(p.wash, Quad::rect(wash_rect(m), [1.0; 4]));
    let (w, h, pad) = word;
    let bx = ((m.w - w) / 2.0 * m.scale).round() / m.scale;
    let by = ((m.h - h) / 2.0 * m.scale).round() / m.scale;
    let pic = Rect { x: bx - pad, y: by - pad, w: w + 2.0 * pad, h: h + 2.0 * pad };
    scene.push(p.word, Quad::rect(pic, [1.0; 4]));
    // the shine, through the letters only
    let band = Rect { x: bx + shine_x(t_ms), y: by, w: BAND_W, h };
    let mu = |x: f32, y: f32| [(x - pic.x) / pic.w, (y - pic.y) / pic.h];
    let ([u0, v0], [u1, v1]) = (mu(band.x, band.y), mu(band.right(), band.bottom()));
    scene.push(p.band, Quad { mask: Some((p.word_mask, [u0, v0, u1, v1])), ..Quad::rect(band, [1.0; 4]) });
    if scene.tracking() {
        scene.element(Element { testid: "loading", key: String::new(), rect: Rect { x: 0.0, y: 0.0, w: m.w, h: m.h }, text: "SHELF".into(), state: Default::default() });
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;

    #[test]
    fn the_splash_holds_for_four_and_a_half_seconds_and_until_ready() {
        assert!(up(false, 60_000.0), "no shelf yet: however long");
        assert!(up(true, 4499.0), "the shelf came early: it still holds");
        assert!(!up(true, 4500.0));
    }

    #[test]
    fn sixty_skeleton_spines_at_the_web_wall_widths() {
        let f = fill();
        assert_eq!(f.len(), 60);
        assert_eq!(f[0], (64.0, 0.0));
        assert_eq!(f[29], (58.0, 120.0));
        assert_eq!(f[30], (58.0, 165.0), "the second run reversed, 45 ms later");
        assert_eq!(f[59], (64.0, 45.0));
        let s = skeleton(&metrics(2560.0, 720.0, 1.0, "auto"));
        assert_eq!((s[0].x, s[0].y, s[0].h), (40.0, 0.0, 720.0));
        assert_eq!(s[1].x, 40.0 + 64.0 + 5.0);
    }

    #[test]
    fn the_shimmer_sweeps_each_spine_on_its_own_delay() {
        assert!((shimmer_pos(0.0, 0.0) - 1.4).abs() < 1e-5);
        assert!((shimmer_pos(850.0, 0.0) - 0.5).abs() < 1e-3);
        assert!((shimmer_pos(1699.0, 0.0) + 0.4).abs() < 1e-2);
        assert_eq!(shimmer_pos(100.0, 200.0), 1.4, "before its delay it waits at the start");
        assert!(shimmer_pos(1700.0 * 0.2, 0.0) > 1.4 - 1.8 * 0.2 + 0.05, "eased: slow away from the start");
    }

    #[test]
    fn the_shine_sweeps_in_the_first_third_of_its_cycle() {
        assert_eq!(shine_x(0.0), -400.0);
        assert!((shine_x(0.34 * 5500.0) - 760.0).abs() < 1e-2);
        assert!((shine_x(0.17 * 5500.0) - 180.0).abs() < 1.0, "half way at half its sweep: {}", shine_x(0.17 * 5500.0));
        assert_eq!(shine_x(4000.0), 760.0, "then rests");
        assert_eq!(shine_x(5500.0), -400.0, "and again");
    }

    #[test]
    fn the_wordmark_is_rubik_in_its_grey_with_a_shadow_below() {
        let mut t = Text::new(1.0);
        assert_eq!(t.load_font(RUBIK_TTF.to_vec()).as_deref(), Some(RUBIK));
        let wm = wordmark(&mut t, 1.0);
        assert!(wm.w > 300.0 && wm.w < 600.0, "{}", wm.w);
        let rubik = t.layout("Shelf", &style(), None).width + 92.0 * 0.14;
        let sans = t.layout("Shelf", &Style { family: None, ..style() }, None).width + 92.0 * 0.14;
        assert!((wm.w - rubik).abs() < 0.01 && (wm.w - sans).abs() > 1.0, "baked in Rubik: {} vs {rubik} / {sans}", wm.w);
        assert_eq!(wm.mask.dimensions(), wm.picture.dimensions());
        // solid letter pixels are grey, paler at the top of the word than at its foot
        let solid: Vec<(u32, [u8; 4])> = wm.mask.enumerate_pixels().filter(|(_, _, p)| p[3] == 255).map(|(x, y, _)| (y, wm.picture.get_pixel(x, y).0)).collect();
        let top = solid.iter().min_by_key(|s| s.0).unwrap().1;
        let foot = solid.iter().max_by_key(|s| s.0).unwrap().1;
        assert!(top[0] > foot[0] + 40, "{top:?} over {foot:?}");
        assert!(top[0] < 0xd0 && top[2] > top[0], "#c8cbd2 at the top: {top:?}");
        // and a soft dark shadow below the letters, outside them
        let below = (wm.pad + wm.h + 14.0) as u32;
        let mid = wm.picture.width() / 2;
        let p = wm.picture.get_pixel(mid, below);
        assert!(p[3] > 8 && p[0] < 30, "{p:?}");
    }

    #[test]
    fn the_shine_shows_only_through_the_letters() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let p = Pictures { shimmer: Tex::Image(1), wash: Tex::Image(2), band: Tex::Image(3), word: Tex::Image(4), word_mask: Tex::Image(5) };
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &m, &p, (500.0, 92.0, 72.0), 900.0);
        let band = s.quads().iter().find(|q| q.mask.is_some()).unwrap();
        assert_eq!(band.mask.unwrap().0, Tex::Image(5));
        let [u0, _, u1, _] = band.mask.unwrap().1;
        assert!((u1 - u0 - 400.0 / 644.0).abs() < 1e-4);
        assert_eq!(s.quads().iter().filter(|q| q.radii[0] == 2.0).count(), 60.min(skeleton(&m).iter().filter(|r| r.x <= m.w).count()));
    }

    #[test]
    fn the_placeholder_spines_are_listed_for_the_test_port() {
        // loading.spec's "shelf-shaped placeholder": each skeleton spine drawn is a loading-spine
        let m = metrics(1600.0, 720.0, 1.0, "auto");
        let p = Pictures { shimmer: Tex::Image(1), wash: Tex::Image(2), band: Tex::Image(3), word: Tex::Image(4), word_mask: Tex::Image(5) };
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &m, &p, (500.0, 92.0, 72.0), 900.0);
        let spines: Vec<_> = s.elements().iter().filter(|e| e.testid == "loading-spine").collect();
        assert_eq!(spines.len(), skeleton(&m).iter().filter(|r| r.x <= m.w).count());
        assert!(spines.len() > 10);
        assert_eq!(spines[0].rect, skeleton(&m)[0]);
    }

    #[test]
    fn the_wash_is_dark_in_the_middle_and_clear_at_its_rim() {
        let w = wash_image();
        let mid = w.get_pixel(64, 64);
        assert!(mid[3] > 228, "{mid:?}");
        assert!(w.get_pixel(64, 0)[3] <= 4, "the rim of the 78 % ellipse");
        assert_eq!(w.get_pixel(0, 0)[3], 0);
    }
}
