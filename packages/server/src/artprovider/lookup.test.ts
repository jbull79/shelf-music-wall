import { describe, expect, it } from "vitest";
import type { CatalogAlbum } from "../catalog/store.js";
import { discTotals, resolveLookup } from "./lookup.js";

const album = (over: Partial<CatalogAlbum>): CatalogAlbum => ({
  workId: "h1:x", albumArtist: "Various Artists", title: "Now That's What I Call Music 55 - CD 2",
  year: 2003, trackCount: 21, durationS: 0, upstreamId: null, artHash: "a", sourceId: 1,
  missingSince: null, hiddenAt: null, ...over,
});

describe("resolveLookup", () => {
  const cd1 = album({ workId: "h1:1", title: "Now That's What I Call Music 55 - CD 1", trackCount: 21 });
  const cd2 = album({ workId: "h1:2" });
  const totals = discTotals([cd1, cd2, album({ workId: "h1:gone", title: "Now That's What I Call Music 55 - CD 3", missingSince: "x" })]);

  it("works the query out from the tags, with the set's total across present discs", () => {
    const r = resolveLookup(cd2, totals);
    expect(r).toMatchObject({
      artist: "Various Artists", album: "Now That's What I Call Music 55", disc: 2,
      trackCount: 21, releaseTrackCount: 42, auto: { artist: true, title: true, disc: true },
      matchedAs: "Various Artists — Now That's What I Call Music 55, disc 2",
    });
  });

  it("lets an override win field by field", () => {
    const r = resolveLookup({ ...cd2, artLookupTitle: "Now 55", artLookupDisc: null }, totals);
    expect(r).toMatchObject({ artist: "Various Artists", album: "Now 55", disc: 2, auto: { artist: true, title: false, disc: true } });
  });

  it("an overridden artist replaces a mis-tag", () => {
    const r = resolveLookup(album({ albumArtist: "The Saturdays", title: "Now That's What I Call Music 72 - CD 1", artLookupArtist: "Various Artists" }), totals);
    expect(r.artist).toBe("Various Artists");
    expect(r.auto.artist).toBe(false);
  });

  it("has no release total for a single album", () => {
    const r = resolveLookup(album({ albumArtist: "Adele", title: "21", trackCount: 11 }), discTotals([]));
    expect(r).toMatchObject({ disc: null, releaseTrackCount: null, matchedAs: "Adele — 21" });
  });

  it("carries the release id through untouched", () => {
    expect(resolveLookup(album({ mbid: "mb-1" }), totals).mbid).toBe("mb-1");
  });
});
