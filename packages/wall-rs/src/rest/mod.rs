//! The resting wall (inventory F13–F15; web rest/): when the wall rests and when its screen goes
//! off, kept pure so the rules are tested without timers or a screen.

pub mod clock;
pub mod meter;
pub mod playing;

use crate::server::model::ShelfResponse;
use chrono::{NaiveDateTime, Timelike};

/// What the wall shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rest {
    Awake,
    Rest,
    Off,
}

/// The rest settings, as the server sends them (F13.1).
#[derive(Clone, Debug, PartialEq)]
pub struct RestSettings {
    pub rest_mode: String,
    pub rest_after: String,
    pub rest_meter: String,
    pub rest_clock: String,
    pub weather: String,
    pub screen_off: String,
    pub screen_off_method: String,
    pub screen_off_after: String,
    pub night_from: String,
    pub night_to: String,
}

impl From<&ShelfResponse> for RestSettings {
    fn from(s: &ShelfResponse) -> RestSettings {
        RestSettings {
            rest_mode: s.rest_mode.clone(),
            rest_after: s.rest_after.clone(),
            rest_meter: s.rest_meter.clone(),
            rest_clock: s.rest_clock.clone(),
            weather: s.weather.clone(),
            screen_off: s.screen_off.clone(),
            screen_off_method: s.screen_off_method.clone(),
            screen_off_after: s.screen_off_after.clone(),
            night_from: s.night_from.clone(),
            night_to: s.night_to.clone(),
        }
    }
}

/// A setting in minutes as ms; `None` for "never" (or anything not a number).
fn minutes(v: &str) -> Option<u64> {
    v.parse::<u64>().ok().map(|m| m * 60_000)
}

/// Is `hour` inside the night window? It may cross midnight (23 → 07) (F13.5).
pub fn is_night(hour: u32, from: &str, to: &str) -> bool {
    let (Ok(f), Ok(t)) = (from.parse::<u32>(), to.parse::<u32>()) else { return false };
    if f == t {
        return false;
    }
    if f < t {
        hour >= f && hour < t
    } else {
        hour >= f || hour < t
    }
}

/// The wall's state (F13.4).
pub fn rest_state(idle_ms: u64, playing: bool, open: bool, hour: u32, s: &RestSettings) -> Rest {
    rest_state_since(idle_ms, idle_ms, playing, open, hour, s)
}

/// `rest_state`, with the daytime screen-off counted from `off_idle_ms`: the last touch or the
/// music stopping, whichever came later (2026-11-17: an album ending must not turn the wall dark
/// at once just because nobody touched it while it played).
pub fn rest_state_since(idle_ms: u64, off_idle_ms: u64, playing: bool, open: bool, hour: u32, s: &RestSettings) -> Rest {
    let rest_ms = minutes(&s.rest_after);
    if s.rest_mode != "on" || open || rest_ms.is_none_or(|r| idle_ms < r) {
        return Rest::Awake;
    }
    if playing {
        return Rest::Rest;
    }
    let off_ms = minutes(&s.screen_off_after);
    if s.screen_off == "on" && (is_night(hour, &s.night_from, &s.night_to) || off_ms.is_some_and(|o| off_idle_ms >= o)) {
        return Rest::Off;
    }
    // nothing playing and no clock wanted: the wall stays as it is until it goes dark
    if s.rest_clock == "on" {
        Rest::Rest
    } else {
        Rest::Awake
    }
}

/// How long until `rest_state` could next differ with nothing else happening (ruling 1): the rest
/// time, the screen-off time, or the night's next edge (on the hour). `None` when only an event (a
/// touch, the music, something opening) can change it.
pub fn next_change(idle_ms: u64, now: NaiveDateTime, playing: bool, open: bool, s: &RestSettings) -> Option<u64> {
    next_change_since(idle_ms, idle_ms, now, playing, open, s)
}

/// `next_change`, with the screen-off time counted from `off_idle_ms` (see `rest_state_since`).
pub fn next_change_since(idle_ms: u64, off_idle_ms: u64, now: NaiveDateTime, playing: bool, open: bool, s: &RestSettings) -> Option<u64> {
    let rest_ms = minutes(&s.rest_after)?;
    if s.rest_mode != "on" || open {
        return None;
    }
    if idle_ms < rest_ms {
        return Some(rest_ms - idle_ms);
    }
    if playing || s.screen_off != "on" {
        return None;
    }
    let mut next: Option<u64> = None;
    let mut sooner = |ms: u64| next = Some(next.map_or(ms, |n| n.min(ms)));
    if let Some(off) = minutes(&s.screen_off_after).filter(|o| off_idle_ms < *o) {
        sooner(off - off_idle_ms);
    }
    // the next hour whose night-ness differs from now's
    let night = is_night(now.hour(), &s.night_from, &s.night_to);
    let into_hour = (now.minute() * 60 + now.second()) as u64 * 1000 + (now.nanosecond() / 1_000_000) as u64;
    for k in 1..=24u32 {
        if is_night((now.hour() + k) % 24, &s.night_from, &s.night_to) != night {
            // counted in local hours on a clock that does not follow the wall clock (a DST night,
            // a clock step, a sleep): looked at again at least every 15 min (review A)
            sooner((k as u64 * 3_600_000 - into_hour).min(15 * 60_000));
            break;
        }
    }
    next
}

/// The last touch, and "Show it now" (F13.3, F13.6).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Resting {
    pub last_touch_ms: f64,
    pub forced: bool,
    /// When the music last stopped: the daytime screen-off counts from here too.
    pub stopped_ms: f64,
}

impl Resting {
    /// Someone touched the wall or pressed a key: idle starts again, and "Show it now" lets go.
    pub fn touched(&mut self, now_ms: f64) {
        self.last_touch_ms = now_ms;
        self.forced = false;
    }
    /// Rest now, until the next touch (F13.6).
    pub fn show_now(&mut self) {
        self.forced = true;
    }
    /// The music stopped (an album ended, a pause): the screen stays on for its time from here.
    pub fn music_stopped(&mut self, now_ms: f64) {
        self.stopped_ms = now_ms;
    }
    pub fn idle_ms(&self, now_ms: f64) -> u64 {
        (now_ms - self.last_touch_ms).max(0.0) as u64
    }
    /// Idle for the screen-off: since the last touch or the music stopping, whichever is later.
    pub fn off_idle_ms(&self, now_ms: f64) -> u64 {
        (now_ms - self.last_touch_ms.max(self.stopped_ms)).max(0.0) as u64
    }
    pub fn next_change(&self, now_ms: f64, local: NaiveDateTime, playing: bool, open: bool, s: &RestSettings) -> Option<u64> {
        next_change_since(self.idle_ms(now_ms), self.off_idle_ms(now_ms), local, playing, open, s)
    }
    pub fn state(&self, now_ms: f64, local: NaiveDateTime, playing: bool, open: bool, s: &RestSettings) -> Rest {
        match rest_state_since(self.idle_ms(now_ms), self.off_idle_ms(now_ms), playing, open, local.hour(), s) {
            Rest::Awake if self.forced => Rest::Rest,
            r => r,
        }
    }
}

/// What to ask of the display (F14.7).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PowerAsk {
    None,
    Off,
    On,
}

/// The display's power: whether it was asked off, whether an On is still to be taken, and
/// whether this server cannot switch it at all.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Power {
    pub asked_off: bool,
    pub unsupported: bool,
    /// An On asked and not yet taken by the server: asked again until it is (review B).
    pub on_pending: bool,
    /// An Off the server did not take: not asked again until the retry (review C).
    off_held: bool,
    /// Failed asks in a row, for the backoff; a new ask starts again.
    fails: u32,
    /// The next Off is a retry of a failed one (its backoff goes on).
    again: bool,
}

impl Power {
    /// The rest state is `next` with this screen-off method: off is asked entering Off (or on a
    /// switch to "power" while off), on when leaving it or leaving "power" (the web's effect on
    /// [state, method]).
    pub fn change(&mut self, next: Rest, method: &str) -> PowerAsk {
        let power = method == "power";
        if next == Rest::Off && power && !self.asked_off && !self.unsupported && !self.off_held {
            self.asked_off = true;
            self.on_pending = false;
            if !std::mem::take(&mut self.again) {
                self.fails = 0;
            }
            return PowerAsk::Off;
        }
        if self.asked_off && (next != Rest::Off || !power) {
            self.asked_off = false;
            self.on_pending = true;
            self.fails = 0;
            self.again = false;
            return PowerAsk::On;
        }
        if next != Rest::Off {
            self.off_held = false; // nothing to turn off now
            self.again = false;
        }
        PowerAsk::None
    }
    /// The server's answer to `ask` (not a 404): taken, or the ms until it is asked again — a
    /// pending On is asked again then, a failed Off is let go so it is asked again (2 s,
    /// doubling, at most a minute).
    pub fn answered(&mut self, ask: PowerAsk, ok: bool) -> Option<u64> {
        if ok {
            self.fails = 0;
            if ask == PowerAsk::On {
                self.on_pending = false;
            }
            return None;
        }
        let again = match ask {
            PowerAsk::On => self.on_pending,
            PowerAsk::Off if self.asked_off => {
                self.asked_off = false;
                self.off_held = true;
                true
            }
            _ => false,
        };
        again.then(|| {
            let ms = (2_000u64 << self.fails.min(5)).min(60_000);
            self.fails += 1;
            ms
        })
    }
    /// The retry is due: a held Off may be asked again (a pending On the app asks itself).
    pub fn retry(&mut self) {
        self.again = std::mem::take(&mut self.off_held);
    }
    /// The server said this wall cannot switch its screen (a 404): black from now on.
    pub fn refused(&mut self) {
        self.unsupported = true;
        self.asked_off = false;
        self.on_pending = false;
        self.off_held = false;
    }
    /// The server came back, perhaps changed: it may be able to now, and what failed while it
    /// was gone is asked again at once. True if a pending On should be asked now.
    pub fn reconnected(&mut self) -> bool {
        self.unsupported = false;
        self.off_held = false;
        self.fails = 0;
        self.on_pending
    }
    /// The wall is closing: a display it turned off comes back on.
    pub fn exit(&mut self) -> PowerAsk {
        if std::mem::take(&mut self.asked_off) | std::mem::take(&mut self.on_pending) {
            PowerAsk::On
        } else {
            PowerAsk::None
        }
    }
}

/// The rest view's colour: `#0a0a0c` resting, black when off (F14.1, F14.2).
pub fn base_colour(state: Rest) -> [f32; 4] {
    if state == Rest::Off {
        [0.0, 0.0, 0.0, 1.0]
    } else {
        [0x0a as f32 / 255.0, 0x0a as f32 / 255.0, 0x0c as f32 / 255.0, 1.0]
    }
}

/// The rest view's background and element. Faded in, it is the clear colour (nothing is drawn
/// under it); while fading, the wall is drawn faded over that colour and there is nothing to fill.
pub fn draw_base(scene: &mut crate::scene::Scene, m: &crate::geom::Metrics, state: Rest, faded_in: bool) {
    let c = base_colour(state);
    let full = crate::geom::Rect { x: 0.0, y: 0.0, w: m.w, h: m.h };
    if faded_in {
        if scene.quads().is_empty() {
            scene.clear = c;
        } else {
            crate::ui::fill(scene, full, 0.0, c);
        }
    }
    if scene.tracking() {
        let mut st = serde_json::Map::new();
        st.insert("rest".into(), if state == Rest::Off { "off" } else { "rest" }.into());
        scene.element(crate::scene::Element { testid: "rest-view", key: String::new(), rect: full, text: String::new(), state: st });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: u64 = 60_000;

    fn settings() -> RestSettings {
        RestSettings {
            rest_mode: "on".into(), rest_after: "2".into(), rest_meter: "vu".into(), rest_clock: "on".into(), weather: "on".into(),
            screen_off: "on".into(), screen_off_method: "black".into(), screen_off_after: "30".into(), night_from: "23".into(), night_to: "07".into(),
        }
    }
    fn with(f: impl FnOnce(&mut RestSettings)) -> RestSettings {
        let mut s = settings();
        f(&mut s);
        s
    }
    fn at(h: u32, m: u32, s: u32) -> NaiveDateTime {
        chrono::NaiveDate::from_ymd_opt(2026, 10, 20).unwrap().and_hms_opt(h, m, s).unwrap()
    }
    /// The state at noon unless an hour is given (restState.test.ts's `state`).
    fn st(idle: u64, playing: bool, open: bool, hour: u32, s: &RestSettings) -> Rest {
        rest_state(idle, playing, open, hour, s)
    }

    #[test]
    fn stays_awake_until_the_rest_time() {
        assert_eq!(st(2 * MIN - 1, false, false, 12, &settings()), Rest::Awake);
        assert_eq!(st(2 * MIN, false, false, 12, &settings()), Rest::Rest);
    }

    #[test]
    fn never_rests_switched_off_or_never() {
        assert_eq!(st(99 * MIN, false, false, 12, &with(|s| s.rest_mode = "off".into())), Rest::Awake);
        assert_eq!(st(99 * MIN, false, false, 12, &with(|s| s.rest_after = "never".into())), Rest::Awake);
    }

    #[test]
    fn never_rests_over_something_open() {
        assert_eq!(st(99 * MIN, false, true, 12, &settings()), Rest::Awake);
    }

    #[test]
    fn with_the_clock_off_rests_only_while_playing() {
        let s = with(|s| s.rest_clock = "off".into());
        assert_eq!(st(5 * MIN, false, false, 12, &s), Rest::Awake);
        assert_eq!(st(5 * MIN, true, false, 12, &s), Rest::Rest);
    }

    #[test]
    fn goes_off_after_a_long_daytime_idle() {
        assert_eq!(st(29 * MIN, false, false, 12, &settings()), Rest::Rest);
        assert_eq!(st(30 * MIN, false, false, 12, &settings()), Rest::Off);
    }

    #[test]
    fn goes_off_at_night_straight_after_the_rest_time() {
        assert_eq!(st(2 * MIN, false, false, 23, &settings()), Rest::Off);
        assert_eq!(st(2 * MIN, false, false, 3, &settings()), Rest::Off);
        assert_eq!(st(2 * MIN, false, false, 7, &settings()), Rest::Rest, "07:00 is morning");
    }

    #[test]
    fn a_night_window_that_does_not_cross_midnight() {
        let s = with(|s| {
            s.night_from = "01".into();
            s.night_to = "06".into();
        });
        assert_eq!(st(2 * MIN, false, false, 2, &s), Rest::Off);
        assert_eq!(st(2 * MIN, false, false, 23, &s), Rest::Rest);
        assert!(!is_night(4, "05", "05"), "from equal to to is never night");
    }

    #[test]
    fn never_goes_off_while_music_plays() {
        assert_eq!(st(99 * MIN, true, false, 3, &settings()), Rest::Rest);
    }

    #[test]
    fn still_goes_dark_at_night_with_the_clock_off() {
        assert_eq!(st(2 * MIN, false, false, 1, &with(|s| s.rest_clock = "off".into())), Rest::Off);
    }

    #[test]
    fn stays_on_with_screen_off_switched_off() {
        assert_eq!(st(99 * MIN, false, false, 3, &with(|s| s.screen_off = "off".into())), Rest::Rest);
    }

    #[test]
    fn the_next_change_comes_at_the_rest_time_then_the_screen_off_time() {
        let s = settings();
        assert_eq!(next_change(30_000, at(12, 0, 0), false, false, &s), Some(2 * MIN - 30_000));
        assert_eq!(next_change(5 * MIN, at(12, 0, 0), false, false, &s), Some(15 * MIN), "resting: looked at again in 15 min (the night edge's cap)");
        assert_eq!(next_change(20 * MIN, at(12, 0, 0), false, false, &s), Some(10 * MIN), "dark at 30 min");
        assert_eq!(next_change(5 * MIN, at(12, 0, 0), true, false, &s), None, "playing: only an event changes it");
        assert_eq!(next_change(5 * MIN, at(12, 0, 0), false, true, &s), None, "open: likewise");
        assert_eq!(next_change(99 * MIN, at(12, 0, 0), false, false, &with(|s| s.rest_mode = "off".into())), None);
        assert_eq!(next_change(5 * MIN, at(12, 0, 0), false, false, &with(|s| s.screen_off = "off".into())), None);
    }

    #[test]
    fn the_next_change_comes_at_the_night_s_edges_across_midnight() {
        // Review Focus 5: dark at 23:00, back to the clock at 07:00, waking exactly then
        let s = settings();
        let n = next_change(5 * MIN, at(22, 59, 30), false, false, &s).unwrap();
        assert_eq!(n, 30_000);
        assert_eq!(rest_state(5 * MIN + n, false, false, 23, &s), Rest::Off);
        let n = next_change(5 * MIN, at(6, 59, 0), false, false, &s).unwrap();
        assert_eq!(n, 60_000);
        assert_eq!(rest_state(5 * MIN + n, false, false, 7, &s), Rest::Rest);
        // before the rest time at night: the rest time comes first
        assert_eq!(next_change(MIN, at(2, 0, 0), false, false, &s), Some(MIN));
    }

    #[test]
    fn the_screen_stays_on_for_its_time_after_the_music_stops() {
        // 2026-11-17: an album played 40 min untouched, ended, and the wall went black at once
        let s = settings();
        let mut r = Resting::default();
        r.touched(0.0);
        let stop = (40 * MIN) as f64;
        r.music_stopped(stop);
        assert_eq!(r.state(stop + 1000.0, at(12, 0, 0), false, false, &s), Rest::Rest, "the clock, not dark");
        assert_eq!(r.state(stop + (30 * MIN) as f64 - 1.0, at(12, 0, 0), false, false, &s), Rest::Rest);
        assert_eq!(r.state(stop + (30 * MIN) as f64, at(12, 0, 0), false, false, &s), Rest::Off);
        assert_eq!(r.next_change(stop + (20 * MIN) as f64, at(12, 0, 0), false, false, &s), Some(10 * MIN), "dark 30 min after the music");
    }

    #[test]
    fn the_music_stopping_does_not_wake_a_resting_wall_or_hold_off_the_night() {
        let s = settings();
        let mut r = Resting::default();
        r.touched(0.0);
        let stop = (40 * MIN) as f64;
        r.music_stopped(stop);
        assert_eq!(r.state(stop, at(12, 0, 0), false, false, &s), Rest::Rest, "rest follows the last touch");
        assert_eq!(r.state(stop, at(23, 30, 0), false, false, &s), Rest::Off, "the night is dark as before");
    }

    #[test]
    fn show_now_holds_until_a_touch() {
        let s = settings();
        let mut r = Resting::default();
        r.touched(1000.0);
        assert_eq!(r.state(2000.0, at(12, 0, 0), false, false, &s), Rest::Awake);
        r.show_now();
        assert_eq!(r.state(2000.0, at(12, 0, 0), false, false, &s), Rest::Rest);
        r.touched(3000.0);
        assert_eq!(r.state(4000.0, at(12, 0, 0), false, false, &s), Rest::Awake, "a touch lets it go");
        assert_eq!(r.state(3000.0 + (2 * MIN) as f64, at(12, 0, 0), false, false, &s), Rest::Rest);
    }

    #[test]
    fn the_settings_come_from_the_shelf_with_the_web_s_defaults() {
        let bare: ShelfResponse = serde_json::from_str(r#"{"albums":[]}"#).unwrap();
        assert_eq!(RestSettings::from(&bare), RestSettings {
            rest_mode: "off".into(), rest_after: "2".into(), rest_meter: "vu".into(), rest_clock: "on".into(), weather: "on".into(),
            screen_off: "off".into(), screen_off_method: "black".into(), screen_off_after: "30".into(), night_from: "23".into(), night_to: "07".into(),
        });
        let set: ShelfResponse = serde_json::from_str(r#"{"albums":[],"restMode":"on","restAfter":"5","restMeter":"spectrum","restClock":"off","weather":"off","screenOff":"on","screenOffMethod":"power","screenOffAfter":"never","nightFrom":"22","nightTo":"06"}"#).unwrap();
        let r = RestSettings::from(&set);
        assert_eq!((r.rest_mode.as_str(), r.rest_after.as_str(), r.rest_meter.as_str(), r.screen_off_method.as_str(), r.screen_off_after.as_str(), r.night_from.as_str()), ("on", "5", "spectrum", "power", "never", "22"));
    }

    #[test]
    fn the_night_edge_is_looked_at_again_within_a_quarter_hour() {
        // review A: the edge was counted in naive hours on the monotonic clock, so a clock change,
        // a DST night or a sleep put it off by as much; now it is looked at again at least every 15 min
        let s = settings();
        let n = next_change(99 * MIN, at(23, 30, 0), false, false, &s).unwrap();
        assert_eq!(n, 15 * MIN, "7½ h to 07:00, but looked at in 15 min");
        assert_eq!(next_change(5 * MIN, at(22, 59, 30), false, false, &s), Some(30_000), "a near edge is still exact");
    }

    #[test]
    fn power_off_is_asked_entering_off_and_on_leaving_it() {
        let mut p = Power::default();
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::Off);
        assert!(p.asked_off);
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::None);
        assert_eq!(p.change(Rest::Awake, "power"), PowerAsk::On);
        assert!(!p.asked_off);
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::Off, "straight to off at night");
        assert_eq!(p.change(Rest::Rest, "power"), PowerAsk::On, "morning: the clock");
    }

    #[test]
    fn black_asks_nothing() {
        let mut p = Power::default();
        assert_eq!(p.change(Rest::Off, "black"), PowerAsk::None);
        assert_eq!(p.change(Rest::Awake, "black"), PowerAsk::None);
        assert_eq!(p.exit(), PowerAsk::None);
    }

    #[test]
    fn a_wall_that_cannot_switch_its_screen_falls_back_to_black() {
        // F14.7: a 404 means this wall cannot; the screen stays black and is not asked again
        let mut p = Power::default();
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::Off);
        p.refused();
        assert!(!p.asked_off && p.unsupported);
        assert_eq!(p.change(Rest::Awake, "power"), PowerAsk::None, "nothing to turn back on");
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::None);
    }

    #[test]
    fn leaving_off_or_exiting_turns_the_display_back_on() {
        // Review Focus 4
        let mut p = Power::default();
        p.change(Rest::Off, "power");
        assert_eq!(p.exit(), PowerAsk::On);
        assert!(!p.asked_off);
        assert_eq!(p.exit(), PowerAsk::None, "once");
        // the method changed to black while off: the display still comes back
        let mut p = Power::default();
        p.change(Rest::Off, "power");
        assert_eq!(p.change(Rest::Awake, "black"), PowerAsk::On);
    }

    #[test]
    fn a_method_changed_while_off_is_asked_at_once() {
        // review B: the web's effect runs on [state, screenOffMethod]
        let mut p = Power::default();
        assert_eq!(p.change(Rest::Off, "black"), PowerAsk::None);
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::Off, "now power: off");
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::None, "once");
        assert_eq!(p.change(Rest::Off, "black"), PowerAsk::On, "back to black: the display back on");
        assert_eq!(p.change(Rest::Off, "black"), PowerAsk::None);
    }

    #[test]
    fn failed_asks_back_off_and_an_off_is_asked_again() {
        // review C: a failed Off was never asked again; the backoff restarts with each new ask
        let mut p = Power::default();
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::Off);
        assert_eq!(p.answered(PowerAsk::Off, false), Some(2_000));
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::None, "held until the retry");
        p.retry();
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::Off, "asked again");
        assert_eq!(p.answered(PowerAsk::Off, false), Some(4_000), "backing off");
        p.retry();
        p.change(Rest::Off, "power");
        assert_eq!(p.answered(PowerAsk::Off, true), None);
        assert_eq!(p.change(Rest::Awake, "power"), PowerAsk::On);
        assert_eq!(p.answered(PowerAsk::On, false), Some(2_000), "a new ask starts again at 2 s");
        for _ in 0..10 {
            p.answered(PowerAsk::On, false);
        }
        assert_eq!(p.answered(PowerAsk::On, false), Some(60_000), "at most a minute");
        assert_eq!(p.answered(PowerAsk::On, true), None);
        assert!(!p.on_pending);
    }

    #[test]
    fn a_reconnect_asks_a_pending_on_at_once() {
        // review C: not after the rest of its backoff
        let mut p = Power::default();
        p.change(Rest::Off, "power");
        p.change(Rest::Awake, "power");
        p.answered(PowerAsk::On, false);
        assert!(p.reconnected(), "the On is asked now");
        let mut q = Power::default();
        assert!(!q.reconnected());
    }

    #[test]
    fn an_on_the_server_did_not_take_stays_pending() {
        // review B: "back on whatever happens"
        let mut p = Power::default();
        p.change(Rest::Off, "power");
        assert_eq!(p.change(Rest::Awake, "power"), PowerAsk::On);
        assert!(p.on_pending);
        p.answered(PowerAsk::On, false);
        assert!(p.on_pending, "failed: asked again");
        p.answered(PowerAsk::On, true);
        assert!(!p.on_pending, "taken");
        // an Off asked after it supersedes it
        p.change(Rest::Off, "power");
        p.change(Rest::Awake, "power");
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::Off);
        assert!(!p.on_pending);
    }

    #[test]
    fn a_reconnect_asks_the_server_again() {
        // review B: a 404 was this server; the next may be able to
        let mut p = Power::default();
        p.change(Rest::Off, "power");
        p.refused();
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::None);
        assert!(!p.reconnected());
        assert_eq!(p.change(Rest::Off, "power"), PowerAsk::Off, "asked again while off");
    }
}

