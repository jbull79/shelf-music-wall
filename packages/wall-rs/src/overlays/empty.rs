//! "Nothing on this shelf yet." over a shelf with nothing on it (F-28; theme.css .shelf-empty).

use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::scene::{Element, Scene};
use crate::text::Text;
use crate::ui;

pub const NOTHING: &str = "Nothing on this shelf yet.";

/// What the empty shelf says (a search is stage 4: "Nothing matches “{query}”.").
pub fn message(query: Option<&str>) -> String {
    match query {
        Some(q) if !q.is_empty() => format!("Nothing matches \u{201c}{q}\u{201d}."),
        _ => NOTHING.to_string(),
    }
}

pub fn draw(scene: &mut Scene, text: &mut Text, gpu: Option<&mut Gpu>, m: &Metrics, query: Option<&str>) {
    let s = message(query);
    let st = ui::style(26.0, 400, [1.0, 1.0, 1.0, 0.45]);
    let w = ui::width(text, &s, &st);
    ui::centred(scene, text, gpu, &s, &st, m.w / 2.0, m.h / 2.0);
    if scene.tracking() {
        scene.element(Element { testid: "shelf-empty", key: String::new(), rect: Rect { x: (m.w - w) / 2.0, y: m.h / 2.0 - 16.0, w, h: 32.0 }, text: s, state: Default::default() });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_empty_message_says_what_is_missing() {
        assert_eq!(message(None), "Nothing on this shelf yet.");
        assert_eq!(message(Some("")), "Nothing on this shelf yet.");
        assert_eq!(message(Some("zz")), "Nothing matches \u{201c}zz\u{201d}.");
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut Text::new(1.0), None, &crate::geom::metrics(2560.0, 720.0, 1.0, "auto"), None);
        assert_eq!(s.elements()[0].testid, "shelf-empty");
        assert!(s.quads().iter().all(|q| (q.colour[3] - 0.45).abs() < 1e-6));
    }
}
