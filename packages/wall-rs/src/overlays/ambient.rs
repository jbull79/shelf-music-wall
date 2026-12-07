//! A dim wash of the playing album's colour behind the shelves (F-12; AmbientGlow.tsx, theme.css
//! .ambient): sampled from its small cover, a radial gradient at .18, crossfading over 1200 ms.

use crate::anim::cubic_bezier;
use image::{imageops, RgbaImage};

const OPACITY: f32 = 0.18;
const FADE_MS: f64 = 1200.0;
/// The gradient picture's side; it is stretched over the whole screen.
pub const GRADIENT_SIDE: u32 = 128;

/// The sleeve's colour: drawn into 12×12 and averaged, each pixel weighted `0.12 + saturation` so a
/// mostly black sleeve still gives its one real colour. None for an empty picture.
pub fn colour_of(img: &RgbaImage) -> Option<[u8; 3]> {
    let small = imageops::resize(img, 12, 12, imageops::FilterType::Triangle);
    let (mut r, mut g, mut b, mut weight) = (0f64, 0f64, 0f64, 0f64);
    for p in small.pixels() {
        let (pr, pg, pb) = (p[0] as f64, p[1] as f64, p[2] as f64);
        let max = pr.max(pg).max(pb);
        let min = pr.min(pg).min(pb);
        let sat = if max == 0.0 { 0.0 } else { (max - min) / max };
        let w = 0.12 + sat;
        r += pr * w;
        g += pg * w;
        b += pb * w;
        weight += w;
    }
    (weight > 0.0).then(|| [(r / weight).round() as u8, (g / weight).round() as u8, (b / weight).round() as u8])
}

/// `radial-gradient(ellipse 82% 64% at 50% 42%, colour 0%, transparent 72%)` as white with that
/// alpha; in the screen's own proportions it is the same picture at any size.
pub fn gradient() -> RgbaImage {
    let n = GRADIENT_SIDE;
    RgbaImage::from_fn(n, n, |x, y| {
        let u = (x as f32 + 0.5) / n as f32;
        let v = (y as f32 + 0.5) / n as f32;
        let d = (((u - 0.5) / 0.82).powi(2) + ((v - 0.42) / 0.64).powi(2)).sqrt();
        image::Rgba([255, 255, 255, ((1.0 - d / 0.72).max(0.0) * 255.0).round() as u8])
    })
}

/// The ambient jobs asked for, by picture id, so a late answer reaches its own album.
#[derive(Debug, Default)]
pub struct Jobs {
    asked: std::collections::HashMap<u64, String>,
}

impl Jobs {
    /// The job for an album's colour (its small cover, paint.rs `ambient:`).
    pub fn ask(&mut self, album: &str) -> crate::art::Job {
        let path = format!("ambient:{}", crate::server::http::cover_path(album, "small", None));
        let id = crate::art::job_id(&path);
        self.asked.insert(id, album.to_string());
        crate::art::Job { id, path, w: 0, h: 0 }
    }
    /// The ambient jobs asked for and not yet answered.
    pub fn asked(&self) -> impl Iterator<Item = u64> + '_ {
        self.asked.keys().copied()
    }

    /// A finished picture, if it is an ambient job: its album and its colour (None: it failed).
    pub fn take(&mut self, id: u64, img: Option<&RgbaImage>) -> Option<(String, Option<[u8; 3]>)> {
        let album = self.asked.remove(&id)?;
        Some((album, img.map(|i| {
            let p = i.get_pixel(0, 0);
            [p[0], p[1], p[2]]
        })))
    }
}

/// The wash's colour over time: premultiplied, so fading to transparent keeps its hue.
#[derive(Clone, Debug, Default)]
pub struct Ambient {
    from: [f32; 4],
    to: [f32; 4],
    start_ms: f64,
    target: Option<[u8; 3]>,
}

fn premul(c: Option<[u8; 3]>) -> [f32; 4] {
    match c {
        Some([r, g, b]) => [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0, 1.0],
        None => [0.0; 4],
    }
}

impl Ambient {
    /// The colour to fade to (None: nothing playing, or its cover failed).
    pub fn set(&mut self, c: Option<[u8; 3]>, now_ms: f64) {
        if c == self.target {
            return;
        }
        self.from = self.premultiplied(now_ms);
        self.to = premul(c);
        self.start_ms = now_ms;
        self.target = c;
    }

    fn progress(&self, now_ms: f64) -> f32 {
        // CSS `ease`
        cubic_bezier(0.25, 0.1, 0.25, 1.0, ((now_ms - self.start_ms) / FADE_MS).clamp(0.0, 1.0) as f32)
    }

    fn premultiplied(&self, now_ms: f64) -> [f32; 4] {
        let p = self.progress(now_ms);
        std::array::from_fn(|k| self.from[k] + (self.to[k] - self.from[k]) * p)
    }

    /// Straight-alpha colour now.
    pub fn colour(&self, now_ms: f64) -> [f32; 4] {
        let c = self.premultiplied(now_ms);
        if c[3] <= 0.0 {
            return [0.0; 4];
        }
        [c[0] / c[3], c[1] / c[3], c[2] / c[3], c[3]]
    }

    pub fn fading(&self, now_ms: f64) -> bool {
        now_ms - self.start_ms < FADE_MS && self.from != self.to
    }

    /// The wash's colour now at its .18, to tint the gradient picture with; None when clear.
    pub fn tint(&self, now_ms: f64) -> Option<[f32; 4]> {
        let c = self.colour(now_ms);
        (c[3] > 0.0).then_some([c[0], c[1], c[2], c[3] * OPACITY])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ambient_colour_weights_saturated_pixels() {
        // half mid grey, half red: the red pulls far harder than its share
        let img = RgbaImage::from_fn(24, 24, |x, _| if x < 12 { image::Rgba([128, 128, 128, 255]) } else { image::Rgba([200, 0, 0, 255]) });
        let [r, g, b] = colour_of(&img).unwrap();
        assert!(r > 180 && g < 30 && b < 30, "{r} {g} {b}");
        assert_eq!(colour_of(&RgbaImage::from_pixel(5, 5, image::Rgba([0, 0, 0, 255]))), Some([0, 0, 0]));
    }

    #[test]
    fn the_gradient_is_brightest_above_centre_and_clear_at_the_corners() {
        let g = gradient();
        let n = GRADIENT_SIDE;
        let peak = g.get_pixel(n / 2, (0.42 * n as f32) as u32)[3];
        assert!(peak > 245, "{peak}");
        assert_eq!(g.get_pixel(0, 0)[3], 0);
        assert_eq!(g.get_pixel(n - 1, n - 1)[3], 0);
        assert!(g.get_pixel(n / 2, n - 1)[3] < g.get_pixel(n / 2, 0)[3], "centred at 42 %, so the foot is darker");
    }

    #[test]
    fn nothing_playing_no_glow() {
        assert_eq!(Ambient::default().tint(5000.0), None);
    }

    #[test]
    fn a_new_colour_crossfades_over_1200ms_and_out_to_clear() {
        let mut a = Ambient::default();
        a.set(Some([200, 0, 0]), 0.0);
        assert!(a.fading(600.0));
        let mid = a.colour(600.0);
        assert!(mid[3] > 0.3 && mid[3] < 0.95, "{mid:?}");
        assert!((mid[0] - 200.0 / 255.0).abs() < 1e-4, "keeps its hue while it fades in");
        assert_eq!(a.colour(1200.0), [200.0 / 255.0, 0.0, 0.0, 1.0]);
        assert!(!a.fading(1200.0));
        assert!((a.tint(2000.0).unwrap()[3] - 0.18).abs() < 1e-6);
        a.set(None, 2000.0);
        assert!(a.colour(2600.0)[3] > 0.0);
        assert_eq!(a.colour(3200.0)[3], 0.0);
        a.set(None, 4000.0);
        assert!(!a.fading(4100.0), "the same colour again starts nothing");
    }

    #[test]
    fn a_late_colour_is_kept_for_its_own_album() {
        let mut j = Jobs::default();
        let a = j.ask("h1:a");
        let b = j.ask("h1:b");
        assert_ne!(a.id, b.id);
        let red = RgbaImage::from_pixel(1, 1, image::Rgba([200, 0, 0, 255]));
        // b plays now; a's answer comes late and is a's, not a spine picture
        assert_eq!(j.take(a.id, Some(&red)), Some(("h1:a".to_string(), Some([200, 0, 0]))));
        assert_eq!(j.take(a.id, Some(&red)), None, "once");
        assert_eq!(j.take(12345, Some(&red)), None, "not an ambient job");
        assert_eq!(j.take(b.id, None), Some(("h1:b".to_string(), None)), "failed");
    }
}
