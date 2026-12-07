//! The dev-only test port: newline-delimited JSON on 127.0.0.1, one reply per request. It lists
//! what is on screen (by the current wall's data-testid names) and takes touches, so the e2e suite
//! can drive the native wall. Never started without `--automation-port`.

use crate::scene::Element;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv4Addr, TcpListener};
use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;
use std::time::Duration;

#[derive(Clone, Debug, PartialEq)]
pub enum Request {
    /// What the last presented frame showed.
    Tree,
    /// A finger down and up at (x, y); answered once the frame it caused is presented.
    Tap { x: f32, y: f32 },
    /// One touch reading: phase "down", "move" or "up"; `finger` tells fingers apart (default 7).
    Touch { phase: String, x: f32, y: f32, finger: u64 },
    Wheel { dx: f32, dy: f32 },
    /// Frames presented, and how smoothly.
    Stats,
    /// Save the next frame as a PNG.
    Shot { path: String },
    /// Fetch every shelf again (a setting changed elsewhere).
    Refresh,
    /// A finger down on the A–Z rail at the first y, through the rest, and up (F-29).
    Scrub { ys: Vec<f32> },
    /// A key pressed: "Escape" anywhere; an arrow, "Home" or "End" as the keyboard's; "Backspace"
    /// and "Enter" in the focused field.
    Key { key: String },
    /// Text typed into the focused field, as a real keyboard types it (ruling 7).
    Type { text: String },
    /// Rest now, until the next touch (F13.6, Settings > Dev's "Show it now"); `as_playing`: as if
    /// the paused track were playing (ruling 9), for the meters without sound.
    RestNow { as_playing: bool },
    /// A meter frame, as the server's feed sends one (ruling 9).
    Meter { left: f32, right: f32, bands: Vec<f32> },
}

/// A request for the wall, and where its answer goes.
pub struct Command {
    pub req: Request,
    pub reply: Sender<Value>,
}

/// How long a connection waits for the wall to answer a request: a refresh is answered once every
/// shelf is fetched and drawn again, the rest at the next frame.
pub fn answer_within(req: &Request) -> Duration {
    match req {
        Request::Refresh => Duration::from_secs(30),
        _ => Duration::from_secs(2),
    }
}

pub fn bound_address() -> Ipv4Addr {
    Ipv4Addr::LOCALHOST
}

/// Listen on 127.0.0.1:`port` (0 picks one); returns the port. Each connection gets its own thread.
pub fn serve(port: u16, on: impl Fn(Command) + Send + Sync + 'static) -> std::io::Result<u16> {
    let listener = TcpListener::bind((bound_address(), port))?;
    let port = listener.local_addr()?.port();
    let on = Arc::new(on);
    std::thread::Builder::new().name("automation".into()).spawn(move || {
        for stream in listener.incoming().flatten() {
            let on = on.clone();
            let _ = std::thread::Builder::new().name("automation-conn".into()).spawn(move || {
                let Ok(mut w) = stream.try_clone() else { return };
                for line in BufReader::new(stream).lines() {
                    let Ok(line) = line else { return };
                    if line.trim().is_empty() {
                        continue;
                    }
                    let reply = match parse(&line) {
                        Err(e) => e,
                        Ok((id, req)) => {
                            let (tx, rx) = channel();
                            let within = answer_within(&req);
                            on(Command { req, reply: tx });
                            let mut v = rx.recv_timeout(within).unwrap_or_else(|_| json!({ "error": "the wall did not answer" }));
                            if let (Some(id), Some(o)) = (id, v.as_object_mut()) {
                                o.insert("id".into(), id);
                            }
                            v
                        }
                    };
                    if writeln!(w, "{reply}").is_err() {
                        return;
                    }
                }
            });
        }
    })?;
    Ok(port)
}

/// One request line: its id (echoed back) and what it asks. Errors are the reply to send.
pub fn parse(line: &str) -> Result<(Option<Value>, Request), Value> {
    let bad = || json!({ "error": "bad request" });
    let v: Value = serde_json::from_str(line).map_err(|_| bad())?;
    let id = v.get("id").cloned();
    let num = |k: &str| v.get(k).and_then(Value::as_f64).map(|f| f as f32).ok_or_else(bad);
    let req = match v.get("cmd").and_then(Value::as_str).ok_or_else(bad)? {
        "tree" => Request::Tree,
        "tap" => Request::Tap { x: num("x")?, y: num("y")? },
        "touch" => Request::Touch {
            phase: v.get("phase").and_then(Value::as_str).filter(|p| ["down", "move", "up"].contains(p)).ok_or_else(bad)?.to_string(),
            x: num("x")?,
            y: num("y")?,
            finger: v.get("finger").and_then(Value::as_u64).unwrap_or(7),
        },
        "wheel" => Request::Wheel { dx: num("dx")?, dy: num("dy")? },
        "stats" => Request::Stats,
        "shot" => Request::Shot { path: v.get("path").and_then(Value::as_str).ok_or_else(bad)?.to_string() },
        "refresh" => Request::Refresh,
        "rest-now" => Request::RestNow { as_playing: v.get("playing").and_then(Value::as_bool).unwrap_or(false) },
        "meter" => Request::Meter {
            left: v.get("left").and_then(Value::as_f64).unwrap_or(0.0) as f32,
            right: v.get("right").and_then(Value::as_f64).unwrap_or(0.0) as f32,
            bands: v.get("bands").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_f64).map(|x| x as f32).collect()).unwrap_or_default(),
        },
        "type" => Request::Type { text: v.get("text").and_then(Value::as_str).ok_or_else(bad)?.to_string() },
        "key" => Request::Key { key: v.get("key").and_then(Value::as_str).ok_or_else(bad)?.to_string() },
        "scrub" => {
            let ys: Vec<f32> = v.get("ys").and_then(Value::as_array).ok_or_else(bad)?.iter().filter_map(Value::as_f64).map(|f| f as f32).collect();
            if ys.is_empty() {
                return Err(bad());
            }
            Request::Scrub { ys }
        }
        _ => {
            let mut e = json!({ "error": "unknown command" });
            if let Some(id) = id {
                e["id"] = id;
            }
            return Err(e);
        }
    };
    Ok((id, req))
}

pub fn element_json(e: &Element) -> Value {
    // the web wall's ids carry the shelf's kind (shelf-tab-<kind>) and the key's char (kb-<char>)
    let testid = match e.testid {
        "shelf-tab" => format!("shelf-tab-{}", e.key),
        "kb-char" => format!("kb-{}", e.key),
        t => t.to_string(),
    };
    json!({ "testid": testid, "key": e.key, "rect": [e.rect.x, e.rect.y, e.rect.w, e.rect.h], "text": e.text, "state": e.state })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Rect;
    use crate::scene::Element;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpStream;

    #[test]
    fn refresh_waits_up_to_30s_for_its_answer() {
        // it is answered once every shelf is fetched and drawn again
        assert_eq!(answer_within(&Request::Refresh), Duration::from_secs(30));
        assert_eq!(answer_within(&Request::Stats), Duration::from_secs(2));
    }

    fn fake() -> u16 {
        serve(0, |c: Command| {
            let reply = match c.req {
                Request::Tree => {
                    let e = Element { testid: "spine", key: "h1:a".into(), rect: Rect { x: 6.0, y: 22.0, w: 61.0, h: 676.0 }, text: "Now".into(), state: Default::default() };
                    serde_json::json!({ "elements": [element_json(&e)] })
                }
                _ => serde_json::json!({ "ok": true }),
            };
            let _ = c.reply.send(reply);
        })
        .unwrap()
    }

    fn ask(port: u16, lines: &[&str]) -> Vec<serde_json::Value> {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let mut r = BufReader::new(s.try_clone().unwrap());
        lines
            .iter()
            .map(|l| {
                writeln!(s, "{l}").unwrap();
                let mut out = String::new();
                r.read_line(&mut out).unwrap();
                serde_json::from_str(&out).unwrap()
            })
            .collect()
    }

    #[test]
    fn tree_lists_the_elements() {
        let r = ask(fake(), &[r#"{"id":1,"cmd":"tree"}"#]);
        assert_eq!(r[0]["id"], 1);
        assert_eq!(r[0]["elements"][0], serde_json::json!({"testid":"spine","key":"h1:a","rect":[6.0,22.0,61.0,676.0],"text":"Now","state":{}}));
    }

    #[test]
    fn commands_are_parsed() {
        assert_eq!(parse(r#"{"cmd":"tap","x":10,"y":20}"#).unwrap().1, Request::Tap { x: 10.0, y: 20.0 });
        assert_eq!(parse(r#"{"cmd":"touch","phase":"move","x":1,"y":2,"finger":3}"#).unwrap().1, Request::Touch { phase: "move".into(), x: 1.0, y: 2.0, finger: 3 });
        assert_eq!(parse(r#"{"cmd":"wheel","dx":0,"dy":-40}"#).unwrap().1, Request::Wheel { dx: 0.0, dy: -40.0 });
        assert_eq!(parse(r#"{"cmd":"shot","path":"/tmp/a.png"}"#).unwrap().1, Request::Shot { path: "/tmp/a.png".into() });
        assert_eq!(parse(r#"{"id":"x","cmd":"stats"}"#).unwrap(), (Some(serde_json::json!("x")), Request::Stats));
    }

    #[test]
    fn refresh_and_scrub_are_parsed() {
        assert_eq!(parse(r#"{"cmd":"refresh"}"#).unwrap().1, Request::Refresh);
        assert_eq!(parse(r#"{"cmd":"scrub","ys":[100,200,650]}"#).unwrap().1, Request::Scrub { ys: vec![100.0, 200.0, 650.0] });
        assert!(parse(r#"{"cmd":"scrub","ys":[]}"#).is_err(), "a scrub goes somewhere");
        assert!(parse(r#"{"cmd":"scrub"}"#).is_err());
    }

    #[test]
    fn typing_is_parsed_and_a_key_answers_to_kb_its_char() {
        assert_eq!(parse(r#"{"cmd":"type","text":"the"}"#).unwrap().1, Request::Type { text: "the".into() });
        assert!(parse(r#"{"cmd":"type"}"#).is_err());
        let e = Element { testid: "kb-char", key: "/".into(), rect: Rect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 }, text: "/".into(), state: Default::default() };
        assert_eq!(element_json(&e)["testid"], "kb-/");
    }

    #[test]
    fn a_tab_answers_to_the_web_walls_test_id() {
        let e = Element { testid: "shelf-tab", key: "radio".into(), rect: Rect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 }, text: String::new(), state: Default::default() };
        assert_eq!(element_json(&e)["testid"], "shelf-tab-radio");
    }

    #[test]
    fn bad_requests_get_an_answer_and_the_connection_stays_open() {
        let r = ask(fake(), &[r#"{"id":2,"cmd":"fly"}"#, "not json", r#"{"cmd":"tap","x":"left"}"#, r#"{"id":3,"cmd":"stats"}"#]);
        assert_eq!(r[0], serde_json::json!({"id":2,"error":"unknown command"}));
        assert_eq!(r[1], serde_json::json!({"error":"bad request"}));
        assert_eq!(r[2]["error"], "bad request");
        assert_eq!(r[3], serde_json::json!({"id":3,"ok":true}));
    }

    #[test]
    fn it_listens_on_loopback_only() {
        let port = fake();
        assert!(TcpStream::connect(("127.0.0.1", port)).is_ok());
        assert_eq!(bound_address(), std::net::Ipv4Addr::LOCALHOST);
    }
}
