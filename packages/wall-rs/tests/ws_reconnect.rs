//! The socket against a real local WebSocket server: events in order, reconnects, heartbeats.

use std::net::TcpListener;
use std::sync::mpsc;
use std::time::Duration;
use wall::server::ws::{Beat, Ws, WsEvent};

#[test]
fn reconnects_and_keeps_beating() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (beats_tx, beats_rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for (n, stream) in listener.incoming().enumerate() {
            let mut ws = tungstenite::accept(stream.unwrap()).unwrap();
            ws.send(tungstenite::Message::Text(r#"{"type":"state","state":{"status":"paused"}}"#.into())).unwrap();
            if n == 0 {
                let _ = ws.close(None);
                let _ = ws.flush();
                continue;
            }
            loop {
                match ws.read() {
                    Ok(tungstenite::Message::Text(t)) => {
                        let _ = beats_tx.send(t.to_string());
                    }
                    Ok(_) => {}
                    Err(_) => break,
                }
            }
        }
    });
    let (tx, rx) = mpsc::channel::<String>();
    let _ws = Ws::spawn_with(
        format!("ws://127.0.0.1:{port}/api/ws"),
        move |e| {
            let _ = tx.send(match e {
                WsEvent::Open => "open".into(),
                WsEvent::Closed => "closed".into(),
                WsEvent::State(s) => format!("state:{}", s["status"].as_str().unwrap_or("?")),
                WsEvent::Message(_) => "message".into(),
            });
        },
        || Some(Beat { rss_mb: Some(1), frame_ago_ms: Some(0) }),
        Duration::from_millis(50),
    );
    let mut seen = Vec::new();
    while seen.len() < 5 {
        seen.push(rx.recv_timeout(Duration::from_secs(5)).expect("socket events"));
    }
    assert_eq!(seen, ["open", "state:paused", "closed", "open", "state:paused"]);
    let beat = beats_rx.recv_timeout(Duration::from_secs(2)).expect("a heartbeat after reconnecting");
    assert!(beat.contains(r#""type":"kiosk-alive""#) && beat.contains(r#""wall":"native""#), "{beat}");
}

/// A server that records every text message it gets, on one connection at a time.
fn recorder() -> (u16, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut ws) = tungstenite::accept(stream.unwrap()) else { continue };
            while let Ok(m) = ws.read() {
                if let tungstenite::Message::Text(t) = m {
                    let _ = tx.send(t.to_string());
                }
            }
        }
    });
    (port, rx)
}

#[test]
fn a_stalled_wall_sends_no_heartbeat() {
    let (port, got) = recorder();
    let _ws = Ws::spawn_with(format!("ws://127.0.0.1:{port}/api/ws"), |_| {}, || None, Duration::from_millis(30));
    assert!(got.recv_timeout(Duration::from_millis(400)).is_err(), "a heartbeat went while the wall said it was stalled");
}

#[test]
fn the_first_heartbeat_goes_at_once() {
    let (port, got) = recorder();
    let _ws = Ws::spawn_with(format!("ws://127.0.0.1:{port}/api/ws"), |_| {}, || Some(Beat { rss_mb: None, frame_ago_ms: None }), Duration::from_secs(10));
    assert!(got.recv_timeout(Duration::from_secs(2)).expect("a beat").contains("kiosk-alive"));
}

#[test]
fn messages_queued_while_the_server_is_away_are_dropped() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener); // nothing listening yet
    let (open_tx, open_rx) = mpsc::channel::<()>();
    let ws = Ws::spawn_with(format!("ws://127.0.0.1:{port}/api/ws"), move |e| if let WsEvent::Open = e { let _ = open_tx.send(()); }, || None, Duration::from_secs(60));
    ws.send(serde_json::json!({"type": "ended"}));
    std::thread::sleep(Duration::from_millis(100));
    let listener = TcpListener::bind(("127.0.0.1", port)).unwrap();
    let (tx, got) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        let mut ws = tungstenite::accept(listener.incoming().next().unwrap().unwrap()).unwrap();
        while let Ok(m) = ws.read() {
            if let tungstenite::Message::Text(t) = m { let _ = tx.send(t.to_string()); }
        }
    });
    open_rx.recv_timeout(Duration::from_secs(5)).expect("reconnected");
    ws.send(serde_json::json!({"type": "fresh"}));
    let first = got.recv_timeout(Duration::from_secs(2)).expect("a message");
    assert!(first.contains("fresh"), "a stale message was replayed: {first}");
}

#[test]
fn a_connection_that_goes_silent_is_noticed_and_replaced() {
    // the server accepts, then never reads or answers again (a half-open connection)
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        let mut held = Vec::new();
        for stream in listener.incoming() {
            if let Ok(ws) = tungstenite::accept(stream.unwrap()) {
                held.push(ws); // keep it open, never read
            }
        }
    });
    let (tx, rx) = mpsc::channel::<&'static str>();
    let _ws = Ws::spawn_timed(
        format!("ws://127.0.0.1:{port}/api/ws"),
        move |e| {
            let _ = tx.send(match e {
                WsEvent::Open => "open",
                WsEvent::Closed => "closed",
                _ => "other",
            });
        },
        || None,
        Duration::from_secs(60),
        Duration::from_millis(50),
        Duration::from_millis(300),
    );
    let mut seen = Vec::new();
    while seen.len() < 3 {
        seen.push(rx.recv_timeout(Duration::from_secs(5)).expect("the dead connection was noticed"));
    }
    assert_eq!(seen, ["open", "closed", "open"]);
}

#[test]
fn stopping_is_quick_even_while_waiting_to_reconnect() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let ws = Ws::spawn(format!("ws://127.0.0.1:{port}/api/ws"), |_| {}, || None);
    std::thread::sleep(Duration::from_millis(1200)); // into a backoff sleep
    let t = std::time::Instant::now();
    ws.stop();
    assert!(t.elapsed() < Duration::from_millis(300), "{:?}", t.elapsed());
}

#[test]
fn a_message_sent_while_open_reaches_the_server() {
    let (port, got) = recorder();
    let (open_tx, open_rx) = mpsc::channel::<()>();
    let ws = Ws::spawn_with(format!("ws://127.0.0.1:{port}/api/ws"), move |e| if let WsEvent::Open = e { let _ = open_tx.send(()); }, || None, Duration::from_secs(60));
    open_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    ws.send(serde_json::json!({"type": "hello"}));
    assert!(got.recv_timeout(Duration::from_secs(2)).unwrap().contains("hello"));
}

#[test]
fn waiting_for_a_server_that_is_away_costs_no_cpu() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let cpu = || {
        let u = libc_rusage();
        u.0 + u.1
    };
    let ws = Ws::spawn(format!("ws://127.0.0.1:{port}/api/ws"), |_| {}, || None);
    std::thread::sleep(Duration::from_millis(200));
    let before = cpu();
    std::thread::sleep(Duration::from_secs(2));
    let used = cpu() - before;
    ws.stop();
    assert!(used < Duration::from_millis(200), "the reconnect wait used {used:?} of CPU in 2 s");
}

/// This process's user and system CPU time so far.
fn libc_rusage() -> (Duration, Duration) {
    let out = std::process::Command::new("ps").args(["-o", "cputime=", "-p", &std::process::id().to_string()]).output().unwrap();
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    // [[dd-]hh:]mm:ss[.ss]
    let secs: f64 = s.rsplit(':').enumerate().map(|(i, p)| p.trim().parse::<f64>().unwrap_or(0.0) * 60f64.powi(i as i32)).sum();
    (Duration::from_secs_f64(secs), Duration::ZERO)
}
