//! The open case (F1.3, F1.6): its front and spine faces turning about the hinge under a 1400 px
//! perspective, the front's shaded joint, the live drop shadow that follows the faces, the badge.

use crate::detail::{Detail, Route};
pub use crate::geom::Rect;
use crate::open::{Phase, Pose};
use crate::scene::{Quad, Scene, Tex};
use crate::server::http::cover_path;
use crate::server::model::Item;
use image::RgbaImage;

/// `.album-cover { perspective: 1400px }`, from the cover's middle.
pub const PERSPECTIVE: f32 = 1400.0;
/// The case's spine face (`.cover-spine`: 46 px, at left -46).
pub const SPINE_FACE_W: f32 = 46.0;
/// `drop-shadow(0 24px 36px rgba(0,0,0,.7))`: down 24, blur 36 (a Gaussian of sigma 18), and the
/// shadow picture's margin past the face (three sigma).
pub const SHADOW_DY: f32 = 24.0;
const SHADOW_SIGMA: f32 = 18.0;
const SHADOW_MARGIN: f32 = 54.0;
const SHADOW_ALPHA: f32 = 0.7;
/// The rounded, shaded joint: `--joint-r` 7 at the hinge, 3 elsewhere; `--joint-w` 14 of shade
/// from `--joint-shade` .45 up to full.
const JOINT_R: f32 = 7.0;
const OPEN_R: f32 = 3.0;
const JOINT_W: f32 = 14.0;
const JOINT_SHADE: f32 = 0.45;

/// Four corners on screen (top-left, top-right, bottom-left, bottom-right) and their perspective
/// weights, for `Quad.corners` and `Quad.w`.
pub type Projected = ([[f32; 2]; 4], [f32; 4]);

/// Points (x, y, z) in the cover's space (z towards the room), seen from in front of the hinge,
/// level with the cover's middle: edge-on, a face is a line at the hinge, so the front folds out of
/// the spine from nothing (the owner, 2026-10-18; the web's `perspective-origin` is the cover's middle,
/// which shows a 110 px sliver edge-on that just appears). A face flat to the room is unchanged.
fn project(c: Rect, pts: [(f32, f32, f32); 4]) -> Projected {
    let (ox, oy) = (c.x, c.y + c.h / 2.0);
    let mut p = [[0.0; 2]; 4];
    let mut w = [1.0; 4];
    for (i, (x, y, z)) in pts.into_iter().enumerate() {
        let s = PERSPECTIVE / (PERSPECTIVE - z);
        p[i] = [ox + (x - ox) * s, oy + (y - oy) * s];
        w[i] = 1.0 / s;
    }
    (p, w)
}

/// A face from `u0` to `u1` along it (0 at the hinge) and `y0` to `y1`, turned `deg` about the hinge.
fn face(c: Rect, deg: f32, (u0, u1): (f32, f32), (y0, y1): (f32, f32)) -> Projected {
    let (s, k) = deg.to_radians().sin_cos();
    let at = |u: f32, y: f32| (c.x + u * k, y, -u * s);
    project(c, [at(u0, y0), at(u1, y0), at(u0, y1), at(u1, y1)])
}

/// The front face, turned `deg` about its left edge (90° edge-on, 0° facing the room).
pub fn front(c: Rect, deg: f32) -> Projected {
    face(c, deg, (0.0, c.w), (c.y, c.bottom()))
}

/// The spine face, turned `deg` about its right edge (0° facing the room, −90° edge-on).
pub fn spine(c: Rect, deg: f32) -> Projected {
    face(c, deg, (-SPINE_FACE_W, 0.0), (c.y, c.bottom()))
}

/// How far right of the hinge the front of a `w`-wide cover reaches on screen, turned `deg`.
pub fn front_reach(w: f32, deg: f32) -> f32 {
    let c = Rect { x: 0.0, y: 0.0, w, h: w };
    front(c, deg).0.iter().map(|p| p[0]).fold(f32::MIN, f32::max)
}

/// The angle at which the front reaches `reach` right of the hinge; `None` when it would not fit
/// even edge-on.
pub fn front_deg_reaching(w: f32, reach: f32) -> Option<f32> {
    if reach < front_reach(w, 90.0) {
        return None;
    }
    if reach >= w {
        return Some(0.0);
    }
    // the reach falls as the front turns towards edge-on: halve the bracket around it
    let (mut open, mut shut) = (0.0f32, 90.0f32);
    for _ in 0..32 {
        let mid = (open + shut) / 2.0;
        if front_reach(w, mid) > reach { open = mid } else { shut = mid }
    }
    Some((open + shut) / 2.0)
}

fn drop((mut p, w): Projected) -> Projected {
    for q in &mut p {
        q[1] += SHADOW_DY;
    }
    (p, w)
}

/// The front's shadow: the face spread by the blur's margin in its own plane, then 24 px down.
pub fn front_shadow(c: Rect, deg: f32) -> Projected {
    drop(face(c, deg, (-SHADOW_MARGIN, c.w + SHADOW_MARGIN), (c.y - SHADOW_MARGIN, c.bottom() + SHADOW_MARGIN)))
}

pub fn spine_shadow(c: Rect, deg: f32) -> Projected {
    drop(face(c, deg, (-SPINE_FACE_W - SHADOW_MARGIN, SHADOW_MARGIN), (c.y - SHADOW_MARGIN, c.bottom() + SHADOW_MARGIN)))
}

/// Whether a projected face shows its front to the room (`backface-visibility: hidden`).
pub fn facing(p: &[[f32; 2]; 4]) -> bool {
    let ring = [p[0], p[1], p[3], p[2]];
    let area: f32 = (0..4).map(|i| ring[i][0] * ring[(i + 1) % 4][1] - ring[(i + 1) % 4][0] * ring[i][1]).sum();
    area > 0.0
}

/// What the case's faces show (JewelCover kinds, F1.6).
#[derive(Clone, Debug, PartialEq)]
pub enum Face {
    /// A sleeve: the large cover on the front; the shelf's own spine picture on the spine, or,
    /// with none on the shelf (the Play Queue's: the album playing), `spine` to fetch.
    Art { cover: String, spine_tex: Option<u64>, spine: Option<String> },
    /// Up to four sleeves: a 2×2 grid on the front, a strip on the spine (small covers).
    Mosaic { covers: Vec<String> },
    /// Nameless: the seeded gradient and its name; the spine in the seeded colour.
    Drawn { seed: String, title: String },
}

/// The faces for an opened spine: from its detail once that has come, else from the shelf's item.
/// `spine_tex` is the shelf's picture of this spine; `now_album` the album playing or paused.
/// `theme` is the shelf's spine style, for a spine fetched rather than the shelf's.
pub fn face_of(route: &Route, detail: Option<&Detail>, item: &Item, spine_tex: Option<u64>, now_album: Option<&str>, theme: &str) -> Face {
    let drawn = || Face::Drawn { seed: item.id.clone(), title: item.title.clone() };
    match route {
        Route::Album(id) => Face::Art { cover: cover_path(id, "large", item.art_hash.as_deref()), spine_tex, spine: None },
        // its spine's colour, never a mosaic of its sleeves (the owner 2026-11-05: too busy to read)
        Route::Playlist(_) => match detail {
            Some(Detail::Playlist { detail, .. }) => Face::Drawn { seed: item.id.clone(), title: detail.name.clone() },
            _ => drawn(),
        },
        Route::Station(n) | Route::Show(n) => match item.art_hash.as_deref() {
            Some(h) => Face::Art { cover: cover_path(&format!("{}:{n}", if matches!(route, Route::Station(_)) { "st" } else { "pc" }), "large", Some(h)), spine_tex, spine: None },
            None => drawn(),
        },
        Route::Queue => match now_album {
            // the album playing's own spine on the spine face (F9.3, QueueView's .cover-spine)
            Some(a) => Face::Art { cover: cover_path(a, "large", None), spine_tex: None, spine: Some(crate::server::http::spine_path(a, theme, None)) },
            None => drawn(),
        },
        // plain colour like the playlists beside it (the owner 2026-11-05)
        Route::Top => drawn(),
        Route::Starred => drawn(),
    }
}

/// A face's mask, `w`×`h` CSS px at `scale`: its rounded corners — 7 px at the hinge, 3 px on the
/// open side (F1.3) — and the joint's shade, .45 at the hinge rising to full over 14 px. The hinge
/// is the front's left edge (`hinge_left`) and the spine face's right. A mask rather than corners
/// in the shader: on the Pi 4 the per-corner code cost every quad's pixels (stage 2, split B).
pub fn face_mask(w: f32, h: f32, scale: f32, hinge_left: bool) -> RgbaImage {
    let (pw, ph) = ((w * scale).round().max(1.0) as u32, (h * scale).round().max(1.0) as u32);
    let (big, small) = (JOINT_R * scale, OPEN_R * scale);
    let (fw, fh) = (pw as f32, ph as f32);
    RgbaImage::from_fn(pw, ph, |x, y| {
        let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
        let from_hinge = if hinge_left { px } else { fw - px };
        let r = if from_hinge < fw / 2.0 { big } else { small };
        // the rounded rect's signed distance at this corner's quarter
        let qx = (px - fw / 2.0).abs() - (fw / 2.0 - r);
        let qy = (py - fh / 2.0).abs() - (fh / 2.0 - r);
        let d = (qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0)) - r;
        let cover = (0.5 - d).clamp(0.0, 1.0);
        let shade = JOINT_SHADE + (1.0 - JOINT_SHADE) * (from_hinge / (JOINT_W * scale)).min(1.0);
        image::Rgba([255, 255, 255, (cover * shade * 255.0).round() as u8])
    })
}

/// The shadow under a face `w`×`h` CSS px: its rounded rect blurred (sigma 18), with the margin
/// the shadow quads spread by, at a quarter of the size (it is all blur).
pub fn shadow_picture(w: f32, h: f32) -> RgbaImage {
    const DOWN: f32 = 4.0;
    let (pw, ph) = (((w + 2.0 * SHADOW_MARGIN) / DOWN).ceil() as u32, ((h + 2.0 * SHADOW_MARGIN) / DOWN).ceil() as u32);
    let m = SHADOW_MARGIN / DOWN;
    let mask: Vec<f32> = (0..pw * ph)
        .map(|i| {
            let (x, y) = ((i % pw) as f32 + 0.5, (i / pw) as f32 + 0.5);
            if x >= m && x <= pw as f32 - m && y >= m && y <= ph as f32 - m { 1.0 } else { 0.0 }
        })
        .collect();
    let a = crate::titles::blur(&mask, pw, ph, SHADOW_SIGMA / DOWN, 0.0);
    RgbaImage::from_fn(pw, ph, |x, y| image::Rgba([255, 255, 255, (a[(y * pw + x) as usize].min(1.0) * 255.0).round() as u8]))
}

/// What the case is drawn with: each face's picture (None: still coming, or a drawn spine) and
/// fill, the joint ramp and the two shadow pictures.
#[derive(Clone, Copy, Debug)]
pub struct CoverPics {
    pub front: Option<Tex>,
    pub spine: Option<Tex>,
    pub front_fill: [f32; 4],
    pub spine_fill: [f32; 4],
    /// The faces' masks (`face_mask`): their corners and the joint's shade.
    pub front_mask: Tex,
    pub spine_mask: Tex,
    pub front_shadow: Tex,
    pub spine_shadow: Tex,
    /// The mosaic's sleeves (0 for a single sleeve or a drawn front), for the test port.
    pub tiles: usize,
}

/// The case at `pose`, its cover square `c`: shadows, then the spine face, then the front.
pub fn draw(scene: &mut Scene, pose: &Pose, c: Rect, pics: &CoverPics) {
    if !pose.case || matches!(pose.phase, Phase::Waiting | Phase::Closed) {
        return;
    }
    let quad = |(corners, w): Projected, colour: [f32; 4], radii: [f32; 4], size: [f32; 2], mask: Option<(Tex, [f32; 4])>| Quad { corners, w, uv: [0.0, 0.0, 1.0, 1.0], colour, radii, size, mask, stroke: 0.0 };
    let shadow = |a: f32| [0.0, 0.0, 0.0, SHADOW_ALPHA * a];
    let sp = spine(c, pose.spine_deg);
    let fr = front(c, pose.front_deg);
    let (show_spine, show_front) = (facing(&sp.0), facing(&fr.0) && pose.front_alpha > 0.0);
    if show_spine {
        let size = [SPINE_FACE_W + 2.0 * SHADOW_MARGIN, c.h + 2.0 * SHADOW_MARGIN];
        scene.push(pics.spine_shadow, quad(spine_shadow(c, pose.spine_deg), shadow(pose.front_alpha), [0.0; 4], size, None));
    }
    if show_front {
        let size = [c.w + 2.0 * SHADOW_MARGIN, c.h + 2.0 * SHADOW_MARGIN];
        scene.push(pics.front_shadow, quad(front_shadow(c, pose.front_deg), shadow(pose.front_alpha), [0.0; 4], size, None));
    }
    let whole = [0.0, 0.0, 1.0, 1.0];
    if show_spine {
        let (tex, mut colour) = pics.spine.map_or((Tex::White, pics.spine_fill), |t| (t, [1.0; 4]));
        colour[3] *= pose.front_alpha;
        scene.push(tex, quad(sp, colour, [0.0; 4], [SPINE_FACE_W, c.h], Some((pics.spine_mask, whole))));
    }
    if show_front {
        let (tex, mut colour) = pics.front.map_or((Tex::White, pics.front_fill), |t| (t, [1.0; 4]));
        colour[3] *= pose.front_alpha;
        scene.push(tex, quad(fr, colour, [0.0; 4], [c.w, c.h], Some((pics.front_mask, whole))));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::detail::{Detail, Route};
    use crate::server::model::{Cover, Item, PlaylistDetail, PlaylistEntry};

    fn cover() -> Rect {
        Rect { x: 266.0, y: 22.0, w: 676.0, h: 676.0 }
    }
    fn near(a: [f32; 2], b: [f32; 2]) -> bool {
        (a[0] - b[0]).abs() < 0.01 && (a[1] - b[1]).abs() < 0.01
    }

    #[test]
    fn the_case_is_drawn_only_once_it_is_out() {
        // the spines go first and the case opens into their room; until then the spine stays
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut o = crate::open::Open::tap(0, 10, &m, 0.0, 0.0, false);
        o.ready(0.0);
        let pics = CoverPics { front: None, spine: None, front_fill: [1.0; 4], spine_fill: [1.0; 4], front_mask: Tex::Image(1), spine_mask: Tex::Image(2), front_shadow: Tex::Image(3), spine_shadow: Tex::Image(4), tiles: 0 };
        let drawn = |p: &Pose| {
            let mut s = Scene::new([0.0; 4]);
            draw(&mut s, p, cover(), &pics);
            s.batches().len()
        };
        let early = o.step(0.0);
        assert_eq!((early.phase, early.case), (Phase::Opening, false));
        assert_eq!(drawn(&early), 0, "nothing of the case yet");
        assert!(drawn(&o.step(900.0)) > 0, "out and turning");
    }

    #[test]
    fn the_fronts_reach_is_its_right_edge_on_screen() {
        let c = cover();
        let right = |deg: f32| front(c, deg).0.iter().map(|p| p[0]).fold(f32::MIN, f32::max) - c.x;
        for deg in [0.0, 10.0, 45.0, 67.5, 89.0, 90.0] {
            assert!((front_reach(c.w, deg) - right(deg)).abs() < 0.01, "at {deg}°");
        }
        assert!((front_reach(c.w, 0.0) - c.w).abs() < 0.01, "open, it is the cover's width");
        assert!(front_reach(c.w, 90.0).abs() < 0.01, "edge-on, a line at the hinge");
    }

    #[test]
    fn the_angle_that_reaches_a_width_is_the_reachs_inverse() {
        let w = 676.0;
        for deg in [0.0, 5.0, 30.0, 45.0, 60.0, 85.0, 90.0] {
            let back = front_deg_reaching(w, front_reach(w, deg)).unwrap();
            assert!((back - deg).abs() < 0.01, "{deg}° came back as {back}°");
        }
        assert_eq!(front_deg_reaching(w, -1.0), None, "no room even edge-on");
        assert_eq!(front_deg_reaching(w, w + 50.0), Some(0.0), "more room than it needs: open");
    }

    #[test]
    fn the_front_is_flat_at_0_degrees_and_edge_on_at_90() {
        let c = cover();
        let (p, w) = front(c, 0.0);
        assert!(near(p[0], [c.x, c.y]) && near(p[1], [c.right(), c.y]) && near(p[2], [c.x, c.bottom()]) && near(p[3], [c.right(), c.bottom()]));
        assert_eq!(w, [1.0; 4]);
        // at 90° the face lies in the plane of the hinge, going back from it: seen from in front of
        // the hinge it is a line there, so the front folds out of the spine from nothing (the owner,
        // 2026-10-18: seen from the cover's middle it was a 110 px sliver that just appeared)
        let (p, w) = front(c, 90.0);
        let s = PERSPECTIVE / (PERSPECTIVE + c.w);
        assert!(near(p[0], [c.x, c.y]) && near(p[2], [c.x, c.bottom()]), "the hinge stays put");
        let oy = c.y + c.h / 2.0;
        assert!(near(p[1], [c.x, oy + (c.y - oy) * s]), "the far edge is behind the hinge: {:?}", p[1]);
        assert!((w[1] - 1.0 / s).abs() < 1e-4 && w[0] == 1.0);
    }

    #[test]
    fn perspective_makes_the_far_edge_shorter() {
        let c = cover();
        let (p, _) = front(c, 45.0);
        let near_h = p[2][1] - p[0][1];
        let far_h = p[3][1] - p[1][1];
        let s = PERSPECTIVE / (PERSPECTIVE + c.w * 45f32.to_radians().sin());
        assert!((far_h / near_h - s).abs() < 1e-3, "{far_h} / {near_h} vs {s}");
    }

    #[test]
    fn the_spine_face_turns_about_the_hinge() {
        let c = cover();
        let (p, _) = spine(c, 0.0);
        assert!(near(p[0], [c.x - SPINE_FACE_W, c.y]) && near(p[3], [c.x, c.bottom()]), "flat, left of the hinge");
        let (p, _) = spine(c, -90.0);
        assert!(near(p[1], [c.x, c.y]) && near(p[3], [c.x, c.bottom()]), "its right edge is the hinge");
        assert!(p[0][0] > c.x - SPINE_FACE_W, "its left edge has gone back");
    }

    #[test]
    fn the_face_masks_round_the_hinge_side_more_and_shade_the_joint() {
        // F1.3: radius 7 at the hinge and 3 elsewhere, and 14 px of shade from .45 at the hinge;
        // in a mask, so the GPU's own shader stays as small as stage 1's
        let m = face_mask(100.0, 100.0, 1.0, true);
        let a = |x: u32, y: u32| m.get_pixel(x, y)[3];
        assert_eq!(a(1, 1), 0, "the 7 px corner at the hinge");
        assert!(a(98, 1) > 200, "the 3 px corner on the open side");
        assert!((a(0, 50) as i32 - 115).abs() < 12, "shade .45 at the hinge: {}", a(0, 50));
        assert_eq!(a(20, 50), 255, "full past 14 px");
        // the spine face's hinge is its right edge
        let s = face_mask(46.0, 100.0, 1.0, false);
        assert_eq!(s.get_pixel(44, 1)[3], 0);
        assert!(s.get_pixel(1, 1)[3] > 200);
        assert!((s.get_pixel(45, 50)[3] as i32 - 115).abs() < 12 && s.get_pixel(20, 50)[3] == 255);
    }

    #[test]
    fn a_face_turned_away_is_not_drawn() {
        // backface-visibility: hidden
        assert!(facing(&front(cover(), 30.0).0));
        assert!(!facing(&front(cover(), 160.0).0));
    }

    #[test]
    fn the_shadow_follows_the_face_24px_down() {
        let c = cover();
        for deg in [0.0, 40.0] {
            let (face, _) = front(c, deg);
            let (sh, _) = front_shadow(c, deg);
            let mid = |q: &[[f32; 2]; 4]| [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4.0, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4.0];
            let (a, b) = (mid(&face), mid(&sh));
            assert!((b[1] - a[1] - SHADOW_DY).abs() < 2.0, "{deg}°: {a:?} {b:?}");
            assert!(sh[0][0] < face[0][0] && sh[3][1] > face[3][1] + SHADOW_DY, "it spreads past the face");
        }
    }

    fn item(id: &str, title: &str) -> Item {
        Item { id: id.into(), title: title.into(), ..Item::default() }
    }

    #[test]
    fn faces_follow_the_web_wall() {
        let album = face_of(&Route::Album("h1:a".into()), None, &Item { art_hash: Some("ff".into()), ..item("h1:a", "A") }, Some(9), None, "slice");
        assert_eq!(album, Face::Art { cover: "/api/art/cover/h1%3Aa/large.jpg?v=ff".into(), spine_tex: Some(9), spine: None });
        let e = |w: &str, h: Option<&str>| PlaylistEntry { work_id: w.into(), album_work_id: Some(w.into()), art_hash: h.map(Into::into), ..PlaylistEntry::default() };
        let pl = Detail::Playlist { detail: PlaylistDetail { id: 1, name: "Mix".into(), auto: None, items: vec![e("a", Some("1")), e("a", Some("1")), e("b", None), e("c", Some("3"))] }, starred: Default::default() };
        // a playlist is its drawn colour, never a mosaic of its sleeves (the owner 2026-11-05: too busy)
        assert_eq!(face_of(&Route::Playlist(1), Some(&pl), &item("playlist:1", "Mix"), None, None, "slice"), Face::Drawn { seed: "playlist:1".into(), title: "Mix".into() });
        let shelf_pl = Item { covers: vec![Cover { id: "z".into(), art_hash: Some("9".into()) }], ..item("playlist:1", "Mix") };
        assert_eq!(face_of(&Route::Playlist(1), None, &shelf_pl, None, None, "slice"), Face::Drawn { seed: "playlist:1".into(), title: "Mix".into() });
        assert_eq!(face_of(&Route::Station(4), None, &item("station:4", "Radio X"), None, None, "slice"), Face::Drawn { seed: "station:4".into(), title: "Radio X".into() });
        let st = Item { art_hash: Some("aa".into()), ..item("station:4", "Radio X") };
        assert_eq!(face_of(&Route::Station(4), None, &st, Some(3), None, "slice"), Face::Art { cover: "/api/art/cover/st%3A4/large.jpg?v=aa".into(), spine_tex: Some(3), spine: None });
        // the queue: the playing album's sleeve, else a drawn "Play Queue"
        assert_eq!(face_of(&Route::Queue, None, &item("queue:", "Play Queue"), None, None, "slice"), Face::Drawn { seed: "queue:".into(), title: "Play Queue".into() });
        // F9.3: the queue's jewel shows the current album's spine on its spine face
        assert_eq!(face_of(&Route::Queue, None, &item("queue:", "Play Queue"), None, Some("h1:now"), "jewel"), Face::Art { cover: "/api/art/cover/h1%3Anow/large.jpg?v=0".into(), spine_tex: None, spine: Some("/api/art/spine/h1%3Anow/jewel/small.png?v=0.2".into()) });
        let jobs = crate::views::face_jobs(&face_of(&Route::Queue, None, &item("queue:", "Play Queue"), None, Some("h1:now"), "jewel"), &crate::geom::metrics(2560.0, 720.0, 1.0, "auto"));
        assert_eq!(jobs.strip.as_ref().map(|j| (j.path.as_str(), j.w)), Some(("/api/art/spine/h1%3Anow/jewel/small.png?v=0.2", SPINE_FACE_W as u32)));
        let top = Detail::Top(Default::default());
        let top_item = Item { covers: vec![Cover { id: "z".into(), art_hash: Some("9".into()) }], ..item("top20:", "Top 20 Played") };
        assert_eq!(face_of(&Route::Top, Some(&top), &top_item, None, None, "slice"), Face::Drawn { seed: "top20:".into(), title: "Top 20 Played".into() });
        assert_eq!(face_of(&Route::Top, None, &top_item, None, None, "slice"), Face::Drawn { seed: "top20:".into(), title: "Top 20 Played".into() });
        assert_eq!(face_of(&Route::Starred, None, &item("favourites:", "Starred songs"), None, None, "slice"), Face::Drawn { seed: "favourites:".into(), title: "Starred songs".into() });
    }
}
