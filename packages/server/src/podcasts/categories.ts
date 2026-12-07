/**
 * The podcast groups the wall shows, in the order the search page lists them. Names are Apple's
 * own, so a feed's `<itunes:category>`, a search result's primaryGenreName and a chart all agree
 * without a mapping table. Ids are Apple's genre ids, used for the UK charts.
 */
export const PODCAST_CATEGORIES = [
  { id: 1303, name: "Comedy" },
  { id: 1489, name: "News" },
  { id: 1527, name: "Politics" },
  { id: 1488, name: "True Crime" },
  { id: 1545, name: "Sports" },
  { id: 1324, name: "Society & Culture" },
  { id: 1487, name: "History" },
  { id: 1533, name: "Science" },
  { id: 1318, name: "Technology" },
  { id: 1321, name: "Business" },
  { id: 1512, name: "Health & Fitness" },
  { id: 1309, name: "TV & Film" },
  { id: 1310, name: "Music" },
  { id: 1304, name: "Education" },
  { id: 1305, name: "Kids & Family" },
  { id: 1301, name: "Arts" },
  { id: 1483, name: "Fiction" },
] as const;

/** Where a show with no category (or one the feed left blank) is filed. Always last. */
export const OTHER_CATEGORY = "Other";

const NAMES: ReadonlySet<string> = new Set(PODCAST_CATEGORIES.map((c) => c.name));

/**
 * A feed's top-level category and, when it has one, its first subcategory ("News" / "Politics").
 * The subcategory wins when it is one of our groups -- Politics is a subcategory of News to Apple,
 * but a group of its own here.
 */
export function chooseCategory(top: string | null, sub: string | null): string | null {
  if (sub !== null && NAMES.has(sub)) return sub;
  return top;
}

/** Group order on the shelf: our listed order, then anything else A-Z, then Other. */
export function categoryRank(name: string): [number, string] {
  const i = PODCAST_CATEGORIES.findIndex((c) => c.name === name);
  if (i >= 0) return [i, ""];
  return name === OTHER_CATEGORY ? [Number.MAX_SAFE_INTEGER, ""] : [PODCAST_CATEGORIES.length, name.toLowerCase()];
}

/** The labelled bookend that stands at the head of a group on the podcasts shelf. */
export interface GroupBookend {
  id: string; kind: "podcasts"; title: string; subtitle: ""; artHash: null;
  labelColour: "light"; unavailable: false; starred: false; bookend: true;
}

/**
 * Stand the shelf's shows in their groups: each group headed by a bookend carrying its name, groups
 * in categoryRank order, shows keeping the order they came in (A-Z from the store) inside a group.
 */
export function groupOnShelf<T>(shows: readonly T[], categoryOf: (show: T) => string | null): (T | GroupBookend)[] {
  const groups = new Map<string, T[]>();
  for (const s of shows) {
    const name = categoryOf(s) ?? OTHER_CATEGORY;
    const g = groups.get(name);
    if (g) g.push(s); else groups.set(name, [s]);
  }
  const cmp = (a: string, b: string): number => {
    const [ra, ka] = categoryRank(a); const [rb, kb] = categoryRank(b);
    return ra - rb || ka.localeCompare(kb);
  };
  return [...groups.keys()].sort(cmp).flatMap((name) => [{
    id: `bookend:podcasts:${name}`, kind: "podcasts" as const, title: name, subtitle: "" as const, artHash: null,
    labelColour: "light" as const, unavailable: false as const, starred: false as const, bookend: true as const,
  }, ...groups.get(name)!]);
}
