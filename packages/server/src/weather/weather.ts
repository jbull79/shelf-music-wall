/**
 * Weather and air quality for the resting wall (spec 2026-10-04-wall-rest-mode-design.md; a
 * Dev spike). Current conditions only, for one place.
 *
 * Only these hosts are ever asked, all fixed here: ipapi.co (once, to guess the place from the
 * connection), Open-Meteo's geocoding, forecast and air-quality APIs. Positions are rounded to two
 * decimal places (about 1 km) before they are stored or sent. With the `weather` setting off,
 * nothing is asked at all.
 */
export interface Place { lat: number; lon: number; name: string; source: "guess" | "chosen" }
export interface Reading {
  at: string; tempC: number; code: number; windKph: number;
  aqi: number | null; pm25: number | null;
}

export const round2 = (n: number): number => Math.round(n * 100) / 100;
const FRESH_MS = 30 * 60_000;
const STALE_OK_MS = 3 * 60 * 60_000;

/** WMO weather codes, as Open-Meteo reports them, in a word and an icon name. */
export function describeCode(code: number): { word: string; icon: "sun" | "cloud" | "rain" | "snow" | "fog" | "storm" } {
  if (code === 0) return { word: "Clear", icon: "sun" };
  if (code <= 2) return { word: "Partly cloudy", icon: "cloud" };
  if (code === 3) return { word: "Overcast", icon: "cloud" };
  if (code === 45 || code === 48) return { word: "Fog", icon: "fog" };
  if (code >= 51 && code <= 67) return { word: code < 60 ? "Drizzle" : "Rain", icon: "rain" };
  if (code >= 71 && code <= 77) return { word: "Snow", icon: "snow" };
  if (code >= 80 && code <= 82) return { word: "Showers", icon: "rain" };
  if (code === 85 || code === 86) return { word: "Snow showers", icon: "snow" };
  if (code >= 95) return { word: "Thunderstorm", icon: "storm" };
  return { word: "Cloudy", icon: "cloud" };
}

/** The European AQI's bands. */
export function aqiBand(aqi: number): "Good" | "Fair" | "Moderate" | "Poor" | "Very poor" | "Extremely poor" {
  if (aqi <= 20) return "Good";
  if (aqi <= 40) return "Fair";
  if (aqi <= 60) return "Moderate";
  if (aqi <= 80) return "Poor";
  if (aqi <= 100) return "Very poor";
  return "Extremely poor";
}

export function createWeather(deps: {
  fetchImpl?: typeof fetch;
  now?: () => number;
  readSetting: (k: string) => string | undefined;
  writeSetting: (k: string, v: string) => void;
}) {
  const doFetch = deps.fetchImpl ?? fetch;
  const now = deps.now ?? (() => Date.now());
  let last: { reading: Reading; at: number } | null = null;
  let lastAsked = -Infinity;

  async function json(url: string): Promise<unknown> {
    const res = await doFetch(url, { headers: { accept: "application/json", "user-agent": "Shelf (personal music wall)" }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function place(): Place | null {
    const raw = deps.readSetting("weather_place");
    if (!raw) return null;
    try { return JSON.parse(raw) as Place; } catch { return null; }
  }
  function choosePlace(p: Place): void {
    deps.writeSetting("weather_place", JSON.stringify({ lat: round2(p.lat), lon: round2(p.lon), name: p.name, source: p.source }));
  }

  async function guessPlace(): Promise<Place | null> {
    const d = await json("https://ipapi.co/json/") as { latitude?: number; longitude?: number; city?: string };
    if (typeof d.latitude !== "number" || typeof d.longitude !== "number") return null;
    const p: Place = { lat: round2(d.latitude), lon: round2(d.longitude), name: d.city ?? "Here", source: "guess" };
    choosePlace(p);
    return p;
  }

  async function searchPlaces(q: string): Promise<Place[]> {
    const d = await json(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: q, count: "5" }).toString()}`) as
      { results?: { latitude: number; longitude: number; name: string; country?: string }[] };
    return (d.results ?? []).map((r) => ({
      lat: round2(r.latitude), lon: round2(r.longitude),
      name: r.country ? `${r.name}, ${r.country}` : r.name, source: "chosen" as const,
    }));
  }

  async function current(): Promise<Reading | null> {
    if (deps.readSetting("weather") === "off") return null;
    const t = now();
    if (last && t - lastAsked < FRESH_MS) return last.reading;
    lastAsked = t;
    try {
      const p = place() ?? await guessPlace();
      if (!p) throw new Error("no place");
      const at = `latitude=${p.lat}&longitude=${p.lon}`;
      const [wx, air] = await Promise.all([
        json(`https://api.open-meteo.com/v1/forecast?${at}&current=temperature_2m,weather_code,wind_speed_10m&timezone=auto`) as
          Promise<{ current: { time: string; temperature_2m: number; weather_code: number; wind_speed_10m: number } }>,
        (json(`https://air-quality-api.open-meteo.com/v1/air-quality?${at}&current=european_aqi,pm2_5`) as
          Promise<{ current?: { european_aqi?: number; pm2_5?: number } }>).catch(() => null),
      ]);
      const reading: Reading = {
        at: wx.current.time, tempC: wx.current.temperature_2m, code: wx.current.weather_code,
        windKph: wx.current.wind_speed_10m, aqi: air?.current?.european_aqi ?? null, pm25: air?.current?.pm2_5 ?? null,
      };
      last = { reading, at: t };
      return reading;
    } catch {
      // Not an answer: keep the last good reading for a while rather than blanking the wall.
      if (last && t - last.at < STALE_OK_MS) return last.reading;
      last = null;
      return null;
    }
  }

  return { place, guessPlace, searchPlaces, choosePlace, current };
}
export type Weather = ReturnType<typeof createWeather>;
