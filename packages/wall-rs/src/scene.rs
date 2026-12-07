//! What one frame draws: textured quads in order, which texture each samples and where it is
//! clipped, and the named elements on screen (what the test port reports).

use crate::geom::Rect;
use std::ops::Range;

/// What a quad samples.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Tex {
    /// One white pixel: a quad of plain colour.
    White,
    /// The text glyph atlas (text.rs).
    Glyphs,
    /// A picture uploaded with `Gpu::upload` under this id.
    Image(u64),
}

/// A quad: four corners in logical px (top-left, top-right, bottom-left, bottom-right), each with
/// its perspective w (1 for a flat quad), the texture region it shows, and a tint.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Quad {
    pub corners: [[f32; 2]; 4],
    pub w: [f32; 4],
    /// u0, v0, u1, v1.
    pub uv: [f32; 4],
    pub colour: [f32; 4],
    /// Rounded corners in px (0 for square), cut in the quad's own plane of `size`. The GPU rounds
    /// every corner by the first; corners that differ (the jewel's faces) come from a mask.
    pub radii: [f32; 4],
    /// The quad's own width and height before any turn or perspective (for the rounded corners).
    pub size: [f32; 2],
    /// A second picture whose alpha cuts this quad (u0, v0, u1, v1 into it): the splash's shine
    /// through the wordmark, the jewel case's shaded joint.
    pub mask: Option<(Tex, [f32; 4])>,
    /// A border of this width inside the edge instead of a fill (0: filled), px.
    pub stroke: f32,
}

impl Quad {
    pub fn rect(r: Rect, colour: [f32; 4]) -> Quad {
        Quad::rect_uv(r, [0.0, 0.0, 1.0, 1.0], colour)
    }
    pub fn rect_uv(r: Rect, uv: [f32; 4], colour: [f32; 4]) -> Quad {
        let (x0, y0, x1, y1) = (r.x, r.y, r.right(), r.bottom());
        Quad { corners: [[x0, y0], [x1, y0], [x0, y1], [x1, y1]], w: [1.0; 4], uv, colour, radii: [0.0; 4], size: [r.w, r.h], mask: None, stroke: 0.0 }
    }
    /// A rect with the same rounding at every corner.
    pub fn rounded(r: Rect, radius: f32, colour: [f32; 4]) -> Quad {
        Quad { radii: [radius; 4], ..Quad::rect(r, colour) }
    }
}

/// Something on screen the tests can find: `testid` as the current wall's `data-testid`.
#[derive(Clone, Debug, PartialEq)]
pub struct Element {
    pub testid: &'static str,
    pub key: String,
    pub rect: Rect,
    pub text: String,
    pub state: serde_json::Map<String, serde_json::Value>,
}

/// A run of consecutive quads drawn with one texture and one clip.
#[derive(Clone, Debug, PartialEq)]
pub struct Batch {
    pub tex: Tex,
    pub mask: Option<Tex>,
    pub clip: Option<Rect>,
    pub range: Range<u32>,
}

#[derive(Clone, Debug)]
pub struct Scene {
    pub clear: [f32; 4],
    quads: Vec<Quad>,
    how: Vec<(Tex, Option<Tex>, Option<Rect>)>,
    clip: Option<Rect>,
    elements: Vec<Element>,
    /// Elements are only kept when something reads them (the test port).
    tracking: bool,
    /// What is pushed now is shifted by dx and has its alpha multiplied (a sliding, fading panel).
    layer: Option<(f32, f32)>,
    /// What is pushed now is scaled about a point (a pressed button, F0.4).
    squash: Option<(f32, f32, f32)>,
    /// Everything pushed now has its alpha multiplied by this as well (the rest fade), whatever
    /// layer is open inside it.
    fade: f32,
}

impl Scene {
    pub fn new(clear: [f32; 4]) -> Scene {
        Scene { clear, quads: Vec::new(), how: Vec::new(), clip: None, elements: Vec::new(), tracking: true, layer: None, squash: None, fade: 1.0 }
    }
    /// Empty it for the next frame, keeping the room it had.
    pub fn reset(&mut self, clear: [f32; 4]) {
        self.clear = clear;
        self.quads.clear();
        self.how.clear();
        self.elements.clear();
        self.clip = None;
        self.layer = None;
        self.squash = None;
        self.fade = 1.0;
    }
    /// Whether elements are kept (the test port is open): skip building them otherwise.
    pub fn tracking(&self) -> bool {
        self.tracking
    }
    pub fn set_tracking(&mut self, on: bool) {
        self.tracking = on;
    }
    pub fn capacity(&self) -> usize {
        self.quads.capacity()
    }
    pub fn push(&mut self, tex: Tex, mut q: Quad) {
        if let Some((cx, cy, k)) = self.squash {
            for c in &mut q.corners {
                *c = [cx + (c[0] - cx) * k, cy + (c[1] - cy) * k];
            }
            q.size = [q.size[0] * k, q.size[1] * k];
        }
        if let Some((dx, alpha)) = self.layer {
            for c in &mut q.corners {
                c[0] += dx;
            }
            q.colour[3] *= alpha;
        }
        q.colour[3] *= self.fade;
        self.how.push((tex, q.mask.map(|m| m.0).filter(|m| *m != Tex::White), self.clip));
        self.quads.push(q);
    }
    /// What was pushed since quad `from`, drawn in each of `clips` instead (inside any clip it had):
    /// one region that is not a rect, as several (the shelf beside and above the keyboard).
    pub fn reclip(&mut self, from: usize, clips: &[Rect]) {
        let n = self.quads.len();
        let within = |old: Option<Rect>, c: Rect| -> Option<Rect> {
            Some(match old {
                None => c,
                Some(o) => {
                    let (x0, y0) = (o.x.max(c.x), o.y.max(c.y));
                    let (x1, y1) = (o.right().min(c.right()), o.bottom().min(c.bottom()));
                    Rect { x: x0, y: y0, w: (x1 - x0).max(0.0), h: (y1 - y0).max(0.0) }
                }
            })
        };
        let (q, h) = (self.quads[from..n].to_vec(), self.how[from..n].to_vec());
        for (k, c) in clips.iter().enumerate() {
            if k == 0 {
                for i in from..n {
                    self.how[i].2 = within(self.how[i].2, *c);
                }
            } else {
                for (q, h) in q.iter().zip(&h) {
                    self.quads.push(*q);
                    self.how.push((h.0, h.1, within(h.2, *c)));
                }
            }
        }
    }
    /// Forget the quads pushed so far (an opaque panel covers them all); elements stay.
    pub fn drop_quads(&mut self) {
        self.quads.clear();
        self.how.clear();
    }
    pub fn quad_count(&self) -> usize {
        self.quads.len()
    }
    /// Shift what is pushed from now on by `dx` and multiply its alpha by `alpha`, until
    /// `end_layer` (a panel sliding and fading in as one). Layers do not nest; a clip set inside
    /// one is not shifted.
    /// Fade everything pushed from now on to `alpha` (1: not faded), over any layer.
    pub fn fade(&mut self, alpha: f32) {
        self.fade = alpha;
    }
    pub fn layer(&mut self, dx: f32, alpha: f32) {
        self.layer = Some((dx, alpha));
    }
    pub fn end_layer(&mut self) {
        self.layer = None;
    }
    /// Scale what is pushed from now on by `k` about (cx, cy), until `end_squash` (before any
    /// layer's shift: the point is in the layer's own place).
    pub fn squash(&mut self, cx: f32, cy: f32, k: f32) {
        self.squash = Some((cx, cy, k));
    }
    pub fn end_squash(&mut self) {
        self.squash = None;
    }
    /// Clip to `r` inside the clip there is now (their overlap), shifted with the layer as `clip`.
    pub fn clip_within(&mut self, r: Rect) {
        let r = match self.layer {
            Some((dx, _)) => Rect { x: r.x + dx, ..r },
            None => r,
        };
        self.clip = Some(match self.clip {
            None => r,
            Some(c) => {
                let (x0, y0) = (c.x.max(r.x), c.y.max(r.y));
                let (x1, y1) = (c.right().min(r.right()), c.bottom().min(r.bottom()));
                Rect { x: x0, y: y0, w: (x1 - x0).max(0.0), h: (y1 - y0).max(0.0) }
            }
        });
    }
    /// Put back a clip read with `clip_now` (already where it is on screen: not shifted again).
    pub fn restore_clip(&mut self, c: Option<Rect>) {
        self.clip = c;
    }
    /// Clip what is pushed from now on (None: the whole screen). Set inside a layer, the clip moves
    /// with it (a list sliding in with its pane keeps its window on the list).
    pub fn clip(&mut self, r: Option<Rect>) {
        self.clip = match (r, self.layer) {
            (Some(r), Some((dx, _))) => Some(Rect { x: r.x + dx, ..r }),
            (r, _) => r,
        };
    }
    /// The clip pushes are getting now.
    pub fn clip_now(&self) -> Option<Rect> {
        self.clip
    }
    pub fn element(&mut self, mut e: Element) {
        if self.tracking {
            if let Some((dx, _)) = self.layer {
                e.rect.x += dx;
            }
            self.elements.push(e);
        }
    }
    pub fn quads(&self) -> &[Quad] {
        &self.quads
    }
    pub fn elements(&self) -> &[Element] {
        &self.elements
    }
    pub fn batches(&self) -> Vec<Batch> {
        let mut out: Vec<Batch> = Vec::new();
        for (i, (tex, mask, clip)) in self.how.iter().enumerate() {
            match out.last_mut() {
                Some(b) if b.tex == *tex && b.mask == *mask && b.clip == *clip => b.range.end = i as u32 + 1,
                _ => out.push(Batch { tex: *tex, mask: *mask, clip: *clip, range: i as u32..i as u32 + 1 }),
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Rect;

    fn r() -> Rect {
        Rect { x: 0.0, y: 0.0, w: 10.0, h: 10.0 }
    }

    #[test]
    fn the_whole_scene_fade_survives_a_layer_inside_it() {
        // review C: the rest fade's alpha must not be replaced by a toast's or a view's layer
        let mut s = Scene::new([0.0; 4]);
        s.fade(0.5);
        s.layer(0.0, 0.4);
        s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        s.end_layer();
        s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        assert!((s.quads()[0].colour[3] - 0.2).abs() < 1e-6);
        assert!((s.quads()[1].colour[3] - 0.5).abs() < 1e-6, "still faded after the layer ends");
        s.fade(1.0);
        s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        assert_eq!(s.quads()[2].colour[3], 1.0);
        s.fade(0.3);
        s.reset([0.0; 4]);
        s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        assert_eq!(s.quads()[0].colour[3], 1.0, "a new frame starts unfaded");
    }

    #[test]
    fn a_layer_shifts_and_fades_what_is_pushed_inside_it() {
        // a panel sliding in from -90 px at opacity .4: every quad and element in it moves as one
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(true);
        s.layer(-90.0, 0.4);
        s.push(Tex::White, Quad::rect(r(), [1.0, 1.0, 1.0, 0.5]));
        s.element(Element { testid: "play-all", key: String::new(), rect: r(), text: String::new(), state: Default::default() });
        s.end_layer();
        let q = s.quads()[0];
        assert_eq!(q.corners[0], [-90.0, 0.0]);
        assert_eq!(q.corners[3], [-80.0, 10.0]);
        assert!((q.colour[3] - 0.2).abs() < 1e-6);
        assert_eq!(s.elements()[0].rect.x, -90.0);
    }

    #[test]
    fn a_clip_set_inside_a_layer_moves_with_it() {
        // a track list sliding in with its pane keeps its clip on the list, not where it ends up
        let mut s = Scene::new([0.0; 4]);
        s.layer(-90.0, 1.0);
        s.clip(Some(Rect { x: 100.0, y: 0.0, w: 50.0, h: 50.0 }));
        assert_eq!(s.clip_now(), Some(Rect { x: 10.0, y: 0.0, w: 50.0, h: 50.0 }));
        s.clip(None);
        s.end_layer();
    }

    #[test]
    fn a_clip_within_a_clip_is_their_overlap_and_comes_back_unmoved() {
        // a row's title clipped inside the list's clip: never past the list (the owner: a title below it)
        let mut s = Scene::new([0.0; 4]);
        s.layer(-90.0, 1.0);
        s.clip(Some(Rect { x: 100.0, y: 0.0, w: 50.0, h: 50.0 }));
        let was = s.clip_now();
        s.clip_within(Rect { x: 120.0, y: 40.0, w: 100.0, h: 30.0 });
        assert_eq!(s.clip_now(), Some(Rect { x: 30.0, y: 40.0, w: 30.0, h: 10.0 }));
        s.restore_clip(was);
        assert_eq!(s.clip_now(), Some(Rect { x: 10.0, y: 0.0, w: 50.0, h: 50.0 }), "not moved twice");
        s.end_layer();
    }

    #[test]
    fn a_squash_scales_what_is_pushed_about_its_point() {
        // F0.4: a pressed button at 0.9 about its centre
        let mut s = Scene::new([0.0; 4]);
        s.squash(5.0, 5.0, 0.9);
        s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        s.end_squash();
        s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        assert_eq!(s.quads()[0].corners[0], [0.5, 0.5]);
        assert_eq!(s.quads()[0].corners[3], [9.5, 9.5]);
        assert_eq!(s.quads()[1].corners[0], [0.0, 0.0]);
    }

    #[test]
    fn quads_outside_a_layer_are_untouched() {
        let mut s = Scene::new([0.0; 4]);
        s.layer(30.0, 0.5);
        s.end_layer();
        s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        assert_eq!(s.quads()[0].corners[0], [0.0, 0.0]);
        assert_eq!(s.quads()[0].colour[3], 1.0);
    }

    #[test]
    fn consecutive_same_texture_is_one_batch() {
        let mut s = Scene::new([0.0; 4]);
        for t in [Tex::White, Tex::White, Tex::Image(1), Tex::Image(1), Tex::White] {
            s.push(t, Quad::rect(r(), [1.0; 4]));
        }
        let b = s.batches();
        assert_eq!(b.len(), 3);
        assert_eq!((b[0].tex, b[0].range.clone()), (Tex::White, 0..2));
        assert_eq!((b[1].tex, b[1].range.clone()), (Tex::Image(1), 2..4));
        assert_eq!((b[2].tex, b[2].range.clone()), (Tex::White, 4..5));
    }

    #[test]
    fn a_clip_change_splits_a_batch() {
        let mut s = Scene::new([0.0; 4]);
        s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        s.clip(Some(Rect { x: 1.0, y: 1.0, w: 5.0, h: 5.0 }));
        s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        let b = s.batches();
        assert_eq!(b.len(), 2);
        assert_eq!(b[1].clip, Some(Rect { x: 1.0, y: 1.0, w: 5.0, h: 5.0 }));
    }

    #[test]
    fn elements_are_kept_in_push_order() {
        let mut s = Scene::new([0.0; 4]);
        for k in ["a", "b"] {
            s.element(Element { testid: "spine", key: k.into(), rect: r(), text: String::new(), state: Default::default() });
        }
        assert_eq!(s.elements().iter().map(|e| e.key.as_str()).collect::<Vec<_>>(), ["a", "b"]);
    }

    #[test]
    fn a_rect_quad_has_its_corners_in_order() {
        let q = Quad::rect(Rect { x: 1.0, y: 2.0, w: 3.0, h: 4.0 }, [1.0; 4]);
        assert_eq!(q.corners, [[1.0, 2.0], [4.0, 2.0], [1.0, 6.0], [4.0, 6.0]]);
        assert_eq!((q.w, q.uv, q.radii), ([1.0; 4], [0.0, 0.0, 1.0, 1.0], [0.0; 4]));
    }

    #[test]
    fn an_untracked_scene_keeps_no_elements() {
        let mut s = Scene::new([0.0; 4]);
        s.set_tracking(false);
        s.element(Element { testid: "spine", key: "a".into(), rect: r(), text: String::new(), state: Default::default() });
        assert!(s.elements().is_empty());
    }

    #[test]
    fn a_reset_scene_is_empty_but_keeps_its_room() {
        let mut s = Scene::new([0.0; 4]);
        for _ in 0..100 {
            s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        }
        let room = s.capacity();
        s.reset([0.1; 4]);
        assert!(s.quads().is_empty() && s.batches().is_empty());
        assert_eq!(s.clear, [0.1; 4]);
        assert!(s.capacity() >= room);
    }

    #[test]
    fn a_different_mask_splits_a_batch() {
        let mut s = Scene::new([0.0; 4]);
        s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        s.push(Tex::White, Quad { mask: Some((Tex::Image(3), [0.0, 0.0, 1.0, 1.0])), ..Quad::rect(r(), [1.0; 4]) });
        s.push(Tex::White, Quad { mask: Some((Tex::Image(3), [0.5, 0.0, 1.0, 1.0])), ..Quad::rect(r(), [1.0; 4]) });
        let b = s.batches();
        assert_eq!(b.len(), 2, "same mask texture, different uv, same batch");
        assert_eq!(b[1].mask, Some(Tex::Image(3)));
    }

    #[test]
    fn a_white_mask_is_no_mask() {
        let mut s = Scene::new([0.0; 4]);
        s.push(Tex::White, Quad::rect(r(), [1.0; 4]));
        s.push(Tex::White, Quad { mask: Some((Tex::White, [0.0, 0.0, 1.0, 1.0])), ..Quad::rect(r(), [1.0; 4]) });
        assert_eq!(s.batches().len(), 1);
    }
}
