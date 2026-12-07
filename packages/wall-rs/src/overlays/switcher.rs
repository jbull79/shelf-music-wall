//! The shelf switcher: a tab per shelf down the right edge, the current one marked; a tap pans
//! the wall to that shelf's start (F-24; Shelves.tsx, theme.css .shelf-switch).

use super::Action;
use crate::geom::{Metrics, Rect};
use crate::gpu::Gpu;
use crate::scene::{Element, Scene};
use crate::text::Text;
use crate::ui;

const RIGHT: f32 = 30.0;
const GAP: f32 = 8.0;
const H: f32 = 44.0;
const PAD: f32 = 18.0;
const INNER_GAP: f32 = 10.0;
const LABEL: f32 = 17.0;
const COUNT: f32 = 15.0;
const BG: [f32; 4] = [10.0 / 255.0, 10.0 / 255.0, 12.0 / 255.0, 0.72];
const IDLE: [f32; 4] = [1.0, 1.0, 1.0, 0.45];

/// One tab: its shelf's kind, label and count, and where it is.
#[derive(Clone, Debug, PartialEq)]
pub struct Tab {
    pub kind: String,
    pub label: String,
    pub count: usize,
    pub rect: Rect,
}

/// The tabs for these shelves, their column's right edge `right_gap` px in from the screen's right
/// (30, or clear of the A–Z rail when it shows). None for one shelf or none.
pub fn layout(text: &mut Text, m: &Metrics, shelves: &[(String, String, usize)], right_gap: f32) -> Vec<Tab> {
    if shelves.len() < 2 {
        return Vec::new();
    }
    let ls = ui::style(LABEL, 400, ui::FG);
    let cs = ui::style(COUNT, 400, ui::FG);
    // a flex column stretches every tab to the widest
    let w = shelves.iter().map(|(_, l, c)| ui::width(text, l, &ls) + INNER_GAP + ui::width(text, &c.to_string(), &cs)).fold(0.0, f32::max) + 2.0 * PAD;
    let total = shelves.len() as f32 * H + (shelves.len() - 1) as f32 * GAP;
    let top = ((m.h - total) / 2.0).round();
    let x = m.w - right_gap - w;
    shelves
        .iter()
        .enumerate()
        .map(|(i, (kind, label, count))| Tab { kind: kind.clone(), label: label.clone(), count: *count, rect: Rect { x, y: top + i as f32 * (H + GAP), w, h: H } })
        .collect()
}

/// The column's right edge from the screen's right: 30 px, or 40 px clear of the rail's left edge
/// (spec bug 2: on the web the two overlap).
pub fn right_gap(rail: Option<Rect>, m: &Metrics) -> f32 {
    match rail {
        Some(r) => (m.w - r.x) + 40.0,
        None => RIGHT,
    }
}

pub fn draw(scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, tabs: &[Tab], current: usize) {
    // every tab's shape, then every tab's words: two draws, not two a tab
    for (i, t) in tabs.iter().enumerate() {
        ui::fill(scene, t.rect, H / 2.0, BG);
        if i == current {
            ui::border(scene, t.rect, H / 2.0, ui::LINE);
        }
    }
    for (i, t) in tabs.iter().enumerate() {
        let on = i == current;
        let ink = if on { ui::FG } else { IDLE };
        let ls = ui::style(LABEL, 400, ink);
        let cs = ui::style(COUNT, 400, [ink[0], ink[1], ink[2], ink[3] * 0.4]);
        let count = t.count.to_string();
        let (lw, cw) = (ui::width(text, &t.label, &ls), ui::width(text, &count, &cs));
        let cy = t.rect.y + H / 2.0;
        // right-aligned in the tab (justify-content: flex-end)
        let cx_count = t.rect.right() - PAD - cw / 2.0;
        let cx_label = t.rect.right() - PAD - cw - INNER_GAP - lw / 2.0;
        ui::centred(scene, text, gpu.as_deref_mut(), &t.label, &ls, cx_label, cy);
        ui::centred(scene, text, gpu.as_deref_mut(), &count, &cs, cx_count, cy);
        if scene.tracking() {
            let mut state = serde_json::Map::new();
            state.insert("active".into(), on.into());
            scene.element(Element { testid: "shelf-tab", key: t.kind.clone(), rect: t.rect, text: format!("{}{}", t.label, t.count), state });
        }
    }
}

pub fn hit(tabs: &[Tab], x: f32, y: f32) -> Option<Action> {
    tabs.iter().position(|t| t.rect.contains(x, y)).map(Action::ShowShelf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;

    fn shelves() -> Vec<(String, String, usize)> {
        [("albums", "Albums", 1387), ("recent", "Recent", 40), ("playlists", "Playlists", 5), ("radio", "Radio", 9), ("podcasts", "Podcasts", 6)]
            .iter()
            .map(|(k, l, c)| (k.to_string(), l.to_string(), *c))
            .collect()
    }

    #[test]
    fn the_switcher_lists_every_shelf_with_counts_and_marks_the_current() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut t = Text::new(1.0);
        let tabs = layout(&mut t, &m, &shelves(), 30.0);
        assert_eq!(tabs.len(), 5);
        assert!(tabs.iter().all(|t| t.rect.w == tabs[0].rect.w && t.rect.h == 44.0 && t.rect.right() == 2560.0 - 30.0));
        assert_eq!(tabs[1].rect.y - tabs[0].rect.y, 52.0, "44 tall, 8 apart");
        let mid = (tabs[0].rect.y + tabs[4].rect.bottom()) / 2.0;
        assert!((mid - 360.0).abs() <= 0.5, "centred down the edge: {mid}");
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut t, None, &tabs, 3);
        let els: Vec<_> = s.elements().iter().filter(|e| e.testid == "shelf-tab").collect();
        assert_eq!(els.len(), 5);
        assert_eq!(els[3].key, "radio");
        assert_eq!(els[3].state["active"], true);
        assert_eq!(els[0].text, "Albums1387");
        assert_eq!(s.quads().iter().filter(|q| q.stroke > 0.0).count(), 1, "the current one has the line border");
        let r = tabs[2].rect;
        assert_eq!(hit(&tabs, r.x + 5.0, r.y + 5.0), Some(Action::ShowShelf(2)));
        assert_eq!(hit(&tabs, 10.0, 10.0), None);
    }

    #[test]
    fn no_switcher_for_one_shelf() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut t = Text::new(1.0);
        assert!(layout(&mut t, &m, &shelves()[..1], 30.0).is_empty());
        assert!(layout(&mut t, &m, &[], 30.0).is_empty());
    }

    #[test]
    fn rail_and_switcher_do_not_overlap() {
        // spec bug 2: on the web the rail (right 2) and the switcher (right 30) overlap
        for (w, h) in [(2560.0, 720.0), (1600.0, 450.0), (1920.0, 1080.0)] {
            let m = metrics(w, h, 1.0, "auto");
            let rail = crate::overlays::rail::rect(&m);
            let tabs = layout(&mut Text::new(1.0), &m, &shelves(), right_gap(Some(rail), &m));
            assert!(tabs.iter().all(|t| t.rect.right() <= rail.x - 40.0 + 0.01), "{w}x{h}");
        }
        assert_eq!(right_gap(None, &metrics(2560.0, 720.0, 1.0, "auto")), 30.0, "no rail: where the web has it");
    }

    #[test]
    fn the_switcher_is_two_draws_not_two_a_tab() {
        let m = metrics(2560.0, 720.0, 1.0, "auto");
        let mut t = Text::new(1.0);
        let tabs = layout(&mut t, &m, &shelves(), 30.0);
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut t, None, &tabs, 0);
        assert!(s.batches().len() <= 2, "{} batches", s.batches().len());
    }
}
