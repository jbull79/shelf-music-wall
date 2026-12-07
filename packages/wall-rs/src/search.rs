//! The search's folding and the classic in-place filter (inventory F10.2, F-23): the same fold
//! as the web and the server (`test-vectors/fold.json`), every word in the title or subtitle in
//! any order, and a bookend kept only just before a match in its group.

use crate::server::model::Item;

/// Fold to something comparable (web shelf/search.ts `fold`): NFD, combining marks dropped,
/// lowercase, apostrophes and control characters deleted, anything else that is not a letter, a
/// digit or a space turned into a space, runs of space collapsed, trimmed.
pub fn fold(s: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    let lower: String = s.nfd().filter(|c| !('\u{0300}'..='\u{036f}').contains(c)).collect::<String>().to_lowercase();
    let mut out = String::with_capacity(lower.len());
    let mut gap = false;
    for c in lower.chars() {
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{02bc}' | '\u{00b4}' | '`' | '\u{0000}'..='\u{001f}') {
            continue; // apostrophes vanish rather than becoming a gap: "dont" finds "Don't"
        }
        // \p{L}\p{N} on the web; Rust's alphabetic also keeps a few marks (ruled in stage 4)
        if c.is_alphabetic() || c.is_numeric() {
            if gap && !out.is_empty() {
                out.push(' ');
            }
            gap = false;
            out.push(c);
        } else {
            gap = true; // a space, or anything else that becomes one
        }
    }
    out
}

/// The folded query's words; none for a blank query.
pub fn words(query: &str) -> Vec<String> {
    fold(query).split(' ').filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// What a spine is searched by: its folded title and subtitle, joined by a space.
pub fn haystack(title: &str, subtitle: &str) -> String {
    format!("{} {}", fold(title), fold(subtitle))
}

/// Every word appears in the folded title or subtitle, in any order.
pub fn matches(words: &[String], title: &str, subtitle: &str) -> bool {
    let h = haystack(title, subtitle);
    words.iter().all(|w| h.contains(w.as_str()))
}

/// The indices the words keep, from each spine's bookend flag, haystack and whether one of its
/// songs matched (the server's song search), in order. A bookend never matches by itself: it is
/// kept only just before a match in its group. No words keeps all.
pub fn keep<'a>(spines: impl Iterator<Item = (bool, &'a str, bool)>, words: &[String]) -> Vec<usize> {
    let mut out = Vec::new();
    let mut pending = None;
    for (i, (bookend, hay, song_hit)) in spines.enumerate() {
        if words.is_empty() {
            out.push(i);
        } else if bookend {
            pending = Some(i);
        } else if song_hit || words.iter().all(|w| hay.contains(w.as_str())) {
            out.extend(pending.take());
            out.push(i);
        }
    }
    out
}

/// The query the shelves are filtered by: the typed one in classic mode, none in rich mode,
/// where the results panel shows what it finds and the shelves stay whole (F-08).
pub fn shelf_query(rich: bool, query: &str) -> &str {
    if rich { "" } else { query }
}

/// The indices of `items` the query keeps, in order. A blank query keeps them all.
pub fn filter(items: &[Item], query: &str) -> Vec<usize> {
    let hays: Vec<String> = items.iter().map(|i| haystack(&i.title, &i.subtitle)).collect();
    keep(items.iter().zip(&hays).map(|(i, h)| (i.bookend, h.as_str(), false)), &words(query))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(title: &str, subtitle: &str, bookend: bool) -> Item {
        serde_json::from_value(serde_json::json!({ "id": title, "title": title, "subtitle": subtitle, "bookend": bookend })).unwrap()
    }

    #[test]
    fn fold_matches_the_shared_golden_vectors() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../test-vectors/fold.json");
        let v: Vec<serde_json::Value> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert!(v.len() >= 8);
        for c in v {
            assert_eq!(fold(c["in"].as_str().unwrap()), c["out"].as_str().unwrap(), "{c}");
        }
        // and the review's three, as the web folds them
        assert_eq!(fold("Beyoncé"), "beyonce");
        assert_eq!(fold("Don\u{2019}t"), "dont");
        assert_eq!(fold("AC/DC"), "ac dc");
        assert_eq!(fold("a\u{0007}b`c\u{00b4}d\u{02bc}e"), "abcde");
    }

    #[test]
    fn every_word_must_appear_in_title_or_subtitle_in_any_order() {
        let w = words("revolver BEATLES");
        assert!(matches(&w, "Revolver", "The Beatles"));
        assert!(matches(&words("beatles revolver"), "Revolver", "The Beatles"));
        assert!(!matches(&words("revolver stones"), "Revolver", "The Beatles"));
        assert!(matches(&words("dont"), "Don't Look Back", "x"));
        assert!(matches(&words("beyonce"), "Lemonade", "Beyoncé"));
        assert!(matches(&words("ac dc"), "Back in Black", "AC/DC"));
        assert!(matches(&words("ac/dc"), "Back in Black", "AC/DC"));
        // the words may be cut across title and subtitle only at their join
        assert!(!matches(&words("revolverthe"), "Revolver", "The Beatles"));
    }

    #[test]
    fn a_bookend_stays_only_before_a_match() {
        let items = vec![
            item("A", "", true),
            item("Abbey Road", "The Beatles", false),
            item("B", "", true),
            item("Blue", "Joni Mitchell", false),
            item("Revolver", "The Beatles", false),
            item("C", "", true),
            item("Court", "King Crimson", false),
        ];
        assert_eq!(filter(&items, "beatles"), vec![0, 1, 2, 4]);
        assert_eq!(filter(&items, "joni"), vec![2, 3]);
        assert_eq!(filter(&items, "king"), vec![5, 6]);
        assert_eq!(filter(&items, "zz"), Vec::<usize>::new());
    }

    #[test]
    fn a_song_hit_keeps_its_album_and_the_bookend_before_it() {
        let spines = [(true, "a"), (false, "abbey road the beatles"), (true, "b"), (false, "blue joni mitchell")];
        let hits = |i: usize| i == 3;
        assert_eq!(keep(spines.iter().enumerate().map(|(i, (b, h))| (*b, *h, hits(i))), &words("river")), vec![2, 3], "Blue has a song called River");
        assert_eq!(keep(spines.iter().enumerate().map(|(i, (b, h))| (*b, *h, hits(i))), &words("beatles")), vec![0, 1, 2, 3], "title and song hits both kept");
        assert_eq!(keep(spines.iter().enumerate().map(|(i, (b, h))| (*b, *h, i == 2)), &words("zz")), Vec::<usize>::new(), "a bookend is never a hit");
    }

    #[test]
    fn nothing_matches_says_so_with_the_query() {
        // classic filters the shelves by the query; rich leaves them whole (F-08)
        assert_eq!(shelf_query(false, "zz top"), "zz top");
        assert_eq!(shelf_query(true, "zz top"), "");
        assert_eq!(crate::overlays::empty::message(Some(shelf_query(false, "zz"))), "Nothing matches \u{201c}zz\u{201d}.");
        assert_eq!(crate::overlays::empty::message(Some(shelf_query(true, "zz"))), "Nothing on this shelf yet.");
        let st: crate::server::model::ShelfResponse = serde_json::from_str(r#"{"richSearch":true}"#).unwrap();
        assert!(st.rich_search);
        let st: crate::server::model::ShelfResponse = serde_json::from_str("{}").unwrap();
        assert!(!st.rich_search);
    }

    #[test]
    fn an_empty_query_shows_every_spine() {
        let items = vec![item("A", "", true), item("Blue", "Joni", false)];
        assert_eq!(filter(&items, ""), vec![0, 1]);
        assert_eq!(filter(&items, "  ' "), vec![0, 1]);
        assert!(words(" ").is_empty());
    }
}
