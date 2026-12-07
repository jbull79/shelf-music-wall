//! Answers to requests sent one after another can come back out of order (each on its own thread):
//! only an answer newer than the last one taken is taken.

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Newest {
    sent: u64,
    taken: u64,
}

impl Newest {
    /// A request going out: its number.
    pub fn send(&mut self) -> u64 {
        self.sent += 1;
        self.sent
    }
    /// Its answer came: true if it is newer than every answer taken so far.
    pub fn take(&mut self, n: u64) -> bool {
        if n > self.taken {
            self.taken = n;
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_older_answer_after_a_newer_one_is_dropped() {
        // review D: two refetches of a view (or two shelf refreshes) could land out of order and
        // show the older state
        let mut n = Newest::default();
        let (a, b) = (n.send(), n.send());
        assert!(n.take(b));
        assert!(!n.take(a), "the older one, late");
        let c = n.send();
        assert!(n.take(c));
    }
}
