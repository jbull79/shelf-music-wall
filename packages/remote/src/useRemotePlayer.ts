import { useCallback, useEffect, useState } from "react";
import type { PlayerState } from "./api.js";
import { confirmsUnpaired, nextBackoff, parseServerMessage, UNPAIRED_CLOSE } from "./live.js";

/** A cheap guarded GET, used only to tell a revoked token apart from the auth-timeout race. */
async function probeStatus(token: string): Promise<number | null> {
  try {
    const res = await fetch("/api/shelf", { headers: { authorization: `Bearer ${token}` } });
    return res.status;
  } catch {
    return null;
  }
}

export type Connection = "connecting" | "open" | "offline" | "unpaired";

/**
 * The phone's live view of the player. Authenticates in the first message (a browser cannot
 * put a header on a WebSocket), reconnects with backoff, and reconnects at once when the page
 * comes back to the foreground -- iOS suspends a home-screen app's socket when the phone locks,
 * and the state it held is stale by the time anyone looks.
 */
export function useRemotePlayer(token: string) {
  const [player, setPlayer] = useState<PlayerState | null>(null);
  const [receivedAt, setReceivedAt] = useState(0);
  const [connection, setConnection] = useState<Connection>("connecting");

  const apply = useCallback((state: PlayerState) => {
    setPlayer(state);
    setReceivedAt(Date.now());
  }, []);

  useEffect(() => {
    let sock: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let backoff: number | null = null;
    let stopped = false;
    let probing = false;

    const connect = (): void => {
      if (stopped) return;
      setConnection((c) => (c === "open" ? c : "connecting"));
      const scheme = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${scheme}://${location.host}/api/ws`);
      sock = ws;
      ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token }));
      ws.onmessage = (ev) => {
        const state = parseServerMessage(String(ev.data));
        if (!state) return;
        backoff = null;
        setConnection("open");
        apply(state);
      };
      ws.onclose = (ev) => {
        if (sock !== ws) return;
        sock = null;
        if (stopped) return;
        if (ev.code === UNPAIRED_CLOSE) {
          // 4401 covers both a revoked token and a reconnect that lost the race against the
          // server's own auth timeout (an iOS suspend, a Wi-Fi stall). Confirm with one guarded
          // probe before forgetting a token that might still be good.
          probing = true;
          void probeStatus(token).then((status) => {
            probing = false;
            if (stopped) return;
            if (confirmsUnpaired(status)) { setConnection("unpaired"); stopped = true; return; }
            setConnection("offline");
            backoff = nextBackoff(backoff);
            timer = setTimeout(connect, backoff);
          });
          return;
        }
        setConnection("offline");
        backoff = nextBackoff(backoff);
        timer = setTimeout(connect, backoff);
      };
    };

    const onVisible = (): void => {
      if (document.visibilityState !== "visible" || stopped || probing) return;
      if (sock && sock.readyState === WebSocket.OPEN) return;
      if (timer) { clearTimeout(timer); timer = null; }
      backoff = null;
      sock?.close();
      connect();
    };

    connect();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisible);
      if (timer) clearTimeout(timer);
      sock?.close();
    };
  }, [token, apply]);

  return { player, receivedAt, connection, apply };
}
