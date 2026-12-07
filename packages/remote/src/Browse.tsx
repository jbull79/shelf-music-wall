import { useEffect, useState, type JSX } from "react";
import type { KeptStation } from "./api.js";
import { AddToPlaylist, type PlaylistTarget } from "./AddToPlaylist.js";
import { FindShows, FindStations } from "./Find.js";
import { episodeDate, episodeNote, playLabel } from "./podcasts/format.js";
import { coverUrl } from "./art.js";
import type { RemoteApi } from "./remoteApi.js";
import type { Act } from "./RemoteApp.js";
import { albumsBy, SEARCH_MIN_CHARS } from "./search.js";
import { SearchResults } from "./SearchResults.js";
import { useLoad } from "./useLoad.js";

type Kind = "albums" | "playlists" | "radio" | "podcasts";
type View =
  | { kind: "list" }
  | { kind: "album"; workId: string }
  | { kind: "playlist"; id: number }
  | { kind: "artist"; name: string }
  | { kind: "show"; id: number };

/** The play-next / add-to-end pair used on every track row (album view, playlist view, search songs). */
export function TrackActs(props: { workId: string; kind: "album" | "track"; title: string; disabled?: boolean; act: Act; api: RemoteApi }): JSX.Element {
  const { workId, kind, title, disabled, act, api } = props;
  return (
    <span className="r-acts">
      <button type="button" aria-label="Play next" disabled={disabled} onClick={() => void act(api.enqueue(workId, kind, "next"), `Next up: ${title}`)}>⤴</button>
      <button type="button" aria-label="Add to end" disabled={disabled} onClick={() => void act(api.enqueue(workId, kind, "last"), `Added to the queue: ${title}`)}>✚</button>
    </span>
  );
}

/** A station row, shared between Browse's radio list and search results' station matches. */
export function StationRow(props: { s: KeptStation; act: Act; api: RemoteApi; onForget?: () => void }): JSX.Element {
  const { s, act, api, onForget } = props;
  const forget = async (): Promise<void> => {
    if (!window.confirm(`Take ${s.name} off the radio shelf?`)) return;
    await act(api.forgetStation(s.id), `Took ${s.name} off`);
    onForget?.();
  };
  return (
    <li className="r-row">
      <img src={coverUrl(`st:${s.id}`, "small", s.artHash)} alt="" />
      <button type="button" className="r-main" disabled={s.unplayableReason !== null} onClick={() => void act(api.playStation(s.id), `Playing ${s.name}`)}>
        {s.name}<small>{s.unplayableReason ?? s.genre ?? ""}</small>
      </button>
      {onForget ? <span className="r-acts"><button type="button" aria-label={`Take ${s.name} off`} onClick={() => void forget()}>✕</button></span> : null}
    </li>
  );
}

export function Browse(props: { api: RemoteApi; act: Act }): JSX.Element {
  const { api, act } = props;
  const [kind, setKind] = useState<Kind>("albums");
  const [view, setView] = useState<View>({ kind: "list" });
  const [q, setQ] = useState("");
  const shelf = useLoad("shelf", () => api.shelf());
  const playlists = useLoad("playlists", () => api.playlists());
  const stations = useLoad("stations", () => api.stations());
  const podcasts = useLoad("podcasts", () => api.podcastShows());
  const refresh = (): void => { shelf.reload(); playlists.reload(); stations.reload(); podcasts.reload(); };
  const [newName, setNewName] = useState("");
  const back = <button type="button" onClick={() => setView({ kind: "list" })}>‹ Back</button>;
  const makePlaylist = async (): Promise<void> => {
    const n = newName.trim();
    if (n === "") return;
    await act(api.createPlaylist(n), `Made ${n}`);
    setNewName("");
    playlists.reload();
  };

  if (view.kind === "show") return <>{back}<ShowView id={view.id} api={api} act={act} onGone={() => { podcasts.reload(); setView({ kind: "list" }); }} /></>;
  if (view.kind === "album") return <>{back}<AlbumView workId={view.workId} api={api} act={act} /></>;
  if (view.kind === "playlist") return <>{back}<PlaylistView id={view.id} api={api} act={act} onGone={() => { playlists.reload(); setView({ kind: "list" }); }} /></>;

  const albums = view.kind === "artist" ? albumsBy(shelf.data?.albums ?? [], view.name) : shelf.data?.albums ?? [];

  return (
    <div data-testid="remote-browse">
      <input className="r-search" type="search" placeholder="Search" aria-label="Search" data-testid="remote-search"
             value={q} onChange={(e) => { setQ(e.target.value); setView({ kind: "list" }); }} />
      {q.trim().length >= SEARCH_MIN_CHARS ? (
        <SearchResults q={q} api={api} act={act} stations={stations.data?.stations ?? []}
                       onAlbum={(workId) => setView({ kind: "album", workId })}
                       onArtist={(name) => { setQ(""); setKind("albums"); setView({ kind: "artist", name }); }} />
      ) : (
        <>
          <div className="r-seg">
            {(podcasts.data?.enabled ? ["albums", "playlists", "radio", "podcasts"] as const : ["albums", "playlists", "radio"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} data-testid={`tab-${k}`}
                      onClick={() => { setKind(k); setView({ kind: "list" }); }}>
                {k === "albums" ? "Albums" : k === "playlists" ? "Playlists" : k === "radio" ? "Radio" : "Podcasts"}
              </button>
            ))}
            <button type="button" aria-label="Refresh" onClick={refresh}>↻</button>
          </div>
          {view.kind === "artist" ? <>{back}<h2>{view.name}</h2></> : null}
          {shelf.error || playlists.error || stations.error ? <p role="alert">Can't reach the shelf</p> : null}

          {kind === "albums" ? (
            <div className="r-grid">
              {albums.map((a) => (
                <button key={a.workId} type="button" disabled={a.missing || a.degraded === true} data-testid="remote-album"
                        onClick={() => setView({ kind: "album", workId: a.workId })}>
                  <img src={coverUrl(a.workId, "small", a.artHash)} alt="" loading="lazy" />
                  {a.title}<br /><small>{a.albumArtist}</small>
                </button>
              ))}
            </div>
          ) : kind === "playlists" ? (
            <>
            <form className="r-inline" onSubmit={(e) => { e.preventDefault(); void makePlaylist(); }}>
              <input type="text" placeholder="New playlist" aria-label="New playlist" data-testid="remote-make-playlist" maxLength={120}
                     value={newName} onChange={(e) => setNewName(e.target.value)} />
              <button type="submit" disabled={newName.trim() === ""}>Make</button>
            </form>
            <ul className="r-list">
              {playlists.data?.playlists.map((p) => (
                <li key={p.id} className="r-row">
                  <button type="button" className="r-main" onClick={() => setView({ kind: "playlist", id: p.id })}>
                    {p.name}<small>{p.itemCount} item{p.itemCount === 1 ? "" : "s"}</small>
                  </button>
                  <span className="r-acts"><button type="button" aria-label="Play" onClick={() => void act(api.playPlaylist(p.id), `Playing ${p.name}`)}>▶</button></span>
                </li>
              ))}
            </ul>
            </>
          ) : kind === "podcasts" ? (
            <>
            <FindShows api={api} act={act} onKept={podcasts.reload} />
            <ul className="r-list">
              {podcasts.data?.shows.map((s) => (
                <li key={s.id} className="r-row" data-testid="remote-show">
                  <img src={coverUrl(`pc:${s.id}`, "small", s.artHash)} alt="" />
                  <button type="button" className="r-main" onClick={() => setView({ kind: "show", id: s.id })}>
                    {s.title}<small>{s.newCount > 0 ? `${s.newCount} new` : s.author ?? ""}</small>
                  </button>
                </li>
              ))}
            </ul>
            </>
          ) : (
            <>
            <FindStations api={api} act={act} onKept={stations.reload} />
            <ul className="r-list">
              {stations.data?.stations.map((s) => <StationRow key={s.id} s={s} act={act} api={api} onForget={stations.reload} />)}
            </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

export function AlbumView(props: { workId: string; api: RemoteApi; act: Act }): JSX.Element {
  const { api, act, workId } = props;
  const album = useLoad(`album:${workId}`, () => api.album(workId));
  const [adding, setAdding] = useState<PlaylistTarget | null>(null);
  const a = album.data;
  if (!a) return <p className="r-loading">{album.error ? "Can't reach the shelf" : "Loading…"}</p>;
  const star = async (id: string, kind: "album" | "track", on: boolean, title: string): Promise<void> => {
    await act(api.star(id, kind, on), on ? `Starred ${title}` : `Unstarred ${title}`);
    album.reload();
  };
  return (
    <div data-testid="remote-album-view">
      <img src={coverUrl(a.album.workId, "large", a.album.artHash)} alt="" style={{ width: "100%", borderRadius: 8 }} />
      <h2>{a.album.title}</h2><p>{a.album.albumArtist}</p>
      <div className="r-seg">
        <button type="button" onClick={() => void act(api.play(workId, "all"), `Playing ${a.album.title}`)}>▶ Play</button>
        <button type="button" onClick={() => void act(api.enqueue(workId, "album", "next"), `Next up: ${a.album.title}`)}>Play next</button>
        <button type="button" data-testid="album-add-end" onClick={() => void act(api.enqueue(workId, "album", "last"), `Added to the queue: ${a.album.title}`)}>Add to end</button>
      </div>
      <div className="r-seg">
        <button type="button" data-testid="remote-album-star" aria-pressed={a.albumStarred === true}
                onClick={() => void star(workId, "album", a.albumStarred !== true, a.album.title)}>{a.albumStarred ? "★ Starred" : "☆ Star"}</button>
        <button type="button" data-testid="remote-album-to-playlist" onClick={() => setAdding({ workId, kind: "album", title: a.album.title })}>＋ Playlist</button>
      </div>
      <ul className="r-list">
        {a.tracks.map((t) => (
          <li key={t.workId} className={`r-row${t.missing ? " missing" : ""}`}>
            <button type="button" className="r-main" disabled={t.missing} onClick={() => void act(api.play(t.workId, "track"), `Playing ${t.title}`)}>
              {t.track}. {t.title}<small>{t.artist}</small>
            </button>
            <span className="r-acts">
              <button type="button" data-testid="remote-track-star" aria-label={t.starred ? `Unstar ${t.title}` : `Star ${t.title}`} aria-pressed={t.starred}
                      className={t.starred ? "r-on" : undefined} onClick={() => void star(t.workId, "track", !t.starred, t.title)}>{t.starred ? "★" : "☆"}</button>
              <button type="button" aria-label={`Add ${t.title} to a playlist`} disabled={t.missing}
                      onClick={() => setAdding({ workId: t.workId, kind: "track", title: t.title })}>≡</button>
            </span>
            <TrackActs workId={t.workId} kind="track" title={t.title} disabled={t.missing} act={act} api={api} />
          </li>
        ))}
      </ul>
      {adding ? <AddToPlaylist api={api} act={act} item={adding} onClose={() => setAdding(null)} /> : null}
    </div>
  );
}

function ShowView(props: { id: number; api: RemoteApi; act: Act; onGone: () => void }): JSX.Element {
  const { api, act, id, onGone } = props;
  const show = useLoad(`show:${id}`, () => api.podcastShow(id));
  // Positions move while listening; always re-read on opening rather than trusting the session cache.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { show.reload(); }, []);
  const d = show.data;
  if (!d) return <p className="r-loading">{show.error ? "Can't reach the shelf" : "Loading…"}</p>;
  return (
    <div data-testid="remote-show-view">
      <h2>{d.show.title}</h2><p>{d.show.author ?? ""}</p>
      <button type="button" className="r-danger" data-testid="remote-unsubscribe" onClick={() => {
        if (!window.confirm(`Unsubscribe from ${d.show.title}?`)) return;
        void act(api.unsubscribe(id), `Unsubscribed from ${d.show.title}`).then(onGone);
      }}>Unsubscribe</button>
      <ul className="r-list">
        {d.episodes.map((e) => (
          <li key={e.id} className={`r-row${e.played || e.unavailable ? " missing" : ""}`} data-testid="remote-episode">
            <button type="button" className="r-main" aria-label={`${playLabel(e)} ${e.title}`}
                    onClick={() => void act(api.playEpisode(e.id), `Playing ${e.title}`)}>
              {e.title}<small>{[episodeDate(e.publishedAt), episodeNote(e)].filter(Boolean).join(" · ")}</small>
            </button>
            <span className="r-acts">
              <button type="button" aria-label="Add to end" data-testid="remote-episode-add"
                      onClick={() => void act(api.enqueueEpisode(e.id, "last"), `Added to the queue: ${e.title}`)}>✚</button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PlaylistView(props: { id: number; api: RemoteApi; act: Act; onGone: () => void }): JSX.Element {
  const { api, act, id, onGone } = props;
  const pl = useLoad(`playlist:${id}`, () => api.playlist(id));
  const [name, setName] = useState<string | null>(null);
  const p = pl.data;
  if (!p) return <p className="r-loading">{pl.error ? "Can't reach the shelf" : "Loading…"}</p>;
  // Recently played and the moods: Shelf fills them itself, so they are not edited here (409 anyway).
  const own = (p.auto ?? null) === null;
  const rename = async (): Promise<void> => {
    const n = (name ?? "").trim();
    if (n === "" || n === p.name) return;
    await act(api.renamePlaylist(id, n), `Renamed to ${n}`);
    setName(null);
    pl.reload();
  };
  const remove = async (position: number, workId: string, title: string): Promise<void> => {
    await act(api.removeFromPlaylist(id, position, workId), `Took ${title} out`);
    pl.reload();
  };
  const del = async (): Promise<void> => {
    if (!window.confirm(`Delete the playlist ${p.name}? The music stays on the shelf.`)) return;
    await act(api.deletePlaylist(id), `Deleted ${p.name}`);
    onGone();
  };
  return (
    <div>
      <h2>{p.name}</h2>
      <div className="r-seg"><button type="button" onClick={() => void act(api.playPlaylist(id), `Playing ${p.name}`)}>▶ Play</button></div>
      {own ? null : <p className="r-dim">Shelf fills this playlist itself.</p>}
      <ul className="r-list">
        {p.items.map((it) => (
          <li key={it.position} className={`r-row${it.missing ? " missing" : ""}`}>
            <span className="r-main">{it.title ?? "Unknown"}<small>{it.artist ?? ""}</small></span>
            <TrackActs workId={it.workId} kind={it.kind} title={it.title ?? "it"} disabled={it.missing} act={act} api={api} />
            {own ? (
              <span className="r-acts">
                <button type="button" aria-label={`Take ${it.title ?? "it"} out`} onClick={() => void remove(it.position, it.workId, it.title ?? "it")}>✕</button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {own ? (
        <>
          <form className="r-inline" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
            <input type="text" aria-label="Playlist name" data-testid="remote-playlist-name" maxLength={120}
                   value={name ?? p.name} onChange={(e) => setName(e.target.value)} />
            <button type="submit" data-testid="remote-playlist-rename">Rename</button>
          </form>
          <button type="button" className="r-danger" data-testid="remote-playlist-delete" onClick={() => void del()}>Delete playlist</button>
        </>
      ) : null}
    </div>
  );
}
