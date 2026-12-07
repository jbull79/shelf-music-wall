import { describe, expect, it } from "vitest";
import { chooseCategory, groupOnShelf } from "./categories.js";

describe("chooseCategory", () => {
  it("prefers a subcategory that is one of our groups, else the top level", () => {
    expect(chooseCategory("News", "Politics")).toBe("Politics");
    expect(chooseCategory("News", "Daily News")).toBe("News");
    expect(chooseCategory("Comedy", null)).toBe("Comedy");
    expect(chooseCategory(null, null)).toBeNull();
  });
});

describe("groupOnShelf", () => {
  const show = (title: string, category: string | null) => ({ title, category });
  const titles = (items: { title: string; bookend?: true }[]) => items.map((i) => (i.bookend ? `[${i.title}]` : i.title));

  it("heads each group with a labelled bookend, in the listed order, unknown groups A-Z, Other last", () => {
    const shows = [show("A", "History"), show("B", null), show("C", "Comedy"), show("D", "Leisure"),
      show("E", "Comedy"), show("F", "Arts & Crafts")];
    expect(titles(groupOnShelf(shows, (s) => s.category))).toEqual(
      ["[Comedy]", "C", "E", "[History]", "A", "[Arts & Crafts]", "F", "[Leisure]", "D", "[Other]", "B"]);
  });

  it("gives each bookend a stable id and the shelf's item shape", () => {
    expect(groupOnShelf([show("A", "Comedy")], (s) => s.category)[0]).toEqual({
      id: "bookend:podcasts:Comedy", kind: "podcasts", title: "Comedy", subtitle: "", artHash: null,
      labelColour: "light", unavailable: false, starred: false, bookend: true,
    });
  });

  it("is empty with no shows", () => {
    expect(groupOnShelf([], () => null)).toEqual([]);
  });
});
