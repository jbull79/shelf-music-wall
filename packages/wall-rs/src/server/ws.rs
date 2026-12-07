//! The `/api/ws` socket, on its own thread: reconnects with the current wall's backoff (500 ms,
//! doubling, at most 10 s, reset on open) and sends the kiosk heartbeat every 10 s while open.

use std::net::{TcpStream, ToSocketAddrs};
use std::sync::mpsc::{channel, Sender};
use std::time::{Duration, Instant};
use tungstenite::stream::MaybeTlsStream;
use tungstenite::Message;

pub enum WsEvent {
    Open,
    Closed,
    /// `{type:"state"}`: the player state.
    State(serde_json::Value),
    /// Any other message, whole.
    Message(serde_json::Value),
}

/// What the heartbeat reports: the wall's memory, and how long its last frame took to arrive.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Beat {
    pub rss_mb: Option<u32>,
    pub frame_ago_ms: Option<u32>,
}

const HEARTBEAT: Duration = Duration::from_secs(10);
/// How often the thread looks up from reading to send what is waiting.
const POLL: Duration = Duration::from_millis(100);
/// A ping this often; nothing heard for DEAD_AFTER means the connection is gone (half-open).
const PING: Duration = Duration::from_secs(10);
const DEAD_AFTER: Duration = Duration::from_secs(30);
/// Connecting and the handshake: a server that accepts but never answers must not hold the thread.
const CONNECT: Duration = Duration::from_secs(5);

pub struct Ws {
    out: Sender<String>,
    /// Dropping it stops the thread, at once, even in the middle of a reconnect wait.
    stop: Option<Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Ws {
    /// `heartbeat` is asked every 10 s while connected; it returns None when the wall's own loop has
    /// stopped answering, so no beat goes and the host's watchdog restarts the wall. (The beat is
    /// sent from this thread, so it must not prove the socket is alive, but that the wall is.)
    pub fn spawn(url: String, on_event: impl Fn(WsEvent) + Send + 'static, heartbeat: impl Fn() -> Option<Beat> + Send + 'static) -> Ws {
        Ws::spawn_with(url, on_event, heartbeat, HEARTBEAT)
    }

    /// As `spawn`, with the heartbeat interval given (tests).
    pub fn spawn_with(url: String, on_event: impl Fn(WsEvent) + Send + 'static, heartbeat: impl Fn() -> Option<Beat> + Send + 'static, every: Duration) -> Ws {
        Ws::spawn_timed(url, on_event, heartbeat, every, PING, DEAD_AFTER)
    }

    /// As `spawn_with`, with the ping interval and the silence that counts as dead given (tests).
    pub fn spawn_timed(
        url: String,
        on_event: impl Fn(WsEvent) + Send + 'static,
        heartbeat: impl Fn() -> Option<Beat> + Send + 'static,
        every: Duration,
        ping_every: Duration,
        dead_after: Duration,
    ) -> Ws {
        let (out, rx) = channel::<String>();
        let (stop, stop_rx) = channel::<()>();
        let thread = std::thread::Builder::new()
            .name("ws".into())
            .spawn(move || {
                let mut delays = backoff();
                // The Ws was dropped or stopped: its end of the stop channel is gone.
                let stopping = || !matches!(stop_rx.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty));
                // Wait `d`, or less if the Ws is stopped meanwhile; true when it was.
                let nap = |d: Duration, _: &dyn Fn() -> bool| !matches!(stop_rx.recv_timeout(d), Err(std::sync::mpsc::RecvTimeoutError::Timeout));
                while !stopping() {
                    let Some(mut sock) = connect(&url) else {
                        while rx.try_recv().is_ok() {} // nothing waits for a server that is away
                        if nap(delays.next().unwrap(), &stopping) {
                            return;
                        }
                        continue;
                    };
                    if let MaybeTlsStream::Plain(s) = sock.get_mut() {
                        let _ = s.set_read_timeout(Some(POLL));
                    }
                    delays = backoff();
                    // Anything queued while it was away is stale (an old "ended" would skip a track).
                    while rx.try_recv().is_ok() {}
                    on_event(WsEvent::Open);
                    // The first beat at once, as the web wall's.
                    let mut beat_at = Instant::now().checked_sub(every).unwrap_or_else(Instant::now);
                    let (mut heard, mut pinged) = (Instant::now(), Instant::now());
                    loop {
                        if stopping() {
                            let _ = sock.close(None);
                            return;
                        }
                        let got = sock.read();
                        if got.is_ok() {
                            heard = Instant::now(); // any frame, a pong included, proves it alive
                        }
                        match got {
                            Ok(Message::Text(t)) => {
                                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&t) {
                                    if v["type"] == "state" {
                                        on_event(WsEvent::State(v["state"].clone()));
                                    } else {
                                        on_event(WsEvent::Message(v));
                                    }
                                }
                            }
                            Ok(_) => {}
                            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
                            Err(_) => break,
                        }
                        let mut failed = false;
                        while let Ok(m) = rx.try_recv() {
                            failed |= sock.send(Message::Text(m.into())).is_err();
                        }
                        if pinged.elapsed() >= ping_every {
                            pinged = Instant::now();
                            failed |= sock.send(Message::Ping(Vec::new().into())).is_err();
                        }
                        if heard.elapsed() > dead_after {
                            log::warn!("socket: nothing heard for {} s; reconnecting", dead_after.as_secs());
                            break;
                        }
                        if beat_at.elapsed() >= every {
                            beat_at = Instant::now();
                            if let Some(b) = heartbeat() { failed |= sock.send(Message::Text(heartbeat_message(&b).to_string().into())).is_err(); }
                        }
                        if failed {
                            break;
                        }
                    }
                    on_event(WsEvent::Closed);
                    if nap(delays.next().unwrap(), &stopping) {
                        return;
                    }
                }
            })
            .expect("ws thread");
        Ws { out, stop: Some(stop), thread: Some(thread) }
    }

    /// Stop the thread and wait for it (quick: every wait it makes ends on stop).
    pub fn stop(mut self) {
        self.stop.take();
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }

    /// Queue a message for the open socket; what is queued while it is away is dropped on reconnect.
    pub fn send(&self, msg: serde_json::Value) {
        let _ = self.out.send(msg.to_string());
    }
}

impl Drop for Ws {
    fn drop(&mut self) {
        self.stop.take(); // the thread sees its stop channel close
    }
}

fn connect(url: &str) -> Option<tungstenite::WebSocket<MaybeTlsStream<TcpStream>>> {
    let rest = url.strip_prefix("ws://")?;
    let host = rest.split('/').next()?;
    let addr = host.to_socket_addrs().ok()?.next()?;
    let tcp = TcpStream::connect_timeout(&addr, CONNECT).ok()?;
    tcp.set_read_timeout(Some(CONNECT)).ok()?;
    tcp.set_write_timeout(Some(CONNECT)).ok()?;
    let (sock, _) = tungstenite::client(url, MaybeTlsStream::Plain(tcp)).ok()?;
    Some(sock)
}

pub fn heartbeat_message(b: &Beat) -> serde_json::Value {
    serde_json::json!({"type": "kiosk-alive", "wall": "native", "heapMB": b.rss_mb, "frameAgoMs": b.frame_ago_ms})
}

/// 500 ms, doubling, at most 10 s (useWall.ts) — the same steps as waiting for the HTTP server.
pub fn backoff() -> impl Iterator<Item = Duration> {
    super::http::retry_delays()
}

/// `VmRSS:` from /proc/self/status, in MB (whatever the kernel's page size: the Pi 5's is 16 KiB).
pub fn rss_from_status(s: &str) -> Option<u32> {
    let kb: u64 = s.lines().find(|l| l.starts_with("VmRSS:"))?.split_whitespace().nth(1)?.parse().ok()?;
    Some((kb / 1024) as u32)
}

/// The wall's resident memory, from /proc (None where there is no /proc, e.g. the Mac).
pub fn rss_mb() -> Option<u32> {
    rss_from_status(&std::fs::read_to_string("/proc/self/status").ok()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn heartbeat_message_shape() {
        let m = heartbeat_message(&Beat { rss_mb: Some(90), frame_ago_ms: Some(3) });
        assert_eq!(m, serde_json::json!({"type":"kiosk-alive","wall":"native","heapMB":90,"frameAgoMs":3}));
        let m = heartbeat_message(&Beat { rss_mb: None, frame_ago_ms: None });
        assert_eq!(m, serde_json::json!({"type":"kiosk-alive","wall":"native","heapMB":null,"frameAgoMs":null}));
    }

    /// A one-shot local socket server: each connection's first text message, closing each after it.
    fn first_messages(conns: usize) -> (String, std::sync::mpsc::Receiver<Option<String>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("ws://{}/api/ws", listener.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for stream in listener.incoming().take(conns).flatten() {
                stream.set_read_timeout(Some(Duration::from_millis(700))).unwrap();
                let mut ws = tungstenite::accept(stream).unwrap();
                let first = match ws.read() {
                    Ok(Message::Text(t)) => Some(t.to_string()),
                    _ => None,
                };
                let _ = tx.send(first);
                let _ = ws.close(None);
                let _ = ws.flush();
            }
        });
        (url, rx)
    }

    #[test]
    fn the_first_word_on_every_open_is_the_heartbeat_never_a_claim() {
        // "This screen" is the Pi's own output whether or not a wall is connected (2026-10-27): the
        // wall no longer claims an audio role, on the first open or after a reconnect
        let (url, rx) = first_messages(2);
        let ws = Ws::spawn(url, |_| {}, || Some(Beat { rss_mb: Some(90), frame_ago_ms: Some(3) }));
        for n in 0..2 {
            let got = rx.recv_timeout(Duration::from_secs(5)).unwrap();
            assert!(got.as_deref().is_some_and(|t| t.contains("kiosk-alive") && !t.contains("claim")), "connection {n}: {got:?}");
        }
        ws.stop();
    }

    #[test]
    fn socket_backoff_matches_the_wall() {
        let d: Vec<u64> = backoff().take(7).map(|d| d.as_millis() as u64).collect();
        assert_eq!(d, [500, 1000, 2000, 4000, 8000, 10_000, 10_000]);
    }

    #[test]
    fn rss_comes_from_vmrss_whatever_the_page_size() {
        assert_eq!(rss_from_status("Name:\twall-rs\nVmRSS:\t  107520 kB\nThreads:\t9\n"), Some(105));
        assert_eq!(rss_from_status("Name:\tx\n"), None);
    }
}
