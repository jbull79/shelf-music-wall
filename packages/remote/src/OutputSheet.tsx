import { useEffect, useState, type JSX } from "react";
import { BROWSER_DESTINATION, describeDestination, type Destination } from "./player/destinations.js";
import { RequestFailed, type RemoteApi } from "./remoteApi.js";

/**
 * Where the music comes out. The shelf's own speakers are listed alongside the rest, labelled
 * "The shelf" rather than describeDestination()'s "This screen" — that wording is right on the
 * wall, where the screen IS the shelf, but wrong on a phone, where it would read as the phone.
 * Keeping it in the list (not filtering it out) is what lets a phone that moved playback to a
 * Sonos move it back.
 */
export function OutputSheet(props: { api: RemoteApi; onClose: () => void; /** Told the name of the speaker chosen. */ onChosen?: (name: string) => void }): JSX.Element {
  const [list, setList] = useState<Destination[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    props.api.destinations()
      .then((r) => setList(r.destinations))
      .catch(() => setError("Can't reach the shelf"));
  }, [props.api]);

  const choose = async (id: string, name: string): Promise<void> => {
    setError(null);
    try { await props.api.setDestination(id); props.onChosen?.(name); props.onClose(); }
    catch (e) { setError(e instanceof RequestFailed ? e.message : "Can't reach the shelf"); }
  };

  return (
    <div className="r-sheet" role="dialog" aria-label="Output" data-testid="output-sheet">
      <header><h2>Play on</h2><button type="button" onClick={props.onClose}>Done</button></header>
      {list === null && !error ? <p>Looking for speakers…</p> : null}
      {list?.length === 0 ? <p>No speakers found.</p> : null}
      <ul>
        {list?.map(describeDestination).map((d) => (
          <li key={d.id}>
            <button type="button" disabled={d.disabled} aria-pressed={d.selected} onClick={() => void choose(d.id, d.id === BROWSER_DESTINATION ? "the shelf" : d.label)}>
              <span>{d.icon}</span>
              <span>{d.id === BROWSER_DESTINATION ? "The shelf" : d.label}<small>{d.sub}</small></span>
              {d.selected ? <span>✓</span> : null}
            </button>
          </li>
        ))}
      </ul>
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
