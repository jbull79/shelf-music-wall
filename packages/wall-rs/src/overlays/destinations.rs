//! The destination picker (F6): where the music comes out, as a pill on the bar (and the welcome's
//! speaker step, F6.10) and a menu that opens upward.

use crate::geom::Rect;
use super::player::fit;
use crate::gpu::Gpu;
use crate::scene::{Element, Scene};
use crate::text::{Style, Text};
use serde::Deserialize;

/// `GET /api/destinations`'s rows (F6.1).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Destination {
    pub id: String,
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub selected: bool,
    #[serde(default)]
    pub caveat: Option<String>,
    #[serde(default)]
    pub connectable: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct DestinationList {
    #[serde(default)]
    pub destinations: Vec<Destination>,
    #[serde(default)]
    pub selected: Option<String>,
}

/// The browser's id: "This screen" (on the native wall, the Pi's own output).
pub const THIS_SCREEN: &str = "browser";

/// A row's sub-line (F6.7, `describeDestination`).
pub fn describe(d: &Destination) -> String {
    let said = || d.caveat.clone().unwrap_or_else(|| d.detail.clone());
    if d.available && d.connectable {
        format!("Connected · {}", said())
    } else if d.available {
        said()
    } else if d.connectable {
        "Not connected".into()
    } else if d.kind == "local" {
        d.detail.clone()
    } else {
        "Not responding".into()
    }
}

/// The button's label (F6.4).
pub fn label(list: &DestinationList) -> String {
    match selected(list) {
        None => "This screen".into(),
        Some(d) if d.kind == "browser" => "This screen".into(),
        Some(d) if d.available => d.name.clone(),
        Some(d) => format!("{} (offline)", d.name),
    }
}

/// The chosen row: the one marked selected, else the one the list names.
pub fn selected(list: &DestinationList) -> Option<&Destination> {
    list.destinations.iter().find(|d| d.selected).or_else(|| list.selected.as_deref().and_then(|id| list.destinations.iter().find(|d| d.id == id)))
}

/// Nothing is drawn with one destination or none (F6.3).
pub fn worth_showing(list: &DestinationList) -> bool {
    list.destinations.len() > 1
}

/// A row that cannot be chosen now (F6.7): not answering and not connectable, or a choice in flight.
pub fn disabled(d: &Destination, busy: bool) -> bool {
    busy || (!d.available && !d.selected && !d.connectable)
}

/// The list is asked for again this often while it is wanted (F6.2, REFRESH_MS).
pub const REFRESH_MS: f64 = 30_000.0;

/// The menu, placed.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Menu {
    pub rect: Rect,
    pub rows: Vec<(Rect, String)>,
    pub problem: Option<Rect>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum MenuTap {
    Row(String),
    /// On the menu, not on a row: nothing.
    Inside,
    /// On the button it hangs from: it closes (the button toggles).
    Button,
    /// Anywhere else: it closes (F6.9).
    Outside,
}

/// The menu hung from `button`: upward from the bar's, downward from the welcome's (F6.5).
pub fn menu(button: Rect, up: bool, rows: &[Destination], problem: Option<&str>, measure: &mut dyn FnMut(&str, &Style) -> f32) -> Menu {
    let icon = measure("🔊", &icon_style());
    let tick = measure("✓", &name_style());
    let text_w = rows.iter().map(|d| measure(&d.name, &name_style()).max(measure(&describe(d), &sub_style()))).fold(0.0, f32::max);
    let row_w = ROW_PAD[1] + icon + ROW_GAP + text_w + ROW_GAP + tick + ROW_PAD[1];
    let w = (row_w + 2.0 * INSET).max(MIN_W);
    let rows_h = rows.len() as f32 * ROW_H + rows.len().saturating_sub(1) as f32 * GAP;
    let problem_h = if problem.is_some() { GAP + PROBLEM_MARGIN[0] + PROBLEM_SIZE * 1.2 + PROBLEM_MARGIN[1] } else { 0.0 };
    let h = 2.0 * INSET + rows_h + problem_h;
    let y = if up { button.y - BELOW - h } else { button.bottom() + ABOVE_WELCOME };
    let rect = Rect { x: button.right() - w, y, w, h };
    let mut ry = y + INSET;
    let mut placed = Vec::with_capacity(rows.len());
    for d in rows {
        placed.push((Rect { x: rect.x + INSET, y: ry, w: w - 2.0 * INSET, h: ROW_H }, d.id.clone()));
        ry += ROW_H + GAP;
    }
    let problem = problem.map(|_| Rect { x: rect.x + INSET + 8.0, y: ry + PROBLEM_MARGIN[0], w: (w - 2.0 * INSET - 16.0).min(PROBLEM_MAX), h: PROBLEM_SIZE * 1.2 });
    Menu { rect, rows: placed, problem }
}

// theme.css .np-dest-menu and its items
const MIN_W: f32 = 260.0;
/// 1 px border and 6 px padding.
const INSET: f32 = 7.0;
const GAP: f32 = 2.0;
const ROW_H: f32 = 56.0;
const ROW_PAD: [f32; 2] = [8.0, 12.0];
const ROW_GAP: f32 = 12.0;
const BELOW: f32 = 10.0;
const ABOVE_WELCOME: f32 = 8.0;
const PROBLEM_SIZE: f32 = 12.5;
const PROBLEM_MARGIN: [f32; 2] = [4.0, 6.0];
const PROBLEM_MAX: f32 = 240.0;
pub const PROBLEM: [f32; 4] = [1.0, 0x9a as f32 / 255.0, 0x8f as f32 / 255.0, 1.0];

pub fn icon_style() -> Style {
    crate::ui::style(20.0, 400, crate::ui::FG)
}
pub fn name_style() -> Style {
    crate::ui::style(15.0, 400, crate::ui::FG)
}
pub fn sub_style() -> Style {
    crate::ui::style(12.0, 400, [1.0, 1.0, 1.0, 0.6])
}
pub fn problem_style() -> Style {
    crate::ui::style(PROBLEM_SIZE, 400, PROBLEM)
}

/// A row's icon (destinations.ts ICONS).
pub fn icon(kind: &str) -> &'static str {
    match kind {
        "browser" => "🖥",
        "local" => "🔈",
        _ => "🔊",
    }
}

/// As `menu`, kept inside a `screen` (w, h) with 8 px to spare: a downward menu with no room
/// below opens upward, and one still too tall or too wide is moved in.
pub fn menu_on(button: Rect, up: bool, rows: &[Destination], problem: Option<&str>, measure: &mut dyn FnMut(&str, &Style) -> f32, screen: (f32, f32)) -> Menu {
    const SPARE: f32 = 8.0;
    let (w, h) = screen;
    let mut m = menu(button, up, rows, problem, measure);
    if !up && m.rect.bottom() > h - SPARE {
        let above = menu(button, true, rows, problem, measure);
        if above.rect.y >= SPARE {
            m = above;
        }
    }
    let dy = if m.rect.bottom() > h - SPARE { (h - SPARE - m.rect.bottom()).max(SPARE - m.rect.y) } else if m.rect.y < SPARE { SPARE - m.rect.y } else { 0.0 };
    let dx = if m.rect.x < SPARE { SPARE - m.rect.x } else if m.rect.right() > w - SPARE { (w - SPARE - m.rect.right()).max(SPARE - m.rect.x) } else { 0.0 };
    let mv = |r: Rect| Rect { x: r.x + dx, y: r.y + dy, ..r };
    m.rect = mv(m.rect);
    for (r, _) in &mut m.rows {
        *r = mv(*r);
    }
    m.problem = m.problem.map(mv);
    m
}

impl Menu {
    pub fn tap(&self, x: f32, y: f32, button: Rect) -> MenuTap {
        if let Some((_, id)) = self.rows.iter().find(|(r, _)| r.contains(x, y)) {
            MenuTap::Row(id.clone())
        } else if self.rect.contains(x, y) {
            MenuTap::Inside
        } else if button.contains(x, y) {
            MenuTap::Button
        } else {
            MenuTap::Outside
        }
    }
}

/// The open menu (theme.css .np-dest-menu): rows with their icon, name and sub-line, ✓ on the
/// chosen one, the unavailable ones faded, and the reason a choice failed.
pub fn draw(scene: &mut Scene, text: &mut Text, mut gpu: Option<&mut Gpu>, m: &Menu, p: &Picker) {
    use crate::ui;
    // box-shadow 0 18px 48px rgba(0,0,0,.55), as strips round the menu (F6.5)
    for (r, a) in ui::shadow(m.rect, 18.0, 48.0, 0.55) {
        ui::fill(scene, r, 0.0, [0.0, 0.0, 0.0, a]);
    }
    ui::fill(scene, m.rect, 14.0, [20.0 / 255.0, 20.0 / 255.0, 22.0 / 255.0, 0.97]);
    ui::border(scene, m.rect, 14.0, [1.0, 1.0, 1.0, 0.12]);
    for (r, id) in &m.rows {
        let Some(d) = p.list.destinations.iter().find(|d| &d.id == id) else { continue };
        let off = disabled(d, p.busy);
        let fade = |mut st: Style| {
            if off {
                st.colour[3] *= 0.45;
            }
            st
        };
        if d.selected {
            ui::fill(scene, *r, 10.0, [1.0, 1.0, 1.0, 0.12]);
        }
        let ix = r.x + ROW_PAD[1];
        let icon_st = fade(icon_style());
        let iw = ui::width(text, "🔊", &icon_style());
        ui::centred(scene, text, gpu.as_deref_mut(), icon(&d.kind), &icon_st, ix + iw / 2.0, r.y + r.h / 2.0);
        let tx = ix + iw + ROW_GAP;
        let block = 15.0 * 1.2 + 2.0 + 12.0 * 1.2;
        let ty = r.y + (r.h - block) / 2.0;
        let room = r.right() - ROW_PAD[1] - ui::width(text, "✓", &name_style()) - ROW_GAP - tx;
        let name = fit(text, &d.name, &name_style(), room);
        ui::line(scene, text, gpu.as_deref_mut(), &name, &fade(name_style()), tx, ty);
        let sub = fit(text, &describe(d), &sub_style(), room);
        ui::line(scene, text, gpu.as_deref_mut(), &sub, &fade(sub_style()), tx, ty + 15.0 * 1.2 + 2.0);
        if d.selected {
            let tw = ui::width(text, "✓", &name_style());
            ui::centred(scene, text, gpu.as_deref_mut(), "✓", &name_style(), r.right() - ROW_PAD[1] - tw / 2.0, r.y + r.h / 2.0);
        }
        if scene.tracking() {
            let state = serde_json::json!({ "selected": d.selected, "disabled": off });
            scene.element(Element { testid: "np-destination-row", key: d.id.clone(), rect: *r, text: format!("{}\n{}", d.name, describe(d)), state: state.as_object().cloned().unwrap_or_default() });
        }
    }
    if let (Some(r), Some(why)) = (m.problem, p.problem.as_deref()) {
        let shown = fit(text, why, &problem_style(), r.w);
        ui::line(scene, text, gpu.as_deref_mut(), &shown, &problem_style(), r.x, r.y);
        if scene.tracking() {
            scene.element(Element { testid: "np-destination-problem", key: String::new(), rect: r, text: why.to_string(), state: Default::default() });
        }
    }
    if scene.tracking() {
        scene.element(Element { testid: "np-destination-menu", key: String::new(), rect: m.rect, text: String::new(), state: Default::default() });
    }
}

/// The picker's own state.
#[derive(Clone, Debug, Default)]
pub struct Picker {
    pub open: bool,
    pub busy: bool,
    /// The server's reason a choice failed, shown in the menu (F6.8).
    pub problem: Option<String>,
    pub list: DestinationList,
    /// Where the menu hangs from: the button it opened from (the bar's, or the welcome's).
    pub anchor: Rect,
    fetched_at: Option<f64>,
    wanted: bool,
    /// Opened or chosen since the last fetch: ask again now.
    stale: bool,
    /// Which opening of the menu this is, and the one the choice in flight was made in.
    opening: u64,
    chosen_in: Option<u64>,
}

impl Picker {
    /// The button: the menu opens (and the list is fetched again) or closes (F6.4).
    pub fn toggle(&mut self, anchor: Rect) -> bool {
        self.open = !self.open;
        self.anchor = anchor;
        self.stale |= self.open;
        if self.open {
            self.opening += 1;
            self.problem = None;
        }
        if !self.open {
            self.problem = None;
        }
        self.open
    }
    /// A row tapped: the id to choose, unless it is disabled or a choice is in flight (F6.8).
    pub fn choose(&mut self, id: &str) -> Option<String> {
        let d = self.list.destinations.iter().find(|d| d.id == id)?;
        if !self.open || disabled(d, self.busy) {
            return None;
        }
        self.busy = true;
        self.problem = None;
        self.chosen_in = Some(self.opening);
        Some(id.to_string())
    }
    /// The choice was taken: the menu closes. Refused: it stays, saying why.
    pub fn chosen(&mut self, result: Result<(), Option<String>>) {
        self.busy = false;
        self.stale = true;
        // an answer for a menu since closed (or opened again) says nothing to this one
        if !self.open || self.chosen_in.take() != Some(self.opening) {
            return;
        }
        match result {
            Ok(()) => self.close(),
            // say it, and stay open: the speaker being off is something the person can go and fix
            Err(why) => self.problem = Some(why.unwrap_or_else(|| "that destination could not be used".into())),
        }
    }
    /// A fetched list: kept when the fetch failed (F6.2).
    pub fn loaded(&mut self, list: Option<DestinationList>) {
        if let Some(l) = list {
            self.list = l;
        }
    }
    /// Whether to ask for the list now; `wanted`: the bar is up, the welcome is showing, or the
    /// menu is open. Asking marks it asked.
    pub fn due(&mut self, now: f64, wanted: bool) -> bool {
        let came = wanted && !self.wanted;
        self.wanted = wanted;
        let due = wanted && (came || self.stale || self.fetched_at.is_none_or(|t| now - t >= REFRESH_MS));
        if due {
            self.fetched_at = Some(now);
            self.stale = false;
        }
        due
    }
    /// The player's sink moved: the list is asked for again at once (what is selected changed).
    pub fn sink_moved(&mut self) {
        self.stale = true;
    }
    /// A press outside the picker closes it (F6.9).
    pub fn close(&mut self) {
        self.open = false;
        self.problem = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(id: &str, kind: &str, name: &str, detail: &str, available: bool) -> Destination {
        Destination { id: id.into(), kind: kind.into(), name: name.into(), detail: detail.into(), available, ..Destination::default() }
    }
    fn list(rows: Vec<Destination>, selected: &str) -> DestinationList {
        DestinationList { destinations: rows, selected: Some(selected.into()) }
    }

    #[test]
    fn a_moved_sink_asks_for_the_list_at_once() {
        // review B: "Playing on" follows the list, which must not lag the player by 30 s
        let mut p = Picker::default();
        assert!(p.due(0.0, true));
        assert!(!p.due(1000.0, true));
        p.sink_moved();
        assert!(p.due(2000.0, true));
        assert!(!p.due(3000.0, true));
    }

    #[test]
    fn sub_lines_follow_the_web_rules() {
        // F6.7, every case
        let bt = Destination { connectable: true, caveat: Some("Bluetooth is lossy and slightly delayed".into()), ..d("bluetooth:A", "local", "P6 (Bluetooth)", "Bluetooth", true) };
        assert_eq!(describe(&bt), "Connected · Bluetooth is lossy and slightly delayed");
        assert_eq!(describe(&Destination { caveat: None, ..bt.clone() }), "Connected · Bluetooth");
        assert_eq!(describe(&Destination { available: false, ..bt.clone() }), "Not connected");
        assert_eq!(describe(&d("sonos:K", "sonos", "Kitchen", "Sonos One", true)), "Sonos One");
        assert_eq!(describe(&Destination { caveat: Some("careful".into()), ..d("local:x", "local", "Card", "This machine", true) }), "careful");
        assert_eq!(describe(&d("local:hifiberry", "local", "HiFiBerry", "Not fitted yet", false)), "Not fitted yet");
        assert_eq!(describe(&d("sonos:K", "sonos", "Kitchen", "Sonos One", false)), "Not responding");
    }

    #[test]
    fn the_button_says_this_screen_or_the_speaker_or_offline() {
        let rows = vec![d("browser", "browser", "This screen", "Headphone jack", true), d("sonos:K", "sonos", "Kitchen", "Sonos One", true), d("sonos:S", "sonos", "Study", "Sonos One", false)];
        assert_eq!(label(&list(rows.clone(), "browser")), "This screen");
        assert_eq!(label(&DestinationList { destinations: rows.clone(), selected: None }), "This screen");
        assert_eq!(label(&list(rows.clone(), "sonos:K")), "Kitchen");
        assert_eq!(label(&list(rows, "sonos:S")), "Study (offline)");
    }

    #[test]
    fn the_picker_hides_with_one_destination() {
        assert!(!worth_showing(&list(vec![d("browser", "browser", "This screen", "", true)], "browser")));
        assert!(worth_showing(&list(vec![d("browser", "browser", "This screen", "", true), d("sonos:K", "sonos", "Kitchen", "", true)], "browser")));
    }

    #[test]
    fn a_refused_choice_keeps_the_menu_with_its_reason() {
        // Review Focus 5 / F6.8
        let mut p = Picker::default();
        p.loaded(Some(list(vec![d("browser", "browser", "This screen", "", true), d("sonos:K", "sonos", "Kitchen", "Sonos One", true)], "browser")));
        assert!(p.toggle(Rect::default()), "opened: fetch the list again");
        assert_eq!(p.choose("sonos:K"), Some("sonos:K".into()));
        assert!(p.busy);
        assert_eq!(p.choose("browser"), None, "every row waits while a choice is in flight");
        p.chosen(Err(Some("that speaker is not responding".into())));
        assert!(p.open && !p.busy);
        assert_eq!(p.problem.as_deref(), Some("that speaker is not responding"));
        assert_eq!(p.choose("browser"), Some("browser".into()));
        assert_eq!(p.problem, None, "a new choice clears the reason");
        p.chosen(Err(None));
        assert_eq!(p.problem.as_deref(), Some("that destination could not be used"), "the web's fallback");
        p.choose("browser");
        p.chosen(Ok(()));
        assert!(!p.open, "a choice taken closes the menu");
    }

    #[test]
    fn an_answer_counts_only_for_the_opening_it_was_chosen_in() {
        // stage 3 minor (review D): a refusal after the menu closed showed on the next open, and
        // a late success closed a menu opened again since
        let rows = vec![d("browser", "browser", "This screen", "", true), d("sonos:K", "sonos", "Kitchen", "", true)];
        let mut p = Picker::default();
        p.loaded(Some(list(rows, "browser")));
        p.toggle(Rect::default());
        p.choose("sonos:K");
        p.close();
        p.chosen(Err(Some("that speaker is not responding".into())));
        assert!(!p.busy);
        p.toggle(Rect::default());
        assert_eq!(p.problem, None, "the old reason does not show on the next open");
        p.choose("sonos:K");
        p.close();
        p.toggle(Rect::default());
        p.chosen(Ok(()));
        assert!(p.open, "a late success leaves the new opening open");
    }

    #[test]
    fn a_disabled_row_cannot_be_chosen() {
        let mut p = Picker::default();
        p.loaded(Some(list(vec![d("browser", "browser", "This screen", "", true), d("sonos:S", "sonos", "Study", "Sonos One", false)], "browser")));
        p.toggle(Rect::default());
        assert_eq!(p.choose("sonos:S"), None, "not answering");
        let bt = Destination { connectable: true, ..d("bluetooth:A", "local", "P6", "Bluetooth", false) };
        assert!(!disabled(&bt, false), "a paired speaker that is off can still be chosen");
        assert!(disabled(&bt, true), "not while a choice is in flight");
    }

    #[test]
    fn a_failed_list_keeps_the_last_one() {
        let mut p = Picker::default();
        p.loaded(Some(list(vec![d("browser", "browser", "This screen", "", true), d("sonos:K", "sonos", "Kitchen", "", true)], "sonos:K")));
        p.loaded(None);
        assert_eq!(p.list.destinations.len(), 2);
        assert_eq!(label(&p.list), "Kitchen");
    }

    #[test]
    fn the_server_list_parses() {
        let v: DestinationList = serde_json::from_str(r#"{"destinations":[{"id":"browser","kind":"browser","name":"This screen","detail":"Headphone jack","available":true,"selected":true},{"id":"bluetooth:CC","kind":"local","name":"Echo (Bluetooth)","detail":"Bluetooth","available":false,"selected":false,"connectable":true,"caveat":"Bluetooth is lossy and slightly delayed"}],"selected":"browser"}"#).unwrap();
        assert_eq!(v.destinations.len(), 2);
        assert!(v.destinations[1].connectable);
        assert_eq!(v.selected.as_deref(), Some("browser"));
    }

    fn measure(s: &str, _: &Style) -> f32 {
        s.chars().count() as f32 * 8.0
    }

    #[test]
    fn the_list_is_fetched_when_wanted_then_every_30_s() {
        // F6.2: when the bar shows, every 30 000 ms while it is up, and again when it next shows
        let mut p = Picker::default();
        assert!(!p.due(0.0, false), "nothing wants it");
        assert!(p.due(1000.0, true), "the bar came up");
        assert!(!p.due(1000.0, true), "asked once");
        assert!(!p.due(30_999.0, true));
        assert!(p.due(31_000.0, true), "30 s on");
        assert!(!p.due(32_000.0, false));
        assert!(p.due(33_000.0, true), "the bar came up again");
        p.toggle(Rect::default());
        assert!(p.due(33_100.0, true), "opening fetches it again");
        p.choose("x");
        p.chosen(Ok(()));
        assert!(p.due(33_200.0, true), "so does a choice");
    }

    #[test]
    fn the_menu_opens_upward_from_the_bar_and_downward_from_the_welcome() {
        // F6.5: bottom 10 px above the button, its right edge on the button's; min-width 260;
        // rows at least 56 high, 2 apart, inside 6 px of padding
        let rows = vec![d("browser", "browser", "This screen", "Headphone jack", true), d("sonos:K", "sonos", "Kitchen", "Sonos One", true)];
        let button = Rect { x: 1800.0, y: 661.0, w: 150.0, h: 44.0 };
        let m = menu(button, true, &rows, None, &mut measure);
        assert_eq!(m.rect.right(), button.right());
        assert_eq!(m.rect.bottom(), button.y - 10.0);
        assert!(m.rect.w >= 260.0);
        assert_eq!(m.rows.len(), 2);
        assert!(m.rows.iter().all(|(r, _)| r.h >= 56.0));
        assert_eq!(m.rows[0].0.y, m.rect.y + 7.0, "1 px border and 6 px padding");
        assert_eq!(m.rows[1].0.y, m.rows[0].0.bottom() + 2.0);
        let with = menu(button, true, &rows, Some("that speaker is not responding"), &mut measure);
        assert!(with.problem.is_some() && with.rect.h > m.rect.h, "the reason sits under the rows");
        let welcome = menu(button, false, &rows, None, &mut measure);
        assert_eq!(welcome.rect.y, button.bottom() + 8.0, "the welcome's opens down (theme.css .welcome .np-dest-menu)");
    }

    #[test]
    fn the_menu_stays_on_the_screen() {
        // stage 3 minor (review C): the welcome's menu opened down off a 1280x400 screen
        let rows: Vec<Destination> = (0..6).map(|i| d(&format!("sonos:{i}"), "sonos", "Room", "Sonos One", true)).collect();
        let button = Rect { x: 700.0, y: 250.0, w: 150.0, h: 50.0 };
        let m = menu_on(button, false, &rows, None, &mut measure, (1280.0, 400.0));
        assert!(m.rect.y >= 8.0 && m.rect.bottom() <= 400.0 - 8.0, "{:?}", m.rect);
        let near_left = Rect { x: 4.0, y: 330.0, w: 100.0, h: 44.0 };
        let m = menu_on(near_left, true, &rows[..2], None, &mut measure, (1280.0, 400.0));
        assert!(m.rect.x >= 8.0, "{:?}", m.rect);
        assert_eq!(m.rows[0].0.x, m.rect.x + 7.0, "the rows move with it");
    }

    #[test]
    fn a_tap_on_a_row_chooses_and_anywhere_else_closes() {
        // F6.9
        let rows = vec![d("browser", "browser", "This screen", "", true), d("sonos:K", "sonos", "Kitchen", "", true)];
        let button = Rect { x: 1800.0, y: 661.0, w: 150.0, h: 44.0 };
        let m = menu(button, true, &rows, None, &mut measure);
        let r = m.rows[1].0;
        assert_eq!(m.tap(r.x + 5.0, r.y + 5.0, button), MenuTap::Row("sonos:K".into()));
        assert_eq!(m.tap(m.rect.x + 2.0, m.rect.y + 2.0, button), MenuTap::Inside);
        assert_eq!(m.tap(button.x + 5.0, button.y + 5.0, button), MenuTap::Button);
        assert_eq!(m.tap(10.0, 10.0, button), MenuTap::Outside);
    }
}
