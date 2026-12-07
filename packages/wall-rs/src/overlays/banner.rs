//! "Reconnecting…" top right, only after a socket that had opened drops (F-13; App.tsx,
//! theme.css .offline-banner); and in the same place, "Waiting for the music connection…" while
//! the server holds a song whose music is not answering (2026-10-26).

use super::pills::{pill, Pill};
use crate::geom::Metrics;
use crate::gpu::Gpu;
use crate::scene::{Element, Scene};
use crate::text::Text;
use crate::ui;

/// Whether the socket has ever opened, and whether it is open now.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Link {
    ever: bool,
    open: bool,
}

impl Link {
    pub fn opened(&mut self) {
        self.ever = true;
        self.open = true;
    }
    pub fn closed(&mut self) {
        self.open = false;
    }
    /// The banner shows: it was live and now is not.
    pub fn banner(&self) -> bool {
        self.ever && !self.open
    }
}

pub const TEXT: &str = "Reconnecting\u{2026}";

/// Which note shows, if any: the wall's own link down outranks the server's word, which is stale
/// while it is; then a song waiting for its music.
pub fn note<'a>(link: &Link, waiting: Option<&'a str>) -> Option<(&'static str, &'a str)> {
    if link.banner() {
        return Some(("offline-banner", TEXT));
    }
    waiting.map(|w| ("waiting-banner", w))
}

pub fn draw(scene: &mut Scene, text: &mut Text, gpu: Option<&mut Gpu>, m: &Metrics) {
    draw_note(scene, text, gpu, m, ("offline-banner", TEXT));
}

/// The note's look: white words on a fill that stands off the black, with an edge -- read from across
/// the room (the owner, 2026-10-27: the web's grey on 10 % white was too faint).
pub const NOTE: Pill = Pill { pad: [18.0, 9.0], radius: 999.0, fill: [1.0, 1.0, 1.0, 0.28], border: Some([1.0, 1.0, 1.0, 0.5]), ink: ui::FG };

/// The pill top right, with its test id and words.
pub fn draw_note(scene: &mut Scene, text: &mut Text, gpu: Option<&mut Gpu>, m: &Metrics, (testid, words): (&'static str, &str)) {
    let r = pill(scene, text, gpu, words, &NOTE, m.w - 20.0, 14.0, true);
    if scene.tracking() {
        scene.element(Element { testid, key: String::new(), rect: r, text: words.into(), state: Default::default() });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_banner_waits_for_a_socket_that_opened_and_dropped() {
        let mut l = Link::default();
        assert!(!l.banner(), "never opened: no banner");
        l.closed();
        assert!(!l.banner());
        l.opened();
        assert!(!l.banner());
        l.closed();
        assert!(l.banner());
        l.opened();
        assert!(!l.banner());
    }

    #[test]
    fn a_song_waiting_for_its_music_shows_its_note_unless_the_wall_is_reconnecting() {
        let mut l = Link::default();
        l.opened();
        assert_eq!(note(&l, None), None);
        assert_eq!(note(&l, Some("Waiting for the music connection\u{2026}")), Some(("waiting-banner", "Waiting for the music connection\u{2026}")));
        l.closed(); // the wall's own link is down: that is the news, and the server's word is stale
        assert_eq!(note(&l, Some("Waiting for the music connection\u{2026}")), Some(("offline-banner", TEXT)));
    }

    #[test]
    fn the_waiting_note_is_top_right_too() {
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut s = Scene::new([0.0; 4]);
        draw_note(&mut s, &mut Text::new(1.0), None, &m, ("waiting-banner", "Waiting for the music connection\u{2026}"));
        let e = &s.elements()[0];
        assert_eq!((e.testid, e.text.as_str(), e.rect.right(), e.rect.y), ("waiting-banner", "Waiting for the music connection\u{2026}", 2540.0, 14.0));
    }

    #[test]
    fn the_note_is_bright_enough_to_read_across_a_room() {
        // The owner 2026-10-27: grey on 10 % white was too faint
        assert_eq!(NOTE.ink, ui::FG, "white words");
        assert!(NOTE.fill[3] >= 0.25, "a fill that stands off the black: {:?}", NOTE.fill);
        assert!(NOTE.border.is_some(), "an edge");
    }

    #[test]
    fn the_banner_is_top_right() {
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        let mut s = Scene::new([0.0; 4]);
        draw(&mut s, &mut Text::new(1.0), None, &m);
        let r = s.elements()[0].rect;
        assert_eq!((r.right(), r.y), (2540.0, 14.0));
    }
}
