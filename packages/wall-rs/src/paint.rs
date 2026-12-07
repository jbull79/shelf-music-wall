//! Pictures the wall makes itself, and the shapes it draws as plain quads (inventory F-41..F-43):
//! playlist mosaics and station logos are composited on a worker; bookend faces and the board's
//! shade are shape data, as the web wall's bookendStyles.ts, drawn straight onto the GPU.

use crate::art::{Fetch, Job, Make, Miss};
use crate::server::http::HttpError;
use image::{imageops, RgbaImage};
use std::sync::Arc;

/// Each band of a mosaic: a 128 px square centre-crop (pixiRenderer.ts ensureMosaic).
const CELL: u32 = 128;
const MOSAIC_MAX: usize = 5;

/// Up to five covers stacked top to bottom, each its largest centred square at 128×128. A cover that
/// failed is left out (the strip is shorter, as the web's `ok` filter); none at all is None, and the
/// spine keeps its grey placeholder. The quad stretches the strip onto the spine.
pub fn mosaic(covers: &[Option<RgbaImage>]) -> Option<RgbaImage> {
    let ok: Vec<&RgbaImage> = covers.iter().take(MOSAIC_MAX).flatten().collect();
    if ok.is_empty() {
        return None;
    }
    let mut out = RgbaImage::new(CELL, CELL * ok.len() as u32);
    for (i, img) in ok.iter().enumerate() {
        let sq = square(img, CELL);
        imageops::replace(&mut out, &sq, 0, (i as u32 * CELL) as i64);
    }
    Some(out)
}

/// What a jewel cover's gaps and empty cells show (theme.css `.album-cover` background).
const GROUND: [u8; 4] = [0x16, 0x16, 0x1a, 255];

/// `img` filling `w`×`h` as CSS `object-fit: cover` does: its largest centred region of that shape.
/// A picture's path, to be cropped to its box as `object-fit: cover` crops it.
pub fn fit_path(path: &str) -> String {
    format!("fit:{path}")
}

fn cover_fit(img: &RgbaImage, w: u32, h: u32) -> RgbaImage {
    let (w, h) = (w.max(1), h.max(1));
    let (iw, ih) = img.dimensions();
    let s = (w as f32 / iw.max(1) as f32).max(h as f32 / ih.max(1) as f32);
    let cw = ((w as f32 / s).round() as u32).clamp(1, iw.max(1));
    let ch = ((h as f32 / s).round() as u32).clamp(1, ih.max(1));
    let crop = imageops::crop_imm(img, (iw.saturating_sub(cw)) / 2, (ih.saturating_sub(ch)) / 2, cw, ch).to_image();
    resize(&crop, w, h)
}

/// A playlist's (or Top 20's) open front: its first four covers in a 2×2 grid, 2 CSS px apart, each
/// filling its cell; rows share the height, so one cover is the left half and three leave the last
/// cell empty (theme.css `.cover-front.mosaic`, F1.6). `px` is the side in device px.
pub fn mosaic_cover(imgs: &[RgbaImage], px: u32, scale: f32) -> RgbaImage {
    let mut out = RgbaImage::from_pixel(px, px, image::Rgba(GROUND));
    let n = imgs.len().min(4);
    if n == 0 || px == 0 {
        return out;
    }
    let gap = (2.0 * scale).round() as u32;
    let rows = n.div_ceil(2) as u32;
    let left_w = px.saturating_sub(gap) / 2;
    let row_h = px.saturating_sub(gap * (rows - 1)) / rows;
    for (i, img) in imgs.iter().take(4).enumerate() {
        let (c, r) = ((i % 2) as u32, (i / 2) as u32);
        let x = if c == 0 { 0 } else { left_w + gap };
        let w = if c == 0 { left_w } else { px - x };
        let y = r * (row_h + gap);
        let h = if r + 1 == rows { px - y } else { row_h };
        imageops::replace(&mut out, &cover_fit(img, w, h), x as i64, y as i64);
    }
    out
}

/// The open case's spine face for a mosaic: the same covers stacked top to bottom, equal heights,
/// 1 CSS px apart (theme.css `.cover-spine.mosaic`).
pub fn mosaic_strip(imgs: &[RgbaImage], w: u32, h: u32, scale: f32) -> RgbaImage {
    let mut out = RgbaImage::from_pixel(w, h, image::Rgba(GROUND));
    let n = imgs.len().min(4) as u32;
    if n == 0 || w == 0 || h == 0 {
        return out;
    }
    let gap = scale.round().max(1.0) as u32;
    let each = h.saturating_sub(gap * (n - 1)) / n;
    for (i, img) in imgs.iter().take(4).enumerate() {
        let y = i as u32 * (each + gap);
        let hh = if i as u32 + 1 == n { h - y } else { each };
        imageops::replace(&mut out, &cover_fit(img, w, hh), 0, y as i64);
    }
    out
}

/// A nameless sleeve (F1.6 `drawn`): the seeded gradient at 170° from hsl(h 42% 34%) to
/// hsl(h+24 38% 18%), the name centred in white at 46/700, line-height 1.15, inside 12% padding,
/// with its `0 2px 12px rgba(0,0,0,.6)` shadow. `side_css` CSS px square at `scale`.
pub fn drawn_sleeve(seed: &str, title: &str, side_css: f32, scale: f32, text: &mut crate::text::Text) -> RgbaImage {
    use crate::look::{hsl, seeded_hue};
    let px = (side_css * scale).round().max(1.0) as u32;
    let h = seeded_hue(seed) as f32;
    let (a, b) = (hsl(h, 0.42, 0.34), hsl(h + 24.0, 0.38, 0.18));
    // CSS gradient line for 170deg: direction (sin, -cos) with y down, length |w sin| + |h cos|
    let (sx, sy) = (170f32.to_radians().sin(), -(170f32.to_radians().cos()));
    let len = px as f32 * (sx.abs() + sy.abs());
    let half = px as f32 / 2.0;
    let mut out = RgbaImage::from_fn(px, px, |x, y| {
        let t = (((x as f32 + 0.5 - half) * sx + (y as f32 + 0.5 - half) * sy) / len + 0.5).clamp(0.0, 1.0);
        let mix = |k: usize| (a[k] as f32 + (b[k] as f32 - a[k] as f32) * t).round() as u8;
        image::Rgba([mix(0), mix(1), mix(2), 255])
    });
    if title.trim().is_empty() {
        return out;
    }
    text.set_scale(scale);
    let style = crate::text::Style { size: 46.0, weight: 700, letter_spacing_em: 0.0, uppercase: false, colour: [1.0; 4], family: None };
    let lines = crate::ui::wrap(text, &[(title, style)], side_css * 0.76);
    let line_h = 46.0 * 1.15;
    let top = (side_css - line_h * lines.len() as f32) / 2.0;
    let mut letters = RgbaImage::new(px, px);
    for (i, words) in lines.iter().enumerate() {
        let line: Vec<&str> = words.iter().map(|w| w.0.as_str()).collect();
        let laid = text.layout(&line.join(" "), &style, None);
        let ink = text.raster(&laid, [255, 255, 255]);
        let x = ((px as f32 - laid.width * scale) / 2.0).round() as i64 - text.raster_left as i64;
        let y = ((top + line_h * i as f32) * scale + (line_h * scale - ink.height() as f32) / 2.0).round() as i64;
        imageops::overlay(&mut letters, &ink, x, y);
    }
    let mask: Vec<f32> = letters.pixels().map(|p| p[3] as f32 / 255.0).collect();
    let shadow = crate::titles::blur(&mask, px, px, 6.0 * scale, 2.0 * scale);
    for (i, p) in out.pixels_mut().enumerate() {
        let (sa, la) = ((shadow[i] * 0.6).min(1.0), mask[i]);
        for k in 0..3 {
            let under = p[k] as f32 * (1.0 - sa);
            p[k] = (under * (1.0 - la) + 255.0 * la).round() as u8;
        }
    }
    out
}

/// A station's spine at `w`×`h` px (ensureLogo): twice the spine's width for a crisp logo, the
/// spine's own proportions so the stretch does not squash it; filled with the average of the logo's
/// four corners (read off an 8×8 thumbnail), the logo's largest centred square at the top, 10 % in.
pub fn logo(img: &RgbaImage, w: u32, h: u32) -> RgbaImage {
    let cw = (w * 2).max(1);
    let ch = cw.max(((cw as f32 * h as f32) / w.max(1) as f32).round() as u32);
    let thumb = resize(img, 8, 8);
    let corners = [thumb.get_pixel(0, 0), thumb.get_pixel(7, 0), thumb.get_pixel(0, 7), thumb.get_pixel(7, 7)];
    let avg = |k: usize| {
        // A canvas keeps a fully clear pixel as black: a transparent corner reads as 0.
        let sum: u32 = corners.iter().map(|p| if p[3] == 0 { 0 } else { p[k] as u32 }).sum();
        (sum as f32 / 4.0).round() as u8
    };
    let mut out = RgbaImage::from_pixel(cw, ch, image::Rgba([avg(0), avg(1), avg(2), 255]));
    let pad = (cw as f32 * 0.1).round() as u32;
    let size = cw.saturating_sub(pad * 2).max(1);
    imageops::overlay(&mut out, &square(img, size), pad as i64, pad as i64);
    out
}

/// The largest centred square of `img`, resized to `side`.
fn square(img: &RgbaImage, side: u32) -> RgbaImage {
    let (w, h) = img.dimensions();
    let s = w.min(h).max(1);
    let crop = imageops::crop_imm(img, (w - s.min(w)) / 2, (h - s.min(h)) / 2, s.min(w), s.min(h)).to_image();
    if crop.dimensions() == (side, side) {
        return crop;
    }
    resize(&crop, side, side)
}

/// Resized as a canvas does, with alpha premultiplied: the colour hidden in a logo's clear pixels
/// must not bleed into its edges.
fn resize(img: &RgbaImage, w: u32, h: u32) -> RgbaImage {
    if img.pixels().all(|p| p[3] == 255) {
        return imageops::resize(img, w, h, imageops::FilterType::Triangle);
    }
    let pre = image::ImageBuffer::<image::Rgba<f32>, Vec<f32>>::from_fn(img.width(), img.height(), |x, y| {
        let p = img.get_pixel(x, y);
        let a = p[3] as f32 / 255.0;
        image::Rgba([p[0] as f32 * a, p[1] as f32 * a, p[2] as f32 * a, a])
    });
    let small = imageops::resize(&pre, w, h, imageops::FilterType::Triangle);
    RgbaImage::from_fn(w, h, |x, y| {
        let p = small.get_pixel(x, y);
        let a = p[3].clamp(0.0, 1.0);
        let un = |c: f32| if a > 0.0 { (c / a).round().clamp(0.0, 255.0) as u8 } else { 0 };
        image::Rgba([un(p[0]), un(p[1]), un(p[2]), (a * 255.0).round() as u8])
    })
}

/// One flat-coloured piece of a bookend or board: four corners in the order a `Quad` takes them
/// (top-left, top-right, bottom-left, bottom-right), a colour, its alpha and rounded corners.
#[derive(Clone, Debug, PartialEq)]
pub struct Shape {
    pub corners: [[f32; 2]; 4],
    pub colour: [u8; 3],
    pub alpha: f32,
    pub radius: f32,
}

/// A bookend's face, origin at the foot's centre, y up the screen negative (bookendStyles.ts).
#[derive(Clone, Debug, PartialEq)]
pub struct Face {
    pub shapes: Vec<Shape>,
    /// Height, from the board up, of the part the name is written on.
    pub label_h: f32,
}

fn rgb(c: u32) -> [u8; 3] {
    [(c >> 16) as u8, (c >> 8) as u8, c as u8]
}

fn rect(x: f32, y: f32, w: f32, h: f32, colour: u32, alpha: f32, radius: f32) -> Shape {
    Shape { corners: [[x, y], [x + w, y], [x, y + h], [x + w, y + h]], colour: rgb(colour), alpha, radius }
}

/// A convex four-point outline, its points in order round the edge from the top-left.
fn poly(p: [f32; 8], colour: u32, alpha: f32) -> Shape {
    Shape { corners: [[p[0], p[1]], [p[2], p[3]], [p[6], p[7]], [p[4], p[5]]], colour: rgb(colour), alpha, radius: 0.0 }
}

/// The colour block's palette: strong, distinct, and all dark enough for white lettering.
const PALETTE: [u32; 8] = [0xc0392b, 0x2e86c1, 0x27ae60, 0x8e44ad, 0xd35400, 0x16a085, 0xb7950b, 0xc2185b];

/// bookendStyles.ts `hash`: over UTF-16 code units, as charCodeAt.
fn name_hash(s: &str) -> u32 {
    s.encode_utf16().fold(0u32, |h, c| h.wrapping_mul(31).wrapping_add(c as u32))
}

/// One bookend's face for a style, a spine height and the spine width in play (F-43). "none" and
/// anything unknown draw as neon, as the web does; the wall leaves "none" bookends out before this.
pub fn bookend_face(style: &str, h: f32, name: &str, spine_w: f32) -> Face {
    let hw = spine_w / 2.0;
    match style {
        "walnut" => {
            let bh = h * 0.62;
            Face {
                shapes: vec![
                    // bookendStyles.ts lists it from the foot; the same outline, started top-left
                    poly([-hw, -bh * 0.82, hw, -bh, hw, 0.0, -hw, 0.0], 0x4a2c17, 1.0),
                    rect(-hw + 8.0, -bh * 0.8, 10.0, bh * 0.8, 0x6b4226, 0.55, 0.0),
                    rect(hw - 14.0, -bh * 0.95, 6.0, bh * 0.95, 0x5c3820, 0.5, 0.0),
                    poly([-hw, -bh * 0.82, hw, -bh, hw, -bh + 3.0, -hw, -bh * 0.82 + 3.0], 0x8a5a36, 1.0),
                ],
                label_h: bh * 0.82,
            }
        }
        "divider" => {
            let card = h * 0.88;
            Face {
                shapes: vec![
                    rect(-hw, -card, spine_w, card, 0xefe6d2, 1.0, 2.0),
                    rect(-hw + 6.0, -h, spine_w - 12.0, h - card + 2.0, 0xf2c230, 1.0, 2.0),
                    rect(hw - 3.0, -card, 3.0, card, 0xd6ccb4, 1.0, 0.0),
                ],
                label_h: card,
            }
        }
        "brass" => {
            let ph = h * 0.8;
            let w = spine_w - 10.0;
            Face {
                shapes: vec![
                    rect(-w / 2.0, -ph, w, ph, 0xa8842f, 1.0, 3.0),
                    rect(-w / 2.0 + 6.0, -ph, 7.0, ph, 0xf0d78a, 0.75, 0.0),
                    rect(-w / 2.0 + 15.0, -ph, 3.0, ph, 0xe2c26a, 0.5, 0.0),
                    rect(w / 2.0 - 4.0, -ph, 4.0, ph, 0x6e5320, 0.8, 0.0),
                ],
                label_h: ph,
            }
        }
        "marble" => {
            let plinth = 6.0;
            let bh = h * 0.42;
            Face {
                shapes: vec![
                    rect(-hw - 3.0, -plinth, spine_w + 6.0, plinth, 0xb8b5ae, 1.0, 0.0),
                    rect(-hw, -bh, spine_w, bh - plinth, 0xeceae4, 1.0, 0.0),
                    poly([-hw, -bh * 0.7, hw, -bh * 0.35, hw, -bh * 0.33, -hw, -bh * 0.68], 0xc9c5bc, 0.8),
                    poly([-hw + 10.0, -bh, hw - 6.0, -bh * 0.55, hw - 6.0, -bh * 0.53, -hw + 10.0, -bh + 2.0], 0xd8d4cc, 0.7),
                ],
                label_h: bh - plinth,
            }
        }
        "colour" => {
            let bh = h * 0.9;
            let c = PALETTE[(name_hash(name) % PALETTE.len() as u32) as usize];
            Face { shapes: vec![rect(-hw, -bh, spine_w, bh, c, 1.0, 2.0), rect(-hw, -bh, spine_w, 4.0, 0xffffff, 0.18, 0.0)], label_h: bh }
        }
        _ => {
            let bh = h * 0.92;
            let t = 2.0;
            let pink = 0xff3fa4;
            Face {
                shapes: vec![
                    rect(-hw, -bh, spine_w, bh, 0x0b0b10, 1.0, 3.0),
                    rect(-hw + 3.0, -bh + 3.0, spine_w - 6.0, t, pink, 0.85, 0.0),
                    rect(-hw + 3.0, -5.0, spine_w - 6.0, t, pink, 0.85, 0.0),
                    rect(-hw + 3.0, -bh + 3.0, t, bh - 6.0, pink, 0.85, 0.0),
                    rect(hw - 3.0 - t, -bh + 3.0, t, bh - 6.0, pink, 0.85, 0.0),
                ],
                label_h: bh,
            }
        }
    }
}

/// The wood photo for a board material (F-42): white is whitewashed maple; "none" has no board.
pub fn board_wood(material: &str) -> Option<&'static str> {
    match material {
        "none" => None,
        "pine" => Some("pine"),
        "maple" | "white" => Some("maple"),
        _ => Some("oak"),
    }
}

/// The wood's tile scale on the board (F-42).
pub const BOARD_TILE_SCALE: f32 = 0.13;

/// What is laid over a `w`×`h` board's wood, origin at its top-left (drawBoards): white's whitewash,
/// then for every material a 3 px light top edge and a 7 px shadowed foot. "none": nothing.
pub fn board_shade(material: &str, w: f32, h: f32) -> Vec<Shape> {
    if board_wood(material).is_none() {
        return vec![];
    }
    let mut s = vec![];
    if material == "white" {
        s.push(rect(0.0, 0.0, w, h, 0xf3f1ea, 0.6, 0.0));
    }
    s.push(rect(0.0, 0.0, w, 3.0, 0xffffff, 0.22, 0.0));
    s.push(rect(0.0, h - 7.0, w, 7.0, 0x000000, 0.45, 0.0));
    s
}

/// The recipe path for a mosaic picture job: its cover paths, one per line.
pub fn mosaic_path(covers: &[String]) -> String {
    format!("mosaic:{}", covers.join("\n"))
}

/// The recipe path for a station logo job; the job's size is the spine's, in device px.
pub fn logo_path(cover: &str) -> String {
    format!("logo:{cover}")
}

fn miss(e: &HttpError) -> Miss {
    let soon = matches!(e, HttpError::Transport(_)) || matches!(e, HttpError::Status(s) if *s >= 500);
    Miss { why: e.to_string(), soon }
}

fn not_a_picture() -> Miss {
    Miss { why: "not a picture the wall can show".into(), soon: false }
}

/// How the spine pictures are made: a mosaic or logo recipe is fetched and composited here; any
/// other path is fetched and decoded as before (art.rs).
pub fn make(fetch: Fetch) -> Make {
    Arc::new(move |job: &Job| {
        if let Some(list) = job.path.strip_prefix("mosaic:") {
            if list.is_empty() {
                return Err(Miss { why: "a mosaic of no covers".into(), soon: false });
            }
            let mut why: Option<Miss> = None;
            let covers: Vec<Option<RgbaImage>> = list
                .split('\n')
                .take(MOSAIC_MAX)
                .map(|p| match fetch(p) {
                    Ok(b) => crate::art::decode(&b, 0, 0),
                    Err(e) => {
                        // any cover that may come back soon makes the whole picture worth trying soon
                        let m = miss(&e);
                        if why.as_ref().is_none_or(|w| !w.soon) {
                            why = Some(m);
                        }
                        None
                    }
                })
                .collect();
            return mosaic(&covers).ok_or_else(|| why.unwrap_or_else(not_a_picture));
        }
        // a playlist's open case: its 2×2 front or its spine strip (views::face_jobs)
        for (prefix, strip) in [("mosaic-cover:", false), ("mosaic-strip:", true)] {
            if let Some(rest) = job.path.strip_prefix(prefix) {
                let mut lines = rest.split('\n');
                let scale: f32 = lines.next().and_then(|s| s.parse().ok()).unwrap_or(1.0);
                let mut why: Option<Miss> = None;
                let imgs: Vec<RgbaImage> = lines
                    .take(4)
                    .filter_map(|p| match fetch(p) {
                        Ok(b) => crate::art::decode(&b, 0, 0),
                        Err(e) => {
                            why.get_or_insert(miss(&e));
                            None
                        }
                    })
                    .collect();
                if imgs.is_empty() {
                    return Err(why.unwrap_or_else(not_a_picture));
                }
                return Ok(if strip { mosaic_strip(&imgs, job.w, job.h, scale) } else { mosaic_cover(&imgs, job.w, scale) });
            }
        }
        if let Some(p) = job.path.strip_prefix("fit:") {
            // object-fit: cover — the box's shape cropped from the middle, then sized (review C)
            let b = fetch(p).map_err(|e| miss(&e))?;
            let img = crate::art::decode(&b, 0, 0).ok_or_else(not_a_picture)?;
            return Ok(cover_fit(&img, job.w, job.h));
        }
        if let Some(p) = job.path.strip_prefix("ambient:") {
            // the playing sleeve's colour, as a 1×1 picture (overlays/ambient.rs)
            let b = fetch(p).map_err(|e| miss(&e))?;
            let img = crate::art::decode(&b, 0, 0).ok_or_else(not_a_picture)?;
            let [r, g, bl] = crate::overlays::ambient::colour_of(&img).ok_or_else(not_a_picture)?;
            return Ok(RgbaImage::from_pixel(1, 1, image::Rgba([r, g, bl, 255])));
        }
        if let Some(name) = job.path.strip_prefix("board:") {
            let bytes: &[u8] = match name {
                "oak" => include_bytes!("../assets/boards/oak.jpg"),
                "pine" => include_bytes!("../assets/boards/pine.jpg"),
                _ => include_bytes!("../assets/boards/maple.jpg"),
            };
            return crate::art::decode(bytes, 0, 0).ok_or_else(not_a_picture);
        }
        if let Some(p) = job.path.strip_prefix("logo:") {
            let b = fetch(p).map_err(|e| miss(&e))?;
            let img = crate::art::decode(&b, 0, 0).ok_or_else(not_a_picture)?;
            return Ok(logo(&img, job.w, job.h));
        }
        let b = fetch(&job.path).map_err(|e| miss(&e))?;
        crate::art::decode(&b, job.w, job.h).ok_or_else(not_a_picture)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn solid(w: u32, h: u32, c: [u8; 4]) -> RgbaImage {
        RgbaImage::from_pixel(w, h, Rgba(c))
    }

    const R: [u8; 4] = [255, 0, 0, 255];
    const G: [u8; 4] = [0, 255, 0, 255];
    const B: [u8; 4] = [0, 0, 255, 255];
    const W: [u8; 4] = [255, 255, 255, 255];
    const GROUND: [u8; 4] = [0x16, 0x16, 0x1a, 255];

    #[test]
    fn a_mosaic_cover_is_four_with_2px_gaps() {
        // theme.css .cover-front.mosaic: a 2x2 grid, gap 2px, on #16161a; each cover fills its cell
        let imgs = [solid(40, 30, R), solid(30, 30, G), solid(30, 30, B), solid(30, 40, W)];
        let img = mosaic_cover(&imgs, 202, 1.0);
        assert_eq!(img.dimensions(), (202, 202));
        assert_eq!(img.get_pixel(50, 50).0, R);
        assert_eq!(img.get_pixel(151, 50).0, G);
        assert_eq!(img.get_pixel(50, 151).0, B);
        assert_eq!(img.get_pixel(151, 151).0, W);
        assert_eq!(img.get_pixel(100, 50).0, GROUND, "the gap");
        assert_eq!(mosaic_cover(&imgs, 404, 2.0).get_pixel(201, 50).0, GROUND, "the gap is 2 CSS px");
    }

    #[test]
    fn a_short_mosaic_leaves_its_cells_empty() {
        // one cover: the left cell, the whole height (grid-auto-rows 1fr); three: the last cell empty
        let one = mosaic_cover(&[solid(30, 30, R)], 202, 1.0);
        assert_eq!((one.get_pixel(50, 180).0, one.get_pixel(150, 100).0), (R, GROUND));
        let two = mosaic_cover(&[solid(30, 30, R), solid(30, 30, G)], 202, 1.0);
        assert_eq!((two.get_pixel(50, 180).0, two.get_pixel(150, 180).0), (R, G));
        let three = mosaic_cover(&[solid(30, 30, R), solid(30, 30, G), solid(30, 30, B)], 202, 1.0);
        assert_eq!((three.get_pixel(50, 151).0, three.get_pixel(151, 151).0), (B, GROUND));
    }

    #[test]
    fn a_mosaic_strip_stacks_them_with_1px_gaps() {
        let img = mosaic_strip(&[solid(30, 30, R), solid(30, 30, G)], 10, 31, 1.0);
        assert_eq!(img.dimensions(), (10, 31));
        assert_eq!((img.get_pixel(5, 7).0, img.get_pixel(5, 15).0, img.get_pixel(5, 23).0), (R, GROUND, G));
    }

    #[test]
    fn a_drawn_sleeve_is_the_seeded_gradient_with_its_title() {
        let mut t = crate::text::Text::new(1.0);
        let img = drawn_sleeve("playlist:1", "Play Queue", 300.0, 1.0, &mut t);
        assert_eq!(img.dimensions(), (300, 300));
        let h = crate::look::seeded_hue("playlist:1") as f32;
        let near = |p: [u8; 4], c: [u8; 3]| (0..3).all(|k| (p[k] as i32 - c[k] as i32).abs() <= 6);
        // 170deg: the top-left corner is the gradient's start, the bottom-right its end
        assert!(near(img.get_pixel(0, 0).0, crate::look::hsl(h, 0.42, 0.34)), "{:?}", img.get_pixel(0, 0));
        assert!(near(img.get_pixel(299, 299).0, crate::look::hsl(h + 24.0, 0.38, 0.18)), "{:?}", img.get_pixel(299, 299));
        // the name in white across the middle, shadowed
        let bright = (0..300).flat_map(|x| (120..180).map(move |y| (x, y))).filter(|&(x, y)| img.get_pixel(x, y)[0] > 240 && img.get_pixel(x, y)[2] > 240).count();
        assert!(bright > 200, "{bright} white pixels");
        assert!(img.pixels().all(|p| p[3] == 255), "a sleeve is opaque");
    }

    #[test]
    fn a_mosaic_of_four_is_four_squares_stacked() {
        let cs = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]];
        // a wide cover: only its centre square is used, so its red edges never show
        let mut wide = solid(300, 100, [9, 9, 9, 255]);
        for y in 0..100 {
            for x in 100..200 {
                wide.put_pixel(x, y, Rgba(cs[0]));
            }
        }
        let covers = vec![Some(wide), Some(solid(64, 64, cs[1])), Some(solid(200, 200, cs[2])), Some(solid(128, 128, cs[3]))];
        let m = mosaic(&covers).unwrap();
        assert_eq!(m.dimensions(), (128, 512));
        for (i, c) in cs.iter().enumerate() {
            assert_eq!(m.get_pixel(64, i as u32 * 128 + 64).0, *c, "band {i}");
        }
        assert_eq!(m.get_pixel(2, 64).0, cs[0], "centre crop, not the edges");
    }

    #[test]
    fn a_mosaic_with_gaps_keeps_the_rest() {
        let covers = vec![None, Some(solid(10, 10, [0, 255, 0, 255])), None, Some(solid(10, 10, [0, 0, 255, 255]))];
        let m = mosaic(&covers).unwrap();
        assert_eq!(m.dimensions(), (128, 256));
        assert_eq!(m.get_pixel(64, 64).0, [0, 255, 0, 255]);
        assert_eq!(m.get_pixel(64, 192).0, [0, 0, 255, 255]);
    }

    #[test]
    fn a_mosaic_takes_five_at_most() {
        let covers: Vec<_> = (0..7).map(|_| Some(solid(4, 4, [1, 2, 3, 255]))).collect();
        assert_eq!(mosaic(&covers).unwrap().height(), 5 * 128);
    }

    #[test]
    fn a_mosaic_with_nothing_is_none() {
        assert!(mosaic(&[None, None]).is_none());
        assert!(mosaic(&[]).is_none());
    }

    #[test]
    fn a_logo_sits_at_the_top_on_its_corner_colour() {
        let mut img = solid(100, 100, [0, 200, 0, 255]);
        for y in 30..70 {
            for x in 30..70 {
                img.put_pixel(x, y, Rgba([255, 255, 255, 255]));
            }
        }
        let out = logo(&img, 20, 100);
        assert_eq!(out.dimensions(), (40, 200));
        assert_eq!(out.get_pixel(1, 1).0, [0, 200, 0, 255], "padding is the corner colour");
        assert_eq!(out.get_pixel(20, 20).0, [255, 255, 255, 255], "the logo's middle, at the top");
        assert_eq!(out.get_pixel(20, 120).0, [0, 200, 0, 255], "below the logo");
    }

    #[test]
    fn a_wide_logo_is_its_centre_square_and_a_short_spine_is_square() {
        let out = logo(&solid(300, 100, [10, 20, 30, 255]), 30, 20);
        assert_eq!(out.dimensions(), (60, 60));
    }

    #[test]
    fn a_transparent_logo_corner_reads_as_black() {
        let mut img = solid(16, 16, [255, 255, 255, 0]);
        img.put_pixel(8, 8, Rgba([255, 0, 0, 255]));
        assert_eq!(logo(&img, 10, 10).get_pixel(0, 0).0, [0, 0, 0, 255]);
    }

    fn colours(f: &Face) -> Vec<[u8; 3]> {
        f.shapes.iter().map(|s| s.colour).collect()
    }

    #[test]
    fn each_bookend_style_is_drawn_in_its_colours() {
        let f = |s: &str| bookend_face(s, 200.0, "Comedy", 40.0);
        assert_eq!(colours(&f("walnut"))[0], [0x4a, 0x2c, 0x17]);
        assert_eq!(colours(&f("divider"))[..2], [[0xef, 0xe6, 0xd2], [0xf2, 0xc2, 0x30]]);
        assert_eq!(colours(&f("brass"))[0], [0xa8, 0x84, 0x2f]);
        assert_eq!(colours(&f("marble"))[1], [0xec, 0xea, 0xe4]);
        let neon = f("neon");
        assert_eq!(neon.shapes[0].colour, [0x0b, 0x0b, 0x10]);
        assert!(neon.shapes[1..].iter().all(|s| s.colour == [0xff, 0x3f, 0xa4] && s.alpha == 0.85));
        assert_eq!(colours(&f("colour"))[0], [0x2e, 0x86, 0xc1], "PALETTE[hash(\"Comedy\") % 8] = 1");
        assert_eq!(colours(&bookend_face("colour", 200.0, "News", 40.0))[0], [0x8e, 0x44, 0xad]);
        assert_eq!(f("none"), neon, "none and unknown draw as neon");
        assert_eq!(f("bogus"), neon);
    }

    #[test]
    fn bookend_label_heights_follow_the_style() {
        let h = 200.0;
        let lh = |s: &str| bookend_face(s, h, "x", 40.0).label_h;
        assert!((lh("walnut") - h * 0.62 * 0.82).abs() < 1e-3);
        assert!((lh("divider") - h * 0.88).abs() < 1e-3);
        assert!((lh("brass") - h * 0.8).abs() < 1e-3);
        assert!((lh("marble") - (h * 0.42 - 6.0)).abs() < 1e-3);
        assert!((lh("colour") - h * 0.9).abs() < 1e-3);
        assert!((lh("neon") - h * 0.92).abs() < 1e-3);
    }

    #[test]
    fn the_walnut_wedge_slopes_up_to_the_right() {
        let w = &bookend_face("walnut", 100.0, "", 40.0).shapes[0];
        // top-left, top-right, bottom-left, bottom-right
        assert_eq!(w.corners, [[-20.0, -62.0 * 0.82], [20.0, -62.0], [-20.0, 0.0], [20.0, 0.0]]);
    }

    #[test]
    fn every_bookend_stays_inside_its_slot_and_under_the_spine() {
        for s in ["walnut", "divider", "brass", "marble", "neon", "colour"] {
            for sh in bookend_face(s, 180.0, "Jazz", 36.0).shapes {
                for [x, y] in sh.corners {
                    assert!((-21.0..=21.0).contains(&x) && (-180.0..=0.0).contains(&y), "{s}: {x},{y}");
                }
            }
        }
    }

    #[test]
    fn the_board_shade_has_its_light_edge_and_foot() {
        let oak = board_shade("oak", 1000.0, 40.0);
        assert_eq!(oak, vec![rect(0.0, 0.0, 1000.0, 3.0, 0xffffff, 0.22, 0.0), rect(0.0, 33.0, 1000.0, 7.0, 0, 0.45, 0.0)]);
        let white = board_shade("white", 1000.0, 40.0);
        assert_eq!(white[0], rect(0.0, 0.0, 1000.0, 40.0, 0xf3f1ea, 0.6, 0.0));
        assert_eq!(white.len(), 3);
        assert!(board_shade("none", 1000.0, 40.0).is_empty());
    }

    #[test]
    fn white_boards_are_maple_and_none_has_no_board() {
        assert_eq!(board_wood("white"), Some("maple"));
        assert_eq!(board_wood("oak"), Some("oak"));
        assert_eq!(board_wood("pine"), Some("pine"));
        assert_eq!(board_wood("maple"), Some("maple"));
        assert_eq!(board_wood("none"), None);
        assert_eq!(board_wood("walnut"), Some("oak"), "an unknown wood falls back to oak, as woodTex[material] ?? oak");
    }

    fn png(c: [u8; 4]) -> Vec<u8> {
        let mut b = std::io::Cursor::new(Vec::new());
        solid(8, 8, c).write_to(&mut b, image::ImageFormat::Png).unwrap();
        b.into_inner()
    }

    fn fetcher(missing: &'static [&'static str], down: bool) -> Fetch {
        Arc::new(move |p: &str| {
            if down {
                Err(HttpError::Transport("refused".into()))
            } else if missing.contains(&p) {
                Err(HttpError::Status(404))
            } else {
                Ok(png([0, 0, 200, 255]))
            }
        })
    }

    fn job(path: String, w: u32, h: u32) -> Job {
        Job { id: crate::art::job_id(&path), path, w, h }
    }

    #[test]
    fn a_mosaic_job_with_two_of_four_covers_missing_is_two_bands() {
        let m = make(fetcher(&["/b", "/d"], false));
        let p = mosaic_path(&["/a".into(), "/b".into(), "/c".into(), "/d".into()]);
        assert_eq!(m(&job(p, 30, 300)).unwrap().dimensions(), (128, 256));
    }

    #[test]
    fn a_station_whose_logo_failed_stays_grey() {
        // Review Focus 4, ruled (review A): a failed logo or mosaic is a Miss, so the spine keeps
        // the grey placeholder (look::placeholder) and the picture is tried again later.
        let m = make(fetcher(&["/logo"], false));
        let e = m(&job(logo_path("/logo"), 30, 300)).unwrap_err();
        assert!(!e.soon);
        assert_eq!(crate::look::placeholder(&crate::look::SpineLook::Logo { path: "/logo".into() }), crate::look::PLACEHOLDER_GREY);
        let all_gone = m(&job(mosaic_path(&["/logo".into()]), 30, 300)).unwrap_err();
        assert!(!all_gone.soon);
    }

    #[test]
    fn a_mosaic_with_any_cover_away_is_tried_again_soon() {
        let m = make(Arc::new(|p: &str| if p == "/a" { Err(HttpError::Status(404)) } else { Err(HttpError::Transport("refused".into())) }));
        assert!(m(&job(mosaic_path(&["/a".into(), "/b".into()]), 30, 300)).unwrap_err().soon);
    }

    #[test]
    fn a_mosaic_of_no_covers_fetches_nothing() {
        let m = make(Arc::new(|p: &str| panic!("fetched {p:?}")));
        assert!(!m(&job(mosaic_path(&[]), 30, 300)).unwrap_err().soon);
    }

    #[test]
    fn a_transparent_logo_has_no_fringe() {
        // clear pixels holding white, as many PNG logos do: resizing must not bleed it in
        let mut img = solid(16, 16, [255, 255, 255, 0]);
        for y in 4..12 {
            for x in 4..12 {
                img.put_pixel(x, y, Rgba([200, 0, 0, 255]));
            }
        }
        let out = square(&img, 37);
        assert!(out.pixels().filter(|p| p[3] > 8).all(|p| p[1] < 20 && p[2] < 20), "fringe");
    }

    #[test]
    fn a_server_that_is_away_is_tried_again_soon() {
        let m = make(fetcher(&[], true));
        assert!(m(&job(mosaic_path(&["/a".into()]), 30, 300)).unwrap_err().soon);
        assert!(m(&job(logo_path("/a"), 30, 300)).unwrap_err().soon);
    }

    #[test]
    fn a_fit_job_is_cropped_to_its_box_not_squashed() {
        // review C: the rest cover is object-fit: cover; a wide picture loses its sides
        let wide = {
            let mut img = solid(16, 8, [0, 0, 200, 255]);
            for y in 0..8 {
                for x in 0..4 {
                    img.put_pixel(x, y, image::Rgba([200, 0, 0, 255]));
                }
            }
            let mut b = std::io::Cursor::new(Vec::new());
            img.write_to(&mut b, image::ImageFormat::Png).unwrap();
            b.into_inner()
        };
        let m = make(Arc::new(move |_p: &str| Ok(wide.clone())));
        let img = m(&job(fit_path("/api/art/live?u=x"), 8, 8)).unwrap();
        assert_eq!(img.dimensions(), (8, 8));
        assert_eq!(img.get_pixel(0, 4).0, [0, 0, 200, 255], "the red left quarter cropped away");
    }

    #[test]
    fn an_ambient_job_is_the_sleeve_colour() {
        let m = make(fetcher(&[], false));
        let img = m(&job("ambient:/api/art/cover/x/small.jpg?v=0".into(), 0, 0)).unwrap();
        assert_eq!((img.dimensions(), img.get_pixel(0, 0).0), ((1, 1), [0, 0, 200, 255]));
    }

    #[test]
    fn every_board_wood_is_built_in() {
        let m = make(fetcher(&[], true));
        for w in ["oak", "maple", "pine"] {
            assert!(m(&job(format!("board:{w}"), 0, 0)).unwrap().width() >= 512, "{w}");
        }
    }

    #[test]
    fn a_logo_job_is_sized_from_the_spine() {
        let m = make(fetcher(&[], false));
        assert_eq!(m(&job(logo_path("/a"), 30, 300)).unwrap().dimensions(), (60, 600));
    }

    #[test]
    fn a_plain_path_is_fetched_and_sized_as_before() {
        let m = make(fetcher(&[], false));
        assert_eq!(m(&job("/api/art/spine/x.jpg".into(), 30, 300)).unwrap().dimensions(), (30, 300));
    }
}
