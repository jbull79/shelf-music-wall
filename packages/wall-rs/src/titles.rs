//! Spine titles and bookend names, baked: each is drawn once with its CSS text-shadow (theme.css
//! .gl-t span) into its own picture on a worker thread, so the shelf draws one quad per title.
//! Drawing the shadow as extra passes of glyphs cost the Pi 4's GPU 5% of frames (2026-10-16);
//! baked, 0%.

use crate::text::{Rotate, Style, Text};
use image::{imageops, RgbaImage};

/// Whether the title's album is the one playing (F-44 is-playing / is-paused).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TitleState {
    #[default]
    Normal,
    Playing,
    Paused,
}

/// What one baked title looks like. `len` is the title box's length in logical px (geom::title_len),
/// its thickness the wall's 24 px; `scale` device px per logical px.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct TitleSpec {
    pub text: String,
    /// A pale sleeve: dark letters in a white glow (theme.css .gl-t[data-label="dark"]).
    pub dark: bool,
    /// A missing album: the title at 0.45.
    pub faded: bool,
    pub rotate: Rotate,
    pub len: f32,
    pub scale: f32,
    /// " ★" after the title.
    pub starred: bool,
    /// " · {badge}" after the title (a podcast's "3 new"); it takes the star's place.
    pub badge: Option<String>,
    pub state: TitleState,
    /// The whole line, however long, for a marquee: the picture is as long as the line (at least
    /// the box), and the shelf slides it inside the box.
    pub full: bool,
    /// A bookend's name, lettered in this bookend style (F-43) rather than as a spine title.
    pub bookend: Option<String>,
}

/// The longest a marquee's line is baked, in px: no GPU texture the Pi 4 takes is longer.
pub const MAX_LINE_PX: f32 = 4096.0;

/// The title box's thickness (GlShelf.tsx TITLE_H).
pub const TITLE_H: f32 = 24.0;
const SIZE: f32 = 13.0;

const GOLD: [u8; 3] = [0xff, 0xd4, 0x5e];
const DARK_GOLD: [u8; 3] = [0x6b, 0x4a, 0x00];
const ACCENT: [u8; 3] = [0x7f, 0xc7, 0x9a];
const WHITE: [u8; 3] = [255, 255, 255];
const BLACK: [u8; 3] = [0, 0, 0];
const PINK: [u8; 3] = [0xff, 0x3f, 0xa4];

/// Picture ids for titles, kept apart from the spines' (art::job_id) by a fixed salt.
pub fn title_id(spec: &TitleSpec) -> u64 {
    crate::art::job_id(&spec.to_path()) ^ 0x7469_746c_6573_0001
}

impl TitleSpec {
    /// The spec as a picture job's path (the picture workers carry only a path).
    pub fn to_path(&self) -> String {
        let rot = match self.rotate {
            Rotate::None => "none",
            Rotate::Cw90 => "cw",
            Rotate::Ccw90 => "ccw",
        };
        let state = match self.state {
            TitleState::Normal => "",
            TitleState::Playing => "playing",
            TitleState::Paused => "paused",
        };
        format!(
            "title:{}",
            serde_json::json!([self.text, self.dark, self.faded, rot, self.len, self.scale, self.starred, self.badge, state, self.full, self.bookend])
        )
    }

    pub fn from_path(path: &str) -> Option<TitleSpec> {
        let v: serde_json::Value = serde_json::from_str(path.strip_prefix("title:")?).ok()?;
        let rotate = match v[3].as_str()? {
            "cw" => Rotate::Cw90,
            "ccw" => Rotate::Ccw90,
            _ => Rotate::None,
        };
        let state = match v[8].as_str()? {
            "playing" => TitleState::Playing,
            "paused" => TitleState::Paused,
            _ => TitleState::Normal,
        };
        Some(TitleSpec {
            text: v[0].as_str()?.to_string(),
            dark: v[1].as_bool()?,
            faded: v[2].as_bool()?,
            rotate,
            len: v[4].as_f64()? as f32,
            scale: v[5].as_f64()? as f32,
            starred: v[6].as_bool()?,
            badge: v[7].as_str().map(str::to_string),
            state,
            full: v[9].as_bool()?,
            bookend: v[10].as_str().map(str::to_string),
        })
    }
}

/// One CSS text-shadow: offset down, blur radius (px), colour and alpha.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Shadow {
    dy: f32,
    blur: f32,
    rgb: [u8; 3],
    a: f32,
}

const fn sh(dy: f32, blur: f32, rgb: [u8; 3], a: f32) -> Shadow {
    Shadow { dy, blur, rgb, a }
}

/// Everything theme.css says about how a title or bookend name is lettered.
struct Lettering {
    size: f32,
    weight: u16,
    spacing_em: f32,
    spans: Vec<(String, [u8; 3])>,
    /// In CSS order: the first is on top.
    shadows: Vec<Shadow>,
    opacity: f32,
}

/// A bookend's lettering ink and opacity by style (the shelf's and the Settings swatch's).
pub fn bookend_ink(style: &str) -> ([u8; 3], f32) {
    match style {
        "walnut" => ([0xf1, 0xe3, 0xc8], 0.95),
        "divider" => ([0x2a, 0x24, 0x1a], 0.9),
        "brass" => ([0x3b, 0x2c, 0x0c], 0.9),
        "marble" => ([0x6d, 0x6a, 0x63], 0.95),
        "colour" => ([0xff, 0xff, 0xff], 0.95),
        "none" => ([0xff, 0xff, 0xff], 1.0),
        _ => ([0xff, 0xe3, 0xf2], 1.0),
    }
}

/// The colour the title's words are lettered in (its first span's), for the test port.
pub fn ink(spec: &TitleSpec) -> [u8; 3] {
    lettering(spec).spans.first().map_or(WHITE, |s| s.1)
}

fn lettering(spec: &TitleSpec) -> Lettering {
    if let Some(style) = &spec.bookend {
        // .gl-t.gl-bookend span and [data-bookend-style] (theme.css L76-98)
        let (ink, shadows, opacity, size) = match style.as_str() {
            "walnut" => ([0xf1, 0xe3, 0xc8], vec![sh(-1.0, 0.0, BLACK, 0.7), sh(1.0, 0.0, [255, 230, 190], 0.15)], 0.95, SIZE),
            "divider" => ([0x2a, 0x24, 0x1a], vec![], 0.9, SIZE),
            "brass" => ([0x3b, 0x2c, 0x0c], vec![sh(1.0, 0.0, [255, 236, 170], 0.6)], 0.9, SIZE),
            // theme.css says 11 px, but GlShelf.tsx's inline 13 px wins on the live wall
            "marble" => ([0x6d, 0x6a, 0x63], vec![], 0.95, SIZE),
            "colour" => (WHITE, vec![sh(1.0, 2.0, BLACK, 0.35)], 0.95, SIZE),
            _ => ([0xff, 0xe3, 0xf2], vec![sh(0.0, 2.0, WHITE, 1.0), sh(0.0, 6.0, PINK, 1.0), sh(0.0, 12.0, PINK, 1.0), sh(0.0, 22.0, PINK, 0.7)], 1.0, SIZE),
        };
        return Lettering { size, weight: 700, spacing_em: 0.14, spans: vec![(spec.text.clone(), ink)], shadows, opacity };
    }
    let lit = spec.state != TitleState::Normal;
    // .is-playing / .is-paused come last in theme.css, so they win the colour and the shadow.
    let (ink, shadows) = if lit {
        (ACCENT, vec![sh(0.0, 8.0, ACCENT, 0.7)])
    } else if spec.dark {
        ([0x14, 0x11, 0x0a], vec![sh(0.0, 1.0, WHITE, 0.9), sh(0.0, 3.0, WHITE, 0.55)])
    } else {
        (WHITE, vec![sh(0.0, 1.0, BLACK, 0.95), sh(1.0, 3.0, BLACK, 0.7)])
    };
    let mut spans = vec![(spec.text.clone(), ink)];
    // The badge rule comes after the star's: a podcast with both shows its badge.
    if let Some(b) = &spec.badge {
        spans.push((format!(" · {b}"), if spec.dark { DARK_GOLD } else { GOLD }));
    } else if spec.starred {
        spans.push((" ★".into(), GOLD));
    }
    let opacity = if spec.state == TitleState::Paused {
        0.7
    } else if spec.faded {
        0.45
    } else if spec.dark {
        0.92
    } else {
        0.95
    };
    Lettering { size: SIZE, weight: 400, spacing_em: 0.08, spans, shadows, opacity }
}

/// The whole line's length in logical px, as `render` lays it out (for the marquee: F-44's
/// scrollWidth). On the wall's own `Text`, so repeats come from its layout cache.
pub fn line_width(text: &mut Text, spec: &TitleSpec) -> f32 {
    let l = lettering(spec);
    let line: String = l.spans.iter().map(|(t, _)| t.as_str()).collect::<String>().to_uppercase();
    // estimated, not shaped: forty new titles come with every jump of the rail
    text.estimate_width(&line, &Style { size: l.size, weight: l.weight, letter_spacing_em: l.spacing_em, uppercase: false, colour: [1.0; 4], family: None })
}

/// The style of the plain letters shown until the baked title comes: its type, its ink and
/// its fade, without the shadow.
pub fn plain_style(spec: &TitleSpec) -> Style {
    let l = lettering(spec);
    let c = l.spans[0].1;
    Style { size: l.size, weight: l.weight, letter_spacing_em: l.spacing_em, uppercase: true, colour: [c[0] as f32 / 255.0, c[1] as f32 / 255.0, c[2] as f32 / 255.0, l.opacity], family: None }
}

/// How long the last baked titles took, ms (the bench reports them; bounded).
pub static RENDER_MS: std::sync::Mutex<std::collections::VecDeque<f32>> = std::sync::Mutex::new(std::collections::VecDeque::new());

/// As `render`, noting how long it took.
pub fn render_timed(text: &mut Text, spec: &TitleSpec) -> RgbaImage {
    let t = std::time::Instant::now();
    let img = render(text, spec);
    let mut v = RENDER_MS.lock().unwrap();
    v.push_back(t.elapsed().as_secs_f32() * 1000.0);
    while v.len() > 1024 {
        v.pop_front();
    }
    img
}

/// Draw the title: its letters and their CSS text-shadows, turned as the shelf reads it.
pub fn render(text: &mut Text, spec: &TitleSpec) -> RgbaImage {
    text.set_scale(spec.scale);
    let s = spec.scale;
    let l = lettering(spec);
    let style = Style { size: l.size, weight: l.weight, letter_spacing_em: l.spacing_em, uppercase: true, colour: [1.0; 4], family: None };
    let spans: Vec<(&str, [u8; 3])> = l.spans.iter().map(|(t, c)| (t.as_str(), *c)).collect();
    // a marquee's whole line, up to the longest picture the GPU takes
    let laid = text.layout_spans(&spans, &style, Some(if spec.full { MAX_LINE_PX / s } else { spec.len }));
    // Letters in their span's ink, emoji as they are (white parts of an emoji stay white).
    let ink = text.raster(&laid, WHITE);
    let ink_w = (laid.width * s).ceil() as u32;
    let box_w = (spec.len * s).round() as u32;
    let (w, h) = (if spec.full { box_w.max(ink_w).min(MAX_LINE_PX as u32) } else { box_w }, (TITLE_H * s).round() as u32);
    // Centred like the CSS box (see `ink_left`); a title longer than the box shows its start.
    let x0 = ink_left(w, ink_w) as i64 - text.raster_left as i64;
    let y0 = (h as i64 - ink.height() as i64) / 2;
    let mut letters = RgbaImage::new(w, h);
    imageops::replace(&mut letters, &ink, x0, y0);
    let mask: Vec<f32> = letters.pixels().map(|p| p[3] as f32 / 255.0).collect();
    // CSS blur radius B is a Gaussian of sigma B/2.
    let blurred: Vec<Vec<f32>> = l.shadows.iter().map(|d| blur(&mask, w, h, d.blur / 2.0 * s, d.dy * s)).collect();

    let mut out = RgbaImage::new(w, h);
    let raw = letters.as_raw();
    for (i, px) in out.pixels_mut().enumerate() {
        let mut c = [0f32; 3];
        let mut a = 0f32;
        let mut over = |rgb: [u8; 3], la: f32| {
            let oa = la + a * (1.0 - la);
            if oa > 0.0 {
                for k in 0..3 {
                    c[k] = (rgb[k] as f32 * la + c[k] * a * (1.0 - la)) / oa;
                }
            }
            a = oa;
        };
        for (d, b) in l.shadows.iter().zip(&blurred).rev() {
            over(d.rgb, (b[i] * d.a).min(1.0));
        }
        over([raw[i * 4], raw[i * 4 + 1], raw[i * 4 + 2]], mask[i]);
        // CSS opacity on the span fades the letters and their shadow as one (a missing album's .45
        // replaces the .95, it does not multiply it).
        *px = image::Rgba([c[0].round() as u8, c[1].round() as u8, c[2].round() as u8, (a * l.opacity * 255.0).round() as u8]);
    }
    match spec.rotate {
        Rotate::None => out,
        Rotate::Cw90 => imageops::rotate90(&out),
        Rotate::Ccw90 => imageops::rotate270(&out),
    }
}

/// Where along its length a baked title has anything in it (letters or shadow), as a share of
/// its length: the shelf draws only that, not the empty rest of the box (GPU fill on the Pi 4).
pub fn ink_span(img: &RgbaImage, rotate: Rotate) -> Option<(f32, f32)> {
    let (w, h) = img.dimensions();
    let along_x = rotate == Rotate::None;
    let len = if along_x { w } else { h };
    let inked = |i: u32| {
        if along_x {
            (0..h).any(|y| img.get_pixel(i, y)[3] > 0)
        } else {
            let row = &img.as_raw()[(i * w * 4) as usize..((i + 1) * w * 4) as usize];
            row.iter().skip(3).step_by(4).any(|a| *a > 0)
        }
    };
    let first = (0..len).find(|i| inked(*i))?;
    let last = (0..len).rev().find(|i| inked(*i))?;
    Some((first as f32 / len as f32, (last + 1) as f32 / len as f32))
}

/// Where a line `ink_w` device px long starts in a box `box_w` long: centred, rounded down; a
/// line longer than the box starts at its start. The shelf's plain letters use the same rule, so
/// a title does not shift when its baked picture replaces them.
pub fn ink_left(box_w: u32, ink_w: u32) -> u32 {
    box_w.saturating_sub(ink_w) / 2
}

/// A title that does not fit, sliding there and back (F-44 marquee).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Marquee {
    /// How far each way from the centre, px: the ends rest 4 px clear.
    pub travel: f32,
    /// One way, ms (about 28 px a second, never under 2.5 s).
    pub period_ms: f32,
}

/// The marquee for a line `overflow` px longer than its box; none for 6 px or less.
pub fn marquee(overflow: f32) -> Option<Marquee> {
    (overflow > 6.0).then(|| Marquee { travel: (overflow / 2.0).round() + 4.0, period_ms: (overflow / 28.0 * 1000.0).max(2500.0) })
}

/// The line's offset from centred at `t_ms` (a Web Animation from +travel to -travel, alternate,
/// ease-in-out, forever).
pub fn marquee_offset(m: &Marquee, t_ms: f64) -> f32 {
    // In f64: the wall runs for weeks, and f32 ms would step by 64 ms after one.
    let cycle = (t_ms / m.period_ms as f64).max(0.0);
    let n = cycle.floor();
    let f = (cycle - n) as f32;
    let p = if (n as u64).is_multiple_of(2) { f } else { 1.0 - f };
    m.travel * (1.0 - 2.0 * crate::anim::ease_in_out(p))
}

/// A Gaussian blur of a coverage mask (sigma in px), shifted down by `dy` px: a CSS shadow.
pub(crate) fn blur(mask: &[f32], w: u32, h: u32, sigma: f32, dy: f32) -> Vec<f32> {
    let (w, h) = (w as usize, h as usize);
    let r = (sigma * 3.0).ceil().max(1.0) as i64;
    let k: Vec<f32> = (-r..=r).map(|i| (-(i as f32).powi(2) / (2.0 * sigma * sigma).max(1e-3)).exp()).collect();
    let sum: f32 = k.iter().sum();
    let k: Vec<f32> = k.iter().map(|v| v / sum).collect();
    // Only the taps that land inside the picture (a wide glow on a 24 px title is mostly outside),
    // and no work on rows with no letters in them.
    let taps = |c: i64, n: usize| -> std::ops::Range<usize> { (r - c).max(0) as usize..((n as i64 - 1 - c + r).min(2 * r) + 1).max(0) as usize };
    let mut tmp = vec![0f32; w * h];
    for y in 0..h {
        let row = &mask[y * w..(y + 1) * w];
        if row.iter().all(|v| *v == 0.0) {
            continue;
        }
        for x in 0..w {
            let base = x as i64 - r;
            tmp[y * w + x] = taps(x as i64, w).map(|j| row[(base + j as i64) as usize] * k[j]).sum();
        }
    }
    let shift = dy.round() as i64;
    let mut out = vec![0f32; w * h];
    for y in 0..h {
        let c = y as i64 - shift;
        let base = c - r;
        for j in taps(c, h) {
            let src = &tmp[(base + j as i64) as usize * w..][..w];
            let kv = k[j];
            for (o, v) in out[y * w..(y + 1) * w].iter_mut().zip(src) {
                *o += v * kv;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(text: &str) -> TitleSpec {
        TitleSpec { text: text.into(), len: 300.0, scale: 1.0, ..TitleSpec::default() }
    }
    fn alpha_max(img: &RgbaImage) -> u8 {
        img.pixels().map(|p| p[3]).max().unwrap_or(0)
    }

    #[test]
    fn a_marquee_line_is_never_baked_longer_than_a_texture_may_be() {
        // the Pi 4 takes no texture past 4096 px a side; a longer one ends the wall
        let mut t = Text::new(2.0);
        let long = "Symphony No. 9 In D Minor ".repeat(30);
        let img = render(&mut t, &TitleSpec { full: true, scale: 2.0, ..spec(&long) });
        assert!(img.width() <= MAX_LINE_PX as u32 && img.width() > 3000, "{}", img.width());
        let img = render(&mut t, &TitleSpec { full: true, scale: 2.0, rotate: Rotate::Cw90, ..spec(&long) });
        assert!(img.height() <= MAX_LINE_PX as u32, "{}", img.height());
    }

    #[test]
    fn a_turned_title_is_tall_and_thin() {
        let mut t = Text::new(1.0);
        let img = render(&mut t, &TitleSpec { rotate: Rotate::Cw90, ..spec("Now Is The Time") });
        assert_eq!(img.dimensions(), (24, 300));
        let img = render(&mut t, &TitleSpec { rotate: Rotate::Ccw90, scale: 2.0, ..spec("Now Is The Time") });
        assert_eq!(img.dimensions(), (48, 600));
        assert_eq!(render(&mut t, &spec("x")).dimensions(), (300, 24));
    }

    #[test]
    fn a_light_title_is_white_letters_on_a_dark_shadow() {
        let mut t = Text::new(1.0);
        let img = render(&mut t, &spec("WWWW"));
        let brightest = img.pixels().filter(|p| p[3] > 200).map(|p| p[0]).max().unwrap();
        assert!(brightest > 240, "letters {brightest}");
        // around the letters, the shadow: dark and partly see-through
        assert!(img.pixels().any(|p| p[3] > 20 && p[3] < 200 && p[0] < 60), "no dark halo");
    }

    #[test]
    fn a_dark_title_is_dark_letters_in_a_white_glow() {
        let mut t = Text::new(1.0);
        let img = render(&mut t, &TitleSpec { dark: true, ..spec("WWWW") });
        assert!(img.pixels().any(|p| p[3] > 200 && p[0] < 60), "no dark letters");
        assert!(img.pixels().any(|p| p[3] > 20 && p[3] < 200 && p[0] > 200), "no white glow");
    }

    #[test]
    fn a_missing_album_is_faded() {
        let mut t = Text::new(1.0);
        let img = render(&mut t, &TitleSpec { faded: true, ..spec("WWWW") });
        assert!(alpha_max(&img) <= (0.45f32 * 255.0).round() as u8, "{}", alpha_max(&img));
    }

    #[test]
    fn a_short_title_is_centred_and_a_long_one_shows_its_start() {
        let mut t = Text::new(1.0);
        let first_ink = |img: &RgbaImage| (0..img.width()).find(|x| (0..img.height()).any(|y| img.get_pixel(*x, y)[3] > 128)).unwrap();
        let short = render(&mut t, &spec("ABC"));
        assert!(first_ink(&short) > 100, "short title not centred: {}", first_ink(&short));
        let long = render(&mut t, &spec(&"LONG TITLE ".repeat(10)));
        assert!(first_ink(&long) < 6, "long title should show its start: {}", first_ink(&long));
    }

    #[test]
    fn ids_change_with_anything_that_changes_the_picture() {
        let a = spec("A");
        let id = title_id(&a);
        assert_eq!(id, title_id(&a.clone()));
        for b in [
            TitleSpec { text: "B".into(), ..a.clone() },
            TitleSpec { dark: true, ..a.clone() },
            TitleSpec { faded: true, ..a.clone() },
            TitleSpec { rotate: Rotate::Cw90, ..a.clone() },
            TitleSpec { len: 299.0, ..a.clone() },
            TitleSpec { scale: 2.0, ..a.clone() },
            TitleSpec { starred: true, ..a.clone() },
            TitleSpec { badge: Some("6 new".into()), ..a.clone() },
            TitleSpec { state: TitleState::Playing, ..a.clone() },
            TitleSpec { state: TitleState::Paused, ..a.clone() },
            TitleSpec { full: true, ..a.clone() },
            TitleSpec { bookend: Some("neon".into()), ..a.clone() },
        ] {
            assert_ne!(id, title_id(&b));
        }
    }

    #[test]
    fn a_spec_survives_the_job_path() {
        let a = TitleSpec { rotate: Rotate::Ccw90, dark: true, ..spec("Björk — Homogenic") };
        assert_eq!(TitleSpec::from_path(&a.to_path()), Some(a));
        let b = TitleSpec { starred: true, badge: Some("3 new".into()), state: TitleState::Paused, full: true, bookend: Some("brass".into()), ..spec("Jazz") };
        assert_eq!(TitleSpec::from_path(&b.to_path()), Some(b));
        assert_eq!(TitleSpec::from_path("/api/art/spine/x"), None);
    }

    #[test]
    fn the_title_fades_as_one_with_its_shadow() {
        // CSS opacity on the span is group opacity: letters at full coverage are the ink at .95
        let mut t = Text::new(1.0);
        let img = render(&mut t, &TitleSpec { len: 120.0, ..spec("IIII") });
        let full = img.pixels().filter(|p| p[0] == 255 && p[1] == 255 && p[2] == 255).map(|p| p[3]).max().unwrap();
        assert_eq!(full, (0.95f32 * 255.0).round() as u8);
    }

    fn near(p: &image::Rgba<u8>, c: [u8; 3], tol: i32) -> bool {
        (0..3).all(|k| (p[k] as i32 - c[k] as i32).abs() <= tol)
    }

    #[test]
    fn a_starred_title_ends_in_a_gold_star() {
        let mut t = Text::new(1.0);
        let plain = render(&mut t, &spec("II"));
        let img = render(&mut t, &TitleSpec { starred: true, ..spec("II") });
        assert!(!plain.pixels().any(|p| p[3] > 200 && near(p, GOLD, 12)));
        let gold: Vec<u32> = img.enumerate_pixels().filter(|(_, _, p)| p[3] > 200 && near(p, GOLD, 12)).map(|(x, _, _)| x).collect();
        let white_right = img.enumerate_pixels().filter(|(_, _, p)| p[3] > 200 && p[0] > 200 && p[0] == p[1] && p[1] == p[2]).map(|(x, _, _)| x).max().unwrap();
        assert!(!gold.is_empty(), "no gold star");
        assert!(gold.iter().all(|x| *x > white_right), "the star comes after the title");
    }

    #[test]
    fn a_badge_follows_in_gold_and_dark_gold_on_pale() {
        let mut t = Text::new(1.0);
        let light = render(&mut t, &TitleSpec { badge: Some("6 new".into()), starred: true, ..spec("II") });
        assert!(light.pixels().any(|p| p[3] > 200 && near(p, GOLD, 12)));
        let dark = render(&mut t, &TitleSpec { badge: Some("6 new".into()), dark: true, ..spec("II") });
        assert!(dark.pixels().any(|p| p[3] > 200 && near(p, DARK_GOLD, 16)), "no dark gold");
        assert!(!dark.pixels().any(|p| p[3] > 200 && near(p, GOLD, 12)));
        // the badge is uppercased with the title, and replaces the star (theme.css order)
        let star_only = render(&mut t, &TitleSpec { starred: true, ..spec("II") });
        assert_ne!(light, star_only);
    }

    #[test]
    fn playing_and_paused_titles_are_green_paused_dimmer() {
        let mut t = Text::new(1.0);
        let playing = render(&mut t, &TitleSpec { state: TitleState::Playing, ..spec("IIII") });
        assert!(playing.pixels().any(|p| p[3] > 200 && near(p, ACCENT, 6)), "no accent letters");
        assert!(!playing.pixels().any(|p| p[3] > 100 && p[0] < 40 && p[1] < 40), "no dark shadow when lit");
        assert_eq!(alpha_max(&playing), (0.95f32 * 255.0).round() as u8);
        let paused = render(&mut t, &TitleSpec { state: TitleState::Paused, ..spec("IIII") });
        assert!(paused.pixels().any(|p| p[3] > 100 && near(p, ACCENT, 6)));
        assert_eq!(alpha_max(&paused), (0.7f32 * 255.0).round() as u8);
        let paused_missing = render(&mut t, &TitleSpec { state: TitleState::Paused, faded: true, ..spec("IIII") });
        assert_eq!(alpha_max(&paused_missing), (0.7f32 * 255.0).round() as u8, "paused wins over missing");
    }

    #[test]
    fn a_full_title_is_as_long_as_its_line() {
        let mut t = Text::new(1.0);
        let long = "A VERY LONG TITLE THAT WILL NOT FIT ".repeat(3);
        let clipped = render(&mut t, &TitleSpec { len: 100.0, ..spec(&long) });
        assert_eq!(clipped.width(), 100);
        let full = render(&mut t, &TitleSpec { len: 100.0, full: true, ..spec(&long) });
        assert!(full.width() > 600, "{}", full.width());
        let short = render(&mut t, &TitleSpec { len: 100.0, full: true, ..spec("AB") });
        assert_eq!(short.width(), 100, "never shorter than the box");
    }

    #[test]
    fn a_title_too_long_marquees_at_28px_a_second() {
        let m = marquee(300.0).unwrap();
        assert_eq!(m.travel, 154.0);
        assert!((m.period_ms - 10_714.286).abs() < 0.01, "{}", m.period_ms);
        assert_eq!(marquee(40.0).unwrap().period_ms, 2500.0);
        assert_eq!(marquee(6.0), None);
        assert_eq!(marquee(5.0), None);
        assert!(marquee(6.5).is_some());
    }

    #[test]
    fn the_marquee_holds_steady_after_a_month() {
        let m = marquee(300.0).unwrap();
        let month = 30.0 * 24.0 * 3600.0 * 1000.0;
        let base = (month / (2.0 * m.period_ms as f64)).floor() * 2.0 * m.period_ms as f64;
        for k in 1..20 {
            let t = k as f64 * 37.0;
            assert!((marquee_offset(&m, base + t) - marquee_offset(&m, t)).abs() < 0.01, "{t}");
        }
    }

    #[test]
    fn the_marquee_goes_there_and_back() {
        let m = marquee(300.0).unwrap();
        let p = m.period_ms as f64;
        assert!((marquee_offset(&m, 0.0) - 154.0).abs() < 1e-3);
        assert!((marquee_offset(&m, p) + 154.0).abs() < 1e-2);
        assert!((marquee_offset(&m, 2.0 * p) - 154.0).abs() < 1e-2);
        assert!(marquee_offset(&m, p / 2.0).abs() < 0.1);
        assert!((marquee_offset(&m, p * 0.25) - marquee_offset(&m, p * 1.75)).abs() < 1e-2, "back the way it came");
    }

    fn bookend(style: &str) -> RgbaImage {
        render(&mut Text::new(1.0), &TitleSpec { bookend: Some(style.into()), len: 160.0, ..spec("JAZZ") })
    }

    #[test]
    fn each_bookend_style_letters_its_name() {
        let neon = bookend("neon");
        assert!(neon.pixels().any(|p| p[3] > 220 && p[0] > 240 && p[2] > 200 && p[1] > 180), "pinkish-white letters");
        assert!(neon.pixels().any(|p| p[3] > 40 && p[0] > 200 && p[1] < 140 && p[2] > 120), "pink glow");
        let divider = bookend("divider");
        assert!(divider.pixels().filter(|p| p[3] > 200).all(|p| near(p, [0x2a, 0x24, 0x1a], 2)), "plain dark letters, no shadow");
        assert!(divider.pixels().any(|p| p[3] > 200));
        assert_eq!(alpha_max(&divider), (0.9f32 * 255.0).round() as u8);
        let walnut = bookend("walnut");
        assert!(walnut.pixels().any(|p| p[3] > 200 && near(p, [0xf1, 0xe3, 0xc8], 4)));
        let brass = bookend("brass");
        assert!(brass.pixels().any(|p| p[3] > 200 && near(p, [0x3b, 0x2c, 0x0c], 4)));
        let colour = bookend("colour");
        assert!(colour.pixels().any(|p| p[3] > 200 && near(p, WHITE, 4)));
    }

    #[test]
    fn marble_names_are_the_same_size_as_the_rest() {
        // theme.css asks 11 px for marble, but GlShelf.tsx writes 13 px inline on every title span,
        // which wins: the live wall shows 13 px (review B)
        let ink_h = |img: &RgbaImage| (0..img.height()).filter(|y| (0..img.width()).any(|x| img.get_pixel(x, *y)[3] > 128)).count();
        assert_eq!(ink_h(&bookend("marble")), ink_h(&bookend("divider")));
    }

    #[test]
    fn bookend_names_are_bold() {
        let ink = |img: &RgbaImage| img.pixels().filter(|p| p[3] > 128).count();
        let spine = render(&mut Text::new(1.0), &TitleSpec { len: 160.0, ..spec("JAZZ") });
        let named = bookend("colour");
        assert!(ink(&named) > ink(&spine), "{} vs {}", ink(&named), ink(&spine));
    }

    #[test]
    fn a_short_title_has_ink_only_in_the_middle_of_its_box() {
        let mut t = Text::new(1.0);
        let img = render(&mut t, &TitleSpec { rotate: Rotate::Cw90, ..spec("19") });
        let (a, b) = ink_span(&img, Rotate::Cw90).unwrap();
        assert!(a > 0.4 && b < 0.6 && b > a, "{a}..{b}");
        let wide = render(&mut t, &spec("19"));
        let (c, d) = ink_span(&wide, Rotate::None).unwrap();
        assert!((c - a).abs() < 0.02 && (d - b).abs() < 0.02, "the same along either way");
        assert_eq!(ink_span(&RgbaImage::new(24, 300), Rotate::Cw90), None);
    }
}
