import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NotAFeedError, parseDate, parseDuration, parseFeed } from "./feed.js";

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

describe("parseFeed", () => {
  it("reads a typical feed", () => {
    const feed = parseFeed(fixture("typical.xml"));
    expect(feed).toMatchObject({
      title: "Typical & Proper", author: "A. Host",
      description: "A show about things.",
      artworkUrl: "https://img.example/show-3000.jpg",
    });
    expect(feed.episodes).toEqual([
      { guid: "ep-2", title: "Episode Two", publishedAt: "2026-09-22T06:00:00.000Z", durationS: 3723,
        audioUrl: "https://cdn.example/ep2.mp3", description: "Second." },
      { guid: "ep-1", title: "Episode One", publishedAt: "2026-09-21T06:00:00.000Z", durationS: 2710,
        audioUrl: "https://cdn.example/ep1.mp3", description: null },
    ]);
  });

  it("copes with the odd things real feeds do", () => {
    const feed = parseFeed(fixture("odd.xml"));
    expect(feed.author).toBeNull();
    expect(feed.artworkUrl).toBeNull();
    expect(feed.episodes.map((e) => e.guid)).toEqual(["https://cdn.example/noguid.mp3", "dup"]);
    expect(feed.episodes[0]).toMatchObject({ publishedAt: null, durationS: null });
    expect(feed.episodes[1]).toMatchObject({ title: "First dup", durationS: 2710 });
  });

  it("refuses something that is not a podcast feed", () => {
    expect(() => parseFeed(fixture("not-a-feed.xml"))).toThrow(NotAFeedError);
    expect(() => parseFeed("")).toThrow(NotAFeedError);
  });

  it("refuses a document declaring entities (entity-expansion bombs)", () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY a "aaaa">]><rss><channel><title>&a;</title></channel></rss>`;
    expect(() => parseFeed(bomb)).toThrow(NotAFeedError);
  });

  it("reads the show's category, preferring a subcategory that is one of our groups", () => {
    const feed = (cats: string) => parseFeed(`<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>T</title>${cats}</channel></rss>`);
    expect(feed(`<itunes:category text="Comedy"/>`).category).toBe("Comedy");
    // Politics is filed under News by Apple, but it is a group of its own here.
    expect(feed(`<itunes:category text="News"><itunes:category text="Politics"/></itunes:category>`).category).toBe("Politics");
    // A subcategory we do not group by leaves the top level.
    expect(feed(`<itunes:category text="News"><itunes:category text="Daily News"/></itunes:category>`).category).toBe("News");
    // Several: the first is the show's own.
    expect(feed(`<itunes:category text="History"/><itunes:category text="Comedy"/>`).category).toBe("History");
    expect(feed("").category).toBeNull();
    expect(feed(`<itunes:category text=""/>`).category).toBeNull();
  });

  it("refuses a non-http enclosure", () => {
    const xml = `<rss><channel><title>T</title><item><guid>x</guid><title>x</title>
      <enclosure url="file:///etc/passwd" type="audio/mpeg"/></item></channel></rss>`;
    expect(parseFeed(xml).episodes).toEqual([]);
  });
});

describe("parseDuration", () => {
  it.each([
    ["1:02:03", 3723], ["45:10", 2710], ["2710", 2710], ["2710.6", 2711], [2710, 2710],
    ["", null], ["abc", null], [undefined, null], ["-5", null],
  ])("%s -> %s", (raw, want) => { expect(parseDuration(raw)).toBe(want); });
});

describe("parseDate", () => {
  it("reads RFC 822 and ISO, refuses nonsense", () => {
    expect(parseDate("Tue, 22 Sep 2026 06:00:00 +0000")).toBe("2026-09-22T06:00:00.000Z");
    expect(parseDate("2026-09-22T06:00:00Z")).toBe("2026-09-22T06:00:00.000Z");
    expect(parseDate("not a date")).toBeNull();
    expect(parseDate(undefined)).toBeNull();
  });
});
