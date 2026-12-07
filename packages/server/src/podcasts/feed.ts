import { XMLParser } from "fast-xml-parser";
import { isHttpUrl } from "../net/url.js";
import { chooseCategory } from "./categories.js";
import type { EpisodeInput } from "./store.js";

/** The response was readable but is not a podcast feed -- an HTML page, an error, an Atom blog. */
export class NotAFeedError extends Error {
  constructor(message = "that address is not a podcast feed") {
    super(message);
    this.name = "NotAFeedError";
  }
}

export interface ParsedFeed {
  title: string;
  author: string | null;
  description: string | null;
  artworkUrl: string | null;
  /** The show's group (Apple's name, e.g. "Comedy"), or null when the feed names none. */
  category: string | null;
  episodes: EpisodeInput[];
}

/** Descriptions are shown as plain text, never as HTML; this is also all the room we give them. */
const MAX_DESCRIPTION = 2000;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  // Keep every value a string: "0042" is a guid, not the number 42.
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => name === "item",
});

/** A tag's text, whether the parser gave a string or an object with attributes. */
function text(v: unknown): string | null {
  if (typeof v === "string") return v.trim() === "" ? null : v.trim();
  if (typeof v === "number") return String(v);
  if (v && typeof v === "object" && "#text" in v) return text((v as { "#text": unknown })["#text"]);
  return null;
}

function plain(html: string | null): string | null {
  if (html === null) return null;
  // Block tags become a space ("<p>One</p><p>Two</p>" is two words); inline tags vanish, so
  // "about <b>things</b>." keeps its full stop against the word.
  const stripped = html
    .replace(/<\/?(p|br|div|li|ul|ol|h\d)\b[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return stripped === "" ? null : stripped.slice(0, MAX_DESCRIPTION);
}

const httpUrl = (u: string | null): string | null => (u !== null && isHttpUrl(u) ? u : null);

/** `text="..."` of an `<itunes:category>` element, or of the first of several. */
function firstCategory(v: unknown): Record<string, unknown> | null {
  const first = Array.isArray(v) ? v[0] : v;
  return first && typeof first === "object" ? first as Record<string, unknown> : null;
}
const categoryText = (el: Record<string, unknown> | null): string | null =>
  el ? text(el["@_text"]) : null;

/** The feed's first category, preferring its subcategory when that is one of our groups. */
function parseCategory(raw: unknown): string | null {
  const top = firstCategory(raw);
  return chooseCategory(categoryText(top), categoryText(firstCategory(top?.["itunes:category"])));
}

/** `1:02:03`, `45:10`, `2710` or `2710.6` seconds. Anything else is unknown, not zero. */
export function parseDuration(raw: unknown): number | null {
  const s = text(raw);
  if (s === null) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})$/.exec(s);
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

export function parseDate(raw: unknown): string | null {
  const s = text(raw);
  if (s === null) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * RSS 2.0 with the iTunes extensions, which is what every podcast host publishes. Items without an
 * http(s) audio enclosure are skipped (text posts, video-only). A missing guid falls back to the
 * enclosure URL. The first of two items sharing a guid wins, so a feed's own mistake cannot
 * make one episode flip between two recordings.
 */
export function parseFeed(xml: string): ParsedFeed {
  // Entity declarations are how an XML bomb expands; no podcast feed needs one.
  if (/<!ENTITY/i.test(xml)) throw new NotAFeedError();
  let doc: unknown;
  try {
    doc = parser.parse(xml);
  } catch {
    throw new NotAFeedError();
  }
  const channel = (doc as { rss?: { channel?: Record<string, unknown> } })?.rss?.channel;
  if (!channel || typeof channel !== "object") throw new NotAFeedError();
  const title = text(channel.title);
  if (title === null) throw new NotAFeedError();

  const itunesImage = channel["itunes:image"] as { "@_href"?: string } | undefined;
  const image = channel.image as { url?: unknown } | undefined;

  const seen = new Set<string>();
  const episodes: EpisodeInput[] = [];
  for (const item of (channel.item as Record<string, unknown>[] | undefined) ?? []) {
    const enclosure = item.enclosure as { "@_url"?: string } | undefined;
    const audioUrl = httpUrl(enclosure?.["@_url"] ?? null);
    if (audioUrl === null) continue;
    const guid = text(item.guid) ?? audioUrl;
    if (seen.has(guid)) continue;
    seen.add(guid);
    episodes.push({
      guid,
      title: text(item.title) ?? "Untitled episode",
      publishedAt: parseDate(item.pubDate),
      durationS: parseDuration(item["itunes:duration"]),
      audioUrl,
      description: plain(text(item.description) ?? text(item["itunes:summary"])),
    });
  }

  return {
    title,
    author: text(channel["itunes:author"]),
    description: plain(text(channel.description) ?? text(channel["itunes:summary"])),
    artworkUrl: httpUrl(itunesImage?.["@_href"] ?? text(image?.url)),
    category: parseCategory(channel["itunes:category"]),
    episodes,
  };
}
