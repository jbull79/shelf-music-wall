//! "Artwork is still coming in: 12 of 40 albums", quietly in the corner while a big batch of new
//! albums gets its spines (F-26; welcome/ArtComing.tsx, theme.css .art-coming).

use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::scene::{Element, Scene};
use crate::server::model::ArtCount;
use crate::text::Text;
use crate::ui;

/// Below this a batch is routine: not worth a word.
pub const ART_BATCH: u64 = 10;
/// How often the wall asks, ms.
pub const ART_POLL_MS: u64 = 15_000;

pub fn art_text(art: Option<ArtCount>) -> Option<String> {
    let a = art?;
    (a.total >= ART_BATCH).then(|| format!("Artwork is still coming in: {} of {} albums", a.done, a.total))
}

/// A pill of text: its padding, radius, fill and optional border.
pub struct Pill {
    pub pad: [f32; 2],
    pub radius: f32,
    pub fill: [f32; 4],
    pub border: Option<[f32; 4]>,
    pub ink: [f32; 4],
}

/// Draw a pill with its top-left at (x, y) (or its right edge at x when `from_right`); its rect.
#[allow(clippy::too_many_arguments)]
pub fn pill(scene: &mut Scene, text: &mut Text, gpu: Option<&mut Gpu>, s: &str, p: &Pill, x: f32, y: f32, from_right: bool) -> Rect {
    let st = ui::style(15.0, 400, p.ink);
    let tw = ui::width(text, s, &st);
    let w = tw + 2.0 * p.pad[0];
    let h = (15.0 * 1.2 + 2.0 * p.pad[1]).round();
    let r = Rect { x: if from_right { x - w } else { x }, y, w, h };
    ui::fill(scene, r, p.radius.min(h / 2.0), p.fill);
    if let Some(b) = p.border {
        ui::border(scene, r, p.radius.min(h / 2.0), b);
    }
    ui::centred(scene, text, gpu, s, &st, r.x + w / 2.0, r.y + h / 2.0);
    r
}

pub fn draw_art(scene: &mut Scene, text: &mut Text, gpu: Option<&mut Gpu>, m: &Metrics, s: &str) {
    let p = Pill { pad: [14.0, 8.0], radius: 18.0, fill: [20.0 / 255.0, 20.0 / 255.0, 24.0 / 255.0, 0.85], border: Some([1.0, 1.0, 1.0, 0.1]), ink: [1.0, 1.0, 1.0, 0.75] };
    let h = (15.0f32 * 1.2 + 16.0).round();
    let r = pill(scene, text, gpu, s, &p, 16.0, m.h - 16.0 - h, false);
    if scene.tracking() {
        scene.element(Element { testid: "art-coming", key: String::new(), rect: r, text: s.to_string(), state: Default::default() });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn art_pill_from_ten_albums() {
        assert_eq!(art_text(None), None);
        assert_eq!(art_text(Some(ArtCount { done: 2, total: 9 })), None);
        assert_eq!(art_text(Some(ArtCount { done: 3, total: 10 })).as_deref(), Some("Artwork is still coming in: 3 of 10 albums"));
    }

    #[test]
    fn the_art_pill_sits_bottom_left() {
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut s = Scene::new([0.0; 4]);
        draw_art(&mut s, &mut Text::new(1.0), None, &m, "Artwork is still coming in: 3 of 10 albums");
        let r = s.elements()[0].rect;
        assert_eq!((r.x, r.bottom()), (16.0, 720.0 - 16.0));
    }
}
