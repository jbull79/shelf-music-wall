import { describe, expect, it, vi } from "vitest";
import { aqiBand, createWeather, describeCode, round2 } from "./weather.js";

function rig(over: { weather?: string; fail?: boolean } = {}) {
  const store = new Map<string, string>([["weather", over.weather ?? "on"]]);
  let clock = 1_000_000;
  const urls: string[] = [];
  const fetchImpl = vi.fn(async (u: string) => {
    urls.push(u);
    if (over.fail) throw new Error("offline");
    const host = new URL(u).host;
    const body = host === "ipapi.co" ? { latitude: 52.95478, longitude: -1.15814, city: "Nottingham" }
      : host === "geocoding-api.open-meteo.com" ? { results: [{ latitude: 51.50735, longitude: -0.12776, name: "London", country: "United Kingdom" }] }
      : host === "api.open-meteo.com" ? { current: { time: "2026-10-07T09:00", temperature_2m: 12.3, weather_code: 3, wind_speed_10m: 14.2 } }
      : { current: { european_aqi: 22, pm2_5: 5.1 } };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  const w = createWeather({
    fetchImpl: fetchImpl as unknown as typeof fetch, now: () => clock,
    readSetting: (k) => store.get(k), writeSetting: (k, v) => { store.set(k, v); },
  });
  return { w, store, urls, tick: (ms: number) => { clock += ms; }, fetchImpl };
}

describe("weather for the resting wall", () => {
  it("guesses the place once from the connection, rounded to about a kilometre", async () => {
    const r = rig();
    const reading = await r.w.current();
    expect(reading?.tempC).toBe(12.3);
    expect(r.w.place()).toEqual({ lat: 52.95, lon: -1.16, name: "Nottingham", source: "guess" });
    await r.w.current();
    expect(r.urls.filter((u) => u.includes("ipapi.co"))).toHaveLength(1);
    // Only the rounded position is ever sent on.
    expect(r.urls.find((u) => u.includes("api.open-meteo.com/v1/forecast"))).toContain("latitude=52.95");
  });

  it("asks at most every 30 minutes", async () => {
    const r = rig();
    await r.w.current();
    const asked = r.urls.length;
    r.tick(29 * 60_000); await r.w.current();
    expect(r.urls.length).toBe(asked);
    r.tick(2 * 60_000); await r.w.current();
    expect(r.urls.length).toBeGreaterThan(asked);
  });

  it("keeps the last good reading through a failure, for up to three hours", async () => {
    const r = rig();
    await r.w.current();
    r.fetchImpl.mockImplementation(async () => { throw new Error("offline"); });
    r.tick(60 * 60_000);
    expect((await r.w.current())?.tempC).toBe(12.3);
    r.tick(3 * 60 * 60_000);
    expect(await r.w.current()).toBeNull();
  });

  it("makes no requests at all when weather is off", async () => {
    const r = rig({ weather: "off" });
    expect(await r.w.current()).toBeNull();
    expect(r.urls).toHaveLength(0);
  });

  it("lets the place be searched for and chosen", async () => {
    const r = rig();
    const places = await r.w.searchPlaces("London");
    expect(places[0]).toEqual({ lat: 51.51, lon: -0.13, name: "London, United Kingdom", source: "chosen" });
    r.w.choosePlace(places[0]!);
    expect(r.w.place()?.name).toBe("London, United Kingdom");
  });

  it("says what the sky and the air are like in words", () => {
    expect(describeCode(0).icon).toBe("sun");
    expect(describeCode(63).icon).toBe("rain");
    expect(describeCode(95).icon).toBe("storm");
    expect(aqiBand(15)).toBe("Good");
    expect(aqiBand(70)).toBe("Poor");
    expect(round2(1.23456)).toBe(1.23);
  });
});
