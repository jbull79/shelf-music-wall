/**
 * The albums shelf's order (spec: docs/superpowers/specs/2026-09-30-album-sort-bookends-design.md).
 *
 * Pure: albums in, the shelf out. The grouped sorts (genre, decade) put a group marker ahead of
 * every group, the first included; the route turns each marker into a bookend. The ungrouped sorts
 * return albums only -- a plain A-Z has nothing to divide.
 */

export const ALBUM_SORTS = ["artist", "title", "genre", "year-new", "year-old", "added", "played"] as const;
export type AlbumSort = (typeof ALBUM_SORTS)[number];

export interface SortableAlbum {
  workId: string; albumArtist: string; title: string; year: number | null;
  genre?: string | null; addedAt?: string | null;
}

/** The head of a group on the shelf. `id` is stable for the group ("genre:soul", "decade:1970s"). */
export interface AlbumGroup { group: true; id: string; title: string }

/** A genre needs this many albums to stand as its own group. */
const MIN_GROUP = 3;
const OTHER = "Other";
const UNKNOWN_GENRE = "Unknown genre";
const UNKNOWN_YEAR = "Unknown year";

/** How a name sorts: case and a leading "The " ignored, so The Beatles files under B. */
const nameKey = (s: string): string => s.trim().replace(/^the\s+/i, "");
const cmpText = (x: string, y: string): number =>
  nameKey(x).localeCompare(nameKey(y), "en", { sensitivity: "base", numeric: true });

const byArtist = (x: SortableAlbum, y: SortableAlbum): number =>
  cmpText(x.albumArtist, y.albumArtist) || (x.year ?? 99999) - (y.year ?? 99999) || cmpText(x.title, y.title);
const byTitle = (x: SortableAlbum, y: SortableAlbum): number =>
  cmpText(x.title, y.title) || byArtist(x, y);

/** "blue-eyed soul" -> "Blue-eyed Soul": each word capitalised, the rest left as tagged. */
const titleCase = (s: string): string => s.split(" ").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

/** Stand the albums in their groups, in the given group order, each led by its marker. */
function grouped<T extends SortableAlbum>(
  albums: readonly T[], groupOf: (a: T) => { id: string; title: string },
  groupOrder: (x: string, y: string) => number, within: (x: T, y: T) => number,
): (T | AlbumGroup)[] {
  const groups = new Map<string, { title: string; items: T[] }>();
  for (const a of albums) {
    const { id, title } = groupOf(a);
    const g = groups.get(id);
    if (g) g.items.push(a); else groups.set(id, { title, items: [a] });
  }
  return [...groups.keys()].sort(groupOrder).flatMap((id) => {
    const g = groups.get(id)!;
    return [{ group: true as const, id, title: g.title }, ...g.items.sort(within)];
  });
}

/** Each album's genre group: its own genre, a broader one it folds into, Other, or Unknown genre. */
function genreGroups(albums: readonly SortableAlbum[]): (a: SortableAlbum) => string | null {
  const key = (a: SortableAlbum): string | null => a.genre?.trim().toLowerCase() || null;
  const counts = new Map<string, number>();
  for (const a of albums) { const k = key(a); if (k) counts.set(k, (counts.get(k) ?? 0) + 1); }
  const big = (g: string): boolean => (counts.get(g) ?? 0) >= MIN_GROUP;
  const folded = new Map<string, string>();
  for (const g of counts.keys()) {
    if (big(g)) { folded.set(g, g); continue; }
    // The longest trailing run of words that is itself a big genre: "alternative rock" before "rock".
    const words = g.split(/\s+/);
    let to = OTHER;
    for (let i = 1; i < words.length; i++) {
      const broader = words.slice(i).join(" ");
      if (big(broader)) { to = broader; break; }
    }
    folded.set(g, to);
  }
  return (a) => { const k = key(a); return k === null ? null : folded.get(k)!; };
}

export function sortAlbums<T extends SortableAlbum>(
  albums: readonly T[], sort: AlbumSort, plays: ReadonlyMap<string, number>,
): (T | AlbumGroup)[] {
  switch (sort) {
    case "artist": return [...albums].sort(byArtist);
    case "title": return [...albums].sort(byTitle);
    case "added":
      return [...albums].sort((x, y) => {
        if (x.addedAt && y.addedAt) return y.addedAt.localeCompare(x.addedAt) || byArtist(x, y);
        return (x.addedAt ? 0 : 1) - (y.addedAt ? 0 : 1) || byArtist(x, y);
      });
    case "played":
      return [...albums].sort((x, y) => (plays.get(y.workId) ?? 0) - (plays.get(x.workId) ?? 0) || byArtist(x, y));
    case "year-new":
    case "year-old": {
      const dir = sort === "year-new" ? -1 : 1;
      const decade = (y: number | null): number | null => (y === null ? null : Math.floor(y / 10) * 10);
      const rank = (id: string): number => (id === "decade:unknown" ? Infinity : dir * Number(id.slice(7)));
      return grouped(
        albums,
        (a) => {
          const d = decade(a.year);
          return d === null ? { id: "decade:unknown", title: UNKNOWN_YEAR } : { id: `decade:${d}`, title: `${d}s` };
        },
        (x, y) => rank(x) - rank(y),
        (x, y) => dir * ((x.year ?? 0) - (y.year ?? 0)) || byArtist(x, y),
      );
    }
    case "genre": {
      const groupOf = genreGroups(albums);
      const last = (id: string): number => (id === "genre:unknown" ? 2 : id === "genre:other" ? 1 : 0);
      return grouped(
        albums,
        (a) => {
          const g = groupOf(a);
          if (g === null) return { id: "genre:unknown", title: UNKNOWN_GENRE };
          if (g === OTHER) return { id: "genre:other", title: OTHER };
          return { id: `genre:${g}`, title: titleCase(g) };
        },
        (x, y) => last(x) - last(y) || x.localeCompare(y),
        byArtist,
      );
    }
  }
}
