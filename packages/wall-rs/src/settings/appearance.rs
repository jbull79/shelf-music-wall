//! Settings > Appearance (inventory 1.1–1.10; web Settings.tsx, SpineWidthFold.tsx,
//! AlbumsFold.tsx): the cards' words and keys, the spine width's slider and its saving.

/// A card's value, name, description and test id.
pub type Choice = (&'static str, &'static str, &'static str, &'static str);

pub const ANIMATIONS: [Choice; 2] = [
    ("swing", "Turn", "The spine turns out of the shelf like a CD case, showing its cover.", "animation-swing"),
    ("instant", "Instant", "No movement at all. The album is simply there.", "animation-instant"),
];

pub const TITLE_DIRS: [Choice; 2] = [
    ("down", "Top to bottom", "Titles read downward — the usual way a spine sits on a shelf.", "title-dir-down"),
    ("up", "Bottom to top", "Titles read upward, the way spines face on many record shelves.", "title-dir-up"),
];

pub const SORTS: [Choice; 7] = [
    ("artist", "Artist A–Z", "By album artist, then year — the shelf's usual order.", "album-sort-artist"),
    ("title", "Title A–Z", "By album title, whoever made it.", "album-sort-title"),
    ("genre", "Genre", "In genre groups (Rock, Soul…), each with a bookend.", "album-sort-genre"),
    ("year-new", "Newest first", "Newest releases first, a bookend for each decade.", "album-sort-year-new"),
    ("year-old", "Oldest first", "Oldest releases first, a bookend for each decade.", "album-sort-year-old"),
    ("added", "Recently added", "The albums that arrived most recently, first.", "album-sort-added"),
    ("played", "Most played", "The albums you play most, first.", "album-sort-played"),
];

pub const BOOKENDS: [Choice; 7] = [
    ("walnut", "Walnut wedge", "A sloped block of dark wood, its name carved in.", "bookend-style-walnut"),
    ("divider", "Record-shop divider", "A cream card with a yellow tab, like a shop rack.", "bookend-style-divider"),
    ("brass", "Brass plate", "A tall, narrow polished plate, engraved.", "bookend-style-brass"),
    ("marble", "Marble block", "A short pale block on a thin plinth.", "bookend-style-marble"),
    ("neon", "Neon sign", "A black block with its name glowing pink.", "bookend-style-neon"),
    ("colour", "Colour block", "A solid block, each group always its own colour.", "bookend-style-colour"),
    ("none", "None", "No bookends: the groups run straight on, still in order.", "bookend-style-none"),
];

/// Whether anything opened (album, playlist, station, show, ...) shows its buttons and list, or its
/// cover alone (the owner, 2026-10-27).
pub const TRACKS_ON_OPEN: [Choice; 2] = [
    ("on", "Contents shown", "An album, playlist, station or show opens with its buttons and its list.", "album-tracks-on"),
    ("off", "Cover only", "Just the cover, with play on it. \u{2630} brings the rest.", "album-tracks-off"),
];

pub const TRACK_ROWS: [Choice; 2] = [
    ("compact", "Compact", "Fits more of an album's tracks on the panel before it scrolls.", "track-rows-compact"),
    ("large", "Large", "Taller rows — a bigger target for a finger.", "track-rows-large"),
];

pub const BOARDS: [Choice; 5] = [
    ("none", "None", "No board — the spines stand on the plain ground.", "board-none"),
    ("white", "White wood", "A painted white board. Bright, and suits a modern room.", "board-white"),
    ("oak", "Oak", "Warm mid-brown timber with an open grain.", "board-oak"),
    ("maple", "Maple", "Pale golden wood with a fine, even grain.", "board-maple"),
    ("pine", "Pine", "Light, knotty softwood — a country-shelf look.", "board-pine"),
];

pub const SEARCH: [Choice; 2] = [
    ("off", "Classic", "Type to filter the spines in place: an album stays when its title, artist or one of its songs matches.", "search-mode-classic"),
    ("on", "Albums, songs & artists", "Grouped results — artists, albums and songs. A song opens its album; an artist shows their albums.", "search-mode-rich"),
];

pub const PODCASTS: [Choice; 2] = [
    ("on", "On", "A Podcasts shelf, and 🎙️ at the top to find shows.", "podcasts-on"),
    ("off", "Off", "No shelf and no checking for episodes. Your shows and places are kept.", "podcasts-off"),
];

pub const PODCAST_END: [Choice; 3] = [
    ("stop", "Stop", "Stop playing.", "podcast-end-stop"),
    ("next", "Next episode", "Play the show's next episode.", "podcast-end-next"),
    ("queue", "Carry on", "Carry on with the queue.", "podcast-end-queue"),
];

/// The spine width's note (SpineWidthFold.tsx).
pub const WIDTH_NOTE: &str = "How wide a spine is drawn. A pixel is a different size on every screen, so the width the wall looks right at is the one you can see it at.";

/// The slider's ends and step (spineMetrics.ts).
pub const WIDTH_MIN: f32 = 32.0;
pub const WIDTH_MAX: f32 = 84.0;
pub const WIDTH_STEP: f32 = 2.0;

/// The named stops along the slider: id, name, px.
pub const STOPS: [(&str, &str, f32); 6] = [
    ("skinny", "skinny", 32.0),
    ("skinny-fat", "skinny fat", 40.0),
    ("medium", "medium", 46.0),
    ("medium-fat", "medium fat", 56.0),
    ("fat", "fat", 68.0),
    ("fat-fat", "fat fat", 84.0),
];

/// What to call a width (spineWidthLabel): a stop's name, or the two stops it sits between.
pub fn width_label(px: f32) -> String {
    if let Some(s) = STOPS.iter().find(|s| s.2 == px) {
        return s.1.into();
    }
    let above = STOPS.iter().find(|s| s.2 > px);
    let below = STOPS.iter().rev().find(|s| s.2 < px);
    match (below, above) {
        (Some(b), Some(a)) => format!("between {} and {}", b.1, a.1),
        (None, _) => STOPS[0].1.into(),
        (_, None) => STOPS[STOPS.len() - 1].1.into(),
    }
}

/// The readout under the slider: "automatic · 46px" while auto and not dragged, else the label.
pub fn width_readout(auto: bool, dragged: Option<f32>, shown: f32) -> String {
    if auto && dragged.is_none() {
        format!("automatic · {shown}px")
    } else {
        format!("{} · {shown}px", width_label(shown))
    }
}

/// A width as the range input holds it: on its 2 px steps from 32, a half rounding up (HTML's
/// value sanitisation), within the ends.
pub fn snap(v: f32) -> f32 {
    (WIDTH_MIN + ((v - WIDTH_MIN) / WIDTH_STEP + 0.5).floor() * WIDTH_STEP).clamp(WIDTH_MIN, WIDTH_MAX)
}

/// A place along the slider (0..1) as a width on its 2 px steps.
pub fn width_at(frac: f32) -> f32 {
    let steps = ((frac.clamp(0.0, 1.0) * (WIDTH_MAX - WIDTH_MIN)) / WIDTH_STEP).round();
    WIDTH_MIN + steps * WIDTH_STEP
}

/// Saving a drag (throttleLatest at 150 ms): the first value at once, then at most one every
/// 150 ms, always the newest; a flush sends now.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Throttle {
    last: Option<f64>,
    pending: Option<String>,
    due: Option<f64>,
}

pub const SAVE_EVERY_MS: f64 = 150.0;

impl Throttle {
    /// A new value at `now`: sent at once (Some) if the last send was long enough ago and none is
    /// waiting; otherwise kept as the newest, to go when the time is up.
    pub fn offer(&mut self, v: String, now: f64) -> Option<String> {
        if self.due.is_none() && self.last.is_none_or(|l| now - l >= SAVE_EVERY_MS) {
            self.last = Some(now);
            return Some(v);
        }
        self.pending = Some(v);
        let last = self.last.unwrap_or(now);
        self.due.get_or_insert(last + SAVE_EVERY_MS);
        None
    }
    /// When the waiting value goes.
    pub fn due(&self) -> Option<f64> {
        self.due
    }
    /// The waiting value, if its time has come at `now`.
    pub fn fire(&mut self, now: f64) -> Option<String> {
        if self.due.is_some_and(|d| d <= now) {
            self.due = None;
            self.last = Some(now);
            return self.pending.take();
        }
        None
    }
    /// The waiting value, now, whatever its time (the panel is going).
    pub fn take_pending(&mut self) -> Option<String> {
        self.due = None;
        self.pending.take()
    }
    /// Send `v` now, whatever was waiting.
    pub fn flush(&mut self, v: String, now: f64) -> String {
        self.due = None;
        self.pending = None;
        self.last = Some(now);
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_spine_width_readout_names_the_stop_or_the_two_either_side() {
        assert_eq!(width_readout(true, None, 46.0), "automatic · 46px");
        assert_eq!(width_readout(true, Some(56.0), 56.0), "medium fat · 56px", "dragged off auto");
        assert_eq!(width_readout(false, None, 50.0), "between medium and medium fat · 50px");
        assert_eq!(width_label(32.0), "skinny");
        assert_eq!(width_label(84.0), "fat fat");
        assert_eq!(width_label(30.0), "skinny");
        assert_eq!(width_at(0.0), 32.0);
        assert_eq!(width_at(1.0), 84.0);
        assert_eq!(width_at(0.5), 58.0);
        assert_eq!(width_at(0.27), 46.0, "to the nearest 2 px step");
    }

    #[test]
    fn a_slider_drag_saves_at_most_every_150_ms_and_always_the_last() {
        // Review Focus 5
        let mut t = Throttle::default();
        assert_eq!(t.offer("40".into(), 0.0), Some("40".into()), "the first at once");
        assert_eq!(t.offer("42".into(), 10.0), None);
        assert_eq!(t.offer("44".into(), 60.0), None);
        assert_eq!(t.due(), Some(150.0));
        assert_eq!(t.fire(149.0), None);
        assert_eq!(t.fire(150.0), Some("44".into()), "the newest when the time is up");
        assert_eq!(t.offer("46".into(), 200.0), None, "within 150 of the last send");
        assert_eq!(t.flush("48".into(), 210.0), "48", "the lift sends the last now");
        assert_eq!(t.due(), None, "and nothing is left waiting");
        assert_eq!(t.fire(1000.0), None);
        assert_eq!(t.offer("50".into(), 400.0), Some("50".into()), "long after: at once again");
    }
}
