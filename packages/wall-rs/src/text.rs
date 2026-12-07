//! Text: shaped with cosmic-text (fallback fonts, colour emoji), rasterised once into a glyph
//! atlas, drawn as quads. One line at a time; the wall's titles and rows are single lines.

use crate::geom::Rect;
use crate::gpu::{Gpu, ATLAS};
use crate::scene::{Quad, Scene, Tex};
use cosmic_text::{Attrs, Buffer, CacheKey, Family, FontSystem, Metrics, Shaping, SwashCache, SwashContent, Weight};
use image::RgbaImage;
use std::collections::HashMap;

/// The theme's font stack (theme.css), as the Pi's Chromium resolves it: Arial is Liberation Sans there.
const FAMILIES: &[&str] = &["Helvetica Neue", "Helvetica", "Arial", "Liberation Sans", "DejaVu Sans"];
/// The monospace faces, in the web's order ("SF Mono", ui-monospace, Menlo, monospace: DejaVu Sans
/// Mono on the Pi).
const MONO: &[&str] = &["SF Mono", "Menlo", "DejaVu Sans Mono", "Liberation Mono"];
/// Symbols the sans lacks whose fallback can be a colour emoji (⤵ on the Pi): drawn alone, they
/// come from this face when it is there, as the Pi's Chromium draws them.
const SYMBOL_FAMILY: &str = "DejaVu Serif"; // the only face on the Pi with ⤵ and ⤓ besides the emoji
const TEXT_SYMBOLS: &[char] = &['⤵', '⤓'];

/// The weight a family has that CSS matching picks for `want` (CSS Fonts 4, font-weight): a weight
/// it lacks would otherwise send the text to another font that has it (review, the Pi: 600 went
/// to a monospace face).
pub fn snap_weight(have: &[u16], want: u16) -> u16 {
    if have.is_empty() || have.contains(&want) {
        return want;
    }
    let mut up: Vec<u16> = have.iter().copied().filter(|w| *w > want).collect();
    up.sort_unstable();
    let mut down: Vec<u16> = have.iter().copied().filter(|w| *w < want).collect();
    down.sort_unstable_by(|a, b| b.cmp(a));
    let order: Vec<u16> = if (400..=500).contains(&want) {
        let near: Vec<u16> = up.iter().copied().filter(|w| *w <= 500).collect();
        near.into_iter().chain(down).chain(up.into_iter().filter(|w| *w > 500)).collect()
    } else if want < 400 {
        down.into_iter().chain(up).collect()
    } else {
        up.into_iter().chain(down).collect()
    };
    order.first().copied().unwrap_or(want)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Style {
    pub size: f32,
    pub weight: u16,
    pub letter_spacing_em: f32,
    pub uppercase: bool,
    pub colour: [f32; 4],
    /// A face loaded with `Text::load_font` (None: the wall's sans).
    pub family: Option<&'static str>,
}

impl Default for Style {
    fn default() -> Style {
        Style { size: 16.0, weight: 400, letter_spacing_em: 0.0, uppercase: false, colour: [1.0; 4], family: None }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Rotate {
    #[default]
    None,
    /// Reads top to bottom (letter tops face right).
    Cw90,
    /// Reads bottom to top.
    Ccw90,
}

#[derive(Clone, Copy, Debug)]
struct Glyph {
    key: CacheKey,
    /// From the run's left edge, whole device px (letter-spacing included).
    x: f32,
    /// The font's own vertical offset (marks), device px.
    y: f32,
    /// Where its cluster starts in the shaped text, bytes.
    start: usize,
    /// Its span's colour (`layout_spans`); None takes the raster's ink.
    ink: Option<[u8; 3]>,
    /// Its advance, device px, and whether it reads right to left (where a caret sits by it).
    adv: f32,
    rtl: bool,
}

/// A letter as a caret sees it: where its cluster starts in the text (bytes), its left and right
/// edges from the line's start (logical px), and whether it reads right to left.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stop {
    pub start: usize,
    pub left: f32,
    pub right: f32,
    pub rtl: bool,
}

/// One laid-out line. Sizes are logical px.
#[derive(Clone, Debug)]
pub struct Laid {
    pub width: f32,
    pub height: f32,
    /// From the top of the line to the baseline.
    pub ascent: f32,
    glyphs: Vec<Glyph>,
    colour: [f32; 4],
    /// Device px per logical px it was laid out at.
    scale: f32,
}

const LAID_CAP: usize = 4096;

/// Straight-alpha "over": `rgb` at coverage `a` onto the pixel.
fn blend(d: &mut image::Rgba<u8>, rgb: [u8; 3], a: f32) {
    let da = d[3] as f32 / 255.0;
    let oa = a + da * (1.0 - a);
    if oa <= 0.0 {
        return;
    }
    for k in 0..3 {
        d[k] = ((rgb[k] as f32 * a + d[k] as f32 * da * (1.0 - a)) / oa).round() as u8;
    }
    d[3] = (oa * 255.0).round() as u8;
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct LaidKey {
    text: String,
    family: Option<&'static str>,
    style: [u32; 8],
    max_w: Option<u32>,
}

impl LaidKey {
    fn new(s: &str, st: &Style, max_w: Option<f32>) -> LaidKey {
        let c = st.colour;
        LaidKey {
            text: s.to_string(),
            family: st.family,
            style: [st.size.to_bits(), st.weight as u32, st.letter_spacing_em.to_bits(), st.uppercase as u32, c[0].to_bits(), c[1].to_bits(), c[2].to_bits(), c[3].to_bits()],
            max_w: max_w.map(f32::to_bits),
        }
    }
}

impl Laid {
    pub fn glyph_xs(&self) -> Vec<f32> {
        self.glyphs.iter().map(|g| g.x).collect()
    }
    /// Each letter's start in the text (bytes) and its x from the line's start, logical px, in
    /// order along the line: where a caret can sit (field.rs).
    pub fn stops(&self) -> Vec<Stop> {
        self.glyphs.iter().map(|g| Stop { start: g.start, left: g.x / self.scale, right: (g.x + g.adv) / self.scale, rtl: g.rtl }).collect()
    }
}

#[derive(Clone, Copy, Debug)]
struct Slot {
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    left: i32,
    top: i32,
    /// A colour glyph (emoji): drawn as it is, not tinted.
    colour: bool,
}

pub struct Text {
    fs: FontSystem,
    cache: SwashCache,
    scale: f32,
    family: Option<String>,
    /// The weights the wall's sans has (a weight it lacks is snapped to one of these).
    weights: Vec<u16>,
    /// The face for the lone symbols (`TEXT_SYMBOLS`), when installed.
    symbols: Option<String>,
    atlas: HashMap<CacheKey, Option<Slot>>,
    /// Each character's glyph (if it draws one), advance (device px), ascent and height, by style,
    /// for `layout_quick`.
    #[allow(clippy::type_complexity)]
    chars: HashMap<(char, u32, u16, Option<&'static str>, u32), (Option<(CacheKey, f32, f32)>, f32, f32, f32)>,
    /// Each character's advance by style, for `estimate_width`.
    advances: HashMap<(char, u32, u16, Option<&'static str>, u32), f32>,
    /// Lines already laid out: the wall redraws the same titles every frame of a scroll.
    laid: HashMap<LaidKey, Laid>,
    laid_cache: bool,
    shaped: usize,
    /// How far the last `raster` grew to the left of the line's start, device px.
    pub raster_left: u32,
    cursor: (u32, u32),
    row_h: u32,
    dirty: bool,
    /// CSS `line-height: normal` for the wall's sans, as a multiple of the size: the face's own
    /// ascent, descent and line gap (Liberation Sans 1.149 on the Pi), 1.2 without a face.
    normal_lh: f32,
    /// The monospace face, when installed.
    mono: Option<&'static str>,
}

/// The wall's sans's `line-height: normal`, as the last Text made found it (1.2 before one).
static NORMAL_LH: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// CSS `line-height: normal` for the wall's sans, as a multiple of the size: what a page's lines
/// are laid out by (Liberation Sans 1.149 on the Pi; side by side, stage 7).
pub fn normal_lh() -> f32 {
    match NORMAL_LH.load(std::sync::atomic::Ordering::Relaxed) {
        0 => 1.2,
        b => f32::from_bits(b),
    }
}

/// How far up a line's words go to sit in a `normal_lh` line box as Chromium sets them: the
/// layout centres them in a 1.2 box.
pub fn normal_lift(size: f32) -> f32 {
    (1.2 - normal_lh()) * size / 2.0
}

/// CSS `line-height: normal` from a face's metrics (font units): what Chromium uses, the ascent,
/// descent and line gap over the em.
pub fn normal_line_height(ascent: f32, descent: f32, gap: f32, units_per_em: f32) -> f32 {
    if units_per_em <= 0.0 {
        return 1.2;
    }
    (ascent + descent.abs() + gap.max(0.0)) / units_per_em
}

impl Text {
    /// `scale`: device pixels per logical pixel, so glyphs are rasterised at the screen's density.
    pub fn new(scale: f32) -> Text {
        let mut fs = FontSystem::new();
        let family = FAMILIES
            .iter()
            .find(|name| fs.db().faces().any(|f| f.families.iter().any(|(n, _)| n == *name)))
            .map(|s| s.to_string());
        let weights_of = |name: &str| -> Vec<u16> {
            let mut w: Vec<u16> = fs.db().faces().filter(|f| f.families.iter().any(|(n, _)| n == name)).map(|f| f.weight.0).collect();
            w.sort_unstable();
            w.dedup();
            w
        };
        let weights = family.as_deref().map(weights_of).unwrap_or_default();
        let symbols = (!weights_of(SYMBOL_FAMILY).is_empty()).then(|| SYMBOL_FAMILY.to_string());
        let regular = family.as_deref().and_then(|name| {
            let mut faces: Vec<_> = fs.db().faces().filter(|f| f.families.iter().any(|(n, _)| n == name)).map(|f| (f.weight.0.abs_diff(400), f.style == cosmic_text::fontdb::Style::Normal, f.id)).collect();
            faces.sort_by_key(|f| (!f.1, f.0));
            faces.first().map(|f| f.2)
        });
        let normal_lh = regular
            .and_then(|id| fs.get_font(id))
            .map(|f| {
                let m = f.as_swash().metrics(&[]);
                normal_line_height(m.ascent, m.descent, m.leading, m.units_per_em as f32)
            })
            .unwrap_or(1.2);
        NORMAL_LH.store(normal_lh.to_bits(), std::sync::atomic::Ordering::Relaxed);
        let mono = MONO.iter().copied().find(|name| fs.db().faces().any(|f| f.families.iter().any(|(n, _)| n == name)));
        Text { mono, fs, cache: SwashCache::new(), scale, family, weights, symbols, atlas: HashMap::new(), laid: HashMap::new(), advances: HashMap::new(), chars: HashMap::new(), laid_cache: true, shaped: 0, raster_left: 0, cursor: (1, 1), row_h: 0, dirty: false, normal_lh }
    }

    /// The monospace face (None: the wall's sans).
    pub fn mono(&self) -> Option<&'static str> {
        self.mono
    }

    /// CSS `line-height: normal` as a multiple of the font size, for the wall's sans.
    pub fn normal_line_height(&self) -> f32 {
        self.normal_lh
    }

    pub fn set_scale(&mut self, scale: f32) {
        if scale != self.scale {
            self.scale = scale;
            self.laid.clear();
            self.trim_atlas(None);
        }
    }

    /// How many lines have been shaped (not served from the cache).
    pub fn shaped_count(&self) -> usize {
        self.shaped
    }

    /// Lay out one line; past `max_w` (logical px) glyphs are dropped: the wall clips, it does not ellipsise.
    pub fn layout(&mut self, s: &str, style: &Style, max_w: Option<f32>) -> Laid {
        if !self.laid_cache {
            self.shaped += 1;
            return self.shape(s, style, max_w);
        }
        let key = LaidKey::new(s, style, max_w);
        if let Some(l) = self.laid.get(&key) {
            return l.clone();
        }
        if self.laid.len() >= LAID_CAP {
            self.laid.clear();
        }
        self.shaped += 1;
        let l = self.shape(s, style, max_w);
        self.laid.insert(key, l.clone());
        l
    }

    /// One line in coloured parts (a title and its star or badge): each glyph keeps its part's
    /// colour for `raster`. Not cached: it is for the title worker, which lays out each line once.
    pub fn layout_spans(&mut self, spans: &[(&str, [u8; 3])], style: &Style, max_w: Option<f32>) -> Laid {
        let mut text = String::new();
        let mut ends = Vec::with_capacity(spans.len());
        for (s, c) in spans {
            text.push_str(&if style.uppercase { s.to_uppercase() } else { s.to_string() });
            ends.push((text.len(), *c));
        }
        self.shaped += 1;
        let mut l = self.shape(&text, &Style { uppercase: false, ..*style }, max_w);
        for g in &mut l.glyphs {
            g.ink = ends.iter().find(|(e, _)| g.start < *e).map(|(_, c)| *c);
        }
        l
    }

    /// A line's width from each character's own advance, cached (no shaping): near enough to say
    /// whether a title overflows its box, cheap enough for forty new titles in a frame.
    pub fn estimate_width(&mut self, s: &str, style: &Style) -> f32 {
        let text = if style.uppercase { s.to_uppercase() } else { s.to_string() };
        let one = Style { letter_spacing_em: 0.0, uppercase: false, ..*style };
        let scale_bits = self.scale.to_bits();
        let key = |c: char| (c, style.size.to_bits(), style.weight, style.family, scale_bits);
        let mut w = 0.0;
        let mut n = 0;
        for c in text.chars() {
            let adv = match self.advances.get(&key(c)) {
                Some(a) => *a,
                None => {
                    let a = self.shape(&c.to_string(), &one, None).width;
                    self.advances.insert(key(c), a);
                    a
                }
            };
            w += adv;
            n += 1;
        }
        w + n as f32 * style.letter_spacing_em * style.size
    }

    /// Load a face from its file's bytes; its family name, for `Style.family`.
    pub fn load_font(&mut self, bytes: Vec<u8>) -> Option<String> {
        let before: std::collections::HashSet<_> = self.fs.db().faces().map(|f| f.id).collect();
        self.fs.db_mut().load_font_data(bytes);
        let face = self.fs.db().faces().find(|f| !before.contains(&f.id))?;
        face.families.first().map(|(n, _)| n.clone())
    }

    /// The line laid out from each character's own glyph and advance, cached (no shaping): for the
    /// plain letters shown until a title's bake comes. None for text that needs shaping (right to
    /// left, joined or combining scripts, emoji), which takes `layout`.
    pub fn layout_quick(&mut self, s: &str, style: &Style, max_w: Option<f32>) -> Option<Laid> {
        // Latin, Greek, Cyrillic and common punctuation: one glyph per character, left to right
        let simple = |c: char| {
            let u = c as u32;
            (0x20..0x7f).contains(&u) || (0xa0..0x250).contains(&u) || (0x370..0x500).contains(&u) || (0x2010..0x2028).contains(&u) || u == 0x2605
        };
        let text = if style.uppercase { s.to_uppercase() } else { s.to_string() };
        if !text.chars().all(simple) {
            return None;
        }
        let one = Style { letter_spacing_em: 0.0, uppercase: false, colour: style.colour, ..*style };
        let sc = self.scale;
        let spacing = style.letter_spacing_em * style.size * sc;
        let limit = max_w.map(|w| w * sc);
        let (mut glyphs, mut x, mut width, mut ascent, mut height) = (Vec::new(), 0.0f32, 0.0f32, style.size * 0.8, style.size * 1.2);
        for (start, c) in text.char_indices() {
            let k = (c, style.size.to_bits(), style.weight, style.family, sc.to_bits());
            let (g, adv, a, h) = match self.chars.get(&k) {
                Some(v) => *v,
                None => {
                    let l = self.shape(&c.to_string(), &one, None);
                    let v = (l.glyphs.first().map(|g| (g.key, g.x, g.y)), l.width * sc, l.ascent, l.height);
                    self.chars.insert(k, v);
                    v
                }
            };
            ascent = a;
            height = h;
            let right = x + adv + spacing;
            if limit.is_some_and(|l| right > l) {
                break; // the box clips from its left edge, as `layout` does
            }
            if let Some((key, gx, gy)) = g {
                glyphs.push(Glyph { key, x: x.round() + gx, y: gy, start, ink: None, adv, rtl: false });
            }
            width = right;
            x = right;
        }
        Some(Laid { width: width / sc, height, ascent, glyphs, colour: style.colour, scale: sc })
    }

    /// Whether this line is laid out already (drawing it costs no shaping).
    pub fn has_layout(&self, s: &str, style: &Style, max_w: Option<f32>) -> bool {
        self.laid.contains_key(&LaidKey::new(s, style, max_w))
    }

    /// Off for text that is laid out once (the title worker): the cache would only hold it.
    pub fn set_layout_cache(&mut self, on: bool) {
        self.laid_cache = on;
        self.laid.clear();
    }

    /// How many lines have been shaped (not served from the cache).
    pub fn shaped(&self) -> usize {
        self.shaped
    }

    fn shape(&mut self, s: &str, style: &Style, max_w: Option<f32>) -> Laid {
        let text = if style.uppercase { s.to_uppercase() } else { s.to_string() };
        let px = style.size * self.scale;
        let mut buf = Buffer::new(&mut self.fs, Metrics::new(px, px * 1.2));
        buf.set_size(&mut self.fs, None, None);
        let symbol = self.symbols.as_deref().filter(|_| style.family.is_none() && text.chars().count() == 1 && text.chars().all(|c| TEXT_SYMBOLS.contains(&c)));
        let weight = if style.family.is_none() && symbol.is_none() { snap_weight(&self.weights, style.weight) } else { style.weight };
        let mut attrs = Attrs::new().weight(Weight(weight));
        if let Some(f) = symbol.or(style.family).or(self.family.as_deref()) {
            attrs = attrs.family(Family::Name(f));
        }
        buf.set_text(&mut self.fs, &text, attrs, Shaping::Advanced);
        buf.shape_until_scroll(&mut self.fs, false);
        let spacing = style.letter_spacing_em * px;
        let limit = max_w.map(|w| w * self.scale);
        let (mut glyphs, mut width, mut ascent, mut height) = (Vec::new(), 0.0f32, px * 0.8, px * 1.2);
        if let Some(run) = buf.layout_runs().next() {
            ascent = run.line_y - run.line_top;
            height = run.line_height;
            // Right-to-left runs come in logical order with x falling: place them by where they sit.
            let mut order: Vec<_> = run.glyphs.iter().collect();
            order.sort_by(|a, b| a.x.total_cmp(&b.x));
            // Spacing goes between letters (CSS: per character), not between a letter and its marks.
            let mut gaps = 0usize;
            let mut last_cluster = None;
            for g in order {
                if last_cluster.is_some_and(|c| c != g.start) {
                    gaps += 1;
                }
                last_cluster = Some(g.start);
                let i = gaps;
                let p = g.physical((i as f32 * spacing, 0.0), 1.0);
                let right = g.x + i as f32 * spacing + g.w + spacing;
                if limit.is_some_and(|l| right > l) {
                    break; // the box clips from its left edge, as the wall's overflow: hidden does
                }
                glyphs.push(Glyph { key: p.cache_key, x: p.x as f32, y: p.y as f32, start: g.start, ink: None, adv: g.w, rtl: g.level.is_rtl() });
                width = width.max(right);
            }
        }
        Laid { width: width / self.scale, height: height / self.scale, ascent: ascent / self.scale, glyphs, colour: style.colour, scale: self.scale }
    }

    /// Push the line's glyphs: `origin` is the line's top-left, and the turn is about it.
    pub fn draw(&mut self, scene: &mut Scene, mut gpu: Option<&mut Gpu>, laid: &Laid, origin: [f32; 2], rotate: Rotate, clip: Option<Rect>) {
        // within the clip there is (a sliding panel's moves with it: never shifted twice)
        let before = scene.clip_now();
        if let Some(c) = clip {
            scene.clip_within(c);
        }
        let s = self.scale;
        let o = [(origin[0] * s).round() / s, (origin[1] * s).round() / s];
        let base = laid.ascent * s;
        for g in &laid.glyphs {
            let Some(slot) = self.slot(g.key, gpu.as_deref_mut()) else { continue };
            let x0 = (g.x + slot.left as f32) / s;
            let y0 = (base + g.y - slot.top as f32).round() / s;
            let (w, h) = (slot.w as f32 / s, slot.h as f32 / s);
            let turn = |x: f32, y: f32| -> [f32; 2] {
                let (dx, dy) = match rotate {
                    Rotate::None => (x, y),
                    Rotate::Cw90 => (-y, x),
                    Rotate::Ccw90 => (y, -x),
                };
                [o[0] + dx, o[1] + dy]
            };
            let a = ATLAS as f32;
            let colour = if slot.colour { [1.0, 1.0, 1.0, laid.colour[3]] } else { laid.colour };
            scene.push(
                Tex::Glyphs,
                Quad {
                    corners: [turn(x0, y0), turn(x0 + w, y0), turn(x0, y0 + h), turn(x0 + w, y0 + h)],
                    w: [1.0; 4],
                    uv: [slot.x as f32 / a, slot.y as f32 / a, (slot.x + slot.w) as f32 / a, (slot.y + slot.h) as f32 / a],
                    colour,
                    radii: [0.0; 4],
                    size: [w, h],
                    mask: None,
                    stroke: 0.0,
                },
            );
        }
        scene.restore_clip(before);
    }

    /// The line as a picture of its own (device px): letters in `ink`, emoji in their own colours,
    /// on clear. For titles baked off the main thread (titles.rs); nothing goes into the atlas. A
    /// letter that reaches left of the line's start (a j's tail) is kept: the picture grows to fit,
    /// and `raster_left` says by how much.
    pub fn raster(&mut self, laid: &Laid, ink: [u8; 3]) -> RgbaImage {
        let s = self.scale;
        let glyphs: Vec<_> = laid.glyphs.iter().filter_map(|g| self.cache.get_image_uncached(&mut self.fs, g.key).map(|i| (*g, i))).collect();
        let pad = glyphs.iter().map(|(g, i)| -(g.x as i32 + i.placement.left)).max().unwrap_or(0).max(0);
        self.raster_left = pad as u32;
        let right = glyphs.iter().map(|(g, i)| g.x as i32 + i.placement.left + i.placement.width as i32).max().unwrap_or(0);
        let w = ((laid.width * s).ceil() as i32).max(right).max(1) + pad;
        let h = (laid.height * s).ceil().max(1.0) as u32;
        let mut out = RgbaImage::new(w as u32, h);
        let w = w as u32;
        let base = laid.ascent * s;
        for (g, img) in &glyphs {
            let (gw, gh) = (img.placement.width, img.placement.height);
            let x0 = pad + g.x as i32 + img.placement.left;
            let y0 = (base + g.y).round() as i32 - img.placement.top;
            for gy in 0..gh {
                for gx in 0..gw {
                    let (x, y) = (x0 + gx as i32, y0 + gy as i32);
                    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
                        continue;
                    }
                    let i = (gy * gw + gx) as usize;
                    let (rgb, a) = match img.content {
                        SwashContent::Mask => (g.ink.unwrap_or(ink), img.data[i]),
                        SwashContent::Color => ([img.data[i * 4], img.data[i * 4 + 1], img.data[i * 4 + 2]], img.data[i * 4 + 3]),
                        SwashContent::SubpixelMask => (g.ink.unwrap_or(ink), ((img.data[i * 4] as u16 + img.data[i * 4 + 1] as u16 + img.data[i * 4 + 2] as u16) / 3) as u8),
                    };
                    // Overlapping letters (kerned pairs) add up, as drawing one over the other does.
                    blend(out.get_pixel_mut(x as u32, y as u32), rgb, a as f32 / 255.0);
                }
            }
        }
        out
    }

    /// As `draw`, with the line's middle on `centre` however it is turned.
    pub fn draw_centred(&mut self, scene: &mut Scene, gpu: Option<&mut Gpu>, laid: &Laid, centre: [f32; 2], rotate: Rotate, clip: Option<Rect>) {
        let (w, h, [cx, cy]) = (laid.width, laid.height, centre);
        let origin = match rotate {
            Rotate::None => [cx - w / 2.0, cy - h / 2.0],
            Rotate::Cw90 => [cx + h / 2.0, cy - w / 2.0],
            Rotate::Ccw90 => [cx - h / 2.0, cy + w / 2.0],
        };
        self.draw(scene, gpu, laid, origin, rotate, clip)
    }
    /// The atlas filled up and was cleared: quads pushed earlier this frame point at glyphs that
    /// are gone, so check this before presenting and rebuild the scene instead.
    pub fn take_dirty(&mut self) -> bool {
        std::mem::take(&mut self.dirty)
    }

    /// Forget every glyph (they are rasterised again on demand).
    pub fn trim_atlas(&mut self, gpu: Option<&mut Gpu>) {
        self.atlas.clear();
        self.cursor = (1, 1);
        self.row_h = 0;
        self.dirty = true;
        if let Some(g) = gpu {
            g.clear_glyphs();
        }
    }

    fn slot(&mut self, key: CacheKey, mut gpu: Option<&mut Gpu>) -> Option<Slot> {
        if let Some(s) = self.atlas.get(&key) {
            return *s;
        }
        // Uncached: the atlas is the cache; swash's own would keep every glyph forever.
        let img = self.cache.get_image_uncached(&mut self.fs, key);
        let Some(img) = img.filter(|i| i.placement.width > 0 && i.placement.height > 0) else {
            self.atlas.insert(key, None);
            return None;
        };
        let (w, h) = (img.placement.width, img.placement.height);
        if w + 2 > ATLAS || h + 2 > ATLAS {
            self.atlas.insert(key, None);
            return None;
        }
        let colour = matches!(img.content, SwashContent::Color);
        let Some(g) = gpu.as_deref_mut() else {
            // No GPU yet (tests): the geometry is right, nothing is kept, so it is uploaded later.
            return Some(Slot { x: 0, y: 0, w, h, left: img.placement.left, top: img.placement.top, colour });
        };
        let _ = g;
        if self.cursor.0 + w + 1 > ATLAS {
            self.cursor = (1, self.cursor.1 + self.row_h + 1);
            self.row_h = 0;
        }
        if self.cursor.1 + h + 1 > ATLAS {
            self.trim_atlas(gpu.as_deref_mut());
        }
        let (x, y) = self.cursor;
        self.cursor.0 += w + 1;
        self.row_h = self.row_h.max(h);
        if let Some(g) = gpu {
            let px = RgbaImage::from_fn(w, h, |cx, cy| {
                let i = (cy * w + cx) as usize;
                image::Rgba(match img.content {
                    SwashContent::Mask => [255, 255, 255, img.data[i]],
                    SwashContent::Color => {
                        let d = &img.data[i * 4..i * 4 + 4];
                        [d[0], d[1], d[2], d[3]]
                    }
                    SwashContent::SubpixelMask => {
                        let d = &img.data[i * 4..i * 4 + 3];
                        [255, 255, 255, ((d[0] as u16 + d[1] as u16 + d[2] as u16) / 3) as u8]
                    }
                })
            });
            g.write_glyphs(x, y, &px);
        }
        let slot = Slot { x, y, w, h, left: img.placement.left, top: img.placement.top, colour };
        self.atlas.insert(key, Some(slot));
        Some(slot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::{Scene, Tex};

    #[test]
    fn normal_line_height_is_the_faces_own() {
        // review C side by side: Liberation Sans (the Pi's) is 1.149, not 1.2
        let lh = normal_line_height(1854.0, -434.0, 67.0, 2048.0);
        assert!((lh - 1.1494).abs() < 0.001, "{lh}");
        assert_eq!(normal_line_height(1.0, 1.0, 0.0, 0.0), 1.2, "no em: the default");
        let t = Text::new(1.0);
        assert!(t.normal_line_height() > 1.0 && t.normal_line_height() < 1.4);
    }

    #[test]
    fn a_weight_the_family_lacks_is_the_nearest_it_has_as_css_matches() {
        // the Pi: Liberation Sans has 400 and 700, and an exact 600 went to a monospace Nerd Font
        let liberation = [400, 700];
        assert_eq!(snap_weight(&liberation, 600), 700, "600 and up: the next heavier");
        assert_eq!(snap_weight(&liberation, 800), 700, "none heavier: the next lighter");
        assert_eq!(snap_weight(&liberation, 500), 400, "500: 500, then lighter");
        assert_eq!(snap_weight(&liberation, 300), 400, "under 400: lighter, else the next heavier");
        assert_eq!(snap_weight(&[300, 400, 500, 600, 700], 600), 600, "a weight it has is kept");
        assert_eq!(snap_weight(&[], 600), 600, "no family: as asked");
    }

    fn style(size: f32) -> Style {
        Style { size, ..Style::default() }
    }

    #[test]
    fn uppercase_and_spacing_widen_text() {
        let mut t = Text::new(1.0);
        let plain = t.layout("abc", &style(13.0), None).width;
        let spaced = t.layout("abc", &Style { uppercase: true, letter_spacing_em: 0.08, ..style(13.0) }, None).width;
        assert!(spaced > plain, "{spaced} <= {plain}");
    }

    #[test]
    fn width_is_stable() {
        let mut t = Text::new(1.0);
        let a = t.layout("Now Is The Time", &style(13.0), None).width;
        let b = t.layout("Now Is The Time", &style(13.0), None).width;
        assert_eq!(a, b);
        assert!(a > 50.0 && a < 200.0, "{a}");
    }

    #[test]
    fn unusual_titles_do_not_panic() {
        let long = "x".repeat(300);
        let mut t = Text::new(1.0);
        for s in ["Björk — Homogenic", "坂本龍一", "שלום", "📻 Radio 🎙️", long.as_str(), ""] {
            let l = t.layout(s, &style(13.0), Some(200.0));
            assert!(l.width <= 200.5, "{s}: {}", l.width);
            let mut scene = Scene::new([0.0; 4]);
            t.draw(&mut scene, None, &l, [10.0, 10.0], Rotate::Cw90, None);
        }
    }

    #[test]
    fn rotated_runs_swap_width_and_height() {
        let mut t = Text::new(1.0);
        let l = t.layout("WALLWALLWALL", &style(20.0), None);
        let mut bbox = |rot| {
            let mut scene = Scene::new([0.0; 4]);
            t.draw(&mut scene, None, &l, [100.0, 100.0], rot, None);
            assert!(scene.quads().iter().count() > 0);
            let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
            for q in scene.quads() {
                for c in q.corners {
                    x0 = x0.min(c[0]); y0 = y0.min(c[1]); x1 = x1.max(c[0]); y1 = y1.max(c[1]);
                }
            }
            (x1 - x0, y1 - y0)
        };
        let (w, h) = bbox(Rotate::None);
        let (rw, rh) = bbox(Rotate::Cw90);
        assert!(w > h && rh > rw, "flat {w}x{h}, turned {rw}x{rh}");
        assert!((w - rh).abs() < 1.0 && (h - rw).abs() < 1.0);
    }

    #[test]
    fn glyph_quads_sample_the_atlas_tinted() {
        let mut t = Text::new(1.0);
        let l = t.layout("A", &Style { colour: [1.0, 0.0, 0.0, 0.5], ..style(20.0) }, None);
        let mut scene = Scene::new([0.0; 4]);
        t.draw(&mut scene, None, &l, [0.0, 0.0], Rotate::None, None);
        assert_eq!(scene.batches()[0].tex, Tex::Glyphs);
        assert_eq!(scene.quads()[0].colour, [1.0, 0.0, 0.0, 0.5]);
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn gpu_text_reaches_the_screen() {
        let Some(mut g) = crate::gpu::Gpu::new_headless(200, 40) else { panic!("no GPU adapter") };
        let mut t = Text::new(1.0);
        let l = t.layout("WALL", &style(24.0), None);
        let mut scene = Scene::new([0.0, 0.0, 0.0, 1.0]);
        t.draw(&mut scene, Some(&mut g), &l, [10.0, 5.0], Rotate::None, None);
        let img = g.read_back(&scene, [200.0, 40.0]);
        let lit = img.pixels().filter(|p| p[0] > 200).count();
        assert!(lit > 50, "only {lit} bright pixels");
    }

    #[test]
    fn a_long_right_to_left_title_still_shows_its_start() {
        let mut t = Text::new(1.0);
        let l = t.layout(&"שלום עולם ".repeat(4), &Style { letter_spacing_em: 0.08, ..style(13.0) }, Some(60.0));
        let xs = l.glyph_xs();
        assert!(!xs.is_empty());
        assert!(xs.windows(2).all(|w| w[1] > w[0]), "{xs:?}");
    }

    #[test]
    fn spaced_glyphs_land_on_whole_pixels() {
        let mut t = Text::new(1.0);
        let l = t.layout("NOW IS THE TIME", &Style { letter_spacing_em: 0.08, ..style(13.0) }, None);
        let mut scene = Scene::new([0.0; 4]);
        t.draw(&mut scene, None, &l, [10.0, 10.0], Rotate::None, None);
        for q in scene.quads() {
            assert_eq!(q.corners[0][0].fract(), 0.0, "{:?}", q.corners[0]);
        }
    }

    #[test]
    fn text_stays_inside_the_clip_it_is_drawn_in() {
        use crate::geom::Rect;
        let mut t = Text::new(1.0);
        let l = t.layout("A", &style(13.0), None);
        let mut scene = Scene::new([0.0; 4]);
        let panel = Rect { x: 0.0, y: 0.0, w: 50.0, h: 50.0 };
        scene.clip(Some(panel));
        t.draw(&mut scene, None, &l, [0.0, 0.0], Rotate::None, None);
        t.draw(&mut scene, None, &l, [0.0, 0.0], Rotate::None, Some(Rect { x: 40.0, y: 0.0, w: 100.0, h: 10.0 }));
        let b = scene.batches();
        assert_eq!(b[0].clip, Some(panel));
        assert_eq!(b[1].clip, Some(Rect { x: 40.0, y: 0.0, w: 10.0, h: 10.0 }));
        assert_eq!(scene.clip_now(), Some(panel));
    }

    #[test]
    fn the_same_line_is_shaped_once() {
        let mut t = Text::new(1.0);
        t.layout("Now Is The Time", &style(13.0), Some(600.0));
        t.layout("Now Is The Time", &style(13.0), Some(600.0));
        assert_eq!(t.shaped(), 1);
        t.layout("Now Is The Time", &style(14.0), Some(600.0));
        assert_eq!(t.shaped(), 2);
    }

    #[test]
    fn centred_text_turns_about_its_centre() {
        let mut t = Text::new(1.0);
        let l = t.layout("WALLWALL", &style(20.0), None);
        for rot in [Rotate::None, Rotate::Cw90, Rotate::Ccw90] {
            let mut scene = Scene::new([0.0; 4]);
            t.draw_centred(&mut scene, None, &l, [300.0, 300.0], rot, None);
            let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
            for q in scene.quads() {
                for c in q.corners { x0 = x0.min(c[0]); y0 = y0.min(c[1]); x1 = x1.max(c[0]); y1 = y1.max(c[1]); }
            }
            let (cx, cy) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
            assert!((cx - 300.0).abs() < 6.0 && (cy - 300.0).abs() < 6.0, "{rot:?}: centre {cx},{cy}");
        }
    }

    #[test]
    fn a_line_rasterises_to_its_own_size() {
        let mut t = Text::new(1.0);
        let l = t.layout("WALL", &style(20.0), None);
        let img = t.raster(&l, [255, 255, 255]);
        assert!((img.width() as f32 - l.width).abs() <= 3.0, "{} vs {}", img.width(), l.width);
        assert!(img.pixels().filter(|p| p[3] > 200).count() > 30);
    }

    #[test]
    fn spacing_goes_between_letters_not_between_their_parts() {
        let mut t = Text::new(1.0);
        let st = Style { letter_spacing_em: 0.5, ..style(20.0) };
        let composed = t.layout("\u{e9}x", &st, None).width;
        let decomposed = t.layout("e\u{301}x", &st, None).width;
        assert!((composed - decomposed).abs() < 1.0, "{composed} vs {decomposed}");
    }

    #[test]
    fn a_raster_is_in_the_colour_asked_for() {
        let mut t = Text::new(1.0);
        let l = t.layout("WALL", &style(20.0), None);
        let img = t.raster(&l, [10, 20, 30]);
        let solid: Vec<_> = img.pixels().filter(|p| p[3] > 250).collect();
        assert!(!solid.is_empty() && solid.iter().all(|p| p[0] == 10 && p[1] == 20 && p[2] == 30));
    }

    #[test]
    fn a_raster_keeps_every_bit_of_its_letters() {
        // a letter that reaches left of its start (j's tail) is not clipped
        let mut t = Text::new(1.0);
        for s in ["j", "jjj", "fj", "W"] {
            let l = t.layout(s, &style(40.0), None);
            let want: u64 = l.glyphs.iter().filter_map(|g| t.cache.get_image_uncached(&mut t.fs, g.key)).map(|i| i.data.iter().map(|v| *v as u64).sum::<u64>()).sum();
            let got: u64 = t.raster(&l, [255, 255, 255]).pixels().map(|p| p[3] as u64).sum();
            assert!(got as f64 >= want as f64 * 0.99, "{s}: {got} of {want}");
        }
    }

    #[test]
    fn without_its_cache_text_shapes_every_time() {
        let mut t = Text::new(1.0);
        t.set_layout_cache(false);
        t.layout("A", &style(13.0), None);
        t.layout("A", &style(13.0), None);
        assert_eq!(t.shaped(), 2);
    }

    #[test]
    #[ignore = "needs a GPU: cargo test gpu -- --ignored"]
    fn gpu_a_full_atlas_is_cleared_and_says_so() {
        let Some(mut g) = crate::gpu::Gpu::new_headless(64, 64) else { panic!("no GPU adapter") };
        let mut t = Text::new(1.0);
        t.take_dirty();
        let big = style(400.0);
        for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789".chars() {
            let l = t.layout(&c.to_string(), &big, None);
            let mut scene = Scene::new([0.0; 4]);
            t.draw(&mut scene, Some(&mut g), &l, [0.0, 0.0], Rotate::None, None);
        }
        assert!(t.take_dirty(), "the atlas never filled");
        let l = t.layout("A", &style(13.0), None);
        let mut scene = Scene::new([0.0; 4]);
        t.draw(&mut scene, Some(&mut g), &l, [0.0, 0.0], Rotate::None, None);
        assert!(!scene.quads().is_empty());
    }

    #[test]
    fn spans_colour_their_own_letters() {
        let mut t = Text::new(1.0);
        let style = Style { size: 20.0, ..Style::default() };
        let l = t.layout_spans(&[("II", [255, 0, 0]), ("II", [0, 0, 255])], &style, None);
        let img = t.raster(&l, [255, 255, 255]);
        let solid: Vec<(u32, [u8; 3])> = img.enumerate_pixels().filter(|(_, _, p)| p[3] > 200).map(|(x, _, p)| (x, [p[0], p[1], p[2]])).collect();
        let mid = img.width() / 2;
        assert!(solid.iter().filter(|(x, _)| *x < mid).all(|(_, c)| *c == [255, 0, 0]));
        assert!(solid.iter().filter(|(x, _)| *x > mid).all(|(_, c)| *c == [0, 0, 255]));
        assert!(solid.iter().any(|(x, _)| *x > mid), "no right half");
    }

    #[test]
    fn spans_are_uppercased_part_by_part() {
        let mut t = Text::new(1.0);
        let style = Style { uppercase: true, ..Style::default() };
        let a = t.layout_spans(&[("ab", [1, 1, 1]), (" · 6 new", [2, 2, 2])], &style, None);
        let b = t.layout("AB · 6 NEW", &Style::default(), None);
        assert_eq!(a.glyph_xs(), b.glyph_xs());
    }

    #[test]
    fn a_loaded_face_is_used_when_asked_for() {
        let mut t = Text::new(1.0);
        let fam = t.load_font(include_bytes!("../assets/fonts/Rubik-ExtraBold.ttf").to_vec());
        // the web wall's subset names its family "Rubik Light"; its weight (800) is in the face
        assert_eq!(fam.as_deref(), Some("Rubik Light"), "the family resolves");
        let sans = t.layout("SHELF", &Style { size: 92.0, weight: 800, ..Style::default() }, None).width;
        let rubik = t.layout("SHELF", &Style { size: 92.0, weight: 800, family: Some("Rubik Light"), ..Style::default() }, None).width;
        assert!((sans - rubik).abs() > 1.0, "{sans} vs {rubik}");
    }

    #[test]
    fn a_quick_estimate_of_a_line_is_near_its_layout() {
        let mut t = Text::new(1.0);
        let st = Style { size: 13.0, letter_spacing_em: 0.08, ..Style::default() };
        for s in ["NOW THAT'S WHAT I CALL MUSIC! 100", "THE BEST OF THE NIGHT THEY DROVE OLD DIXIE DOWN", "BJÖRK — HOMOGENIC ★", "日本のうた"] {
            let laid = t.layout(s, &st, None).width;
            let est = t.estimate_width(s, &st);
            assert!((est - laid).abs() <= laid * 0.03 + 1.0, "{s}: {est} vs {laid}");
        }
    }

    #[test]
    fn a_quick_layout_of_a_plain_title_is_near_its_shaping() {
        let mut t = Text::new(1.0);
        let st = Style { size: 13.0, letter_spacing_em: 0.08, uppercase: true, ..Style::default() };
        let shaped = t.layout("Now That's What I Call Music 100", &st, Some(300.0));
        let quick = t.layout_quick("Now That's What I Call Music 100", &st, Some(300.0)).unwrap();
        assert_eq!(quick.glyphs.len(), shaped.glyphs.len());
        // no kerning: a few px adrift by a long title's end, for the moment before its bake comes
        for (a, b) in quick.glyph_xs().iter().zip(shaped.glyph_xs()) {
            assert!((a - b).abs() <= b * 0.03 + 2.0, "{a} vs {b}");
        }
        assert!((quick.width - shaped.width).abs() <= shaped.width * 0.03 + 2.0);
        let before = t.shaped();
        t.layout_quick("Another Title Entirely, With The Same Letters", &st, Some(300.0)).unwrap();
        assert!(t.shaped() - before <= 3, "letters it has seen are not shaped again");
    }

    #[test]
    fn a_quick_layout_declines_scripts_that_need_shaping() {
        let mut t = Text::new(1.0);
        let st = Style::default();
        assert!(t.layout_quick("שלום עולם", &st, None).is_none(), "right to left");
        assert!(t.layout_quick("مرحبا", &st, None).is_none(), "joined letters");
        assert!(t.layout_quick("e\u{301}", &st, None).is_none(), "a combining mark");
        assert!(t.layout_quick("Björk — Homogenic", &st, None).is_some(), "accented Latin is fine");
    }
}
