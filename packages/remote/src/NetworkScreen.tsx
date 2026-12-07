import { useCallback, useEffect, useState, type JSX } from "react";
import { barsOf, barsText, HELD, HOLD_LABEL, TS_WARN, tsLine, UNAVAILABLE, type NetStatus, type TsAction, type WifiNetwork } from "./network.js";
import { RequestFailed, type RemoteApi } from "./remoteApi.js";

/** How often the screen reads the network, and while a search or a sign-in is under way. */
const POLL_MS = 5000;
const FAST_MS = 1500;

type Ready = Extract<NetStatus, { available: true }>;

/**
 * Settings -> Network on the phone: the same controls as the wall's fold (packages/wall-rs
 * settings/network.rs). The guards are the server's; a refusal shows its words. A sign-in's link
 * is a link to tap here, where the wall shows it as a QR.
 */
export function NetworkScreen(props: { api: RemoteApi }): JSX.Element {
  const { api } = props;
  const [status, setStatus] = useState<NetStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [loginUrl, setLoginUrl] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setStatus(await api.network()); } catch { setStatus((s) => s ?? { available: false, error: "Can't reach the shelf" }); }
  }, [api]);

  const ready = status?.available === true ? status : null;
  const signingIn = ready?.tailscale.state === "signed-out" && (ready.tailscale.loginUrl ?? loginUrl) !== null;
  const fast = ready?.scanning === true || signingIn;
  useEffect(() => {
    void load();
    const t = setInterval(() => { void load(); }, fast ? FAST_MS : POLL_MS);
    return () => clearInterval(t);
  }, [load, fast]);

  /** Runs a change: one at a time, its refusal shown, then a fresh read. */
  const run = async (what: string, p: () => Promise<unknown>, done?: () => void): Promise<void> => {
    setBusy(what); setError(null);
    try { await p(); done?.(); } catch (e) {
      setError(e instanceof RequestFailed ? e.message : "Can't reach the shelf");
    } finally {
      setBusy(null);
      void load();
    }
  };

  if (status === null) return <p className="r-loading">Looking…</p>;
  if (!ready) return <p className="r-net-note" data-testid="net-unavailable">{status.available === false ? status.error ?? UNAVAILABLE : UNAVAILABLE}</p>;
  const s = ready;

  const join = (n: WifiNetwork): void => {
    if (n.secure && !n.saved) { setPicked(n.ssid); setPassword(""); setError(null); return; }
    void run(n.ssid, () => api.joinWifi(n.ssid));
  };
  const ts = (a: TsAction): void => {
    // off and sign out also stop the way in over Tailscale: asked first (spec goal 7)
    if (a === "down" && !window.confirm(`Turn Tailscale off? ${TS_WARN}`)) return;
    if (a === "logout" && !window.confirm(`Sign Tailscale out? ${TS_WARN}`)) return;
    void run(a, async () => {
      const r = await api.tailscale(a);
      if (a === "login") setLoginUrl(r.url ?? null);
    });
  };
  const link = s.tailscale.state === "signed-out" ? s.tailscale.loginUrl ?? loginUrl : null;

  return (
    <div className="r-net" data-testid="network-screen">
      <h2>Connection</h2>
      {!s.nm ? <p data-testid="net-wifi-now">Wi-Fi: {UNAVAILABLE}</p> : (
        <>
          {s.wired.present ? <p data-testid="net-cable">{s.wired.connected ? `Cable: connected${s.wired.address ? ` · ${s.wired.address}` : ""}` : "Cable: not connected"}</p> : null}
          {s.wifi.present ? <p data-testid="net-wifi-now">{wifiLine(s)}</p> : null}
        </>
      )}

      {s.nm && s.wifi.present ? (
        <>
          <h2>Wi-Fi</h2>
          <label className="r-switch">
            <span>Wi-Fi{s.wifi.held ? <small data-testid="net-held">{HELD}</small> : null}</span>
            <input type="checkbox" role="switch" data-testid="net-wifi-switch" checked={s.wifi.enabled && !s.wifi.held}
              disabled={s.wifi.held || busy !== null} onChange={(e) => void run("wifi", () => api.setWifi(e.currentTarget.checked))} />
          </label>
          <label className="r-switch">
            <span>{HOLD_LABEL}</span>
            <input type="checkbox" role="switch" data-testid="net-hold-switch" checked={s.offWhenCabled}
              disabled={busy !== null} onChange={(e) => void run("hold", () => api.setOffWhenCabled(e.currentTarget.checked))} />
          </label>
          {!s.wifi.held && s.wifi.enabled ? (
            <>
              <button type="button" className="r-net-btn" data-testid="net-scan" disabled={busy !== null || s.scanning}
                onClick={() => void run("scan", () => api.networkScan())}>{s.scanning ? "Searching…" : "Search"}</button>
              <ul className="r-list">
                {s.networks.map((n) => (
                  <li key={n.ssid} className="r-row" data-testid={`net-row-${n.ssid}`}>
                    <span className="r-main">{n.ssid}<small>{barsText(n.bars)}{n.secure ? " · 🔒" : ""}{n.connected ? " · Connected" : n.saved ? " · Saved" : ""}</small></span>
                    {n.connected ? null : (
                      <button type="button" className="r-net-btn" data-testid={`net-join-${n.ssid}`} disabled={busy !== null} onClick={() => join(n)}>
                        {busy === n.ssid ? "Joining…" : "Join"}
                      </button>
                    )}
                    {n.saved ? (
                      <button type="button" className="r-net-btn" data-testid={`net-forget-${n.ssid}`} disabled={busy !== null}
                        onClick={() => { if (window.confirm(`Forget ${n.ssid}?`)) void run(n.ssid, () => api.forgetWifi(n.ssid)); }}>Forget</button>
                    ) : null}
                  </li>
                ))}
              </ul>
              {picked !== null ? (
                <form className="r-net-join" onSubmit={(e) => {
                  e.preventDefault();
                  if (password !== "") void run(picked, () => api.joinWifi(picked, password), () => { setPicked(null); setPassword(""); });
                }}>
                  <label>Password for {picked}
                    <input type="password" data-testid="net-password" autoComplete="off" value={password} autoFocus
                      onChange={(e) => setPassword(e.currentTarget.value)} />
                  </label>
                  <button type="submit" className="r-net-btn" data-testid="net-join-go" disabled={busy !== null || password === ""}>Join</button>
                  <button type="button" className="r-net-btn" onClick={() => { setPicked(null); setPassword(""); }}>Cancel</button>
                </form>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
      {error ? <p role="alert" className="r-net-error" data-testid="net-error">{error}</p> : null}

      <h2>Tailscale</h2>
      <p data-testid="net-ts-state">{tsLine(s.tailscale)}</p>
      {s.tailscale.state === "signed-out" ? (
        <>
          <button type="button" className="r-net-btn" data-testid="net-ts-login" disabled={busy !== null} onClick={() => ts("login")}>Sign in</button>
          {link ? <p><a href={link} target="_blank" rel="noreferrer" data-testid="net-ts-link">Open the sign-in page</a> — this updates by itself once you have.</p> : null}
        </>
      ) : s.tailscale.state !== "unavailable" ? (
        <>
          <label className="r-switch">
            <span>Tailscale</span>
            <input type="checkbox" role="switch" data-testid="net-ts-switch" checked={s.tailscale.state !== "off"} disabled={busy !== null}
              onChange={(e) => ts(e.currentTarget.checked ? "up" : "down")} />
          </label>
          <button type="button" className="r-net-btn" data-testid="net-ts-logout" disabled={busy !== null} onClick={() => ts("logout")}>Sign out</button>
        </>
      ) : null}
    </div>
  );
}

function wifiLine(s: Ready): string {
  if (s.wifi.ssid) {
    return [`Wi-Fi: ${s.wifi.ssid}`, s.wifi.signal === null ? null : barsText(barsOf(s.wifi.signal)), s.wifi.address].filter(Boolean).join(" · ");
  }
  return s.wifi.enabled ? "Wi-Fi: not connected" : "Wi-Fi: off";
}
