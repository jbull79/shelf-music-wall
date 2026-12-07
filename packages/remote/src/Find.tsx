import { useState, type JSX, type ReactNode } from "react";
import type { DirectoryShow, DirectoryStation } from "./api.js";
import type { RemoteApi } from "./remoteApi.js";
import type { Act } from "./RemoteApp.js";

/** A search box that asks on Enter, and the rows its answer makes. */
function Finder<T>(props: {
  testid: string; placeholder: string; search: (q: string) => Promise<T[]>; row: (r: T) => ReactNode;
}): JSX.Element {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<T[] | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const go = (): void => {
    const s = q.trim();
    if (s.length < 2) return;
    setState("busy");
    props.search(s).then((r) => { setFound(r); setState("idle"); }).catch(() => setState("failed"));
  };
  return (
    <div className="r-find">
      <form onSubmit={(e) => { e.preventDefault(); go(); }}>
        <input type="search" className="r-search" data-testid={props.testid} placeholder={props.placeholder} aria-label={props.placeholder}
               value={q} onChange={(e) => setQ(e.target.value)} />
      </form>
      {state === "busy" ? <p className="r-dim">Searching…</p> : null}
      {state === "failed" ? <p role="alert">The directory couldn't be reached. Try again in a moment.</p> : null}
      {found !== null && found.length === 0 && state === "idle" ? <p className="r-dim">Nothing found.</p> : null}
      {found !== null ? <ul className="r-list">{found.map(props.row)}</ul> : null}
    </div>
  );
}

/** Find a station in the directory and keep it on the radio shelf. */
export function FindStations(props: { api: RemoteApi; act: Act; onKept: () => void }): JSX.Element {
  const { api, act, onKept } = props;
  return (
    <Finder<DirectoryStation> testid="remote-find-station" placeholder="Find a station"
      search={async (q) => (await api.searchStations(q)).stations}
      row={(s) => (
        <li key={s.ref} className={`r-row${s.available ? "" : " missing"}`}>
          <span className="r-main">{s.name}<small>{[s.genre, s.countryCode].filter(Boolean).join(" · ")}</small></span>
          <span className="r-acts">
            <button type="button" aria-label={`Keep ${s.name}`} onClick={() => void act(api.keepStation(s.ref), `Kept ${s.name}`).then(onKept)}>＋</button>
          </span>
        </li>
      )} />
  );
}

/** Find a podcast in the directory and subscribe to it. */
export function FindShows(props: { api: RemoteApi; act: Act; onKept: () => void }): JSX.Element {
  const { api, act, onKept } = props;
  return (
    <Finder<DirectoryShow> testid="remote-find-show" placeholder="Find a podcast"
      search={async (q) => (await api.searchPodcasts(q)).results}
      row={(s) => (
        <li key={s.feedUrl} className="r-row">
          <span className="r-main">{s.title}<small>{[s.author, s.genre].filter(Boolean).join(" · ")}</small></span>
          <span className="r-acts">
            <button type="button" aria-label={`Subscribe to ${s.title}`} onClick={() => void act(api.subscribe(s.feedUrl), `Subscribed to ${s.title}`).then(onKept)}>＋</button>
          </span>
        </li>
      )} />
  );
}
