import type {
  AlbumDetail, BtStatus, DirectoryShow, DirectoryStation, KeptStation, PlayerState, Playlist, PlaylistDetail, PodcastEpisode,
  PodcastShow, SearchResults, ShelfAlbum,
} from "./api.js";
import type { Destination } from "./player/destinations.js";
import type { NetStatus, TsAction } from "./network.js";

/**
 * The phone's client for the companion surface. Every call carries the device token, because
 * every data route there is guarded. Unlike the wall's `api`, this one talks to :8081 only.
 */

export const TOKEN_KEY = "shelf.deviceToken";

/** The token was refused: the device was removed, or the shelf was reset. Pair again. */
export class Unpaired extends Error {
  constructor() { super("unpaired"); this.name = "Unpaired"; }
}
/** A queue edit raced another editor. Carries the state the server has now. */
export class QueueChanged extends Error {
  constructor(readonly state: PlayerState) { super("queue changed"); this.name = "QueueChanged"; }
}
export class RequestFailed extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "RequestFailed"; }
}

export function readToken(storage: Pick<Storage, "getItem"> = localStorage): string | null {
  try { return storage.getItem(TOKEN_KEY); } catch { return null; }
}
/** Keeps a freshly claimed token. In private mode storage refuses it: paired for this session only. */
export function saveToken(token: string, storage?: Pick<Storage, "setItem">): void {
  try { (storage ?? localStorage).setItem(TOKEN_KEY, token); } catch { /* private mode: paired for this session only */ }
}
export function forgetToken(storage: Pick<Storage, "removeItem"> = localStorage): void {
  try { storage.removeItem(TOKEN_KEY); } catch { /* nothing stored, nothing to forget */ }
}

export function createRemoteApi(token: string, doFetch: typeof fetch = (...a: Parameters<typeof fetch>) => fetch(...a)) {
  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const res = await doFetch(path, { ...init, headers });
    if (res.status === 401) throw new Unpaired();
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string; state?: PlayerState };
      if (res.status === 409 && body.state) throw new QueueChanged(body.state);
      throw new RequestFailed(res.status, body.error ?? `request failed: ${res.status}`);
    }
    return await res.json() as T;
  }
  const send = <T>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> =>
    call<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const post = <T>(path: string, body?: unknown): Promise<T> => send<T>("POST", path, body);

  return {
    shelf: () => call<{ albums: ShelfAlbum[] }>("/api/shelf"),
    album: (workId: string) => call<AlbumDetail>(`/api/album/${encodeURIComponent(workId)}`),
    playlists: () => call<{ playlists: Playlist[] }>("/api/playlists"),
    playlist: (id: number) => call<PlaylistDetail>(`/api/playlists/${id}`),
    stations: () => call<{ stations: KeptStation[] }>("/api/radio/stations"),
    podcastShows: () => call<{ enabled: boolean; shows: PodcastShow[] }>("/api/podcasts/shows"),
    podcastShow: (id: number) => call<{ show: PodcastShow; episodes: PodcastEpisode[] }>(`/api/podcasts/shows/${id}`),
    search: (q: string) => call<SearchResults>(`/api/search?q=${encodeURIComponent(q)}`),

    play: (workId: string, mode: "all" | "track") => post<PlayerState>("/api/player/play", { workId, mode }),
    playPlaylist: (playlistId: number) => post<PlayerState>("/api/player/play-playlist", { playlistId }),
    playStation: (stationId: number) => post<PlayerState>("/api/player/play-station", { stationId }),
    playEpisode: (episodeId: number) => post<PlayerState>("/api/player/play-episode", { episodeId }),
    enqueueEpisode: (episodeId: number, where: "next" | "last") =>
      post<PlayerState>("/api/player/queue", { workId: `episode:${episodeId}`, kind: "episode", where }),
    enqueue: (workId: string, kind: "album" | "track", where: "next" | "last") =>
      post<PlayerState>("/api/player/queue", { workId, kind, where }),
    remove: (position: number, workId: string) => post<PlayerState>("/api/player/queue/remove", { position, workId }),
    move: (from: number, to: number, workId: string) => post<PlayerState>("/api/player/queue/move", { from, to, workId }),
    transport: (action: "pause" | "resume" | "next" | "previous") => post<PlayerState>(`/api/player/${action}`),
    seek: (positionS: number) => post<PlayerState>("/api/player/seek", { positionS }),
    setVolume: (level: number) => post<PlayerState>("/api/player/volume", { level }),

    destinations: () => call<{ destinations: Destination[]; selected: string }>("/api/destinations"),
    setDestination: (id: string) => post<unknown>("/api/player/destination", { id }),

    // Settings -> Network on the phone. The password goes to the shelf once and is not kept here.
    network: () => call<NetStatus>("/api/network"),
    networkScan: () => post<{ ok: true }>("/api/network/scan"),
    setWifi: (on: boolean) => post<{ ok: true }>("/api/network/wifi", { on }),
    joinWifi: (ssid: string, password?: string) => post<{ ok: true }>("/api/network/join", password ? { ssid, password } : { ssid }),
    forgetWifi: (ssid: string) => post<{ ok: true }>("/api/network/forget", { ssid }),
    setOffWhenCabled: (on: boolean) => post<{ ok: true }>("/api/network/off-when-cabled", { on }),
    tailscale: (action: TsAction) => post<{ ok: true; url?: string }>("/api/network/tailscale", { action }),

    // Full control (the owner 2026-11-02): the wall's own routes, behind the same pairing.
    star: (workId: string, kind: "album" | "track", starred: boolean) => post<{ ok: true }>("/api/stars", { workId, kind, starred }),
    setShuffle: (on: boolean) => post<PlayerState>("/api/player/shuffle", { on }),
    setRepeat: (mode: "off" | "all" | "one") => post<PlayerState>("/api/player/repeat", { mode }),

    createPlaylist: (name: string) => post<Playlist>("/api/playlists", { name }),
    addToPlaylist: (id: number, workId: string, kind: "album" | "track") => post<{ added: number }>(`/api/playlists/${id}/items`, { workId, kind }),
    renamePlaylist: (id: number, name: string) => send<{ ok: true }>("PATCH", `/api/playlists/${id}`, { name }),
    removeFromPlaylist: (id: number, position: number, workId: string) => send<{ ok: true }>("DELETE", `/api/playlists/${id}/items/${position}`, { workId }),
    deletePlaylist: (id: number) => send<{ ok: true }>("DELETE", `/api/playlists/${id}`),

    searchStations: (name: string) => call<{ stations: DirectoryStation[] }>(`/api/radio/search?name=${encodeURIComponent(name)}&limit=30`),
    keepStation: (ref: string) => post<KeptStation>("/api/radio/stations", { ref }),
    forgetStation: (id: number) => send<{ ok: true }>("DELETE", `/api/radio/stations/${id}`),

    searchPodcasts: (q: string) => call<{ results: DirectoryShow[] }>(`/api/podcasts/search?q=${encodeURIComponent(q)}`),
    subscribe: (feedUrl: string) => post<unknown>("/api/podcasts/shows", { feedUrl }),
    unsubscribe: (id: number) => send<{ ok: true }>("DELETE", `/api/podcasts/shows/${id}`),
    setPodcastsEnabled: (enabled: boolean) => send<unknown>("PUT", "/api/podcasts/settings", { enabled }),

    bluetooth: () => call<BtStatus>("/api/bluetooth"),
    btScan: () => post<{ ok: true }>("/api/bluetooth/scan"),
    bt: (action: "pair" | "connect" | "disconnect" | "forget", address: string) => post<{ ok: true }>(`/api/bluetooth/${action}`, { address }),

    settings: () => call<Record<string, string>>("/api/settings"),
    setSetting: (key: string, value: string) => send<{ ok: true }>("PUT", `/api/settings/${key}`, { value }),
  };
}
export type RemoteApi = ReturnType<typeof createRemoteApi>;
