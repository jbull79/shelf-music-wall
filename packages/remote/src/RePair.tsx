import { useState, type FormEvent, type JSX } from "react";
import { codeFromInput, deviceName } from "./pairing.js";
import { saveToken } from "./remoteApi.js";

/**
 * A phone without a working token. It pairs again by scanning the wall's QR, or -- in a home-screen
 * app, which keeps its own storage and so never sees the token a scan gives Safari -- by typing the
 * 6-digit code the wall shows beside the QR.
 */
export function RePair(props: { onPaired: (token: string) => void }): JSX.Element {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const code = codeFromInput(typed);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!code || busy) return;
    setBusy(true); setError(null);
    try {
      const res = await fetch("/api/pairing/claim", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, name: deviceName(navigator.userAgent) }),
      });
      if (!res.ok) { setError("That code didn't work. Tap the phone icon on the shelf for a new one."); return; }
      const { token } = await res.json() as { token: string };
      saveToken(token);
      props.onPaired(token);
    } catch {
      setError("Can't reach the shelf");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="r-repair" data-testid="remote-repair">
      <h1>Scan the code on the shelf again</h1>
      <p>On the shelf, tap the phone icon at the top, then scan the code with this phone's camera.</p>
      <form className="r-code" onSubmit={(e) => void submit(e)}>
        <label htmlFor="r-code-input">Or type the 6-digit code shown under it</label>
        <input id="r-code-input" data-testid="remote-code" inputMode="numeric" autoComplete="one-time-code"
               maxLength={7} placeholder="123 456" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button type="submit" className="pri" data-testid="remote-code-pair" disabled={!code || busy}>Pair</button>
      </form>
      {error ? <p role="alert">{error}</p> : null}
    </main>
  );
}
