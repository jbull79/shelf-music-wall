//! How each shelf item is drawn as a spine (inventory F-22, F-41).

use crate::server::http::{cover_path, spine_path};
use crate::server::model::Item;

#[derive(Clone, Debug, PartialEq)]
pub enum SpineLook {
    /// The server's rendered spine picture.
    Texture { path: String },
    /// Up to five album covers stacked (a playlist, Top 20, the Play Queue); grey until they come.
    Mosaic { covers: Vec<String> },
    /// A station's logo on its corner colour; grey if it never comes.
    Logo { path: String },
    /// No art: a seeded colour.
    Drawn { fill: [u8; 3] },
    /// A divider; named on the albums and podcasts shelves, unnamed on playlists.
    Bookend { name: Option<String> },
}

const MOSAIC_MAX: usize = 5;

/// What a picture slot shows while its picture loads or if it fails (pixiRenderer.ts PLACEHOLDER_GREY).
pub const PLACEHOLDER_GREY: [u8; 3] = [0x2e, 0x2e, 0x38];

/// The colour under a spine before (or instead of) its picture: grey, or a drawn spine's seeded fill.
pub fn placeholder(look: &SpineLook) -> [u8; 3] {
    match look {
        SpineLook::Drawn { fill } => *fill,
        _ => PLACEHOLDER_GREY,
    }
}

pub fn look_of(item: &Item, theme: &str) -> SpineLook {
    if item.bookend {
        return SpineLook::Bookend { name: Some(item.title.clone()).filter(|t| !t.is_empty()) };
    }
    let art = item.art_id.as_deref().unwrap_or(&item.id);
    // Albums always ask for their spine picture: with no art the server draws a stand-in.
    if item.kind == "albums" {
        return SpineLook::Texture { path: spine_path(art, theme, item.art_hash.as_deref()) };
    }
    if item.art_hash.is_none() {
        if !item.covers.is_empty() {
            let covers = item.covers.iter().take(MOSAIC_MAX).map(|c| cover_path(&c.id, "small", c.art_hash.as_deref())).collect();
            return SpineLook::Mosaic { covers };
        }
        return SpineLook::Drawn { fill: seeded_fill(&item.id) };
    }
    if item.kind == "radio" {
        return SpineLook::Logo { path: cover_path(art, "small", item.art_hash.as_deref()) };
    }
    SpineLook::Texture { path: spine_path(art, theme, item.art_hash.as_deref()) }
}

/// A drawn spine's colour: its seeded hue at HSL(h, .42, .34).
pub fn seeded_fill(id: &str) -> [u8; 3] {
    hsl(seeded_hue(id) as f32, 0.42, 0.34)
}

/// Hues a drawn spine takes, ordered so neighbours sit far apart on the colour wheel.
const PALETTE: [u32; 8] = [210, 20, 140, 290, 45, 175, 330, 95];

/// A drawn spine's hue, from its id. An id ending in a number (`playlist:12`) takes the palette
/// in turn, so playlists made one after another never share a colour (the owner 2026-11-05: the old
/// `hash*31 + c` put `playlist:1`..`:6` one degree apart, all the same green); others hash in.
pub fn seeded_hue(id: &str) -> u32 {
    let digits = id.bytes().rev().take_while(u8::is_ascii_digit).count();
    let n = match id[id.len() - digits..].parse::<u64>() {
        Ok(n) if digits > 0 => n,
        _ => id.encode_utf16().fold(2166136261u32, |h, c| (h ^ c as u32).wrapping_mul(16777619)) as u64,
    };
    PALETTE[(n % PALETTE.len() as u64) as usize]
}

/// CSS hsl(h, s, l) as 8-bit RGB.
pub fn hsl(h: f32, s: f32, l: f32) -> [u8; 3] {
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let hp = (h.rem_euclid(360.0)) / 60.0;
    let x = c * (1.0 - ((hp % 2.0) - 1.0).abs());
    let m = l - c / 2.0;
    let (r, g, b) = match hp {
        h if h < 1.0 => (c, x, 0.0),
        h if h < 2.0 => (x, c, 0.0),
        h if h < 3.0 => (0.0, c, x),
        h if h < 4.0 => (0.0, x, c),
        h if h < 5.0 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let to = |v: f32| ((v + m) * 255.0).round() as u8;
    [to(r), to(g), to(b)]
}

/// With the "none" bookend style the dividers leave the wall; the order stays (F-22).
pub fn bookends_shown(style: &str) -> bool {
    style != "none"
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::model::{Cover, Item};

    fn item(id: &str, kind: &str, hash: Option<&str>) -> Item {
        Item { id: id.into(), kind: kind.into(), art_hash: hash.map(str::to_string), ..Item::default() }
    }

    #[test]
    fn looks_follow_the_web_wall() {
        assert_eq!(look_of(&item("h1:a", "albums", None), "slice"), SpineLook::Texture { path: "/api/art/spine/h1%3Aa/slice/small.png?v=0.2".into() });
        let mut pl = item("playlist:1", "playlists", None);
        pl.covers = vec![Cover { id: "h1:a".into(), art_hash: Some("x".into()) }, Cover { id: "h1:b".into(), art_hash: None }];
        assert_eq!(
            look_of(&pl, "slice"),
            SpineLook::Mosaic { covers: vec!["/api/art/cover/h1%3Aa/small.jpg?v=x".into(), "/api/art/cover/h1%3Ab/small.jpg?v=0".into()] }
        );
        let mut st = item("station:2", "radio", Some("aa"));
        st.art_id = Some("st:2".into());
        assert_eq!(look_of(&st, "slice"), SpineLook::Logo { path: "/api/art/cover/st%3A2/small.jpg?v=aa".into() });
        assert_eq!(look_of(&item("station:7", "radio", None), "slice"), SpineLook::Drawn { fill: seeded_fill("station:7") });
        let mut pod = item("podcast:3", "podcasts", Some("ph"));
        pod.art_id = Some("pod:3".into());
        assert_eq!(look_of(&pod, "jewel"), SpineLook::Texture { path: "/api/art/spine/pod%3A3/jewel/small.png?v=ph.2".into() });
        let mut b = item("bookend:podcasts:Comedy", "podcasts", None);
        b.bookend = true;
        b.title = "Comedy".into();
        assert_eq!(look_of(&b, "slice"), SpineLook::Bookend { name: Some("Comedy".into()) });
        let mut unnamed = item("bookend:songs", "playlists", None);
        unnamed.bookend = true;
        assert_eq!(look_of(&unnamed, "slice"), SpineLook::Bookend { name: None });
    }

    #[test]
    fn neighbouring_playlists_get_clearly_different_colours() {
        // The owner 2026-11-05: playlist:1..6 all came out the same green (hues 1 degree apart)
        let hues: Vec<u32> = (1..=8).map(|n| seeded_hue(&format!("playlist:{n}"))).collect();
        let gap = |a: u32, b: u32| { let d = a.abs_diff(b); d.min(360 - d) };
        for w in hues.windows(2) {
            assert!(gap(w[0], w[1]) >= 60, "{hues:?}");
        }
        assert_eq!(hues.iter().collect::<std::collections::HashSet<_>>().len(), 8, "{hues:?}");
        let fixed = ["queue:", "top20:", "favourites:"].map(seeded_hue);
        assert!(gap(fixed[0], fixed[1]) >= 60 && gap(fixed[1], fixed[2]) >= 60, "{fixed:?}");
    }

    #[test]
    fn mosaics_take_at_most_five_covers() {
        let mut pl = item("top20:", "playlists", None);
        pl.covers = (0..8).map(|i| Cover { id: format!("h1:{i}"), art_hash: None }).collect();
        match look_of(&pl, "slice") {
            SpineLook::Mosaic { covers, .. } => assert_eq!(covers.len(), 5),
            l => panic!("{l:?}"),
        }
    }

    #[test]
    fn a_drawn_fill_is_its_palette_hue() {
        assert_eq!(seeded_fill("playlist:1"), hsl(PALETTE[1] as f32, 0.42, 0.34));
        assert_eq!(seeded_hue("playlist:9"), seeded_hue("playlist:1"), "the palette wraps");
        // any text hashes in: accents, a surrogate pair, CJK, nothing at all
        for id in ["playlist:Café", "station:📻", "podcast:日本", ""] {
            assert!(PALETTE.contains(&seeded_hue(id)), "{id}");
        }
    }

    #[test]
    fn the_none_style_hides_bookends() {
        assert!(!bookends_shown("none"));
        for s in ["walnut", "divider", "brass", "marble", "neon", "colour"] {
            assert!(bookends_shown(s));
        }
    }

    #[test]
    fn a_mosaic_or_logo_waits_in_grey_like_any_picture() {
        // pixiRenderer.ts: textured, mosaic and logo slots fill PLACEHOLDER_GREY; only drawn ones are seeded
        assert_eq!(placeholder(&SpineLook::Mosaic { covers: vec![] }), PLACEHOLDER_GREY);
        assert_eq!(placeholder(&SpineLook::Logo { path: String::new() }), PLACEHOLDER_GREY);
        assert_eq!(placeholder(&SpineLook::Texture { path: String::new() }), PLACEHOLDER_GREY);
        assert_eq!(placeholder(&SpineLook::Drawn { fill: [1, 2, 3] }), [1, 2, 3]);
    }
}
