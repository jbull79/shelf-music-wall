//! Small drawing helpers the overlays share: rounded fills and borders, a line of text, words
//! wrapped into lines (theme.css colours: --fg white, --dim .55, --line .08).

use crate::geom::Rect;
use crate::gpu::Gpu;
use crate::scene::{Quad, Scene, Tex};
use crate::text::{Rotate, Style, Text};

pub const FG: [f32; 4] = [1.0, 1.0, 1.0, 1.0];
pub const DIM: [f32; 4] = [1.0, 1.0, 1.0, 0.55];
pub const LINE: [f32; 4] = [1.0, 1.0, 1.0, 0.08];
pub const ACCENT: [f32; 4] = [0x7f as f32 / 255.0, 0xc7 as f32 / 255.0, 0x9a as f32 / 255.0, 1.0];

/// A rounded rect of plain colour.
pub fn fill(scene: &mut Scene, r: Rect, radius: f32, colour: [f32; 4]) {
    scene.push(Tex::White, Quad::rounded(r, radius, colour));
}

/// A 1 px border inside a rounded rect.
pub fn border(scene: &mut Scene, r: Rect, radius: f32, colour: [f32; 4]) {
    scene.push(Tex::White, Quad { stroke: 1.0, ..Quad::rounded(r, radius, colour) });
}

/// A line through `pts`, `w` wide, with round ends and joints (an SVG stroke with round caps
/// and joins): a turned quad per segment and a round dot at each point.
pub fn polyline(scene: &mut Scene, pts: &[[f32; 2]], w: f32, colour: [f32; 4]) {
    for s in pts.windows(2) {
        let (a, b) = (s[0], s[1]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let len = (dx * dx + dy * dy).sqrt();
        if len > 0.0 {
            let (nx, ny) = (-dy / len * w / 2.0, dx / len * w / 2.0);
            let q = Quad { corners: [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny]], size: [len, w], ..Quad::rect(Rect { x: 0.0, y: 0.0, w: len, h: w }, colour) };
            scene.push(Tex::White, q);
        }
    }
    for p in pts {
        fill(scene, Rect { x: p[0] - w / 2.0, y: p[1] - w / 2.0, w, h: w }, w / 2.0, colour);
    }
}

/// As `polyline`, but its corners mitred (each inner end carried on by half the width, which fills
/// a right-angled corner square) and only its two ends round.
pub fn polyline_mitred(scene: &mut Scene, pts: &[[f32; 2]], w: f32, colour: [f32; 4]) {
    let n = pts.len();
    for (i, s) in pts.windows(2).enumerate() {
        let (mut a, mut b) = (s[0], s[1]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let len = (dx * dx + dy * dy).sqrt();
        if len <= 0.0 {
            continue;
        }
        let (ux, uy) = (dx / len * w / 2.0, dy / len * w / 2.0);
        if i > 0 {
            a = [a[0] - ux, a[1] - uy];
        }
        if i + 2 < n {
            b = [b[0] + ux, b[1] + uy];
        }
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let len = (dx * dx + dy * dy).sqrt();
        let (nx, ny) = (-dy / len * w / 2.0, dx / len * w / 2.0);
        let q = Quad { corners: [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny]], size: [len, w], ..Quad::rect(Rect { x: 0.0, y: 0.0, w: len, h: w }, colour) };
        scene.push(Tex::White, q);
    }
    for p in [pts.first(), pts.last()].into_iter().flatten() {
        fill(scene, Rect { x: p[0] - w / 2.0, y: p[1] - w / 2.0, w, h: w }, w / 2.0, colour);
    }
}

pub fn style(size: f32, weight: u16, colour: [f32; 4]) -> Style {
    Style { size, weight, letter_spacing_em: 0.0, uppercase: false, colour, family: None }
}

/// How wide a line is, logical px.
pub fn width(text: &mut Text, s: &str, st: &Style) -> f32 {
    text.layout(s, st, None).width
}

/// `s`, cut short with "…" if it is wider than `max_w`.
pub fn fit(text: &mut Text, s: &str, st: &Style, max_w: f32) -> String {
    if width(text, s, st) <= max_w {
        return s.to_string();
    }
    let chars: Vec<char> = s.chars().collect();
    let cut = |n: usize| format!("{}…", chars[..n].iter().collect::<String>().trim_end());
    let (mut lo, mut hi) = (0, chars.len()); // the longest cut that fits is lo..hi
    while lo + 1 < hi {
        let mid = (lo + hi) / 2;
        if width(text, &cut(mid), st) <= max_w { lo = mid } else { hi = mid }
    }
    cut(lo)
}

/// A line with its top-left at (x, y).
pub fn line(scene: &mut Scene, text: &mut Text, gpu: Option<&mut Gpu>, s: &str, st: &Style, x: f32, y: f32) {
    let l = text.layout(s, st, None);
    text.draw(scene, gpu, &l, [x, y], Rotate::None, None);
}

/// A line centred on (cx, cy).
pub fn centred(scene: &mut Scene, text: &mut Text, gpu: Option<&mut Gpu>, s: &str, st: &Style, cx: f32, cy: f32) {
    let l = text.layout(s, st, None);
    text.draw_centred(scene, gpu, &l, [cx, cy], Rotate::None, None);
}

/// Words in their own styles (a bold lead sentence, then plain), wrapped greedily into lines no
/// wider than `max_w`: each word with its style and its x from the line's start.
/// As `wrap`, measured by the advance estimate (no shaping): for laying out many lines at once.
pub fn wrap_estimated(text: &mut Text, words: &[(&str, Style)], max_w: f32) -> Vec<Vec<(String, Style, f32)>> {
    let mut lines: Vec<Vec<(String, Style, f32)>> = vec![Vec::new()];
    let mut x = 0.0;
    for (run, st) in words {
        let space = text.estimate_width(" ", st).max(st.size * 0.25);
        for w in run.split_whitespace() {
            let ww = text.estimate_width(w, st);
            if x > 0.0 && x + ww > max_w {
                lines.push(Vec::new());
                x = 0.0;
            }
            lines.last_mut().unwrap().push((w.to_string(), *st, x));
            x += ww + space;
        }
    }
    lines.retain(|l| !l.is_empty());
    lines
}

pub fn wrap(text: &mut Text, words: &[(&str, Style)], max_w: f32) -> Vec<Vec<(String, Style, f32)>> {
    let mut lines: Vec<Vec<(String, Style, f32)>> = vec![Vec::new()];
    let mut x = 0.0;
    for (run, st) in words {
        let space = width(text, " ", st).max(st.size * 0.25);
        for w in run.split_whitespace() {
            let ww = width(text, w, st);
            if x > 0.0 && x + ww > max_w {
                lines.push(Vec::new());
                x = 0.0;
            }
            lines.last_mut().unwrap().push((w.to_string(), *st, x));
            x += ww + space;
        }
    }
    lines.retain(|l| !l.is_empty());
    lines
}

/// A box-shadow `0 dy blur rgba(0,0,0,alpha)` as six bands of strips round `c`, fading out, the
/// shadow's box `dy` down, and nothing over `c` itself (stage 6 ruling 7: a full-size blended layer
/// under a box cost the Pi's GPU its frames). The rest cover's, the destination menu's.
pub fn shadow(c: Rect, dy: f32, blur: f32, alpha: f32) -> Vec<(Rect, f32)> {
    let band = blur / 6.25;
    let mut out = Vec::new();
    let s = Rect { y: c.y + dy, ..c }; // the shadow's own box, offset down
    for i in 0..6 {
        let d = i as f32 * band;
        let a = alpha * 0.35 * (1.0 - i as f32 / 6.0).powi(2);
        let outer = Rect { x: s.x - d - band, y: s.y - d - band, w: s.w + 2.0 * (d + band), h: s.h + 2.0 * (d + band) };
        for r in [
            Rect { x: outer.x, y: outer.y, w: outer.w, h: band },
            Rect { x: outer.x, y: outer.bottom() - band, w: outer.w, h: band },
            Rect { x: outer.x, y: outer.y + band, w: band, h: outer.h - 2.0 * band },
            Rect { x: outer.right() - band, y: outer.y + band, w: band, h: outer.h - 2.0 * band },
        ] {
            // what of it lies outside the box
            for piece in outside(r, c) {
                out.push((piece, a));
            }
        }
    }
    // the shadow's box itself below the box: the `dy` it shows under it
    out.push((Rect { x: s.x, y: c.bottom(), w: s.w, h: dy }, alpha * 0.5));
    out
}

/// `r` less what of it lies in `c` (as up to four rects).
pub fn outside(r: Rect, c: Rect) -> Vec<Rect> {
    let (x0, y0, x1, y1) = (r.x.max(c.x), r.y.max(c.y), r.right().min(c.right()), r.bottom().min(c.bottom()));
    if x0 >= x1 || y0 >= y1 {
        return vec![r];
    }
    let mut v = Vec::new();
    if r.y < y0 {
        v.push(Rect { x: r.x, y: r.y, w: r.w, h: y0 - r.y });
    }
    if r.bottom() > y1 {
        v.push(Rect { x: r.x, y: y1, w: r.w, h: r.bottom() - y1 });
    }
    if r.x < x0 {
        v.push(Rect { x: r.x, y: y0, w: x0 - r.x, h: y1 - y0 });
    }
    if r.right() > x1 {
        v.push(Rect { x: x1, y: y0, w: r.right() - x1, h: y1 - y0 });
    }
    v
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_shadow_is_strips_round_the_box_never_over_it() {
        // `0 18px 48px rgba(0,0,0,.55)`, the destination menu's (F6.5): fading bands, 18 down
        let b = crate::geom::Rect { x: 100.0, y: 100.0, w: 300.0, h: 200.0 };
        let s = shadow(b, 18.0, 48.0, 0.55);
        assert!(!s.is_empty());
        assert!(s.iter().all(|(r, a)| *a > 0.0 && *a <= 0.55 && (r.right() <= b.x || r.x >= b.right() || r.bottom() <= b.y || r.y >= b.bottom())));
        let low = s.iter().map(|(r, _)| r.bottom()).fold(0.0, f32::max);
        assert!(low > b.bottom() + 18.0 + 40.0, "it reaches down past the offset: {low}");
        let high = s.iter().map(|(r, _)| r.y).fold(f32::MAX, f32::min);
        assert!(high > b.y - 48.0, "less above than below: {high}");
    }

    use super::*;

    #[test]
    fn words_wrap_inside_the_width_and_keep_their_styles() {
        let mut t = Text::new(1.0);
        let b = Style { weight: 700, ..style(18.0, 400, FG) };
        let p = style(18.0, 400, FG);
        let lines = wrap(&mut t, &[("Connect your music.", b), ("Point the shelf at the share on your NAS where your albums live.", p)], 300.0);
        assert!(lines.len() >= 2);
        for l in &lines {
            let (w, st, x) = l.last().unwrap();
            assert!(x + width(&mut t, w, st) <= 300.0 + 0.5);
        }
        assert_eq!(lines[0][0].1.weight, 700);
        assert_eq!(lines.last().unwrap().last().unwrap().1.weight, 400);
        assert_eq!(lines.iter().flatten().count(), 3 + 13);
    }
}
