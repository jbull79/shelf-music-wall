import type { CatalogAlbum, createCatalogStore } from "../catalog/store.js";

/**
 * The rich search payload: albums, songs, artists. Shared by the kiosk and the companion so
 * the phone and the wall can never disagree about what a query finds.
 */
export function searchPayload(store: ReturnType<typeof createCatalogStore>, offline: Set<number>, q: string) {
  const results = store.search(q);
  return {
    albums: results.albums.map((a) => searchAlbum(a, offline)),
    songs: results.songs.map((t) => ({
      workId: t.workId, title: t.title, artist: t.artist,
      albumWorkId: t.albumWorkId, albumTitle: t.albumTitle, albumArtHash: t.albumArtHash,
    })),
    artists: results.artists,
  };
}

/** One album as search returns it, shared with the artist route so the two agree. */
function searchAlbum(a: CatalogAlbum, offline: Set<number>) {
  return {
    workId: a.workId, title: a.title, artist: a.albumArtist, artHash: a.artHash,
    missing: a.missingSince !== null,
    degraded: a.sourceId != null && offline.has(a.sourceId),
  };
}

/** Every album by exactly this album artist, for the wall's artist view. */
export function artistPayload(store: ReturnType<typeof createCatalogStore>, offline: Set<number>, name: string) {
  return { albums: store.albumsByArtist(name).map((a) => searchAlbum(a, offline)) };
}
