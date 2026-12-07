//! What is drawn over and around the shelves. Overlays get the first look at a tap, before the
//! wall: each says what a tap on it does.

pub mod ambient;
pub mod artist;
pub mod banner;
pub mod destinations;
pub mod empty;
pub mod eq;
pub mod pairing;
pub mod pills;
pub mod player;
pub mod rail;
pub mod search_results;
pub mod sheet;
pub mod switcher;
pub mod toast;
pub mod welcome;

/// What a tap on an overlay asks for.
#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    /// Pan to shelf `n` and scroll it to its start (the switcher, F-24).
    ShowShelf(usize),
    /// Jump the albums shelf to spine `index` (the A–Z rail, F-29).
    JumpAlbums(usize),
    /// Play something at random (F-06 🎲).
    Surprise,
    /// The welcome's "Go to Radio" (F-27).
    GoToRadio,
    /// The chrome's handle: show the chrome (F-07).
    RevealChrome,
    /// Open the destination picker (the welcome's speaker step, F6.10).
    Destinations,
    /// A tap on the search box at this x: focus it, the caret where the finger is (F-08).
    FocusSearch(f32),
    /// The search's ✕: clear the query, the open album and the artist (F-08).
    ClearSearch,
    /// The chrome's ♫, 📻 or 🎙️: open its panel (F0.3).
    OpenPanel(crate::panels::PanelKind),
    /// The chrome's 📱 and the welcome's "Pair a phone": the pairing QR over the wall.
    Pairing,
}
