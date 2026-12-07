//! Plain HTTP to the server: JSON and picture bytes, and waiting for a server that is not up yet.

use serde::de::DeserializeOwned;
use std::io::Read;
use std::time::Duration;

#[derive(Clone, Debug, PartialEq)]
pub enum HttpError {
    /// The server answered with this status.
    Status(u16),
    /// No answer: refused, timed out, dropped.
    Transport(String),
    /// An answer that was not what was asked for.
    Decode(String),
}

impl std::fmt::Display for HttpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HttpError::Status(s) => write!(f, "HTTP {s}"),
            HttpError::Transport(e) => write!(f, "no answer: {e}"),
            HttpError::Decode(e) => write!(f, "bad answer: {e}"),
        }
    }
}

/// A request refused: the status and the server's own words, if it answered.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Refusal {
    pub status: Option<u16>,
    pub reason: Option<String>,
}

const TIMEOUT: Duration = Duration::from_secs(10);
/// A panel's plain read: a poll that hangs gives up as soon as any read would (final review).
pub const READ_TIMEOUT: Duration = TIMEOUT;

/// A destination choice: the server answers only once the switch is made, and connecting a
/// Bluetooth speaker takes it up to 30 s (bluetooth/client.ts), with retries on a busy adapter.
pub const CHOOSE_TIMEOUT: Duration = Duration::from_secs(45);

/// A library repair: it waits for any scan, about four minutes on a full one (RepairLibrary.tsx).
pub const REPAIR_TIMEOUT: Duration = Duration::from_secs(300);

/// A Bluetooth action: the server waits up to 60 s for a pairing, 30 s and retries to connect.
pub const BT_TIMEOUT: Duration = Duration::from_secs(75);

/// No answer the wall wants is bigger than this.
const MAX_BODY: u64 = 32 * 1024 * 1024;

/// One connection pool for every request (keep-alive to the server).
#[derive(Clone, Debug)]
pub struct Http {
    base: String,
    agent: ureq::Agent,
}

impl Http {
    pub fn new(base: &str) -> Http {
        Http { base: base.trim_end_matches('/').to_string(), agent: ureq::AgentBuilder::new().timeout(TIMEOUT).build() }
    }

    pub fn get_bytes(&self, path: &str) -> Result<Vec<u8>, HttpError> {
        let resp = self.agent.get(&format!("{}{}", self.base, path)).call().map_err(|e| match e {
            ureq::Error::Status(code, _) => HttpError::Status(code),
            ureq::Error::Transport(t) => HttpError::Transport(t.to_string()),
        })?;
        let mut v = Vec::new();
        resp.into_reader().take(MAX_BODY).read_to_end(&mut v).map_err(|e| HttpError::Transport(e.to_string()))?;
        Ok(v)
    }

    /// A POST with no body, its answer thrown away (🎲 Surprise: fire and forget).
    pub fn post(&self, path: &str) -> Result<(), HttpError> {
        self.agent.post(&format!("{}{}", self.base, path)).call().map(|_| ()).map_err(|e| match e {
            ureq::Error::Status(code, _) => HttpError::Status(code),
            ureq::Error::Transport(t) => HttpError::Transport(t.to_string()),
        })
    }

    /// A request with an optional JSON body; the answer's JSON, `Null` when it has none.
    pub fn send(&self, method: &str, path: &str, body: Option<&serde_json::Value>) -> Result<serde_json::Value, HttpError> {
        let req = self.agent.request(method, &format!("{}{}", self.base, path));
        let resp = match body {
            Some(b) => req.set("content-type", "application/json").send_string(&b.to_string()),
            None => req.call(),
        }
        .map_err(|e| match e {
            ureq::Error::Status(code, _) => HttpError::Status(code),
            e => HttpError::Transport(e.to_string()),
        })?;
        let mut bytes = Vec::new();
        resp.into_reader().take(MAX_BODY).read_to_end(&mut bytes).map_err(|e| HttpError::Transport(e.to_string()))?;
        Ok(body_json(&bytes))
    }

    /// A POST whose refusal matters to the person, waiting as long as the switch can take: `Err(Some(reason))` with the server's own words
    /// (the destination picker, F6.8), `Err(None)` when it gave none or did not answer.
    pub fn post_saying_why(&self, path: &str, body: &serde_json::Value) -> Result<(), Option<String>> {
        match self.agent.post(&format!("{}{}", self.base, path)).timeout(CHOOSE_TIMEOUT).set("content-type", "application/json").send_string(&body.to_string()) {
            Ok(_) => Ok(()),
            Err(ureq::Error::Status(code, resp)) => {
                let mut bytes = Vec::new();
                let _ = resp.into_reader().take(MAX_BODY).read_to_end(&mut bytes);
                log::warn!("POST {path}: HTTP {code}");
                Err(reason(&bytes))
            }
            Err(e) => {
                log::warn!("POST {path}: {e}");
                Err(None)
            }
        }
    }

    /// A request whose refusal the person is told about: the answer's JSON, or the status and the
    /// server's own words (`error`) when it refused, neither when it did not answer.
    pub fn send_saying_why(&self, method: &str, path: &str, body: Option<&serde_json::Value>) -> Result<serde_json::Value, Refusal> {
        // as long as the server's own work can take (a feed fetched, its art cached): the web waits
        self.send_within(method, path, body, CHOOSE_TIMEOUT)
    }

    /// `send_saying_why`, waiting up to `timeout` (a library repair waits for a whole scan).
    pub fn send_within(&self, method: &str, path: &str, body: Option<&serde_json::Value>, timeout: Duration) -> Result<serde_json::Value, Refusal> {
        let req = self.agent.request(method, &format!("{}{}", self.base, path)).timeout(timeout);
        let sent = match body {
            Some(b) => req.set("content-type", "application/json").send_string(&b.to_string()),
            None => req.call(),
        };
        let read = |resp: ureq::Response| {
            let mut bytes = Vec::new();
            let _ = resp.into_reader().take(MAX_BODY).read_to_end(&mut bytes);
            bytes
        };
        match sent {
            Ok(resp) => Ok(body_json(&read(resp))),
            Err(ureq::Error::Status(code, resp)) => {
                log::warn!("{method} {path}: HTTP {code}");
                Err(Refusal { status: Some(code), reason: reason(&read(resp)) })
            }
            Err(e) => {
                log::warn!("{method} {path}: {e}");
                Err(Refusal { status: None, reason: None })
            }
        }
    }

    pub fn get_json<T: DeserializeOwned>(&self, path: &str) -> Result<T, HttpError> {
        serde_json::from_slice(&self.get_bytes(path)?).map_err(|e| HttpError::Decode(e.to_string()))
    }
}

/// Keep asking until it answers: the server may still be starting, or restarting under an update.
/// It blocks, so never on the window's thread: run it on its own and hand the answer back.
pub fn until_up<T>(mut f: impl FnMut() -> Result<T, HttpError>, mut sleep: impl FnMut(Duration)) -> T {
    let mut delays = retry_delays();
    loop {
        match f() {
            Ok(v) => return v,
            Err(e) => {
                let d = delays.next().unwrap();
                log::warn!("server: {e}; trying again in {:.1} s", d.as_secs_f32());
                sleep(d);
            }
        }
    }
}

/// 0.5 s, doubling, at most 10 s, forever.
pub fn retry_delays() -> impl Iterator<Item = Duration> {
    let mut d = Duration::from_millis(500);
    std::iter::from_fn(move || {
        let now = d;
        d = (d * 2).min(Duration::from_secs(10));
        Some(now)
    })
}

/// The spine picture's path (web api.ts spineUrl; `.2` is SPINE_RENDER_VERSION).
pub fn spine_path(work_id: &str, theme: &str, art_hash: Option<&str>) -> String {
    format!("/api/art/spine/{}/{}/small.png?v={}.2", enc(work_id), enc(theme), art_hash.unwrap_or("0"))
}

/// A cover picture's path (web api.ts coverUrl): size "small" or "large".
pub fn cover_path(id: &str, size: &str, art_hash: Option<&str>) -> String {
    format!("/api/art/cover/{}/{}.jpg?v={}", enc(id), size, art_hash.unwrap_or("0"))
}

/// encodeURIComponent, as far as the wall's ids need it.
/// An answer's body as JSON: nothing, or something that is not JSON, reads as `Null`.
/// A refused request's `error` text (`{ "error": "…" }`), when the server gave one.
pub fn reason(bytes: &[u8]) -> Option<String> {
    body_json(bytes)["error"].as_str().filter(|e| !e.is_empty()).map(str::to_string)
}

pub fn body_json(bytes: &[u8]) -> serde_json::Value {
    serde_json::from_slice(bytes).unwrap_or(serde_json::Value::Null)
}

pub(crate) fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~!*'()".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_refusal_carries_its_status_and_the_server_s_words() {
        // review A: the panels' 409s and the podcast feed's reasons depend on it
        use std::io::{Read as _, Write as _};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let t = std::thread::spawn(move || {
            for status in ["409 Conflict", "200 OK"] {
                let (mut c, _) = l.accept().unwrap();
                // the whole request, headers then body, before answering
                let mut got: Vec<u8> = Vec::new();
                let mut buf = [0u8; 4096];
                loop {
                    let n = c.read(&mut buf).unwrap();
                    got.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&got).to_lowercase();
                    if let Some(end) = text.find("\r\n\r\n") {
                        let len = text.lines().find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0))).unwrap_or(0);
                        if got.len() >= end + 4 + len {
                            break;
                        }
                    }
                    if n == 0 {
                        break;
                    }
                }
                let body = if status.starts_with("409") { r#"{"error":"x"}"# } else { r#"{"ok":true}"# };
                let _ = write!(c, "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            }
        });
        let h = Http::new(&format!("http://127.0.0.1:{port}"));
        assert_eq!(h.send_saying_why("DELETE", "/a", Some(&serde_json::json!({ "workId": "w" }))), Err(Refusal { status: Some(409), reason: Some("x".into()) }));
        assert_eq!(h.send_saying_why("GET", "/b", None), Ok(serde_json::json!({ "ok": true })));
        t.join().unwrap();
        let gone = Http::new("http://127.0.0.1:9");
        assert_eq!(gone.send_saying_why("GET", "/", None), Err(Refusal { status: None, reason: None }));
    }

    use super::*;
    use std::time::Duration;

    #[test]
    fn send_reads_an_empty_body_as_null() {
        // a POST answered with no body, or not JSON, is still an answer
        assert_eq!(body_json(b""), serde_json::Value::Null);
        assert_eq!(body_json(b"OK"), serde_json::Value::Null);
        assert_eq!(body_json(br#"{"ok":true}"#), serde_json::json!({ "ok": true }));
    }

    #[test]
    fn a_destination_choice_outwaits_the_servers_slowest_switch() {
        // Review C: a Bluetooth connect takes the server up to 30 s; at 10 s the wall said it
        // failed and the music moved anyway
        assert!(CHOOSE_TIMEOUT > Duration::from_secs(30) + Duration::from_secs(10), "{CHOOSE_TIMEOUT:?}");
    }

    #[test]
    fn a_refusal_keeps_the_servers_reason() {
        // F6.8: the picker shows the server's own words for a refused destination
        assert_eq!(reason(br#"{"error":"that speaker is not responding"}"#).as_deref(), Some("that speaker is not responding"));
        assert_eq!(reason(br#"{"ok":false}"#), None);
        assert_eq!(reason(b"Bad Gateway"), None);
        assert_eq!(reason(br#"{"error":""}"#), None);
    }

    #[test]
    fn spine_path_matches_the_web_wall() {
        assert_eq!(spine_path("h1:abc", "slice", Some("ff")), "/api/art/spine/h1%3Aabc/slice/small.png?v=ff.2");
        assert_eq!(spine_path("a b", "jewel", None), "/api/art/spine/a%20b/jewel/small.png?v=0.2");
    }

    #[test]
    fn retry_backs_off_to_ten_seconds() {
        let d: Vec<f32> = retry_delays().take(7).map(|d| d.as_secs_f32()).collect();
        assert_eq!(d, [0.5, 1.0, 2.0, 4.0, 8.0, 10.0, 10.0]);
    }

    #[test]
    fn a_server_that_is_not_up_yet_is_waited_for() {
        let mut tries = 0;
        let mut slept = Vec::new();
        let got = until_up(
            || {
                tries += 1;
                if tries < 4 { Err(HttpError::Transport("connection refused".into())) } else { Ok(42) }
            },
            |d| slept.push(d),
        );
        assert_eq!(got, 42);
        assert_eq!(slept, [Duration::from_millis(500), Duration::from_secs(1), Duration::from_secs(2)]);
    }
}
