/**
 * The starred section at the end of the playlists shelf (P5 Task 36).
 *
 * After the saved playlists: a bookend, the albums starred as albums, a second bookend, and one
 * "Starred songs" spine. A section with nothing in it is left out together with its bookend, so
 * with nothing starred the playlists shelf is exactly what it was.
 */
interface ExtraBase {
  id: string; kind: "playlists"; title: string; subtitle: string;
  artHash: null; labelColour: "light"; unavailable: false; starred: false;
}
export type ExtraItem = ExtraBase & { bookend?: true };

const bookend = (id: string): ExtraItem => ({
  id, kind: "playlists", title: "", subtitle: "", artHash: null,
  labelColour: "light", unavailable: false, starred: false, bookend: true,
});

const starredSongs = (count: number): ExtraItem => ({
  id: "favourites:", kind: "playlists", title: "Starred songs",
  subtitle: count === 1 ? "1 song" : `${count} songs`,
  artHash: null, labelColour: "light", unavailable: false, starred: false,
});

export function favouritesSection<T>(albums: readonly T[], songCount: number): (T | ExtraItem)[] {
  return [
    ...(albums.length > 0 ? [bookend("bookend:albums"), ...albums] : []),
    ...(songCount > 0 ? [bookend("bookend:songs"), starredSongs(songCount)] : []),
  ];
}
