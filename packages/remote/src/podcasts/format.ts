import type { PodcastEpisode, PodcastShow } from "../api.js";

// Our own names, not toLocaleDateString: ICU spells September "Sept" in some builds and not others.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number): string => String(n).padStart(2, "0");

type Listening = Pick<PodcastEpisode, "positionS" | "played" | "isNew" | "unavailable" | "durationS">;

export function lengthLabel(durationS: number | null): string {
  if (durationS === null || durationS <= 0) return "";
  const m = Math.max(1, Math.round(durationS / 60));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60); const r = m % 60;
  return r === 0 ? `${h} h` : `${h} h ${r} min`;
}

export function minutesLeft(positionS: number, durationS: number | null): string | null {
  if (durationS === null || durationS <= 0) return null;
  return `${Math.max(1, Math.ceil((durationS - positionS) / 60))} min left`;
}

export type EpisodeState = "unavailable" | "played" | "progress" | "new" | "plain";

export function episodeState(ep: Listening): EpisodeState {
  if (ep.unavailable) return "unavailable";
  if (ep.played) return "played";
  if (ep.positionS > 0) return "progress";
  if (ep.isNew) return "new";
  return "plain";
}

export function episodeNote(ep: Listening): string {
  switch (episodeState(ep)) {
    case "unavailable": return "Unavailable";
    case "played": return "Played";
    case "progress": return minutesLeft(ep.positionS, ep.durationS) ?? "In progress";
    case "new": return "New";
    default: return "";
  }
}

export const playLabel = (ep: Listening): "Play" | "Resume" => (episodeState(ep) === "progress" ? "Resume" : "Play");

export function episodeDate(iso: string | null, now: Date = new Date()): string {
  if (iso === null) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const base = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

export function checkedLine(show: Pick<PodcastShow, "lastRefreshedAt" | "lastError">, now: Date = new Date()): string {
  if (show.lastRefreshedAt === null) return "";
  const d = new Date(show.lastRefreshedAt);
  const when = `${episodeDate(show.lastRefreshedAt, now)}, ${two(d.getHours())}:${two(d.getMinutes())}`;
  return show.lastError !== null ? `Couldn't update · last checked ${when}` : `Checked ${when}`;
}

/**
 * Search results filed under their groups. Groups come in the order their best result does, so
 * the closest match still heads the page; inside a group, results keep Apple's order.
 */
export function groupByGenre<T extends { genre: string | null }>(results: readonly T[]): { name: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const r of results) {
    const name = r.genre ?? "Other";
    const g = groups.get(name);
    if (g) g.push(r); else groups.set(name, [r]);
  }
  return [...groups].map(([name, items]) => ({ name, items }));
}
