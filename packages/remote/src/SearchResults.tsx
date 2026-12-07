import { useEffect, useState, type JSX } from "react";
import type { KeptStation, SearchResults as Results } from "./api.js";
import { StationRow, TrackActs } from "./Browse.js";
import { coverUrl } from "./art.js";
import type { RemoteApi } from "./remoteApi.js";
import type { Act } from "./RemoteApp.js";
import { latestOnly, matchStations, SEARCH_DEBOUNCE_MS, SEARCH_MIN_CHARS } from "./search.js";

const ticket = latestOnly();

export function SearchResults(props: {
  q: string; api: RemoteApi; act: Act; stations: KeptStation[];
  onAlbum: (workId: string) => void; onArtist: (name: string) => void;
}): JSX.Element {
  const { q, api, act } = props;
  const [results, setResults] = useState<Results | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (q.trim().length < SEARCH_MIN_CHARS) { setResults(null); return undefined; }
    const t = setTimeout(() => {
      const mine = ticket.begin();
      api.search(q)
        .then((r) => { if (ticket.isLatest(mine)) { setResults(r); setFailed(false); } })
        .catch(() => { if (ticket.isLatest(mine)) setFailed(true); });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [q, api]);

  const stations = matchStations(props.stations, q);
  if (!results && stations.length === 0) return <p className="r-loading">{failed ? "Can't reach the shelf to search" : "Searching…"}</p>;

  return (
    <div data-testid="remote-search-results">
      {results && results.albums.length > 0 ? <h3>Albums</h3> : null}
      <ul className="r-list">
        {results?.albums.map((a) => (
          <li key={a.workId} className={`r-row${a.missing || a.degraded ? " missing" : ""}`}>
            <img src={coverUrl(a.workId, "small", a.artHash)} alt="" />
            <button type="button" className="r-main" disabled={a.missing || a.degraded} onClick={() => props.onAlbum(a.workId)}>
              {a.title}<small>{a.artist}</small>
            </button>
          </li>
        ))}
      </ul>
      {results && results.songs.length > 0 ? <h3>Songs</h3> : null}
      <ul className="r-list">
        {results?.songs.map((s) => (
          <li key={s.workId} className="r-row" data-testid="search-song">
            <img src={coverUrl(s.albumWorkId, "small", s.albumArtHash)} alt="" />
            <button type="button" className="r-main" onClick={() => void act(api.play(s.workId, "track"), `Playing ${s.title}`)}>
              {s.title}<small>{s.artist} · {s.albumTitle}</small>
            </button>
            <TrackActs workId={s.workId} kind="track" title={s.title} act={act} api={api} />
          </li>
        ))}
      </ul>
      {results && results.artists.length > 0 ? <h3>Artists</h3> : null}
      <ul className="r-list">
        {results?.artists.map((a) => (
          <li key={a.name} className="r-row">
            <button type="button" className="r-main" onClick={() => props.onArtist(a.name)}>
              {a.name}<small>{a.albumCount} album{a.albumCount === 1 ? "" : "s"}</small>
            </button>
          </li>
        ))}
      </ul>
      {stations.length > 0 ? <h3>Stations</h3> : null}
      <ul className="r-list">
        {stations.map((s) => <StationRow key={s.id} s={s} act={act} api={api} />)}
      </ul>
    </div>
  );
}
