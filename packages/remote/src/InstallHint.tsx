import { useState, type JSX } from "react";

const KEY = "shelf.installHintDismissed";

const standalone = (): boolean =>
  window.matchMedia?.("(display-mode: standalone)").matches === true
  || (navigator as Navigator & { standalone?: boolean }).standalone === true;

const dismissed = (): boolean => { try { return localStorage.getItem(KEY) === "1"; } catch { return true; } };

/** Once, in the browser: how to put the remote on the home screen. Never inside the installed app. */
export function InstallHint(): JSX.Element | null {
  const [hidden, setHidden] = useState(() => standalone() || dismissed());
  if (hidden) return null;
  const close = (): void => { try { localStorage.setItem(KEY, "1"); } catch { /* shows again next time */ } setHidden(true); };
  return (
    <aside className="r-hint" data-testid="install-hint">
      <p>Tip: tap Share, then <b>Add to Home Screen</b>, to open the remote like an app.</p>
      <button type="button" onClick={close} aria-label="Dismiss">✕</button>
    </aside>
  );
}
