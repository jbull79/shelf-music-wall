//! Resting while music plays (F14.3; web rest/RestView.tsx `NowResting`, rest.css
//! `.rest-playing`): the cover full height, the track's words beside it, the meter filling the rest.

use crate::art::{job_id, Job};
use crate::geom::{Metrics, Rect};
use crate::server::model::PlayerState;
use crate::text::{Style, Text};

/// What the resting wall shows of the music.
#[derive(Clone, Debug, PartialEq)]
pub struct NowResting {
    pub art: Option<String>,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub where_: Option<String>,
}

/// The music to rest with: only while it plays with something current (else the clock).
pub fn now_resting(player: &PlayerState, this_screen: bool) -> Option<NowResting> {
    let c = &player.raw["current"];
    if player.status != "playing" || !c.is_object() {
        return None;
    }
    let text = |v: &serde_json::Value| v.as_str().filter(|s| !s.is_empty()).map(str::to_string);
    // a station has no album: its logo, which the art cache keys `st:<id>` (server radio/logo.ts)
    let station = c["workId"].as_str().and_then(|w| w.strip_prefix("station:")).map(|n| format!("st:{n}"));
    let art = player.live_art().map(str::to_string).or_else(|| text(&c["albumWorkId"]).or(station).map(|a| crate::server::http::cover_path(&a, "large", None)));
    let sink = text(&player.raw["sink"]).unwrap_or_default();
    Some(NowResting {
        art,
        title: player.live_title().map(str::to_string).or_else(|| text(&c["title"])).unwrap_or_default(),
        artist: text(&c["artist"]).unwrap_or_default(),
        album: text(&c["album"]),
        // ruling 5: This screen is the wall's own: no "Playing on"
        where_: (!this_screen && sink != "browser").then(|| format!("Playing on {sink}")),
    })
}

/// One line of the track block.
#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub s: String,
    pub st: Style,
    pub at: [f32; 2],
    pub testid: &'static str,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PlayingLaid {
    pub cover: Rect,
    pub lines: Vec<Line>,
    pub meter: Rect,
    /// The cover's shadow: strips around it, never over it (ruling 7), each with its alpha.
    pub shadow: Vec<(Rect, f32)>,
}

const PAD: [f32; 2] = [70.0, 60.0];
const GAP: f32 = 56.0;
const TRACK_W: f32 = 560.0;

/// Where a word may break: after a hyphen or slash, but not one that starts the word nor one
/// before a digit (UAX #14 LB20.1, LB25, as Chromium breaks), each piece with whether a space
/// comes before it.
fn pieces(s: &str) -> Vec<(String, bool)> {
    let mut out: Vec<(String, bool)> = Vec::new();
    for word in s.split_whitespace() {
        let chars: Vec<char> = word.chars().collect();
        let mut piece = String::new();
        let mut first = true;
        for (i, c) in chars.iter().enumerate() {
            piece.push(*c);
            let breaks = matches!(c, '-' | '\u{2010}' | '\u{2013}' | '/') && i > 0 && chars.get(i + 1).is_some_and(|n| !n.is_ascii_digit());
            if breaks {
                out.push((std::mem::take(&mut piece), first));
                first = false;
            }
        }
        if !piece.is_empty() {
            out.push((piece, first));
        }
    }
    out
}

/// Words wrapped into lines `w` wide, as CSS breaks them; with `letters`, a piece too long for a
/// line is broken where it must (`overflow-wrap: anywhere`, the title's alone), else it is kept
/// whole and runs past.
fn wrap_anywhere(text: &mut Text, s: &str, st: &Style, w: f32, letters: bool) -> Vec<String> {
    let pieces = pieces(s);
    let mut out: Vec<String> = Vec::new();
    let mut line = String::new();
    for (piece, spaced) in pieces {
        let candidate = if line.is_empty() { piece.clone() } else if spaced { format!("{line} {piece}") } else { format!("{line}{piece}") };
        if crate::ui::width(text, &candidate, st) <= w {
            line = candidate;
            continue;
        }
        if !line.is_empty() {
            out.push(std::mem::take(&mut line));
        }
        if !letters {
            line = piece;
            continue;
        }
        // the piece alone: broken by letters while it is too long
        let mut part = String::new();
        for ch in piece.chars() {
            let next = format!("{part}{ch}");
            if !part.is_empty() && crate::ui::width(text, &next, st) > w {
                out.push(std::mem::replace(&mut part, ch.to_string()));
            } else {
                part = next;
            }
        }
        line = part;
    }
    if !line.is_empty() || out.is_empty() {
        out.push(line);
    }
    out
}

/// Lay the playing rest out (rest.css .rest-playing): padding 60/70, gap 56, the cover full height
/// and square, the track block 560 wide and centred down the row, the meter the rest.
pub fn layout_playing(m: &Metrics, text: &mut Text, n: &NowResting) -> PlayingLaid {
    let h = (m.h - 2.0 * PAD[1]).max(0.0);
    let cover = Rect { x: PAD[0], y: PAD[1], w: h, h };
    let tx = cover.right() + GAP;
    // the block shrinks before either gap does (flex 0 1 560 between two fixed gaps)
    let tw = TRACK_W.min((m.w - PAD[0] - tx - GAP).max(0.0));
    // CSS line-height: normal, from the face (review C side by side)
    let lh = text.normal_line_height();
    let st = |size: f32, weight: u16, a: f32| crate::ui::style(size, weight, [1.0, 1.0, 1.0, a]);
    // each line: its words, style, line height and the gap above it; every div wraps within the
    // block, its margin above its first line only, and an empty one is its margin alone
    let mut rows: Vec<(String, Style, f32, f32, &'static str)> = Vec::new();
    // an empty div's margin collapses through it with the next one's (the larger wins, review C)
    let mut gap_over: f32 = 0.0;
    let mut block = |rows: &mut Vec<(String, Style, f32, f32, &'static str)>, s: &str, st: Style, lh: f32, gap: f32, testid: &'static str, letters: bool| {
        if s.is_empty() {
            gap_over = gap_over.max(gap);
            return;
        }
        for (i, l) in wrap_anywhere(text, s, &st, tw, letters).into_iter().enumerate() {
            let g = if i == 0 { std::mem::take(&mut gap_over).max(gap) } else { 0.0 };
            rows.push((l, st, lh, g, testid));
        }
    };
    block(&mut rows, &n.title, st(44.0, 700, 1.0), 44.0 * 1.15, 0.0, "rest-title", true);
    block(&mut rows, &n.artist, st(30.0, 400, 0.8), 30.0 * lh, 12.0, "rest-artist", false);
    if let Some(a) = &n.album {
        block(&mut rows, a, st(24.0, 400, 0.55), 24.0 * lh, 8.0, "rest-album", false);
    }
    if let Some(w) = &n.where_ {
        block(&mut rows, w, st(20.0, 400, 0.6), 20.0 * lh, 22.0, "rest-where", false);
    }
    // a margin with nothing after it stays inside the block (the track box is its own BFC)
    let trailing = gap_over;
    let total: f32 = rows.iter().map(|r| r.2 + r.3).sum::<f32>() + trailing;
    let mut y = PAD[1] + (h - total) / 2.0;
    let mut lines = Vec::new();
    for (s, st, lh, gap, testid) in rows {
        y += gap;
        lines.push(Line { s, st, at: [tx, y], testid });
        y += lh;
    }
    let mx = tx + tw + GAP;
    let meter = Rect { x: mx, y: PAD[1], w: (m.w - PAD[0] - mx).max(0.0), h };
    PlayingLaid { cover, lines, meter, shadow: shadow(cover) }
}

/// `0 20px 50px rgba(0,0,0,.6)` round the cover, never over it (ruling 7).
fn shadow(c: Rect) -> Vec<(Rect, f32)> {
    crate::ui::shadow(c, 20.0, 50.0, 0.6)
}


/// Draw the playing rest: the shadow, the cover (or its empty box), the track's words.
#[allow(clippy::too_many_arguments)]
pub fn draw_playing(scene: &mut crate::scene::Scene, text: &mut Text, mut gpu: Option<&mut crate::gpu::Gpu>, l: &PlayingLaid, art: Option<u64>, has: &dyn Fn(u64) -> bool) {
    for (r, a) in &l.shadow {
        crate::ui::fill(scene, *r, 0.0, [0.0, 0.0, 0.0, *a]);
    }
    crate::ui::fill(scene, l.cover, 6.0, [0x1a as f32 / 255.0, 0x1a as f32 / 255.0, 0x1e as f32 / 255.0, 1.0]);
    if let Some(id) = art.filter(|id| has(*id)) {
        scene.push(crate::scene::Tex::Image(id), crate::scene::Quad::rounded(l.cover, 6.0, [1.0; 4]));
    }
    let track = scene.tracking();
    if track {
        scene.element(crate::scene::Element { testid: "rest-cover", key: String::new(), rect: l.cover, text: String::new(), state: Default::default() });
    }
    for line in &l.lines {
        let t = text.layout(&line.s, &line.st, None);
        let lh = if line.testid == "rest-title" { line.st.size * 1.15 } else { line.st.size * text.normal_line_height() };
        text.draw(scene, gpu.as_deref_mut(), &t, [line.at[0], line.at[1] + (lh - t.height) / 2.0], crate::text::Rotate::None, None);
        if track {
            scene.element(crate::scene::Element { testid: line.testid, key: String::new(), rect: Rect { x: line.at[0], y: line.at[1], w: t.width, h: lh }, text: line.s.clone(), state: Default::default() });
        }
    }
}

/// The cover's picture, at the box's size.
pub fn cover_job(path: &str, px: u32) -> Job {
    Job { id: job_id(&format!("{path}#rest{px}")), path: crate::paint::fit_path(path), w: px, h: px }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::metrics;
    use serde_json::json;

    fn player(v: serde_json::Value) -> PlayerState {
        PlayerState::from_value(&v)
    }
    fn playing() -> serde_json::Value {
        json!({ "status": "playing", "sink": "Echo Plus-13W", "sinkKind": "local",
                "current": { "workId": "t:1", "title": "Eye of the Tiger", "artist": "Survivor", "album": "Eye of the Tiger", "albumWorkId": "h1:a" } })
    }

    #[test]
    fn live_title_and_art_win() {
        let n = now_resting(&player(playing()), false).unwrap();
        assert_eq!(n, NowResting { art: Some("/api/art/cover/h1%3Aa/large.jpg?v=0".into()), title: "Eye of the Tiger".into(), artist: "Survivor".into(), album: Some("Eye of the Tiger".into()), where_: Some("Playing on Echo Plus-13W".into()) });
        let mut v = playing();
        v["liveTitle"] = json!("Song - Artist");
        v["liveArt"] = json!("/api/radio/art/9");
        let n = now_resting(&player(v), false).unwrap();
        assert_eq!((n.title.as_str(), n.art.as_deref()), ("Song - Artist", Some("/api/radio/art/9")));
        let mut v = playing();
        v["current"]["albumWorkId"] = json!(null);
        v["current"]["album"] = json!(null);
        let n = now_resting(&player(v), false).unwrap();
        assert_eq!((n.art, n.album), (None, None), "an empty box, and no album line");
    }

    #[test]
    fn a_station_rests_with_its_logo_until_the_song_brings_its_own() {
        // The owner 2026-10-29: Virgin on the rest wall left the art box empty
        let mut v = playing();
        v["current"] = json!({ "workId": "station:8", "title": "Virgin Radio UK", "artist": "00s", "album": "GB", "durationS": null, "live": true });
        assert_eq!(now_resting(&player(v.clone()), false).unwrap().art.as_deref(), Some("/api/art/cover/st%3A8/large.jpg?v=0"));
        v["liveArt"] = json!("/api/radio/art/8");
        assert_eq!(now_resting(&player(v), false).unwrap().art.as_deref(), Some("/api/radio/art/8"));
    }

    #[test]
    fn where_is_hidden_for_this_screen() {
        // ruling 5
        assert_eq!(now_resting(&player(playing()), true).unwrap().where_, None);
    }

    #[test]
    fn paused_or_nothing_current_is_the_clock() {
        let mut v = playing();
        v["status"] = json!("paused");
        assert_eq!(now_resting(&player(v), false), None);
        let mut v = playing();
        v["current"] = json!(null);
        assert_eq!(now_resting(&player(v), false), None);
    }

    fn laid() -> PlayingLaid {
        layout_playing(&metrics(2560.0, 720.0, 1.0, "auto"), &mut Text::new(1.0), &now_resting(&player(playing()), false).unwrap())
    }

    #[test]
    fn the_playing_layout_is_rest_css() {
        // padding 60/70, gap 56; the cover full height and square; the track block 560 wide; the
        // meter the rest
        let l = laid();
        assert_eq!(l.cover, Rect { x: 70.0, y: 60.0, w: 600.0, h: 600.0 });
        let title = l.lines.iter().find(|x| x.testid == "rest-title").unwrap();
        assert_eq!(title.at[0], 70.0 + 600.0 + 56.0);
        assert_eq!((title.st.size, title.st.weight), (44.0, 700));
        assert_eq!(l.meter, Rect { x: 70.0 + 600.0 + 56.0 + 560.0 + 56.0, y: 60.0, w: 2560.0 - 70.0 - (70.0 + 600.0 + 56.0 + 560.0 + 56.0), h: 600.0 });
        let artist = l.lines.iter().find(|x| x.testid == "rest-artist").unwrap();
        assert_eq!((artist.st.size, artist.st.colour[3]), (30.0, 0.8));
        assert!((artist.at[1] - (title.at[1] + 44.0 * 1.15 + 12.0)).abs() < 0.01, "12 below the title's line");
        let album = l.lines.iter().find(|x| x.testid == "rest-album").unwrap();
        assert_eq!((album.st.size, album.st.colour[3]), (24.0, 0.55));
        let w = l.lines.iter().find(|x| x.testid == "rest-where").unwrap();
        assert_eq!((w.st.size, w.st.colour[3], w.s.as_str()), (20.0, 0.6, "Playing on Echo Plus-13W"));
        // the block centred down the row
        let top = title.at[1];
        let bottom = w.at[1] + 20.0 * Text::new(1.0).normal_line_height();
        assert!(((top + bottom) / 2.0 - 360.0).abs() < 0.5);
    }

    #[test]
    fn a_long_title_wraps_anywhere() {
        let mut v = playing();
        v["current"]["title"] = json!("Supercalifragilisticexpialidocious-and-then-some-more-letters-than-fit");
        let l = layout_playing(&metrics(2560.0, 720.0, 1.0, "auto"), &mut Text::new(1.0), &now_resting(&player(v), false).unwrap());
        let mut t = Text::new(1.0);
        let titles: Vec<&Line> = l.lines.iter().filter(|x| x.testid == "rest-title").collect();
        assert!(titles.len() >= 2, "wrapped, even inside a word");
        assert!(titles.iter().all(|x| crate::ui::width(&mut t, &x.s, &x.st) <= 560.0 + 0.5));
    }

    #[test]
    fn long_artist_album_and_where_wrap_within_the_block() {
        // review B: plain divs in the 560 px .rest-track wrap
        let mut v = playing();
        v["current"]["artist"] = json!("The Academy of St Martin in the Fields and Chorus with Friends");
        v["current"]["album"] = json!("Symphonies Nos. 1-9 and the Complete Overtures, Remastered in 2024 from the Original Tapes");
        v["sink"] = json!("A Very Long Sonos Room Name In The Back Of The House Upstairs");
        let l = layout_playing(&metrics(2560.0, 720.0, 1.0, "auto"), &mut Text::new(1.0), &now_resting(&player(v), false).unwrap());
        let mut t = Text::new(1.0);
        for id in ["rest-artist", "rest-album", "rest-where"] {
            let rows: Vec<&Line> = l.lines.iter().filter(|x| x.testid == id).collect();
            assert!(rows.len() >= 2, "{id} wraps");
            assert!(rows.iter().all(|x| crate::ui::width(&mut t, &x.s, &x.st) <= 560.0 + 0.5), "{id} within 560");
        }
        // the gap only above the first line of each
        let album: Vec<&Line> = l.lines.iter().filter(|x| x.testid == "rest-album").collect();
        assert!((album[1].at[1] - album[0].at[1] - 24.0 * Text::new(1.0).normal_line_height()).abs() < 0.01);
    }

    #[test]
    fn the_track_block_leaves_the_second_gap() {
        // review B: the flex row's two gaps are fixed, so the block is min(560, W - 852) on a narrow window
        let l = layout_playing(&metrics(1300.0, 720.0, 1.0, "auto"), &mut Text::new(1.0), &now_resting(&player(playing()), false).unwrap());
        let title = l.lines.iter().find(|x| x.testid == "rest-title").unwrap();
        assert_eq!(l.meter.x, title.at[0] + 448.0 + 56.0);
        assert_eq!(l.meter.w, 0.0);
    }

    #[test]
    fn an_empty_artist_takes_only_its_margin() {
        // review B: an empty div is 0 high and keeps its 12 px margin
        let mut v = playing();
        v["current"]["artist"] = json!(null);
        let l = layout_playing(&metrics(2560.0, 720.0, 1.0, "auto"), &mut Text::new(1.0), &now_resting(&player(v), false).unwrap());
        assert!(l.lines.iter().all(|x| x.testid != "rest-artist"));
        let title = l.lines.iter().find(|x| x.testid == "rest-title").unwrap();
        let album = l.lines.iter().find(|x| x.testid == "rest-album").unwrap();
        assert!((album.at[1] - (title.at[1] + 44.0 * 1.15 + 12.0)).abs() < 0.01, "12 and 8 collapse to 12 (review C)");
    }

    #[test]
    fn a_hyphen_before_a_digit_or_starting_a_word_is_no_break() {
        // review C: UAX #14 (LB25 HY x NU, LB20.1) as Chromium breaks
        let mut t = Text::new(1.0);
        let st = crate::ui::style(24.0, 400, [1.0; 4]);
        let w = crate::ui::width(&mut t, "Symphonies Nos. 1-", &st) + 1.0;
        let lines = wrap_anywhere(&mut t, "Symphonies Nos. 1-9 complete", &st, w, false);
        assert!(lines.iter().any(|l| l.starts_with("1-9")), "{lines:?}");
        let w = crate::ui::width(&mut t, "Song -", &st) + 1.0;
        let lines = wrap_anywhere(&mut t, "Song -Remix", &st, w, false);
        assert!(lines.iter().all(|l| l != "-"), "{lines:?}");
        assert!(lines.iter().any(|l| l == "-Remix"), "{lines:?}");
    }

    #[test]
    fn only_the_title_breaks_inside_a_word() {
        // review C: rest.css gives overflow-wrap: anywhere to .rest-title alone
        let mut v = playing();
        v["current"]["artist"] = json!("Godspeedyoublackemperorandfriendsandmorefriendsstill");
        let l = layout_playing(&metrics(2560.0, 720.0, 1.0, "auto"), &mut Text::new(1.0), &now_resting(&player(v), false).unwrap());
        let artist: Vec<&Line> = l.lines.iter().filter(|x| x.testid == "rest-artist").collect();
        assert_eq!(artist.len(), 1, "kept whole, past the block");
    }

    #[test]
    fn a_long_title_breaks_after_a_hyphen_first() {
        // review B: CSS breaks after a hyphen before it splits a word
        let mut t = Text::new(1.0);
        let st = crate::ui::style(44.0, 700, [1.0; 4]);
        let s = "Supercalifragilistic-Remix-Extended-Version-Live-at-Wembley-Stadium";
        let lines = wrap_anywhere(&mut t, s, &st, 560.0, true);
        assert!(lines.len() >= 2);
        assert!(lines[..lines.len() - 1].iter().all(|l| l.ends_with('-')), "{lines:?}");
        assert_eq!(lines.concat(), s);
    }

    #[test]
    fn the_shadow_never_covers_the_cover() {
        // ruling 7: strips around the cover, below more than above (0 20px 50px)
        let l = laid();
        assert!(!l.shadow.is_empty());
        let c = l.cover;
        assert!(l.shadow.iter().all(|(r, a)| *a > 0.0 && *a <= 0.6 && (r.right() <= c.x || r.x >= c.right() || r.bottom() <= c.y || r.y >= c.bottom())));
        let below = l.shadow.iter().filter(|(r, _)| r.y >= c.bottom()).map(|(r, _)| r.bottom()).fold(0.0, f32::max) - c.bottom();
        let above = c.y - l.shadow.iter().filter(|(r, _)| r.bottom() <= c.y).map(|(r, _)| r.y).fold(f32::MAX, f32::min);
        assert!(below > above, "offset 20 down");
    }
}
