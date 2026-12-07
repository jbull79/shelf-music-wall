import { useEffect, useState, type JSX } from "react";
import type { Playlist } from "./api.js";
import type { RemoteApi } from "./remoteApi.js";
import type { Act } from "./RemoteApp.js";
import { worked } from "./worked.js";

export interface PlaylistTarget { workId: string; kind: "album" | "track"; title: string }

/**
 * The phone's "Add to playlist" sheet: the person's own playlists (never the ones Shelf fills
 * itself), and a new one made on the spot. Read fresh each time it opens.
 */
export function AddToPlaylist(props: { api: RemoteApi; act: Act; item: PlaylistTarget; onClose: () => void }): JSX.Element {
  const { api, act, item, onClose } = props;
  const [lists, setLists] = useState<Playlist[] | null>(null);
  const [name, setName] = useState("");

  useEffect(() => {
    let live = true;
    api.playlists().then((r) => { if (live) setLists(r.playlists.filter((p) => (p.auto ?? null) === null)); }).catch(() => { if (live) setLists([]); });
    return () => { live = false; };
  }, [api]);

  const addTo = async (p: { id: number; name: string }): Promise<void> => {
    if (await worked(act, api.addToPlaylist(p.id, item.workId, item.kind), `Added to ${p.name}`)) onClose();
  };
  const create = async (): Promise<void> => {
    const n = name.trim();
    if (n === "") return;
    const made = (async () => {
      const pl = await api.createPlaylist(n);
      await api.addToPlaylist(pl.id, item.workId, item.kind);
    })();
    if (await worked(act, made, `Added to ${n}`)) onClose();
  };

  return (
    <div className="r-sheet" role="dialog" aria-label="Add to playlist" data-testid="remote-add-to-playlist">
      <header><strong>Add {item.title} to</strong><button type="button" onClick={onClose}>Close</button></header>
      {lists === null ? <p className="r-dim">Loading…</p> : (
        <ul>
          {lists.map((p) => (
            <li key={p.id}><button type="button" onClick={() => void addTo(p)}>{p.name}<small>{p.itemCount} item{p.itemCount === 1 ? "" : "s"}</small></button></li>
          ))}
        </ul>
      )}
      <form className="r-inline" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <input type="text" placeholder="New playlist" aria-label="New playlist" data-testid="remote-new-playlist" maxLength={120}
               value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" data-testid="remote-new-playlist-add" disabled={name.trim() === ""}>Make and add</button>
      </form>
    </div>
  );
}
