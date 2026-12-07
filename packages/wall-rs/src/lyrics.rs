//! Lyrics in the playing bar (web lyrics/: lines.ts, Lyrics.tsx, lyrics.css). Timed lyrics only:
//! the button shows when the song playing has them; on, the words ride above the bar and stay on
//! from song to song (in memory, off at start: ruling 11).

use crate::geom::Rect;
use crate::gpu::Gpu;
use crate::scene::{Element, Scene};
use crate::text::Text;
use serde::Deserialize;

/// Lyrics as the server sends them (server/src/lyrics/lrc.ts).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct LyricLine {
    pub t: Option<f64>,
    pub text: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Lyrics {
    pub synced: bool,
    pub lines: Vec<LyricLine>,
}

/// `GET /api/lyrics/:workId`.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct LyricsAnswer {
    #[serde(default)]
    pub lyrics: Option<Lyrics>,
}

/// A line shows this much before its stamp, so the eye is on it as it is sung.
pub const LEAD_S: f64 = 0.3;
/// The position ticks this often while the words are on screen and the song plays (200 ms).
pub const TICK_MS: u64 = 200;
/// The lines' opacity transition (lyrics.css .lyrics-line).
pub const FADE_MS: f64 = 250.0;

/// The line being sung at `pos`: the last whose time has come; none before the first. An untimed
/// line ends the search.
pub fn current_line(lines: &[LyricLine], pos: f64) -> Option<usize> {
    let mut at = None;
    for (i, l) in lines.iter().enumerate() {
        match l.t {
            Some(t) if t <= pos + LEAD_S => at = Some(i),
            _ => break,
        }
    }
    at
}

/// Only library tracks can have lyrics: not a station, not a podcast episode.
pub fn may_have(work_id: &str) -> bool {
    !work_id.starts_with("station:") && !work_id.starts_with("episode:")
}

/// The position between the server's reports, so a line changes on time rather than a report late.
#[derive(Clone, Copy, Debug, Default)]
pub struct SmoothPosition {
    pub base_pos: f64,
    pub base_at: f64,
    reported: bool,
    playing: bool,
}

impl SmoothPosition {
    /// A report from the server at `now` (ms).
    pub fn report(&mut self, pos: f64, now: f64, playing: bool) {
        // a broadcast for something else repeats the last position: it is not news (the web
        // re-bases only when positionS changes); a pause or a resume is
        if self.reported && pos == self.base_pos && playing == self.playing {
            return;
        }
        self.reported = true;
        self.playing = playing;
        self.base_pos = pos;
        self.base_at = now;
    }
    pub fn at(&self, now: f64, playing: bool) -> f64 {
        if playing { self.base_pos + (now - self.base_at).max(0.0) / 1000.0 } else { self.base_pos }
    }
}

/// The panel, its bottom 14 px above the bar's top edge.
pub fn panel_rect(w: f32, bar_top: f32) -> Rect {
    let pw = PANEL_W.min(w - 32.0);
    let h = 2.0 + 2.0 * PAD[0] + LINE * LINE_H + NOW * LINE_H + LINE * LINE_H;
    Rect { x: ((w - pw) / 2.0).round(), y: bar_top - ABOVE - h, w: pw, h }
}

// lyrics.css
const PANEL_W: f32 = 900.0;
const PAD: [f32; 2] = [18.0, 28.0];
const ABOVE: f32 = 14.0;
const LINE: f32 = 22.0;
const NOW: f32 = 30.0;
const LINE_H: f32 = 1.5;
const DIM: f32 = 0.4;

/// The panel over the bar as it is `up` (0 tucked .. 1).
pub fn panel_at(m: &crate::geom::Metrics, up: f32) -> Rect {
    panel_rect(m.w, crate::bar::bar_rect(m, up).y)
}

/// The line before, the current one, the one after; blank where there is none. Before the first
/// line the first waits in the third place.
pub fn shown_lines(lines: &[LyricLine], at: Option<usize>) -> [&str; 3] {
    let at = at.map(|a| a as i64).unwrap_or(-1);
    let get = |i: i64| if i < 0 { "" } else { lines.get(i as usize).map(|l| l.text.as_str()).unwrap_or("") };
    [get(at - 1), get(at), get(at + 1)]
}

/// The panel over the bar: three lines, the current one big (lyrics.css). A line too long for the
/// panel is cut with an ellipsis (ruling: the web wraps it).
pub fn draw(scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, r: Rect, s: &LyricsState, now: f64) {
    use crate::ui;
    ui::fill(scene, r, 16.0, [20.0 / 255.0, 20.0 / 255.0, 24.0 / 255.0, 0.95]);
    ui::border(scene, r, 16.0, ui::LINE);
    let at = s.now_line;
    let words = shown_lines(s.lines(), at);
    let room = r.w - 2.0 - 2.0 * PAD[1];
    let mut y = r.y + 1.0 + PAD[0];
    for (k, w) in words.iter().enumerate() {
        let current = k == 1;
        let size = if current { NOW } else { LINE };
        let h = size * LINE_H;
        let index = at.map(|a| a as i64).unwrap_or(-1) - 1 + k as i64;
        let alpha = if index < 0 { DIM } else { s.alpha(index as usize, now) };
        let st = ui::style(size, if current { 600 } else { 400 }, [1.0, 1.0, 1.0, alpha]);
        if !w.is_empty() {
            let shown = crate::overlays::player::fit(text, w, &st, room);
            ui::centred(scene, text, gpu.as_deref_mut(), &shown, &st, r.x + r.w / 2.0, y + h / 2.0);
        }
        if current && scene.tracking() {
            scene.element(Element { testid: "lyrics-now", key: String::new(), rect: Rect { x: r.x, y, w: r.w, h }, text: w.to_string(), state: Default::default() });
        }
        y += h;
    }
    if scene.tracking() {
        scene.element(Element { testid: "lyrics-panel", key: String::new(), rect: r, text: String::new(), state: Default::default() });
    }
}

/// The song's lyrics and the button's state.
#[derive(Clone, Debug, Default)]
pub struct LyricsState {
    /// The song playing, and its lyrics once fetched (`None` until then, and for none).
    work: Option<String>,
    data: Option<Lyrics>,
    pub on: bool,
    /// The line shown as current, and since when (for the fade).
    now_line: Option<usize>,
    prev_line: Option<usize>,
    changed_at: f64,
}

impl LyricsState {
    /// The song playing is `work_id`: the id to fetch when it is a new song that may have lyrics.
    /// The last song's lyrics go at once.
    pub fn track(&mut self, work_id: Option<&str>) -> Option<String> {
        if self.work.as_deref() == work_id {
            return None;
        }
        self.work = work_id.map(str::to_string);
        self.data = None;
        self.now_line = None;
        self.prev_line = None;
        work_id.filter(|w| may_have(w)).map(str::to_string)
    }
    /// A fetch came back for `work_id`: kept only while that song is still the one playing.
    pub fn loaded(&mut self, work_id: &str, data: Option<Lyrics>) {
        if self.work.as_deref() == Some(work_id) {
            self.data = data;
        }
    }
    /// The ≡ button shows: this song has timed lyrics.
    pub fn button(&self) -> bool {
        self.data.as_ref().is_some_and(|d| d.synced)
    }
    pub fn toggle(&mut self) {
        self.on = !self.on;
    }
    /// The panel shows.
    pub fn showing(&self) -> bool {
        self.on && self.button()
    }
    /// How often to tick: every 200 ms while the words are on screen and the song plays.
    pub fn tick_ms(&self, playing: bool) -> Option<u64> {
        (self.showing() && playing).then_some(TICK_MS)
    }
    /// The current line is `at` (from the smoothed position): true when it changed (a frame).
    pub fn follow(&mut self, at: Option<usize>, now: f64) -> bool {
        if at == self.now_line {
            return false;
        }
        self.prev_line = self.now_line;
        self.now_line = at;
        self.changed_at = now;
        true
    }
    /// `at` is not the line on screen: a frame is due.
    pub fn differs(&self, at: Option<usize>) -> bool {
        at != self.now_line
    }
    /// A fade is running (frames until it ends).
    pub fn fading(&self, now: f64) -> bool {
        now - self.changed_at < FADE_MS
    }
    /// Line `i`'s opacity now.
    pub fn alpha(&self, i: usize, now: f64) -> f32 {
        // CSS's default `ease`
        let e = crate::anim::cubic_bezier(0.25, 0.1, 0.25, 1.0, ((now - self.changed_at) / FADE_MS).clamp(0.0, 1.0) as f32);
        if Some(i) == self.now_line {
            DIM + (1.0 - DIM) * e
        } else if Some(i) == self.prev_line {
            1.0 - (1.0 - DIM) * e
        } else {
            DIM
        }
    }
    pub fn lines(&self) -> &[LyricLine] {
        self.data.as_ref().map(|d| d.lines.as_slice()).unwrap_or(&[])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn l(t: f64, text: &str) -> LyricLine {
        LyricLine { t: Some(t), text: text.into() }
    }
    fn lines() -> Vec<LyricLine> {
        vec![l(5.0, "one"), l(10.0, "two"), l(15.0, "three")]
    }
    fn timed() -> Lyrics {
        Lyrics { synced: true, lines: lines() }
    }

    #[test]
    fn is_none_before_the_first_line() {
        assert_eq!(current_line(&lines(), 2.0), None);
    }

    #[test]
    fn follows_the_song_a_moment_early() {
        assert_eq!(current_line(&lines(), 4.8), Some(0));
        assert_eq!(current_line(&lines(), 12.0), Some(1));
        assert_eq!(current_line(&lines(), 99.0), Some(2));
        let mut untimed = lines();
        untimed[1].t = None;
        assert_eq!(current_line(&untimed, 99.0), Some(0), "an untimed line ends it");
    }

    #[test]
    fn only_library_tracks_may_have_lyrics() {
        assert!(may_have("h1:abc"));
        assert!(!may_have("station:3"));
        assert!(!may_have("episode:7"));
        let mut s = LyricsState::default();
        assert_eq!(s.track(Some("station:3")), None, "never asks about a station");
        assert_eq!(s.track(Some("h1:abc")), Some("h1:abc".into()));
        assert_eq!(s.track(Some("h1:abc")), None, "once a song");
    }

    #[test]
    fn the_button_shows_only_for_synced_lyrics() {
        let mut s = LyricsState::default();
        s.track(Some("h1:none"));
        s.loaded("h1:none", None);
        assert!(!s.button(), "no lyrics (or no route: a 404 is none)");
        s.track(Some("h1:plain"));
        s.loaded("h1:plain", Some(Lyrics { synced: false, lines: vec![LyricLine { t: None, text: "just words".into() }] }));
        assert!(!s.button(), "untimed");
        s.track(Some("h1:timed"));
        s.loaded("h1:timed", Some(timed()));
        assert!(s.button());
    }

    #[test]
    fn the_previous_songs_lyrics_never_show() {
        // Review Focus 4
        let mut s = LyricsState::default();
        s.track(Some("h1:a"));
        s.loaded("h1:a", Some(timed()));
        s.toggle();
        assert!(s.showing());
        s.track(Some("h1:b"));
        assert!(!s.button() && !s.showing(), "gone at the change, before b's answer");
        s.loaded("h1:a", Some(timed()));
        assert!(!s.button(), "a late answer for a is not b's");
        s.track(None);
        assert!(!s.button());
    }

    #[test]
    fn on_stays_on_from_song_to_song_and_starts_off() {
        let mut s = LyricsState::default();
        assert!(!s.on);
        s.track(Some("h1:a"));
        s.loaded("h1:a", Some(timed()));
        s.toggle();
        s.track(Some("h1:none"));
        s.loaded("h1:none", None);
        assert!(!s.showing(), "hides for a song without");
        s.track(Some("h1:b"));
        s.loaded("h1:b", Some(timed()));
        assert!(s.showing(), "still on");
        s.toggle();
        assert!(!s.showing(), "a second tap turns it off");
    }

    #[test]
    fn the_tick_is_5_a_second_only_while_shown_and_playing() {
        let mut s = LyricsState::default();
        s.track(Some("h1:a"));
        s.loaded("h1:a", Some(timed()));
        assert_eq!(s.tick_ms(true), None, "off");
        s.toggle();
        assert_eq!(s.tick_ms(true), Some(200));
        assert_eq!(s.tick_ms(false), None, "paused");
    }

    #[test]
    fn a_report_of_the_same_position_does_not_pull_it_back() {
        // stage 3 minor (review D): any broadcast (a volume change) reset it to its last report
        let mut p = SmoothPosition::default();
        p.report(10.0, 1000.0, true);
        p.report(10.0, 1600.0, true); // the same position, sent again with something else
        assert_eq!(p.at(1800.0, true), 10.8);
        p.report(11.0, 1900.0, true);
        assert_eq!(p.at(1900.0, true), 11.0, "a new position is taken");
        p.report(11.0, 2000.0, false);
        p.report(11.0, 60_000.0, true); // resumed after a minute's pause, at the same place
        assert_eq!(p.at(60_000.0, true), 11.0, "a resume re-bases it");
    }

    #[test]
    fn the_position_runs_on_between_reports_while_playing() {
        let mut p = SmoothPosition::default();
        p.report(10.0, 1000.0, true);
        assert_eq!(p.at(1500.0, true), 10.5);
        assert_eq!(p.at(1500.0, false), 10.0, "paused: the report");
    }

    #[test]
    fn the_panel_rides_14_px_above_the_bar_centred() {
        // lyrics.css .lyrics-panel: min(900, 100vw - 32), padding 18x28, lines 22 / 30 at 1.5
        let r = panel_rect(2560.0, 646.0);
        assert_eq!((r.w, r.x), (900.0, 830.0));
        assert_eq!(r.bottom(), 646.0 - 14.0);
        assert_eq!(r.h, 2.0 + 36.0 + 33.0 + 45.0 + 33.0);
        assert_eq!(panel_rect(800.0, 326.0).w, 768.0);
    }

    #[test]
    fn a_tucked_bar_leaves_the_words_at_the_bottom_of_the_screen() {
        // Review D: the web panel rides in the bar, so a tucked bar drops it to 14 px above the
        // screen's bottom edge and the words stay readable (theme.css .now-playing.tucked)
        let m = crate::geom::metrics(2560.0, 720.0, 1.0, "auto");
        assert_eq!(panel_at(&m, 0.0).bottom(), 720.0 - 14.0);
        assert_eq!(panel_at(&m, 1.0).bottom(), crate::bar::bar_rect(&m, 1.0).y - 14.0);
    }

    #[test]
    fn three_lines_around_the_current_one_and_blanks_past_the_ends() {
        let ls = lines();
        assert_eq!(shown_lines(&ls, None), ["", "", "one"], "before the first line: the first waits below");
        assert_eq!(shown_lines(&ls, Some(0)), ["", "one", "two"]);
        assert_eq!(shown_lines(&ls, Some(2)), ["two", "three", ""]);
    }

    #[test]
    fn a_new_line_fades_up_and_the_last_fades_down() {
        // .25 s opacity transitions: .4 to 1 for the new current, 1 to .4 for the one before
        let mut s = LyricsState::default();
        s.track(Some("h1:a"));
        s.loaded("h1:a", Some(timed()));
        s.toggle();
        assert!(s.follow(Some(0), 1000.0), "a change");
        assert!(!s.follow(Some(0), 1100.0));
        assert!(s.fading(1100.0) && !s.fading(1300.0));
        s.follow(Some(1), 2000.0);
        let (prev, now) = (s.alpha(0, 2000.0), s.alpha(1, 2000.0));
        assert!((prev - 1.0).abs() < 1e-3 && (now - 0.4).abs() < 1e-3, "{prev} {now}");
        assert!((s.alpha(0, 2250.0) - 0.4).abs() < 1e-3 && (s.alpha(1, 2250.0) - 1.0).abs() < 1e-3);
        assert!((s.alpha(2, 2000.0) - 0.4).abs() < 1e-3, "the rest at .4");
    }
}
