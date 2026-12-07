import { useEffect, useState, type JSX } from "react";
import { deviceName, nonceFromHash } from "./pairing.js";
import { saveToken } from "./remoteApi.js";

type State = { kind: "working" } | { kind: "done" } | { kind: "error"; message: string };

/**
 * The screen a phone lands on after scanning the wall QR (companion origin, path /pair).
 *
 * It reads the nonce from the URL fragment, POSTs it to claim a token, stores the token, and
 * clears the fragment from the address bar so the nonce is not left in history, then goes to `/`,
 * where the companion serves the remote.
 */
export function PairPage(): JSX.Element {
  const [state, setState] = useState<State>({ kind: "working" });

  useEffect(() => {
    const nonce = nonceFromHash(window.location.hash);
    if (!nonce) { setState({ kind: "error", message: "No pairing code in this link." }); return; }
    void (async () => {
      try {
        const res = await fetch("/api/pairing/claim", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ nonce, name: deviceName(navigator.userAgent) }),
        });
        if (!res.ok) { setState({ kind: "error", message: "This code has expired. Ask the shelf for a new one." }); return; }
        const body = await res.json() as { token: string };
        saveToken(body.token);
        // Straight into the remote. replace(), so Back does not return to a spent nonce.
        window.location.replace("/");
      } catch {
        setState({ kind: "error", message: "Could not reach the shelf." });
      }
    })();
  }, []);

  if (state.kind === "working") return <p>Pairing…</p>;
  if (state.kind === "error") return <p role="alert">{state.message}</p>;
  return <p>Paired. You can control the shelf from this device.</p>;
}
