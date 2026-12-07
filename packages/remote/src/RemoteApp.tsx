import { useCallback, useEffect, useMemo, useState, type JSX } from "react";
import { Browse } from "./Browse.js";
import { InstallHint } from "./InstallHint.js";
import { isPlayerState } from "./live.js";
import { NowPlayingScreen } from "./NowPlayingScreen.js";
import { OutputSheet } from "./OutputSheet.js";
import { QueueScreen } from "./QueueScreen.js";
import { RePair } from "./RePair.js";
import { SettingsScreen } from "./SettingsScreen.js";
import { takePressed } from "./press.js";
import { createRemoteApi, forgetToken, QueueChanged, readToken, RequestFailed, Unpaired } from "./remoteApi.js";
import { useRemotePlayer } from "./useRemotePlayer.js";

/**
 * Runs a server call, applies a returned state, and turns failures into re-pair or a toast. `done`
 * is said when it worked -- for taps whose result doesn't show on the screen you are on ("Added to
 * the queue: …"). The button tapped stays busy until the wall answers (press.ts).
 */
export type Act = (p: Promise<unknown>, done?: string) => Promise<void>;

/** A message at the foot of the screen: confirmation (calm, short) or failure. */
type Toast = { text: string; ok: boolean };

type Tab = "now" | "browse" | "queue" | "settings";

export function RemoteApp(): JSX.Element {
  const [token, setToken] = useState(() => readToken());
  const unpair = useCallback(() => { forgetToken(); setToken(null); }, []);
  if (!token) return <RePair onPaired={setToken} />;
  return <Paired token={token} onUnpaired={unpair} />;
}

function Paired(props: { token: string; onUnpaired: () => void }): JSX.Element {
  const { token, onUnpaired } = props;
  const api = useMemo(() => createRemoteApi(token), [token]);
  const live = useRemotePlayer(token);
  const [tab, setTab] = useState<Tab>("now");
  const [output, setOutput] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const fail = (text: string): void => setToast({ text, ok: false });

  useEffect(() => { if (live.connection === "unpaired") onUnpaired(); }, [live.connection, onUnpaired]);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), toast.ok ? 2000 : 3000);
    return () => clearTimeout(t);
  }, [toast]);

  const { apply } = live;
  const act: Act = useCallback(async (p, done) => {
    const button = takePressed();
    button?.setAttribute("aria-busy", "true");
    try {
      const r = await p;
      if (isPlayerState(r)) apply(r);
      if (done) setToast({ text: done, ok: true });
    } catch (e) {
      if (e instanceof Unpaired) onUnpaired();
      else if (e instanceof QueueChanged) { apply(e.state); fail("Queue changed, try again"); }
      else fail(e instanceof RequestFailed ? e.message : "Can't reach the shelf");
    } finally {
      button?.removeAttribute("aria-busy");
    }
  }, [apply, onUnpaired]);

  const offline = live.connection !== "open";

  return (
    <div className="r-app" data-testid="remote">
      {offline ? <div className="r-banner" role="status" data-testid="remote-offline">Can't reach the shelf</div> : null}
      <InstallHint />
      <fieldset className="r-body" disabled={offline}>
        {live.player === null ? <p className="r-loading">Connecting…</p>
          : tab === "now" ? <NowPlayingScreen player={live.player} receivedAt={live.receivedAt} api={api} act={act} onOutput={() => setOutput(true)} />
          : tab === "browse" ? <Browse api={api} act={act} />
          : tab === "settings" ? <SettingsScreen api={api} act={act} />
          : <QueueScreen player={live.player} api={api} act={act} />}
      </fieldset>
      <nav className="r-tabs">
        {(["now", "browse", "queue", "settings"] as const).map((t) => (
          <button key={t} type="button" aria-current={tab === t} data-testid={`tab-${t}`} onClick={() => setTab(t)}>
            {t === "now" ? "Playing" : t === "browse" ? "Browse" : t === "queue" ? "Queue" : "Settings"}
          </button>
        ))}
      </nav>
      {output ? <OutputSheet api={api} onClose={() => setOutput(false)} onChosen={(name) => setToast({ text: `Now playing on ${name}`, ok: true })} /> : null}
      {toast ? <div className={`r-toast${toast.ok ? " ok" : ""}`} role={toast.ok ? "status" : "alert"} data-testid="remote-toast">{toast.text}</div> : null}
    </div>
  );
}
